import { z } from "zod";

export const JS_ERROR_IS_CPF = [0, 1] as const;
export const JsErrorIsCpfSchema = z
  .literal(JS_ERROR_IS_CPF)
  .describe("小程序形态：0 普通小程序，1 多端/CPF 应用");
export type JsErrorIsCpf = z.infer<typeof JsErrorIsCpfSchema>;

export const JS_ERROR_TYPES = [0, 1, 2, 3] as const;
export const JsErrorTypeSchema = z
  .literal(JS_ERROR_TYPES)
  .describe("错误类型：0 全部，1 业务代码错误，2 基础库错误，3 插件错误");
export type JsErrorType = z.infer<typeof JsErrorTypeSchema>;

export const JS_ERROR_INTERVALS = ["day", "hour"] as const;
export const JsErrorIntervalSchema = z
  .enum(JS_ERROR_INTERVALS)
  .describe("趋势时间粒度：day 按天，hour 按小时");
export type JsErrorInterval = z.infer<typeof JsErrorIntervalSchema>;

export const JS_ERROR_OS_NAMES = [0, 1, 2, 3] as const;
export const JsErrorOsNameSchema = z
  .literal(JS_ERROR_OS_NAMES)
  .describe("操作系统：0 全部，1 Android，2 iOS，3 其他");
export type JsErrorOsName = z.infer<typeof JsErrorOsNameSchema>;

export const JS_ERROR_PIE_GROUP_BYS = [
  "OsName",
  "ClientVersion",
  "sdkVersion",
  "DeviceModel",
  "cpfSdkVersion",
] as const;
export const JsErrorPieGroupBySchema = z
  .enum(JS_ERROR_PIE_GROUP_BYS)
  .describe(
    "饼图分布维度：OsName 操作系统、ClientVersion 微信客户端版本、sdkVersion 基础库版本、DeviceModel 机型、cpfSdkVersion 多端基础库版本",
  );
export type JsErrorPieGroupBy = z.infer<typeof JsErrorPieGroupBySchema>;

export const JsErrorTimestampInputSchema = z
  .union([z.number().int(), z.string()])
  .describe(
    "时间戳（支持 Unix 毫秒、Unix 秒自动转毫秒，或带时区的 ISO 8601 字符串如 2026-12-21T00:00:00+08:00）",
  );

// Shared input field groups (internal composition helpers)

const jsErrorBaseInputFields = {
  start_time: JsErrorTimestampInputSchema.describe(
    "起始时间（Unix 毫秒、Unix 秒或含时区 ISO 时间，例如 2026-12-21T00:00:00+08:00）",
  ),
  end_time: JsErrorTimestampInputSchema.describe(
    "结束时间（Unix 毫秒、Unix 秒或含时区 ISO 时间，须大于等于 start_time）",
  ),
  err_type: JsErrorTypeSchema.optional().describe(
    "错误类型：0 全部（默认），1 业务代码错误，2 基础库错误，3 插件错误",
  ),
  app_version: z
    .string()
    .optional()
    .describe('小程序版本号；is_cpf=0 时默认 "0"（全部），is_cpf=1 时默认 ""'),
  cpfUserVersion: z
    .string()
    .optional()
    .describe('多端应用版本号；is_cpf=1 时默认 "0"（全部），is_cpf=0 时默认 ""'),
  is_cpf: JsErrorIsCpfSchema.optional().describe(
    "小程序形态：0 普通小程序（默认），1 多端/CPF 应用",
  ),
};

const jsErrorDetailBaseInputFields = {
  ...jsErrorBaseInputFields,
  errorMsgMd5: z
    .string()
    .min(1)
    .describe("错误信息 MD5（来自 wedata_js_error_list）"),
  errorStackMd5: z
    .string()
    .min(1)
    .describe("错误堆栈 MD5（来自 wedata_js_error_list）"),
};

const jsErrorPaginationFilterFields = {
  offset: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe("分页起始偏移量，默认 0"),
  limit: z
    .number()
    .int()
    .min(1)
    .max(100)
    .optional()
    .describe("单页返回条数，范围 1–100，默认 10"),
  openid: z.string().optional().describe('按用户 OpenID 过滤，默认 ""'),
  keyword: z.string().optional().describe('按错误信息关键词搜索，默认 ""'),
};

// --- 1. JS 错误筛选项与搜索能力 (getInfo) ---

export const JsErrorInfoInputSchema = z.object({
  is_cpf: JsErrorIsCpfSchema.optional().describe(
    "小程序形态：0 普通小程序（默认），1 多端/CPF 应用",
  ),
});
export type JsErrorInfoInput = z.infer<typeof JsErrorInfoInputSchema>;

