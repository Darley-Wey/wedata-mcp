import axios from "axios";
import https from "node:https";
import net from "node:net";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { wrapper } from "axios-cookiejar-support";
import { CookieJar } from "tough-cookie";
import { WeDataClient, WeDataError } from "./client.mjs";
import { trustedUrl } from "./desktop-login.mjs";
import { createQrCode, waitForQrCode } from "./qr-login.mjs";
import { hashPassword } from "./password.mjs";

const MP = "https://mp.weixin.qq.com";
const WEDATA = "https://wedata.weixin.qq.com";
const PORTS = [14013, 14014, 14015, 13013, 13014, 13015];
const APP = { appid: "wx16f47d3640058686", scope: "snsapi_login" };
const USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36 Edg/157.0.0.0";
const SECOND_CHECK = {
  ...APP,
  redirect_uri: MP + "/cgi-bin/mpfastlogin",
  state: "undefined",
};

function decodeHtml(value) {
  return value
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#(?:x([0-9a-f]+)|(\d+));/gi, (_, hex, number) =>
      String.fromCodePoint(parseInt(hex ?? number, hex ? 16 : 10)),
    );
}

export function dataEntry(html, base) {
  for (const [, attrs, contents] of html.matchAll(
    /<a\b([^>]*)>([\s\S]*?)<\/a>/gi,
  )) {
    const href = attrs.match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    if (!href) continue;
    const value = decodeHtml(href[1] ?? href[2] ?? href[3]);
    const label = decodeHtml(contents.replace(/<[^>]+>/g, "")).replace(
      /\s+/g,
      "",
    );
    if (/^javascript:/i.test(value)) continue;
    if (/wedata/i.test(value) || label === "数据")
      return trustedUrl(value, base);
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
    entry.searchParams.set("token", home.searchParams.get("token"));
    entry.searchParams.set("source", "2");
    return entry.href;
  }
  throw new WeDataError("公众号主页未找到数据鉴权入口", "SSO_LINK_NOT_FOUND");
}

export class MpLogin {
  constructor(
    owner,
    {
      nativeFactory = null,
      mpFactory = null,
      candidateFactory = () =>
        new WeDataClient({
          codec: owner.codec,
          httpFactory: owner.httpFactory,
        }),
      timeout = 300000,
      trace = () => {},
      getCredentials = () => ({
        username: process.env.WEDATA_USERNAME,
        password: process.env.WEDATA_PASSWORD,
      }),
    } = {},
  ) {
    this.owner = owner;
    this.nativeFactory = nativeFactory;
    this.mpFactory = mpFactory;
    this.candidateFactory = candidateFactory;
    this.timeout = timeout;
    this.trace = trace;
    this.getCredentials = getCredentials;
    this.generation = 0;
    this.status = "idle";
    this.accounts = [];
    this.checkpointFile = owner.sessionFile ? owner.sessionFile + ".mp" : null;
  }

  cancel() {
    this.generation++;
    this.controller?.abort();
    clearTimeout(this.expiration);
    this.closePasswordBridge();
    this.agent?.destroy();
    this.status = "idle";
    this.accounts = [];
    this.selectedAccount = null;
    this.weDataAccounts = null;
    this.error = null;
  }

  poll() {
    if (this.error) throw this.error;
    return {
      mode: this.mode ?? "native",
      status: this.status,
      authenticated: this.status === "authenticated",
      ...(this.status === "authenticated"
        ? {
            selected_username: this.selectedAccount.username,
            ...(this.mode === "qr" ? { accounts: this.weDataAccounts } : {}),
          }
        : {}),
      ...(this.status === "choose_account"
        ? {
            accounts: this.accounts.map((a) => ({
              username: a.username,
              name: a.nickname ?? a.nick_name ?? a.name ?? "",
              type: "mini_program",
            })),
          }
        : {}),
      ...(this.status === "waiting_confirmation"
        ? { message: "已发出桌面微信授权请求，请在微信确认登录。" }
        : {}),
      ...(this.status === "password_required"
        ? {
            message: "公众号要求密码验证，请在本机终端运行 password_command。",
            password_command: this.passwordCommand,
          }
        : {}),
    };
  }

