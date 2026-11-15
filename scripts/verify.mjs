import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { loadProjectEnv } from "../src/env.mjs";

loadProjectEnv();
const root = fileURLToPath(new URL("../", import.meta.url));
const client = new Client({ name: "wedata-verification", version: "1" });
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [path.join(root, "src/server.mjs")],
  env: {
    ...process.env,
    WEDATA_SESSION_FILE: path.resolve(
      process.env.WEDATA_SESSION_FILE || path.join(root, ".local/session.json"),
    ),
  },
  stderr: "pipe",
});

async function call(name, args = {}) {
  const result = await client.callTool({ name, arguments: args });
  const data = JSON.parse(
    result.content.find((item) => item.type === "text").text,
  );
  if (result.isError) throw new Error(data.code ?? "MCP_ERROR");
  return data;
}

try {
  await client.connect(transport);
  const { tools } = await client.listTools();
  console.log(`MCP initialize/tools/list: PASS (${tools.length} tools)`);
  const auth = await call("wedata_auth_status");
  if (!auth.authenticated) throw new Error("AUTH_REQUIRED");
  console.log("Independent authentication: PASS");
  const end = Math.floor(Date.now() / 1000);
  const result = await call("wedata_search_logs", {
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
        (n, record) => n + record.messages.length,
        0,
      ),
      decode_error_count: result.records.reduce(
        (n, record) =>
          n + record.messages.filter((message) => message.decode_error).length,
        0,
      ),
    }),
  );
} catch (error) {
  console.error(
    `Verification failed: ${/^[A-Z_]+$/.test(error.message) ? error.message : "MCP_CONNECTION_ERROR"}`,
  );
  process.exitCode = 1;
} finally {
  await client.close();
}
