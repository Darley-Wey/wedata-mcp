import assert from "node:assert/strict";
import test from "node:test";
import { createWeDataApis } from "../src/api/index.js";
import { JsErrorApi } from "../src/api/js-error/api.js";
import {
  buildJsErrorDetailPieQuery,
  buildJsErrorDetailTableQuery,
  buildJsErrorDetailTrendQuery,
  buildJsErrorInfoQuery,
  buildJsErrorSummaryQuery,
  buildJsErrorTrendQuery,
  parseJsErrorTimestampMs,
} from "../src/api/js-error/query.js";
import type {
  JsErrorInterval,
  JsErrorIsCpf,
  JsErrorOsName,
  JsErrorPieGroupBy,
  JsErrorType,
} from "../src/api/js-error/types.js";
import type { WeDataCodecLike } from "../src/core/codec.js";
import { WEDATA_MP2_BASE, WEDATA_ORIGIN } from "../src/core/constants.js";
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
  return { api: apis.jsError, calls };
}

function decodeEncodedPayload(
  call: HttpRequestConfig | undefined,
): Record<string, unknown> {
  const container =
    call?.method === "GET"
      ? (call.params as { __query__?: string } | undefined)
      : (call?.data as { __query__?: string } | undefined);
  assert.ok(container?.__query__, "expected encoded __query__ payload");
  return JSON.parse(container.__query__) as Record<string, unknown>;
}

test("parseJsErrorTimestampMs accepts Unix ms, Unix seconds, numeric strings, and ISO with timezone", () => {
  const expectedMs = Date.parse("2026-12-21T00:00:00+08:00");
  const expectedSec = Math.floor(expectedMs / 1000);

  assert.equal(parseJsErrorTimestampMs(expectedMs), expectedMs);
  assert.equal(parseJsErrorTimestampMs(expectedSec), expectedMs);
  assert.equal(parseJsErrorTimestampMs(String(expectedMs)), expectedMs);
  assert.equal(parseJsErrorTimestampMs(String(expectedSec)), expectedMs);
  assert.equal(
    parseJsErrorTimestampMs("2026-12-21T00:00:00+08:00"),
    expectedMs,
  );
  assert.equal(
    parseJsErrorTimestampMs("2026-12-20T16:00:00Z"),
    expectedMs,
  );
  // Boundary: equal start_time and end_time is allowed
  const equalRange = buildJsErrorTrendQuery({
    start_time: expectedMs,
    end_time: expectedMs,
  });
  assert.equal(equalRange.start_time, expectedMs);
  assert.equal(equalRange.end_time, expectedMs);
});

test("query builders resolve is_cpf version defaults and trim filters cleanly", () => {
  const start = 1766160000000;
  const end = 1766764800000;

  assert.deepEqual(buildJsErrorInfoQuery(), { is_cpf: 0 });
  assert.deepEqual(buildJsErrorInfoQuery({ is_cpf: 1 }), { is_cpf: 1 });

  // Normal mini program defaults (is_cpf = 0)
  assert.deepEqual(
    buildJsErrorTrendQuery({ start_time: start, end_time: end }),
    {
      start_time: start,
      end_time: end,
      interval: "day",
      err_type: 0,
      app_version: "0",
      cpfUserVersion: "",
      is_cpf: 0,
    },
  );

  // CPF / multi-platform defaults (is_cpf = 1)
  assert.deepEqual(
    buildJsErrorTrendQuery({ start_time: start, end_time: end, is_cpf: 1 }),
    {
      start_time: start,
      end_time: end,
      interval: "day",
      err_type: 0,
      app_version: "",
      cpfUserVersion: "0",
      is_cpf: 1,
    },
  );

  assert.deepEqual(
    buildJsErrorSummaryQuery({
      start_time: start,
      end_time: end,
      offset: 20,
      limit: 50,
      openid: "  o-123  ",
      keyword: "  TypeError  ",
      err_type: 1,
      app_version: " 2.1.0 ",
    }),
    {
      start_time: start,
      end_time: end,
      offset: 20,
      limit: 50,
      openid: "o-123",
      keyword: "TypeError",
      err_type: 1,
      app_version: "2.1.0",
      cpfUserVersion: "",
      is_cpf: 0,
    },
  );

  // Detail table defaults for is_cpf = 0 vs is_cpf = 1
  assert.deepEqual(
    buildJsErrorDetailTableQuery({
      start_time: start,
      end_time: end,
      errorMsgMd5: "  msgMd5  ",
      errorStackMd5: "  stackMd5  ",
    }),
    {
      start_time: start,
      end_time: end,
      errorMsgMd5: "msgMd5",
      errorStackMd5: "stackMd5",
      offset: 0,
      limit: 10,
      openid: "",
      keyword: "",
      sdk_version: "0",
      os_name: 0,
      err_type: 0,
      app_version: "0",
      client_version: "0",
      cpfUserVersion: "",
      cpfSdkVersion: "",
      is_cpf: 0,
    },
  );

  assert.deepEqual(
    buildJsErrorDetailTableQuery({
      start_time: start,
      end_time: end,
      errorMsgMd5: "msgMd5",
      errorStackMd5: "stackMd5",
      is_cpf: 1,
    }),
    {
      start_time: start,
      end_time: end,
      errorMsgMd5: "msgMd5",
      errorStackMd5: "stackMd5",
      offset: 0,
      limit: 10,
      openid: "",
      keyword: "",
      sdk_version: "0",
      os_name: 0,
      err_type: 0,
      app_version: "",
      client_version: "0",
      cpfUserVersion: "0",
      cpfSdkVersion: "0",
      is_cpf: 1,
    },
  );
});

