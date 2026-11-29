import { WEDATA_MP2_BASE } from "../../core/constants.js";
import { WeDataError } from "../../core/errors.js";
import type { WeDataTransport } from "../../core/transport.js";
import { buildRealtimeLogQuery, decodeLogRecords } from "./query.js";
import type {
  RawRealtimeLogResponse,
  SearchLogsInput,
  SearchLogsResult,
} from "./types.js";

export class RealtimeLogApi {
  static readonly REFERER = "/realtime-log/mini";
  static readonly SEARCH_ENDPOINT = "/realtimelog/mini/search";

  constructor(private readonly transport: WeDataTransport) {}

  async search(input: SearchLogsInput): Promise<SearchLogsResult> {
    const payload = buildRealtimeLogQuery(input);
    const maxRecords = input.max_records ?? 100;
    if (!Number.isInteger(maxRecords) || maxRecords < 1 || maxRecords > 1000) {
      throw new WeDataError("max_records 须为 1 至 1000", "INVALID_ARGUMENT");
    }

    const referer = `${WEDATA_MP2_BASE}${RealtimeLogApi.REFERER}`;
    const first = await this.transport.requestJson<RawRealtimeLogResponse>(
      RealtimeLogApi.SEARCH_ENDPOINT,
      {
        method: "POST",
        referer,
        data: payload,
      },
    );

    const decoded = decodeLogRecords(first.tmp);
    const records = decoded.records;
    const pieceCount = first.piece_cnt ?? 1;
    let nextPiece = 1;

    while (
      records.length < maxRecords &&
      Boolean(first.query_id) &&
      nextPiece < pieceCount
    ) {
      const page = await this.transport.requestJson<RawRealtimeLogResponse>(
        RealtimeLogApi.SEARCH_ENDPOINT,
        {
          method: "POST",
          referer,
          data: {
            ...payload,
            query_id: first.query_id,
            piece_index: nextPiece++,
          },
        },
      );
      records.push(...decodeLogRecords(page.tmp, decoded.header).records);
    }

    const returned = records.slice(0, maxRecords);
    return {
      aggregate_count: first.count ?? 0,
      raw_log_count: first.total_cnt ?? 0,
      returned_count: returned.length,
      truncated:
        records.length > maxRecords ||
        nextPiece < pieceCount ||
        (first.count ?? 0) > returned.length,
      records: returned,
    };
  }
}
