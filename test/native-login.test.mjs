import test from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { NativeDesktopLogin, dataEntry } from "../src/native-login.mjs";
import { WeDataClient } from "../src/client.mjs";
import { createHash } from "node:crypto";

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
        if (action === "oauthlogin")
          return ok({
            wxa_list: {
              list: [
                {
                  username: "allowed",
                  nickname: "测试小程序",
                  email: "synthetic@example.com",
                  acct_type: 3,
                },
                { username: "other", nickname: "另一个小程序" },
              ],
            },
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

test("configured account and password verify automatically without a terminal bridge", async () => {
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
    assert.equal(f.desktop.passwordHash, null);
    assert.equal(JSON.stringify(f.desktop.poll()).includes(password), false);
  } finally {
    f.desktop.cancel();
  }
});

test("an explicit account takes precedence and credentials refresh for each login", async () => {
  const configuration = { username: "other", password: "synthetic-first" };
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
    await f.desktop.start();
    await f.desktop.pending;
    assert.equal(f.desktop.status, "failed");
    assert.equal(f.desktop.error.code, "PASSWORD_INCORRECT");
    assert.equal(
      f.mpCalls.filter((call) => call.url.includes("oauthcheckpwd")).length,
      1,
    );
    assert.equal(f.desktop.passwordHash, null);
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
    await f.desktop.start();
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
