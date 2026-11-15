import { loadEnvFile } from "node:process";
import { fileURLToPath } from "node:url";

export function loadProjectEnv(
  file = fileURLToPath(new URL("../.env", import.meta.url)),
) {
  try {
    loadEnvFile(file);
  } catch (error) {
    if (error.code !== "ENOENT") throw new Error("无法读取环境变量配置文件");
  }
}
