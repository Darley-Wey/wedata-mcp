import type { SerialQueue } from "../core/mutex.js";
import type { BinaryResponse, WeDataTransport } from "../core/transport.js";
import { AccountService } from "./account-service.js";
import { MpLoginService, type MpLoginOptions } from "./mp-login.js";
import type {
  AuthStatusResult,
  LoginStartOptions,
  LoginState,
  LogoutResult,
  SelectAccountResult,
} from "./types.js";

export class AuthManager {
  readonly accounts: AccountService;
  readonly mpLogin: MpLoginService;
  private readonly transport: WeDataTransport;

  constructor(
    transport: WeDataTransport,
    queue: SerialQueue,
    mpOptions?: MpLoginOptions,
  ) {
    this.transport = transport;
    this.accounts = new AccountService(transport);
    this.mpLogin = new MpLoginService(transport, queue, mpOptions);
  }

  startQrLogin(options?: LoginStartOptions): Promise<BinaryResponse> {
    this.mpLogin.cancel();
    return this.mpLogin.start({
      mode: "qr",
      ...(options?.username !== undefined ? { username: options.username } : {}),
    });
  }

  startDesktopLogin(options?: LoginStartOptions): Promise<LoginState> {
    if (this.mpLogin.mode === "qr") {
      this.mpLogin.cancel();
    }
    return this.mpLogin.start({
      mode: "desktop",
      ...(options?.username !== undefined ? { username: options.username } : {}),
    });
  }

  pollLogin(): LoginState {
    return this.mpLogin.poll();
  }

  selectLoginAccount(username: string): LoginState {
    return this.mpLogin.select(username);
  }

  authStatus(): Promise<AuthStatusResult> {
    return this.accounts.authStatus();
  }

  selectAccount(appid: string): Promise<SelectAccountResult> {
    return this.accounts.selectAccount(appid);
  }

  async logout(): Promise<LogoutResult> {
    this.mpLogin.cancel();
    try {
      await this.mpLogin.clearCheckpoint();
    } finally {
      await this.transport.clearSession();
    }
    return { authenticated: false };
  }

  dispose(): void {
    this.mpLogin.cancel();
  }
}
