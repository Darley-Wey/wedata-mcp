# We分析实时日志 MCP

独立本地 MCP 服务（TypeScript + MCP SDK v2），通过纯 HTTP 调用 We分析（WeData）的小程序实时日志接口，使用独立会话和 CookieJar。支持微信公众平台扫码登录与桌面微信快捷登录，无需浏览器、CDP 或微信开发者工具。

## 启动与构建

需要 Node.js 22 或更高版本。

```sh
cd /Users/darley/Projects/wedata-mcp
npm install
npm run build
npm start
```

开发模式可直接运行：

```sh
npm run dev
```

服务自动读取项目根目录的 `.env`（进程环境变量优先）。可复制 [.env.example](.env.example) 配置会话文件路径与可选密码：

- `WEDATA_SESSION_FILE`：We分析会话保存路径（权限 `0600`，公众号阶段会话保存在同路径 `.mp` 文件，权限同样为 `0600`）。未设置时会话仅存于内存，重启后需重新登录。
- `WEDATA_PASSWORD`：可选。当公众平台在登录选号后要求账号密码验证（`need_check_pwd`）时自动提交 MD5 摘要（直接对密码原文前 16 位做 MD5，不写入会话文件、日志或 MCP 返回值）。未配置且官网要求密码时，会直接返回 `PASSWORD_REQUIRED` 错误提示配置后重试。
- `WEDATA_USERNAME`：可选。仅用于限定可使用 `WEDATA_PASSWORD` 的小程序 `username`；登录时不会依据该变量自动选号。

服务使用 stdio 传输（兼容 MCP 2026 与 2025 协议），标准输出仅承载 MCP 协议消息。

## 登录流程

扫码登录与桌面微信快捷登录均统一由公众号登录服务驱动，共享 `wedata_login_poll` 和 `wedata_login_select_account`：

### 1. 微信扫码登录

1. 调用 `wedata_login_start` 获取公众平台二维码（返回图片及 `structuredContent`）。如已知目标小程序 `username`，可传入 `{"username":"gh_cda845019454"}`。
2. 用户用微信扫码并在手机上确认后，调用 `wedata_login_poll` 检查进度。若预选 `username` 匹配本次授权的 `wxa_list.list` 列表，会自动选中并继续完成鉴权。
3. 若返回 `status: "choose_account"`，从 `accounts` 读取可选小程序列表（仅包含小程序 `wxa_list.list`），调用 `wedata_login_select_account` 传入对应 `username`。
4. 继续轮询 `wedata_login_poll` 至 `authenticated: true`（期间失败或取消不会覆盖现有已登录会话）。若返回 `expired` 或 `rejected`，重新调用 `wedata_login_start` 即可。

### 2. 桌面微信快捷登录（纯 HTTP）

1. 调用 `wedata_desktop_login_start`（可选传入 `username`）与本机桌面微信通信发起快捷登录。
2. 随后使用 `wedata_login_poll` 轮询进度；如返回 `choose_account`，同样调用 `wedata_login_select_account` 选择小程序，再轮询至 `authenticated: true`。
3. 只有显式传入 `username` 且与本地 `.mp` 检查点记录一致时，才会尝试恢复公众号阶段会话；扫码模式始终发起新的微信授权。

## 接入 MCP 客户端

JSON 配置见 [mcp-config.example.json](mcp-config.example.json)，构建后指向 `dist/index.js`：

```json
{
  "mcpServers": {
    "wedata": {
      "command": "/Users/darley/.nvm/versions/node/v22.19.0/bin/node",
      "args": ["/Users/darley/Projects/wedata-mcp/dist/index.js"],
      "env": {
        "WEDATA_SESSION_FILE": "/Users/darley/Projects/wedata-mcp/.local/session.json"
      }
    }
  }
}
```

Codex 的 TOML 配置对应为：

```toml
[mcp_servers.wedata]
command = "/Users/darley/.nvm/versions/node/v22.19.0/bin/node"
args = ["/Users/darley/Projects/wedata-mcp/dist/index.js"]

[mcp_servers.wedata.env]
WEDATA_SESSION_FILE = "/Users/darley/Projects/wedata-mcp/.local/session.json"
```

