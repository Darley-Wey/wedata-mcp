import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { WeDataClient, ORIGIN } from "../src/client.mjs";

const success = (data) => ({
  status: 200,
  headers: {},
  data: { base_resp: { ret: 0 }, ...data },
});
const codec = {
  encode: async (data) => ({ __query__: JSON.stringify(data) }),
  decode: async (data) => data,
};
function setup(handler, sessionFile = null) {
  const calls = [];
  const client = new WeDataClient({
    sessionFile,
    codec,
    httpFactory: (jar) => ({
      request: async (args) => {
        calls.push(args);
        return handler(args, jar);
      },
    }),
  });
  return { client, calls };
}
const encodedLog = Buffer.from(
  JSON.stringify([[100, ["synthetic log"], 2]]),
).toString("base64");

test("independent QR authentication uses getuuid and getticket, then lists accounts", async () => {
  const { client, calls } = setup((args) => {
    if (args.url.includes("getqrcode"))
      return {
        status: 200,
        headers: { "content-type": "image/jpg" },
        data: Buffer.from("synthetic-image"),
      };
    if (args.url.endsWith("askResult")) return success({ data: { status: 1 } });
    if (args.url.endsWith("getLoginList"))
      return success({ list: [{ appid: "wx-test", nickname: "测试" }] });
    return success({});
  });
  const qr = await client.loginStart();
  assert.equal(qr.mimeType, "image/jpeg");
  assert.equal(calls[0].url, `${ORIGIN}/mp2/cgi/login/getuuid`);
  assert.deepEqual(calls[1].params.size, 288);
  const state = await client.loginPoll();
  assert.equal(state.authenticated, true);
  assert.equal(state.accounts[0].name, "测试");
  assert.ok(calls.some((call) => call.url.endsWith("getticket")));
});

test("only confirmation exchanges the login ticket", async () => {
  const { client, calls } = setup(() => success({ data: { status: 4 } }));
  assert.deepEqual(await client.loginPoll(), {
    status: "scanned",
    authenticated: false,
  });
  assert.equal(calls.length, 1);
});

test("search preserves all filters across pieces and marks output truncation", async () => {
  const { client, calls } = setup((args) => {
    const payload = JSON.parse(args.data.__query__);
    if (payload.piece_index === undefined)
      return success({
        count: 3,
        total_cnt: 6,
        query_id: "synthetic-query",
        piece_cnt: 3,
        tmp: `openid\tmsg\none\t${encodedLog}\n`,
      });
    return success({ tmp: `${payload.piece_index}\t${encodedLog}\n` });
  });
  const result = await client.search({
    start_time: 10,
    end_time: 20,
    page_url: "pages/a",
    max_records: 3,
  });
  assert.equal(result.returned_count, 3);
  assert.equal(result.truncated, false);
  assert.equal(calls.length, 3);
  for (const call of calls)
    assert.equal(JSON.parse(call.data.__query__).equal_filter.url, "pages/a");
  assert.equal(JSON.parse(calls[2].data.__query__).query_id, "synthetic-query");
});

test("max_records limits local results without changing the server limit", async () => {
  const { client, calls } = setup(() =>
    success({
      count: 2,
      total_cnt: 2,
      tmp: `msg\n${encodedLog}\n${encodedLog}`,
    }),
  );
  const result = await client.search({
    start_time: 10,
    end_time: 20,
    max_records: 1,
  });
  assert.equal(result.returned_count, 1);
  assert.equal(result.truncated, true);
  assert.equal(JSON.parse(calls[0].data.__query__).limit, 1000);
});

test("session token header comes from the independent CookieJar", async () => {
  const { client, calls } = setup(() => success({ list: [] }));
  await client.jar.setCookie(
    "s_wedatatoken=synthetic-token; Path=/mp2; Secure",
    `${ORIGIN}/mp2`,
  );
  await client.authStatus();
  assert.equal(calls[0].headers.swedatatoken, "synthetic-token");
});

test("expired session and query state are explicit, and errors never expose secrets", async () => {
  const { client } = setup(() => ({
    status: 200,
    headers: {},
    data: { base_resp: { ret: 1001 } },
  }));
  assert.equal((await client.authStatus()).authenticated, false);
  const failed = setup(() => {
    throw new Error("Cookie: secret; requestbody private");
  }).client;
  await assert.rejects(
    () => failed.authStatus(),
    (error) =>
      error.code === "NETWORK_ERROR" && !error.message.includes("secret"),
  );
  const expired = setup(() => ({
    status: 200,
    headers: {},
    data: { base_resp: { ret: 543960001 } },
  })).client;
  await assert.rejects(
    () => expired.search({ start_time: 10, end_time: 20 }),
    (error) => error.code === "QUERY_EXPIRED",
  );
});

test("unknown account cannot be selected", async () => {
  const { client, calls } = setup(() =>
    success({ list: [{ appid: "allowed" }] }),
  );
  await assert.rejects(
    () => client.selectAccount("other"),
    (error) => error.code === "INVALID_ACCOUNT",
  );
  assert.equal(calls.length, 1);
});

test("optional session persistence survives restart and logout deletes only its file", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "wedata-test-"));
  try {
    const sessionFile = path.join(directory, "session.json");
    const { client } = setup(() => success({ list: [] }), sessionFile);
    await client.jar.setCookie("session=synthetic; Path=/; Secure", ORIGIN);
    await client.save();
    assert.equal((await fs.stat(sessionFile)).mode & 0o777, 0o600);
    const fresh = setup(() => success({ list: [] }), sessionFile).client;
    await fresh.load();
    assert.equal(await fresh.jar.getCookieString(ORIGIN), "session=synthetic");
    await fresh.logout();
    assert.equal(await fresh.jar.getCookieString(ORIGIN), "");
    await assert.rejects(() => fs.stat(sessionFile), { code: "ENOENT" });
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});
