# We分析实时日志 MCP

独立本地 MCP 服务，通过 HTTP 调用 We分析的小程序实时日志接口，使用独立会话和 CookieJar。支持微信扫码登录，以及公众号后台的桌面微信快捷登录。日志查询不需要浏览器、CDP 或微信开发者工具。

## 启动

需要 Node.js 22 或更高版本。

```sh
cd /Users/darley/agent/wedata-mcp
npm ci
npm run login
```

登录命令生成 `.local/login-qr.jpg`，用微信扫码，在手机上选择小程序账号并确认。登录成功后独立会话保存到 `.local/session.json`，文件权限为 `0600`。`.local/` 已加入 `.gitignore`。这个命令为方便后续 MCP 进程使用，会保留本地会话；可以用 `WEDATA_SESSION_FILE` 指定其他文件位置。

直接通过 MCP 登录时：调用 `wedata_login_start` 获取二维码，扫码后调用 `wedata_login_poll`，直到返回 `authenticated: true`。两次轮询至少间隔 1 秒。

### 桌面微信快捷登录

账号密码可通过环境变量配置。MCP 服务和登录命令会自动读取项目根目录的 `.env`，已有的进程环境变量优先。先复制 [.env.example](.env.example) 为 `.env` 并填写：

```dotenv
WEDATA_USERNAME=gh_cda845019454
WEDATA_PASSWORD="填写对应账号的官网密码"
WEDATA_SESSION_FILE=/Users/darley/agent/wedata-mcp/.local/session.json
```

`WEDATA_USERNAME` 是登录账号列表中的 `username`（如 `gh_…`），用于自动选择账号；显式传入的 CLI 账号或 MCP `username` 参数优先。`WEDATA_PASSWORD` 在纯 HTTP 模式下用于官网要求的密码验证，未配置或为空时继续使用本机终端验证。配置后运行 `npm run login:desktop` 即可，桌面微信的登录确认仍需完成。密码按官网规则处理，保留空格、不裁剪空白；不会写入会话缓存、日志或 MCP 工具参数。`.env` 已加入 `.gitignore`。

默认使用纯 HTTP：和本机桌面微信通信，完成两次不同回调的登录检查，使用第二次票据发起授权；在微信确认后，获取公众号账号列表并登录所选小程序。随后访问官方的数据登录入口，获取并验证 We分析会话，再替换 MCP 当前会话。整个过程不启动浏览器。失败或取消会保留当前 We分析会话。

```sh
npm run login:desktop
```

有多个小程序时，在终端选择账号。也可以预选账号，减少一次选择：

```sh
npm run login:desktop -- gh_cda845019454
```

MCP 客户端调用 `wedata_desktop_login_start`，`mode` 默认为 `native`，可传可选的 `username` 预选账号。随后调用 `wedata_desktop_login_poll` 检查进度；返回 `choose_account` 时，通过 `wedata_desktop_login_select_account` 传入列表中的 `username`。仅有一个小程序时自动选择。这里的 `username` 是公众号后台的账号标识，和 `wedata_select_account` 使用的 `appid` 不同。

未配置 `WEDATA_PASSWORD` 时，若官网要求账号密码验证，进度会返回 `password_required` 和 `password_command`。在本机另一个终端运行该命令，输入既有的公众号账号密码，输入不回显。辅助命令按官方规则在内存中计算密码摘要，通过权限为 `0600` 的临时本地 Unix socket 交给当前登录会话，再提交官网的 `oauthcheckpwd` 接口。密码及其摘要不会写入会话文件、日志或 MCP 工具参数。验证后继续完成数据鉴权；若官网要求验证码、设置密码或邮箱，使用下述浏览器备用方式完成官方验证。

公众号已经成功登录的阶段会话保存在 `WEDATA_SESSION_FILE` 后缀 `.mp` 文件中，权限为 `0600`。同一账号后续登录可先恢复该会话，继续数据鉴权，减少重复授权和密码验证。未设置会话文件时不持久化此阶段。退出登录或开始新的扫码登录会清除阶段会话。首次纯 HTTP 授权需要 Node.js 服务所在电脑登录桌面微信，桌面确认最多等待 3 分钟，完整新登录流程最多等待 5 分钟。

### 浏览器备用登录

```sh
npm run login:desktop -- --browser gh_cda845019454
```

MCP 调用 `wedata_desktop_login_start` 时传 `mode: "browser"`。此方式打开独立临时 Edge 窗口，按官方网页流程完成快捷登录和额外验证，随后自动进入数据入口并获取 We分析会话。登录完成后关闭临时浏览器；日志查询仍直接走 HTTP。

默认使用已安装的 Microsoft Edge，也可通过 `WEDATA_BROWSER_CHANNEL=chrome` 使用已安装的 Chrome。若浏览器询问本地网络访问，请按需允许官方页面连接桌面微信。浏览器方式使用临时上下文，不读取个人浏览器配置或 Cookie，不关闭用户原有的浏览器窗口。

