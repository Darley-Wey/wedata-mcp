import assert from "node:assert/strict";
import test from "node:test";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { z } from "zod";
import type { SearchLogsResult } from "../src/api/realtime-log/types.js";
import type {
  AuthStatusResult,
  LoginState,
  LogoutResult,
  SelectAccountResult,
} from "../src/auth/types.js";
import { WeDataError } from "../src/core/errors.js";
import { SerialQueue } from "../src/core/mutex.js";
import { createServer } from "../src/mcp/server.js";
import { BUILTIN_TOOL_MODULES } from "../src/mcp/tools/index.js";
import { registerJsonTool, type ToolModule } from "../src/mcp/types.js";
import type { WeDataRuntimeLike } from "../src/runtime.js";

function createMockRuntime(
  overrides: {
    auth?: Partial<WeDataRuntimeLike["auth"]>;
    search?: WeDataRuntimeLike["apis"]["realtimeLog"]["search"];
  } = {},
): WeDataRuntimeLike {
  const defaultLoginState: LoginState = {
    mode: "desktop",
    status: "waiting_confirmation",
    authenticated: false,
  };

  return {
    queue: new SerialQueue(),
    auth: {
      startQrLogin: async () => ({
        mimeType: "image/png",
        data: Buffer.from("synthetic-image"),
      }),
      startDesktopLogin: async () => defaultLoginState,
      pollLogin: () => ({
        mode: "qr",
        status: "choose_account",
        authenticated: false,
        accounts: [
          {
            username: "gh_demo",
            name: "示例小程序",
            type: "mini_program",
          },
        ],
      }),
      selectLoginAccount: (username: string) => ({
        mode: "qr",
        status: "logging_in",
        authenticated: false,
        selected_username: username,
      }),
      authStatus: async (): Promise<AuthStatusResult> => ({
        authenticated: true,
        current_account: {
          appid: "wx-current",
          username: "gh_current",
          name: "当前小程序",
        },
        switchable_accounts: [
          {
            appid: "wx-other",
            name: "其他小程序",
            app_service_type: 0,
          },
        ],
      }),
      selectAccount: async (appid: string): Promise<SelectAccountResult> => ({
        authenticated: true,
        selected_appid: appid,
      }),
      logout: async (): Promise<LogoutResult> => ({
        authenticated: false,
      }),
      ...overrides.auth,
    },
    apis: {
      realtimeLog: {
        search:
          overrides.search ??
          (async (): Promise<SearchLogsResult> => ({
            aggregate_count: 1,
            raw_log_count: 1,
            returned_count: 1,
            truncated: false,
            records: [
              {
                openid: "o-123",
                page_url: "pages/index/index",
                messages: [
                  {
                    timestamp: 1700000000,
                    message: "synthetic log",
                    level: 2,
                  },
                ],
              },
            ],
          })),
      },
    },
  };
}

async function connectStdioClient(
  runtime: WeDataRuntimeLike,
  era: "modern" | "legacy",
  modules?: readonly ToolModule[],
) {
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  const handle = serveStdio(
    () => createServer(runtime, modules),
    { transport: serverTransport },
  );
  const client = new Client(
    { name: `mcp-test-${era}`, version: "1.0.0" },
    era === "modern"
      ? { versionNegotiation: { mode: "auto" } }
      : undefined,
  );
  await client.connect(clientTransport);
  return {
    client,
    async close() {
      await client.close();
      await handle.close();
    },
  };
}

