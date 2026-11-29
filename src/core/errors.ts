export type WeDataErrorCode =
  | "AUTH_REQUIRED"
  | "AUTH_PROTOCOL_ERROR"
  | "NO_PERMISSION"
  | "QUERY_EXPIRED"
  | "INVALID_ARGUMENT"
  | "INVALID_ACCOUNT"
  | "NETWORK_ERROR"
  | "HTTP_ERROR"
  | "QR_ERROR"
  | "QR_NETWORK_ERROR"
  | "QR_HTTP_ERROR"
  | "QR_PROTOCOL_ERROR"
  | "DECODE_ERROR"
  | "UPSTREAM_ERROR"
  | "SESSION_FILE_ERROR"
  | "SESSION_SAVE_ERROR"
  | "LOGIN_PROTOCOL_ERROR"
  | "LOGIN_BUSY"
  | "LOGIN_STATE_ERROR"
  | "LOGIN_CANCELLED"
  | "UNTRUSTED_REDIRECT"
  | "DESKTOP_LOGIN_UNAVAILABLE"
  | "DESKTOP_LOGIN_PROTOCOL_ERROR"
  | "DESKTOP_LOGIN_REJECTED"
  | "DESKTOP_LOGIN_FAILED"
  | "DESKTOP_LOGIN_TIMEOUT"
  | "DESKTOP_NETWORK_ERROR"
  | "MP_NETWORK_ERROR"
  | "MP_HTTP_ERROR"
  | "MP_AUTH_ERROR"
  | "MP_LOGIN_PROTOCOL_ERROR"
  | "MP_SESSION_FILE_ERROR"
  | "NO_LOGIN_ACCOUNT"
  | "PASSWORD_REQUIRED"
  | "PASSWORD_INCORRECT"
  | "CAPTCHA_REQUIRED"
  | "RATE_LIMITED"
  | "ADDITIONAL_VERIFICATION_REQUIRED"
  | "SSO_LINK_NOT_FOUND"
  | "SSO_REDIRECT_ERROR"
  | "WEDATA_SSO_FAILED"
  | "NATIVE_LOGIN_FAILED"
  | "INTERNAL_ERROR";

export class WeDataError extends Error {
  readonly code: WeDataErrorCode;

  constructor(message: string, code: WeDataErrorCode = "UPSTREAM_ERROR") {
    super(message);
    this.name = "WeDataError";
    this.code = code;
  }
}

export interface PublicErrorPayload {
  code: WeDataErrorCode;
  message: string;
}

export function toPublicErrorPayload(error: unknown): PublicErrorPayload {
  if (error instanceof WeDataError) {
    return {
      code: error.code,
      message: error.message,
    };
  }
  return {
    code: "INTERNAL_ERROR",
    message: "操作失败，请检查配置或重试",
  };
}
