import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from "@modelcontextprotocol/ext-apps";

interface ContentBlock {
  type: string;
  data?: string;
  mimeType?: string;
  text?: string;
}

interface ToolResultLike {
  isError?: boolean;
  content?: ContentBlock[];
  structuredContent?: Record<string, unknown>;
}

interface MiniProgramAccount {
  username: string;
  name: string;
  type: "mini_program";
}

interface CurrentAccount {
  appid: string | null;
  username: string | null;
  name: string;
}

interface LoginState {
  mode: "qr" | "desktop";
  status:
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
  authenticated: boolean;
  selected_username?: string;
  current_account?: CurrentAccount;
  accounts?: MiniProgramAccount[];
  message?: string;
}

const POLL_INTERVAL_MS = 2000;

const qrWrap = document.getElementById("qr-wrap") as HTMLElement;
const qrCanvas = document.getElementById("qr-canvas") as HTMLCanvasElement;
const badgeEl = document.getElementById("status-badge") as HTMLElement;
const descEl = document.getElementById("status-desc") as HTMLElement;
const accountsWrap = document.getElementById("accounts-wrap") as HTMLElement;
const accountsList = document.getElementById("accounts-list") as HTMLElement;
const accountCard = document.getElementById("account-card") as HTMLElement;
const accountName = document.getElementById("account-name") as HTMLElement;
const accountMeta = document.getElementById("account-meta") as HTMLElement;
const actionsWrap = document.getElementById("actions-wrap") as HTMLElement;
const refreshBtn = document.getElementById("refresh-btn") as HTMLButtonElement;

const app = new App({ name: "WeData QR Login", version: "1.0.0" }, {});

let pollTimer: number | null = null;
let polling = false;
let lastUsername: string | undefined;

function base64ToBytes(base64: string): Uint8Array {
  const clean = base64.replace(/\s+/g, "");
  const binary = window.atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function stopPolling(): void {
  if (pollTimer !== null) {
    window.clearTimeout(pollTimer);
    pollTimer = null;
  }
}

function setBadge(
  text: string,
  tone: "info" | "success" | "warning" | "danger",
): void {
  badgeEl.textContent = text;
  badgeEl.dataset.tone = tone;
}

async function showQrImage(result: ToolResultLike): Promise<boolean> {
  const imgBlock = result.content?.find(
    (block) => block.type === "image" && typeof block.data === "string",
  );
  if (!imgBlock?.data) return false;
  const mime = imgBlock.mimeType || "image/png";
  const rawData = imgBlock.data;
  const base64 = rawData.startsWith("data:")
    ? rawData.slice(rawData.indexOf(",") + 1)
    : rawData;

  try {
    const bytes = base64ToBytes(base64);
    const blob = new Blob([bytes.buffer as ArrayBuffer], { type: mime });
    const bitmap = await createImageBitmap(blob);
    qrCanvas.width = bitmap.width;
    qrCanvas.height = bitmap.height;
    const ctx = qrCanvas.getContext("2d");
    if (!ctx) {
      bitmap.close();
      return false;
    }
    ctx.clearRect(0, 0, qrCanvas.width, qrCanvas.height);
    ctx.drawImage(bitmap, 0, 0);
    bitmap.close();
    qrWrap.hidden = false;
    return true;
  } catch {
    return false;
  }
}

function parseErrorMessage(result: ToolResultLike): string {
  const textBlock = result.content?.find(
    (block) => block.type === "text" && typeof block.text === "string",
  );
  if (!textBlock?.text) return "操作失败，请重试";
  try {
    const parsed = JSON.parse(textBlock.text) as { message?: string };
    return parsed.message || textBlock.text;
  } catch {
    return textBlock.text;
  }
}

function renderAccounts(accounts: MiniProgramAccount[]): void {
  accountsList.replaceChildren();
  for (const acc of accounts) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "account-btn";
    const nameSpan = document.createElement("span");
    nameSpan.className = "account-btn-name";
    nameSpan.textContent = acc.name;
    const idSpan = document.createElement("span");
    idSpan.className = "account-btn-id";
    idSpan.textContent = acc.username;
    btn.append(nameSpan, idSpan);
    btn.addEventListener("click", () => {
      void selectAccount(acc.username);
    });
    accountsList.append(btn);
  }
  accountsWrap.hidden = accounts.length === 0;
}

