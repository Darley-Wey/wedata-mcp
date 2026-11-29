import { WeDataError } from "../../core/errors.js";
import type {
  LogMessage,
  LogRecord,
  RealtimeLogWireQuery,
  SearchLogsInput,
} from "./types.js";

const VALID_LEVELS = new Set<number>([0, 1, 2, 4, 8]);
const VALID_PLATFORMS = new Set<number>([0, 1, 2]);
const EQUAL_FILTER_FIELDS: ReadonlyArray<
  readonly [
    keyof Pick<
      SearchLogsInput,
      "page_url" | "trace_id" | "library_version" | "client_version"
    >,
    keyof Omit<RealtimeLogWireQuery["equal_filter"], "platform">,
  ]
> = [
  ["page_url", "url"],
  ["trace_id", "trace_id"],
  ["library_version", "library_version"],
  ["client_version", "client_version"],
];

export function parseTimestamp(value: number | string): number {
  if (typeof value === "number") {
    if (!Number.isInteger(value) || value < 0 || value > 0xffffffff) {
      throw new WeDataError(
        "时间戳须为 Unix 秒，不能传毫秒",
        "INVALID_ARGUMENT",
      );
    }
    return value;
  }
  if (typeof value !== "string" || !/(Z|[+-]\d{2}:\d{2})$/i.test(value)) {
    throw new WeDataError(
      "时间须为 Unix 秒或带时区的 ISO 时间，例如 2026-11-15T00:00:00+08:00",
      "INVALID_ARGUMENT",
    );
  }
  const valueInSeconds = Math.floor(Date.parse(value) / 1000);
  if (
    !Number.isFinite(valueInSeconds) ||
    valueInSeconds < 0 ||
    valueInSeconds > 0xffffffff
  ) {
    throw new WeDataError("时间格式无效", "INVALID_ARGUMENT");
  }
  return valueInSeconds;
}

export function buildRealtimeLogQuery(
  input: SearchLogsInput,
): RealtimeLogWireQuery {
  const left = parseTimestamp(input.start_time);
  const right = parseTimestamp(input.end_time);
  if (left >= right) {
    throw new WeDataError("start_time 必须早于 end_time", "INVALID_ARGUMENT");
  }

  const level = input.level ?? 0;
  if (!VALID_LEVELS.has(level)) {
    throw new WeDataError("日志等级无效", "INVALID_ARGUMENT");
  }

  const platform = input.platform ?? 0;
  if (!VALID_PLATFORMS.has(platform)) {
    throw new WeDataError("系统类型无效", "INVALID_ARGUMENT");
  }

  const equal_filter: RealtimeLogWireQuery["equal_filter"] = {};
  if (platform === 1 || platform === 2) {
    equal_filter.platform = platform;
  }
  for (const [source, target] of EQUAL_FILTER_FIELDS) {
    const trimmed = input[source]?.trim();
    if (trimmed) {
      equal_filter[target] = trimmed;
    }
  }

  const result: RealtimeLogWireQuery = {
    left_timestamp: left,
    right_timestamp: right,
    limit: 1000,
    level,
    equal_filter,
  };
  const openid = input.openid?.trim();
  if (openid) {
    result.openid = openid;
  }
  const filter = input.filter_msg?.trim();
  if (filter) {
    result.filter = filter;
  }
  return result;
}

function parseLogMessages(encodedMsg: string): LogMessage[] {
  const decoded = Buffer.from(encodedMsg, "base64").toString("utf8");
  let text = decoded;
  // Same recovery as the website for a truncated trailing fragment.
  if (!text.endsWith("]")) {
    text = text.slice(0, text.lastIndexOf("]") + 1);
  }
  try {
    const messages: unknown = JSON.parse(text);
    if (!Array.isArray(messages)) {
      throw new Error("invalid messages");
    }
    const firstEntry: unknown = messages[0];
    const firstTimestamp = Array.isArray(firstEntry)
      ? firstEntry[0]
      : undefined;
    return messages.map((entry: unknown, index): LogMessage => {
      if (!Array.isArray(entry) || !Array.isArray(entry[1])) {
        throw new Error("invalid message");
      }
      const rawTime: unknown = entry[0];
      if (
        typeof rawTime !== "number" ||
        !Number.isFinite(rawTime) ||
        (index > 0 &&
          (typeof firstTimestamp !== "number" ||
            !Number.isFinite(firstTimestamp)))
      ) {
        throw new Error("invalid timestamp");
      }
      const rawLevel: unknown = entry[2];
      return {
        timestamp:
          index === 0 ? rawTime : (firstTimestamp as number) + rawTime,
        message: entry[1].join(" "),
        level:
          typeof rawLevel === "number" && Number.isFinite(rawLevel)
            ? rawLevel
            : null,
      };
    });
  } catch {
    return [
      { timestamp: null, message: decoded, level: null, decode_error: true },
    ];
  }
}

export function decodeLogRecords(
  tmp: unknown,
  header: string[] | null = null,
): { header: string[]; records: LogRecord[] } {
  if (typeof tmp !== "string") {
    throw new WeDataError("日志响应缺少 tmp 字段", "DECODE_ERROR");
  }
  const rows = tmp.split("\n").filter(Boolean);
  let resolvedHeader = header;
  if (!resolvedHeader) {
    const headerRow = rows.shift();
    if (headerRow === undefined) {
      return { header: [], records: [] };
    }
    resolvedHeader = headerRow.split("\t");
  }

  const records: LogRecord[] = rows.map((row) => {
    const values = row.split("\t");
    const record: Record<string, unknown> = Object.fromEntries(
      resolvedHeader.map((key, i) => [key, values[i] ?? ""]),
    );
    const rawMsg = typeof record.msg === "string" ? record.msg : "";
    record.messages = parseLogMessages(rawMsg);
    delete record.msg;
    return record as LogRecord;
  });

  return { header: resolvedHeader, records };
}
