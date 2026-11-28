# MeshChat

MeshChat 是部署在 Cloudflare Workers 上的匿名临时语音和文字聊天室。打开大厅即可创建房间，或凭邀请链接和可选密码加入。每间房最多容纳 20 人，无须注册、登录或创建永久账户。

浏览器优先使用 WebRTC P2P Mesh。Worker 负责房间、成员权限和 WebSocket 信令，语音、文字和近期消息同步都在浏览器之间传输。详见 [技术设计](docs/technical-design.md)。

## 本地运行

使用 Node.js 24 或更新版本和 pnpm，在项目根目录运行：

```sh
pnpm install --frozen-lockfile
pnpm dev
```

打开 [本地语音大厅](http://localhost:5173)，也可以用另一个浏览器窗口加入测试。开发服务固定使用 5173，端口被占用时启动会报错。无需配置任何密钥。

## 房间和连接

- 创建或加入房间时，服务端自动分配临时成员 ID 和独立的访问凭证。凭证最长有效 8 小时，仅存于浏览器的 `sessionStorage`。房间保存凭证的 SHA-256 摘要。断线或刷新后，有效成员可在 45 秒宽限期内恢复。
- 房间密码用于控制新成员加入，通过 PBKDF2 和随机盐存储验证值。房主可修改密码、暂停新成员加入、移出成员或关闭房间。房主离开后，权限转给最早加入且仍在线的成员。最后一人断开后，房间保留 45 秒供重连。
- 生产环境通过 Cloudflare STUN 尝试 IPv4 或 IPv6 直连。“偏好设置 → 网络”支持填写一个或多个自定义 `turn:` 或 `turns:` 地址，用逗号或空格分隔。填写用户名和密码后，可在房间内测试是否获得中继候选。未配置 TURN 时走直连。TURN 配置保留在当前页面内存里。
- 语音使用浏览器原生 DTLS-SRTP，文字使用 DataChannel DTLS。生产 HTTP 和信令 WebSocket 通过 HTTPS / WSS 传输。第一版信任信令服务对 SDP 指纹的转发。
- 新成员可向在线成员同步最近 100 条消息。文字记录只存在于页面内存。语言、主题、音频偏好和最多 5 条最近访问记录保存在浏览器。服务端通过 SQLite Durable Object 保存有期限的房间数据。
- 返回大厅、打开设置或使用浏览器前进和后退时，当前房间继续收发语音和文字。大厅里的房间卡片显示连接、在线人数和麦克风状态。点击“返回当前房间”即可继续，点击房间里的“离开房间”才会退出。
- 在“偏好设置 → 通知”可分别控制消息声音、页面内通知、系统通知和系统通知静默。离开房间页面时，远端新消息可在大厅提示。标签页隐藏时优先使用已授权的系统通知。权限只在点击“启用系统通知”后请求。系统通知需要页面保持打开，浏览器关闭后目前没有 Push 通知。
- 聊天框上方显示正在输入的成员。说话人优先排序，弱连接会在头像卡片上显示图标和文字。这些显示都在浏览器内完成。
- “偏好设置 → 音频”的语音触发阈值默认是 −38 dBFS，可在 −60 至 −20 dBFS 之间按 1 dB 调整，拖动即生效。降低阈值可以检测更轻的声音。这项设置只影响说话高亮和排序。

## 检查

```sh
pnpm cf-typegen
pnpm lint
pnpm test
pnpm check
pnpm exec playwright install chromium
pnpm test:e2e
```

`pnpm check` 运行 TypeScript、Vite 构建和 Wrangler Dry Run。Playwright 用隔离的浏览器会话和虚拟麦克风检查房间管理、重连、语音和聊天。设置 `PLAYWRIGHT_CHANNEL=chrome` 可复用已安装的 Chrome。

要在本地运行实际 TURN 中继用例，启动你自己的测试 TURN 服务，将 `PLAYWRIGHT_TURN_URL`、`PLAYWRIGHT_TURN_USERNAME` 和 `PLAYWRIGHT_TURN_PASSWORD` 传给 Playwright。CI 在 runner 上临时启动 Pion TURN 来运行该用例。

## CI 和发布

[GitHub Actions](.github/workflows/ci.yml) 在任意分支 push、PR、符合 SemVer 的版本 tag 和手动触发时执行检查。支持带或不带 `v` 的版本号、预发行后缀和构建元数据。CI 无需 Cloudflare 凭据。

使用本地 Wrangler OAuth 手动部署：

```sh
pnpm exec wrangler login
pnpm deploy
```

部署会自动应用 Wrangler 中尚未应用的迁移。已有环境保留原 `v1`，`v2` 只移除旧的会话对象类，房间对象命名空间继续使用。旧版人员需重新加入才能取得新凭证。 [Cloudflare 迁移文档](https://developers.cloudflare.com/durable-objects/reference/durable-object-class-migrations-legacy/)

## 项目目录

| 路径 | 内容 |
| --- | --- |
| `src/client/components/` | 大厅、房间、主题和偏好设置 |
| `src/client/state/` | 房间 API、浏览器凭证和信令 |
| `src/client/rtc/` | WebRTC、语音、文字和连接诊断 |
| `src/client/i18n/` | 简体中文、English、日本語 |
| `src/worker/` | Hono 路由和房间 Durable Object |
| `tests/` | Vitest 单元测试和 Playwright 端到端测试 |
