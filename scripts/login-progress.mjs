import { createInterface } from "node:readline/promises";
import { setTimeout as delay } from "node:timers/promises";

export async function waitForLogin(login) {
  const deadline = Date.now() + login.timeout;
  let previous;
  while (Date.now() < deadline) {
    const state = login.poll();
    if (state.authenticated) return;
    if (state.status !== previous) {
      console.log(state.message ?? `登录状态：${state.status}`);
      if (state.password_command) console.log(state.password_command);
    }
    previous = state.status;
    if (["failed", "rejected", "expired"].includes(state.status))
      throw new Error("登录未完成");
    if (state.status === "choose_account") {
      state.accounts.forEach((a, i) =>
        console.log(`${i + 1}. ${a.name} (${a.username})`),
      );
      const terminal = createInterface({
        input: process.stdin,
        output: process.stdout,
      });
      try {
        const selection = (
          await terminal.question("请选择小程序序号或输入 username：", {
            signal: AbortSignal.timeout(Math.max(1, deadline - Date.now())),
          })
        ).trim();
        const account =
          state.accounts.find((a) => a.username === selection) ??
          state.accounts[Number(selection) - 1];
        if (account) await login.select(account.username);
        else console.log("请输入列表中的账号。");
      } finally {
        terminal.close();
      }
    }
    await delay(1000);
  }
  throw new Error("登录超时");
}
