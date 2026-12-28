import { assertPrivateSession } from "./private-session.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { AuthManager } from "../src/auth/auth-manager.js";
import { resolveDataEntry } from "../src/auth/mp-login.js";
import type { AuthStatusResult, PasswordCredentials } from "../src/auth/types.js";
import { MP_ORIGIN, WEDATA_ORIGIN } from "../src/core/constants.js";
import { WeDataError } from "../src/core/errors.js";
import { SerialQueue } from "../src/core/mutex.js";
import {
  WeDataTransport,
  type HttpRequestConfig,
  type HttpResponse,
} from "../src/core/transport.js";

const ok = (data: Record<string, unknown> = {}): HttpResponse => ({
  status: 200,
  headers: {},
  data: { base_resp: { ret: 0 }, ...data },
});

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

interface RawMiniProgram {
  username: string;
  appid?: string;
  nickname?: string;
  email?: string;
  acct_type?: number;
}

function fixture({
  needPassword = false,
  needSetPassword = false,
  setEmail = false,
  selectRet = 0,
  verified = true,
  verifiedUsername = undefined as string | null | undefined,
  verifiedAppid = undefined as string | undefined,
  beforeHomepage = undefined as ((signal: AbortSignal) => Promise<void>) | undefined,
  timeout = 300000,
  handoffGate = null as Promise<void> | null,
  sessionFile = null as string | null,
  authorizeGate = null as Promise<void> | null,
  qrStatuses = [405] as Array<number | Promise<number>>,
  miniPrograms = [
    {
      username: "allowed",
      appid: "wx-allowed",
      nickname: "测试小程序",
      email: "synthetic@example.com",
      acct_type: 3,
    },
    { username: "other", nickname: "另一个小程序" },
  ] as RawMiniProgram[],
  getCredentials = (() => ({})) as () => PasswordCredentials,
} = {}) {
  const nativeCalls: HttpRequestConfig[] = [];
  const mpCalls: HttpRequestConfig[] = [];
  const transport = new WeDataTransport({ sessionFile });
  let saves = 0;
  let passwordCode = 0;
  let selectedUsername = "allowed";

  const originalSave = transport.save.bind(transport);
  transport.save = async (...args) => {
    const committed = await originalSave(...args);
    if (committed) saves++;
    return committed;
  };

  const auth = new AuthManager(transport, new SerialQueue(), {
    getCredentials,
    timeout,
    nativeFactory: () => ({
      request: async <T = unknown>(args: HttpRequestConfig) => {
        nativeCalls.push(args);
        const respond = (res: HttpResponse): HttpResponse<T> =>
          res as unknown as HttpResponse<T>;
        if (args.method === "OPTIONS") {
          return respond({ status: 200, data: "", headers: {} });
        }
        if (args.url.endsWith("check-login")) {
          const jsdata = (args.data as { jsdata: { redirect_uri: string } })
            .jsdata;
          return respond({
            status: 200,
            headers: {},
            data: {
              errcode: 0,
              jsdata: {
                authorize_uuid:
                  jsdata.redirect_uri === MP_ORIGIN
                    ? "first-ticket"
                    : "second-ticket",
              },
            },
          });
        }
        if (authorizeGate) await authorizeGate;
        return respond({
          status: 200,
          headers: {},
          data: {
            errcode: 0,
            jsdata: {
              redirect_url: `${MP_ORIGIN}/cgi-bin/mpfastlogin?code=synthetic`,
            },
          },
        });
      },
    }),
    mpFactory: (jar) => ({
      request: async <T = unknown>(args: HttpRequestConfig) => {
        mpCalls.push(args);
        const respond = (res: HttpResponse): HttpResponse<T> =>
          res as unknown as HttpResponse<T>;
        const url = new URL(args.url);
        const action = url.searchParams.get("action");
        if (action === "startlogin") {
          return respond(ok({ uuid: "mp-session" }));
        }
        if (url.pathname === "/connect/qrconnect") {
          return respond({
            status: 200,
            headers: {},
            data: '<img src="/connect/qrcode/scan-uuid"><script>var usenewdomain = "1"</script>',
          });
        }
        if (url.pathname === "/connect/qrcode/scan-uuid") {
          return respond({
            status: 200,
            headers: { "content-type": "image/jpeg" },
            data: Buffer.from("qr"),
          });
        }
        if (url.pathname === "/connect/l/qrconnect") {
          const status = await qrStatuses.shift();
          return respond({
            status: 200,
            headers: {},
            data: `window.wx_errcode=${status};window.wx_code='${status === 405 ? "qr-code" : ""}';`,
          });
        }
        if (action === "oauthlogin") {
          return respond(
            ok({
              wxa_list: { list: miniPrograms },
              biz_list: { list: [{ username: "official" }] },
              service_biz_list: { list: [{ username: "service" }] },
              wxproduct_list: { list: [{ username: "shop" }] },
            }),
          );
        }
        if (action === "oauthselect") {
          selectedUsername = new URLSearchParams(String(args.data)).get("username")!;
          return respond({
            status: 200,
            headers: {},
            data: {
              base_resp: { ret: selectRet },
              need_check_pwd: needPassword,
              need_set_pwd: needSetPassword,
              set_email: setEmail,
            },
          });
        }
        if (action === "oauthcheckpwd") {
          return respond({
            status: 200,
            headers: {},
            data: { base_resp: { ret: passwordCode } },
          });
        }
        if (action === "login") {
          return respond(
            ok({
              redirect_url: "/wxamp/index/index?token=synthetic",
            }),
          );
        }
        if (url.pathname === "/wxamp/index/index") {
          await beforeHomepage?.(args.signal!);
          return respond({
            status: 200,
            headers: {},
            data: '<div id="app"></div><script src="https://res.wx.qq.com/app.js"></script>',
          });
        }
        if (url.pathname === "/wxamp/wedata/login") {
          if (handoffGate) await handoffGate;
          return respond({
            status: 302,
            headers: { location: `${WEDATA_ORIGIN}/mp2` },
            data: "",
          });
        }
        if (url.origin === WEDATA_ORIGIN) {
          await jar.setCookie(
            "wedatatoken=synthetic; Path=/; Secure; HttpOnly",
            WEDATA_ORIGIN,
          );
          return respond({
            status: 200,
            headers: {},
            data: "<div>WeData</div>",
          });
        }
        return respond({
          status: 200,
          headers: {},
          data: "<div>login</div>",
        });
      },
    }),
    verifyCandidate: async (): Promise<AuthStatusResult> =>
      verified
        ? {
            authenticated: true,
            current_account: {
              appid: verifiedAppid ?? `wx-${verifiedUsername ?? selectedUsername}`,
              username: verifiedUsername === undefined ? selectedUsername : verifiedUsername,
              name: miniPrograms.find(({ username }) => username === selectedUsername)?.nickname ?? "",
            },
            switchable_accounts: [
              { appid: "wx-allowed", name: "测试小程序" },
              { appid: "wx-other", name: "另一个小程序" },
            ],
          }
        : { authenticated: false, status: "login_required" },
  });

  return {
    transport,
    auth,
    desktop: auth.mpLogin,
    nativeCalls,
    mpCalls,
    saves: () => saves,
    setPasswordCode: (code: number) => {
      passwordCode = code;
    },
  };
}

