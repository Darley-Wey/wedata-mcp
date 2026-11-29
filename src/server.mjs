import path from "node:path";
import { pathToFileURL } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { WeDataClient, WeDataError } from "./client.mjs";
import { DesktopLogin } from "./desktop-login.mjs";
import { MpLogin } from "./native-login.mjs";
import { loadProjectEnv } from "./env.mjs";

export function createServer(client) {
  client.desktop ??= new DesktopLogin(client);
  client.nativeDesktop ??= new MpLogin(client);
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
                  text: "请用微信扫码并在手机上确认，然后调用 wedata_login_poll。预选账号匹配时会自动继续登录。",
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
  const loginUsername = z
    .string()
    .min(1)
    .optional()
    .describe(
      "用户已指定小程序 username 时直接传入。匹配本次授权列表后自动继续登录。",
    );
  register(
    "wedata_desktop_login_start",
    "使用桌面微信快捷登录并通过公众号数据入口完成 We分析鉴权。默认 native 纯 HTTP；browser 使用独立临时浏览器，适用于官方要求额外验证的情况。",
    {
      mode: z.enum(["native", "browser"]).default("native"),
      username: loginUsername,
    },
    (args) => {
      const next =
        args.mode === "browser" ? client.desktop : client.nativeDesktop;
      if (client.activeLogin && client.activeLogin !== next)
        client.activeLogin.cancel();
      client.activeLogin = next;
      client.activeDesktop = next;
      return next.start(args);
    },
  );
  register(
    "wedata_desktop_login_poll",
    "检查桌面微信快捷登录进度。若返回 choose_account，请调用 wedata_login_select_account。",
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
    "获取微信公众平台登录二维码。手机确认后可选择小程序，We分析鉴权成功后保存会话。",
    { username: loginUsername },
    (args) => client.loginStart(args),
  );
  register(
    "wedata_login_poll",
    "检查公众平台扫码登录进度。choose_account 返回可选小程序，请调用 wedata_login_select_account，再轮询至 authenticated。",
    {},
    () => client.loginPoll(),
  );
  register(
    "wedata_login_select_account",
    "传入 choose_account 列表中的小程序 username 并继续登录。用户已指定的名称或账号能唯一匹配时，直接选择该项。",
    { username: z.string().min(1) },
    ({ username }) => {
      if (!client.activeLogin)
        throw new WeDataError(
          "请先发起登录并获取小程序列表",
          "LOGIN_STATE_ERROR",
        );
      return client.activeLogin.select(username);
    },
  );
  register(
    "wedata_auth_status",
    "查询当前 We分析会话。authenticated 为 true 时，current_account 是当前查询日志的小程序，含 appid、username 和 name。switchable_accounts 是可以切换到的账号列表，可能为空。accounts 是该列表的兼容字段。会话过期时返回 login_required。",
    {},
    () => client.authStatus(),
  );
  register(
    "wedata_select_account",
    "切换已登录的 We分析会话，appid 取自 wedata_auth_status 返回的 switchable_accounts。",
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
