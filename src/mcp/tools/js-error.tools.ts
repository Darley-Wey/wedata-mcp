import {
  JsErrorDetailPieInputSchema,
  JsErrorDetailPieResultSchema,
  JsErrorDetailTableInputSchema,
  JsErrorDetailTableResultSchema,
  JsErrorDetailTrendInputSchema,
  JsErrorDetailTrendResultSchema,
  JsErrorInfoInputSchema,
  JsErrorInfoResultSchema,
  JsErrorSummaryInputSchema,
  JsErrorSummaryResultSchema,
  JsErrorTrendInputSchema,
  JsErrorTrendResultSchema,
} from "../../api/js-error/types.js";
import { registerJsonTool, type ToolModule } from "../types.js";

const READ_ONLY_ANNOTATIONS = {
  readOnlyHint: true,
  idempotentHint: true,
  openWorldHint: true,
} as const;

export const jsErrorToolModule: ToolModule = {
  name: "js-error",
  register(server, runtime) {
    registerJsonTool(server, runtime, {
      name: "wedata_js_error_info",
      title: "查询 We分析 JS 错误筛选项",
      description:
        "查询 We分析小程序 JS 错误页面的可选版本号列表（小程序版本、客户端版本、基础库版本、多端版本）以及是否支持关键词/OpenID 搜索；需要先完成登录。",
      inputSchema: JsErrorInfoInputSchema,
      outputSchema: JsErrorInfoResultSchema,
      annotations: READ_ONLY_ANNOTATIONS,
      handler(input, rt) {
        return rt.apis.jsError.getInfo(input);
      },
    });

    registerJsonTool(server, runtime, {
      name: "wedata_js_error_trend",
      title: "查询 We分析 JS 错误趋势",
      description:
        "按天或按小时查询 We分析小程序 JS 错误整体发生次数（PV）与影响用户数（UV）趋势，支持按错误类型与版本筛选；需要先完成登录。时间支持 Unix 毫秒、Unix 秒或含时区 ISO 字符串。",
      inputSchema: JsErrorTrendInputSchema,
      outputSchema: JsErrorTrendResultSchema,
      annotations: READ_ONLY_ANNOTATIONS,
      handler(input, rt) {
        return rt.apis.jsError.getTrend(input);
      },
    });

    registerJsonTool(server, runtime, {
      name: "wedata_js_error_list",
      title: "查询 We分析 JS 错误列表",
      description:
        "分页查询 We分析小程序聚合后的 JS 错误列表（含错误摘要、堆栈、PV/UV 与占比），支持按关键词、OpenID、错误类型与版本过滤；返回的 errorMsgMd5 与 errorStackMd5 可用于详情查询工具。",
      inputSchema: JsErrorSummaryInputSchema,
      outputSchema: JsErrorSummaryResultSchema,
      annotations: READ_ONLY_ANNOTATIONS,
      handler(input, rt) {
        return rt.apis.jsError.getSummary(input);
      },
    });

    registerJsonTool(server, runtime, {
      name: "wedata_js_error_detail_trend",
      title: "查询 We分析单条 JS 错误趋势",
      description:
        "根据 errorMsgMd5 与 errorStackMd5 按天或按小时查询单条 JS 错误的 PV/UV 变化趋势；MD5 值来自 wedata_js_error_list。",
      inputSchema: JsErrorDetailTrendInputSchema,
      outputSchema: JsErrorDetailTrendResultSchema,
      annotations: READ_ONLY_ANNOTATIONS,
      handler(input, rt) {
        return rt.apis.jsError.getDetailTrend(input);
      },
    });

    registerJsonTool(server, runtime, {
      name: "wedata_js_error_detail_pie",
      title: "查询 We分析单条 JS 错误分布",
      description:
        "根据 errorMsgMd5 与 errorStackMd5 查询单条 JS 错误在指定维度（操作系统、微信客户端版本、基础库版本、机型、多端基础库版本）上的 PV/UV 分布；MD5 值来自 wedata_js_error_list。",
      inputSchema: JsErrorDetailPieInputSchema,
      outputSchema: JsErrorDetailPieResultSchema,
      annotations: READ_ONLY_ANNOTATIONS,
      handler(input, rt) {
        return rt.apis.jsError.getDetailPie(input);
      },
    });

    registerJsonTool(server, runtime, {
      name: "wedata_js_error_detail_table",
      title: "查询 We分析单条 JS 错误明细",
      description:
        "根据 errorMsgMd5 与 errorStackMd5 分页查询单条 JS 错误的具体上报明细记录（含用户 OpenID、时间戳、客户端/基础库/小程序版本、操作系统与堆栈），支持多维度过滤。",
      inputSchema: JsErrorDetailTableInputSchema,
      outputSchema: JsErrorDetailTableResultSchema,
      annotations: READ_ONLY_ANNOTATIONS,
      handler(input, rt) {
        return rt.apis.jsError.getDetailTable(input);
      },
    });
  },
};
