import { z } from "zod";
import {
  OnlineReportInputSchema,
  OnlineReportResultSchema,
  ReportVersionsSchema,
  PerformanceReportInputSchema,
  PerformanceReportResultSchema,
} from "../../api/performance-report/api.js";
import { registerJsonTool, type ToolModule } from "../types.js";

export const performanceReportToolModule: ToolModule = {
  name: "performance-report",
  register(server, runtime) {
    registerJsonTool(server, runtime, {
      name: "wedata_performance_report",
      title: "查询 We分析线上性能报告",
      description: "默认查询最近 7 天的性能评级、影响和核心指标。指定 days 或传入 wedata_performance_report_versions 返回的版本 ID（v），两者互斥。",
      inputSchema: OnlineReportInputSchema,
      outputSchema: OnlineReportResultSchema,
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
      handler(input, rt) {
        return rt.apis.performanceReport.getReport(input);
      },
    });
    registerJsonTool(server, runtime, {
      name: "wedata_performance_report_versions",
      title: "列出 We分析可评估版本",
      description: "查询线上性能报告可用的版本 ID（v）和版本名称（含发布周期）。",
      inputSchema: z.strictObject({}),
      outputSchema: ReportVersionsSchema,
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
      handler(_, rt) {
        return rt.apis.performanceReport.listVersions();
      },
    });
    registerJsonTool(server, runtime, {
      name: "wedata_performance_report_detail",
      title: "查询 We分析性能检测报告",
      description:
        "默认不传日期，获取最新性能报告。按范围查询时同时传入 start_date 和 end_date，开始日期不能晚于结束日期。",
      inputSchema: PerformanceReportInputSchema,
      outputSchema: PerformanceReportResultSchema,
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
      handler(input, rt) {
        return rt.apis.performanceReport.getDetail(input);
      },
    });
  },
};