test("query builders reject invalid timestamps, reversed ranges, pagination, enums, and empty MD5s", () => {
  const validStart = 1766160000000;
  const validEnd = 1766764800000;

  for (const badTs of [
    -1,
    1.5,
    "2026-12-21 00:00:00",
    "invalid+08:00",
    "",
  ]) {
    assert.throws(
      () => parseJsErrorTimestampMs(badTs),
      (err: unknown) =>
        err instanceof WeDataError && err.code === "INVALID_ARGUMENT",
      `expected INVALID_ARGUMENT for ${String(badTs)}`,
    );
  }

  assert.throws(
    () =>
      buildJsErrorTrendQuery({
        start_time: validEnd,
        end_time: validStart,
      }),
    (err: unknown) =>
      err instanceof WeDataError &&
      err.code === "INVALID_ARGUMENT" &&
      /晚于/.test(err.message),
  );

  assert.throws(
    () => buildJsErrorInfoQuery({ is_cpf: 2 as JsErrorIsCpf }),
    (err: unknown) =>
      err instanceof WeDataError && err.code === "INVALID_ARGUMENT",
  );

  assert.throws(
    () =>
      buildJsErrorTrendQuery({
        start_time: validStart,
        end_time: validEnd,
        interval: "week" as JsErrorInterval,
      }),
    (err: unknown) =>
      err instanceof WeDataError && err.code === "INVALID_ARGUMENT",
  );

  assert.throws(
    () =>
      buildJsErrorTrendQuery({
        start_time: validStart,
        end_time: validEnd,
        err_type: 9 as JsErrorType,
      }),
    (err: unknown) =>
      err instanceof WeDataError && err.code === "INVALID_ARGUMENT",
  );

  for (const badLimit of [0, 101, 1.5]) {
    assert.throws(
      () =>
        buildJsErrorSummaryQuery({
          start_time: validStart,
          end_time: validEnd,
          limit: badLimit,
        }),
      (err: unknown) =>
        err instanceof WeDataError && err.code === "INVALID_ARGUMENT",
    );
  }

  assert.throws(
    () =>
      buildJsErrorSummaryQuery({
        start_time: validStart,
        end_time: validEnd,
        offset: -1,
      }),
    (err: unknown) =>
      err instanceof WeDataError && err.code === "INVALID_ARGUMENT",
  );

  assert.throws(
    () =>
      buildJsErrorDetailTrendQuery({
        start_time: validStart,
        end_time: validEnd,
        errorMsgMd5: "   ",
        errorStackMd5: "stackMd5",
      }),
    (err: unknown) =>
      err instanceof WeDataError && err.code === "INVALID_ARGUMENT",
  );

  assert.throws(
    () =>
      buildJsErrorDetailPieQuery({
        start_time: validStart,
        end_time: validEnd,
        errorMsgMd5: "msgMd5",
        errorStackMd5: "stackMd5",
        groupby: "BadGroup" as JsErrorPieGroupBy,
      }),
    (err: unknown) =>
      err instanceof WeDataError && err.code === "INVALID_ARGUMENT",
  );

  assert.throws(
    () =>
      buildJsErrorDetailTableQuery({
        start_time: validStart,
        end_time: validEnd,
        errorMsgMd5: "msgMd5",
        errorStackMd5: "stackMd5",
        os_name: 4 as JsErrorOsName,
      }),
    (err: unknown) =>
      err instanceof WeDataError && err.code === "INVALID_ARGUMENT",
  );
});