export const JsErrorInfoResultSchema = z.looseObject({
  canSearch: z
    .boolean()
    .optional()
    .describe("当前小程序是否允许按关键词或 OpenID 搜索错误"),
  appVersion: z
    .array(z.string())
    .optional()
    .describe("可选小程序版本号列表"),
  cpfUserVersion: z
    .array(z.string())
    .optional()
    .describe("可选多端应用版本号列表"),
  clientVersion: z
    .array(z.string())
    .optional()
    .describe("可选微信客户端版本号列表"),
  sdkVersion: z
    .array(z.string())
    .optional()
    .describe("可选小程序基础库版本号列表"),
  cpfSdkVersion: z
    .array(z.string())
    .optional()
    .describe("可选多端基础库版本号列表"),
});
export type JsErrorInfoResult = z.infer<typeof JsErrorInfoResultSchema>;

// --- 2. JS 错误整体趋势 (getTrend) ---

export const JsErrorTrendPointSchema = z.looseObject({
  date: z.string().describe("时间刻度标签（按天或按小时）"),
  pv: z.number().describe("该时间段错误发生次数（PV）"),
  uv: z.number().describe("该时间段受影响用户数（UV）"),
});
export type JsErrorTrendPoint = z.infer<typeof JsErrorTrendPointSchema>;

export const JsErrorTrendInputSchema = z.object({
  ...jsErrorBaseInputFields,
  interval: JsErrorIntervalSchema.optional().describe(
    "时间粒度：day 按天（默认），hour 按小时",
  ),
});
export type JsErrorTrendInput = z.infer<typeof JsErrorTrendInputSchema>;

export const JsErrorTrendResultSchema = z.looseObject({
  totalPv: z.number().optional().describe("查询区间内错误总次数（PV）"),
  totalUv: z.number().optional().describe("查询区间内受影响总用户数（UV）"),
  list: z.array(JsErrorTrendPointSchema).describe("按时间粒度汇总的错误趋势列表"),
});
export type JsErrorTrendResult = z.infer<typeof JsErrorTrendResultSchema>;

// --- 3. JS 错误聚合列表 (getSummary) ---

export const JsErrorSummaryItemSchema = z.looseObject({
  errorMsg: z.string().describe("错误信息摘要"),
  errorMsgMd5: z
    .string()
    .describe(
      "错误信息 MD5，可用于 wedata_js_error_detail_trend / pie / table 查询明细",
    ),
  errorStack: z.string().describe("错误堆栈内容"),
  errorStackMd5: z
    .string()
    .describe(
      "错误堆栈 MD5，可用于 wedata_js_error_detail_trend / pie / table 查询明细",
    ),
  pv: z.number().describe("错误发生次数（PV）"),
  pv_percent: z
    .union([z.string(), z.number()])
    .describe("该错误次数占总错误次数的比例"),
  uv: z.number().describe("受影响用户数（UV）"),
  uv_percent: z
    .union([z.string(), z.number()])
    .describe("该错误影响用户数占总影响用户数的比例"),
});
export type JsErrorSummaryItem = z.infer<typeof JsErrorSummaryItemSchema>;

export const JsErrorSummaryInputSchema = z.object({
  ...jsErrorBaseInputFields,
  ...jsErrorPaginationFilterFields,
});
export type JsErrorSummaryInput = z.infer<typeof JsErrorSummaryInputSchema>;

export const JsErrorSummaryResultSchema = z.looseObject({
  totalCount: z.number().optional().describe("符合条件的聚合错误总条数"),
  list: z.array(JsErrorSummaryItemSchema).describe("聚合后的 JS 错误列表"),
});
export type JsErrorSummaryResult = z.infer<typeof JsErrorSummaryResultSchema>;

// --- 4. 单条 JS 错误趋势 (getDetailTrend) ---

export const JsErrorDetailTrendInputSchema = z.object({
  ...jsErrorDetailBaseInputFields,
  interval: JsErrorIntervalSchema.optional().describe(
    "时间粒度：day 按天（默认），hour 按小时",
  ),
});
export type JsErrorDetailTrendInput = z.infer<
  typeof JsErrorDetailTrendInputSchema
>;

export const JsErrorDetailTrendResultSchema = JsErrorTrendResultSchema;
export type JsErrorDetailTrendResult = JsErrorTrendResult;

// --- 5. 单条 JS 错误维度分布饼图 (getDetailPie) ---

export const JsErrorPieItemSchema = z.looseObject({
  key: z
    .union([z.string(), z.number()])
    .describe("维度取值（如操作系统、客户端版本、基础库版本或机型）"),
  pv: z.number().describe("该维度取值下的错误次数（PV）"),
  uv: z.number().describe("该维度取值下的受影响用户数（UV）"),
});
export type JsErrorPieItem = z.infer<typeof JsErrorPieItemSchema>;