test("desktop login checks both callback contexts in order and authorizes with the second ticket", async () => {
  const f = fixture();
  try {
    await f.auth.startDesktopLogin({ username: "allowed" });
    await f.desktop.pending;
    const checks = f.nativeCalls.filter((call) =>
      call.url.endsWith("check-login"),
    );
    assert.equal(checks.length, 2);
    const firstData = checks[0]?.data as {
      jsdata: { redirect_uri: string; state?: string };
    };
    const secondData = checks[1]?.data as {
      jsdata: { redirect_uri: string; state?: string };
    };
    assert.equal(firstData.jsdata.redirect_uri, MP_ORIGIN);
    assert.equal("state" in firstData.jsdata, false);
    assert.equal(
      secondData.jsdata.redirect_uri,
      `${MP_ORIGIN}/cgi-bin/mpfastlogin`,
    );
    assert.equal(secondData.jsdata.state, "undefined");

    const authorize = f.nativeCalls.find(
      (call) => call.method === "POST" && call.url.endsWith("authorize"),
    );
    const authorizeData = authorize?.data as {
      jsdata: { authorize_uuid: string; data: string };
    };
    assert.equal(authorizeData.jsdata.authorize_uuid, "second-ticket");
    assert.equal(authorizeData.jsdata.data, JSON.stringify({ x: 780, y: 438.5 }));

    const state = f.auth.pollLogin();
    assert.equal(state.mode, "desktop");
    assert.equal(state.status, "authenticated");
    assert.equal(state.authenticated, true);
    assert.equal(state.selected_username, "allowed");
    assert.deepEqual(state.current_account, {
      appid: "wx-allowed",
      username: "allowed",
      name: "测试小程序",
    });
    assert.deepEqual(state.switchable_accounts, [
      { appid: "wx-allowed", name: "测试小程序" },
      { appid: "wx-other", name: "另一个小程序" },
    ]);
    assert.equal(f.saves(), 1);
  } finally {
    f.auth.dispose();
  }
});

