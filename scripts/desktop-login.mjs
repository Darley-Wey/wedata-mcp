import path from "node:path";
import { fileURLToPath } from "node:url";
import { WeDataClient } from "../src/client.mjs";
import { DesktopLogin } from "../src/desktop-login.mjs";
import { NativeDesktopLogin } from "../src/native-login.mjs";
import { loadProjectEnv } from "../src/env.mjs";
import { createInterface } from "node:readline/promises";

loadProjectEnv();
const root = fileURLToPath(new URL("../", import.meta.url));
const client = new WeDataClient({
  sessionFile: path.resolve(
    process.env.WEDATA_SESSION_FILE || path.join(root, ".local/session.json"),
  ),
});
await client.load();
const argumentsList = process.argv.slice(2);
const username =
  argumentsList.find((arg) => !arg.startsWith("--")) ??
  (process.env.WEDATA_USERNAME?.trim() || undefined);
const desktop = argumentsList.includes("--browser")
  ? new DesktopLogin(client)
  : new NativeDesktopLogin(client, {
      trace: process.env.WEDATA_LOGIN_DEBUG
        ? (event, details) => console.log(JSON.stringify({ event, ...details }))
        : undefined,
    });
let terminal;
try {
  const result = await desktop.start({ username });
  console.log(result.message ?? result.status);
  const deadline = Date.now() + desktop.timeout;
  let previous = "";
  let previousPasswordCommand = "";
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    const state = desktop.poll();
    if (state.status !== previous) console.log(`快捷登录状态：${state.status}`);
    previous = state.status;
    if (
      state.status === "password_required" &&
      state.password_command !== previousPasswordCommand
    ) {
      console.log("官网要求密码验证，请在另一个本机终端运行：");
      console.log(state.password_command);
      previousPasswordCommand = state.password_command;
    }
    if (state.authenticated) {
      console.log("桌面微信快捷登录和 We分析鉴权成功，会话已保存。");
      break;
    }
    if (state.status === "choose_account") {
      if (!username) {
        console.log(JSON.stringify(state.accounts));
        terminal ??= createInterface({
          input: process.stdin,
          output: process.stdout,
        });
        const selection = await terminal.question(
          "请选择账号序号（从 1 开始）或输入 username：",
          { signal: AbortSignal.timeout(Math.max(1, deadline - Date.now())) },
        );
        const account =
          state.accounts[Number(selection) - 1] ??
          state.accounts.find(
            (account) => account.username === selection.trim(),
          );
        if (!account) throw new Error("invalid account");
        await desktop.select(account.username);
      } else {
        await desktop.select(username);
      }
    }
  }
  if (previous !== "authenticated" && !process.exitCode)
    throw new Error("timeout");
} catch (error) {
  console.error(`快捷登录失败：${error.code ?? "DESKTOP_LOGIN_FAILED"}`);
  desktop.cancel();
  process.exitCode = 1;
} finally {
  terminal?.close();
}
