import { createHash } from "node:crypto";

// Match the website's md5(password.substr(0, 16)) without trimming the password.
export function hashPassword(password: string): string {
  return createHash("md5").update(password.slice(0, 16), "utf8").digest("hex");
}
