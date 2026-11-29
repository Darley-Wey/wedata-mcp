import https from "node:https";
import type { LookupAddress, LookupOptions } from "node:dns";
import axios from "axios";
import {
  DESKTOP_USER_AGENT,
  MP_ORIGIN,
  OPEN_ORIGIN,
} from "../core/constants.js";
import { WeDataError } from "../core/errors.js";
import type { HttpClientLike } from "../core/transport.js";
import { trustedUrl } from "../core/url.js";

export const DESKTOP_OAUTH_PORTS = [
  14013, 14014, 14015, 13013, 13014, 13015,
] as const;

export const DESKTOP_OAUTH_APP = {
  appid: "wx16f47d3640058686",
  scope: "snsapi_login",
} as const;

export const DESKTOP_SECOND_CHECK = {
  ...DESKTOP_OAUTH_APP,
  redirect_uri: `${MP_ORIGIN}/cgi-bin/mpfastlogin`,
  state: "undefined",
} as const;

export type DesktopHttpFactory = () => HttpClientLike;

interface DesktopBridgeResponse {
  errcode?: number;
  jsdata?: {
    authorize_uuid?: string;
    redirect_url?: string;
  };
}

export interface DesktopCheckResult {
  port: number;
  authorizeUuid: string;
  firstErrcode: number;
  secondErrcode: number;
  differentTickets: boolean;
}

function localhostLookup(
  _hostname: string,
  options: LookupOptions,
  callback: (
    err: NodeJS.ErrnoException | null,
    address: string | LookupAddress[],
    family?: number,
  ) => void,
): void {
  if (options.all) {
    callback(null, [{ address: "127.0.0.1", family: 4 }]);
    return;
  }
  callback(null, "127.0.0.1", 4);
}

export function createDesktopAgent(): https.Agent {
  return new https.Agent({
    keepAlive: true,
    lookup: localhostLookup as unknown as https.AgentOptions["lookup"],
  });
}

export function createDesktopHttpClient(agent: https.Agent): HttpClientLike {
  return axios.create({
    proxy: false,
    httpsAgent: agent,
    maxRedirects: 0,
    validateStatus: () => true,
    headers: {
      Origin: OPEN_ORIGIN,
      Referer: `${OPEN_ORIGIN}/`,
      "Content-Type": "application/json",
      "User-Agent": DESKTOP_USER_AGENT,
      "Sec-Fetch-Dest": "empty",
      "Sec-Fetch-Mode": "cors",
      "Sec-Fetch-Site": "same-site",
    },
  }) as unknown as HttpClientLike;
}

async function localRequest(
  client: HttpClientLike,
  port: number,
  endpoint: "/api/authorize-preflight" | "/api/check-login" | "/api/authorize",
  signal: AbortSignal,
  body?: unknown,
  timeout = 5000,
): Promise<DesktopBridgeResponse> {
  try {
    const isPreflight = endpoint === "/api/authorize-preflight";
    const response = await client.request<unknown>({
      url: `https://localhost.weixin.qq.com:${port}${isPreflight ? "/api/authorize" : endpoint}`,
      method: isPreflight ? "OPTIONS" : "POST",
      ...(isPreflight
        ? {
            headers: {
              "Access-Control-Request-Method": "POST",
              "Access-Control-Request-Headers": "content-type",
              "Access-Control-Request-Private-Network": "true",
            },
          }
        : { data: body }),
      timeout,
      signal,
    });
    if (response.status !== 200) {
      throw new Error("HTTP failure");
    }
    return (
      typeof response.data === "string"
        ? JSON.parse(response.data || "{}")
        : (response.data ?? {})
    ) as DesktopBridgeResponse;
  } catch {
    throw new WeDataError("桌面微信通信失败或超时", "DESKTOP_NETWORK_ERROR");
  }
}

export async function prepareDesktopAuthorization(
  client: HttpClientLike,
  signal: AbortSignal,
): Promise<DesktopCheckResult> {
  let matchedPort: number | null = null;
  let first: DesktopBridgeResponse | null = null;

  for (const port of DESKTOP_OAUTH_PORTS) {
    try {
      await localRequest(client, port, "/api/authorize-preflight", signal);
      const check = await localRequest(client, port, "/api/check-login", signal, {
        apiname: "qrconnectchecklogin",
        jsdata: { ...DESKTOP_OAUTH_APP, redirect_uri: MP_ORIGIN },
      });
      if (check.errcode === 0 && check.jsdata?.authorize_uuid) {
        matchedPort = port;
        first = check;
        break;
      }
    } catch {
      // Probe next desktop WeChat localhost port.
    }
    first = null;
  }

  if (matchedPort === null || !first?.jsdata?.authorize_uuid) {
    throw new WeDataError(
      "本机桌面微信快捷登录不可用，请先登录微信",
      "DESKTOP_LOGIN_UNAVAILABLE",
    );
  }

  const second = await localRequest(
    client,
    matchedPort,
    "/api/check-login",
    signal,
    {
      apiname: "qrconnectchecklogin",
      jsdata: DESKTOP_SECOND_CHECK,
    },
  );
  if (second.errcode !== 0 || !second.jsdata?.authorize_uuid) {
    throw new WeDataError(
      "第二次桌面微信登录检查失败",
      "DESKTOP_LOGIN_PROTOCOL_ERROR",
    );
  }

  return {
    port: matchedPort,
    authorizeUuid: second.jsdata.authorize_uuid,
    firstErrcode: first.errcode ?? -1,
    secondErrcode: second.errcode,
    differentTickets:
      first.jsdata.authorize_uuid !== second.jsdata.authorize_uuid,
  };
}

export async function authorizeDesktopLogin(
  client: HttpClientLike,
  port: number,
  authorizeUuid: string,
  signal: AbortSignal,
  timeout: number,
): Promise<string> {
  const result = await localRequest(
    client,
    port,
    "/api/authorize",
    signal,
    {
      apiname: "qrconnectfastauthorize",
      jsdata: {
        ...DESKTOP_SECOND_CHECK,
        data: JSON.stringify({ x: 780, y: 438.5 }),
        authorize_uuid: authorizeUuid,
      },
    },
    timeout,
  );
  if (result.errcode !== 0) {
    throw new WeDataError(
      `桌面微信授权错误码 ${result.errcode ?? "unknown"}`,
      result.errcode === 10050
        ? "DESKTOP_LOGIN_REJECTED"
        : "DESKTOP_LOGIN_FAILED",
    );
  }
  const redirect = trustedUrl(result.jsdata?.redirect_url ?? "");
  const code = new URL(redirect).searchParams.get("code");
  if (!code) {
    throw new WeDataError(
      "桌面微信未返回授权码",
      "DESKTOP_LOGIN_PROTOCOL_ERROR",
    );
  }
  return code;
}