## 工具（共 8 个）

所有工具均声明了 Zod v4 `inputSchema`、`outputSchema` 与 MCP `annotations`，并返回结构化 `structuredContent`（`wedata_login_start` 同时返回图片和提示文本）。

| 工具 | 用途 |
| --- | --- |
| `wedata_login_start` | 获取公众平台的微信 OAuth 登录二维码，可预选 `username` |
| `wedata_desktop_login_start` | 发起纯 HTTP 桌面微信快捷登录，可预选 `username` |
| `wedata_login_poll` | 统一检查扫码或桌面快捷登录进度，列出本次可选小程序或返回鉴权结果 |
| `wedata_login_select_account` | 从 `choose_account` 返回的小程序列表中按 `username` 选择账号继续登录 |
| `wedata_auth_status` | 查询会话是否有效、当前小程序（`current_account`）和可切换账号（`switchable_accounts`） |
| `wedata_select_account` | 通过 `switchable_accounts` 中的 `appid` 切换已登录的 We分析会话 |
| `wedata_logout` | 清除本地登录会话及会话文件（含 `.mp` 检查点文件） |
| `wedata_search_logs` | 查询小程序实时日志，自动解码 Base64 消息并读取远程分片 |

`wedata_auth_status` 返回 `authenticated: true` 时，`current_account` 为当前查询日志的小程序（包含 `appid`、`username` 和 `name`），`switchable_accounts` 对应 We分析网页切换菜单（可能为空）。会话过期时返回 `{ authenticated: false, status: "login_required" }`。

日志查询示例：

```json
{
  "start_time": "2026-11-15T00:00:00+08:00",
  "end_time": "2026-11-15T23:00:00+08:00",
  "level": 8,
  "platform": 2,
  "page_url": "pages/list/list",
  "max_records": 100
}
```

`start_time` 和 `end_time` 必填，接受 Unix 秒或带时区的 ISO 时间（北京时间使用 `+08:00`）。`level`：0 全部、1 Debug、2 Info 及以上、4 Warn 及以上、8 Error 及以上；`platform`：0 全部、1 Android、2 iOS；`max_records` 默认 100，范围 1–1000。

## 扩展新 WeData API

项目按“传输层 + 领域 API + 工具模块 + 运行时装配”分层，新增 We分析接口只需三步：

1. **新增领域 API**：在 `src/api/<domain>/` 下创建 `types.ts`、`api.ts`（注入 `WeDataTransport` 调用 `requestJson` / `requestBinary`），并在 `src/api/index.ts` 的 `WeDataApis` 与 `createWeDataApis` 中挂载。
2. **新增 MCP 工具模块**：在 `src/mcp/tools/<domain>.tools.ts` 中导出 `ToolModule`，使用 `registerJsonTool`（或 `registerCustomTool`）声明 `inputSchema`、`outputSchema` 与 `annotations`，并委托给 `runtime.apis.<domain>`。
3. **注册模块**：将新 `ToolModule` 加入 `src/mcp/tools/index.ts` 的 `BUILTIN_TOOL_MODULES` 数组（`createServer` 为纯工厂，会自动为每个连接注册全部模块）。

## 验证

```sh
npm run typecheck
npm run build
npm test
npm run verify
```

- `npm run typecheck`：运行 TypeScript 7 全量类型检查（覆盖 `src/`、`test/`、`scripts/`）。
- `npm run build`：编译 TypeScript 到 `dist/`。
- `npm test`：运行环境变量、URL 安全、传输与编解码、账号状态、扫码与桌面登录、实时日志解码与分片、以及 MCP 2026/2025 双协议与工具测试。
- `npm run verify`：使用 `@modelcontextprotocol/client` 通过 stdio 启动 `dist/index.js`，验证 8 个工具、`wedata_auth_status` 及最近 24 小时的实时日志查询。
