import https from "node:https";
import axios from "axios";
import { wrapper } from "axios-cookiejar-support";
import { CookieJar, type SerializedCookieJar } from "tough-cookie";
import {
  DESKTOP_USER_AGENT,
  MP_ORIGIN,
  WEDATA_ORIGIN,
} from "../core/constants.js";
import { WeDataError } from "../core/errors.js";
import type { SerialQueue } from "../core/mutex.js";
import { JsonFileStore } from "../core/session-store.js";
import type {
  BinaryResponse,
  HttpClientFactory,
  HttpClientLike,
  HttpResponse,
  WeDataTransport,
} from "../core/transport.js";
import { decodeHtml, trustedUrl } from "../core/url.js";
import { AccountService } from "./account-service.js";
import {
  authorizeDesktopLogin,
  createDesktopAgent,
  createDesktopHttpClient,
  DESKTOP_OAUTH_APP,
  DESKTOP_SECOND_CHECK,
  prepareDesktopAuthorization,
  type DesktopHttpFactory,
} from "./desktop-oauth.js";
import { hashPassword } from "./password.js";
import { createQrCode, waitForQrCode } from "./qr-oauth.js";
import type {
  AuthStatusResult,
  CurrentAccount,
  LoginMode,
  LoginState,
  LoginStatus,
  PasswordCredentials,
  SwitchableAccount,
} from "./types.js";

const TERMINAL_OR_IDLE_STATUSES = new Set<LoginStatus>([
  "idle",
  "authenticated",
  "failed",
  "expired",
  "rejected",
]);

interface RawMpAccount {
  username: string;
  appid?: string;
  nickname?: string;
  nick_name?: string;
  name?: string;
  email?: string;
  qq?: string;
  acct_type?: number | string;
}

interface MpCheckpoint {
  jar: SerializedCookieJar;
  homeUrl: string;
  username: string;
  appid?: string;
}

interface MpJsonResponse {
  base_resp?: { ret?: number };
  uuid?: string;
  redirect_url?: string;
  wxa_list?: { list?: RawMpAccount[] };
  need_check_pwd?: boolean | number;
  need_set_pwd?: boolean | number;
  set_email?: boolean | number;
}

export interface MpLoginOptions {
  nativeFactory?: DesktopHttpFactory | null;
  mpFactory?: HttpClientFactory | null;
  verifyCandidate?:
    | ((candidate: WeDataTransport) => Promise<AuthStatusResult>)
    | null;
  timeout?: number;
  trace?: (event: string, data: Record<string, unknown>) => void;
  getCredentials?: () => PasswordCredentials;
}

export function resolveDataEntry(html: string, base: string): string {
  for (const [, attrs = "", contents = ""] of html.matchAll(
    /<a\b([^>]*)>([\s\S]*?)<\/a>/gi,
  )) {
    const href = attrs.match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    if (!href) continue;
    const rawHref = href[1] ?? href[2] ?? href[3] ?? "";
    const value = decodeHtml(rawHref);
    const label = decodeHtml(contents.replace(/<[^>]+>/g, "")).replace(
      /\s+/g,
      "",
    );
    if (/^javascript:/i.test(value)) continue;
    if (/wedata/i.test(value) || label === "数据") {
      return trustedUrl(value, base);
    }
  }
  // The wxamp homepage renders its menu in app.*.js. Its verified WeData route
  // uses the existing MP session token and performs the SSO redirect server-side.
  const home = new URL(trustedUrl(base));
  if (
    home.hostname === "mp.weixin.qq.com" &&
    home.pathname.startsWith("/wxamp/") &&
    home.searchParams.has("token")
  ) {
    const entry = new URL("/wxamp/wedata/login", home.origin);
    entry.searchParams.set("token", home.searchParams.get("token") ?? "");
    entry.searchParams.set("source", "2");
    return entry.href;
  }
  throw new WeDataError("公众号主页未找到数据鉴权入口", "SSO_LINK_NOT_FOUND");
}

