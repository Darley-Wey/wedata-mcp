import { assertPrivateSession } from "./private-session.js";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { CookieJar } from "tough-cookie";
import type { WeDataCodecLike } from "../src/core/codec.js";
import { WEDATA_ORIGIN } from "../src/core/constants.js";
import { WeDataError, toPublicErrorPayload } from "../src/core/errors.js";
import { CookieJarStore, type WriteOptions } from "../src/core/session-store.js";
import {
  WeDataTransport,
  type HttpRequestConfig,
  type HttpResponse,
} from "../src/core/transport.js";

const mockCodec: WeDataCodecLike = {
  encode: async (data) => ({ __query__: JSON.stringify(data) }),
  decode: async (data) => data,
};

function createTransport(
  handler: (
    config: HttpRequestConfig,
    jar: CookieJar,
  ) => HttpResponse | Promise<HttpResponse>,
  sessionFile: string | null = null,
  codec: WeDataCodecLike = mockCodec,
) {
  const calls: HttpRequestConfig[] = [];
  const transport = new WeDataTransport({
    sessionFile,
    codec,
    httpFactory: (jar) => ({
      request: async <T = unknown>(config: HttpRequestConfig) => {
        calls.push(config);
        return (await handler(config, jar)) as HttpResponse<T>;
      },
    }),
  });
  return { transport, calls };
}

test("requestJson sends swedatatoken from CookieJar, handles GET/POST encoding and referer", async () => {
  const { transport, calls } = createTransport(() => ({
    status: 200,
    headers: {},
    data: { base_resp: { ret: 0 }, ok: true },
  }));
  await transport.jar.setCookie(
    "s_wedatatoken=synthetic-token; Path=/mp2; Secure",
    `${WEDATA_ORIGIN}/mp2`,
  );

  const getRes = await transport.requestJson<{ ok: boolean }>(
    "/login/getLoginList",
    {
      data: { page: 1 },
      referer: "/mp2/custom/page",
    },
  );
  assert.equal(getRes.ok, true);
  assert.equal(calls[0]?.url, `${WEDATA_ORIGIN}/mp2/cgi/login/getLoginList`);
  assert.equal(calls[0]?.method, "GET");
  assert.equal(calls[0]?.headers?.swedatatoken, "synthetic-token");
  assert.equal(calls[0]?.headers?.Referer, `${WEDATA_ORIGIN}/mp2/custom/page`);
  assert.deepEqual(calls[0]?.params, { __query__: JSON.stringify({ page: 1 }) });

  await transport.requestJson("/plain/endpoint", {
    method: "POST",
    encoded: false,
    decodeResponse: false,
    basePath: "/mp2/api",
    referer: "https://wedata.weixin.qq.com/mp2/dashboard",
    data: { raw: 42 },
  });
  assert.equal(calls[1]?.url, `${WEDATA_ORIGIN}/mp2/api/plain/endpoint`);
  assert.equal(calls[1]?.method, "POST");
  assert.equal(calls[1]?.headers?.Referer, `${WEDATA_ORIGIN}/mp2/dashboard`);
  assert.deepEqual(calls[1]?.data, { raw: 42 });
});

test("requestJson rejects plain params on a GET with default encoding", async () => {
  const { transport, calls } = createTransport(() => ({
    status: 200,
    headers: {},
    data: {},
  }));
  await assert.rejects(
    transport.requestJson("/login/getLoginList", { params: { page: 1 } }),
    { code: "INVALID_ARGUMENT" },
  );
  assert.equal(calls.length, 0);
});

