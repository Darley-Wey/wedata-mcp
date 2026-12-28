# We分析实时日志、JS 错误与性能报告 MCP

独立本地 MCP 服务（TypeScript + MCP SDK v2），通过纯 HTTP 调用 We分析（WeData）的小程序实时日志、JS 错误与性能报告接口，使用独立会话和 CookieJar。支持微信公众平台扫码登录与桌面微信快捷登录，无需浏览器、CDP 或微信开发者工具。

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

- `WEDATA_SESSION_FILE`：We分析会话保存路径，公众号阶段会话保存在同路径 `.mp` 文件。写入两类文件时，Linux/macOS 使用 `0600`，Windows 通过系统自带的 Windows PowerShell 创建独立 ACL，仅授权当前用户、SYSTEM 和管理员组。未设置时会话仅存于内存，重启后需重新登录。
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

## 工具（共 17 个）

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
| `wedata_performance_report` | 按天数或版本查询线上性能评级、影响和核心指标 |
| `wedata_performance_report_versions` | 列出可评估版本的数字 ID 和发布周期 |
| `wedata_performance_report_detail` | 查询最新性能检测报告或指定日期范围内的报告 |
| `wedata_search_logs` | 查询小程序实时日志，自动解码 Base64 消息并读取远程分片 |
| `wedata_js_error_info` | 查询 JS 错误页的可选版本号列表（小程序/客户端/基础库/多端版本）及搜索能力 |
| `wedata_js_error_trend` | 按天或按小时查询 JS 错误整体 PV/UV 趋势 |
| `wedata_js_error_list` | 分页查询聚合后的 JS 错误列表，返回 `errorMsgMd5` 与 `errorStackMd5` |
| `wedata_js_error_detail_trend` | 按 `errorMsgMd5` 与 `errorStackMd5` 查询单条 JS 错误的 PV/UV 趋势 |
| `wedata_js_error_detail_pie` | 按指定维度（系统/客户端版本/基础库版本/机型/多端基础库版本）查询单条 JS 错误分布 |
| `wedata_js_error_detail_table` | 分页查询单条 JS 错误的上报明细记录（支持 OpenID、关键词、版本、系统过滤） |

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

### 线上性能报告

`wedata_performance_report` 默认传入 `{}` 查询最近 7 天。传入 `{"days":30}` 可指定天数。官网提供 1、7、30、60 天，其他正整数可能没有数据。

按版本查询时，先用 `wedata_performance_report_versions` 传入 `{}`，根据版本名和发布周期选择 `v`，再调用 `wedata_performance_report`，例如 `{"version":269}`。同一版本名可能对应多个 ID。`version` 与 `days` 不能同时使用。

### 性能检测报告

调用 `wedata_performance_report_detail` 时传入 `{}` 获取最新报告，请求不会附带日期。查询指定范围时需同时提供两个有效日期，起始日期可与结束日期相同。

```json
{
  "start_date": "2026-12-01",
  "end_date": "2026-12-07"
}
```

返回报告列表 `list`、最新任务 `latest` 和最近成功任务 `latestSuccess`。可从 `latest.data.generateTime` 读取报告生成时间。范围内无报告时列表为空，两个任务字段均为 `null`。

### JS 错误列表查询示例：

```json
{
  "start_time": "2026-12-21T00:00:00+08:00",
  "end_time": "2026-12-28T00:00:00+08:00",
  "err_type": 1,
  "limit": 20
}
```

JS 错误工具的 `start_time` 与 `end_time` 支持 Unix 毫秒、Unix 秒（自动转为毫秒）或带时区的 ISO 时间（`start_time <= end_time`）。`err_type`：0 全部、1 业务代码错误、2 基础库错误、3 插件错误；`is_cpf`：0 普通小程序（默认）、1 多端/CPF；`interval`：`day` 或 `hour`；`os_name`：0 全部、1 Android、2 iOS、3 其他；`groupby`：`OsName` / `ClientVersion` / `sdkVersion` / `DeviceModel` / `cpfSdkVersion`。

## 扩展新 WeData API

项目按“传输层 + 领域 API + 工具模块 + 运行时装配”分层，新增 We分析接口只需三步：

