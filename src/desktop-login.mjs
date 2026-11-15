import { chromium } from "playwright-core";
import { Cookie, CookieJar } from "tough-cookie";
import { WeDataClient, WeDataError } from "./client.mjs";

const MP = "https://mp.weixin.qq.com";
const WEDATA = "https://wedata.weixin.qq.com";

export function trustedUrl(value, base = MP) {
  const url = new URL(value, base);
  if (
    url.protocol !== "https:" ||
    !["mp.weixin.qq.com", "wedata.weixin.qq.com"].includes(url.hostname) ||
    url.username ||
    url.password ||
    url.port
  ) {
    throw new WeDataError("鉴权跳转地址不受支持", "UNTRUSTED_REDIRECT");
  }
  return url.href;
}

/** Import only cookies applicable to WeData; the personal browser is never read. */
export async function weDataCookieJar(cookies) {
  const jar = new CookieJar();
  for (const cookie of cookies) {
    const domain = cookie.domain.replace(/^\./, "");
    if (!["wedata.weixin.qq.com", "weixin.qq.com"].includes(domain)) continue;
    await jar.setCookie(
      new Cookie({
        key: cookie.name,
        value: cookie.value,
        domain,
        path: cookie.path,
        secure: cookie.secure,
        httpOnly: cookie.httpOnly,
        hostOnly: !cookie.domain.startsWith("."),
        ...(cookie.expires > 0
          ? { expires: new Date(cookie.expires * 1000) }
          : {}),
        ...(cookie.sameSite ? { sameSite: cookie.sameSite.toLowerCase() } : {}),
      }),
      WEDATA + cookie.path,
    );
  }
  return jar;
}

export class DesktopLogin {
  constructor(
    owner,
    {
      launch = (options) => chromium.launch(options),
      candidateFactory = () =>
        new WeDataClient({
          codec: owner.codec,
          httpFactory: owner.httpFactory,
        }),
      timeout = 300000,
    } = {},
  ) {
    this.owner = owner;
    this.launch = launch;
    this.candidateFactory = candidateFactory;
    this.timeout = timeout;
    this.generation = 0;
    this.status = "idle";
    this.accounts = [];
  }

  cancel() {
    this.generation++;
    this.status = "idle";
    this.accounts = [];
    this.error = null;
    const browser = this.browser;
    this.browser = null;
    if (browser) this.closing = browser.close().catch(() => {});
  }

  async start({ username = null } = {}) {
    if (!["idle", "authenticated", "failed"].includes(this.status))
      throw new WeDataError("已有桌面微信登录进行中", "LOGIN_BUSY");
    this.cancel();
    await this.closing;
    const generation = this.generation;
    try {
      this.browser = await this.launch({
        channel: process.env.WEDATA_BROWSER_CHANNEL || "msedge",
        headless: false,
      });
      this.context = await this.browser.newContext({ locale: "zh-CN" });
      this.page = await this.context.newPage();
      await this.page.goto(MP, {
        waitUntil: "domcontentloaded",
        timeout: 30000,
      });
    } catch {
      this.cancel();
      throw new WeDataError(
        "无法启动独立登录浏览器，请安装 Microsoft Edge 或通过 WEDATA_BROWSER_CHANNEL=chrome 使用 Chrome",
        "LOGIN_BROWSER_UNAVAILABLE",
      );
    }
    this.status = "waiting_browser_confirmation";
    this.fastRequested = false;
    this.switchedFast = false;
    this.dataOpened = false;
    this.preferredUsername = username;
    this.pending = this.monitor(generation)
      .catch((error) => {
        if (generation !== this.generation) return;
        this.error =
          error instanceof WeDataError
            ? error
            : new WeDataError(
                "快捷登录未完成，请重试或使用扫码登录",
                "DESKTOP_LOGIN_FAILED",
              );
        this.status = "failed";
      })
      .finally(async () => {
        if (generation === this.generation && this.browser) {
          await this.browser.close().catch(() => {});
          this.browser = null;
        }
      });
    return this.poll();
  }

  poll() {
    if (this.error) throw this.error;
    const messages = {
      waiting_browser_confirmation:
        "请查看独立官方登录窗口，选择微信快捷登录；若浏览器询问本地网络访问，请按需允许，然后在桌面微信确认。",
      waiting_confirmation: "请在桌面微信中确认登录。",
      additional_verification_required:
        "公众号需要额外验证，请在独立的官方登录窗口自行完成。",
    };
    return {
      status: this.status,
      authenticated: this.status === "authenticated",
      ...(this.status === "choose_account" ? { accounts: this.accounts } : {}),
      ...(messages[this.status] ? { message: messages[this.status] } : {}),
    };
  }

  async loginState() {
    return this.page.evaluate(() => {
      const vm = window.vm;
      const groups = vm?.$store?.state?.main?.accountList ?? [];
      return {
        extraVerification: !!(
          vm?.ifShowOAuthCheckPwdDialog || vm?.ifShowOAuthSetPwdDialog
        ),
        choosing: !!vm?.ifShowAccountListDialog,
        accounts: groups.flatMap((group) =>
          (group.list ?? []).map((account) => ({
            username: account.username,
            name: account.nickname ?? account.nick_name ?? account.name ?? "",
            type:
              (account.accountTypeName ?? group.accountTypeName) === "小程序"
                ? "mini_program"
                : "official_account",
          })),
        ),
      };
    });
  }

