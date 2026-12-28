import type { ToolModule } from "../types.js";
import { authToolModule } from "./auth.tools.js";
import { jsErrorToolModule } from "./js-error.tools.js";
import { realtimeLogToolModule } from "./realtime-log.tools.js";

import { performanceReportToolModule } from "./performance-report.tools.js";

export const BUILTIN_TOOL_MODULES: readonly ToolModule[] = [
  authToolModule,
  realtimeLogToolModule,
  jsErrorToolModule,
  performanceReportToolModule,
];