export class MpLoginService {
  private readonly transport: WeDataTransport;
  private readonly queue: SerialQueue;
  private readonly nativeFactory: DesktopHttpFactory | null;
  private readonly mpFactory: HttpClientFactory | null;
  private readonly verifyCandidate:
    | ((candidate: WeDataTransport) => Promise<AuthStatusResult>)
    | null;
  private readonly timeout: number;
  private readonly trace: (event: string, data: Record<string, unknown>) => void;
  private readonly getCredentials: () => PasswordCredentials;
  private readonly checkpointStore: JsonFileStore<MpCheckpoint>;

  private generation = 0;
  private _mode: LoginMode | null = null;
  private _status: LoginStatus = "idle";
  private _error: WeDataError | null = null;
  private _pending: Promise<void> | null = null;

  private accounts: RawMpAccount[] = [];
  private selectedAccount: RawMpAccount | null = null;
  private currentAccount: CurrentAccount | undefined = undefined;
  private switchableAccounts: SwitchableAccount[] | undefined = undefined;

  private controller: AbortController | null = null;
  private expiration: ReturnType<typeof setTimeout> | null = null;
  private agent: https.Agent | null = null;
  private jar: CookieJar = new CookieJar();
  private mp: HttpClientLike | null = null;
  private uuid = "";
  private home: { url: string; html: string } | null = null;

  constructor(
    transport: WeDataTransport,
    queue: SerialQueue,
    options: MpLoginOptions = {},
  ) {
    this.transport = transport;
    this.queue = queue;
    this.nativeFactory = options.nativeFactory ?? null;
    this.mpFactory = options.mpFactory ?? null;
    this.verifyCandidate = options.verifyCandidate ?? null;
    this.timeout = options.timeout ?? 300000;
    this.trace = options.trace ?? (() => {});
    this.getCredentials =
      options.getCredentials ??
      (() => ({
        username: process.env.WEDATA_USERNAME,
        password: process.env.WEDATA_PASSWORD,
      }));
    this.checkpointStore = new JsonFileStore<MpCheckpoint>(
      transport.sessionFile ? `${transport.sessionFile}.mp` : null,
      "MP_SESSION_FILE_ERROR",
      "无法读取公众号会话文件",
    );
  }

  get mode(): LoginMode | null {
    return this._mode;
  }

  get status(): LoginStatus {
    return this._status;
  }

  get error(): WeDataError | null {
    return this._error;
  }

  get pending(): Promise<void> | null {
    return this._pending;
  }

  private clearExpiration(): void {
    if (this.expiration) {
      clearTimeout(this.expiration);
      this.expiration = null;
    }
  }

  private createMpClient(jar: CookieJar): HttpClientLike {
    if (this.mpFactory) {
      return this.mpFactory(jar);
    }
    return wrapper(
      axios.create({
        jar,
        timeout: 30000,
        maxRedirects: 0,
        validateStatus: () => true,
        headers: { "User-Agent": DESKTOP_USER_AGENT },
      }),
    ) as unknown as HttpClientLike;
  }

  private ensureCurrent(generation: number): void {
    if (generation !== this.generation) {
      throw new WeDataError("登录已取消", "LOGIN_CANCELLED");
    }
  }

  cancel(reason?: WeDataError): void {
    this.generation++;
    this.controller?.abort(reason);
    this.controller = null;
    this.clearExpiration();
    this.agent?.destroy();
    this.agent = null;
    this._mode = null;
    this._status = "idle";
    this.accounts = [];
    this.selectedAccount = null;
    this.currentAccount = undefined;
    this.switchableAccounts = undefined;
    this._error = null;
    this.home = null;
    this.uuid = "";
  }

