import fs from "node:fs/promises";
import path from "node:path";
import { build } from "esbuild";

const ROOT = path.resolve(import.meta.dirname, "..");
const ENTRY = path.join(ROOT, "ui", "qr-login", "app.ts");
const OUTPUT = path.join(ROOT, "src", "mcp", "ui", "qr-login.generated.ts");

const HTML_TEMPLATE = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>WeData 微信扫码登录</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: var(--font-sans, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif);
      background: var(--color-background-primary, #ffffff);
      color: var(--color-text-primary, #1f1f1f);
      padding: 16px;
      line-height: 1.5;
    }
    .card {
      max-width: 340px;
      margin: 0 auto;
      background: var(--color-background-secondary, #f7f8fa);
      border: 1px solid var(--color-border-primary, #e5e7eb);
      border-radius: 12px;
      padding: 20px;
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 14px;
      text-align: center;
    }
    .header {
      width: 100%;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .title {
      font-size: 15px;
      font-weight: 600;
      color: var(--color-text-primary, #1f1f1f);
    }
    .badge {
      font-size: 12px;
      font-weight: 500;
      padding: 2px 10px;
      border-radius: 999px;
      background: var(--color-background-info, #e0f2fe);
      color: var(--color-text-info, #0369a1);
      white-space: nowrap;
    }
    .badge[data-tone="success"] {
      background: var(--color-background-success, #dcfce7);
      color: var(--color-text-success, #15803d);
    }
    .badge[data-tone="warning"] {
      background: var(--color-background-warning, #fef3c7);
      color: var(--color-text-warning, #b45309);
    }
    .badge[data-tone="danger"] {
      background: var(--color-background-danger, #fee2e2);
      color: var(--color-text-danger, #b91c1c);
    }
    .qr-wrap {
      background: #ffffff;
      padding: 12px;
      border-radius: 10px;
      border: 1px solid var(--color-border-secondary, #e5e7eb);
      display: flex;
      align-items: center;
      justify-content: center;
    }
    .qr-wrap[hidden],
    .accounts-wrap[hidden],
    .account-card[hidden],
    .actions-wrap[hidden] {
      display: none;
    }
    .qr-canvas {
      width: 200px;
      height: 200px;
      display: block;
    }
    .desc {
      font-size: 13px;
      color: var(--color-text-secondary, #52525b);
    }
    .accounts-wrap {
      width: 100%;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .accounts-list {
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .account-btn {
      width: 100%;
      text-align: left;
      padding: 10px 12px;
      border-radius: 8px;
      border: 1px solid var(--color-border-primary, #d4d4d8);
      background: var(--color-background-primary, #ffffff);
      color: var(--color-text-primary, #1f1f1f);
      cursor: pointer;
      display: flex;
      flex-direction: column;
      gap: 2px;
      transition: border-color 0.15s ease, background 0.15s ease;
    }
    .account-btn:hover {
      border-color: var(--color-border-info, #0284c7);
      background: var(--color-background-tertiary, #f4f4f5);
    }
    .account-btn-name {
      font-size: 14px;
      font-weight: 500;
    }
    .account-btn-id {
      font-size: 12px;
      color: var(--color-text-tertiary, #71717a);
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    }
    .account-card {
      width: 100%;
      padding: 12px;
      border-radius: 8px;
      background: var(--color-background-primary, #ffffff);
      border: 1px solid var(--color-border-success, #86efac);
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .account-name {
      font-size: 14px;
      font-weight: 600;
      color: var(--color-text-primary, #1f1f1f);
    }
    .account-meta {
      font-size: 12px;
      color: var(--color-text-secondary, #52525b);
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    }
    .actions-wrap {
      width: 100%;
    }
    .primary-btn {
      width: 100%;
      padding: 9px 14px;
      border-radius: 8px;
      border: none;
      background: var(--color-background-inverse, #18181b);
      color: var(--color-text-inverse, #ffffff);
      font-size: 13px;
      font-weight: 500;
      cursor: pointer;
    }
    .primary-btn:disabled {
      opacity: 0.6;
      cursor: not-allowed;
    }
  </style>
</head>
<body>
  <main class="card">
    <div class="header">
      <div class="title">微信公众平台扫码登录</div>
      <span id="status-badge" class="badge" data-tone="info">准备中</span>
    </div>
    <div id="qr-wrap" class="qr-wrap" hidden>
      <canvas id="qr-canvas" class="qr-canvas" aria-label="微信登录二维码"></canvas>
    </div>
    <p id="status-desc" class="desc">正在获取微信公众平台登录二维码…</p>
    <div id="accounts-wrap" class="accounts-wrap" hidden>
      <div id="accounts-list" class="accounts-list"></div>
    </div>
    <div id="account-card" class="account-card" hidden>
      <div id="account-name" class="account-name"></div>
      <div id="account-meta" class="account-meta"></div>
    </div>
    <div id="actions-wrap" class="actions-wrap" hidden>
      <button id="refresh-btn" class="primary-btn" type="button">重新获取二维码</button>
    </div>
  </main>
  <script>__BUNDLE__</script>
</body>
</html>`;

async function main(): Promise<void> {
  const result = await build({
    entryPoints: [ENTRY],
    bundle: true,
    minify: true,
    write: false,
    format: "iife",
    platform: "browser",
    target: ["es2020"],
  });

  const bundledJs = result.outputFiles[0]?.text;
  if (!bundledJs) {
    throw new Error("esbuild produced no output for QR login UI");
  }

  // Prevent closing </script> inside bundled JS from breaking the HTML tag.
  const safeJs = bundledJs.replace(/<\/script>/gi, "<\\/script>");
  const html = HTML_TEMPLATE.replace("__BUNDLE__", () => safeJs);

  await fs.mkdir(path.dirname(OUTPUT), { recursive: true });
  const content = [
    "// This file is auto-generated by scripts/build-ui.ts. Do not edit directly.",
    `export const QR_LOGIN_APP_HTML = ${JSON.stringify(html)};`,
    "",
  ].join("\n");

  await fs.writeFile(OUTPUT, content, "utf8");
}

await main();
