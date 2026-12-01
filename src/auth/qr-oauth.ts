import { setTimeout as delay } from "node:timers/promises";
import { OPEN_ORIGIN } from "../core/constants.js";
import { WeDataError } from "../core/errors.js";
import type {
  BinaryResponse,
  HttpClientLike,
  HttpResponse,
} from "../core/transport.js";

export interface QrOAuthParams {
  appid: string;
  scope: string;
  redirect_uri: string;
  state: string;
}

function toBuffer(data: unknown): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (data instanceof ArrayBuffer) return Buffer.from(data);
  if (ArrayBuffer.isView(data)) {
    return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  }
  return Buffer.alloc(0);
}

async function get<T>(
  http: HttpClientLike,
  url: URL,
  signal: AbortSignal,
  responseType: "text" | "arraybuffer",
): Promise<HttpResponse<T>> {
  let response: HttpResponse<T>;
  try {
    response = await http.request<T>({
      method: "GET",
      url: url.href,
      signal,
      responseType,
      timeout: 35000,
      headers: { Referer: `${OPEN_ORIGIN}/` },
    });
  } catch {
    throw new WeDataError("微信扫码登录请求失败", "QR_NETWORK_ERROR");
  }
  if (response.status !== 200) {
    throw new WeDataError(
      `微信扫码接口 HTTP ${response.status}`,
      "QR_HTTP_ERROR",
    );
  }
  return response;
}

export async function createQrCode(
  http: HttpClientLike,
  oauth: QrOAuthParams,
  signal: AbortSignal,
): Promise<{ pollUrl: URL; image: BinaryResponse }> {
  const url = new URL("/connect/qrconnect", OPEN_ORIGIN);
  url.search = new URLSearchParams({
    ...oauth,
    response_type: "code",
  }).toString();
  const { data } = await get<string>(http, url, signal, "text");
  const html = String(data);
  const uuid = html.match(
    /<img\b[^>]*\ssrc=["']\/connect\/qrcode\/([\w-]+)["']/i,
  )?.[1];
  if (!uuid) {
    throw new WeDataError("微信授权页面未返回二维码", "QR_PROTOCOL_ERROR");
  }
  const origin = /\busenewdomain\s*=\s*['"]?1\b/.test(html)
    ? "https://lp.open.weixin.qq.com"
    : "https://long.open.weixin.qq.com";
  const pollUrl = new URL("/connect/l/qrconnect", origin);
  pollUrl.searchParams.set("uuid", uuid);

  const response = await get<unknown>(
    http,
    new URL(`/connect/qrcode/${uuid}`, OPEN_ORIGIN),
    signal,
    "arraybuffer",
  );
  const rawHeader =
    response.headers["content-type"] ?? response.headers["Content-Type"];
  const rawMime =
    typeof rawHeader === "string" ? rawHeader : String(rawHeader ?? "");
  const mime = rawMime.split(";")[0]?.trim().toLowerCase() ?? "";
  const mimeType = mime === "image/jpg" ? "image/jpeg" : mime;
  const imageBytes = toBuffer(response.data);
  if (
    !/^image\/(?:jpeg|png|webp|gif)$/.test(mimeType) ||
    imageBytes.byteLength === 0
  ) {
    throw new WeDataError("微信返回的二维码图片无效", "QR_ERROR");
  }
  return { pollUrl, image: { mimeType, data: imageBytes } };
}

// The OAuth widget's long poll returns JavaScript assignments. Read their
// values as text and never execute the upstream script.
export async function waitForQrCode(
  http: HttpClientLike,
  pollUrl: URL,
  signal: AbortSignal,
  updateStatus: (status: "scanned" | "expired" | "rejected") => void,
): Promise<string | null> {
  while (!signal.aborted) {
    const { data } = await get<unknown>(http, pollUrl, signal, "text");
    signal.throwIfAborted();
    const text = String(data);
    const status = text.match(/\bwx_errcode\s*=\s*(\d+)\b/)?.[1];
    switch (status) {
      case "405": {
        const code = text.match(/\bwx_code\s*=\s*["']([\w-]+)["']/)?.[1];
        if (!code) {
          throw new WeDataError("手机确认后未收到授权码", "QR_PROTOCOL_ERROR");
        }
        return code;
      }
      case "404":
        updateStatus("scanned");
        pollUrl.searchParams.set("last", status);
        break;
      case "408":
        pollUrl.searchParams.delete("last");
        break;
      case "402":
      case "403":
        updateStatus(status === "402" ? "expired" : "rejected");
        return null;
      default:
        throw new WeDataError(
          "微信扫码状态异常，请重新开始登录",
          "QR_PROTOCOL_ERROR",
        );
    }
    await delay(1000, undefined, { signal });
  }
  signal.throwIfAborted();
  return null;
}
