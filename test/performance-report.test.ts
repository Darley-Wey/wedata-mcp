import assert from "node:assert/strict";
import test from "node:test";
import { PerformanceReportApi } from "../src/api/index.js";
import { WeDataTransport, type HttpRequestConfig } from "../src/core/transport.js";

test("performance report omits dates by default and filters by URL range", async () => {
  const urls: string[] = [];
  const empty = { list: [], latest: null, latestSuccess: null };
  const api = new PerformanceReportApi(new WeDataTransport({
    codec: { encode: async () => ({}), decode: async (data) => data },
    httpFactory: () => ({
      async request<T>({ url, method }: HttpRequestConfig) {
        assert.equal(method, "GET");
        urls.push(url);
        return {
          status: 200,
          headers: {},
          data: { ret: 0, tk: "private", ...empty } as T,
        };
      },
    }),
  }));
  assert.deepEqual(await api.getDetail(), empty);
  await api.getDetail({ start_date: "2026-12-01", end_date: "2026-12-01" });
  await api.getDetail({ start_date: "2026-10-01", end_date: "2026-11-30" });
  for (const input of [
    { start_date: "2026-12-01" },
    { end_date: "2026-12-01" },
    { start_date: "2026-02-29", end_date: "2026-03-01" },
    { start_date: "2026-12-02", end_date: "2026-12-01" },
  ]) {
    await assert.rejects(api.getDetail(input), { code: "INVALID_ARGUMENT" });
  }
  const base = "https://wedata.weixin.qq.com/mp2/cgi/performance_report/getLatestPerformanceReportDetail";
  assert.deepEqual(urls, [
    base,
    base + "?start_date=2026-12-01&end_date=2026-12-01",
    base + "?start_date=2026-10-01&end_date=2026-11-30",
  ]);
});

test("online report defaults to seven days and sends only the selected filter", async () => {
  const urls: string[] = [];
  const report = {
    evaluate: { global_level: "LEVEL_NORMAL" },
    effect: { loss_user_uv: 2 },
    core_metric_list: [{ metric_type: "OPEN_RATE", global_value: 0.96 }],
  };
  const api = new PerformanceReportApi(new WeDataTransport({
    codec: { encode: async () => ({}), decode: async (data) => data },
    httpFactory: () => ({
      async request<T>({ url, method }: HttpRequestConfig) {
        assert.equal(method, "GET");
        urls.push(url);
        const data = url.endsWith("getAppInfo")
          ? { list: [{ v: 269, version: "1.18.8", extra: 1 }] }
          : url.endsWith("days=3") ? {} : report;
        return {
          status: 200, headers: {},
          data: { ret: 0, tk: "private", ...data } as T,
        };
      },
    }),
  }));
  assert.deepEqual(await api.getReport(), report);
  await api.getReport({ days: 30 });
  assert.deepEqual(await api.listVersions(), { list: [{ v: 269, version: "1.18.8" }] });
  await api.getReport({ version: 269 });
  await assert.rejects(api.getReport({ days: 3 }), { code: "UPSTREAM_ERROR" });
  for (const input of [{ days: 0 }, { days: 1.5 }, { version: -1 }, { version: 269, days: 7 }]) {
    await assert.rejects(api.getReport(input), { code: "INVALID_ARGUMENT" });
  }
  const base = "https://wedata.weixin.qq.com/mp2/cgi/performance_report/";
  assert.deepEqual(urls, [
    base + "getPerformanceReport?days=7",
    base + "getPerformanceReport?days=30",
    base + "getAppInfo",
    base + "getPerformanceReport?version=269",
    base + "getPerformanceReport?days=3",
  ]);
});
