import axios from "axios";
import { wrapper } from "axios-cookiejar-support";
import { CookieJar } from "tough-cookie";
import { WeDataCodec, type WeDataCodecLike } from "./codec.js";
import {
  DEFAULT_USER_AGENT,
  WEDATA_MP2_BASE,
  WEDATA_ORIGIN,
} from "./constants.js";
import { WeDataError } from "./errors.js";
import { SerialQueue } from "./mutex.js";
import { CookieJarStore, type WriteOptions } from "./session-store.js";
import { trustedUrl } from "./url.js";

const AUTH_STATUS_CODES = new Set([301, 302, 303, 307, 308, 401]);
const ALLOWED_IMAGE_MIMES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
]);

export interface HttpRequestConfig {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  params?: Record<string, unknown>;
  data?: unknown;
  responseType?: "json" | "text" | "arraybuffer";
  timeout?: number;
  maxRedirects?: number;
  signal?: AbortSignal;
  validateStatus?: (status: number) => boolean;
}

export interface HttpResponse<T = unknown> {
  status: number;
  headers: Record<string, unknown>;
  data: T;
}

export interface HttpClientLike {
  request<T = unknown>(config: HttpRequestConfig): Promise<HttpResponse<T>>;
}

export type HttpClientFactory = (jar: CookieJar) => HttpClientLike;

export interface CgiRequestOptions {
  method?: "GET" | "POST";
  data?: unknown;
  /** Plain query parameters. Encoded GET requests must pass their input via data. */
  params?: Record<string, unknown>;
  referer?: string;
  encoded?: boolean;
  decodeResponse?: boolean;
  basePath?: string;
  headers?: Record<string, string>;
}

export interface BinaryResponse {
  mimeType: string;
  data: Buffer;
}

export interface WeDataTransportOptions {
  sessionFile?: string | null;
  codec?: WeDataCodecLike;
  httpFactory?: HttpClientFactory | null;
}

function buildTargetUrl(endpoint: string, basePath: string): string {
  if (/^[a-z][a-z0-9+.-]*:/i.test(endpoint) || endpoint.startsWith("//")) {
    return trustedUrl(endpoint, WEDATA_ORIGIN);
  }
  const normalizedBase = basePath
    ? `${basePath.startsWith("/") ? "" : "/"}${basePath.replace(/\/+$/, "")}`
    : "";
  const normalizedEndpoint = endpoint
    ? endpoint.startsWith("/")
      ? endpoint
      : `/${endpoint}`
    : "";
  return trustedUrl(
    `${normalizedBase}${normalizedEndpoint}`,
    WEDATA_ORIGIN,
  );
}

function resolveReferer(referer?: string): string {
  if (!referer) {
    return `${WEDATA_MP2_BASE}/realtime-log/mini`;
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(referer) || referer.startsWith("//")) {
    return trustedUrl(referer, WEDATA_ORIGIN);
  }
  if (referer.startsWith("/")) {
    return trustedUrl(referer, WEDATA_ORIGIN);
  }
  return trustedUrl(`${WEDATA_MP2_BASE}/${referer}`, WEDATA_ORIGIN);
}

function toBuffer(data: unknown): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (data instanceof ArrayBuffer) return Buffer.from(data);
  if (ArrayBuffer.isView(data)) {
    return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  }
  return Buffer.alloc(0);
}

export class WeDataTransport {
  readonly sessionFile: string | null;
  readonly codec: WeDataCodecLike;
  readonly httpFactory: HttpClientFactory | null;
  jar!: CookieJar;
  http!: HttpClientLike;

  private readonly store: CookieJarStore;
  private readonly queue = new SerialQueue();
  private sessionGeneration = 0;
  private sessionLoadBlocked = false;

  constructor({
    sessionFile = null,
    codec = new WeDataCodec(),
    httpFactory = null,
  }: WeDataTransportOptions = {}) {
    this.sessionFile = sessionFile;
    this.codec = codec;
    this.httpFactory = httpFactory;
    this.store = new CookieJarStore(sessionFile);
    this.reset();
  }

