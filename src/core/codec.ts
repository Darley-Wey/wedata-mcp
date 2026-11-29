import vm from "node:vm";
import { WEDATA_MP2_BASE } from "./constants.js";
import { WeDataError } from "./errors.js";

const ASSET = `${WEDATA_MP2_BASE}/assets/chaos-crypto.js`;
const MAX_AGE_MS = 5 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 30000;
const VM_TIMEOUT_MS = 10000;

export interface WeDataCodecLike {
  encode(data: unknown): Promise<Record<string, unknown>>;
  decode(data: unknown): Promise<unknown>;
}

interface ChaosVmContext extends vm.Context {
  __encrypt_chaos__?: (input: string) => unknown;
  __decrypt_chaos__?: (input: string) => unknown;
  __mcp_input__?: string;
}

/** Use the platform's published fallback codec in an isolated JS context. */
export class WeDataCodec implements WeDataCodecLike {
  private readonly fetchImpl: typeof fetch;
  private context: ChaosVmContext | null = null;
  private loadedAt = 0;

  constructor(fetchImpl: typeof fetch = fetch) {
    this.fetchImpl = fetchImpl;
  }

  async init(): Promise<void> {
    if (this.context && Date.now() - this.loadedAt < MAX_AGE_MS) return;

    let response: Response;
    try {
      response = await this.fetchImpl(ASSET, {
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
    } catch {
      throw new WeDataError("无法加载微信接口编码模块", "DECODE_ERROR");
    }

    if (!response.ok) {
      throw new WeDataError("无法加载微信接口编码模块", "DECODE_ERROR");
    }

    let source: string;
    try {
      source = await response.text();
    } catch {
      throw new WeDataError("无法加载微信接口编码模块", "DECODE_ERROR");
    }

    const context = vm.createContext({
      console: { log() {}, warn() {}, error() {} },
      TextEncoder,
      TextDecoder,
      URL,
      atob,
      btoa,
    }) as ChaosVmContext;

    try {
      vm.runInContext(
        'window=globalThis;self=globalThis;navigator={userAgent:"Mozilla/5.0"};location={protocol:"https:",host:"wedata.weixin.qq.com"};',
        context,
        { timeout: VM_TIMEOUT_MS },
      );
      vm.runInContext(source, context, { timeout: VM_TIMEOUT_MS });
    } catch {
      throw new WeDataError("微信接口编码模块初始化失败", "DECODE_ERROR");
    }

    if (
      typeof context.__encrypt_chaos__ !== "function" ||
      typeof context.__decrypt_chaos__ !== "function"
    ) {
      throw new WeDataError("微信接口编码模块已变更", "DECODE_ERROR");
    }

    this.context = context;
    this.loadedAt = Date.now();
  }

  private async call(
    name: "__encrypt_chaos__" | "__decrypt_chaos__",
    input: string,
  ): Promise<unknown> {
    await this.init();
    const context = this.context;
    if (!context) {
      throw new WeDataError("微信接口编码模块未初始化", "DECODE_ERROR");
    }
    context.__mcp_input__ = input;
    try {
      return vm.runInContext(`window.${name}(__mcp_input__)`, context, {
        timeout: VM_TIMEOUT_MS,
      });
    } catch {
      throw new WeDataError("微信接口编码模块执行失败", "DECODE_ERROR");
    } finally {
      delete context.__mcp_input__;
    }
  }

  async encode(data: unknown): Promise<{ __query__: string }> {
    const value = await this.call("__encrypt_chaos__", JSON.stringify(data));
    if (typeof value !== "string" || !value) {
      throw new WeDataError("请求编码失败", "DECODE_ERROR");
    }
    return { __query__: value };
  }

  async decode(data: unknown): Promise<unknown> {
    if (
      !data ||
      typeof data !== "object" ||
      Array.isArray(data) ||
      typeof (data as Record<string, unknown>).__result__ !== "string"
    ) {
      return data;
    }

    const record = data as Record<string, unknown>;
    const value = await this.call(
      "__decrypt_chaos__",
      record.__result__ as string,
    );
    let result: unknown;
    try {
      result = typeof value === "string" ? JSON.parse(value) : value;
    } catch {
      throw new WeDataError("响应解码失败", "DECODE_ERROR");
    }
    if (!result || typeof result !== "object" || Array.isArray(result)) {
      throw new WeDataError("响应解码失败", "DECODE_ERROR");
    }
    const { __result__: _ignored, ...rest } = record;
    return { ...rest, ...(result as Record<string, unknown>) };
  }
}
