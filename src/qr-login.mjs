import { setTimeout as delay } from "node:timers/promises";
import { WeDataError } from "./client.mjs";

const OPEN = "https://open.weixin.qq.com";

async function get(http, url, signal, responseType = "text") {
  let response;
  try {
    response = await http.request({
      method: "GET",
      url: url.href,
      signal,
      responseType,
      timeout: 35000,
      headers: { Referer: OPEN + "/" },
    });
  } catch {
    throw new WeDataError("微信扫码登录请求失败", "QR_NETWORK_ERROR");
  }
  if (response.status !== 200)
    throw new WeDataError(
      `微信扫码接口 HTTP ${response.status}`,
      "QR_HTTP_ERROR",
    );
  return response;
}

export async function createQrCode(http, oauth, signal) {
  const url = new URL("/connect/qrconnect", OPEN);
  url.search = new URLSearchParams({ ...oauth, response_type: "code" });
  const { data: html } = await get(http, url, signal);
  const uuid = html.match(
    /<img\b[^>]*\ssrc=["']\/connect\/qrcode\/([\w-]+)["']/i,
  )?.[1];
  if (!uuid)
    throw new WeDataError("微信授权页面未返回二维码", "QR_PROTOCOL_ERROR");
  const origin = /\busenewdomain\s*=\s*['"]?1\b/.test(html)
    ? "https://lp.open.weixin.qq.com"
    : "https://long.open.weixin.qq.com";
  const pollUrl = new URL("/connect/l/qrconnect", origin);
  pollUrl.searchParams.set("uuid", uuid);

  const response = await get(
    http,
    new URL("/connect/qrcode/" + uuid, OPEN),
    signal,
    "arraybuffer",
  );
  const mime = String(response.headers["content-type"] ?? "")
    .split(";")[0]
    .trim();
  const mimeType = mime === "image/jpg" ? "image/jpeg" : mime;
  if (
    !/^image\/(?:jpeg|png|webp|gif)$/.test(mimeType) ||
    !response.data?.byteLength
  )
    throw new WeDataError("微信返回的二维码图片无效", "QR_ERROR");
  return { pollUrl, image: { mimeType, data: Buffer.from(response.data) } };
}

// The OAuth widget's long poll returns JavaScript assignments. Read their
// values as text and never execute the upstream script.
export async function waitForQrCode(http, pollUrl, signal, updateStatus) {
  while (!signal.aborted) {
    const { data } = await get(http, pollUrl, signal);
    signal.throwIfAborted();
    const status = String(data).match(/\bwx_errcode\s*=\s*(\d+)\b/)?.[1];
    switch (status) {
      case "405": {
        const code = data.match(/\bwx_code\s*=\s*["']([\w-]+)["']/)?.[1];
        if (!code)
          throw new WeDataError("手机确认后未收到授权码", "QR_PROTOCOL_ERROR");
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
}
