import { assertPrivateSession } from "./private-session.js";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { AuthManager } from "../src/auth/auth-manager.js";
import { AccountService } from "../src/auth/account-service.js";
import { WEDATA_ORIGIN } from "../src/core/constants.js";
import type { WeDataCodecLike } from "../src/core/codec.js";
import { WeDataError } from "../src/core/errors.js";
import { SerialQueue } from "../src/core/mutex.js";
import {
  WeDataTransport,
  type HttpRequestConfig,
  type HttpResponse,
} from "../src/core/transport.js";
import type { CookieJar } from "tough-cookie";

const success = (data: Record<string, unknown>): HttpResponse => ({
  status: 200,
  headers: {},
  data: { base_resp: { ret: 0 }, ...data },
});

const codec: WeDataCodecLike = {
  encode: async (data) => ({ __query__: JSON.stringify(data) }),
  decode: async (data) => data,
};

function setup(
  handler: (
    args: HttpRequestConfig,
    jar: CookieJar,
  ) => Promise<HttpResponse> | HttpResponse,
  sessionFile: string | null = null,
) {
  const calls: HttpRequestConfig[] = [];
  const transport = new WeDataTransport({
    sessionFile,
    codec,
    httpFactory: (jar) => ({
      request: async <T = unknown>(args: HttpRequestConfig) => {
        calls.push(args);
        return (await handler(args, jar)) as HttpResponse<T>;
      },
    }),
  });
  const accounts = new AccountService(transport);
  const auth = new AuthManager(transport, new SerialQueue());
  return { transport, accounts, auth, calls };
}

test("session token header comes from the independent CookieJar", async () => {
  const { transport, accounts, calls } = setup(() => success({ list: [] }));
  await transport.jar.setCookie(
    "s_wedatatoken=synthetic-token; Path=/mp2; Secure",
    `${WEDATA_ORIGIN}/mp2`,
  );
  await accounts.listSwitchableAccounts();
  assert.equal(calls[0]?.headers?.swedatatoken, "synthetic-token");
  assert.equal(
    calls[0]?.headers?.Referer,
    `${WEDATA_ORIGIN}/mp2/realtime-log/mini`,
  );
});

test("auth status reads the current account independently of the switch menu without legacy accounts alias", async () => {
  let menu = [{ appid: "wx-other", nickname: "其他小程序", appservicetype: 0 }];
  const { accounts } = setup(({ url }) => {
    if (url === `${WEDATA_ORIGIN}/mp2/cgi/login/getRegisterAppInfo`) {
      return success({
        bizInfo: {
          user_name: "gh_current",
          nick_name: "当前小程序",
          media_ticket: "private",
        },
        loginInfo: { appid: "wx-current", openid: "private" },
      });
    }
    assert.equal(url, `${WEDATA_ORIGIN}/mp2/cgi/login/getLoginList`);
    return success({ list: menu });
  });
  const current = {
    appid: "wx-current",
    username: "gh_current",
    name: "当前小程序",
  };
  const other = { appid: "wx-other", name: "其他小程序", app_service_type: 0 };
  const first = await accounts.authStatus();
  assert.deepEqual(first, {
    authenticated: true,
    current_account: current,
    switchable_accounts: [other],
  });
  assert.equal("accounts" in first, false);

  menu = [];
  const second = await accounts.authStatus();
  assert.deepEqual(second, {
    authenticated: true,
    current_account: current,
    switchable_accounts: [],
  });
  assert.equal("accounts" in second, false);
});

test("auth status does not infer the current account from a switchable appid", async () => {
  const { accounts, calls } = setup(() =>
    success({ list: [{ appid: "wx-other" }] }),
  );
  await assert.rejects(
    () => accounts.authStatus(),
    (error: unknown) =>
      error instanceof WeDataError && error.code === "AUTH_PROTOCOL_ERROR",
  );
  assert.equal(calls.length, 1);
});

test("expired session returns login_required and network errors never expose secrets", async () => {
  const { accounts } = setup(() => ({
    status: 200,
    headers: {},
    data: { base_resp: { ret: 1001 } },
  }));
  assert.deepEqual(await accounts.authStatus(), {
    authenticated: false,
    status: "login_required",
  });

  const failed = setup(() => {
    throw new Error("Cookie: secret; requestbody private");
  }).accounts;
  await assert.rejects(
    () => failed.authStatus(),
    (error: unknown) =>
      error instanceof WeDataError &&
      error.code === "NETWORK_ERROR" &&
      !error.message.includes("secret"),
  );
});

test("selectAccount rejects unknown appid and switches valid appid", async () => {
  const { accounts, calls } = setup(({ url }) => {
    if (url.endsWith("/login/getLoginList")) {
      return success({ list: [{ appid: "allowed", nickname: "允许" }] });
    }
    return success({});
  });
  await assert.rejects(
    () => accounts.selectAccount("other"),
    (error: unknown) =>
      error instanceof WeDataError && error.code === "INVALID_ACCOUNT",
  );
  assert.equal(calls.length, 1);

  const selected = await accounts.selectAccount("allowed");
  assert.deepEqual(selected, {
    authenticated: true,
    selected_appid: "allowed",
  });
  assert.equal(calls.length, 3);
  assert.equal(calls[2]?.method, "POST");
  assert.equal(
    calls[2]?.url,
    `${WEDATA_ORIGIN}/mp2/cgi/login/changeLoginAccount`,
  );
});

test("optional session persistence survives restart and logout deletes both session and .mp files", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "wedata-acct-"));
  try {
    const sessionFile = path.join(directory, "session.json");
    const { transport } = setup(() => success({ list: [] }), sessionFile);
    await transport.jar.setCookie(
      "session=synthetic; Path=/; Secure",
      WEDATA_ORIGIN,
    );
    await transport.save();
    await assertPrivateSession(sessionFile);

    await fs.writeFile(`${sessionFile}.mp`, JSON.stringify({ username: "gh" }), {
      mode: 0o600,
    });

    const fresh = setup(() => success({ list: [] }), sessionFile);
    await fresh.transport.load();
    assert.equal(
      await fresh.transport.jar.getCookieString(WEDATA_ORIGIN),
      "session=synthetic",
    );

    const logoutResult = await fresh.auth.logout();
    assert.deepEqual(logoutResult, { authenticated: false });
    assert.equal(await fresh.transport.jar.getCookieString(WEDATA_ORIGIN), "");
    await assert.rejects(() => fs.stat(sessionFile), { code: "ENOENT" });
    await assert.rejects(() => fs.stat(`${sessionFile}.mp`), { code: "ENOENT" });
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});
