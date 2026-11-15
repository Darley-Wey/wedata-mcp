import vm from "node:vm";

const ASSET = "https://wedata.weixin.qq.com/mp2/assets/chaos-crypto.js";
const MAX_AGE = 5 * 60 * 60 * 1000;

/** Use the platform's published fallback codec in an isolated JS context. */
export class WeDataCodec {
  constructor(fetchImpl = fetch) {
    this.fetch = fetchImpl;
    this.context = null;
    this.loadedAt = 0;
  }

  async init() {
    if (this.context && Date.now() - this.loadedAt < MAX_AGE) return;
    const response = await this.fetch(ASSET, {
      signal: AbortSignal.timeout(30000),
    });
    if (!response.ok) throw new Error("无法加载微信接口编码模块");
    const source = await response.text();
    const context = vm.createContext({
      console: { log() {}, warn() {}, error() {} },
      TextEncoder,
      TextDecoder,
      URL,
      atob,
      btoa,
    });
    vm.runInContext(
      'window=globalThis;self=globalThis;navigator={userAgent:"Mozilla/5.0"};location={protocol:"https:",host:"wedata.weixin.qq.com"};',
      context,
    );
    vm.runInContext(source, context, { timeout: 10000 });
    if (
      typeof context.__encrypt_chaos__ !== "function" ||
      typeof context.__decrypt_chaos__ !== "function"
    ) {
      throw new Error("微信接口编码模块已变更");
    }
    this.context = context;
    this.loadedAt = Date.now();
  }

  async call(name, input) {
    await this.init();
    this.context.__mcp_input__ = input;
    try {
      return vm.runInContext(`window.${name}(__mcp_input__)`, this.context, {
        timeout: 10000,
      });
    } finally {
      delete this.context.__mcp_input__;
    }
  }

  async encode(data) {
    const value = await this.call("__encrypt_chaos__", JSON.stringify(data));
    if (typeof value !== "string" || !value) throw new Error("请求编码失败");
    return { __query__: value };
  }

  async decode(data) {
    if (!data || typeof data.__result__ !== "string") return data;
    const value = await this.call("__decrypt_chaos__", data.__result__);
    const result = typeof value === "string" ? JSON.parse(value) : value;
    if (!result || typeof result !== "object") throw new Error("响应解码失败");
    const { __result__, ...rest } = data;
    return { ...rest, ...result };
  }
}
