import type { WeDataTransport } from "../core/transport.js";
import { RealtimeLogApi } from "./realtime-log/api.js";

export { RealtimeLogApi };
export type * from "./types.js";
export type * from "./realtime-log/types.js";

export interface WeDataApis {
  readonly realtimeLog: RealtimeLogApi;
}

export function createWeDataApis(transport: WeDataTransport): WeDataApis {
  return {
    realtimeLog: new RealtimeLogApi(transport),
  };
}