test("requestJson maps HTTP, network, and upstream ret codes without leaking secrets", async () => {
  const network = createTransport(() => {
    throw new Error("Cookie: secret-token; body=private");
  }).transport;
  await assert.rejects(
    () => network.requestJson("/login/getLoginList"),
    (err: unknown) =>
      err instanceof WeDataError &&
      err.code === "NETWORK_ERROR" &&
      !err.message.includes("secret-token"),
  );

  for (const status of [301, 302, 401]) {
    const authFail = createTransport(() => ({
      status,
      headers: {},
      data: {},
    })).transport;
    await assert.rejects(
      () => authFail.requestJson("/login/getLoginList"),
      (err: unknown) => err instanceof WeDataError && err.code === "AUTH_REQUIRED",
    );
  }

  const httpFail = createTransport(() => ({
    status: 502,
    headers: {},
    data: {},
  })).transport;
  await assert.rejects(
    () => httpFail.requestJson("/login/getLoginList"),
    (err: unknown) => err instanceof WeDataError && err.code === "HTTP_ERROR",
  );

  const retCases: Array<[number, string]> = [
    [1001, "AUTH_REQUIRED"],
    [1003, "NO_PERMISSION"],
    [543960001, "QUERY_EXPIRED"],
    [999, "UPSTREAM_ERROR"],
  ];
  for (const [ret, expectedCode] of retCases) {
    const t = createTransport(() => ({
      status: 200,
      headers: {},
      data: { base_resp: { ret } },
    })).transport;
    await assert.rejects(
      () => t.requestJson("/realtimelog/mini/search"),
      (err: unknown) => err instanceof WeDataError && err.code === expectedCode,
    );
  }

  assert.deepEqual(toPublicErrorPayload(new Error("secret internal details")), {
    code: "INTERNAL_ERROR",
    message: "操作失败，请检查配置或重试",
  });
});

test("requestBinary normalizes image/jpg to image/jpeg and rejects invalid responses", async () => {
  const { transport } = createTransport(() => ({
    status: 200,
    headers: { "content-type": "image/jpg; charset=utf-8" },
    data: Uint8Array.from([1, 2, 3, 4]).buffer,
  }));
  const binary = await transport.requestBinary("/export/chart");
  assert.equal(binary.mimeType, "image/jpeg");
  assert.deepEqual(binary.data, Buffer.from([1, 2, 3, 4]));

  const invalidMime = createTransport(() => ({
    status: 200,
    headers: { "content-type": "text/html" },
    data: Buffer.from("<html/>"),
  })).transport;
  await assert.rejects(
    () => invalidMime.requestBinary("/export/chart"),
    (err: unknown) => err instanceof WeDataError && err.code === "UPSTREAM_ERROR",
  );
});