for (const era of ["modern", "legacy"] as const) {
  test(`serveStdio (${era} era) exposes 8 tools, schemas, annotations, and structuredContent`, async () => {
    const calls: Array<{ method: string; arg?: unknown }> = [];
    const runtime = createMockRuntime({
      auth: {
        startQrLogin: async (opts) => {
          calls.push({ method: "startQrLogin", arg: opts });
          return { mimeType: "image/png", data: Buffer.from("qr-bytes") };
        },
        startDesktopLogin: async (opts) => {
          calls.push({ method: "startDesktopLogin", arg: opts });
          return {
            mode: "desktop",
            status: "waiting_confirmation",
            authenticated: false,
            ...(opts?.username ? { selected_username: opts.username } : {}),
          };
        },
      },
    });

    const { client, close } = await connectStdioClient(runtime, era);
    try {
      const { tools } = await client.listTools();
      assert.equal(tools.length, 8);

      const expectedNames = [
        "wedata_login_start",
        "wedata_desktop_login_start",
        "wedata_login_poll",
        "wedata_login_select_account",
        "wedata_auth_status",
        "wedata_select_account",
        "wedata_logout",
        "wedata_search_logs",
      ];
      assert.deepEqual(
        tools.map((tool) => tool.name).sort(),
        [...expectedNames].sort(),
      );

      for (const tool of tools) {
        assert.ok(tool.outputSchema, `${tool.name} must define outputSchema`);
        assert.equal(tool.outputSchema.type, "object");
      }

      const byName = new Map(tools.map((tool) => [tool.name, tool]));

      const desktopStartTool = byName.get("wedata_desktop_login_start");
      assert.ok(desktopStartTool);
      assert.equal(
        "mode" in (desktopStartTool.inputSchema.properties ?? {}),
        false,
      );
      assert.equal(desktopStartTool.annotations?.readOnlyHint, false);
      assert.equal(desktopStartTool.annotations?.destructiveHint, false);
      assert.equal(desktopStartTool.annotations?.openWorldHint, true);

      const qrStartTool = byName.get("wedata_login_start");
      assert.equal(qrStartTool?.annotations?.destructiveHint, true);
      assert.equal(qrStartTool?.annotations?.openWorldHint, true);

      const pollTool = byName.get("wedata_login_poll");
      assert.equal(pollTool?.annotations?.readOnlyHint, true);
      assert.equal(pollTool?.annotations?.idempotentHint, true);

      const selectLoginTool = byName.get("wedata_login_select_account");
      assert.deepEqual(selectLoginTool?.inputSchema.required, ["username"]);
      assert.equal(selectLoginTool?.annotations?.readOnlyHint, false);

      const authStatusTool = byName.get("wedata_auth_status");
      assert.equal(authStatusTool?.annotations?.readOnlyHint, true);
      assert.equal(authStatusTool?.annotations?.idempotentHint, true);
      assert.equal(
        Object.hasOwn(authStatusTool?.outputSchema?.properties ?? {}, "accounts"),
        false,
      );

      const selectAccountTool = byName.get("wedata_select_account");
      assert.deepEqual(selectAccountTool?.inputSchema.required, ["appid"]);
      assert.equal(selectAccountTool?.annotations?.idempotentHint, true);

      const logoutTool = byName.get("wedata_logout");
      assert.equal(logoutTool?.annotations?.destructiveHint, true);
      assert.equal(logoutTool?.annotations?.idempotentHint, true);

      const searchTool = byName.get("wedata_search_logs");
      assert.deepEqual(searchTool?.inputSchema.required?.slice().sort(), [
        "end_time",
        "start_time",
      ]);
      assert.equal(searchTool?.annotations?.readOnlyHint, true);
      assert.equal(searchTool?.annotations?.idempotentHint, true);

      // Call wedata_login_start -> [image, text] + structuredContent
      const qrResult = await client.callTool({
        name: "wedata_login_start",
        arguments: { username: "gh_preselected" },
      });
      assert.equal(qrResult.isError, undefined);
      assert.equal(qrResult.content.length, 2);
      assert.equal(qrResult.content[0]?.type, "image");
      assert.equal(qrResult.content[1]?.type, "text");
      assert.deepEqual(qrResult.structuredContent, {
        status: "qr_ready",
        mime_type: "image/png",
        next_action: "wedata_login_poll",
      });
      assert.deepEqual(calls[0], {
        method: "startQrLogin",
        arg: { username: "gh_preselected" },
      });

      // Call wedata_desktop_login_start
      const desktopResult = await client.callTool({
        name: "wedata_desktop_login_start",
        arguments: { username: "gh_demo" },
      });
      assert.deepEqual(desktopResult.structuredContent, {
        mode: "desktop",
        status: "waiting_confirmation",
        authenticated: false,
        selected_username: "gh_demo",
      });
      assert.equal(
        desktopResult.content[0]?.type === "text"
          ? JSON.parse(desktopResult.content[0].text).status
          : null,
        "waiting_confirmation",
      );

      // Call wedata_login_poll and wedata_login_select_account
      const pollResult = await client.callTool({
        name: "wedata_login_poll",
        arguments: {},
      });
      assert.deepEqual(pollResult.structuredContent, {
        mode: "qr",
        status: "choose_account",
        authenticated: false,
        accounts: [
          {
            username: "gh_demo",
            name: "示例小程序",
            type: "mini_program",
          },
        ],
      });

      const selectLoginResult = await client.callTool({
        name: "wedata_login_select_account",
        arguments: { username: "gh_demo" },
      });
      assert.deepEqual(selectLoginResult.structuredContent, {
        mode: "qr",
        status: "logging_in",
        authenticated: false,
        selected_username: "gh_demo",
      });

      // Call wedata_auth_status -> no legacy accounts alias
      const statusResult = await client.callTool({
        name: "wedata_auth_status",
        arguments: {},
      });
      const statusSc = statusResult.structuredContent as Record<string, unknown>;
      assert.equal(statusSc.authenticated, true);
      assert.ok(statusSc.current_account);
      assert.ok(Array.isArray(statusSc.switchable_accounts));
      assert.equal("accounts" in statusSc, false);
      assert.equal(
        statusResult.content[0]?.type === "text"
          ? JSON.parse(statusResult.content[0].text).current_account.appid
          : null,
        "wx-current",
      );

      // Call wedata_select_account & wedata_logout
      const switchResult = await client.callTool({
        name: "wedata_select_account",
        arguments: { appid: "wx-other" },
      });
      assert.deepEqual(switchResult.structuredContent, {
        authenticated: true,
        selected_appid: "wx-other",
      });

      const logoutResult = await client.callTool({
        name: "wedata_logout",
        arguments: {},
      });
      assert.deepEqual(logoutResult.structuredContent, {
        authenticated: false,
      });

      // Call wedata_search_logs
      const searchResult = await client.callTool({
        name: "wedata_search_logs",
        arguments: { start_time: 10, end_time: 20 },
      });
      const searchSc = searchResult.structuredContent as SearchLogsResult;
      assert.equal(searchSc.returned_count, 1);
      assert.equal(searchSc.records[0]?.openid, "o-123");
      assert.equal(searchSc.records[0]?.messages[0]?.message, "synthetic log");
    } finally {
      await close();
    }
  });
}