  reset(jar: CookieJar = new CookieJar()): void {
    this.sessionGeneration += 1;
    this.jar = jar;
    this.http = this.httpFactory
      ? this.httpFactory(jar)
      : (wrapper(
          axios.create({
            jar,
            timeout: 100000,
            maxRedirects: 0,
            headers: {
              "User-Agent": DEFAULT_USER_AGENT,
              Accept: "application/json, text/plain, */*",
              Origin: WEDATA_ORIGIN,
            },
            validateStatus: () => true,
          }),
        ) as unknown as HttpClientLike);
  }

  async load(): Promise<void> {
    await this.queue.run(async () => {
      if (this.sessionLoadBlocked) return;
      const loaded = await this.store.load();
      if (loaded) {
        this.reset(loaded);
      }
    });
  }

  async save(
    jar: CookieJar = this.jar,
    options?: WriteOptions,
  ): Promise<boolean> {
    const committed = await this.store.save(jar, options);
    if (committed) {
      this.sessionLoadBlocked = false;
    }
    return committed;
  }

  async clearSession(): Promise<void> {
    await this.queue.run(async () => {
      this.reset();
      await this.store.clear();
      this.sessionLoadBlocked = false;
    });
  }

  async adoptSession(
    jar: CookieJar,
    attempt?: { isCurrent: () => boolean; onCommit: () => void },
  ): Promise<void> {
    await this.queue.run(async () => {
      if (attempt && !attempt.isCurrent()) return;
      const previous = this.jar;
      let committed: boolean;
      try {
        committed = await this.save(jar, {
          shouldCommit: attempt ? () => attempt.isCurrent() : undefined,
        });
      } catch {
        throw new WeDataError(
          "保存新会话失败，原会话已保留",
          "SESSION_SAVE_ERROR",
        );
      }
      if (!committed) return;
      if (attempt && !attempt.isCurrent()) {
        this.reset(previous);
        try {
          await this.save();
        } catch (error) {
          this.sessionLoadBlocked = true;
          try {
            await this.store.clear();
            this.sessionLoadBlocked = false;
          } catch {
            // The stale file may remain; this transport must ignore it.
          }
          throw error;
        }
        return;
      }
      this.reset(jar);
      this.sessionLoadBlocked = false;
      attempt?.onCommit();
    });
  }

  exclusive<T>(operation: () => Promise<T> | T): Promise<T> {
    return this.queue.run(operation);
  }

  createCandidate(): WeDataTransport {
    return new WeDataTransport({
      codec: this.codec,
      httpFactory: this.httpFactory,
    });
  }

  private async buildHeaders(
    url: string,
    options?: CgiRequestOptions,
  ): Promise<Record<string, string>> {
    const cookies = await this.jar.getCookies(url);
    const token = cookies.find((cookie) => cookie.key === "s_wedatatoken")?.value;
    return {
      Referer: resolveReferer(options?.referer),
      ...(token ? { swedatatoken: token } : {}),
      ...(options?.headers ?? {}),
    };
  }

  private async sendRequest<T>(
    url: string,
    method: "GET" | "POST",
    headers: Record<string, string>,
    responseType: "json" | "arraybuffer",
    params?: Record<string, unknown>,
    data?: unknown,
  ): Promise<HttpResponse<T>> {
    const generation = this.sessionGeneration;
    let response: HttpResponse<T>;
    try {
      response = await this.http.request<T>({
        url,
        method,
        headers,
        ...(params !== undefined ? { params } : {}),
        ...(data !== undefined ? { data } : {}),
        responseType,
      });
    } catch {
      // Axios errors contain the Cookie and request body; never return them to MCP.
      throw new WeDataError("微信接口请求失败或超时", "NETWORK_ERROR");
    }
    await this.queue.run(async () => {
      // A response from a replaced session must not write or unblock loading.
      if (generation === this.sessionGeneration) await this.save();
    });
    if (AUTH_STATUS_CODES.has(response.status)) {
      throw new WeDataError(
        "未登录或会话已过期，请重新扫码登录",
        "AUTH_REQUIRED",
      );
    }
    if (response.status !== 200 && response.status !== 201) {
      throw new WeDataError(`微信接口 HTTP ${response.status}`, "HTTP_ERROR");
    }
    return response;
  }

