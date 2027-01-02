import type { McpServer } from "@modelcontextprotocol/server";
import { QR_LOGIN_APP_HTML } from "./qr-login.generated.js";

export const QR_LOGIN_APP_URI = "ui://wedata/qr-login.html";
export const QR_LOGIN_APP_MIME_TYPE = "text/html;profile=mcp-app";

export function registerQrLoginUiResource(server: McpServer): void {
  server.registerResource(
    "wedata-qr-login-ui",
    QR_LOGIN_APP_URI,
    {
      title: "微信公众平台扫码登录界面",
      description: "用于在 MCP 客户端中直接展示登录二维码、轮询扫码状态与选择小程序的交互界面。",
      mimeType: QR_LOGIN_APP_MIME_TYPE,
      _meta: {
        ui: {
          prefersBorder: false,
        },
      },
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: QR_LOGIN_APP_MIME_TYPE,
          text: QR_LOGIN_APP_HTML,
        },
      ],
    }),
  );
}
