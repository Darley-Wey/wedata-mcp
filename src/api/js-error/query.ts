import { WeDataError } from "../../core/errors.js";
import {
  JS_ERROR_INTERVALS,
  JS_ERROR_IS_CPF,
  JS_ERROR_OS_NAMES,
  JS_ERROR_PIE_GROUP_BYS,
  JS_ERROR_TYPES,
  type JsErrorBaseWireQuery,
  type JsErrorDetailBaseWireQuery,
  type JsErrorDetailPieInput,
  type JsErrorDetailPieWireQuery,
  type JsErrorDetailTableInput,
  type JsErrorDetailTableWireQuery,
  type JsErrorDetailTrendInput,
  type JsErrorDetailTrendWireQuery,
  type JsErrorInfoInput,
  type JsErrorInfoWireQuery,
  type JsErrorInterval,
  type JsErrorIsCpf,
  type JsErrorOsName,
  type JsErrorPieGroupBy,
  type JsErrorSummaryInput,
  type JsErrorSummaryWireQuery,
  type JsErrorTrendInput,
  type JsErrorTrendWireQuery,
  type JsErrorType,
} from "./types.js";

const SECONDS_THRESHOLD = 1e12;
const MAX_UNIX_MS = 8_640_000_000_000_000;
const ISO_TZ_SUFFIX = /(Z|[+-]\d{2}:\d{2})$/i;

const VALID_IS_CPF = new Set<number>(JS_ERROR_IS_CPF);
const VALID_ERR_TYPES = new Set<number>(JS_ERROR_TYPES);
const VALID_INTERVALS = new Set<string>(JS_ERROR_INTERVALS);
const VALID_OS_NAMES = new Set<number>(JS_ERROR_OS_NAMES);
const VALID_PIE_GROUP_BYS = new Set<string>(JS_ERROR_PIE_GROUP_BYS);

interface JsErrorBaseInputLike {
  start_time: number | string;
  end_time: number | string;
  err_type?: JsErrorType;
  app_version?: string;
  cpfUserVersion?: string;
  is_cpf?: JsErrorIsCpf;
}

interface JsErrorDetailBaseInputLike extends JsErrorBaseInputLike {
  errorMsgMd5: string;
  errorStackMd5: string;
}

export function parseJsErrorTimestampMs(value: number | string): number {
  if (typeof value === "number") {
    if (!Number.isInteger(value) || value < 0 || value > MAX_UNIX_MS) {
      throw new WeDataError(
        "时间戳须为非负整数（Unix 毫秒或 Unix 秒）",
        "INVALID_ARGUMENT",
      );
    }
    return value < SECONDS_THRESHOLD ? value * 1000 : value;
  }

  if (typeof value !== "string") {
    throw new WeDataError(
      "时间须为 Unix 毫秒、Unix 秒或带时区的 ISO 时间，例如 2026-12-21T00:00:00+08:00",
      "INVALID_ARGUMENT",
    );
  }

  const trimmed = value.trim();
  if (/^\d+$/.test(trimmed)) {
    const parsed = Number(trimmed);
    if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > MAX_UNIX_MS) {
      throw new WeDataError("时间戳数值超出合法范围", "INVALID_ARGUMENT");
    }
    return parsed < SECONDS_THRESHOLD ? parsed * 1000 : parsed;
  }

  if (!ISO_TZ_SUFFIX.test(trimmed)) {
    throw new WeDataError(
      "时间须为 Unix 毫秒、Unix 秒或带时区的 ISO 时间，例如 2026-12-21T00:00:00+08:00",
      "INVALID_ARGUMENT",
    );
  }

  const parsedMs = Date.parse(trimmed);
  if (!Number.isFinite(parsedMs) || parsedMs < 0 || parsedMs > MAX_UNIX_MS) {
    throw new WeDataError("时间格式无效", "INVALID_ARGUMENT");
  }
  return parsedMs;
}

function parseTimeRange(
  start: number | string,
  end: number | string,
): { start_time: number; end_time: number } {
  const start_time = parseJsErrorTimestampMs(start);
  const end_time = parseJsErrorTimestampMs(end);
  if (start_time > end_time) {
    throw new WeDataError(
      "start_time 不能晚于 end_time",
      "INVALID_ARGUMENT",
    );
  }
  return { start_time, end_time };
}

function trimOptional(value: string | undefined, fallback: string): string {
  return value !== undefined ? value.trim() : fallback;
}

function normalizeIsCpf(value: JsErrorIsCpf | undefined): JsErrorIsCpf {
  const resolved = value ?? 0;
  if (!VALID_IS_CPF.has(resolved)) {
    throw new WeDataError("is_cpf 须为 0 或 1", "INVALID_ARGUMENT");
  }
  return resolved;
}

function normalizeErrType(value: JsErrorType | undefined): JsErrorType {
  const resolved = value ?? 0;
  if (!VALID_ERR_TYPES.has(resolved)) {
    throw new WeDataError("err_type 须为 0、1、2 或 3", "INVALID_ARGUMENT");
  }
  return resolved;
}

