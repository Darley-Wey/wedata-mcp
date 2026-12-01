import process from "node:process";
import { fileURLToPath } from "node:url";
import { WeDataError } from "./errors.js";

export function loadProjectEnv(
  file: string = fileURLToPath(new URL("../../.env", import.meta.url)),
): void {
  try {
    process.loadEnvFile(file);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code;
    if (code !== "ENOENT") {
      throw new WeDataError("无法读取环境变量配置文件", "SESSION_FILE_ERROR");
    }
  }
}
