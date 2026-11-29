export interface CurrentAccount {
  appid: string | null;
  username: string | null;
  name: string;
}

export interface SwitchableAccount {
  appid: string;
  name: string;
  app_service_type?: number;
}

export type AuthStatusResult =
  | {
      authenticated: true;
      current_account: CurrentAccount;
      switchable_accounts: SwitchableAccount[];
    }
  | {
      authenticated: false;
      status: "login_required";
    };

export interface SelectAccountResult {
  authenticated: true;
  selected_appid: string;
}

export interface LogoutResult {
  authenticated: false;
}

export type LoginMode = "qr" | "desktop";

export type LoginStatus =
  | "idle"
  | "starting"
  | "waiting"
  | "scanned"
  | "waiting_confirmation"
  | "choose_account"
  | "logging_in"
  | "authenticated"
  | "expired"
  | "rejected"
  | "failed";

export interface MpMiniProgramAccount {
  username: string;
  name: string;
  type: "mini_program";
}

export interface LoginState {
  mode: LoginMode;
  status: LoginStatus;
  authenticated: boolean;
  selected_username?: string;
  current_account?: CurrentAccount;
  switchable_accounts?: SwitchableAccount[];
  accounts?: MpMiniProgramAccount[];
  message?: string;
}

export interface LoginStartOptions {
  username?: string;
}

export interface PasswordCredentials {
  username?: string;
  password?: string;
}