  private async preparePayload(
    method: "GET" | "POST",
    encoded: boolean,
    options: CgiRequestOptions,
  ): Promise<{ params: Record<string, unknown> | undefined; body: unknown }> {
    if (encoded) {
      if (method === "GET" && options.params !== undefined) {
        throw new WeDataError(
          "编码 GET 请求请通过 data 传递参数",
          "INVALID_ARGUMENT",
        );
      }
      const payload = await this.codec.encode(options.data ?? {});
      return method === "GET"
        ? { params: payload, body: undefined }
        : { params: options.params, body: payload ?? {} };
    }
    if (method === "GET") {
      return {
        params:
          options.params ??
          (options.data as Record<string, unknown> | undefined),
        body: undefined,
      };
    }
    return {
      params: options.params,
      body: options.data ?? {},
    };
  }

  async requestJson<T = Record<string, unknown>>(
    endpoint: string,
    options: CgiRequestOptions = {},
  ): Promise<T> {
    const method = options.method ?? "GET";
    const basePath = options.basePath ?? "/mp2/cgi";
    const encoded = options.encoded ?? true;
    const decodeResponse = options.decodeResponse ?? true;
    const url = buildTargetUrl(endpoint, basePath);
    const headers = await this.buildHeaders(url, options);
    const { params, body } = await this.preparePayload(
      method,
      encoded,
      options,
    );

    const response = await this.sendRequest<unknown>(
      url,
      method,
      headers,
      "json",
      params,
      body,
    );

    let result: unknown = response.data;
    if (decodeResponse) {
      try {
        result = await this.codec.decode(response.data);
      } catch (error) {
        if (error instanceof WeDataError) throw error;
        throw new WeDataError("微信接口响应解码失败", "DECODE_ERROR");
      }
    }

    const record = (result && typeof result === "object" ? result : {}) as {
      base_resp?: { ret?: unknown };
      ret?: unknown;
    };
    const ret = record.base_resp?.ret ?? record.ret;
    if (ret === 1001) {
      throw new WeDataError(
        "未登录或会话已过期，请重新扫码登录",
        "AUTH_REQUIRED",
      );
    }
    if (ret === 1003) {
      throw new WeDataError("当前微信账号没有查询权限", "NO_PERMISSION");
    }
    if (ret !== 0) {
      throw new WeDataError(
        `微信接口返回错误码 ${typeof ret === "number" && Number.isFinite(ret) ? ret : "unknown"}`,
        ret === 543960001 ? "QUERY_EXPIRED" : "UPSTREAM_ERROR",
      );
    }
    return result as T;
  }

  async requestBinary(
    endpoint: string,
    options: CgiRequestOptions = {},
  ): Promise<BinaryResponse> {
    const method = options.method ?? "GET";
    const basePath = options.basePath ?? "/mp2/cgi";
    const encoded = options.encoded ?? false;
    const url = buildTargetUrl(endpoint, basePath);
    const headers = await this.buildHeaders(url, options);
    const { params, body } = await this.preparePayload(
      method,
      encoded,
      options,
    );

    const response = await this.sendRequest<unknown>(
      url,
      method,
      headers,
      "arraybuffer",
      params,
      body,
    );

    const rawHeader =
      response.headers["content-type"] ?? response.headers["Content-Type"];
    const rawMime =
      typeof rawHeader === "string" ? rawHeader : String(rawHeader ?? "");
    const mime = rawMime.split(";")[0]?.trim().toLowerCase() ?? "";
    const mimeType = mime === "image/jpg" ? "image/jpeg" : mime;
    const data = toBuffer(response.data);
    if (!ALLOWED_IMAGE_MIMES.has(mimeType) || data.byteLength === 0) {
      throw new WeDataError("微信接口返回的图片内容无效", "UPSTREAM_ERROR");
    }
    return { mimeType, data };
  }
}
