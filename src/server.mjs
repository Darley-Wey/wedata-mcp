import path from "node:path";
import { pathToFileURL } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { WeDataClient, WeDataError } from "./client.mjs";
import { DesktopLogin } from "./desktop-login.mjs";
import { NativeDesktopLogin } from "./native-login.mjs";
import { loadProjectEnv } from "./env.mjs";

export function createServer(client) {
  client.desktop ??= new DesktopLogin(client);
  client.nativeDesktop ??= new NativeDesktopLogin(client);
  const server = new McpServer({ name: "wedata-mcp", version: "0.1.0" });
  function register(name, description, inputSchema, operation) {
    server.registerTool(
      name,
      {
        description,
        inputSchema,
        annotations: {
          readOnlyHint:
            name === "wedata_search_logs" || name === "wedata_auth_status",
          destructiveHint:
            name === "wedata_logout" || name === "wedata_login_start",
          openWorldHint: true,
        },
      },
      async (args) => {
        try {
          const result = await client.exclusive(() => operation(args));
          if (result?.mimeType && Buffer.isBuffer(result.data))
            return {
              content: [
                {
                  type: "image",
                  data: result.data.toString("base64"),
                  mimeType: result.mimeType,
                },
                {
                  type: "text",
                  text: "请用微信扫码，在手机上选择账号并确认。随后调用 wedata_login_poll。",
                },
              ],
            };
          return { content: [{ type: "text", text: JSON.stringify(result) }] };
        } catch (error) {
          return {
            isError: true,
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  code:
                    error instanceof WeDataError
                      ? error.code
                      : "INVALID_ARGUMENT",
                  message:
                    error instanceof WeDataError ||
                    (error.name === "Error" &&
                      /时间|start_time|日志等级|系统类型|tmp/.test(
                        error.message,
                      ))
                      ? error.message
                      : "操作失败，请检查配置或重试",
                }),
              },
            ],
          };
        }
      },
    );
  }
  register(
    "wedata_desktop_login_start",
    "使用桌面微信快捷登录并通过公众号数据入口完成 We分析鉴权。默认 native 纯 HTTP；browser 使用独立临时浏览器，适用于官方要求额外验证的情况。",
    {
      mode: z.enum(["native", "browser"]).default("native"),
      username: z
        .string()
        .min(1)
        .optional()
        .describe(
          "可选：预选的小程序 username；默认读取 WEDATA_USERNAME，必须属于本次登录账号列表",
        ),
    },
    (args) => {
      const next =
        args.mode === "browser" ? client.desktop : client.nativeDesktop;
      if (client.activeDesktop && client.activeDesktop !== next)
        client.activeDesktop.cancel();
      client.activeDesktop = next;
      return client.activeDesktop.start({
        ...args,
        username:
          args.username ?? (process.env.WEDATA_USERNAME?.trim() || undefined),
      });
    },
  );
  register(
    "wedata_desktop_login_poll",
    "检查桌面微信快捷登录进度。若返回 choose_account，请调用 wedata_desktop_login_select_account。",
    {},
    () => (client.activeDesktop ?? client.nativeDesktop).poll(),
  );
  register(
    "wedata_desktop_login_select_account",
    "从本次桌面微信快捷登录返回的账号列表选择一个账号，随后自动完成数据入口鉴权。",
    { username: z.string().min(1) },
    (args) =>
      (client.activeDesktop ?? client.nativeDesktop).select(args.username),
  );
  register(
    "wedata_login_start",
    "创建独立微信扫码登录会话并返回二维码。会替换本 MCP 服务自己的会话。",
    {},
    () => client.loginStart(),
  );
  register(
    "wedata_login_poll",
    "检查二维码扫码状态；确认后获取登录票据。每次只轮询一次，建议间隔至少 1 秒。",
    {},
    () => client.loginPoll(),
  );
  register(
    "wedata_auth_status",
    "检查独立会话是否有效，返回可登录的小程序账号。",
    {},
    () => client.authStatus(),
  );
  register(
    "wedata_select_account",
    "切换本 MCP 会话的小程序账号，appid 必须来自鉴权状态返回的账号列表。",
    { appid: z.string().min(1) },
    (args) => client.selectAccount(args.appid),
  );
  register(
    "wedata_logout",
    "清除本 MCP 的本地登录会话和配置的会话文件。",
    {},
    () => client.logout(),
  );
  register(
    "wedata_search_logs",
    "查询 We分析小程序实时日志；需要先独立扫码登录。自动解码日志和读取远程分片，最多返回 1000 条聚合记录。时间使用 Unix 秒或含时区 ISO 时间。",
    {
      start_time: z
        .union([z.number().int(), z.string()])
        .describe("起始时间，例如 2026-11-15T00:00:00+08:00"),
      end_time: z
        .union([z.number().int(), z.string()])
        .describe("结束时间，例如 2026-11-16T00:00:00+08:00"),
      level: z
        .union([
          z.literal(0),
          z.literal(1),
          z.literal(2),
          z.literal(4),
          z.literal(8),
        ])
        .default(0)
        .describe("0 全部；1 Debug；2 Info及以上；4 Warn及以上；8 Error及以上"),
      platform: z
        .union([z.literal(0), z.literal(1), z.literal(2)])
        .default(0)
        .describe("0 全部；1 Android；2 iOS"),
      openid: z.string().optional(),
      page_url: z.string().optional(),
      filter_msg: z.string().optional(),
      trace_id: z.string().optional(),
      library_version: z.string().optional(),
      client_version: z.string().optional(),
      max_records: z.number().int().min(1).max(1000).default(100),
    },
    (args) => client.search(args),
  );
  return server;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  loadProjectEnv();
  const client = new WeDataClient({
    sessionFile: process.env.WEDATA_SESSION_FILE
      ? path.resolve(process.env.WEDATA_SESSION_FILE)
      : null,
  });
  try {
    await client.load();
    await createServer(client).connect(new StdioServerTransport());
  } catch {
    console.error("wedata-mcp 启动失败，请检查会话文件和依赖。");
    process.exitCode = 1;
  }
}