  run(operation, generation = this.generation) {
    this.pending = operation().catch((error) => {
      if (generation !== this.generation) return;
      this.error =
        error instanceof WeDataError
          ? error
          : new WeDataError(
              "公众平台登录失败，请重试或使用浏览器登录方式",
              "NATIVE_LOGIN_FAILED",
            );
      this.status = "failed";
      clearTimeout(this.expiration);
      this.closePasswordBridge();
      this.agent?.destroy();
    });
  }

  async local(endpoint, body, timeout = 5000) {
    try {
      const response = await this.native.request({
        url: `https://localhost.weixin.qq.com:${this.port}${endpoint}`,
        method: endpoint === "/api/authorize-preflight" ? "OPTIONS" : "POST",
        ...(endpoint === "/api/authorize-preflight"
          ? {
              url: `https://localhost.weixin.qq.com:${this.port}/api/authorize`,
              headers: {
                "Access-Control-Request-Method": "POST",
                "Access-Control-Request-Headers": "content-type",
                "Access-Control-Request-Private-Network": "true",
              },
            }
          : { data: body }),
        timeout,
        signal: this.controller.signal,
      });
      if (response.status !== 200) throw new Error("HTTP failure");
      return typeof response.data === "string"
        ? JSON.parse(response.data || "{}")
        : response.data;
    } catch {
      throw new WeDataError("桌面微信通信失败或超时", "DESKTOP_NETWORK_ERROR");
    }
  }

