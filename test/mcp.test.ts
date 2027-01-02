import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { z } from "zod";
import {
  buildInspectorLaunchSpec,
  INSPECTOR_PACKAGE,
  prepareInspectorArgs,
  resolveNpxCliPath,
} from "../scripts/inspect.js";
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
import {
  normalizePortableJsonSchema,
  registerJsonTool,
  type ToolModule,
} from "../src/mcp/types.js";
import type { WeDataRuntimeLike } from "../src/runtime.js";

function createMockRuntime(
  overrides: {
    auth?: Partial<WeDataRuntimeLike["auth"]>;
    search?: WeDataRuntimeLike["apis"]["realtimeLog"]["search"];
    jsError?: Partial<WeDataRuntimeLike["apis"]["jsError"]>;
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
      performanceReport: {
        listVersions: async () => ({ list: [{ v: 269, version: "1.18.8" }] }),
        getReport: async () => ({
          evaluate: { global_level: "LEVEL_NORMAL" }, effect: {}, core_metric_list: [],
        }),
        getDetail: async () => ({ list: [], latest: null, latestSuccess: null }),
      },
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
      jsError: {
        getInfo: async () => ({
          canSearch: true,
          appVersion: ["1.0.0"],
          cpfUserVersion: [],
          clientVersion: ["8.0.50"],
          sdkVersion: ["3.6.0"],
          cpfSdkVersion: [],
        }),
        getTrend: async () => ({
          totalPv: 12,
          totalUv: 5,
          list: [{ date: "2026-12-21", pv: 12, uv: 5 }],
        }),
        getSummary: async () => ({
          totalCount: 1,
          list: [
            {
              errorMsg: "TypeError: synthetic",
              errorMsgMd5: "msg-md5",
              errorStack: "at app.js:1:1",
              errorStackMd5: "stack-md5",
              pv: 12,
              pv_percent: "100%",
              uv: 5,
              uv_percent: "100%",
            },
          ],
        }),
        getDetailTrend: async () => ({
          totalPv: 12,
          totalUv: 5,
          list: [{ date: "2026-12-21 10:00", pv: 12, uv: 5 }],
        }),
        getDetailPie: async () => ({
          totalPv: 12,
          totalUv: 5,
          list: [{ key: "Android", pv: 8, uv: 3 }],
        }),
        getDetailTable: async () => ({
          totalCount: 1,
          list: [
            {
              errorMsg: "TypeError: synthetic",
              errorMsgMd5: "msg-md5",
              errorStack: "at app.js:1:1",
              errorStackMd5: "stack-md5",
              TimeStamp: "1766160000",
              openId: "o-123",
              appVersion: "1.0.0",
              ClientVersion: "8.0.50",
              sdkVersion: "3.6.0",
              OsName: "Android",
              Count: 1,
            },
          ],
        }),
        ...overrides.jsError,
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
  test(`serveStdio (${era} era) exposes 17 tools, schemas, annotations, and structuredContent`, async () => {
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
      assert.equal(tools.length, 17);

      const expectedNames = [
        "wedata_login_start",
        "wedata_desktop_login_start",
        "wedata_login_poll",
        "wedata_login_select_account",
        "wedata_auth_status",
        "wedata_select_account",
        "wedata_logout",
        "wedata_search_logs",
        "wedata_performance_report_detail",
        "wedata_performance_report",
        "wedata_performance_report_versions",
        "wedata_js_error_info",
        "wedata_js_error_trend",
        "wedata_js_error_list",
        "wedata_js_error_detail_trend",
        "wedata_js_error_detail_pie",
        "wedata_js_error_detail_table",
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

      const online = await client.callTool({
        name: "wedata_performance_report",
        arguments: { version: 269 },
      });
      assert.deepEqual(online.structuredContent, {
        evaluate: { global_level: "LEVEL_NORMAL" }, effect: {}, core_metric_list: [],
      });
      const report = await client.callTool({
        name: "wedata_performance_report_detail",
        arguments: {},
      });
      assert.deepEqual(report.structuredContent, {
        list: [], latest: null, latestSuccess: null,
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

      // Call all 6 JS error tools
      const jsInfo = await client.callTool({
        name: "wedata_js_error_info",
        arguments: {},
      });
      assert.equal(jsInfo.isError, undefined);
      assert.equal(
        (jsInfo.structuredContent as Record<string, unknown>).canSearch,
        true,
      );

      const jsTrend = await client.callTool({
        name: "wedata_js_error_trend",
        arguments: { start_time: 1766160000000, end_time: 1766764800000 },
      });
      assert.equal(jsTrend.isError, undefined);
      assert.equal(
        (jsTrend.structuredContent as Record<string, unknown>).totalPv,
        12,
      );

      const jsList = await client.callTool({
        name: "wedata_js_error_list",
        arguments: { start_time: 1766160000000, end_time: 1766764800000 },
      });
      assert.equal(jsList.isError, undefined);
      assert.equal(
        (jsList.structuredContent as Record<string, unknown>).totalCount,
        1,
      );

      const jsDetailTrend = await client.callTool({
        name: "wedata_js_error_detail_trend",
        arguments: {
          start_time: 1766160000000,
          end_time: 1766764800000,
          errorMsgMd5: "msg-md5",
          errorStackMd5: "stack-md5",
        },
      });
      assert.equal(jsDetailTrend.isError, undefined);
      assert.equal(
        (jsDetailTrend.structuredContent as Record<string, unknown>).totalUv,
        5,
      );

      const jsDetailPie = await client.callTool({
        name: "wedata_js_error_detail_pie",
        arguments: {
          start_time: 1766160000000,
          end_time: 1766764800000,
          errorMsgMd5: "msg-md5",
          errorStackMd5: "stack-md5",
          groupby: "OsName",
        },
      });
      assert.equal(jsDetailPie.isError, undefined);
      assert.deepEqual(
        (jsDetailPie.structuredContent as { list: unknown[] }).list,
        [{ key: "Android", pv: 8, uv: 3 }],
      );

      const jsDetailTable = await client.callTool({
        name: "wedata_js_error_detail_table",
        arguments: {
          start_time: 1766160000000,
          end_time: 1766764800000,
          errorMsgMd5: "msg-md5",
          errorStackMd5: "stack-md5",
        },
      });
      assert.equal(jsDetailTable.isError, undefined);
      assert.equal(
        (jsDetailTable.structuredContent as Record<string, unknown>).totalCount,
        1,
      );

      // Verify JS error tool descriptions omit raw /mp2/cgi paths and emit native enums
      for (const tool of tools.filter((item) =>
        item.name.startsWith("wedata_js_error_"),
      )) {
        assert.equal(tool.annotations?.readOnlyHint, true);
        assert.equal(tool.annotations?.idempotentHint, true);
        assert.equal(tool.annotations?.openWorldHint, true);
        assert.equal(
          (tool.description ?? "").includes("/mp2/cgi"),
          false,
          `${tool.name} description must not mention raw /mp2/cgi path`,
        );
      }
      const pieProps = byName.get("wedata_js_error_detail_pie")?.inputSchema
        .properties as Record<string, Record<string, unknown>> | undefined;
      assert.deepEqual(pieProps?.groupby?.enum, [
        "OsName",
        "ClientVersion",
        "sdkVersion",
        "DeviceModel",
        "cpfSdkVersion",
      ]);
      assert.deepEqual(pieProps?.err_type?.enum, [0, 1, 2, 3]);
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
    assert.equal(tools.length, 18);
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

test("normalizePortableJsonSchema converts additionalProperties: {} and type arrays cleanly", () => {
  const normalized = normalizePortableJsonSchema({
    type: "object",
    additionalProperties: {},
    properties: {
      singleTypeArray: {
        type: ["string"],
        description: "single element",
      },
      unionType: {
        type: ["string", "number"],
        description: "string or number",
      },
      existingAnyOf: {
        type: ["string", "null"],
        anyOf: [{ const: "ok" }, { type: "null" }],
      },
    },
  });

  assert.equal(normalized.additionalProperties, true);
  assert.deepEqual(
    (normalized.properties as Record<string, unknown>).singleTypeArray,
    { type: "string", description: "single element" },
  );
  assert.deepEqual(
    (normalized.properties as Record<string, unknown>).unionType,
    {
      description: "string or number",
      anyOf: [{ type: "string" }, { type: "number" }],
    },
  );
  assert.deepEqual(
    (normalized.properties as Record<string, unknown>).existingAnyOf,
    {
      anyOf: [{ const: "ok" }, { type: "null" }],
      allOf: [{ anyOf: [{ type: "string" }, { type: "null" }] }],
    },
  );
});

test("scripts/inspect.ts builds shell-free launch specs and validates -- arguments", () => {
  const appdataCandidate = path.join(
    "C:\\Users\\demo\\AppData\\Roaming",
    "npm",
    "node_modules",
    "npm",
    "bin",
    "npx-cli.js",
  );
  assert.equal(
    resolveNpxCliPath({
      env: { APPDATA: "C:\\Users\\demo\\AppData\\Roaming" },
      execPath: "C:\\node\\node.exe",
      existsSync: (candidate) => candidate === appdataCandidate,
    }),
    appdataCandidate,
  );

  assert.deepEqual(
    buildInspectorLaunchSpec(["--cli", "--method", "tools/list"], {
      platform: "win32",
      execPath: "/usr/bin/node",
      npxCliPath: "/usr/lib/node_modules/npm/bin/npx-cli.js",
    }),
    {
      command: "/usr/bin/node",
      args: [
        "/usr/lib/node_modules/npm/bin/npx-cli.js",
        "-y",
        INSPECTOR_PACKAGE,
        "--cli",
        "--method",
        "tools/list",
      ],
    },
  );

  assert.throws(
    () =>
      buildInspectorLaunchSpec(["--cli"], {
        platform: "win32",
        execPath: "C:\\node\\node.exe",
        npxCliPath: null,
      }),
    /npx-cli\.js/,
  );

  assert.deepEqual(
    buildInspectorLaunchSpec(["--cli"], {
      platform: "linux",
      execPath: "/usr/bin/node",
      npxCliPath: null,
    }),
    {
      command: "npx",
      args: ["-y", INSPECTOR_PACKAGE, "--cli"],
    },
  );

  assert.deepEqual(
    prepareInspectorArgs("dev", ["--cli", "--"], {
      execPath: "/bin/node",
      rootDir: "/app",
    }),
    {
      helpOrVersion: false,
      finalArgs: [
        "--cli",
        "--",
        "/bin/node",
        "--import",
        "tsx",
        path.join("/app", "src", "index.ts"),
      ],
    },
  );

  assert.deepEqual(prepareInspectorArgs("dist", ["--help"]), {
    helpOrVersion: true,
    finalArgs: ["--help"],
  });

  assert.throws(
    () => prepareInspectorArgs("dist", ["--cli", "--", "node", "other.js"]),
    /Unexpected arguments after "--"/,
  );
});

test("wedata_login_start exposes MCP App UI metadata and serves ui://wedata/qr-login.html", async () => {
  const runtime = createMockRuntime();
  const { client, close } = await connectStdioClient(runtime, "modern");
  try {
    const { tools } = await client.listTools();
    const qrStartTool = tools.find((tool) => tool.name === "wedata_login_start");
    assert.deepEqual(qrStartTool?._meta, {
      ui: { resourceUri: "ui://wedata/qr-login.html" },
    });

    const { resources } = await client.listResources();
    const qrUiResource = resources.find(
      (res) => res.uri === "ui://wedata/qr-login.html",
    );
    assert.ok(qrUiResource, "QR login UI resource must be registered");
    assert.equal(qrUiResource.mimeType, "text/html;profile=mcp-app");

    const qrUiRead = await client.readResource({
      uri: "ui://wedata/qr-login.html",
    });
    const qrUiContent = qrUiRead.contents[0];
    assert.ok(qrUiContent && "text" in qrUiContent);
    assert.equal(qrUiContent.mimeType, "text/html;profile=mcp-app");
    assert.ok(qrUiContent.text.includes("<!DOCTYPE html>"));
    assert.ok(qrUiContent.text.includes("wedata_login_poll"));
  } finally {
    await close();
  }
});
