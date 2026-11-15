export function timestamp(value) {
  if (typeof value === "number") {
    if (!Number.isInteger(value) || value < 0 || value > 0xffffffff)
      throw new Error("时间戳须为 Unix 秒，不能传毫秒");
    return value;
  }
  if (typeof value !== "string" || !/(Z|[+-]\d{2}:\d{2})$/i.test(value)) {
    throw new Error(
      "时间须为 Unix 秒或带时区的 ISO 时间，例如 2026-11-15T00:00:00+08:00",
    );
  }
  const valueInSeconds = Math.floor(Date.parse(value) / 1000);
  if (
    !Number.isFinite(valueInSeconds) ||
    valueInSeconds < 0 ||
    valueInSeconds > 0xffffffff
  )
    throw new Error("时间格式无效");
  return valueInSeconds;
}

export function buildQuery(args) {
  const left = timestamp(args.start_time);
  const right = timestamp(args.end_time);
  if (left >= right) throw new Error("start_time 必须早于 end_time");
  if (![0, 1, 2, 4, 8].includes(args.level ?? 0))
    throw new Error("日志等级无效");
  if (![0, 1, 2].includes(args.platform ?? 0)) throw new Error("系统类型无效");
  const equal_filter = {};
  if (args.platform) equal_filter.platform = args.platform;
  for (const [source, target] of [
    ["page_url", "url"],
    ["trace_id", "trace_id"],
    ["library_version", "library_version"],
    ["client_version", "client_version"],
  ]) {
    if (args[source]?.trim()) equal_filter[target] = args[source].trim();
  }
  const result = {
    left_timestamp: left,
    right_timestamp: right,
    limit: 1000,
    level: args.level ?? 0,
    equal_filter,
  };
  if (args.openid?.trim()) result.openid = args.openid.trim();
  if (args.filter_msg?.trim()) result.filter = args.filter_msg.trim();
  return result;
}

export function decodeRecords(tmp, header = null) {
  if (typeof tmp !== "string") throw new Error("日志响应缺少 tmp 字段");
  const rows = tmp.split("\n").filter(Boolean);
  if (!header) {
    if (!rows.length) return { header: [], records: [] };
    header = rows.shift().split("\t");
  }
  const records = rows.map((row) => {
    const values = row.split("\t");
    const record = Object.fromEntries(
      header.map((key, i) => [key, values[i] ?? ""]),
    );
    const decoded = Buffer.from(record.msg ?? "", "base64").toString("utf8");
    let text = decoded;
    // Same recovery as the website for a truncated trailing fragment.
    if (!text.endsWith("]")) text = text.slice(0, text.lastIndexOf("]") + 1);
    try {
      const messages = JSON.parse(text);
      if (!Array.isArray(messages)) throw new Error("invalid messages");
      const firstTimestamp = messages[0]?.[0];
      record.messages = messages.map((entry, index) => {
        if (!Array.isArray(entry) || !Array.isArray(entry[1]))
          throw new Error("invalid message");
        return {
          timestamp: index === 0 ? entry[0] : firstTimestamp + entry[0],
          message: entry[1].join(" "),
          level: entry[2],
        };
      });
    } catch {
      record.messages = [
        { timestamp: null, message: decoded, level: null, decode_error: true },
      ];
    }
    delete record.msg;
    return record;
  });
  return { header, records };
}