export const JsErrorDetailPieInputSchema = z.object({
  ...jsErrorDetailBaseInputFields,
  groupby: JsErrorPieGroupBySchema,
});
export type JsErrorDetailPieInput = z.infer<typeof JsErrorDetailPieInputSchema>;

export const JsErrorDetailPieResultSchema = z.looseObject({
  totalPv: z.number().optional().describe("查询区间内该错误总次数（PV）"),
  totalUv: z.number().optional().describe("查询区间内该错误受影响总用户数（UV）"),
  list: z.array(JsErrorPieItemSchema).describe("按指定维度统计的分布列表"),
});
export type JsErrorDetailPieResult = z.infer<
  typeof JsErrorDetailPieResultSchema
>;

// --- 6. 单条 JS 错误明细表格 (getDetailTable) ---

export const JsErrorDetailTableRowSchema = z.looseObject({
  errorMsg: z.string().optional().describe("错误信息内容"),
  errorMsgMd5: z.string().optional().describe("错误信息 MD5"),
  errorStack: z.string().optional().describe("错误堆栈内容"),
  errorStackMd5: z.string().optional().describe("错误堆栈 MD5"),
  TimeStamp: z
    .union([z.string(), z.number()])
    .optional()
    .describe("错误上报时间戳"),
  openId: z.string().optional().describe("触发错误的用户 OpenID"),
  appVersion: z.string().optional().describe("小程序版本号"),
  ClientVersion: z.string().optional().describe("微信客户端版本号"),
  sdkVersion: z.string().optional().describe("小程序基础库版本号"),
  OsName: z.string().optional().describe("操作系统名称"),
  Count: z
    .union([z.string(), z.number()])
    .optional()
    .describe("该条明细对应的错误上报次数"),
  cpfUserVersion: z.string().optional().describe("多端应用版本号"),
  cpfSdkVersion: z.string().optional().describe("多端基础库版本号"),
});
export type JsErrorDetailTableRow = z.infer<typeof JsErrorDetailTableRowSchema>;

export const JsErrorDetailTableInputSchema = z.object({
  ...jsErrorDetailBaseInputFields,
  ...jsErrorPaginationFilterFields,
  sdk_version: z
    .string()
    .optional()
    .describe('基础库版本号，默认 "0"（全部）'),
  os_name: JsErrorOsNameSchema.optional().describe(
    "操作系统：0 全部（默认），1 Android，2 iOS，3 其他",
  ),
  client_version: z
    .string()
    .optional()
    .describe('微信客户端版本号，默认 "0"（全部）'),
  cpfSdkVersion: z
    .string()
    .optional()
    .describe('多端基础库版本号；is_cpf=1 时默认 "0"（全部），is_cpf=0 时默认 ""'),
});
export type JsErrorDetailTableInput = z.infer<
  typeof JsErrorDetailTableInputSchema
>;

export const JsErrorDetailTableResultSchema = z.looseObject({
  totalCount: z.number().optional().describe("符合条件的错误明细总条数"),
  list: z.array(JsErrorDetailTableRowSchema).describe("错误上报明细列表"),
});
export type JsErrorDetailTableResult = z.infer<
  typeof JsErrorDetailTableResultSchema
>;

// --- Wire payloads ---

export interface JsErrorInfoWireQuery {
  is_cpf: JsErrorIsCpf;
}

export interface JsErrorBaseWireQuery {
  start_time: number;
  end_time: number;
  err_type: JsErrorType;
  app_version: string;
  cpfUserVersion: string;
  is_cpf: JsErrorIsCpf;
}

export interface JsErrorDetailBaseWireQuery extends JsErrorBaseWireQuery {
  errorMsgMd5: string;
  errorStackMd5: string;
}

export interface JsErrorTrendWireQuery extends JsErrorBaseWireQuery {
  interval: JsErrorInterval;
}

export interface JsErrorSummaryWireQuery extends JsErrorBaseWireQuery {
  offset: number;
  limit: number;
  openid: string;
  keyword: string;
}

export interface JsErrorDetailTrendWireQuery
  extends JsErrorDetailBaseWireQuery {
  interval: JsErrorInterval;
}

export interface JsErrorDetailPieWireQuery extends JsErrorDetailBaseWireQuery {
  groupby: JsErrorPieGroupBy;
}

export interface JsErrorDetailTableWireQuery
  extends JsErrorDetailBaseWireQuery {
  offset: number;
  limit: number;
  openid: string;
  keyword: string;
  sdk_version: string;
  os_name: JsErrorOsName;
  client_version: string;
  cpfSdkVersion: string;
}
