import { z } from "zod";
import { registerJsonTool, type ToolModule } from "../types.js";

const LogMessageSchema = z.object({
  timestamp: z.number().nullable(),
  message: z.string(),
  level: z.number().nullable(),
  decode_error: z.boolean().optional(),
});

const SearchLogsInputSchema = z.object({
  start_time: z
    .union([z.number().int(), z.string()])
    .describe("起始时间，例如 2026-11-15T00:00:00+08:00"),
  end_time: z
    .union([z.number().int(), z.string()])
    .describe("结束时间，例如 2026-11-16T00:00:00+08:00"),
  level: z
    .union([
      z.literal(0),
      z.literal(1),
      z.literal(2),
      z.literal(4),
      z.literal(8),
    ])
    .default(0)
    .describe("0 全部；1 Debug；2 Info及以上；4 Warn及以上；8 Error及以上"),
  platform: z
    .union([z.literal(0), z.literal(1), z.literal(2)])
    .default(0)
    .describe("0 全部；1 Android；2 iOS"),
  openid: z.string().optional(),
  page_url: z.string().optional(),
  filter_msg: z.string().optional(),
  trace_id: z.string().optional(),
  library_version: z.string().optional(),
  client_version: z.string().optional(),
  max_records: z.number().int().min(1).max(1000).default(100),
});

const SearchLogsOutputSchema = z.object({
  aggregate_count: z.number(),
  raw_log_count: z.number(),
  returned_count: z.number(),
  truncated: z.boolean(),
  records: z.array(
    z.looseObject({
      messages: z.array(LogMessageSchema),
    }),
  ),
});

export const realtimeLogToolModule: ToolModule = {
  name: "realtime-log",
  register(server, runtime) {
    registerJsonTool(server, runtime, {
      name: "wedata_search_logs",
      title: "查询 We分析实时日志",
      description:
        "查询 We分析小程序实时日志；需要先独立扫码或桌面快捷登录。自动解码日志和读取远程分片，最多返回 1000 条聚合记录。时间使用 Unix 秒或含时区 ISO 时间。",
      inputSchema: SearchLogsInputSchema,
      outputSchema: SearchLogsOutputSchema,
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: true,
      },
      handler(input, rt) {
        return rt.apis.realtimeLog.search(input);
      },
    });
  },
};