test("dynamic wxamp homepage resolves the official server-side WeData entry", () => {
  const result = new URL(
    resolveDataEntry(
      '<div id="app"></div>',
      `${MP_ORIGIN}/wxamp/index/index?token=synthetic`,
    ),
  );
  assert.equal(result.pathname, "/wxamp/wedata/login");
  assert.equal(result.searchParams.get("token"), "synthetic");
  assert.equal(result.searchParams.get("source"), "2");
  assert.equal(
    resolveDataEntry(
      '<a href="/wxamp/wedata/login?token=synthetic&amp;source=2"><span>数据</span></a>',
      MP_ORIGIN,
    ),
    result.href,
  );
  assert.throws(
    () => resolveDataEntry('<a href="https://foreign.example/">数据</a>', MP_ORIGIN),
    (error: unknown) =>
      error instanceof WeDataError && error.code === "UNTRUSTED_REDIRECT",
  );
});

test("a configured username never selects a mini program; its password works after selection", async () => {
  const password = " synthetic-long-password ";
  const f = fixture({
    needPassword: true,
    getCredentials: () => ({ username: " allowed ", password }),
  });
  try {
    await f.auth.startDesktopLogin();
    await f.desktop.pending;
    assert.equal(f.desktop.status, "choose_account");
    assert.ok(!f.mpCalls.some((call) => call.url.includes("oauthselect")));

    f.auth.selectLoginAccount("allowed");
    await f.desktop.pending;
    assert.equal(f.desktop.status, "authenticated");

    const verification = f.mpCalls.find((call) =>
      call.url.includes("oauthcheckpwd"),
    );
    const payload = new URLSearchParams(String(verification?.data ?? ""));
    assert.equal(payload.get("username"), "allowed");
    assert.equal(
      payload.get("pwd"),
      createHash("md5").update(password.slice(0, 16)).digest("hex"),
    );
    assert.equal(JSON.stringify(f.auth.pollLogin()).includes(password), false);
  } finally {
    f.auth.dispose();
  }
});

test("an explicit account takes precedence and credentials refresh for each login", async () => {
  const configuration = { username: "allowed", password: "synthetic-first" };
  const f = fixture({
    needPassword: true,
    getCredentials: () => configuration,
  });
  try {
    await f.auth.startDesktopLogin({ username: "allowed" });
    await f.desktop.pending;
    configuration.password = "synthetic-second";
    await f.auth.startDesktopLogin({ username: "allowed" });
    await f.desktop.pending;
    const requests = f.mpCalls.filter((call) =>
      call.url.includes("oauthcheckpwd"),
    );
    assert.equal(requests.length, 2);
    assert.equal(
      new URLSearchParams(String(requests[0]?.data ?? "")).get("username"),
      "allowed",
    );
    assert.equal(
      new URLSearchParams(String(requests[0]?.data ?? "")).get("pwd"),
      createHash("md5").update("synthetic-first").digest("hex"),
    );
    assert.equal(
      new URLSearchParams(String(requests[1]?.data ?? "")).get("pwd"),
      createHash("md5").update("synthetic-second").digest("hex"),
    );
  } finally {
    f.auth.dispose();
  }
});

test("an incorrect configured password reports an error after one attempt", async () => {
  const f = fixture({
    needPassword: true,
    getCredentials: () => ({
      username: "allowed",
      password: "synthetic-incorrect",
    }),
  });
  f.setPasswordCode(200132);
  try {
    await f.auth.startDesktopLogin({ username: "allowed" });
    await f.desktop.pending;
    assert.equal(f.desktop.status, "failed");
    assert.equal(f.desktop.error?.code, "PASSWORD_INCORRECT");
    assert.equal(
      f.mpCalls.filter((call) => call.url.includes("oauthcheckpwd")).length,
      1,
    );
    assert.equal(
      f.desktop.error?.message.includes("synthetic-incorrect"),
      false,
    );
  } finally {
    f.auth.dispose();
  }
});