test("session persistence, candidate creation, and adoptSession rollback work cleanly", async () => {
  const directory = await fs.mkdtemp(
    path.join(os.tmpdir(), "wedata-transport-test-"),
  );
  try {
    const sessionFile = path.join(directory, "session.json");
    const { transport } = createTransport(
      () => ({
        status: 200,
        headers: {},
        data: { base_resp: { ret: 0 } },
      }),
      sessionFile,
    );
    await transport.jar.setCookie(
      "session=initial; Path=/; Secure",
      WEDATA_ORIGIN,
    );
    await transport.save();
    await assertPrivateSession(sessionFile);

    const candidate = transport.createCandidate();
    assert.equal(candidate.sessionFile, null);
    assert.equal(candidate.codec, transport.codec);

    const fresh = createTransport(
      () => ({ status: 200, headers: {}, data: { base_resp: { ret: 0 } } }),
      sessionFile,
    ).transport;
    await fresh.load();
    assert.equal(
      await fresh.jar.getCookieString(WEDATA_ORIGIN),
      "session=initial",
    );

    const newJar = new CookieJar();
    await newJar.setCookie("session=adopted; Path=/; Secure", WEDATA_ORIGIN);
    await fresh.adoptSession(newJar);
    assert.equal(
      await fresh.jar.getCookieString(WEDATA_ORIGIN),
      "session=adopted",
    );

    // Trigger save failure by pointing sessionFile at an existing directory
    const broken = createTransport(
      () => ({ status: 200, headers: {}, data: { base_resp: { ret: 0 } } }),
      directory,
    ).transport;
    await broken.jar.setCookie("session=kept; Path=/; Secure", WEDATA_ORIGIN);
    const badCandidateJar = new CookieJar();
    await badCandidateJar.setCookie(
      "session=discarded; Path=/; Secure",
      WEDATA_ORIGIN,
    );
    await assert.rejects(
      () => broken.adoptSession(badCandidateJar),
      (err: unknown) =>
        err instanceof WeDataError && err.code === "SESSION_SAVE_ERROR",
    );
    assert.equal(
      await broken.jar.getCookieString(WEDATA_ORIGIN),
      "session=kept",
    );

    await fresh.clearSession();
    assert.equal(await fresh.jar.getCookieString(WEDATA_ORIGIN), "");
    await assert.rejects(() => fs.stat(sessionFile), { code: "ENOENT" });
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

for (const removalFails of [false, true]) {
  test(`failed adoption rollback prevents loading the candidate (removal fails: ${removalFails})`, async (t) => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "wedata-rollback-"));
    const sessionFile = path.join(directory, "session.json");
    const rm = fs.rm;
    t.after(() => rm(directory, { recursive: true, force: true }));

    const { transport } = createTransport(() => ({
      status: 200,
      headers: {},
      data: { ret: 0 },
    }), sessionFile);
    const previous = transport.jar;
    await previous.setCookie("session=prior; Path=/; Secure", WEDATA_ORIGIN);
    await transport.save();
    const candidate = new CookieJar();
    await candidate.setCookie("session=discarded; Path=/; Secure", WEDATA_ORIGIN);

    if (removalFails) {
      t.mock.method(fs, "rm", async (...args: Parameters<typeof rm>) => {
        if (args[0] === sessionFile) throw new Error("cannot remove session file");
        return rm(...args);
      });
    }
    let isCurrent = true;
    let load: Promise<void> | undefined;
    const rollbackError = new Error("cannot save restored session");
    let releaseSave!: () => void;
    const delayedSave = new Promise<void>((resolve) => {
      releaseSave = resolve;
    });
    let request: Promise<unknown> | undefined;
    const save = CookieJarStore.prototype.save;
    t.mock.method(CookieJarStore.prototype, "save", async function (
      this: CookieJarStore,
      jar: CookieJar,
      options?: WriteOptions,
    ) {
      if (jar === previous) throw rollbackError;
      if (request) {
        await delayedSave;
        return await save.call(this, jar, options);
      }
      const committed = await save.call(this, jar, options);
      request = transport.requestJson("/login/getLoginList");
      // Let the response reach its save path while adoption owns the queue.
      await new Promise<void>((resolve) => setImmediate(resolve));
      isCurrent = false;
      load = transport.load();
      return committed;
    });

    try {
      await assert.rejects(transport.adoptSession(candidate, {
        isCurrent: () => isCurrent,
        onCommit: () => assert.fail("superseded candidate was committed"),
      }), (error) => error === rollbackError);
    } finally {
      releaseSave();
      await request;
    }
    await load;
    await transport.load();
    assert.equal(transport.jar, previous);
    if (!removalFails) {
      const fresh = new WeDataTransport({ sessionFile });
      await fresh.load();
      assert.equal(await fresh.jar.getCookieString(WEDATA_ORIGIN), "");
    }
  });
}

test("superseded adoptSession discards staged temp file without touching authoritative session file", async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "wedata-stage-"));
  const sessionFile = path.join(directory, "session.json");
  const { writeFile } = fs;
  t.after(() => fs.rm(directory, { recursive: true, force: true }));

  const { transport } = createTransport(() => ({
    status: 200,
    headers: {},
    data: { ret: 0 },
  }), sessionFile);
  const previous = transport.jar;
  await previous.setCookie("session=prior; Path=/; Secure", WEDATA_ORIGIN);
  await transport.save();

  const candidate = new CookieJar();
  await candidate.setCookie("session=expired; Path=/; Secure", WEDATA_ORIGIN);

  let stagingStarted!: () => void;
  const started = new Promise<void>((resolve) => {
    stagingStarted = resolve;
  });
  let releaseStaging!: () => void;
  const gate = new Promise<void>((resolve) => {
    releaseStaging = resolve;
  });

  t.mock.method(fs, "writeFile", async (...args: Parameters<typeof writeFile>) => {
    if (typeof args[0] === "string" && args[0].startsWith(`${sessionFile}.`)) {
      stagingStarted();
      await gate;
    }
    return writeFile(...args);
  });

  let isCurrent = true;
  const adoption = transport.adoptSession(candidate, {
    isCurrent: () => isCurrent,
    onCommit: () => assert.fail("superseded candidate must not commit"),
  });

  await started;
  isCurrent = false;
  releaseStaging();
  await adoption;

  assert.equal(transport.jar, previous);
  const files = await fs.readdir(directory);
  assert.deepEqual(files, ["session.json"]);
  const fresh = new WeDataTransport({ sessionFile });
  await fresh.load();
  assert.equal(
    await fresh.jar.getCookieString(WEDATA_ORIGIN),
    "session=prior",
  );
});