  async select(username) {
    if (this.status !== "choose_account")
      throw new WeDataError("当前不处于账号选择阶段", "LOGIN_STATE_ERROR");
    if (!this.accounts.some((account) => account.username === username))
      throw new WeDataError("账号不在本次快捷登录列表中", "INVALID_ACCOUNT");
    await this.page.evaluate((username) => {
      const vm = window.vm;
      const groups = vm?.$store?.state?.main?.accountList ?? [];
      const account = groups
        .flatMap((group) => group.list ?? [])
        .find((account) => account.username === username);
      if (
        !account ||
        typeof vm.setSelectedLoginAccount !== "function" ||
        typeof vm.loginAccount !== "function"
      )
        throw new Error("Login page protocol changed");
      vm.setSelectedLoginAccount(account);
      vm.loginAccount();
    }, username);
    this.status = "logging_in";
    return this.poll();
  }

  async openData(page) {
    const link = page.getByRole("link", { name: "数据", exact: true }).first();
    if (await link.isVisible()) {
      await link.click({ timeout: 10000 });
    } else {
      const href = await page.evaluate(
        () =>
          [...document.querySelectorAll("a")].find((a) =>
            /wedata/i.test(a.href),
          )?.href ?? null,
      );
      if (!href)
        throw new WeDataError(
          "未找到公众号主页的数据入口",
          "SSO_LINK_NOT_FOUND",
        );
      await page.goto(trustedUrl(href), {
        waitUntil: "domcontentloaded",
        timeout: 30000,
      });
    }
    this.dataOpened = true;
    this.status = "logging_in";
  }

  async adopt(generation) {
    const cookies = await this.context.cookies(
      WEDATA + "/mp2/cgi/realtimelog/mini/search",
    );
    const jar = await weDataCookieJar(cookies);
    const candidate = this.candidateFactory();
    candidate.reset(jar);
    const status = await candidate.authStatus();
    if (!status.authenticated) return false;
    await this.owner.exclusive(async () => {
      if (generation !== this.generation) return;
      const previousJar = this.owner.jar;
      try {
        this.owner.reset(jar);
        await this.owner.save();
      } catch {
        this.owner.reset(previousJar);
        throw new WeDataError("无法保存快捷登录会话，原会话已保留", "SESSION_SAVE_ERROR");
      }
      this.status = "authenticated";
    });
    return this.status === "authenticated";
  }

  async step(generation) {
    const pages = this.context.pages();
    const wedata = pages.find((page) => {
      try {
        return new URL(page.url()).origin === WEDATA;
      } catch {
        return false;
      }
    });
    if (wedata) {
      if (await this.adopt(generation)) return true;
      this.status = "logging_in";
      return false;
    }
    const current = new URL(this.page.url());
    if (
      current.hostname === "mp.weixin.qq.com" &&
      current.searchParams.has("token")
    ) {
      if (!this.dataOpened) await this.openData(this.page);
      return false;
    }
    const state = await this.loginState();
    if (state.extraVerification) {
      this.status = "additional_verification_required";
      return false;
    }
    if (
      state.choosing &&
      state.accounts.length &&
      this.status !== "logging_in"
    ) {
      this.accounts = state.accounts;
      this.status = "choose_account";
      const mini = this.accounts.filter(
        (account) => account.type === "mini_program",
      );
      if (this.preferredUsername) await this.select(this.preferredUsername);
      else if (mini.length === 1) await this.select(mini[0].username);
      return false;
    }
    if (!this.fastRequested) {
      for (const frame of this.page.frames()) {
        if (!frame.url().startsWith("https://open.weixin.qq.com/")) continue;
        const button = frame
          .locator("button.js_quick_login_btn:visible")
          .first();
        if (await button.isVisible()) {
          await button.click({ timeout: 5000 });
          this.fastRequested = true;
          this.status = "waiting_confirmation";
          return false;
        }
      }
      if (!this.switchedFast) {
        const switcher = this.page
          .getByRole("link", { name: "微信快捷登录", exact: true })
          .first();
        if (await switcher.isVisible()) {
          await switcher.click({ timeout: 5000 });
          this.switchedFast = true;
        }
      }
    }
    return false;
  }

  async monitor(generation) {
    const deadline = Date.now() + this.timeout;
    while (generation === this.generation && Date.now() < deadline) {
      try {
        if (await this.step(generation)) return;
      } catch (error) {
        if (
          !/Execution context was destroyed|Frame was detached/.test(
            error.message ?? "",
          )
        )
          throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    if (generation === this.generation)
      throw new WeDataError(
        "桌面微信快捷登录超时，可重新登录或使用扫码方式",
        "DESKTOP_LOGIN_TIMEOUT",
      );
  }
}
