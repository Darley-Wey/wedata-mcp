import test from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { NativeDesktopLogin, dataEntry } from "../src/native-login.mjs";
import { WeDataClient } from "../src/client.mjs";
import { createHash } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../src/server.mjs";

const MP = "https://mp.weixin.qq.com";
const WEDATA = "https://wedata.weixin.qq.com";
const ok = (data) => ({
  status: 200,
  headers: {},
  data: { base_resp: { ret: 0 }, ...data },
});

function fixture({
  needPassword = false,
  verified = true,
  sessionFile = null,
  authorizeGate = null,
  qrStatuses = [405],
  miniPrograms = [
    {
      username: "allowed",
      nickname: "测试小程序",
      email: "synthetic@example.com",
      acct_type: 3,
    },
    { username: "other", nickname: "另一个小程序" },
  ],
  getCredentials = () => ({}),
} = {}) {
  const nativeCalls = [],
    mpCalls = [];
  const owner = new WeDataClient({ sessionFile });
  let saves = 0,
    passwordCode = 0;
  owner.save = async () => {
    saves++;
  };
  const desktop = new NativeDesktopLogin(owner, {
    getCredentials,
    nativeFactory: () => ({
      request: async (args) => {
        nativeCalls.push(args);
        if (args.method === "OPTIONS")
          return { status: 200, data: "", headers: {} };
        if (args.url.endsWith("check-login"))
          return {
            status: 200,
            data: {
              errcode: 0,
              jsdata: {
                authorize_uuid:
                  args.data.jsdata.redirect_uri === MP
                    ? "first-ticket"
                    : "second-ticket",
              },
            },
          };
        if (authorizeGate) await authorizeGate;
        return {
          status: 200,
          data: {
            errcode: 0,
            jsdata: {
              redirect_url: MP + "/cgi-bin/mpfastlogin?code=synthetic",
            },
          },
        };
      },
    }),
    mpFactory: (jar) => ({
      request: async (args) => {
        mpCalls.push(args);
        const url = new URL(args.url),
          action = url.searchParams.get("action");
        if (action === "startlogin") return ok({ uuid: "mp-session" });
        if (url.pathname === "/connect/qrconnect")
          return {
            status: 200,
            data: '<img src="/connect/qrcode/scan-uuid"><script>var usenewdomain = "1"</script>',
          };
        if (url.pathname === "/connect/qrcode/scan-uuid")
          return {
            status: 200,
            headers: { "content-type": "image/jpeg" },
            data: Buffer.from("qr"),
          };
        if (url.pathname === "/connect/l/qrconnect") {
          const status = await qrStatuses.shift();
          return {
            status: 200,
            data: `window.wx_errcode=${status};window.wx_code='${status === 405 ? "qr-code" : ""}';`,
          };
        }
        if (action === "oauthlogin")
          return ok({
            wxa_list: { list: miniPrograms },
            biz_list: { list: [{ username: "official" }] },
            service_biz_list: { list: [{ username: "service" }] },
            wxproduct_list: { list: [{ username: "shop" }] },
          });
        if (action === "oauthselect")
          return ok({ need_check_pwd: needPassword });
        if (action === "oauthcheckpwd")
          return {
            status: 200,
            headers: {},
            data: { base_resp: { ret: passwordCode } },
          };
        if (action === "login")
          return ok({ redirect_url: "/wxamp/index/index?token=synthetic" });
        if (url.pathname === "/wxamp/index/index")
          return {
            status: 200,
            headers: {},
            data: '<div id="app"></div><script src="https://res.wx.qq.com/app.js"></script>',
          };
        if (url.pathname === "/wxamp/wedata/login")
          return {
            status: 302,
            headers: { location: WEDATA + "/mp2" },
            data: "",
          };
        if (url.origin === WEDATA) {
          await jar.setCookie(
            "wedatatoken=synthetic; Path=/; Secure; HttpOnly",
            WEDATA,
          );
          return { status: 200, headers: {}, data: "<div>WeData</div>" };
        }
        return { status: 200, headers: {}, data: "<div>login</div>" };
      },
    }),
    candidateFactory: () => ({
      reset(jar) {
        this.jar = jar;
      },
      authStatus: async () => ({ authenticated: verified }),
    }),
  });
  return {
    owner,
    desktop,
    nativeCalls,
    mpCalls,
    saves: () => saves,
    setPasswordCode: (code) => {
      passwordCode = code;
    },
  };
}

