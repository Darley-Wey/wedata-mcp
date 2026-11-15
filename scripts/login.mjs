import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WeDataClient } from "../src/client.mjs";
import { loadProjectEnv } from "../src/env.mjs";

loadProjectEnv();
const root = fileURLToPath(new URL("../", import.meta.url));
const sessionFile = path.resolve(
  process.env.WEDATA_SESSION_FILE || path.join(root, ".local/session.json"),
);
const client = new WeDataClient({ sessionFile });
try {
  const image = await client.loginStart();
  const extension = {
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/gif": "gif",
    "image/webp": "webp",
  }[image.mimeType];
  const qrPath = path.join(path.dirname(sessionFile), `login-qr.${extension}`);
  await fs.writeFile(qrPath, image.data, { mode: 0o600 });
  console.log(`二维码：${qrPath}`);
  console.log("请用微信扫码，在手机上选择小程序账号并确认，最长等待 5 分钟。");
  const deadline = Date.now() + 5 * 60 * 1000;
  let previous = "";
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const result = await client.loginPoll();
    if (result.status !== previous) console.log(`扫码状态：${result.status}`);
    previous = result.status;
    if (result.authenticated) {
      console.log("独立登录成功，会话已保存。可启动 MCP 服务。");
      process.exitCode = 0;
      break;
    }
    if (["expired", "rejected", "failed"].includes(result.status))
      throw new Error("登录未完成");
  }
  if (previous !== "authenticated") throw new Error("登录超时");
} catch (error) {
  console.error(
    error.code
      ? `登录失败：${error.code}`
      : "登录未完成，请重新运行 npm run login。",
  );
  process.exitCode = 1;
}
