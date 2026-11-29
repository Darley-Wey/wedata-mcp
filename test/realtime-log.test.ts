import test from "node:test";
import assert from "node:assert/strict";
import { createWeDataApis } from "../src/api/index.js";
import {
  buildRealtimeLogQuery,
  decodeLogRecords,
  parseTimestamp,
} from "../src/api/realtime-log/query.js";
import type { LogLevel, LogPlatform } from "../src/api/realtime-log/types.js";
import type { WeDataCodecLike } from "../src/core/codec.js";
import { WEDATA_MP2_BASE } from "../src/core/constants.js";
import { WeDataError } from "../src/core/errors.js";
import {
  WeDataTransport,
  type HttpRequestConfig,
  type HttpResponse,
} from "../src/core/transport.js";

const success = (data: Record<string, unknown>): HttpResponse => ({
  status: 200,
  headers: {},
  data: { base_resp: { ret: 0 }, ...data },
});

const mockCodec: WeDataCodecLike = {
  encode: async (data) => ({ __query__: JSON.stringify(data) }),
  decode: async (data) => data,
};

function setup(
  handler: (config: HttpRequestConfig) => HttpResponse | Promise<HttpResponse>,
) {
  const calls: HttpRequestConfig[] = [];
  const transport = new WeDataTransport({
    codec: mockCodec,
    httpFactory: () => ({
      request: async <T = unknown>(config: HttpRequestConfig) => {
        calls.push(config);
        return (await handler(config)) as HttpResponse<T>;
      },
    }),
  });
  const apis = createWeDataApis(transport);
  return { api: apis.realtimeLog, calls };
}

function decodePayload(call: HttpRequestConfig | undefined) {
  const body = call?.data as { __query__: string } | undefined;
  assert.ok(body?.__query__);
  return JSON.parse(body.__query__) as Record<string, unknown>;
}

const encodedLog = Buffer.from(
  JSON.stringify([[100, ["synthetic log"], 2]]),
).toString("base64");

test("explicit Beijing time and filters match the webpage wire format", () => {
  const payload = buildRealtimeLogQuery({
    start_time: "2026-11-15T00:00:00+08:00",
    end_time: "2026-11-16T00:00:00+08:00",
    level: 8,
    platform: 2,
    openid: " user ",
    page_url: " pages/list/list ",
    filter_msg: " error ",
    trace_id: "trace",
    library_version: "3.18.0",
    client_version: "8.0.80",
  });
  assert.equal(payload.right_timestamp - payload.left_timestamp, 86400);
  assert.deepEqual(payload.equal_filter, {
    platform: 2,
    url: "pages/list/list",
    trace_id: "trace",
    library_version: "3.18.0",
    client_version: "8.0.80",
  });
  assert.equal(payload.openid, "user");
  assert.equal(payload.filter, "error");
  assert.equal(payload.limit, 1000);
  assert.deepEqual(
    buildRealtimeLogQuery({ start_time: 100, end_time: 200 }).equal_filter,
    {},
  );
});

test("ambiguous time zones, milliseconds, reversed ranges and invalid enums are rejected", () => {
  assert.throws(
    () => parseTimestamp("2026-11-15 00:00:00"),
    (err: unknown) =>
      err instanceof WeDataError &&
      err.code === "INVALID_ARGUMENT" &&
      /时区/.test(err.message),
  );
  assert.throws(
    () => parseTimestamp(1794758400000),
    (err: unknown) =>
      err instanceof WeDataError &&
      err.code === "INVALID_ARGUMENT" &&
      /不能传毫秒/.test(err.message),
  );
  assert.throws(
    () => parseTimestamp("invalid+08:00"),
    (err: unknown) =>
      err instanceof WeDataError &&
      err.code === "INVALID_ARGUMENT" &&
      /无效/.test(err.message),
  );
  assert.throws(
    () => buildRealtimeLogQuery({ start_time: 200, end_time: 100 }),
    (err: unknown) =>
      err instanceof WeDataError &&
      err.code === "INVALID_ARGUMENT" &&
      /早于/.test(err.message),
  );
  assert.throws(
    () =>
      buildRealtimeLogQuery({
        start_time: 100,
        end_time: 200,
        level: 3 as LogLevel,
      }),
    (err: unknown) =>
      err instanceof WeDataError && err.code === "INVALID_ARGUMENT",
  );
  assert.throws(
    () =>
      buildRealtimeLogQuery({
        start_time: 100,
        end_time: 200,
        platform: 9 as LogPlatform,
      }),
    (err: unknown) =>
      err instanceof WeDataError && err.code === "INVALID_ARGUMENT",
  );
});

