import type { WeDataTransport } from "../core/transport.js";
import { JsErrorApi } from "./js-error/api.js";
import { RealtimeLogApi } from "./realtime-log/api.js";

import { PerformanceReportApi } from "./performance-report/api.js";

export { JsErrorApi, RealtimeLogApi, PerformanceReportApi };
export type * from "./performance-report/api.js";
export type * from "./types.js";
export type * from "./js-error/types.js";
export type * from "./realtime-log/types.js";

export interface WeDataApis {
  readonly performanceReport: PerformanceReportApi;
  readonly realtimeLog: RealtimeLogApi;
  readonly jsError: JsErrorApi;
}

export function createWeDataApis(transport: WeDataTransport): WeDataApis {
  return {
    performanceReport: new PerformanceReportApi(transport),
    realtimeLog: new RealtimeLogApi(transport),
    jsError: new JsErrorApi(transport),
  };
}