test("MCP server returns isError on invalid input, AUTH_REQUIRED, PASSWORD_REQUIRED, and redacted internal errors", async () => {
  const runtime = createMockRuntime({
    auth: {
      selectLoginAccount: () => {
        throw new WeDataError(
          "公众号要求密码验证，请在环境变量或 .env 中配置 WEDATA_PASSWORD 后重试",
          "PASSWORD_REQUIRED",
        );
      },
      authStatus: async () => {
        throw new Error("Cookie: secret-cookie-value");
      },
    },
    search: async () => {
      throw new WeDataError("未登录或会话已过期，请重新扫码登录", "AUTH_REQUIRED");
    },
  });

  const { client, close } = await connectStdioClient(runtime, "modern");
  try {
    const invalid = await client.callTool({
      name: "wedata_search_logs",
      arguments: { start_time: 10, end_time: 20, max_records: 1001 },
    });
    assert.equal(invalid.isError, true);

    const authErr = await client.callTool({
      name: "wedata_search_logs",
      arguments: { start_time: 10, end_time: 20 },
    });
    assert.equal(authErr.isError, true);
    assert.equal(
      authErr.content[0]?.type === "text"
        ? JSON.parse(authErr.content[0].text).code
        : null,
      "AUTH_REQUIRED",
    );

    const pwdErr = await client.callTool({
      name: "wedata_login_select_account",
      arguments: { username: "gh_demo" },
    });
    assert.equal(pwdErr.isError, true);
    assert.equal(
      pwdErr.content[0]?.type === "text"
        ? JSON.parse(pwdErr.content[0].text).code
        : null,
      "PASSWORD_REQUIRED",
    );

    const internalErr = await client.callTool({
      name: "wedata_auth_status",
      arguments: {},
    });
    assert.equal(internalErr.isError, true);
    const parsedInternal =
      internalErr.content[0]?.type === "text"
        ? JSON.parse(internalErr.content[0].text)
        : {};
    assert.equal(parsedInternal.code, "INTERNAL_ERROR");
    assert.equal(parsedInternal.message.includes("secret-cookie-value"), false);
  } finally {
    await close();
  }
});

test("createServer supports custom ToolModule extensions and serializes calls via runtime.queue", async () => {
  const order: string[] = [];
  const runtime = createMockRuntime({
    auth: {
      logout: async () => {
        order.push("logout:start");
        await new Promise((resolve) => setTimeout(resolve, 20));
        order.push("logout:end");
        return { authenticated: false };
      },
    },
  });

  const pingModule: ToolModule = {
    name: "custom-ping",
    register(server, rt) {
      registerJsonTool(server, rt, {
        name: "wedata_custom_ping",
        title: "Custom Ping",
        description: "Test custom ToolModule registration",
        inputSchema: z.object({ value: z.string() }),
        outputSchema: z.object({ echoed: z.string() }),
        annotations: { readOnlyHint: true },
        handler(input) {
          order.push(`ping:${input.value}`);
          return { echoed: input.value };
        },
      });
    },
  };

  const { client, close } = await connectStdioClient(runtime, "modern", [
    ...BUILTIN_TOOL_MODULES,
    pingModule,
  ]);
  try {
    const { tools } = await client.listTools();
    assert.equal(tools.length, 9);
    assert.ok(tools.some((tool) => tool.name === "wedata_custom_ping"));

    const [logoutRes, pingRes] = await Promise.all([
      client.callTool({ name: "wedata_logout", arguments: {} }),
      client.callTool({
        name: "wedata_custom_ping",
        arguments: { value: "ok" },
      }),
    ]);

    assert.deepEqual(logoutRes.structuredContent, { authenticated: false });
    assert.deepEqual(pingRes.structuredContent, { echoed: "ok" });
    assert.deepEqual(order, ["logout:start", "logout:end", "ping:ok"]);
  } finally {
    await close();
  }
});