function renderState(state: LoginState): void {
  accountsWrap.hidden = true;
  accountCard.hidden = true;
  actionsWrap.hidden = true;

  switch (state.status) {
    case "starting":
    case "waiting":
      setBadge("等待扫码", "info");
      descEl.textContent = "请使用微信扫描上方二维码并在手机上确认登录";
      schedulePoll();
      break;
    case "scanned":
    case "waiting_confirmation":
      setBadge("已扫码", "warning");
      descEl.textContent = "请在手机微信上点击「确认登录」";
      schedulePoll();
      break;
    case "logging_in":
      qrWrap.hidden = true;
      setBadge("登录中", "info");
      descEl.textContent = state.selected_username
        ? `正在登录小程序 (${state.selected_username})…`
        : "正在完成 We分析 鉴权…";
      schedulePoll();
      break;
    case "choose_account":
      stopPolling();
      qrWrap.hidden = true;
      setBadge("选择小程序", "info");
      descEl.textContent = "请选择要登录的小程序账号";
      renderAccounts(state.accounts ?? []);
      break;
    case "authenticated": {
      stopPolling();
      qrWrap.hidden = true;
      setBadge("登录成功", "success");
      descEl.textContent = "We分析会话已保存，现在可以继续查询日志与报表。";
      if (state.current_account) {
        accountName.textContent = state.current_account.name;
        const metaParts = [
          state.current_account.appid,
          state.current_account.username,
        ].filter(Boolean);
        accountMeta.textContent = metaParts.join(" · ");
        accountCard.hidden = false;
      }
      break;
    }
    case "expired":
      stopPolling();
      qrWrap.hidden = true;
      setBadge("二维码已过期", "warning");
      descEl.textContent = state.message || "二维码已失效，请重新获取";
      actionsWrap.hidden = false;
      break;
    case "rejected":
      stopPolling();
      qrWrap.hidden = true;
      setBadge("已取消登录", "warning");
      descEl.textContent = state.message || "已在手机端取消授权，可重新扫码";
      actionsWrap.hidden = false;
      break;
    case "failed":
    case "idle":
    default:
      stopPolling();
      qrWrap.hidden = true;
      setBadge("登录失败", "danger");
      descEl.textContent = state.message || "扫码登录失败，请重新获取二维码";
      actionsWrap.hidden = false;
      break;
  }
}

function schedulePoll(): void {
  stopPolling();
  pollTimer = window.setTimeout(() => {
    void pollOnce();
  }, POLL_INTERVAL_MS);
}

async function pollOnce(): Promise<void> {
  if (polling) return;
  polling = true;
  try {
    const result = (await app.callServerTool({
      name: "wedata_login_poll",
      arguments: {},
    })) as ToolResultLike;
    if (result.isError) {
      stopPolling();
      setBadge("轮询失败", "danger");
      descEl.textContent = parseErrorMessage(result);
      actionsWrap.hidden = false;
      return;
    }
    const state = result.structuredContent as LoginState | undefined;
    if (state) {
      renderState(state);
    }
  } catch (err) {
    stopPolling();
    setBadge("连接中断", "danger");
    descEl.textContent =
      err instanceof Error ? err.message : "检查登录状态失败，请重试";
    actionsWrap.hidden = false;
  } finally {
    polling = false;
  }
}

async function selectAccount(username: string): Promise<void> {
  stopPolling();
  accountsWrap.hidden = true;
  setBadge("登录中", "info");
  descEl.textContent = `正在切换到 ${username}…`;
  try {
    const result = (await app.callServerTool({
      name: "wedata_login_select_account",
      arguments: { username },
    })) as ToolResultLike;
    if (result.isError) {
      setBadge("选择失败", "danger");
      descEl.textContent = parseErrorMessage(result);
      actionsWrap.hidden = false;
      return;
    }
    const state = result.structuredContent as LoginState | undefined;
    if (state) {
      renderState(state);
    } else {
      schedulePoll();
    }
  } catch (err) {
    setBadge("选择失败", "danger");
    descEl.textContent =
      err instanceof Error ? err.message : "选择小程序失败，请重试";
    actionsWrap.hidden = false;
  }
}

async function refreshQr(): Promise<void> {
  stopPolling();
  refreshBtn.disabled = true;
  actionsWrap.hidden = true;
  accountsWrap.hidden = true;
  accountCard.hidden = true;
  setBadge("获取中", "info");
  descEl.textContent = "正在获取新的微信登录二维码…";
  try {
    const result = (await app.callServerTool({
      name: "wedata_login_start",
      arguments: lastUsername ? { username: lastUsername } : {},
    })) as ToolResultLike;
    await handleQrToolResult(result);
  } catch (err) {
    setBadge("获取失败", "danger");
    descEl.textContent =
      err instanceof Error ? err.message : "获取二维码失败，请重试";
    actionsWrap.hidden = false;
  } finally {
    refreshBtn.disabled = false;
  }
}

async function handleQrToolResult(result: ToolResultLike): Promise<void> {
  if (result.isError) {
    stopPolling();
    qrWrap.hidden = true;
    setBadge("获取失败", "danger");
    descEl.textContent = parseErrorMessage(result);
    actionsWrap.hidden = false;
    return;
  }
  const hasQr = await showQrImage(result);
  if (!hasQr) {
    qrWrap.hidden = true;
    setBadge("无二维码", "warning");
    descEl.textContent = "二维码图片解析失败，请重试";
    actionsWrap.hidden = false;
    return;
  }
  accountsWrap.hidden = true;
  accountCard.hidden = true;
  actionsWrap.hidden = true;
  setBadge("等待扫码", "info");
  descEl.textContent = "请使用微信扫描上方二维码并在手机上确认登录";
  schedulePoll();
}

refreshBtn.addEventListener("click", () => {
  void refreshQr();
});

app.ontoolinput = ({ arguments: args }) => {
  if (args && typeof args === "object" && "username" in args) {
    const u = (args as { username?: unknown }).username;
    lastUsername = typeof u === "string" && u.length > 0 ? u : undefined;
  }
  setBadge("获取中", "info");
  descEl.textContent = "正在获取微信公众平台登录二维码…";
};

app.ontoolresult = (result) => {
  void handleQrToolResult(result as ToolResultLike);
};

app.onhostcontextchanged = (ctx) => {
  if (ctx.theme) applyDocumentTheme(ctx.theme);
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
};

async function init(): Promise<void> {
  await app.connect();
  const ctx = app.getHostContext();
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
}

void init();
