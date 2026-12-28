import { AuthManager } from "./auth/auth-manager.js";
import type { MpLoginOptions } from "./auth/mp-login.js";
import { createWeDataApis, type WeDataApis } from "./api/index.js";
import type { JsErrorApi } from "./api/js-error/api.js";
import type { RealtimeLogApi } from "./api/realtime-log/api.js";
import type { WeDataCodecLike } from "./core/codec.js";
import { SerialQueue } from "./core/mutex.js";
import {
  type HttpClientFactory,
  WeDataTransport,
} from "./core/transport.js";

export interface WeDataRuntimeOptions {
  sessionFile?: string | null;
  codec?: WeDataCodecLike;
  httpFactory?: HttpClientFactory | null;
  mpOptions?: MpLoginOptions;
}

export interface WeDataRuntimeLike {
  readonly queue: SerialQueue;
  readonly auth: Pick<
    AuthManager,
    | "startQrLogin"
    | "startDesktopLogin"
    | "pollLogin"
    | "selectLoginAccount"
    | "authStatus"
    | "selectAccount"
    | "logout"
  >;
  readonly apis: {
    readonly performanceReport: Pick<WeDataApis["performanceReport"], "getDetail" | "getReport" | "listVersions">;
    readonly realtimeLog: Pick<RealtimeLogApi, "search">;
    readonly jsError: Pick<
      JsErrorApi,
      | "getInfo"
      | "getTrend"
      | "getSummary"
      | "getDetailTrend"
      | "getDetailPie"
      | "getDetailTable"
    >;
  };
}

export class WeDataRuntime implements WeDataRuntimeLike {
  readonly queue: SerialQueue;
  readonly transport: WeDataTransport;
  readonly auth: AuthManager;
  readonly apis: WeDataApis;

  constructor({
    sessionFile = null,
    codec,
    httpFactory,
    mpOptions,
  }: WeDataRuntimeOptions = {}) {
    this.queue = new SerialQueue();
    this.transport = new WeDataTransport({
      sessionFile,
      ...(codec !== undefined ? { codec } : {}),
      ...(httpFactory !== undefined ? { httpFactory } : {}),
    });
    this.auth = new AuthManager(this.transport, this.queue, mpOptions);
    this.apis = createWeDataApis(this.transport);
  }

  async load(): Promise<void> {
    await this.transport.load();
  }

  dispose(): void {
    this.auth.dispose();
  }
}
