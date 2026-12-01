import { WeDataError } from "../core/errors.js";
import type { WeDataTransport } from "../core/transport.js";
import type {
  AuthStatusResult,
  SelectAccountResult,
  SwitchableAccount,
} from "./types.js";

interface RawSwitchableAccount {
  appid: string;
  nick_name?: string;
  nickname?: string;
  name?: string;
  appservicetype?: number;
}

interface GetLoginListResponse {
  list?: RawSwitchableAccount[];
}

interface GetRegisterAppInfoResponse {
  bizInfo?: {
    user_name?: string;
    nick_name?: string;
  };
  loginInfo?: {
    appid?: string;
    appName?: string;
  };
}

export class AccountService {
  private readonly transport: WeDataTransport;

  constructor(transport: WeDataTransport) {
    this.transport = transport;
  }

  async listSwitchableAccounts(): Promise<SwitchableAccount[]> {
    const response = await this.transport.requestJson<GetLoginListResponse>(
      "/login/getLoginList",
    );
    return (response.list ?? []).map((account) => ({
      appid: account.appid,
      name: account.nick_name ?? account.nickname ?? account.name ?? "",
      ...(account.appservicetype !== undefined
        ? { app_service_type: account.appservicetype }
        : {}),
    }));
  }

  async authStatus(): Promise<AuthStatusResult> {
    try {
      const { bizInfo, loginInfo } =
        await this.transport.requestJson<GetRegisterAppInfoResponse>(
          "/login/getRegisterAppInfo",
        );
      const appid = loginInfo?.appid ?? null;
      const username = bizInfo?.user_name ?? null;
      if (!appid && !username) {
        throw new WeDataError(
          "We分析未返回当前账号标识",
          "AUTH_PROTOCOL_ERROR",
        );
      }
      const name = bizInfo?.nick_name ?? loginInfo?.appName ?? "";
      const switchable_accounts = await this.listSwitchableAccounts();
      return {
        authenticated: true,
        current_account: {
          appid,
          username,
          name,
        },
        switchable_accounts,
      };
    } catch (error) {
      if (error instanceof WeDataError && error.code === "AUTH_REQUIRED") {
        return { authenticated: false, status: "login_required" };
      }
      throw error;
    }
  }

  async selectAccount(appid: string): Promise<SelectAccountResult> {
    const accounts = await this.listSwitchableAccounts();
    if (!accounts.some((account) => account.appid === appid)) {
      throw new WeDataError(
        "appid 不在当前可登录账号列表中",
        "INVALID_ACCOUNT",
      );
    }
    await this.transport.requestJson("/login/changeLoginAccount", {
      method: "POST",
      data: { appid },
    });
    return { authenticated: true, selected_appid: appid };
  }
}