test("native login checks both callback contexts in order and authorizes with the second ticket", async () => {
  const f = fixture();
  try {
    await f.desktop.start({ username: "allowed" });
    await f.desktop.pending;
    const checks = f.nativeCalls.filter((call) =>
      call.url.endsWith("check-login"),
    );
    assert.equal(checks.length, 2);
    assert.equal(checks[0].data.jsdata.redirect_uri, MP);
    assert.equal("state" in checks[0].data.jsdata, false);
    assert.equal(
      checks[1].data.jsdata.redirect_uri,
      MP + "/cgi-bin/mpfastlogin",
    );
    assert.equal(checks[1].data.jsdata.state, "undefined");
    const authorize = f.nativeCalls.find(
      (call) => call.method === "POST" && call.url.endsWith("authorize"),
    );
    assert.equal(authorize.data.jsdata.authorize_uuid, "second-ticket");
    assert.equal(f.desktop.status, "authenticated");
    assert.equal(f.saves(), 1);
  } finally {
    f.desktop.cancel();
  }
});

test("dynamic wxamp homepage resolves the official server-side WeData entry", () => {
  const result = new URL(
    dataEntry(
      '<div id="app"></div>',
      MP + "/wxamp/index/index?token=synthetic",
    ),
  );
  assert.equal(result.pathname, "/wxamp/wedata/login");
  assert.equal(result.searchParams.get("token"), "synthetic");
  assert.equal(result.searchParams.get("source"), "2");
  assert.equal(
    dataEntry(
      '<a href="/wxamp/wedata/login?token=synthetic&amp;source=2"><span>数据</span></a>',
      MP,
    ),
    result.href,
  );
  assert.throws(
    () => dataEntry('<a href="https://foreign.example/">数据</a>', MP),
    (error) => error.code === "UNTRUSTED_REDIRECT",
  );
});

test("a configured username never selects a mini program; its password works after selection", async () => {
  const password = " synthetic-long-password ";
  const f = fixture({
    needPassword: true,
    getCredentials: () => ({ username: " allowed ", password }),
  });
  f.desktop.startPasswordBridge = async () => {
    throw new Error(
      "Environment credentials should not create an interactive verification bridge",
    );
  };
  try {
    await f.desktop.start();
    await f.desktop.pending;
    assert.equal(f.desktop.status, "choose_account");
    assert.ok(!f.mpCalls.some((call) => call.url.includes("oauthselect")));
    f.desktop.select("allowed");
    await f.desktop.pending;
    assert.equal(f.desktop.status, "authenticated");
    const verification = f.mpCalls.find((call) =>
      call.url.includes("oauthcheckpwd"),
    );
    const payload = new URLSearchParams(verification.data);
    assert.equal(payload.get("username"), "allowed");
    assert.equal(
      payload.get("pwd"),
      createHash("md5").update(password.slice(0, 16)).digest("hex"),
    );
    assert.equal(f.desktop.passwordServer, null);
    assert.equal(JSON.stringify(f.desktop.poll()).includes(password), false);
  } finally {
    f.desktop.cancel();
  }
});