  poll(): LoginState {
    if (this._error) {
      throw this._error;
    }
    const mode: LoginMode = this._mode ?? "qr";
    if (this._status === "authenticated") {
      return {
        mode,
        status: "authenticated",
        authenticated: true,
        ...(this.selectedAccount
          ? { selected_username: this.selectedAccount.username }
          : {}),
        ...(this.currentAccount
          ? { current_account: this.currentAccount }
          : {}),
        ...(this.switchableAccounts
          ? { switchable_accounts: this.switchableAccounts }
          : {}),
      };
    }
    if (this._status === "choose_account") {
      return {
        mode,
        status: "choose_account",
        authenticated: false,
        accounts: this.accounts.map((account) => ({
          username: account.username,
          name: account.nickname ?? account.nick_name ?? account.name ?? "",
          type: "mini_program" as const,
        })),
      };
    }
    if (this._status === "waiting_confirmation") {
      return {
        mode,
        status: "waiting_confirmation",
        authenticated: false,
        message: "已发出桌面微信授权请求，请在微信确认登录。",
      };
    }
    return {
      mode,
      status: this._status,
      authenticated: false,
    };
  }

  private run(
    operation: () => Promise<void>,
    generation = this.generation,
  ): void {
    this._pending = operation().catch((error: unknown) => {
      if (generation !== this.generation) return;
      this._error =
        error instanceof WeDataError
          ? error
          : new WeDataError(
              "公众平台登录失败，请重试",
              "NATIVE_LOGIN_FAILED",
            );
      this._status = "failed";
      this.clearExpiration();
      this.agent?.destroy();
      this.agent = null;
    });
  }

