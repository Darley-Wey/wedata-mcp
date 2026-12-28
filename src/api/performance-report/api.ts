import { z } from "zod";
import { WEDATA_MP2_BASE } from "../../core/constants.js";
import { WeDataError } from "../../core/errors.js";
import type { WeDataTransport } from "../../core/transport.js";

export const PerformanceReportInputSchema = z.strictObject({
  start_date: z.iso.date().optional().describe("开始日期 YYYY-MM-DD"),
  end_date: z.iso.date().optional().describe("结束日期 YYYY-MM-DD"),
});

const ReportSchema = z.looseObject({
  plan_id: z.number(),
  status: z.number(),
  status_text: z.string().optional(),
  covered_pages: z.array(z.string()).nullish(),
  data: z.looseObject({ generateTime: z.string().optional() }).nullish(),
});

export const PerformanceReportResultSchema = z.object({
  list: z.array(ReportSchema),
  latest: ReportSchema.nullable(),
  latestSuccess: ReportSchema.nullable(),
});

export type PerformanceReportInput = z.infer<typeof PerformanceReportInputSchema>;
export type PerformanceReportResult = z.infer<typeof PerformanceReportResultSchema>;

const referer = `${WEDATA_MP2_BASE}/wxa-monitor-board/performance-report`;

export const OnlineReportInputSchema = z.strictObject({
  days: z.number().int().positive().optional().describe("查询天数，默认 7，官网提供 1、7、30、60"),
  version: z.number().int().positive().optional().describe("版本列表中的数字 ID（v），与 days 互斥"),
});

export const OnlineReportResultSchema = z.object({
  evaluate: z.looseObject({ global_level: z.string().optional() }).nullish(),
  effect: z.looseObject({}).nullish(),
  core_metric_list: z.array(z.looseObject({ metric_type: z.string() })).nullish(),
});

export const ReportVersionsSchema = z.object({
  list: z.array(z.object({ v: z.number().int(), version: z.string() })),
});

export class PerformanceReportApi {
  async listVersions() {
    const { list } = await this.transport.requestJson<z.infer<typeof ReportVersionsSchema>>(
      "/performance_report/getAppInfo", { referer },
    );
    return { list: (list ?? []).map(({ v, version }) => ({ v, version })) };
  }

  async getReport(input: z.infer<typeof OnlineReportInputSchema> = {}) {
    const parsed = OnlineReportInputSchema.safeParse(input);
    if (!parsed.success) {
      throw new WeDataError("days 和 version 必须为正整数", "INVALID_ARGUMENT");
    }
    const { days, version } = parsed.data;
    if (days !== undefined && version !== undefined) {
      throw new WeDataError("days 和 version 不能同时指定", "INVALID_ARGUMENT");
    }
    const query = version === undefined ? `days=${days ?? 7}` : `version=${version}`;
    const { evaluate, effect, core_metric_list } =
      await this.transport.requestJson<z.infer<typeof OnlineReportResultSchema>>(
        `/performance_report/getPerformanceReport?${query}`, { referer },
      );
    if (!evaluate && !effect && !core_metric_list?.length) {
      throw new WeDataError("未返回性能数据，请检查版本 ID 或尝试 1、7、30、60 天");
    }
    return { evaluate, effect, core_metric_list };
  }

  static readonly ENDPOINT = "/performance_report/getLatestPerformanceReportDetail";

  constructor(private readonly transport: WeDataTransport) {}

  async getDetail(input: PerformanceReportInput = {}): Promise<PerformanceReportResult> {
    const parsed = PerformanceReportInputSchema.safeParse(input);
    if (!parsed.success) {
      throw new WeDataError("日期必须为有效的 YYYY-MM-DD", "INVALID_ARGUMENT");
    }
    const { start_date, end_date } = parsed.data;
    let endpoint = PerformanceReportApi.ENDPOINT;
    if (start_date !== undefined || end_date !== undefined) {
      if (!start_date || !end_date || start_date > end_date) {
        throw new WeDataError(
          "请同时提供 start_date 和 end_date，且开始日期不能晚于结束日期",
          "INVALID_ARGUMENT",
        );
      }
      endpoint += `?start_date=${start_date}&end_date=${end_date}`;
    }
    const { list, latest, latestSuccess } =
      await this.transport.requestJson<PerformanceReportResult>(endpoint, {
        method: "GET",
        referer,
      });
    return { list, latest, latestSuccess };
  }
}
