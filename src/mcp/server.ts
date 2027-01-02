import { McpServer } from "@modelcontextprotocol/server";
import { PACKAGE_NAME, PACKAGE_VERSION } from "../core/constants.js";
import type { WeDataRuntimeLike } from "../runtime.js";
import { BUILTIN_TOOL_MODULES } from "./tools/index.js";
import type { ToolModule } from "./types.js";
import { registerQrLoginUiResource } from "./ui/qr-login.js";

export function createServer(
  runtime: WeDataRuntimeLike,
  modules: readonly ToolModule[] = BUILTIN_TOOL_MODULES,
): McpServer {
  const server = new McpServer(
    { name: PACKAGE_NAME, version: PACKAGE_VERSION },
    { capabilities: { tools: {}, resources: {} } },
  );
  registerQrLoginUiResource(server);
  for (const module of modules) {
    module.register(server, runtime);
  }
  return server;
}
