import { z } from "zod";
import {
  registerCustomTool,
  registerJsonTool,
  type ToolModule,
} from "../types.js";
import { QR_LOGIN_APP_URI } from "../ui/qr-login.js";

const loginUsernameSchema = z
  .string()
  .min(1)
  .optional()
  .describe(
    "用户已指定小程序 username 时直接传入。匹配本次授权列表后自动继续登录。",
  );

const CurrentAccountSchema = z.object({
  appid: z.string().nullable(),
  username: z.string().nullable(),
  name: z.string(),
});

const SwitchableAccountSchema = z.object({
  appid: z.string(),
  name: z.string(),
  app_service_type: z.number().optional(),
});

const MpMiniProgramAccountSchema = z.object({
  username: z.string(),
  name: z.string(),
  type: z.literal("mini_program"),
});

export const LoginStateSchema = z.object({
  mode: z.enum(["qr", "desktop"]),
  status: z.enum([
    "idle",
    "starting",
    "waiting",
    "scanned",
    "waiting_confirmation",
    "choose_account",
    "logging_in",
    "authenticated",
    "expired",
    "rejected",
    "failed",
  ]),
  authenticated: z.boolean(),
  selected_username: z.string().optional(),
  current_account: CurrentAccountSchema.optional(),
  switchable_accounts: z.array(SwitchableAccountSchema).optional(),
  accounts: z.array(MpMiniProgramAccountSchema).optional(),
  message: z.string().optional(),
});

export const AuthStatusSchema = z.object({
  authenticated: z.boolean(),
  current_account: CurrentAccountSchema.optional(),
  switchable_accounts: z.array(SwitchableAccountSchema).optional(),
  status: z.literal("login_required").optional(),
});

const QrLoginOutputSchema = z.object({
  status: z.literal("qr_ready"),
  mime_type: z.string(),
  next_action: z.literal("wedata_login_poll"),
});

const SelectAccountOutputSchema = z.object({
  authenticated: z.literal(true),
  selected_appid: z.string(),
});

const LogoutOutputSchema = z.object({
  authenticated: z.literal(false),
});

export const authToolModule: ToolModule = {
  name: "auth",
  register(server, runtime) {
    registerCustomTool(server, runtime, {
      name: "wedata_login_start",
      title: "微信公众平台扫码登录",
      description:
        "获取微信公众平台登录二维码。手机确认后可选择小程序，We分析鉴权成功后保存会话。",
      inputSchema: z.object({ username: loginUsernameSchema }),
      outputSchema: QrLoginOutputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        openWorldHint: true,
      },
      _meta: {
        ui: {
          resourceUri: QR_LOGIN_APP_URI,
        },
      },
      async handler(input, rt) {
        const image = await rt.auth.startQrLogin(
          input.username !== undefined ? { username: input.username } : {},
        );
        const structured = {
          status: "qr_ready" as const,
          mime_type: image.mimeType,
          next_action: "wedata_login_poll" as const,
        };
        return {
          content: [
            {
              type: "image",
              data: image.data.toString("base64"),
              mimeType: image.mimeType,
            },
            {
              type: "text",
              text: "请用微信扫码并在手机上确认，然后调用 wedata_login_poll。预选账号匹配时会自动继续登录。",
            },
          ],
          structuredContent: structured,
        };
      },
    });

    registerJsonTool(server, runtime, {
      name: "wedata_desktop_login_start",
      title: "桌面微信快捷登录",
      description:
        "使用桌面微信快捷登录并通过公众号数据入口完成 We分析鉴权（纯 HTTP）。随后调用 wedata_login_poll 检查进度，若返回 choose_account 请调用 wedata_login_select_account。",
      inputSchema: z.object({ username: loginUsernameSchema }),
      outputSchema: LoginStateSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        openWorldHint: true,
      },
      handler(input, rt) {
        return rt.auth.startDesktopLogin(
          input.username !== undefined ? { username: input.username } : {},
        );
      },
    });

    registerJsonTool(server, runtime, {
      name: "wedata_login_poll",
      title: "检查登录进度",
      description:
        "检查公众平台扫码或桌面微信快捷登录进度。choose_account 返回可选小程序，请调用 wedata_login_select_account，再轮询至 authenticated。",
      inputSchema: z.object({}),
      outputSchema: LoginStateSchema,
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: true,
      },
      handler(_input, rt) {
        return rt.auth.pollLogin();
      },
    });

    registerJsonTool(server, runtime, {
      name: "wedata_login_select_account",
      title: "选择登录小程序",
      description:
        "传入 choose_account 列表中的小程序 username 并继续登录。用户已指定的名称或账号能唯一匹配时，直接选择该项。",
      inputSchema: z.object({ username: z.string().min(1) }),
      outputSchema: LoginStateSchema,
      annotations: {
        readOnlyHint: false,
        openWorldHint: true,
      },
      handler(input, rt) {
        return rt.auth.selectLoginAccount(input.username);
      },
    });

    registerJsonTool(server, runtime, {
      name: "wedata_auth_status",
      title: "查询 We分析会话状态",
      description:
        "查询当前 We分析会话。authenticated 为 true 时，current_account 是当前查询日志的小程序，含 appid、username 和 name；switchable_accounts 是可以切换到的账号列表，可能为空。会话过期时返回 login_required。",
      inputSchema: z.object({}),
      outputSchema: AuthStatusSchema,
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: true,
      },
      handler(_input, rt) {
        return rt.auth.authStatus();
      },
    });

    registerJsonTool(server, runtime, {
      name: "wedata_select_account",
      title: "切换已登录小程序",
      description:
        "切换已登录的 We分析会话，appid 取自 wedata_auth_status 返回的 switchable_accounts。",
      inputSchema: z.object({ appid: z.string().min(1) }),
      outputSchema: SelectAccountOutputSchema,
      annotations: {
        readOnlyHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
      handler(input, rt) {
        return rt.auth.selectAccount(input.appid);
      },
    });

    registerJsonTool(server, runtime, {
      name: "wedata_logout",
      title: "退出登录",
      description: "清除本 MCP 的本地登录会话和配置的会话文件。",
      inputSchema: z.object({}),
      outputSchema: LogoutOutputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: true,
      },
      handler(_input, rt) {
        return rt.auth.logout();
      },
    });
  },
};
