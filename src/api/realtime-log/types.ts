export type LogLevel = 0 | 1 | 2 | 4 | 8;

export type LogPlatform = 0 | 1 | 2;

export interface SearchLogsInput {
  start_time: number | string;
  end_time: number | string;
  level?: LogLevel;
  platform?: LogPlatform;
  openid?: string;
  page_url?: string;
  filter_msg?: string;
  trace_id?: string;
  library_version?: string;
  client_version?: string;
  max_records?: number;
}

export interface RealtimeLogWireQuery {
  left_timestamp: number;
  right_timestamp: number;
  limit: 1000;
  level: LogLevel;
  equal_filter: {
    platform?: 1 | 2;
    url?: string;
    trace_id?: string;
    library_version?: string;
    client_version?: string;
  };
  openid?: string;
  filter?: string;
}

export interface LogMessage {
  timestamp: number | null;
  message: string;
  level: number | null;
  decode_error?: boolean;
}

export interface LogRecord extends Record<string, unknown> {
  messages: LogMessage[];
}

export interface SearchLogsResult {
  aggregate_count: number;
  raw_log_count: number;
  returned_count: number;
  truncated: boolean;
  records: LogRecord[];
}

export interface RawRealtimeLogResponse {
  count?: number;
  total_cnt?: number;
  query_id?: string;
  piece_cnt?: number;
  tmp?: unknown;
}
