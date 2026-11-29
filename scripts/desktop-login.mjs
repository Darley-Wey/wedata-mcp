import path from "node:path";
import { fileURLToPath } from "node:url";
import { WeDataClient } from "../src/client.mjs";
import { DesktopLogin } from "../src/desktop-login.mjs";
import { MpLogin } from "../src/native-login.mjs";
import { loadProjectEnv } from "../src/env.mjs";
import { waitForLogin } from "./login-progress.mjs";

loadProjectEnv();
const root = fileURLToPath(new URL("../", import.meta.url));
const client = new WeDataClient({
  sessionFile: path.resolve(
    process.env.WEDATA_SESSION_FILE || path.join(root, ".local/session.json"),
  ),
});
await client.load();
const argumentsList = process.argv.slice(2);
const username = argumentsList.find((arg) => !arg.startsWith("--"));
const desktop = argumentsList.includes("--browser")
  ? new DesktopLogin(client)
  : new MpLogin(client, {
      trace: process.env.WEDATA_LOGIN_DEBUG
        ? (event, details) => console.log(JSON.stringify({ event, ...details }))
        : undefined,
    });
try {
  await desktop.start({ username });
  await waitForLogin(desktop);
  console.log("桌面微信快捷登录和 We分析鉴权成功，会话已保存。");
} catch (error) {
  console.error(`快捷登录失败：${error.code ?? "DESKTOP_LOGIN_FAILED"}`);
  process.exitCode = 1;
} finally {
  desktop.cancel();
}
