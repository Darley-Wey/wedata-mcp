import net from "node:net";
import { hashPassword } from "../src/password.mjs";

async function secretPrompt() {
  if (!process.stdin.isTTY)
    throw new Error("请在本机终端运行此命令，密码输入需要终端且不会回显。");
  process.stdout.write("公众号账号密码（用于官网验证，不回显）：");
  process.stdin.setRawMode(true);
  process.stdin.resume();
  return new Promise((resolve, reject) => {
    let value = "";
    const finish = (error, result) => {
      process.stdin.removeListener("data", receive);
      process.stdin.setRawMode(false);
      process.stdin.pause();
      process.stdout.write("\n");
      value = "";
      error ? reject(error) : resolve(result);
    };
    const receive = (bytes) => {
      for (const character of bytes.toString("utf8")) {
        if (character === "\u0003" || character === "\u0004")
          return finish(new Error("已取消验证。"));
        if (character === "\r" || character === "\n")
          return finish(null, hashPassword(value));
        if (character === "\u007f" || character === "\b")
          value = value.slice(0, -1);
        else if (character >= " " && value.length < 256) value += character;
      }
    };
    process.stdin.on("data", receive);
  });
}

try {
  if (process.argv.length !== 3)
    throw new Error(
      "缺少本地验证会话地址，请使用 MCP 或登录命令给出的完整命令。",
    );
  let hash = await secretPrompt();
  const result = await new Promise((resolve, reject) => {
    const socket = net.createConnection(process.argv[2]);
    socket.setTimeout(120000, () =>
      socket.destroy(new Error("验证超时，请检查登录会话。")),
    );
    socket.once("connect", () => {
      socket.write(JSON.stringify({ type: "verify_password", hash }) + "\n");
      hash = "";
    });
    let response = "";
    socket.on("data", (bytes) => {
      response += bytes.toString("utf8");
      if (response.includes("\n")) {
        socket.end();
        try {
          resolve(JSON.parse(response.split("\n")[0]));
        } catch {
          reject(new Error("验证响应无效。"));
        }
      }
    });
    socket.once("error", () =>
      reject(new Error("本地验证会话不可用，请重新开始登录。")),
    );
  });
  if (!result.ok) throw new Error(result.message ?? "验证失败。");
  console.log("官网验证完成，We分析登录已继续。");
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
