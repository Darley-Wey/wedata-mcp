import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { serveStdio, type StdioServerHandle } from "@modelcontextprotocol/server/stdio";
import { loadProjectEnv } from "./core/env.js";
import { createServer } from "./mcp/server.js";
import { WeDataRuntime } from "./runtime.js";

export async function main(): Promise<void> {
  loadProjectEnv();
  const rawSessionFile = process.env.WEDATA_SESSION_FILE?.trim();
  const sessionFile = rawSessionFile ? path.resolve(rawSessionFile) : null;
  const runtime = new WeDataRuntime({ sessionFile });
  await runtime.load();

  let shuttingDown = false;
  let handle: StdioServerHandle | undefined;

  const shutdown = (): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    runtime.dispose();
    if (handle) {
      void handle.close().catch(() => {});
    }
  };

  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);

  let activeServer: ReturnType<typeof createServer> | undefined;
  handle = serveStdio(
    () => {
      const server = createServer(runtime);
      activeServer = server;
      server.server.onclose = () => {
        // The SDK can replace a closed probe with a legacy server in the same turn.
        setImmediate(() => {
          if (activeServer === server) shutdown();
        });
      };
      return server;
    },
    {
      onerror(error) {
        console.error("[wedata-mcp] stdio error:", error.message);
      },
    },
  );
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  main().catch(() => {
    console.error("wedata-mcp 启动失败，请检查会话文件和依赖。");
    process.exitCode = 1;
  });
}
