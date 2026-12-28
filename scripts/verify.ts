import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import type {
  JsErrorInfoResult,
  JsErrorSummaryResult,
} from "../src/api/js-error/types.js";
import type { SearchLogsResult } from "../src/api/realtime-log/types.js";
import type { AuthStatusResult } from "../src/auth/types.js";
import { PACKAGE_VERSION } from "../src/core/constants.js";
import { loadProjectEnv } from "../src/core/env.js";

loadProjectEnv();

const root = fileURLToPath(new URL("../", import.meta.url));

function buildChildEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === "string") {
      env[key] = value;
    }
  }
  env.WEDATA_SESSION_FILE = path.resolve(
    process.env.WEDATA_SESSION_FILE || path.join(root, ".local/session.json"),
  );
  return env;
}

const client = new Client(
  { name: "wedata-verification", version: PACKAGE_VERSION },
  { versionNegotiation: { mode: "auto" } },
);

const transport = new StdioClientTransport({
  command: process.execPath,
  args: [path.join(root, "dist/index.js")],
  env: buildChildEnv(),
  stderr: "pipe",
});

async function call<T>(name: string, args: Record<string, unknown> = {}): Promise<T> {
  const result = await client.callTool({ name, arguments: args });
  const textBlock = result.content.find(
    (item): item is { type: "text"; text: string } => item.type === "text",
  );
  const parsed = textBlock
    ? (JSON.parse(textBlock.text) as Record<string, unknown>)
    : {};
  if (result.isError) {
    const code = typeof parsed.code === "string" ? parsed.code : "MCP_ERROR";
    throw new Error(code);
  }
  if (result.structuredContent !== undefined) {
    return result.structuredContent as T;
  }
  return parsed as T;
}

try {
  await client.connect(transport);
  const { tools } = await client.listTools();
  if (tools.length !== 14) {
    throw new Error("UNEXPECTED_TOOL_COUNT");
  }
  console.log(`MCP initialize/tools/list: PASS (${tools.length} tools)`);

  const auth = await call<AuthStatusResult>("wedata_auth_status");
  if (!auth.authenticated) {
    throw new Error("AUTH_REQUIRED");
  }
  console.log("Independent authentication: PASS");

  const end = Math.floor(Date.now() / 1000);
  const result = await call<SearchLogsResult>("wedata_search_logs", {
    start_time: end - 86400,
    end_time: end,
    max_records: 3,
  });

  console.log(
    JSON.stringify({
      check: "MCP tools/call live query",
      aggregate_count: result.aggregate_count,
      raw_log_count: result.raw_log_count,
      returned_count: result.returned_count,
      decoded_message_count: result.records.reduce(
        (count, record) => count + record.messages.length,
        0,
      ),
      decode_error_count: result.records.reduce(
        (count, record) =>
          count + record.messages.filter((message) => message.decode_error).length,
        0,
      ),
    }),
  );

  const jsErrorInfo = await call<JsErrorInfoResult>("wedata_js_error_info");
  const jsErrorList = await call<JsErrorSummaryResult>("wedata_js_error_list", {
    start_time: (end - 7 * 86400) * 1000,
    end_time: end * 1000,
    limit: 3,
  });
  console.log(
    JSON.stringify({
      check: "MCP tools/call live js-error query",
      can_search: jsErrorInfo.canSearch ?? null,
      app_version_count: jsErrorInfo.appVersion?.length ?? 0,
      total_count: jsErrorList.totalCount ?? 0,
      returned_count: jsErrorList.list.length,
    }),
  );
} catch (error) {
  const message = error instanceof Error ? error.message : "";
  console.error(
    `Verification failed: ${/^[A-Z_]+$/.test(message) ? message : "MCP_CONNECTION_ERROR"}`,
  );
  process.exitCode = 1;
} finally {
  await client.close();
}
