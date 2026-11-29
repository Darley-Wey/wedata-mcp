# We分析实时日志 MCP

独立本地 MCP 服务，通过 HTTP 调用 We分析的小程序实时日志接口，使用独立会话和 CookieJar。支持微信扫码登录，以及公众号后台的桌面微信快捷登录。日志查询不需要浏览器、CDP 或微信开发者工具。

## 启动

需要 Node.js 22 或更高版本。

```sh
cd /Users/darley/Projects/wedata-mcp
npm ci
npm run login
```

登录命令会打印二维码图片的路径。已知小程序的 `username` 时，可运行 `npm run login -- gh_cda845019454`。扫码确认后会自动选中匹配的小程序。也可以在终端按序号或 `username` 选择。We分析鉴权通过后，会话默认保存到 `.local/session.json`，权限为 `0600`。可用 `WEDATA_SESSION_FILE` 指定路径。

### 通过 MCP 扫码登录

1. 调用 `wedata_login_start` 获取二维码。如果用户已指定小程序的 `username`，在本次调用中传入，例如 `{"username":"gh_cda845019454"}`。
2. 用户用微信扫码确认后，调用 `wedata_login_poll` 检查进度。预选账号在本次授权列表中时，服务会自动选中并继续登录。
3. 若返回 `choose_account`，从 `accounts` 读取可选小程序。用户已告知名称且能唯一匹配时，Agent 可直接用对应的 `username` 调用 `wedata_login_select_account`。目标缺失或名称有歧义时，再请用户确认。
4. 继续轮询。若返回 `password_required`，按提示完成密码验证。返回 `authenticated: true` 后即可查询日志。若返回 `expired` 或 `rejected`，重新发起扫码即可。

### 桌面微信快捷登录

MCP 服务和登录命令自动读取项目根目录的 `.env`，进程环境变量优先。可复制 [.env.example](.env.example) 配置会话位置和可选的密码。扫码和桌面登录均从本次微信授权的账号列表选择小程序。旧配置中的 `WEDATA_USERNAME` 仅限定 `WEDATA_PASSWORD` 适用的账号。选择其他小程序后，若官网要求密码，可在本机终端输入该账号的密码。

默认使用纯 HTTP：和本机桌面微信通信，完成两次不同回调的登录检查，使用第二次票据发起授权；在微信确认后，获取公众号账号列表并登录所选小程序。随后访问官方的数据登录入口，获取并验证 We分析会话，再替换 MCP 当前会话。整个过程不启动浏览器。失败或取消会保留当前 We分析会话。

```sh
npm run login:desktop
```

桌面登录时可在终端选择小程序，也可以在命令中显式指定账号。

```sh
npm run login:desktop -- gh_cda845019454
```

MCP 客户端调用 `wedata_desktop_login_start`，默认使用 `native` 模式。可以显式传入 `username`。省略时，通过 `wedata_desktop_login_poll` 获取 `choose_account` 列表，再调用 `wedata_login_select_account`。原有的 `wedata_desktop_login_select_account` 也可以用于桌面登录。

未配置 `WEDATA_PASSWORD` 时，若官网要求账号密码验证，进度会返回 `password_required` 和 `password_command`。在本机另一个终端运行该命令，输入既有的公众号账号密码，输入不回显。辅助命令按官方规则在内存中计算密码摘要，通过权限为 `0600` 的临时本地 Unix socket 交给当前登录会话，再提交官网的 `oauthcheckpwd` 接口。密码及其摘要不会写入会话文件、日志或 MCP 工具参数。验证后继续完成数据鉴权；若官网要求验证码、设置密码或邮箱，使用下述浏览器备用方式完成官方验证。

配置会话文件时，公众平台阶段的会话保存到同路径的 `.mp` 文件，权限为 `0600`。只有桌面纯 HTTP 登录显式指定同一 `username` 时才尝试恢复它。扫码始终发起新的微信授权。新登录通过 We分析鉴权后才替换当前 We分析会话，退出登录会清除两份会话文件。桌面授权确认最多等待 3 分钟，扫码和桌面新登录的时限均为 5 分钟。

### 浏览器备用登录

```sh
npm run login:desktop -- --browser gh_cda845019454
```

MCP 调用 `wedata_desktop_login_start` 时传 `mode: "browser"`。此方式打开独立临时 Edge 窗口，按官方网页流程完成快捷登录和额外验证，随后自动进入数据入口并获取 We分析会话。登录完成后关闭临时浏览器；日志查询仍直接走 HTTP。

默认使用已安装的 Microsoft Edge，也可通过 `WEDATA_BROWSER_CHANNEL=chrome` 使用已安装的 Chrome。若浏览器询问本地网络访问，请按需允许官方页面连接桌面微信。浏览器方式使用临时上下文，不读取个人浏览器配置或 Cookie，不关闭用户原有的浏览器窗口。

```sh
WEDATA_SESSION_FILE=/Users/darley/Projects/wedata-mcp/.local/session.json npm start
```