test("configured passwords and digests stay out of persisted MP sessions", async () => {
  const directory = await fs.mkdtemp(
    path.join(os.tmpdir(), "wedata-env-session-test-"),
  );
  const sessionFile = path.join(directory, "session.json");
  const password = "synthetic-secret";
  const f = fixture({
    needPassword: true,
    sessionFile,
    getCredentials: () => ({ username: "allowed", password }),
  });
  try {
    await f.auth.startDesktopLogin({ username: "allowed" });
    await f.desktop.pending;
    const saved = await fs.readFile(`${sessionFile}.mp`, "utf8");
    assert.equal(saved.includes(password), false);
    assert.equal(
      saved.includes(createHash("md5").update(password).digest("hex")),
      false,
    );
  } finally {
    f.auth.dispose();
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test("unknown account and a failed SSO cannot replace the currently active session", async () => {
  const f = fixture({ verified: false });
  const before = f.transport.jar;
  try {
    await f.auth.startDesktopLogin();
    await f.desktop.pending;
    assert.equal(f.desktop.status, "choose_account");
    assert.throws(
      () => f.auth.selectLoginAccount("foreign"),
      (error: unknown) =>
        error instanceof WeDataError && error.code === "INVALID_ACCOUNT",
    );
    f.auth.selectLoginAccount("allowed");
    await f.desktop.pending;
    assert.equal(f.desktop.error?.code, "WEDATA_SSO_FAILED");
    assert.equal(f.transport.jar, before);
    assert.equal(f.saves(), 0);
  } finally {
    f.auth.dispose();
  }
});

test("cancellation before desktop confirmation prevents OAuth and session adoption", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const f = fixture({ authorizeGate: gate });
  const before = f.transport.jar;
  await f.auth.startDesktopLogin({ username: "allowed" });
  const pending = f.desktop.pending;
  f.desktop.cancel();
  release();
  await pending;
  assert.equal(f.desktop.status, "idle");
  assert.equal(f.transport.jar, before);
  assert.equal(
    f.mpCalls.some((call) => call.url.includes("action=oauthlogin")),
    false,
  );
});

test("missing password fails fast with PASSWORD_REQUIRED and upstream password codes are mapped", async () => {
  const missing = fixture({ needPassword: true });
  try {
    await missing.auth.startDesktopLogin({ username: "allowed" });
    await missing.desktop.pending;
    assert.equal(missing.desktop.status, "failed");
    assert.equal(missing.desktop.error?.code, "PASSWORD_REQUIRED");
    assert.throws(
      () => missing.auth.pollLogin(),
      (error: unknown) =>
        error instanceof WeDataError && error.code === "PASSWORD_REQUIRED",
    );
    assert.equal(
      missing.mpCalls.some((call) => call.url.includes("oauthcheckpwd")),
      false,
    );
    assert.equal(missing.saves(), 0);
  } finally {
    missing.auth.dispose();
  }

  for (const [retCode, expectedCode] of [
    [200132, "PASSWORD_INCORRECT"],
    [200008, "CAPTCHA_REQUIRED"],
    [200138, "RATE_LIMITED"],
  ] as const) {
    const f = fixture({
      needPassword: true,
      getCredentials: () => ({ username: "allowed", password: "synthetic" }),
    });
    f.setPasswordCode(retCode);
    try {
      await f.auth.startDesktopLogin({ username: "allowed" });
      await f.desktop.pending;
      assert.equal(f.desktop.status, "failed");
      assert.equal(f.desktop.error?.code, expectedCode);
      const request = f.mpCalls.find((call) =>
        call.url.includes("oauthcheckpwd"),
      );
      const payload = new URLSearchParams(String(request?.data ?? ""));
      assert.equal(payload.get("acct_type"), "3");
      assert.equal(payload.has("verify_ticket"), false);
      assert.equal(f.saves(), 0);
    } finally {
      f.auth.dispose();
    }
  }
});

test("additional verification requirements map to ADDITIONAL_VERIFICATION_REQUIRED", async () => {
  for (const opts of [
    { needSetPassword: true },
    { setEmail: true },
    { selectRet: 200135 },
  ]) {
    const f = fixture(opts);
    try {
      await f.auth.startDesktopLogin({ username: "allowed" });
      await f.desktop.pending;
      assert.equal(f.desktop.status, "failed");
      assert.equal(f.desktop.error?.code, "ADDITIONAL_VERIFICATION_REQUIRED");
      assert.equal(f.saves(), 0);
    } finally {
      f.auth.dispose();
    }
  }
});

test("successful password verification followed by an SSO failure is not reported as a bad password", async () => {
  const f = fixture({
    needPassword: true,
    verified: false,
    getCredentials: () => ({ username: "allowed", password: "synthetic" }),
  });
  try {
    await f.auth.startDesktopLogin({ username: "allowed" });
    await f.desktop.pending;
    assert.equal(f.desktop.status, "failed");
    assert.equal(f.desktop.error?.code, "WEDATA_SSO_FAILED");
    assert.equal(f.saves(), 0);
  } finally {
    f.auth.dispose();
  }
});

test("an authenticated MP session is saved privately and resumes SSO without asking for desktop authorization again", async () => {
  const directory = await fs.mkdtemp(
    path.join(os.tmpdir(), "wedata-native-test-"),
  );
  const sessionFile = path.join(directory, "session.json");
  const first = fixture({ sessionFile, verifiedUsername: null });
  let second: ReturnType<typeof fixture> | undefined;
  try {
    await first.auth.startDesktopLogin({ username: "allowed" });
    await first.desktop.pending;
    assert.equal(first.auth.pollLogin().current_account?.appid, "wx-allowed");
    await assertPrivateSession(`${sessionFile}.mp`);
    first.auth.dispose();

    second = fixture({ sessionFile, verifiedUsername: null });
    await second.auth.startDesktopLogin({ username: "allowed" });
    await second.desktop.pending;
    assert.equal(second.nativeCalls.length, 0);
    assert.equal(second.desktop.status, "authenticated");
    await second.desktop.clearCheckpoint();
    await assert.rejects(() => fs.stat(`${sessionFile}.mp`), {
      code: "ENOENT",
    });
  } finally {
    first.auth.dispose();
    second?.auth.dispose();
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test("MP QR login uses the OAuth code and MP state, then waits for an explicit mini program selection", async () => {
  const f = fixture({
    miniPrograms: [
      { username: "only", nickname: "小程序", email: "private@example.com" },
    ],
    getCredentials: () => ({ username: "only" }),
  });
  const original = f.transport.jar;
  try {
    const qr = await f.auth.startQrLogin();
    assert.equal(qr.mimeType, "image/jpeg");
    await f.desktop.pending;
    assert.equal(f.nativeCalls.length, 0);
    const poll = f.mpCalls.find(({ url }) =>
      url.startsWith("https://lp.open.weixin.qq.com/connect/l/qrconnect?"),
    );
    assert.equal(new URL(poll!.url).searchParams.get("uuid"), "scan-uuid");
    const exchange = f.mpCalls.find(
      ({ url }) => url === `${MP_ORIGIN}/cgi-bin/oauthlogin?action=oauthlogin`,
    );
    assert.deepEqual(
      Object.fromEntries(new URLSearchParams(String(exchange?.data ?? ""))),
      {
        code: "qr-code",
        state: "mp-session",
      },
    );
    const state = f.auth.pollLogin();
    assert.equal(state.mode, "qr");
    assert.equal(state.status, "choose_account");
    assert.equal(state.authenticated, false);
    assert.deepEqual(state.accounts, [
      { username: "only", name: "小程序", type: "mini_program" },
    ]);
    assert.equal(f.transport.jar, original);
    assert.throws(() => f.auth.selectLoginAccount("official"), {
      code: "INVALID_ACCOUNT",
    });
    f.auth.selectLoginAccount("only");
    assert.throws(() => f.auth.selectLoginAccount("only"), {
      code: "LOGIN_STATE_ERROR",
    });
    await f.desktop.pending;
    const finalState = f.auth.pollLogin();
    assert.equal(finalState.authenticated, true);
    assert.equal(finalState.selected_username, "only");
    assert.equal(finalState.current_account?.username, "only");
    assert.equal(f.saves(), 1);
  } finally {
    f.auth.dispose();
  }
});

test("QR expiry, denial, protocol errors and no mini programs leave the current session intact", async () => {
  for (const [wire, expected, code] of [
    [402, "expired", undefined],
    [403, "rejected", undefined],
    [999, "failed", "QR_PROTOCOL_ERROR"],
    [405, "failed", "NO_LOGIN_ACCOUNT"],
  ] as const) {
    const f = fixture({ qrStatuses: [wire], miniPrograms: [] });
    try {
      await f.desktop.start({ mode: "qr" });
      await f.desktop.pending;
      assert.equal(f.desktop.status, expected);
      assert.equal(f.desktop.error?.code, code);
      assert.equal(f.saves(), 0);
    } finally {
      f.auth.dispose();
    }
  }
});

test("logout during QR polling discards late confirmations", async () => {
  let confirm!: (status: number) => void;
  const f = fixture({
    qrStatuses: [
      new Promise<number>((resolve) => {
        confirm = resolve;
      }),
    ],
  });
  await f.auth.startQrLogin();
  await f.auth.logout();
  confirm(405);
  await f.desktop.pending;
  assert.equal(f.auth.pollLogin().status, "idle");
  assert.equal(
    f.mpCalls.some(({ url }) => url.includes("oauthlogin")),
    false,
  );
});

test("cached MP account never chooses the account on a fresh QR or desktop login", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "wedata-fresh-"));
  const f = fixture({ sessionFile: path.join(dir, "session.json") });
  try {
    await f.auth.startDesktopLogin({ username: "allowed" });
    await f.desktop.pending;
    for (const mode of ["qr", "desktop"] as const) {
      await f.desktop.start({ mode });
      await f.desktop.pending;
      assert.equal(f.desktop.status, "choose_account");
      f.desktop.cancel();
    }
  } finally {
    f.auth.dispose();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("a password bound to a different account stays out of verification requests and fails fast", async () => {
  const f = fixture({
    needPassword: true,
    getCredentials: () => ({ username: "other", password: "synthetic" }),
  });
  try {
    await f.auth.startDesktopLogin({ username: "allowed" });
    await f.desktop.pending;
    assert.equal(f.desktop.status, "failed");
    assert.equal(f.desktop.error?.code, "PASSWORD_REQUIRED");
    assert.ok(!f.mpCalls.some(({ url }) => url.includes("oauthcheckpwd")));
  } finally {
    f.auth.dispose();
  }
});

test("QR start preselection matches only this scan's mini programs", async () => {
  const f = fixture({ qrStatuses: [405, 405] });
  try {
    const start = async (username: string) => {
      const qr = await f.auth.startQrLogin({ username });
      assert.equal(qr.mimeType, "image/jpeg");
      await f.desktop.pending;
      return f.auth.pollLogin();
    };
    const missing = await start("shop");
    assert.equal(missing.status, "choose_account");
    assert.equal(missing.authenticated, false);
    assert.ok(!f.mpCalls.some(({ url }) => url.includes("action=oauthselect")));

    const matched = await start("other");
    assert.equal(matched.authenticated, true);
    assert.equal(matched.selected_username, "other");
    const selections = f.mpCalls.filter(({ url }) =>
      url.includes("action=oauthselect"),
    );
    assert.deepEqual(
      selections.map(({ data }) =>
        new URLSearchParams(String(data ?? "")).get("username"),
      ),
      ["other"],
    );
  } finally {
    f.auth.dispose();
  }
});

test("QR flow carries a scan through scanned, choose_account, account selection, and WeData handoff", async () => {
  let confirm!: (status: number) => void;
  const confirmation = new Promise<number>((resolve) => {
    confirm = resolve;
  });
  const f = fixture({ qrStatuses: [404, confirmation] });
  try {
    const qr = await f.auth.startQrLogin();
    assert.equal(qr.mimeType, "image/jpeg");
    // Wait a microtask tick for waitForQrCode to process the immediate 404 poll
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(f.auth.pollLogin().status, "scanned");
    assert.throws(() => f.auth.selectLoginAccount("other"), {
      code: "LOGIN_STATE_ERROR",
    });

    confirm(405);
    await f.desktop.pending;
    assert.equal(f.auth.pollLogin().status, "choose_account");
    assert.throws(() => f.auth.selectLoginAccount("shop"), {
      code: "INVALID_ACCOUNT",
    });
    const selecting = f.auth.selectLoginAccount("other");
    assert.equal(selecting.status, "logging_in");
    await f.desktop.pending;

    const complete = f.auth.pollLogin();
    assert.equal(complete.authenticated, true);
    assert.equal(complete.selected_username, "other");
    assert.equal(complete.current_account?.username, "other");
    assert.ok(complete.switchable_accounts);

    const polls = f.mpCalls.filter(
      ({ url }) => new URL(url).pathname === "/connect/l/qrconnect",
    );
    assert.equal(new URL(polls[1]!.url).searchParams.get("last"), "404");
    const selected = f.mpCalls.find(({ url }) =>
      url.includes("action=oauthselect"),
    );
    assert.equal(
      new URLSearchParams(String(selected?.data ?? "")).get("username"),
      "other",
    );
    assert.equal(f.saves(), 1);
  } finally {
    f.auth.dispose();
  }
});

test("AuthManager rejects concurrent desktop login with LOGIN_BUSY and allows QR restart or opposite-mode switch", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const f = fixture({ authorizeGate: gate });
  try {
    await f.auth.startDesktopLogin();
    await assert.rejects(
      () => f.auth.startDesktopLogin(),
      (error: unknown) =>
        error instanceof WeDataError && error.code === "LOGIN_BUSY",
    );
    // Starting QR login cancels prior desktop login
    const qr = await f.auth.startQrLogin();
    assert.equal(qr.mimeType, "image/jpeg");
  } finally {
    release();
    f.auth.dispose();
  }
});

test("a verified session for a different account is never adopted", async (t) => {
  const f = fixture({ verifiedUsername: "other", verifiedAppid: "wx-allowed" });
  t.after(() => f.auth.dispose());
  const previous = f.transport.jar;
  await f.auth.startDesktopLogin({ username: "allowed" });
  await f.desktop.pending;
  assert.throws(() => f.auth.pollLogin(), { code: "WEDATA_SSO_FAILED" });
  assert.equal(f.transport.jar, previous);
  assert.equal(f.saves(), 0);
});

test("a different appid cannot substitute for a missing WeData username", async (t) => {
  const f = fixture({ verifiedUsername: null, verifiedAppid: "wx-other" });
  t.after(() => f.auth.dispose());
  await f.auth.startDesktopLogin({ username: "allowed" });
  await f.desktop.pending;
  assert.throws(() => f.auth.pollLogin(), { code: "WEDATA_SSO_FAILED" });
  assert.equal(f.saves(), 0);
});

test("logout clears the main session even when checkpoint cleanup fails", async (t) => {
  const f = fixture();
  t.after(() => f.auth.dispose());
  const previous = f.transport.jar;
  const checkpointError = new Error("checkpoint cleanup failed");
  const sessionError = new Error("session cleanup failed");
  f.desktop.clearCheckpoint = async () => { throw checkpointError; };
  await assert.rejects(f.auth.logout(), (error) => error === checkpointError);
  assert.notEqual(f.transport.jar, previous);
  f.transport.clearSession = async () => { throw sessionError; };
  await assert.rejects(f.auth.logout(), (error) => error === sessionError);
});

test("a cancelled checkpoint miss does not start requests on the replacement attempt", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "wedata-stale-checkpoint-"));
  const sessionFile = path.join(dir, "session.json");
  const f = fixture({ sessionFile });
  t.after(async () => {
    f.auth.dispose();
    await fs.rm(dir, { recursive: true, force: true });
  });
  const originalRead = fs.readFile;
  const release = deferred();
  t.mock.method(fs, "readFile", async (...args: Parameters<typeof originalRead>) => {
    if (args[0] === `${sessionFile}.mp`) {
      await release.promise;
      throw Object.assign(new Error(), { code: "ENOENT" });
    }
    return originalRead(...args);
  });

  const stale = f.auth.startDesktopLogin({ username: "allowed" });
  await f.auth.startQrLogin();
  await f.desktop.pending;
  const requestCount = f.mpCalls.length;
  release.resolve();
  await assert.rejects(stale, { code: "LOGIN_CANCELLED" });
  assert.equal(f.mpCalls.length, requestCount);
  assert.equal(f.auth.pollLogin().status, "choose_account");
});

for (const rejectsOnAbort of [false, true]) {
  test(`checkpoint startup preserves its timeout (rejects on abort: ${rejectsOnAbort})`, async (t) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "wedata-start-timeout-"));
    const sessionFile = path.join(dir, "session.json");
    const first = fixture({ sessionFile });
    const reached = deferred();
    const release = deferred();
    const resumed = fixture({
      sessionFile,
      timeout: 1000,
      beforeHomepage: async (signal) => {
        reached.resolve();
        if (!rejectsOnAbort) return release.promise;
        await new Promise<void>((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
        });
      },
    });
    t.after(async () => {
      release.resolve();
      first.auth.dispose();
      resumed.auth.dispose();
      await fs.rm(dir, { recursive: true, force: true });
    });
    await first.auth.startDesktopLogin({ username: "allowed" });
    await first.desktop.pending;

    t.mock.timers.enable({ apis: ["setTimeout"] });
    const startup = resumed.auth.startDesktopLogin({ username: "allowed" });
    const rejected = assert.rejects(startup, (error) =>
      error instanceof WeDataError && error.code === "DESKTOP_LOGIN_TIMEOUT" &&
      error === resumed.desktop.error,
    );
    await reached.promise;
    t.mock.timers.tick(1000);
    release.resolve();
    await rejected;
    assert.throws(() => resumed.auth.pollLogin(), { code: "DESKTOP_LOGIN_TIMEOUT" });
    assert.equal(resumed.saves(), 0);
  });
}

