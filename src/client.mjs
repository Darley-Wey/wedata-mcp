import axios from "axios";
import { wrapper } from "axios-cookiejar-support";
import { CookieJar } from "tough-cookie";
import fs from "node:fs/promises";
import path from "node:path";
import { WeDataCodec } from "./crypto.mjs";
import { buildQuery, decodeRecords } from "./query.mjs";

export const ORIGIN = "https://wedata.weixin.qq.com";
const BASE = `${ORIGIN}/mp2`;
const STATUSES = {
  0: "waiting",
  1: "confirmed",
  2: "rejected",
  3: "expired",
  4: "scanned",
  5: "failed",
  6: "account_selected",
};

export class WeDataError extends Error {
  constructor(message, code = "UPSTREAM_ERROR") {
    super(message);
    this.code = code;
  }
}

export class WeDataClient {
  constructor({
    sessionFile = null,
    codec = new WeDataCodec(),
    httpFactory = null,
  } = {}) {
    this.sessionFile = sessionFile;
    this.codec = codec;
    this.httpFactory = httpFactory;
    this.queue = Promise.resolve();
    this.reset();
  }

  reset(jar = new CookieJar()) {
    this.jar = jar;
    this.http = this.httpFactory
      ? this.httpFactory(jar)
      : wrapper(
          axios.create({
            jar,
            timeout: 100000,
            maxRedirects: 0,
            headers: {
              "User-Agent": "Mozilla/5.0",
              Accept: "application/json, text/plain, */*",
              Origin: ORIGIN,
            },
            validateStatus: () => true,
          }),
        );
  }

  async load() {
    if (!this.sessionFile) return;
    try {
      const state = JSON.parse(await fs.readFile(this.sessionFile, "utf8"));
      this.reset(CookieJar.deserializeSync(state));
    } catch (error) {
      if (error.code !== "ENOENT")
        throw new WeDataError("无法读取会话文件", "SESSION_FILE_ERROR");
    }
  }

  async save() {
    if (!this.sessionFile) return;
    await fs.mkdir(path.dirname(this.sessionFile), {
      recursive: true,
      mode: 0o700,
    });
    const temporary = `${this.sessionFile}.${process.pid}.tmp`;
    await fs.writeFile(temporary, JSON.stringify(await this.jar.serialize()), {
      mode: 0o600,
    });
    await fs.chmod(temporary, 0o600);
    await fs.rename(temporary, this.sessionFile);
  }

  exclusive(fn) {
    const pending = this.queue.then(fn);
    this.queue = pending.catch(() => {});
    return pending;
  }

  async request(
    endpoint,
    { method = "GET", data, login = false, binary = false } = {},
  ) {
    const url = `${BASE}/cgi${endpoint}`;
    const cookies = await this.jar.getCookies(url);
    const token = cookies.find(
      (cookie) => cookie.key === "s_wedatatoken",
    )?.value;
    let response;
    try {
      const payload = login ? data : await this.codec.encode(data ?? {});
      response = await this.http.request({
        url,
        method,
        headers: {
          Referer: login ? `${BASE}/login` : `${BASE}/realtime-log/mini`,
          ...(token ? { swedatatoken: token } : {}),
        },
        ...(method === "GET" ? { params: payload } : { data: payload ?? {} }),
        responseType: binary ? "arraybuffer" : "json",
      });
    } catch {
      // Axios errors contain the Cookie and request body; never return them to MCP.
      throw new WeDataError("微信接口请求失败或超时", "NETWORK_ERROR");
    }
    await this.save();
    if ([301, 302, 303, 307, 308, 401].includes(response.status))
      throw new WeDataError(
        "未登录或会话已过期，请重新扫码登录",
        "AUTH_REQUIRED",
      );
    if (response.status !== 200 && response.status !== 201)
      throw new WeDataError(`微信接口 HTTP ${response.status}`, "HTTP_ERROR");
    if (binary) {
      const declaredMime = String(response.headers["content-type"] || "").split(
        ";",
      )[0];
      const mime = declaredMime === "image/jpg" ? "image/jpeg" : declaredMime;
      if (!/^image\/(png|jpeg|gif|webp)$/.test(mime))
        throw new WeDataError("登录二维码返回格式异常", "QR_ERROR");
      return { data: Buffer.from(response.data), mimeType: mime };
    }
    let result;
    try {
      result = await this.codec.decode(response.data);
    } catch {
      throw new WeDataError("微信接口响应解码失败", "DECODE_ERROR");
    }
    const ret = result?.base_resp?.ret ?? result?.ret;
    if (ret === 1001)
      throw new WeDataError(
        "未登录或会话已过期，请重新扫码登录",
        "AUTH_REQUIRED",
      );
    if (ret === 1003)
      throw new WeDataError("当前微信账号没有查询权限", "NO_PERMISSION");
    if (ret !== 0)
      throw new WeDataError(
        `微信接口返回错误码 ${Number.isFinite(ret) ? ret : "unknown"}`,
        ret === 543960001 ? "QUERY_EXPIRED" : "UPSTREAM_ERROR",
      );
    return result;
  }