服务使用 stdio 传输，标准输出只承载 MCP 协议消息。未设置 `WEDATA_SESSION_FILE` 时会话仅在内存中，重启后需要重新扫码。会话过期会返回 `AUTH_REQUIRED`，可重新登录。这里使用 We分析网站的会话鉴权，不能用小程序 AppSecret/access_token 替代。

## 接入 MCP 客户端

JSON 配置见 [mcp-config.example.json](mcp-config.example.json)。客户端需要配置可执行的 Node 绝对路径及本项目路径。

Codex 的 TOML 配置对应为：

```toml
[mcp_servers.wedata]
command = "/Users/darley/.nvm/versions/node/v22.19.0/bin/node"
args = ["/Users/darley/Projects/wedata-mcp/src/server.mjs"]

[mcp_servers.wedata.env]
WEDATA_SESSION_FILE = "/Users/darley/Projects/wedata-mcp/.local/session.json"
```

## 工具

| 工具 | 用途 |
| --- | --- |
| `wedata_desktop_login_start` | 发起桌面微信快捷登录，默认 `mode: native`，可预选 `username` |
| `wedata_desktop_login_poll` | 检查快捷登录、账号选择及数据入口鉴权进度 |
| `wedata_desktop_login_select_account` | 通过本次账号列表的 `username` 选择账号 |
| `wedata_login_start` | 获取公众平台的微信 OAuth 二维码，可预选 `username` |
| `wedata_login_poll` | 检查扫码进度，手机确认后列出本次可选的小程序 |
| `wedata_login_select_account` | 扫码或桌面确认后，用本次列表中的 `username` 选择要登录的小程序 |
| `wedata_auth_status` | 查询会话是否有效、当前小程序和可切换的小程序 |
| `wedata_select_account` | 通过 `switchable_accounts` 中的 `appid` 切换已登录的 We分析会话 |
| `wedata_search_logs` | 查询日志，解码 Base64 消息并读取远程分片 |
| `wedata_logout` | 清除本服务会话及指定的本地会话文件 |

`wedata_auth_status` 返回 `authenticated: true` 时，`current_account` 是当前日志查询使用的小程序，包含 `appid`、`username` 和 `name`。`switchable_accounts` 对应 We分析网页的切换账号菜单，列表为空时仍可处于登录状态。旧字段 `accounts` 保留为 `switchable_accounts` 的别名。登录阶段由 `wedata_login_poll` 返回的 `choose_account` 列表来自微信公众平台，用于选择本次要登录的小程序。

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

扫码和桌面快捷登录共用公众平台的小程序选择和数据鉴权流程。

1. 向公众平台 `POST /cgi-bin/bizlogin?action=startlogin` 建立本次登录会话。
2. 扫码时，通过微信开放平台 `/connect/qrconnect` 获取公众平台授权二维码，通过 `/connect/l/qrconnect` 等待手机确认。
3. 将授权码和本次公众平台会话的 `uuid` 分别作为 `code`、`state` 提交至 `POST /cgi-bin/oauthlogin?action=oauthlogin`，从 `wxa_list.list` 读取可选小程序。
4. 将所选 `username` 提交至 `POST /cgi-bin/oauthlogin?action=oauthselect`，按需完成密码验证，再调用 `bizlogin?action=login`，经公众平台数据入口登录 We分析。
5. We分析的 `GET /mp2/cgi/login/getRegisterAppInfo` 返回当前账号，AppID 来自 `loginInfo.appid`，原始 ID 和名称来自 `bizInfo.user_name`、`bizInfo.nick_name`。`GET /mp2/cgi/login/getLoginList` 返回切换账号菜单。

查询通过 `POST /mp2/cgi/realtimelog/mini/search`，直接发送页面同样的参数。请求和响应使用腾讯发布的 `chaos-crypto.js` 编解码；它在独立 JavaScript 上下文中执行，不提供文件、进程、浏览器或网络 API，内存缓存 5 小时后重新加载。账号切换使用 `/login/changeLoginAccount`。网络失败不会将 Axios 的 Cookie 和请求体返回给 MCP 客户端。

纯 HTTP 快捷登录使用 `https://localhost.weixin.qq.com` 的官方桌面通信端口，保留 HTTPS 证书验证，并固定连接到本机回环地址。两次 `check-login` 的回调分别是 `https://mp.weixin.qq.com` 和 `https://mp.weixin.qq.com/cgi-bin/mpfastlogin`，后者携带字符串 `state: "undefined"`。授权后通过 `/cgi-bin/oauthlogin`、`/cgi-bin/bizlogin` 完成账号选择和登录。新版前端渲染的 `/wxamp/index/index` 主页使用 `/wxamp/wedata/login?token=…&source=2` 执行数据鉴权跳转。

这是网站内部接口，协议更新时需要同步调整登录或编码模块。

## 验证

```sh
npm test
npm run verify
```

`npm test` 检查参数、时区、分片、日志解码、鉴权错误、会话保存、工具 Schema、MCP 调用，以及快捷登录的账号选择、Cookie 迁移、会话验证和取消。`npm run verify` 使用真正的 stdio MCP 客户端，读取独立会话并查询最近 24 小时的日志，仅打印数量和解码统计。
