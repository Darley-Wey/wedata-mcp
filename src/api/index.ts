import type { WeDataTransport } from "../core/transport.js";
import { JsErrorApi } from "./js-error/api.js";
import { RealtimeLogApi } from "./realtime-log/api.js";

export { JsErrorApi, RealtimeLogApi };
export type * from "./types.js";
export type * from "./js-error/types.js";
export type * from "./realtime-log/types.js";

export interface WeDataApis {
  readonly realtimeLog: RealtimeLogApi;
  readonly jsError: JsErrorApi;
}

export function createWeDataApis(transport: WeDataTransport): WeDataApis {
  return {
    realtimeLog: new RealtimeLogApi(transport),
    jsError: new JsErrorApi(transport),
  };
}