test("an explicit account takes precedence and credentials refresh for each login", async () => {
  const configuration = { username: "allowed", password: "synthetic-first" };
  const f = fixture({
    needPassword: true,
    getCredentials: () => configuration,
  });
  try {
    await f.desktop.start({ username: "allowed" });
    await f.desktop.pending;
    configuration.password = "synthetic-second";
    await f.desktop.start({ username: "allowed" });
    await f.desktop.pending;
    const requests = f.mpCalls.filter((call) =>
      call.url.includes("oauthcheckpwd"),
    );
    assert.equal(requests.length, 2);
    assert.equal(
      new URLSearchParams(requests[0].data).get("username"),
      "allowed",
    );
    assert.equal(
      new URLSearchParams(requests[0].data).get("pwd"),
      createHash("md5").update("synthetic-first").digest("hex"),
    );
    assert.equal(
      new URLSearchParams(requests[1].data).get("pwd"),
      createHash("md5").update("synthetic-second").digest("hex"),
    );
  } finally {
    f.desktop.cancel();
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
    await f.desktop.start({ username: "allowed" });
    await f.desktop.pending;
    assert.equal(f.desktop.status, "failed");
    assert.equal(f.desktop.error.code, "PASSWORD_INCORRECT");
    assert.equal(
      f.mpCalls.filter((call) => call.url.includes("oauthcheckpwd")).length,
      1,
    );
    assert.equal(
      f.desktop.error.message.includes("synthetic-incorrect"),
      false,
    );
  } finally {
    f.desktop.cancel();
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
    await f.desktop.start({ username: "allowed" });
    await f.desktop.pending;
    const saved = await fs.readFile(sessionFile + ".mp", "utf8");
    assert.equal(saved.includes(password), false);
    assert.equal(
      saved.includes(createHash("md5").update(password).digest("hex")),
      false,
    );
  } finally {
    f.desktop.cancel();
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test("unknown account and a failed SSO cannot replace the currently active session", async () => {
  const f = fixture({ verified: false });
  const before = f.owner.jar;
  try {
    await f.desktop.start();
    await f.desktop.pending;
    assert.equal(f.desktop.status, "choose_account");
    assert.throws(
      () => f.desktop.select("foreign"),
      (error) => error.code === "INVALID_ACCOUNT",
    );
    f.desktop.select("allowed");
    await f.desktop.pending;
    assert.equal(f.desktop.error.code, "WEDATA_SSO_FAILED");
    assert.equal(f.owner.jar, before);
    assert.equal(f.saves(), 0);
  } finally {
    f.desktop.cancel();
  }
});

test("cancellation before desktop confirmation prevents OAuth and session adoption", async () => {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const f = fixture({ authorizeGate: gate });
  const before = f.owner.jar;
  await f.desktop.start({ username: "allowed" });
  const pending = f.desktop.pending;
  f.desktop.cancel();
  release();
  await pending;
  assert.equal(f.desktop.status, "idle");
  assert.equal(f.owner.jar, before);
  assert.equal(
    f.mpCalls.some((call) => call.url.includes("action=oauthlogin")),
    false,
  );
});

test("wrong password and CAPTCHA requirements are surfaced without bypass or persistence", async () => {
  const f = fixture({ needPassword: true });
  try {
    await f.desktop.start({ username: "allowed" });
    await f.desktop.pending;
    assert.equal(f.desktop.status, "password_required");
    f.setPasswordCode(200132);
    await assert.rejects(
      () => f.desktop.verifyPasswordHash("a".repeat(32)),
      (error) => error.code === "PASSWORD_INCORRECT",
    );
    assert.equal(f.desktop.status, "password_required");
    f.setPasswordCode(200008);
    await assert.rejects(
      () => f.desktop.verifyPasswordHash("a".repeat(32)),
      (error) => error.code === "CAPTCHA_REQUIRED",
    );
    const request = f.mpCalls.find((call) =>
      call.url.includes("oauthcheckpwd"),
    );
    const payload = new URLSearchParams(request.data);
    assert.equal(payload.get("acct_type"), "3");
    assert.equal(payload.get("pwd"), "a".repeat(32));
    assert.equal(payload.has("verify_ticket"), false);
    assert.equal(f.saves(), 0);
  } finally {
    f.desktop.cancel();
  }
});

test("local password verification bridge is private and completes the same native session", async () => {
  const f = fixture({ needPassword: true });
  try {
    await f.desktop.start({ username: "allowed" });
    await f.desktop.pending;
    const directory = f.desktop.passwordDirectory;
    const socketPath = path.join(directory, "verify.sock");
    assert.equal((await fs.stat(directory)).mode & 0o777, 0o700);
    assert.equal((await fs.stat(socketPath)).mode & 0o777, 0o600);
    const result = await new Promise((resolve, reject) => {
      const socket = net.createConnection(socketPath);
      socket.once("error", reject);
      socket.once("connect", () =>
        socket.write(
          JSON.stringify({ type: "verify_password", hash: "a".repeat(32) }) +
            "\n",
        ),
      );
      let text = "";
      socket.on("data", (bytes) => {
        text += bytes;
      });
      socket.once("end", () => resolve(JSON.parse(text)));
    });
    assert.deepEqual(result, { ok: true, status: "authenticated" });
    assert.equal(f.saves(), 1);
  } finally {
    f.desktop.cancel();
  }
});

test("successful password verification followed by an SSO failure is not reported as a bad password", async () => {
  const f = fixture({ needPassword: true, verified: false });
  try {
    await f.desktop.start({ username: "allowed" });
    await f.desktop.pending;
    await assert.rejects(
      () => f.desktop.verifyPasswordHash("a".repeat(32)),
      (error) => error.code === "WEDATA_SSO_FAILED",
    );
    assert.equal(f.desktop.status, "failed");
    assert.equal(f.desktop.passwordCommand, null);
    assert.equal(f.saves(), 0);
  } finally {
    f.desktop.cancel();
  }
});

test("an authenticated MP session is saved privately and resumes SSO without asking for desktop authorization again", async () => {
  const directory = await fs.mkdtemp(
    path.join(os.tmpdir(), "wedata-native-test-"),
  );
  const sessionFile = path.join(directory, "session.json");
  const first = fixture({ sessionFile });
  let second;
  try {
    await first.desktop.start({ username: "allowed" });
    await first.desktop.pending;
    assert.equal((await fs.stat(sessionFile + ".mp")).mode & 0o777, 0o600);
    first.desktop.cancel();
    second = fixture({ sessionFile });
    await second.desktop.start({ username: "allowed" });
    await second.desktop.pending;
    assert.equal(second.nativeCalls.length, 0);
    assert.equal(second.desktop.status, "authenticated");
    await second.desktop.clearCheckpoint();
    await assert.rejects(() => fs.stat(sessionFile + ".mp"), {
      code: "ENOENT",
    });
  } finally {
    first.desktop.cancel();
    second?.desktop.cancel();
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
  f.owner.qrLogin = f.desktop;
  const original = f.owner.jar;
  try {
    const qr = await f.owner.loginStart();
    assert.equal(qr.mimeType, "image/jpeg");
    await f.desktop.pending;
    assert.equal(f.nativeCalls.length, 0);
    const poll = f.mpCalls.find(({ url }) =>
      url.startsWith("https://lp.open.weixin.qq.com/connect/l/qrconnect?"),
    );
    assert.equal(new URL(poll.url).searchParams.get("uuid"), "scan-uuid");
    const exchange = f.mpCalls.find(
      ({ url }) => url === MP + "/cgi-bin/oauthlogin?action=oauthlogin",
    );
    assert.deepEqual(Object.fromEntries(new URLSearchParams(exchange.data)), {
      code: "qr-code",
      state: "mp-session",
    });
    const state = await f.owner.loginPoll();
    assert.equal(state.status, "choose_account");
    assert.equal(state.authenticated, false);
    assert.deepEqual(state.accounts, [
      { username: "only", name: "小程序", type: "mini_program" },
    ]);
    assert.equal(f.owner.jar, original);
    assert.throws(() => f.desktop.select("official"), {
      code: "INVALID_ACCOUNT",
    });
    f.desktop.select("only");
    assert.throws(() => f.desktop.select("only"), {
      code: "LOGIN_STATE_ERROR",
    });
    await f.desktop.pending;
    assert.equal((await f.owner.loginPoll()).authenticated, true);
    assert.equal(f.saves(), 1);
  } finally {
    f.desktop.cancel();
  }
});

test("QR expiry, denial, protocol errors and no mini programs leave the current session intact", async () => {
  for (const [wire, expected, code] of [
    [402, "expired"],
    [403, "rejected"],
    [999, "failed", "QR_PROTOCOL_ERROR"],
    [405, "failed", "NO_LOGIN_ACCOUNT"],
  ]) {
    const f = fixture({ qrStatuses: [wire], miniPrograms: [] });
    try {
      await f.desktop.start({ mode: "qr" });
      await f.desktop.pending;
      assert.equal(f.desktop.status, expected);
      assert.equal(f.desktop.error?.code, code);
      assert.equal(f.saves(), 0);
    } finally {
      f.desktop.cancel();
    }
  }
});

test("logout during QR polling discards late confirmations", async () => {
  let confirm;
  const f = fixture({
    qrStatuses: [
      new Promise((resolve) => {
        confirm = resolve;
      }),
    ],
  });
  f.owner.qrLogin = f.desktop;
  await f.owner.loginStart();
  await f.owner.logout();
  confirm(405);
  await f.desktop.pending;
  assert.equal((await f.owner.loginPoll()).status, "idle");
  assert.equal(
    f.mpCalls.some(({ url }) => url.includes("oauthlogin")),
    false,
  );
});

test("cached MP account never chooses the account on a fresh QR or desktop login", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "wedata-fresh-"));
  const f = fixture({ sessionFile: path.join(dir, "session.json") });
  try {
    await f.desktop.start({ username: "allowed" });
    await f.desktop.pending;
    for (const mode of ["qr", "native"]) {
      await f.desktop.start({ mode });
      await f.desktop.pending;
      assert.equal(f.desktop.status, "choose_account");
      f.desktop.cancel();
    }
  } finally {
    f.desktop.cancel();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("a password bound to a different account stays out of verification requests", async () => {
  const f = fixture({
    needPassword: true,
    getCredentials: () => ({ username: "other", password: "synthetic" }),
  });
  try {
    await f.desktop.start({ username: "allowed" });
    await f.desktop.pending;
    assert.equal(f.desktop.status, "password_required");
    assert.ok(f.desktop.poll().password_command);
    assert.ok(!f.mpCalls.some(({ url }) => url.includes("oauthcheckpwd")));
  } finally {
    f.desktop.cancel();
  }
});

test("a QR start tool preference matches only this scan's mini programs", async () => {
  const f = fixture({ qrStatuses: [405, 405] });
  f.owner.qrLogin = f.desktop;
  const server = createServer(f.owner);
  const caller = new Client({ name: "qr-preselection", version: "1" });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(st);
    await caller.connect(ct);
    const start = async (username) => {
      const qr = await caller.callTool({
        name: "wedata_login_start",
        arguments: { username },
      });
      assert.equal(qr.content[0].type, "image");
      await f.desktop.pending;
      const result = await caller.callTool({
        name: "wedata_login_poll",
        arguments: {},
      });
      return JSON.parse(result.content[0].text);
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
      selections.map(({ data }) => new URLSearchParams(data).get("username")),
      ["other"],
    );
  } finally {
    f.desktop.cancel();
    await caller.close();
    await server.close();
  }
});

test("MCP QR tools carry a scan through the account menu and the selected account's WeData handoff", async () => {
  let confirm;
  const confirmation = new Promise((resolve) => {
    confirm = resolve;
  });
  const f = fixture({ qrStatuses: [404, confirmation] });
  f.owner.qrLogin = f.desktop;
  const server = createServer(f.owner);
  const caller = new Client({ name: "qr-flow", version: "1" });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  const call = (name, args = {}) => caller.callTool({ name, arguments: args });
  const poll = async () =>
    JSON.parse((await call("wedata_login_poll")).content[0].text);
  const select = (username) =>
    call("wedata_login_select_account", { username });
  try {
    await server.connect(serverTransport);
    await caller.connect(clientTransport);
    assert.equal((await call("wedata_login_start")).content[0].type, "image");
    assert.equal((await poll()).status, "scanned");
    assert.ok((await select("other")).isError);
    confirm(405);
    await f.desktop.pending;
    assert.equal((await poll()).status, "choose_account");
    assert.ok((await select("shop")).isError);
    assert.equal((await select("other")).isError, undefined);
    await f.desktop.pending;
    const complete = await poll();
    assert.equal(complete.authenticated, true);
    assert.equal(complete.selected_username, "other");
    const polls = f.mpCalls.filter(
      ({ url }) => new URL(url).pathname === "/connect/l/qrconnect",
    );
    assert.equal(new URL(polls[1].url).searchParams.get("last"), "404");
    const selected = f.mpCalls.find(({ url }) =>
      url.includes("action=oauthselect"),
    );
    assert.equal(new URLSearchParams(selected.data).get("username"), "other");
    assert.equal(f.saves(), 1);
  } finally {
    f.desktop.cancel();
    await caller.close();
    await server.close();
  }
});
