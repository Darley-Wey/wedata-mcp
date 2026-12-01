import { MP_ORIGIN } from "./constants.js";
import { WeDataError } from "./errors.js";

const TRUSTED_HOSTS = new Set(["mp.weixin.qq.com", "wedata.weixin.qq.com"]);

export function trustedUrl(value: string, base: string = MP_ORIGIN): string {
  let url: URL;
  try {
    url = new URL(value, base);
  } catch {
    throw new WeDataError("鉴权跳转地址不受支持", "UNTRUSTED_REDIRECT");
  }
  if (
    url.protocol !== "https:" ||
    !TRUSTED_HOSTS.has(url.hostname) ||
    url.username ||
    url.password ||
    url.port
  ) {
    throw new WeDataError("鉴权跳转地址不受支持", "UNTRUSTED_REDIRECT");
  }
  return url.href;
}

export function decodeHtml(value: string): string {
  return value
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(
      /&#(?:x([0-9a-f]+)|(\d+));/gi,
      (match, hex: string | undefined, dec: string | undefined) => {
        const codePoint = Number.parseInt(hex ?? dec ?? "", hex ? 16 : 10);
        if (!Number.isFinite(codePoint) || codePoint < 0 || codePoint > 0x10ffff) {
          return match;
        }
        return String.fromCodePoint(codePoint);
      },
    );
}
