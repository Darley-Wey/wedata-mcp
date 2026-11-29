import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WeDataClient } from "../src/client.mjs";
import { loadProjectEnv } from "../src/env.mjs";
import { waitForLogin } from "./login-progress.mjs";

loadProjectEnv();
const root = fileURLToPath(new URL("../", import.meta.url));
const sessionFile = path.resolve(
  process.env.WEDATA_SESSION_FILE || path.join(root, ".local/session.json"),
);
const client = new WeDataClient({ sessionFile });
try {
  const image = await client.loginStart({ username: process.argv[2] });
  const extension = {
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/gif": "gif",
    "image/webp": "webp",
  }[image.mimeType];
  const qrPath = path.join(path.dirname(sessionFile), `login-qr.${extension}`);
  await fs.mkdir(path.dirname(qrPath), { recursive: true, mode: 0o700 });
  await fs.writeFile(qrPath, image.data, { mode: 0o600 });
  console.log(`二维码：${qrPath}`);
  console.log("请用微信扫码并在手机上确认登录。");
  await waitForLogin(client.qrLogin);
  console.log("登录成功，We分析会话已保存。");
} catch (error) {
  console.error(
    error.code
      ? `登录失败：${error.code}`
      : "登录未完成，请重新运行 npm run login。",
  );
  process.exitCode = 1;
} finally {
  client.qrLogin?.cancel();
}