test("JsErrorApi covers all 6 endpoints with exact paths, HTTP methods, referers, and encoded payloads", async () => {
  const { api, calls } = setup((config) => {
    if (config.url.endsWith(JsErrorApi.INFO_ENDPOINT)) {
      return success({
        canSearch: true,
        appVersion: ["1.0.0", "1.1.0"],
        cpfUserVersion: [],
        clientVersion: ["8.0.50"],
        sdkVersion: ["3.6.0"],
        cpfSdkVersion: [],
      });
    }
    if (config.url.endsWith(JsErrorApi.TREND_ENDPOINT)) {
      return success({
        totalPv: 120,
        totalUv: 45,
        list: [{ date: "2026-12-21", pv: 120, uv: 45 }],
      });
    }
    if (config.url.endsWith(JsErrorApi.SUMMARY_ENDPOINT)) {
      return success({
        totalCount: 1,
        list: [
          {
            errorMsg: "TypeError: x is undefined",
            errorMsgMd5: "msg-md5-1",
            errorStack: "at pages/index/index.js:12:5",
            errorStackMd5: "stack-md5-1",
            pv: 100,
            pv_percent: "83.33%",
            uv: 40,
            uv_percent: "88.89%",
          },
        ],
      });
    }
    if (config.url.endsWith(JsErrorApi.DETAIL_TREND_ENDPOINT)) {
      return success({
        totalPv: 100,
        totalUv: 40,
        list: [{ date: "2026-12-21 10:00", pv: 100, uv: 40 }],
      });
    }
    if (config.url.endsWith(JsErrorApi.DETAIL_PIE_ENDPOINT)) {
      return success({
        totalPv: 100,
        totalUv: 40,
        list: [
          { key: "Android", pv: 60, uv: 25 },
          { key: "iOS", pv: 40, uv: 15 },
        ],
      });
    }
    if (config.url.endsWith(JsErrorApi.DETAIL_TABLE_ENDPOINT)) {
      return success({
        totalCount: 1,
        list: [
          {
            errorMsg: "TypeError: x is undefined",
            errorMsgMd5: "msg-md5-1",
            errorStack: "at pages/index/index.js:12:5",
            errorStackMd5: "stack-md5-1",
            TimeStamp: "1766160123",
            openId: "o-test",
            appVersion: "1.1.0",
            ClientVersion: "8.0.50",
            sdkVersion: "3.6.0",
            OsName: "Android",
            Count: 2,
          },
        ],
      });
    }
    throw new Error(`Unexpected URL: ${config.url}`);
  });

  const startIso = "2026-12-21T00:00:00+08:00";
  const endIso = "2026-12-28T00:00:00+08:00";
  const startMs = Date.parse(startIso);
  const endMs = Date.parse(endIso);
  const listReferer = `${WEDATA_MP2_BASE}${JsErrorApi.LIST_REFERER}`;
  const detailReferer = `${WEDATA_MP2_BASE}${JsErrorApi.DETAIL_REFERER}`;

  // 1. getInfo (GET)
  const info = await api.getInfo();
  assert.equal(info.canSearch, true);
  assert.deepEqual(info.appVersion, ["1.0.0", "1.1.0"]);
  assert.equal(calls[0]?.method, "GET");
  assert.equal(
    calls[0]?.url,
    `${WEDATA_ORIGIN}/mp2/cgi${JsErrorApi.INFO_ENDPOINT}`,
  );
  assert.equal(calls[0]?.headers?.Referer, listReferer);
  assert.deepEqual(decodeEncodedPayload(calls[0]), { is_cpf: 0 });

  // 2. getTrend (POST)
  const trend = await api.getTrend({
    start_time: startIso,
    end_time: endIso,
    interval: "hour",
    err_type: 1,
  });
  assert.equal(trend.totalPv, 120);
  assert.equal(trend.list.length, 1);
  assert.equal(calls[1]?.method, "POST");
  assert.equal(
    calls[1]?.url,
    `${WEDATA_ORIGIN}/mp2/cgi${JsErrorApi.TREND_ENDPOINT}`,
  );
  assert.equal(calls[1]?.headers?.Referer, listReferer);
  assert.deepEqual(decodeEncodedPayload(calls[1]), {
    start_time: startMs,
    end_time: endMs,
    interval: "hour",
    err_type: 1,
    app_version: "0",
    cpfUserVersion: "",
    is_cpf: 0,
  });

  // 3. getSummary (POST)
  const summary = await api.getSummary({
    start_time: Math.floor(startMs / 1000),
    end_time: Math.floor(endMs / 1000),
    keyword: "TypeError",
  });
  assert.equal(summary.totalCount, 1);
  assert.equal(summary.list[0]?.errorMsgMd5, "msg-md5-1");
  assert.equal(calls[2]?.method, "POST");
  assert.equal(
    calls[2]?.url,
    `${WEDATA_ORIGIN}/mp2/cgi${JsErrorApi.SUMMARY_ENDPOINT}`,
  );
  assert.equal(calls[2]?.headers?.Referer, listReferer);
  assert.deepEqual(decodeEncodedPayload(calls[2]), {
    start_time: startMs,
    end_time: endMs,
    offset: 0,
    limit: 10,
    openid: "",
    keyword: "TypeError",
    err_type: 0,
    app_version: "0",
    cpfUserVersion: "",
    is_cpf: 0,
  });

  // 4. getDetailTrend (POST)
  const detailTrend = await api.getDetailTrend({
    start_time: startMs,
    end_time: endMs,
    errorMsgMd5: "msg-md5-1",
    errorStackMd5: "stack-md5-1",
    interval: "hour",
  });
  assert.equal(detailTrend.totalPv, 100);
  assert.equal(calls[3]?.method, "POST");
  assert.equal(
    calls[3]?.url,
    `${WEDATA_ORIGIN}/mp2/cgi${JsErrorApi.DETAIL_TREND_ENDPOINT}`,
  );
  assert.equal(calls[3]?.headers?.Referer, detailReferer);
  assert.deepEqual(decodeEncodedPayload(calls[3]), {
    start_time: startMs,
    end_time: endMs,
    errorMsgMd5: "msg-md5-1",
    errorStackMd5: "stack-md5-1",
    interval: "hour",
    err_type: 0,
    app_version: "0",
    cpfUserVersion: "",
    is_cpf: 0,
  });

  // 5. getDetailPie (POST)
  const detailPie = await api.getDetailPie({
    start_time: startMs,
    end_time: endMs,
    errorMsgMd5: "msg-md5-1",
    errorStackMd5: "stack-md5-1",
    groupby: "OsName",
  });
  assert.equal(detailPie.list.length, 2);
  assert.equal(calls[4]?.method, "POST");
  assert.equal(
    calls[4]?.url,
    `${WEDATA_ORIGIN}/mp2/cgi${JsErrorApi.DETAIL_PIE_ENDPOINT}`,
  );
  assert.equal(calls[4]?.headers?.Referer, detailReferer);
  assert.deepEqual(decodeEncodedPayload(calls[4]), {
    start_time: startMs,
    end_time: endMs,
    errorMsgMd5: "msg-md5-1",
    errorStackMd5: "stack-md5-1",
    groupby: "OsName",
    err_type: 0,
    app_version: "0",
    cpfUserVersion: "",
    is_cpf: 0,
  });

  // 6. getDetailTable (POST)
  const detailTable = await api.getDetailTable({
    start_time: startMs,
    end_time: endMs,
    errorMsgMd5: "msg-md5-1",
    errorStackMd5: "stack-md5-1",
    os_name: 1,
    limit: 20,
  });
  assert.equal(detailTable.totalCount, 1);
  assert.equal(detailTable.list[0]?.openId, "o-test");
  assert.equal(calls[5]?.method, "POST");
  assert.equal(
    calls[5]?.url,
    `${WEDATA_ORIGIN}/mp2/cgi${JsErrorApi.DETAIL_TABLE_ENDPOINT}`,
  );
  assert.equal(calls[5]?.headers?.Referer, detailReferer);
  assert.deepEqual(decodeEncodedPayload(calls[5]), {
    start_time: startMs,
    end_time: endMs,
    errorMsgMd5: "msg-md5-1",
    errorStackMd5: "stack-md5-1",
    offset: 0,
    limit: 20,
    openid: "",
    keyword: "",
    sdk_version: "0",
    os_name: 1,
    err_type: 0,
    app_version: "0",
    client_version: "0",
    cpfUserVersion: "",
    cpfSdkVersion: "",
    is_cpf: 0,
  });
});

test("JsErrorApi normalizes missing list fields to empty arrays and surfaces transport errors", async () => {
  const { api } = setup(() => success({ totalPv: 0, totalUv: 0 }));
  const trend = await api.getTrend({ start_time: 1000, end_time: 2000 });
  assert.deepEqual(trend.list, []);

  const { api: authFail } = setup(() => ({
    status: 200,
    headers: {},
    data: { base_resp: { ret: 1001 } },
  }));
  await assert.rejects(
    () => authFail.getInfo(),
    (err: unknown) => err instanceof WeDataError && err.code === "AUTH_REQUIRED",
  );
});
