import fs from "node:fs/promises";
import path from "node:path";
import { CookieJar, type SerializedCookieJar } from "tough-cookie";
import { WeDataError, type WeDataErrorCode } from "./errors.js";

export class JsonFileStore<T> {
  readonly filePath: string | null;
  private readonly readErrorCode: WeDataErrorCode;
  private readonly readErrorMessage: string;

  constructor(
    filePath: string | null,
    readErrorCode: WeDataErrorCode = "SESSION_FILE_ERROR",
    readErrorMessage: string = "无法读取状态文件",
  ) {
    this.filePath = filePath;
    this.readErrorCode = readErrorCode;
    this.readErrorMessage = readErrorMessage;
  }

  async read(): Promise<T | null> {
    if (!this.filePath) return null;
    try {
      const raw = await fs.readFile(this.filePath, "utf8");
      return JSON.parse(raw) as T;
    } catch (error) {
      if ((error as NodeJS.ErrnoException | null)?.code === "ENOENT") {
        return null;
      }
      throw new WeDataError(this.readErrorMessage, this.readErrorCode);
    }
  }

  async write(value: T): Promise<void> {
    if (!this.filePath) return;
    await fs.mkdir(path.dirname(this.filePath), {
      recursive: true,
      mode: 0o700,
    });
    const temporary = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    try {
      await fs.writeFile(temporary, JSON.stringify(value), {
        mode: 0o600,
      });
      await fs.chmod(temporary, 0o600);
      await fs.rename(temporary, this.filePath);
    } catch (error) {
      await fs.rm(temporary, { force: true }).catch(() => {});
      throw error;
    }
  }

  async clear(): Promise<void> {
    if (!this.filePath) return;
    await fs.rm(this.filePath, { force: true });
  }
}

export class CookieJarStore {
  readonly filePath: string | null;
  private readonly store: JsonFileStore<SerializedCookieJar>;

  constructor(filePath: string | null) {
    this.filePath = filePath;
    this.store = new JsonFileStore<SerializedCookieJar>(
      filePath,
      "SESSION_FILE_ERROR",
      "无法读取会话文件",
    );
  }

  async load(): Promise<CookieJar | null> {
    const state = await this.store.read();
    if (!state) return null;
    try {
      return CookieJar.deserializeSync(state);
    } catch {
      throw new WeDataError("无法读取会话文件", "SESSION_FILE_ERROR");
    }
  }

  async save(jar: CookieJar): Promise<void> {
    await this.store.write(await jar.serialize());
  }

  async clear(): Promise<void> {
    await this.store.clear();
  }
}