  async mpRequest(
    value,
    { data, method = "GET", json = false, allowedReturns = [0, 200135] } = {},
  ) {
    let response;
    try {
      response = await this.mp.request({
        url: trustedUrl(value),
        method,
        signal: this.controller.signal,
        headers: {
          Referer: MP + "/",
          Origin: MP,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        ...(data
          ? {
              data: new URLSearchParams(
                Object.entries(data).map(([k, v]) => [k, String(v)]),
              ).toString(),
            }
          : {}),
        responseType: json ? "json" : "text",
      });
    } catch (error) {
      if (error instanceof WeDataError) throw error;
      throw new WeDataError("公众号 HTTP 登录请求失败", "MP_NETWORK_ERROR");
    }
    if (response.status >= 400)
      throw new WeDataError(
        `公众号接口 HTTP ${response.status}`,
        "MP_HTTP_ERROR",
      );
    if (json && !allowedReturns.includes(response.data?.base_resp?.ret))
      throw new WeDataError(
        `公众号登录错误码 ${response.data?.base_resp?.ret ?? "unknown"}`,
        "MP_AUTH_ERROR",
      );
    return response;
  }

  ensureCurrent(generation) {
    if (generation !== this.generation)
      throw new WeDataError("登录已取消", "LOGIN_CANCELLED");
  }

  async follow(value, generation = this.generation) {
    let url = trustedUrl(value);
    for (let i = 0; i < 10; i++) {
      this.ensureCurrent(generation);
      const response = await this.mpRequest(url);
      this.ensureCurrent(generation);
      if (
        [301, 302, 303, 307, 308].includes(response.status) &&
        response.headers.location
      ) {
        url = trustedUrl(response.headers.location, url);
        continue;
      }
      const html = String(response.data);
      const refresh = html.match(
        /<meta[^>]*http-equiv=["']?refresh["']?[^>]*content=["'][^"']*url=([^"']+)/i,
      );
      const scriptRedirect =
        html.length < 15000 && !/<a\b/i.test(html)
          ? html.match(
              /(?:window\.)?location(?:\.href)?\s*=\s*["']([^"']+)["']|(?:window\.)?location\.replace\(\s*["']([^"']+)["']/,
            )
          : null;
      if (refresh || scriptRedirect) {
        url = trustedUrl(
          decodeHtml(refresh?.[1] ?? scriptRedirect[1] ?? scriptRedirect[2]),
          url,
        );
        continue;
      }
      return { url, html };
    }
    throw new WeDataError("数据鉴权跳转次数过多", "SSO_REDIRECT_ERROR");
  }

  async start(args = {}) {
    if (
      !["idle", "authenticated", "failed", "expired", "rejected"].includes(
        this.status,
      )
    )
      throw new WeDataError("已有快捷登录进行中", "LOGIN_BUSY");
    this.cancel();
    const generation = this.generation;
    this.status = "starting";
    try {
      return await this.initialize(args, generation);
    } catch (error) {
      if (generation === this.generation) this.cancel();
      throw error;
    }
  }

  async initialize({ username = null, mode = "native" }, generation) {
    this.mode = mode;
    this.controller = new AbortController();
    this.jar = new CookieJar();
    this.mp = this.mpFactory
      ? this.mpFactory(this.jar)
      : wrapper(
          axios.create({
            jar: this.jar,
            timeout: 30000,
            maxRedirects: 0,
            validateStatus: () => true,
            headers: { "User-Agent": USER_AGENT },
          }),
        );
    if (
      mode === "native" &&
      username &&
      (await this.restoreCheckpoint(username))
    ) {
      this.status = "logging_in";
      this.run(() => this.handoffData(generation), generation);
      return this.poll();
    }
    this.expiration = setTimeout(() => {
      this.cancel();
      this.status = mode === "qr" ? "expired" : "failed";
      if (mode !== "qr")
        this.error = new WeDataError(
          "快捷登录会话已超时，请重新开始",
          "DESKTOP_LOGIN_TIMEOUT",
        );
    }, this.timeout);
    this.expiration.unref?.();
    await this.mpRequest(MP + "/");
    const begin = await this.mpRequest(
      MP + "/cgi-bin/bizlogin?action=startlogin",
      {
        method: "POST",
        json: true,
        data: {
          userlang: "zh_CN",
          redirect_url: "",
          login_type: 3,
          sessionid: Date.now() + "" + Math.floor(Math.random() * 100),
        },
      },
    );
    this.ensureCurrent(generation);
    this.uuid = begin.data.uuid;
    if (!this.uuid)
      throw new WeDataError(
        "公众号登录会话创建失败",
        "MP_LOGIN_PROTOCOL_ERROR",
      );
    return mode === "qr"
      ? this.startQr(username, generation)
      : this.startDesktop(username, generation);
  }

  async startQr(username, generation) {
    const { image, pollUrl } = await createQrCode(
      this.mp,
      {
        ...APP,
        redirect_uri: SECOND_CHECK.redirect_uri,
        state: this.uuid,
      },
      this.controller.signal,
    );
    this.ensureCurrent(generation);
    this.status = "waiting";
    this.run(async () => {
      const code = await waitForQrCode(
        this.mp,
        pollUrl,
        this.controller.signal,
        (status) => {
          if (generation === this.generation) this.status = status;
        },
      );
      if (generation !== this.generation) return;
      if (code) await this.loadAccounts(code, username, generation);
      else clearTimeout(this.expiration);
    }, generation);
    return image;
  }

  async startDesktop(username, generation) {
    this.agent = new https.Agent({
      keepAlive: true,
      lookup: (_host, options, cb) =>
        options?.all
          ? cb(null, [{ address: "127.0.0.1", family: 4 }])
          : cb(null, "127.0.0.1", 4),
    });
    this.native = this.nativeFactory
      ? this.nativeFactory()
      : axios.create({
          proxy: false,
          httpsAgent: this.agent,
          maxRedirects: 0,
          validateStatus: () => true,
          headers: {
            Origin: "https://open.weixin.qq.com",
            Referer: "https://open.weixin.qq.com/",
            "Content-Type": "application/json",
            "User-Agent": USER_AGENT,
            "Sec-Fetch-Dest": "empty",
            "Sec-Fetch-Mode": "cors",
            "Sec-Fetch-Site": "same-site",
          },
        });
    let first;
    for (const port of PORTS) {
      this.port = port;
      try {
        await this.local("/api/authorize-preflight");
        first = await this.local("/api/check-login", {
          apiname: "qrconnectchecklogin",
          jsdata: { ...APP, redirect_uri: MP },
        });
        if (first.errcode === 0 && first.jsdata?.authorize_uuid) break;
      } catch {}
      first = null;
    }
    if (!first)
      throw new WeDataError(
        "本机桌面微信快捷登录不可用，请先登录微信",
        "DESKTOP_LOGIN_UNAVAILABLE",
      );
    const second = await this.local("/api/check-login", {
      apiname: "qrconnectchecklogin",
      jsdata: SECOND_CHECK,
    });
    if (second.errcode !== 0 || !second.jsdata?.authorize_uuid)
      throw new WeDataError(
        "第二次桌面微信登录检查失败",
        "DESKTOP_LOGIN_PROTOCOL_ERROR",
      );
    this.trace("checks", {
      first: first.errcode,
      second: second.errcode,
      differentTickets:
        first.jsdata.authorize_uuid !== second.jsdata.authorize_uuid,
    });
    this.status = "waiting_confirmation";
    this.run(async () => {
      const result = await this.local(
        "/api/authorize",
        {
          apiname: "qrconnectfastauthorize",
          jsdata: {
            ...SECOND_CHECK,
            data: JSON.stringify({ x: 780, y: 438.5 }),
            authorize_uuid: second.jsdata.authorize_uuid,
          },
        },
        Math.min(this.timeout, 180000),
      );
      if (generation !== this.generation) return;
      if (result.errcode !== 0)
        throw new WeDataError(
          `桌面微信授权错误码 ${result.errcode ?? "unknown"}`,
          result.errcode === 10050
            ? "DESKTOP_LOGIN_REJECTED"
            : "DESKTOP_LOGIN_FAILED",
        );
      const redirect = trustedUrl(result.jsdata?.redirect_url);
      const code = new URL(redirect).searchParams.get("code");
      if (!code)
        throw new WeDataError(
          "桌面微信未返回授权码",
          "DESKTOP_LOGIN_PROTOCOL_ERROR",
        );
      await this.loadAccounts(code, username, generation);
    }, generation);
    return this.poll();
  }

  async loadAccounts(code, username, generation) {
    this.status = "logging_in";
    const response = await this.mpRequest(
      MP + "/cgi-bin/oauthlogin?action=oauthlogin",
      {
        method: "POST",
        json: true,
        allowedReturns: [0],
        data: { code, state: this.uuid },
      },
    );
    if (generation !== this.generation) return;
    this.accounts = (response.data.wxa_list?.list ?? []).filter(
      (account) => account?.username,
    );
    if (!this.accounts.length)
      throw new WeDataError(
        "本次微信授权没有可登录的小程序",
        "NO_LOGIN_ACCOUNT",
      );
    const preferred = this.accounts.find(
      (account) => account.username === username,
    );
    if (preferred) await this.complete(preferred, generation);
    else this.status = "choose_account";
  }

  getAccount(username) {
    const account = this.accounts.find((a) => a.username === username);
    if (!account)
      throw new WeDataError("账号不在本次登录列表中", "INVALID_ACCOUNT");
    return account;
  }

  select(username) {
    if (this.status !== "choose_account")
      throw new WeDataError("当前不处于账号选择阶段", "LOGIN_STATE_ERROR");
    const account = this.getAccount(username);
    this.status = "logging_in";
    this.run(() => this.complete(account, this.generation));
    return this.poll();
  }

  async complete(account, generation) {
    this.status = "logging_in";
    const selected = await this.mpRequest(
      MP + "/cgi-bin/oauthlogin?action=oauthselect",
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
    if (generation !== this.generation)
      throw new WeDataError("登录已取消", "LOGIN_CANCELLED");
    this.selectedAccount = account;
    if (selected.data.need_check_pwd) {
      const { username, password } = this.getCredentials();
      if (
        password &&
        (!username?.trim() || username.trim() === account.username)
      ) {
        this.status = "password_required";
        await this.verifyPasswordHash(hashPassword(password), generation);
      } else {
        await this.startPasswordBridge(generation);
        this.ensureCurrent(generation);
        this.status = "password_required";
      }
      return;
    }
    if (
      selected.data.need_set_pwd ||
      selected.data.set_email ||
      selected.data.base_resp.ret === 200135
    )
      throw new WeDataError(
        "公众号需要设置密码或邮箱，请改用浏览器登录方式完成官方操作",
        "ADDITIONAL_VERIFICATION_REQUIRED",
      );
    await this.finishLogin(generation);
  }

  closePasswordBridge() {
    const server = this.passwordServer,
      directory = this.passwordDirectory;
    this.passwordServer = null;
    this.passwordDirectory = null;
    this.passwordCommand = null;
    if (server)
      server.close(() => {
        if (directory) void fs.rm(directory, { recursive: true, force: true });
      });
    else if (directory) void fs.rm(directory, { recursive: true, force: true });
  }

  async startPasswordBridge(generation) {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "wedata-login-"));
    if (generation !== this.generation) {
      await fs.rm(directory, { recursive: true, force: true });
      this.ensureCurrent(generation);
    }
    this.passwordDirectory = directory;
    await fs.chmod(directory, 0o700);
    this.ensureCurrent(generation);
    const socketPath = path.join(this.passwordDirectory, "verify.sock");
    this.passwordServer = net.createServer((socket) => {
      socket.setTimeout(120000, () => socket.destroy());
      let input = "",
        handling = false;
      socket.on("error", () => {});
      socket.on("data", async (chunk) => {
        if (handling) return;
        input += chunk.toString("utf8");
        if (input.length > 1024) {
          socket.destroy();
          return;
        }
        if (!input.includes("\n")) return;
        handling = true;
        try {
          const request = JSON.parse(input.split("\n")[0]);
          input = "";
          if (
            request.type !== "verify_password" ||
            generation !== this.generation
          )
            throw new WeDataError("验证会话无效", "LOGIN_STATE_ERROR");
          const hash = request.hash;
          request.hash = "";
          await this.verifyPasswordHash(hash, generation);
          socket.end(JSON.stringify({ ok: true, status: this.status }) + "\n");
        } catch (error) {
          socket.end(
            JSON.stringify({
              ok: false,
              code:
                error instanceof WeDataError
                  ? error.code
                  : "PASSWORD_VERIFY_FAILED",
              message:
                error instanceof WeDataError ? error.message : "密码验证失败",
            }) + "\n",
          );
        }
      });
    });
    await new Promise((resolve, reject) => {
      this.passwordServer.once("error", reject);
      this.passwordServer.listen(socketPath, resolve);
    });
    await fs.chmod(socketPath, 0o600);
    this.ensureCurrent(generation);
    const helper = new URL("../scripts/verify-password.mjs", import.meta.url);
    const quote = (s) => "'" + s.replace(/'/g, "'\\''") + "'";
    this.passwordCommand = `${quote(process.execPath)} ${quote(decodeURIComponent(helper.pathname))} ${quote(socketPath)}`;
  }

  async verifyPasswordHash(hash, generation = this.generation) {
    if (
      this.status !== "password_required" ||
      generation !== this.generation ||
      !/^[a-f0-9]{32}$/.test(hash)
    )
      throw new WeDataError("密码验证状态或参数无效", "LOGIN_STATE_ERROR");
    this.status = "verifying_password";
    let verified = false;
    try {
      const result = await this.mpRequest(
        MP + "/cgi-bin/oauthlogin?action=oauthcheckpwd",
        {
          method: "POST",
          json: true,
          allowedReturns: [0, 200132, 200008, 200138],
          data: {
            username: this.selectedAccount.username,
            pwd: hash,
            acct_type: this.selectedAccount.acct_type * 1 || 0,
          },
        },
      );
      hash = "";
      const code = result.data.base_resp.ret;
      if (code === 200132)
        throw new WeDataError(
          "官网提示密码错误，请重新输入",
          "PASSWORD_INCORRECT",
        );
      if (code === 200008)
        throw new WeDataError(
          "官网要求验证码，请改用 browser 登录方式完成",
          "CAPTCHA_REQUIRED",
        );
      if (code === 200138)
        throw new WeDataError("官网提示操作频繁，请稍后重试", "RATE_LIMITED");
      this.ensureCurrent(generation);
      verified = true;
      this.status = "logging_in";
      await this.finishLogin(generation);
    } catch (error) {
      if (generation === this.generation) {
        if (verified) {
          this.error =
            error instanceof WeDataError
              ? error
              : new WeDataError("后续数据鉴权失败", "WEDATA_SSO_FAILED");
          this.status = "failed";
          clearTimeout(this.expiration);
          this.closePasswordBridge();
        } else this.status = "password_required";
      }
      throw error;
    }
  }

  async clearCheckpoint() {
    if (this.checkpointFile) await fs.rm(this.checkpointFile, { force: true });
  }

  async saveCheckpoint(homeUrl, generation) {
    if (!this.checkpointFile) return;
    await this.owner.exclusive(async () => {
      if (generation !== this.generation)
        throw new WeDataError("登录已取消", "LOGIN_CANCELLED");
      await fs.mkdir(path.dirname(this.checkpointFile), {
        recursive: true,
        mode: 0o700,
      });
      const temporary = this.checkpointFile + "." + process.pid + ".tmp";
      await fs.writeFile(
        temporary,
        JSON.stringify({
          jar: await this.jar.serialize(),
          homeUrl: trustedUrl(homeUrl),
          username: this.selectedAccount.username,
        }),
        { mode: 0o600 },
      );
      await fs.chmod(temporary, 0o600);
      await fs.rename(temporary, this.checkpointFile);
    });
  }

  async restoreCheckpoint(username) {
    if (!this.checkpointFile) return false;
    let saved;
    try {
      saved = JSON.parse(await fs.readFile(this.checkpointFile, "utf8"));
    } catch (error) {
      if (error.code === "ENOENT") return false;
      throw new WeDataError("无法读取公众号会话文件", "MP_SESSION_FILE_ERROR");
    }
    if (saved.username !== username) return false;
    this.jar = CookieJar.deserializeSync(saved.jar);
    this.mp = this.mpFactory
      ? this.mpFactory(this.jar)
      : wrapper(
          axios.create({
            jar: this.jar,
            timeout: 30000,
            maxRedirects: 0,
            validateStatus: () => true,
            headers: { "User-Agent": USER_AGENT },
          }),
        );
    this.home = await this.follow(trustedUrl(saved.homeUrl));
    if (/pages\/login\/loginpage\//.test(this.home.html)) {
      await this.clearCheckpoint();
      return false;
    }
    this.selectedAccount = { username: saved.username };
    this.trace("resumed_mp_session", { path: new URL(this.home.url).pathname });
    return true;
  }

  async finishLogin(generation) {
    const login = await this.mpRequest(MP + "/cgi-bin/bizlogin?action=login", {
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
    });
    if (!login.data.redirect_url)
      throw new WeDataError("公众号未返回登录主页", "MP_LOGIN_PROTOCOL_ERROR");
    if (generation !== this.generation)
      throw new WeDataError("登录已取消", "LOGIN_CANCELLED");
    await this.saveCheckpoint(login.data.redirect_url, generation);
    const home = await this.follow(login.data.redirect_url, generation);
    this.ensureCurrent(generation);
    this.home = home;
    await this.handoffData(generation);
  }

  async handoffData(generation) {
    this.trace("mp_home", {
      path: new URL(this.home.url).pathname,
      length: this.home.html.length,
      scripts: [
        ...this.home.html.matchAll(/<script[^>]*src=["']?([^"'\s>]+)/gi),
      ]
        .map((m) => m[1].split("?")[0])
        .slice(0, 25),
      labels: [...this.home.html.matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/gi)]
        .map((m) => m[1].replace(/<[^>]+>/g, " ").trim())
        .filter((s) => /数据|分析/.test(s))
        .slice(0, 10),
    });
    const entry = dataEntry(this.home.html, this.home.url);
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
        await this.jar.getCookies(WEDATA + "/mp2/cgi/realtimelog/mini/search")
      ).map((c) => c.key),
    });
    const candidate = this.candidateFactory();
    candidate.reset(this.jar);
    const auth = await candidate.authStatus();
    if (!auth.authenticated)
      throw new WeDataError(
        "公众号登录成功，但 We分析鉴权未完成",
        "WEDATA_SSO_FAILED",
      );
    await this.owner.exclusive(async () => {
      if (generation !== this.generation) return;
      const previous = this.owner.jar;
      try {
        this.owner.reset(this.jar);
        await this.owner.save();
      } catch {
        this.owner.reset(previous);
        throw new WeDataError(
          "保存新会话失败，原会话已保留",
          "SESSION_SAVE_ERROR",
        );
      }
      this.weDataAccounts = auth.accounts ?? [];
      this.status = "authenticated";
      this.agent?.destroy();
      clearTimeout(this.expiration);
      this.closePasswordBridge();
    });
  }
}

// Keep the existing import available to desktop login callers.
export { MpLogin as NativeDesktopLogin };