test("checkpoint resume keeps the deadline active during handoff", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "wedata-resume-timeout-"));
  const sessionFile = path.join(dir, "session.json");
  const first = fixture({ sessionFile });
  const gate = deferred();
  const resumed = fixture({ sessionFile, timeout: 1000, handoffGate: gate.promise });
  t.after(async () => {
    first.auth.dispose();
    resumed.auth.dispose();
    await fs.rm(dir, { recursive: true, force: true });
  });
  await first.auth.startDesktopLogin({ username: "allowed" });
  await first.desktop.pending;

  t.mock.timers.enable({ apis: ["setTimeout"] });
  const state = await resumed.auth.startDesktopLogin({ username: "allowed" });
  assert.equal(state.status, "logging_in");
  assert.equal(resumed.nativeCalls.length, 0);
  t.mock.timers.tick(1000);
  gate.resolve();
  await resumed.desktop.pending;
  assert.throws(() => resumed.auth.pollLogin(), { code: "DESKTOP_LOGIN_TIMEOUT" });
  assert.equal(resumed.saves(), 0);
});

for (const stage of ["queued", "saving", "uninterrupted"] as const) {
  test(`desktop session commit: ${stage}`, { timeout: 5000 }, async (t) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "wedata-commit-"));
    const sessionFile = path.join(dir, "session.json");
    const f = fixture({ sessionFile, timeout: 1000 });
    t.after(async () => {
      f.auth.dispose();
      await fs.rm(dir, { recursive: true, force: true });
    });
    const previous = f.transport.jar;
    await previous.setCookie("prior=synthetic; Path=/; Secure", WEDATA_ORIGIN);
    await f.transport.save();

    const gate = deferred();
    const reached = deferred();
    if (stage === "queued") {
      void f.transport.exclusive(() => gate.promise);
      const adopt = f.transport.adoptSession.bind(f.transport);
      f.transport.adoptSession = (...args) => {
        const pending = adopt(...args);
        reached.resolve();
        return pending;
      };
    } else if (stage === "saving") {
      const { writeFile } = fs;
      t.mock.method(fs, "writeFile", async (...args: Parameters<typeof writeFile>) => {
        if (typeof args[0] === "string" && args[0].startsWith(`${sessionFile}.`)) {
          reached.resolve();
          await gate.promise;
        }
        return writeFile(...args);
      });
    } else {
      const save = f.transport.save.bind(f.transport);
      let first = true;
      f.transport.save = async (...args) => {
        const committed = await save(...args);
        if (first) {
          first = false;
          reached.resolve();
          await gate.promise;
        }
        return committed;
      };
    }

    t.mock.timers.enable({ apis: ["setTimeout"] });
    await f.auth.startDesktopLogin({ username: "allowed" });
    await reached.promise;
    assert.equal(f.auth.pollLogin().authenticated, false);
    if (stage !== "uninterrupted") t.mock.timers.tick(1000);
    gate.resolve();
    await f.desktop.pending;

    const persisted = new WeDataTransport({ sessionFile });
    await persisted.load();
    const cookieNames = (await persisted.jar.getCookies(WEDATA_ORIGIN)).map(({ key }) => key);
    if (stage === "uninterrupted") {
      t.mock.timers.tick(1000);
      assert.equal(f.auth.pollLogin().current_account?.username, "allowed");
      assert.equal(f.auth.pollLogin().authenticated, true);
      assert.notEqual(f.transport.jar, previous);
      assert.deepEqual(cookieNames, ["wedatatoken"]);
    } else {
      assert.throws(() => f.auth.pollLogin(), { code: "DESKTOP_LOGIN_TIMEOUT" });
      assert.equal(f.transport.jar, previous);
      assert.deepEqual(cookieNames, ["prior"]);
      assert.equal(f.saves(), 1);
      const files = await fs.readdir(dir);
      assert.equal(files.some((name) => name.endsWith(".tmp")), false);
    }
  });
}