  async loginStart() {
    this.desktop?.cancel();
    this.nativeDesktop?.cancel();
    await this.nativeDesktop?.clearCheckpoint();
    this.reset();
    await this.request("/login/getuuid", { login: true });
    return this.request("/login/getqrcode", {
      login: true,
      binary: true,
      data: { size: 288, time: Date.now() },
    });
  }

  async loginPoll() {
    const response = await this.request("/login/askResult", { login: true });
    const status = response.data?.status;
    if (!(status in STATUSES))
      throw new WeDataError("扫码状态格式已变更", "LOGIN_PROTOCOL_ERROR");
    if (status === 1) {
      await this.request("/login/getticket", { login: true });
      const accounts = await this.listAccounts();
      return { status: "authenticated", authenticated: true, accounts };
    }
    return { status: STATUSES[status], authenticated: false };
  }

  async listAccounts() {
    const response = await this.request("/login/getLoginList");
    return (response.list ?? []).map((account) => ({
      appid: account.appid,
      name: account.nick_name ?? account.nickname ?? account.name ?? "",
      app_service_type: account.appservicetype,
    }));
  }

  async authStatus() {
    try {
      return { authenticated: true, accounts: await this.listAccounts() };
    } catch (error) {
      if (error.code === "AUTH_REQUIRED")
        return { authenticated: false, status: "login_required" };
      throw error;
    }
  }

  async selectAccount(appid) {
    const accounts = await this.listAccounts();
    if (!accounts.some((account) => account.appid === appid))
      throw new WeDataError(
        "appid 不在当前可登录账号列表中",
        "INVALID_ACCOUNT",
      );
    await this.request("/login/changeLoginAccount", {
      method: "POST",
      data: { appid },
    });
    return { authenticated: true, selected_appid: appid };
  }

  async logout() {
    this.desktop?.cancel();
    this.nativeDesktop?.cancel();
    await this.nativeDesktop?.clearCheckpoint();
    this.reset();
    if (this.sessionFile) await fs.rm(this.sessionFile, { force: true });
    return { authenticated: false };
  }

  async search(args) {
    const payload = buildQuery(args);
    const maxRecords = args.max_records ?? 100;
    if (!Number.isInteger(maxRecords) || maxRecords < 1 || maxRecords > 1000)
      throw new WeDataError("max_records 须为 1 至 1000", "INVALID_ARGUMENT");
    let result = await this.request("/realtimelog/mini/search", {
      method: "POST",
      data: payload,
    });
    const first = result;
    const decoded = decodeRecords(result.tmp);
    const records = decoded.records;
    const pieceCount = result.piece_cnt ?? 1;
    let nextPiece = 1;
    while (
      records.length < maxRecords &&
      first.query_id &&
      nextPiece < pieceCount
    ) {
      result = await this.request("/realtimelog/mini/search", {
        method: "POST",
        data: {
          ...payload,
          query_id: first.query_id,
          piece_index: nextPiece++,
        },
      });
      records.push(...decodeRecords(result.tmp, decoded.header).records);
    }
    const returned = records.slice(0, maxRecords);
    return {
      aggregate_count: first.count ?? 0,
      raw_log_count: first.total_cnt ?? 0,
      returned_count: returned.length,
      truncated:
        records.length > maxRecords ||
        nextPiece < pieceCount ||
        (first.count ?? 0) > returned.length,
      records: returned,
    };
  }
}