```sh
WEDATA_SESSION_FILE=/Users/darley/agent/wedata-mcp/.local/session.json npm start
```

服务使用 stdio 传输，标准输出只承载 MCP 协议消息。未设置 `WEDATA_SESSION_FILE` 时会话仅在内存中，重启后需要重新扫码。会话过期会返回 `AUTH_REQUIRED`，可重新登录。这里使用 We分析网站的会话鉴权，不能用小程序 AppSecret/access_token 替代。

## 接入 MCP 客户端

JSON 配置见 [mcp-config.example.json](mcp-config.example.json)。客户端需要配置可执行的 Node 绝对路径及本项目路径。

Codex 的 TOML 配置对应为：

```toml
[mcp_servers.wedata]
command = "/Users/darley/.nvm/versions/node/v22.19.0/bin/node"
args = ["/Users/darley/agent/wedata-mcp/src/server.mjs"]

[mcp_servers.wedata.env]
WEDATA_SESSION_FILE = "/Users/darley/agent/wedata-mcp/.local/session.json"
```

## 工具

| 工具 | 用途 |
| --- | --- |
| `wedata_desktop_login_start` | 发起桌面微信快捷登录，默认 `mode: native`，可预选 `username` |
| `wedata_desktop_login_poll` | 检查快捷登录、账号选择及数据入口鉴权进度 |
| `wedata_desktop_login_select_account` | 通过本次账号列表的 `username` 选择账号 |
| `wedata_login_start` | 创建独立登录二维码，替换本服务自己的会话 |
| `wedata_login_poll` | 检查扫码状态，确认后取得登录票据 |
| `wedata_auth_status` | 检查会话，列出可登录账号 |
| `wedata_select_account` | 通过账号列表中的 `appid` 切换本服务账号 |
| `wedata_search_logs` | 查询日志，解码 Base64 消息并读取远程分片 |
| `wedata_logout` | 清除本服务会话及指定的本地会话文件 |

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

`start_time` 和 `end_time` 必填，接受 Unix 秒或带时区的 ISO 时间。北京时间使用 `+08:00`。筛选字段 `openid`、`page_url`、`filter_msg`、`trace_id`、`library_version` 和 `client_version` 均可省略。

`level`：0 全部、1 Debug、2 Info及以上、4 Warn及以上、8 Error及以上。`platform`：0 全部、1 Android、2 iOS。

返回包含 `aggregate_count`、`raw_log_count`、`returned_count`、`truncated` 和 `records`。每条聚合记录包含原始索引字段以及 `messages`，消息内含 Unix 秒时间戳、文本、等级。`max_records` 默认 100，范围 1–1000；保留接口原本的 1000 条查询上限。`truncated: true` 表示本次返回没有包含全部匹配记录，可以缩小查询时间或增加 `max_records`。查询时间范围和账户权限由微信服务端决定。

## 接口实现

登录流程来自当前网站的 `login.42bf70b7.js`：

1. `GET /mp2/cgi/login/getuuid`
2. `GET /mp2/cgi/login/getqrcode`
3. `GET /mp2/cgi/login/askResult`
4. 手机确认后：`GET /mp2/cgi/login/getticket`
5. `GET /mp2/cgi/login/getLoginList`

查询通过 `POST /mp2/cgi/realtimelog/mini/search`，直接发送页面同样的参数。请求和响应使用腾讯发布的 `chaos-crypto.js` 编解码；它在独立 JavaScript 上下文中执行，不提供文件、进程、浏览器或网络 API，内存缓存 5 小时后重新加载。账号切换使用 `/login/changeLoginAccount`。网络失败不会将 Axios 的 Cookie 和请求体返回给 MCP 客户端。

纯 HTTP 快捷登录使用 `https://localhost.weixin.qq.com` 的官方桌面通信端口，保留 HTTPS 证书验证，并固定连接到本机回环地址。两次 `check-login` 的回调分别是 `https://mp.weixin.qq.com` 和 `https://mp.weixin.qq.com/cgi-bin/mpfastlogin`，后者携带字符串 `state: "undefined"`。授权后通过 `/cgi-bin/oauthlogin`、`/cgi-bin/bizlogin` 完成账号选择和登录。新版前端渲染的 `/wxamp/index/index` 主页使用 `/wxamp/wedata/login?token=…&source=2` 执行数据鉴权跳转。

这是网站内部接口，协议更新时需要同步调整登录或编码模块。

## 验证

```sh
npm test
npm run verify
```

`npm test` 检查参数、时区、分片、日志解码、鉴权错误、会话保存、工具 Schema、MCP 调用，以及快捷登录的账号选择、Cookie 迁移、会话验证和取消。`npm run verify` 使用真正的 stdio MCP 客户端，读取独立会话并查询最近 24 小时的日志，仅打印数量和解码统计。