  private async mpRequest<T = MpJsonResponse>(
    value: string,
    {
      data,
      method = "GET",
      json = false,
      allowedReturns = [0, 200135],
    }: {
      data?: Record<string, string | number>;
      method?: "GET" | "POST";
      json?: boolean;
      allowedReturns?: number[];
    } = {},
  ): Promise<HttpResponse<T>> {
    const url = trustedUrl(value);
    const mp = this.mp;
    if (!mp) {
      throw new WeDataError("登录会话未初始化", "LOGIN_STATE_ERROR");
    }
    let response: HttpResponse<T>;
    try {
      response = await mp.request<T>({
        url,
        method,
        signal: this.controller?.signal,
        headers: {
          Referer: `${MP_ORIGIN}/`,
          Origin: MP_ORIGIN,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        ...(data
          ? {
              data: new URLSearchParams(
                Object.entries(data).map(([k, v]): [string, string] => [
                  k,
                  String(v),
                ]),
              ).toString(),
            }
          : {}),
        responseType: json ? "json" : "text",
      });
    } catch (error) {
      if (error instanceof WeDataError) throw error;
      throw new WeDataError("公众号 HTTP 登录请求失败", "MP_NETWORK_ERROR");
    }
    if (response.status >= 400) {
      throw new WeDataError(
        `公众号接口 HTTP ${response.status}`,
        "MP_HTTP_ERROR",
      );
    }
    if (json) {
      const ret = (response.data as { base_resp?: { ret?: number } } | null)
        ?.base_resp?.ret;
      if (ret === undefined || !allowedReturns.includes(ret)) {
        throw new WeDataError(
          `公众号登录错误码 ${ret ?? "unknown"}`,
          "MP_AUTH_ERROR",
        );
      }
    }
    return response;
  }

  private async follow(
    value: string,
    generation = this.generation,
  ): Promise<{ url: string; html: string }> {
    let url = trustedUrl(value);
    for (let i = 0; i < 10; i++) {
      this.ensureCurrent(generation);
      const response = await this.mpRequest<string>(url);
      this.ensureCurrent(generation);
      const rawLocation = response.headers.location;
      const location = Array.isArray(rawLocation)
        ? rawLocation[0]
        : typeof rawLocation === "string"
          ? rawLocation
          : undefined;
      if (
        [301, 302, 303, 307, 308].includes(response.status) &&
        location
      ) {
        url = trustedUrl(location, url);
        continue;
      }
      const html = String(response.data ?? "");
      const refresh = html.match(
        /<meta[^>]*http-equiv=["']?refresh["']?[^>]*content=["'][^"']*url=([^"']+)/i,
      );
      const scriptRedirect =
        html.length < 15000 && !/<a\b/i.test(html)
          ? html.match(
              /(?:window\.)?location(?:\.href)?\s*=\s*["']([^"']+)["']|(?:window\.)?location\.replace\(\s*["']([^"']+)["']/,
            )
          : null;
      const nextTarget =
        refresh?.[1] ?? scriptRedirect?.[1] ?? scriptRedirect?.[2];
      if (nextTarget) {
        url = trustedUrl(decodeHtml(nextTarget), url);
        continue;
      }
      return { url, html };
    }
    throw new WeDataError("数据鉴权跳转次数过多", "SSO_REDIRECT_ERROR");
  }

  start(options: { mode: "qr"; username?: string }): Promise<BinaryResponse>;
  start(options: { mode: "desktop"; username?: string }): Promise<LoginState>;
  start(options: {
    mode: LoginMode;
    username?: string;
  }): Promise<BinaryResponse | LoginState>;
  async start(options: {
    mode: LoginMode;
    username?: string;
  }): Promise<BinaryResponse | LoginState> {
    if (!TERMINAL_OR_IDLE_STATUSES.has(this._status)) {
      throw new WeDataError("已有快捷登录进行中", "LOGIN_BUSY");
    }
    this.cancel();
    const generation = this.generation;
    this._status = "starting";
    const controller = new AbortController();
    this.controller = controller;
    try {
      return await this.initialize(options, generation);
    } catch (error) {
      if (generation === this.generation) {
        this.cancel();
      } else if (options.mode === "desktop") {
        const reason: unknown = controller.signal.reason;
        throw reason instanceof WeDataError
          ? reason
          : new WeDataError("登录已取消", "LOGIN_CANCELLED");
      }
      throw error;
    }
  }

  private async initialize(
    { mode, username }: { mode: LoginMode; username?: string },
    generation: number,
  ): Promise<BinaryResponse | LoginState> {
    this._mode = mode;
    this.jar = new CookieJar();
    this.mp = this.createMpClient(this.jar);

    this.expiration = setTimeout(() => {
      const error =
        mode === "desktop"
          ? new WeDataError(
              "快捷登录会话已超时，请重新开始",
              "DESKTOP_LOGIN_TIMEOUT",
            )
          : null;
      this.cancel(error ?? undefined);
      this._mode = mode;
      this._status = mode === "qr" ? "expired" : "failed";
      this._error = error;
    }, this.timeout);
    this.expiration.unref?.();

    if (mode === "desktop" && username) {
      const restored = await this.restoreCheckpoint(username, generation);
      this.ensureCurrent(generation);
      if (restored) {
        this._status = "logging_in";
        this.run(() => this.handoffData(generation), generation);
        return this.poll();
      }
    }

    await this.mpRequest(`${MP_ORIGIN}/`);
    this.ensureCurrent(generation);
    const begin = await this.mpRequest<MpJsonResponse>(
      `${MP_ORIGIN}/cgi-bin/bizlogin?action=startlogin`,
      {
        method: "POST",
        json: true,
        data: {
          userlang: "zh_CN",
          redirect_url: "",
          login_type: 3,
          sessionid: `${Date.now()}${Math.floor(Math.random() * 100)}`,
        },
      },
    );
    this.ensureCurrent(generation);
    if (!begin.data.uuid) {
      throw new WeDataError(
        "公众号登录会话创建失败",
        "MP_LOGIN_PROTOCOL_ERROR",
      );
    }
    this.uuid = begin.data.uuid;

    if (mode === "qr") {
      return this.startQr(username, generation);
    }
    return this.startDesktop(username, generation);
  }

  private async startQr(
    username: string | undefined,
    generation: number,
  ): Promise<BinaryResponse> {
    const mp = this.mp;
    const controller = this.controller;
    if (!mp || !controller) {
      throw new WeDataError("登录会话未初始化", "LOGIN_STATE_ERROR");
    }
    const { image, pollUrl } = await createQrCode(
      mp,
      {
        ...DESKTOP_OAUTH_APP,
        redirect_uri: DESKTOP_SECOND_CHECK.redirect_uri,
        state: this.uuid,
      },
      controller.signal,
    );
    this.ensureCurrent(generation);
    this._status = "waiting";
    this.run(async () => {
      const code = await waitForQrCode(
        mp,
        pollUrl,
        controller.signal,
        (status) => {
          if (generation === this.generation) {
            this._status = status;
          }
        },
      );
      if (generation !== this.generation) return;
      if (code) {
        await this.loadAccounts(code, username, generation);
      } else {
        this.clearExpiration();
      }
    }, generation);
    return image;
  }

  private async startDesktop(
    username: string | undefined,
    generation: number,
  ): Promise<LoginState> {
    const controller = this.controller;
    if (!controller) {
      throw new WeDataError("登录会话未初始化", "LOGIN_STATE_ERROR");
    }
    this.agent = createDesktopAgent();
    const native = this.nativeFactory
      ? this.nativeFactory()
      : createDesktopHttpClient(this.agent);
    const check = await prepareDesktopAuthorization(native, controller.signal);
    this.ensureCurrent(generation);
    this.trace("checks", {
      first: check.firstErrcode,
      second: check.secondErrcode,
      differentTickets: check.differentTickets,
    });
    this._status = "waiting_confirmation";
    this.run(async () => {
      const code = await authorizeDesktopLogin(
        native,
        check.port,
        check.authorizeUuid,
        controller.signal,
        Math.min(this.timeout, 180000),
      );
      if (generation !== this.generation) return;
      await this.loadAccounts(code, username, generation);
    }, generation);
    return this.poll();
  }

  private async loadAccounts(
    code: string,
    username: string | undefined,
    generation: number,
  ): Promise<void> {
    this._status = "logging_in";
    const response = await this.mpRequest<MpJsonResponse>(
      `${MP_ORIGIN}/cgi-bin/oauthlogin?action=oauthlogin`,
      {
        method: "POST",
        json: true,
        allowedReturns: [0],
        data: { code, state: this.uuid },
      },
    );
    if (generation !== this.generation) return;
    this.accounts = (response.data.wxa_list?.list ?? []).filter(
      (account): account is RawMpAccount => Boolean(account?.username),
    );
    if (this.accounts.length === 0) {
      throw new WeDataError(
        "本次微信授权没有可登录的小程序",
        "NO_LOGIN_ACCOUNT",
      );
    }
    const preferred = username
      ? this.accounts.find((account) => account.username === username)
      : undefined;
    if (preferred) {
      await this.complete(preferred, generation);
    } else {
      this._status = "choose_account";
    }
  }

  private getAccount(username: string): RawMpAccount {
    const account = this.accounts.find((a) => a.username === username);
    if (!account) {
      throw new WeDataError("账号不在本次登录列表中", "INVALID_ACCOUNT");
    }
    return account;
  }

  select(username: string): LoginState {
    if (this._status !== "choose_account") {
      throw new WeDataError("当前不处于账号选择阶段", "LOGIN_STATE_ERROR");
    }
    const account = this.getAccount(username);
    this._status = "logging_in";
    const generation = this.generation;
    this.run(() => this.complete(account, generation), generation);
    return this.poll();
  }

  private async complete(
    account: RawMpAccount,
    generation: number,
  ): Promise<void> {
    this._status = "logging_in";
    const selected = await this.mpRequest<MpJsonResponse>(
      `${MP_ORIGIN}/cgi-bin/oauthlogin?action=oauthselect`,
      {
        method: "POST",
        json: true,
        data: {
          username: account.username,
          account_switch_permit: 1,
          need_set_email: !account.email && !account.qq ? 1 : 0,
        },
      },
    );
    this.ensureCurrent(generation);
    this.selectedAccount = account;

    if (selected.data.need_check_pwd) {
      const { username: credUsername, password } = this.getCredentials();
      if (
        password &&
        (!credUsername?.trim() || credUsername.trim() === account.username)
      ) {
        await this.verifyPasswordHash(hashPassword(password), generation);
        return;
      }
      throw new WeDataError(
        "公众号要求密码验证，请在环境变量或 .env 中配置 WEDATA_PASSWORD（若设置了 WEDATA_USERNAME 须与所选账号一致）后重试",
        "PASSWORD_REQUIRED",
      );
    }

    if (
      selected.data.need_set_pwd ||
      selected.data.set_email ||
      selected.data.base_resp?.ret === 200135
    ) {
      throw new WeDataError(
        "公众号需要设置密码或邮箱，请在微信公众平台官网完成设置后重试",
        "ADDITIONAL_VERIFICATION_REQUIRED",
      );
    }

    await this.finishLogin(generation);
  }

  private async verifyPasswordHash(
    hash: string,
    generation: number,
  ): Promise<void> {
    if (
      this._status !== "logging_in" ||
      generation !== this.generation ||
      !this.selectedAccount ||
      !/^[a-f0-9]{32}$/.test(hash)
    ) {
      throw new WeDataError("密码验证状态或参数无效", "LOGIN_STATE_ERROR");
    }
    const result = await this.mpRequest<MpJsonResponse>(
      `${MP_ORIGIN}/cgi-bin/oauthlogin?action=oauthcheckpwd`,
      {
        method: "POST",
        json: true,
        allowedReturns: [0, 200132, 200008, 200138],
        data: {
          username: this.selectedAccount.username,
          pwd: hash,
          acct_type: Number(this.selectedAccount.acct_type) || 0,
        },
      },
    );
    const code = result.data.base_resp?.ret;
    if (code === 200132) {
      throw new WeDataError(
        "官网提示密码错误，请检查 WEDATA_PASSWORD 后重试",
        "PASSWORD_INCORRECT",
      );
    }
    if (code === 200008) {
      throw new WeDataError(
        "官网要求验证码，请稍后重试或完成验证后登录",
        "CAPTCHA_REQUIRED",
      );
    }
    if (code === 200138) {
      throw new WeDataError("官网提示操作频繁，请稍后重试", "RATE_LIMITED");
    }
    this.ensureCurrent(generation);
    await this.finishLogin(generation);
  }

  async clearCheckpoint(): Promise<void> {
    await this.checkpointStore.clear();
  }

  private async saveCheckpoint(
    homeUrl: string,
    generation: number,
  ): Promise<void> {
    if (!this.checkpointStore.filePath || !this.selectedAccount) return;
    const { username, appid } = this.selectedAccount;
    await this.queue.run(async () => {
      this.ensureCurrent(generation);
      await this.checkpointStore.write({
        jar: await this.jar.serialize(),
        homeUrl: trustedUrl(homeUrl),
        username,
        ...(appid ? { appid } : {}),
      });
    });
  }

  private async restoreCheckpoint(
    username: string,
    generation: number,
  ): Promise<boolean> {
    const saved = await this.checkpointStore.read();
    this.ensureCurrent(generation);
    if (!saved || saved.username !== username) return false;
    let jar: CookieJar;
    try {
      jar = CookieJar.deserializeSync(saved.jar);
    } catch {
      throw new WeDataError(
        "无法读取公众号会话文件",
        "MP_SESSION_FILE_ERROR",
      );
    }
    this.jar = jar;
    this.mp = this.createMpClient(this.jar);
    const home = await this.follow(trustedUrl(saved.homeUrl), generation);
    this.ensureCurrent(generation);
    this.home = home;
    if (/pages\/login\/loginpage\//.test(home.html)) {
      await this.clearCheckpoint();
      return false;
    }
    this.selectedAccount = {
      username: saved.username,
      ...(saved.appid ? { appid: saved.appid } : {}),
    };
    this.trace("resumed_mp_session", { path: new URL(this.home.url).pathname });
    return true;
  }

  private async finishLogin(generation: number): Promise<void> {
    const login = await this.mpRequest<MpJsonResponse>(
      `${MP_ORIGIN}/cgi-bin/bizlogin?action=login`,
      {
        method: "POST",
        json: true,
        data: {
          userlang: "zh_CN",
          redirect_url: "",
          cookie_forbidden: 0,
          cookie_cleaned: 1,
          plugin_used: 0,
          login_type: 5,
        },
      },
    );
    if (!login.data.redirect_url) {
      throw new WeDataError(
        "公众号未返回登录主页",
        "MP_LOGIN_PROTOCOL_ERROR",
      );
    }
    this.ensureCurrent(generation);
    await this.saveCheckpoint(login.data.redirect_url, generation);
    const home = await this.follow(login.data.redirect_url, generation);
    this.ensureCurrent(generation);
    this.home = home;
    await this.handoffData(generation);
  }

  private async handoffData(generation: number): Promise<void> {
    if (!this.home) {
      throw new WeDataError("公众号主页未加载", "MP_LOGIN_PROTOCOL_ERROR");
    }
    this.trace("mp_home", {
      path: new URL(this.home.url).pathname,
      length: this.home.html.length,
      scripts: [
        ...this.home.html.matchAll(/<script[^>]*src=["']?([^"'\s>]+)/gi),
      ]
        .map((m) => (m[1] ?? "").split("?")[0] ?? "")
        .slice(0, 25),
      labels: [...this.home.html.matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/gi)]
        .map((m) => (m[1] ?? "").replace(/<[^>]+>/g, " ").trim())
        .filter((s) => /数据|分析/.test(s))
        .slice(0, 10),
    });
    const entry = resolveDataEntry(this.home.html, this.home.url);
    this.trace("data_entry", {
      origin: new URL(entry).origin,
      path: new URL(entry).pathname,
      queryKeys: [...new URL(entry).searchParams.keys()],
    });
    const landing = await this.follow(entry, generation);
    this.ensureCurrent(generation);
    this.trace("landing", {
      origin: new URL(landing.url).origin,
      path: new URL(landing.url).pathname,
      cookieNames: (
        await this.jar.getCookies(
          `${WEDATA_ORIGIN}/mp2/cgi/realtimelog/mini/search`,
        )
      ).map((c) => c.key),
    });

    this.ensureCurrent(generation);
    const candidate = this.transport.createCandidate();
    candidate.reset(this.jar);
    const auth = await (this.verifyCandidate
      ? this.verifyCandidate(candidate)
      : new AccountService(candidate).authStatus());
    if (!auth.authenticated) {
      throw new WeDataError(
        "公众号登录成功，但 We分析鉴权未完成",
        "WEDATA_SSO_FAILED",
      );
    }

    this.ensureCurrent(generation);
    const { username, appid } = auth.current_account;
    const matchesSelectedAccount = username
      ? username === this.selectedAccount?.username
      : Boolean(appid && appid === this.selectedAccount?.appid);
    if (!matchesSelectedAccount) {
      throw new WeDataError(
        "We分析鉴权账号与所选小程序不一致",
        "WEDATA_SSO_FAILED",
      );
    }

    const jar = this.jar;
    await this.queue.run(() =>
      this.transport.adoptSession(jar, {
        isCurrent: () => generation === this.generation,
        onCommit: () => {
          this.currentAccount = auth.current_account;
          this.switchableAccounts = auth.switchable_accounts;
          this._status = "authenticated";
          this.agent?.destroy();
          this.agent = null;
          this.clearExpiration();
        },
      }),
    );
  }
}