1. **新增领域 API**：在 `src/api/<domain>/` 下创建 `types.ts`、`api.ts`（注入 `WeDataTransport` 调用 `requestJson` / `requestBinary`），并在 `src/api/index.ts` 的 `WeDataApis` 与 `createWeDataApis` 中挂载。
2. **新增 MCP 工具模块**：在 `src/mcp/tools/<domain>.tools.ts` 中导出 `ToolModule`，使用 `registerJsonTool`（或 `registerCustomTool`）声明 `inputSchema`、`outputSchema` 与 `annotations`，并委托给 `runtime.apis.<domain>`。
3. **注册模块**：将新 `ToolModule` 加入 `src/mcp/tools/index.ts` 的 `BUILTIN_TOOL_MODULES` 数组（`createServer` 为纯工厂，会自动为每个连接注册全部模块）。

## 使用 MCP Inspector 调试

内置跨平台启动脚本 [scripts/inspect.ts](scripts/inspect.ts)（通过 `npx -y @modelcontextprotocol/inspector` 按需拉起，不引入额外项目依赖），服务启动时自动读取项目根目录的 `.env`（也可通过 `-e KEY=VALUE` 覆盖环境变量）：

### Web UI 交互式调试

```sh
# 自动编译 dist/index.js 并启动 MCP Inspector Web UI
npm run inspect

# 开发模式：直接通过 node --import tsx src/index.ts 启动（无需手动构建）
npm run inspect:dev
```

也支持终端界面（TUI）或指定协议版本：

```sh
npm run inspect -- --tui
npm run inspect -- --web --protocol-era auto
```

### CLI 非交互式调试（`--cli`）

通过 `--` 将 `--cli` 及参数传递给 Inspector（模式参数如 `--cli` 需放在最前面）：

```sh
# 列出全部 17 个工具与 Schema（编译产物模式）
npm run inspect -- --cli --method tools/list

# 调用 wedata_auth_status 检查当前会话状态
npm run inspect -- --cli --method tools/call --tool-name wedata_auth_status

# 开发源码模式直接调试
npm run inspect:dev -- --cli --method tools/list
npm run inspect:dev -- --cli --method tools/call --tool-name wedata_auth_status

# 带参数调用工具（搭配 -s 与 -q 仅输出纯 JSON）
npm run -s inspect:dev -- --cli -q --method tools/call --tool-name wedata_js_error_list --tool-args-json '{"start_time":"2026-12-21T00:00:00+08:00","end_time":"2026-12-28T00:00:00+08:00","limit":10}'
```

> 提示：MCP Inspector 的 `--tool-arg key=value` 会将纯数字样式的值自动解析为 JSON number；传入字符串版本号或日期类字符串参数时请使用 `--tool-args-json`（在 Windows `cmd.exe` 中注意转义双引号，或使用 PowerShell / Git Bash）。

## 验证

```sh
npm run lint
npm run typecheck
npm run build
npm test
npm run check:inspector
npm run verify
```

- `npm run lint`：运行 ESLint Flat Config 类型感知检查（覆盖 `src/`、`test/`、`scripts/`，强制开启 `@typescript-eslint/no-deprecated` 拦截废弃 API）。
- `npm run typecheck`：运行 TypeScript 7 全量类型检查（覆盖 `src/`、`test/`、`scripts/`）。
- `npm run build`：编译 TypeScript 到 `dist/`。
- `npm test`：运行环境变量、URL 安全、传输与编解码、账号状态、扫码与桌面登录、实时日志解码与分片、JS 错误查询与参数校验、以及 MCP 2026/2025 双协议与工具测试。
- `npm run check:inspector`：通过 `@modelcontextprotocol/inspector --cli --strict --format json --method tools/list` 检查 `dist/index.js`，强制要求全部 17 个工具 **0 error、0 warning 且 stderr 为空**。
- `npm run verify`：使用 `@modelcontextprotocol/client` 通过 stdio 启动 `dist/index.js`，验证 17 个工具、`wedata_auth_status`、最近 24 小时的实时日志查询以及最近 7 天的 JS 错误查询。