function normalizeInterval(
  value: JsErrorInterval | undefined,
): JsErrorInterval {
  const resolved = value ?? "day";
  if (!VALID_INTERVALS.has(resolved)) {
    throw new WeDataError('interval 须为 "day" 或 "hour"', "INVALID_ARGUMENT");
  }
  return resolved;
}

function normalizeOsName(value: JsErrorOsName | undefined): JsErrorOsName {
  const resolved = value ?? 0;
  if (!VALID_OS_NAMES.has(resolved)) {
    throw new WeDataError("os_name 须为 0、1、2 或 3", "INVALID_ARGUMENT");
  }
  return resolved;
}

function normalizePieGroupBy(value: JsErrorPieGroupBy): JsErrorPieGroupBy {
  if (!VALID_PIE_GROUP_BYS.has(value)) {
    throw new WeDataError(
      `groupby 须为 ${JS_ERROR_PIE_GROUP_BYS.join("、")} 之一`,
      "INVALID_ARGUMENT",
    );
  }
  return value;
}

function normalizeRequiredId(value: string, fieldName: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new WeDataError(`${fieldName} 不能为空`, "INVALID_ARGUMENT");
  }
  return value.trim();
}

function normalizePagination(
  offset: number | undefined,
  limit: number | undefined,
): { offset: number; limit: number } {
  const resolvedOffset = offset ?? 0;
  if (!Number.isInteger(resolvedOffset) || resolvedOffset < 0) {
    throw new WeDataError("offset 须为大于等于 0 的整数", "INVALID_ARGUMENT");
  }
  const resolvedLimit = limit ?? 10;
  if (
    !Number.isInteger(resolvedLimit) ||
    resolvedLimit < 1 ||
    resolvedLimit > 100
  ) {
    throw new WeDataError("limit 须为 1 至 100 的整数", "INVALID_ARGUMENT");
  }
  return { offset: resolvedOffset, limit: resolvedLimit };
}

function normalizeBaseQuery(input: JsErrorBaseInputLike): JsErrorBaseWireQuery {
  const { start_time, end_time } = parseTimeRange(
    input.start_time,
    input.end_time,
  );
  const is_cpf = normalizeIsCpf(input.is_cpf);
  return {
    start_time,
    end_time,
    err_type: normalizeErrType(input.err_type),
    app_version: trimOptional(input.app_version, is_cpf === 0 ? "0" : ""),
    cpfUserVersion: trimOptional(input.cpfUserVersion, is_cpf === 1 ? "0" : ""),
    is_cpf,
  };
}

function normalizeDetailBaseQuery(
  input: JsErrorDetailBaseInputLike,
): JsErrorDetailBaseWireQuery {
  return {
    ...normalizeBaseQuery(input),
    errorMsgMd5: normalizeRequiredId(input.errorMsgMd5, "errorMsgMd5"),
    errorStackMd5: normalizeRequiredId(input.errorStackMd5, "errorStackMd5"),
  };
}

export function buildJsErrorInfoQuery(
  input: JsErrorInfoInput = {},
): JsErrorInfoWireQuery {
  return {
    is_cpf: normalizeIsCpf(input.is_cpf),
  };
}

export function buildJsErrorTrendQuery(
  input: JsErrorTrendInput,
): JsErrorTrendWireQuery {
  return {
    ...normalizeBaseQuery(input),
    interval: normalizeInterval(input.interval),
  };
}

export function buildJsErrorSummaryQuery(
  input: JsErrorSummaryInput,
): JsErrorSummaryWireQuery {
  return {
    ...normalizeBaseQuery(input),
    ...normalizePagination(input.offset, input.limit),
    openid: trimOptional(input.openid, ""),
    keyword: trimOptional(input.keyword, ""),
  };
}

export function buildJsErrorDetailTrendQuery(
  input: JsErrorDetailTrendInput,
): JsErrorDetailTrendWireQuery {
  return {
    ...normalizeDetailBaseQuery(input),
    interval: normalizeInterval(input.interval),
  };
}

export function buildJsErrorDetailPieQuery(
  input: JsErrorDetailPieInput,
): JsErrorDetailPieWireQuery {
  return {
    ...normalizeDetailBaseQuery(input),
    groupby: normalizePieGroupBy(input.groupby),
  };
}

export function buildJsErrorDetailTableQuery(
  input: JsErrorDetailTableInput,
): JsErrorDetailTableWireQuery {
  const base = normalizeDetailBaseQuery(input);
  return {
    ...base,
    ...normalizePagination(input.offset, input.limit),
    openid: trimOptional(input.openid, ""),
    keyword: trimOptional(input.keyword, ""),
    sdk_version: trimOptional(input.sdk_version, "0"),
    os_name: normalizeOsName(input.os_name),
    client_version: trimOptional(input.client_version, "0"),
    cpfSdkVersion: trimOptional(input.cpfSdkVersion, base.is_cpf === 1 ? "0" : ""),
  };
}
