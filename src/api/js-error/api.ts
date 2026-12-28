import { WEDATA_MP2_BASE } from "../../core/constants.js";
import type { WeDataTransport } from "../../core/transport.js";
import {
  buildJsErrorDetailPieQuery,
  buildJsErrorDetailTableQuery,
  buildJsErrorDetailTrendQuery,
  buildJsErrorInfoQuery,
  buildJsErrorSummaryQuery,
  buildJsErrorTrendQuery,
} from "./query.js";
import type {
  JsErrorDetailPieInput,
  JsErrorDetailPieResult,
  JsErrorDetailTableInput,
  JsErrorDetailTableResult,
  JsErrorDetailTrendInput,
  JsErrorDetailTrendResult,
  JsErrorInfoInput,
  JsErrorInfoResult,
  JsErrorSummaryInput,
  JsErrorSummaryResult,
  JsErrorTrendInput,
  JsErrorTrendResult,
} from "./types.js";

function normalizeListResponse<T extends { list?: unknown }>(
  raw: T,
): T & { list: NonNullable<T["list"]> } {
  return {
    ...raw,
    list: (Array.isArray(raw.list) ? raw.list : []) as NonNullable<T["list"]>,
  };
}

export class JsErrorApi {
  static readonly LIST_REFERER = "/js-error-list?lang=zh_CN";
  static readonly DETAIL_REFERER = "/js-error-detail?lang=zh_CN";

  static readonly INFO_ENDPOINT = "/reportdevlog/GetWxaJsErrInfo";
  static readonly TREND_ENDPOINT = "/reportdevlog/GetWxaJsErrTrend";
  static readonly SUMMARY_ENDPOINT = "/reportdevlog/GetWxaJsErrInfoSummary";
  static readonly DETAIL_TREND_ENDPOINT = "/reportdevlog/GetWxaJsErrDetailTrend";
  static readonly DETAIL_PIE_ENDPOINT = "/reportdevlog/GetWxaJsErrDetailPie";
  static readonly DETAIL_TABLE_ENDPOINT = "/reportdevlog/GetWxaJsErrDetailTable";

  constructor(private readonly transport: WeDataTransport) {}

  getInfo(input: JsErrorInfoInput = {}): Promise<JsErrorInfoResult> {
    const data = buildJsErrorInfoQuery(input);
    return this.transport.requestJson<JsErrorInfoResult>(
      JsErrorApi.INFO_ENDPOINT,
      {
        method: "GET",
        referer: `${WEDATA_MP2_BASE}${JsErrorApi.LIST_REFERER}`,
        data,
      },
    );
  }

  async getTrend(input: JsErrorTrendInput): Promise<JsErrorTrendResult> {
    const data = buildJsErrorTrendQuery(input);
    const raw = await this.transport.requestJson<JsErrorTrendResult>(
      JsErrorApi.TREND_ENDPOINT,
      {
        method: "POST",
        referer: `${WEDATA_MP2_BASE}${JsErrorApi.LIST_REFERER}`,
        data,
      },
    );
    return normalizeListResponse(raw);
  }

  async getSummary(input: JsErrorSummaryInput): Promise<JsErrorSummaryResult> {
    const data = buildJsErrorSummaryQuery(input);
    const raw = await this.transport.requestJson<JsErrorSummaryResult>(
      JsErrorApi.SUMMARY_ENDPOINT,
      {
        method: "POST",
        referer: `${WEDATA_MP2_BASE}${JsErrorApi.LIST_REFERER}`,
        data,
      },
    );
    return normalizeListResponse(raw);
  }

  async getDetailTrend(
    input: JsErrorDetailTrendInput,
  ): Promise<JsErrorDetailTrendResult> {
    const data = buildJsErrorDetailTrendQuery(input);
    const raw = await this.transport.requestJson<JsErrorDetailTrendResult>(
      JsErrorApi.DETAIL_TREND_ENDPOINT,
      {
        method: "POST",
        referer: `${WEDATA_MP2_BASE}${JsErrorApi.DETAIL_REFERER}`,
        data,
      },
    );
    return normalizeListResponse(raw);
  }

  async getDetailPie(
    input: JsErrorDetailPieInput,
  ): Promise<JsErrorDetailPieResult> {
    const data = buildJsErrorDetailPieQuery(input);
    const raw = await this.transport.requestJson<JsErrorDetailPieResult>(
      JsErrorApi.DETAIL_PIE_ENDPOINT,
      {
        method: "POST",
        referer: `${WEDATA_MP2_BASE}${JsErrorApi.DETAIL_REFERER}`,
        data,
      },
    );
    return normalizeListResponse(raw);
  }

  async getDetailTable(
    input: JsErrorDetailTableInput,
  ): Promise<JsErrorDetailTableResult> {
    const data = buildJsErrorDetailTableQuery(input);
    const raw = await this.transport.requestJson<JsErrorDetailTableResult>(
      JsErrorApi.DETAIL_TABLE_ENDPOINT,
      {
        method: "POST",
        referer: `${WEDATA_MP2_BASE}${JsErrorApi.DETAIL_REFERER}`,
        data,
      },
    );
    return normalizeListResponse(raw);
  }
}