test("TSV Base64 logs reconstruct relative timestamps and preserve Chinese", () => {
  const encoded = Buffer.from(
    JSON.stringify([
      [1794750000, ["解析", "车票"], 2],
      [5, ["error"], 8],
    ]),
  ).toString("base64");
  const first = decodeLogRecords(
    `openid\turl\tmsg\nsynthetic\tpages/list/list\t${encoded}\n`,
  );
  assert.deepEqual(first.records[0]?.messages, [
    { timestamp: 1794750000, message: "解析 车票", level: 2 },
    { timestamp: 1794750005, message: "error", level: 8 },
  ]);
  assert.equal("msg" in (first.records[0] ?? {}), false);
  const second = decodeLogRecords(
    `other\tpages/list/list\t${encoded}`,
    first.header,
  );
  assert.equal(second.records[0]?.openid, "other");
});

test("empty, truncated and missing tmp data are handled explicitly", () => {
  assert.equal(decodeLogRecords("openid\tmsg\n").records.length, 0);
  const truncated = Buffer.from('[[100,["ok"],2],[3,["partial"').toString(
    "base64",
  );
  const records = decodeLogRecords(`msg\n${truncated}`).records;
  assert.equal(records[0]?.messages[0]?.decode_error, true);
  assert.match(records[0]?.messages[0]?.message ?? "", /partial/);

  assert.throws(
    () => decodeLogRecords(undefined),
    (err: unknown) => err instanceof WeDataError && err.code === "DECODE_ERROR",
  );
});

test("search preserves all filters across pieces, sends expected Referer, and marks truncation", async () => {
  const { api, calls } = setup((config) => {
    const payload = decodePayload(config);
    if (payload.piece_index === undefined) {
      return success({
        count: 3,
        total_cnt: 6,
        query_id: "synthetic-query",
        piece_cnt: 3,
        tmp: `openid\tmsg\none\t${encodedLog}\n`,
      });
    }
    return success({ tmp: `${String(payload.piece_index)}\t${encodedLog}\n` });
  });
  const result = await api.search({
    start_time: 10,
    end_time: 20,
    page_url: "pages/a",
    max_records: 3,
  });
  assert.equal(result.aggregate_count, 3);
  assert.equal(result.raw_log_count, 6);
  assert.equal(result.returned_count, 3);
  assert.equal(result.truncated, false);
  assert.equal(calls.length, 3);
  for (const call of calls) {
    assert.equal(
      call.headers?.Referer,
      `${WEDATA_MP2_BASE}/realtime-log/mini`,
    );
    const payload = decodePayload(call);
    assert.deepEqual(payload.equal_filter, { url: "pages/a" });
  }
  assert.equal(decodePayload(calls[2]).query_id, "synthetic-query");
  assert.equal(decodePayload(calls[2]).piece_index, 2);
});

test("max_records limits local results without changing the server limit and validates bounds", async () => {
  const { api, calls } = setup(() =>
    success({
      count: 2,
      total_cnt: 2,
      tmp: `msg\n${encodedLog}\n${encodedLog}`,
    }),
  );
  const result = await api.search({
    start_time: 10,
    end_time: 20,
    max_records: 1,
  });
  assert.equal(result.returned_count, 1);
  assert.equal(result.truncated, true);
  assert.equal(decodePayload(calls[0]).limit, 1000);

  for (const invalid of [0, 1001, 1.5]) {
    await assert.rejects(
      () =>
        api.search({
          start_time: 10,
          end_time: 20,
          max_records: invalid,
        }),
      (err: unknown) =>
        err instanceof WeDataError && err.code === "INVALID_ARGUMENT",
    );
  }
});

test("search surfaces QUERY_EXPIRED and DECODE_ERROR via WeDataError", async () => {
  const expired = setup(() => ({
    status: 200,
    headers: {},
    data: { base_resp: { ret: 543960001 } },
  })).api;
  await assert.rejects(
    () => expired.search({ start_time: 10, end_time: 20 }),
    (err: unknown) => err instanceof WeDataError && err.code === "QUERY_EXPIRED",
  );

  const missingTmp = setup(() => success({ count: 1, total_cnt: 1 })).api;
  await assert.rejects(
    () => missingTmp.search({ start_time: 10, end_time: 20 }),
    (err: unknown) => err instanceof WeDataError && err.code === "DECODE_ERROR",
  );
});
