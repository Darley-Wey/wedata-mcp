import test from "node:test";
import assert from "node:assert/strict";
import { WeDataClient } from "../src/client.mjs";
import {
  DesktopLogin,
  trustedUrl,
  weDataCookieJar,
} from "../src/desktop-login.mjs";

const COOKIE = {
  name: "s_wedatatoken",
  value: "synthetic-new-session",
  domain: "wedata.weixin.qq.com",
  path: "/mp2",
  secure: true,
  httpOnly: true,
  expires: -1,
  sameSite: "Lax",
};

function fixture({ verified = true, preferredUsername = null } = {}) {
  const owner = new WeDataClient();
  let saves = 0;
  owner.save = async () => {
    saves++;
  };
  const state = {
    url: "https://mp.weixin.qq.com/",
    choosing: false,
    extraVerification: false,
    accounts: [],
    clicked: 0,
    selected: [],
    wedata: false,
  };
  const button = {
    first() {
      return this;
    },
    isVisible: async () => true,
    click: async () => {
      state.clicked++;
    },
  };
  const dataLink = {
    first() {
      return this;
    },
    isVisible: async () => true,
    click: async () => {
      state.wedata = true;
    },
  };
  const hidden = {
    first() {
      return this;
    },
    isVisible: async () => false,
  };
  const page = {
    url: () => state.url,
    goto: async (url) => {
      state.url = url;
    },
    evaluate: async (_, username) => {
      if (username !== undefined) {
        state.selected.push(username);
        state.choosing = false;
        state.url = "https://mp.weixin.qq.com/cgi-bin/home?token=synthetic";
        return;
      }
      return {
        choosing: state.choosing,
        extraVerification: state.extraVerification,
        accounts: state.accounts,
      };
    },
    getByRole: (_, options) => (options.name === "数据" ? dataLink : hidden),
    frames: () => [
      {
        url: () => "https://open.weixin.qq.com/connect/qrconnect",
        locator: () => button,
      },
    ],
  };
  const context = {
    newPage: async () => page,
    pages: () =>
      state.wedata
        ? [page, { url: () => "https://wedata.weixin.qq.com/mp2/" }]
        : [page],
    cookies: async () => [COOKIE],
  };
  const candidate = {
    reset(jar) {
      this.jar = jar;
    },
    authStatus: async () => ({ authenticated: verified }),
  };
  const desktop = new DesktopLogin(owner, {
    candidateFactory: () => candidate,
  });
  Object.assign(desktop, {
    context,
    page,
    status: "waiting_browser_confirmation",
    fastRequested: false,
    dataOpened: false,
    preferredUsername,
  });
  return { owner, state, desktop, context, candidate, saves: () => saves };
}

test("desktop login launches a new browser and a private context", async () => {
  const f = fixture();
  f.desktop.status = "idle";
  const calls = [];
  let finish;
  const waiting = new Promise((resolve) => {
    finish = resolve;
  });
  const browser = {
    newContext: async (options) => {
      calls.push(options);
      return f.context;
    },
    close: async () => {
      calls.push("closed");
    },
  };
  f.desktop.launch = async (options) => {
    calls.push(options);
    return browser;
  };
  f.desktop.monitor = async () => waiting;
  const result = await f.desktop.start();
  assert.equal(result.authenticated, false);
  assert.equal(calls[0].headless, false);
  assert.deepEqual(calls[1], { locale: "zh-CN" });
  await assert.rejects(
    () => f.desktop.start(),
    (error) => error.code === "LOGIN_BUSY",
  );
  finish();
  await f.desktop.pending;
  assert.ok(calls.includes("closed"));
});

test("quick login is clicked once and multiple mini programs require selection", async () => {
  const f = fixture();
  await f.desktop.step(0);
  await f.desktop.step(0);
  assert.equal(f.state.clicked, 1);
  assert.equal(f.desktop.status, "waiting_confirmation");
  f.state.choosing = true;
  f.state.accounts = [
    { username: "first", type: "mini_program" },
    { username: "second", type: "mini_program" },
  ];
  await f.desktop.step(0);
  assert.equal(f.desktop.status, "choose_account");
  await assert.rejects(
    () => f.desktop.select("foreign"),
    (error) => error.code === "INVALID_ACCOUNT",
  );
  assert.equal(f.state.selected.length, 0);
});

test("selected account follows the data entry and adopts only a verified session", async () => {
  const f = fixture({ preferredUsername: "second" });
  const originalJar = f.owner.jar;
  f.state.choosing = true;
  f.state.accounts = [
    { username: "first", type: "mini_program" },
    { username: "second", type: "mini_program" },
  ];
  await f.desktop.step(0);
  assert.deepEqual(f.state.selected, ["second"]);
  assert.equal(f.owner.jar, originalJar);
  await f.desktop.step(0); // Data menu opens WeData.
  assert.equal(f.owner.jar, originalJar);
  assert.equal(await f.desktop.step(0), true);
  assert.equal(f.desktop.status, "authenticated");
  assert.notEqual(f.owner.jar, originalJar);
  assert.equal(f.saves(), 1);
});

test("failed SSO and cancellation retain the existing independent session", async () => {
  const f = fixture({ verified: false });
  const originalJar = f.owner.jar;
  f.state.wedata = true;
  assert.equal(await f.desktop.step(0), false);
  assert.equal(f.owner.jar, originalJar);
  assert.equal(f.saves(), 0);
  f.desktop.candidateFactory = () => ({
    reset() {},
    authStatus: async () => {
      f.desktop.cancel();
      return { authenticated: true };
    },
  });
  assert.equal(await f.desktop.adopt(0), false);
  assert.equal(f.owner.jar, originalJar);
  assert.equal(f.saves(), 0);
});

test("session save failure restores the previously active session", async () => {
  const f = fixture();
  const previousJar = f.owner.jar;
  f.owner.save = async () => { throw new Error("disk unavailable"); };
  await assert.rejects(() => f.desktop.adopt(0), error => error.code === "SESSION_SAVE_ERROR");
  assert.equal(f.owner.jar, previousJar);
});

test("additional password verification is left in the official login window", async () => {
  const f = fixture();
  f.state.extraVerification = true;
  await f.desktop.step(0);
  assert.equal(f.desktop.status, "additional_verification_required");
  assert.equal(f.state.clicked, 0);
  assert.equal(f.saves(), 0);
});

test("cookie transfer excludes the MP account and unrelated browser cookies", async () => {
  const jar = await weDataCookieJar([
    COOKIE,
    { ...COOKIE, name: "mp-session", domain: "mp.weixin.qq.com" },
    { ...COOKIE, name: "foreign", domain: "example.com" },
  ]);
  assert.equal(
    await jar.getCookieString("https://wedata.weixin.qq.com/mp2/"),
    "s_wedatatoken=synthetic-new-session",
  );
  assert.equal(await jar.getCookieString("https://mp.weixin.qq.com/"), "");
  assert.equal(
    (await jar.getCookies("https://wedata.weixin.qq.com/mp2/"))[0].httpOnly,
    true,
  );
});

test("redirect validation restricts SSO to official HTTPS hosts", () => {
  assert.equal(
    trustedUrl("/mp2/", "https://wedata.weixin.qq.com"),
    "https://wedata.weixin.qq.com/mp2/",
  );
  for (const url of [
    "http://wedata.weixin.qq.com/",
    "https://example.com/",
    "https://user:password@mp.weixin.qq.com/",
    "https://mp.weixin.qq.com:8080/",
  ])
    assert.throws(
      () => trustedUrl(url),
      (error) => error.code === "UNTRUSTED_REDIRECT",
    );
});
