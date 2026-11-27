# MeshChat

MeshChat 是运行在 Cloudflare Workers 上的临时多人语音和文字聊天室。一个房间最多容纳 20 人，成员通过邀请链接加入，可设置房间密码。Hono Worker 处理会话和 API，SQLite Durable Objects 管理成员、房主权限和 WebSocket 信令。语音、文字和历史记录通过 WebRTC 在成员之间传输。 [技术设计书](docs/technical-design.md)

## 本地运行

使用 Node.js 24 或更新版本及 pnpm。在项目根目录运行：

```sh
pnpm install --frozen-lockfile
pnpm dev
```

打开 [本地语音大厅](http://localhost:5173)，创建房间后可用另一个浏览器配置文件或无痕窗口加入。开发服务器会自动提供临时会话签名密钥。5173 已被占用时，启动会直接报错，方便定位端口冲突。

## 项目目录

| 路径 | 用途 |
| --- | --- |
| `src/client/` | React 界面、主题和应用入口 |
| `src/client/state/` | 临时会话、房间 API、信令和浏览器偏好 |
| `src/client/rtc/` | WebRTC 语音、文字和连接诊断 |
| `src/client/i18n/` | 语言切换和翻译 |
| `src/worker/` | Hono API、签名会话和 Durable Objects |
| `tests/` | 单元测试和浏览器端到端测试 |
| `docs/` | 技术设计文档 |

## 连接与数据

- 顶部可切换简体中文、English 和日本語。首次打开使用浏览器优先的受支持语言，之后会记住手动选择。
- 生产环境通过 Cloudflare STUN 尝试 IPv4 或 IPv6 直连。默认在每对成员直连失败后询问是否允许 TURN，也可选择只直连或自动授权。本地开发默认直连，可在需要时配置自定义 TURN。打开成员详情可查看所选路径、往返延迟、丢包率、抖动和音频码率。
- 默认开启浏览器的回声消除、降噪和自动增益。偏好设置里可选择设备、音量、按住说话与 Opus 码率。设备切换及音频处理取决于浏览器能力。
- 自己进房、主动离开，或房间内其他成员加入和离开时，会听到不同的提示音。在“偏好设置 → 音频”可关闭成员进出提示音。提示音使用当前输出设备，并遵循输出音量和听筒开关。
- 临时身份有效期为 8 小时。房主离开后，房主权限交给最早加入且仍在线的成员。末位成员离开后，房间保留 45 秒供重连，随后由 Durable Object Alarm 清理。聊天在浏览器内存保存，新成员可向在线成员同步最近 100 条。退出房间会清理本页聊天。
- WebRTC 使用 DTLS-SRTP 保护语音，DataChannel 使用 DTLS 保护聊天，TURN 转发这些加密数据。生产信令使用 WSS，本地开发信令使用 WS。
- 房间元数据和密码验证值使用 SQLite Durable Object 临时存储，房间结束时从活跃存储删除。Cloudflare 的 SQLite Durable Object 提供过去 30 天的时间点恢复功能。 [SQLite 存储文档](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/)

## 检查

```sh
pnpm lint
pnpm test
pnpm check
pnpm exec playwright install chromium
pnpm test:e2e
```

Playwright 使用三个相互隔离的浏览器会话与虚拟麦克风，验证密码入房、WebRTC 音频、聊天确认、历史同步和房主权限。另有 API 用例覆盖并发入房人数限制、会话注销与空房清理。安装有 Chrome 的环境可设置 `PLAYWRIGHT_CHANNEL=chrome` 复用系统浏览器。

## 通过 GitHub Actions 发布

分支 push 和 pull request 会执行 lint、单元测试、Wrangler 构建预检和浏览器测试。推送 `v1.1.1` 这类 `vMAJOR.MINOR.PATCH` tag 时，工作流还会检查 tag 指向的提交是否在远程 `main` 的历史中。通过检查的发版才进入 Cloudflare 部署队列。 [发布工作流](.github/workflows/ci.yml)

在 GitHub 的 Actions Secrets 或 `production` 环境中配置以下值。

| Secret | 用途 |
| --- | --- |
| `CLOUDFLARE_API_TOKEN` | 目标账户的 Workers 部署令牌，可使用 Cloudflare 的 Edit Cloudflare Workers 模板 |
| `CLOUDFLARE_ACCOUNT_ID` | 目标 Cloudflare 账户 ID |
| `SESSION_SECRET` | Worker 会话签名密钥，至少 32 字节。首次发布时可由工作流上传，已经在 Cloudflare 配置时可省略 |
| `TURN_KEY_ID`、`TURN_KEY_API_TOKEN` | 可选，启用 Cloudflare Realtime TURN 时提供。也可以直接配置在 Cloudflare Worker 上 |

工作流随部署上传已在 GitHub 提供的 Worker 运行时密钥。Cloudflare 会保留已有且本次未提供的密钥。 [Cloudflare CI 认证](https://developers.cloudflare.com/workers/ci-cd/external-cicd/github-actions/) · [Worker 密钥配置](https://developers.cloudflare.com/workers/configuration/secrets/#upload-secrets-alongside-code)

先将包含发布工作流的发版提交推送到远程 `main`，再推送 tag。

```sh
git switch main
git push origin main
git tag -a v1.1.1 -m "Release v1.1.1"
git push origin v1.1.1
```

## 本地执行 Cloudflare 部署

```sh
pnpm exec wrangler login
pnpm exec wrangler secret put SESSION_SECRET
pnpm deploy
```

使用独立的生产签名密钥，长度至少为 32 字节。修改 Wrangler 绑定后执行 `pnpm cf-typegen` 更新类型。Durable Object 迁移已在 `wrangler.json` 配置。生产从 HTTPS 地址访问，可在 Cloudflare 自定义域名开启 Always Use HTTPS。 [Workers 部署文档](https://developers.cloudflare.com/workers/wrangler/commands/workers/#deploy)

使用 Cloudflare Realtime TURN 时，在 Cloudflare 创建 TURN Key，并通过 `pnpm exec wrangler secret put TURN_KEY_ID` 和 `pnpm exec wrangler secret put TURN_KEY_API_TOKEN` 设置生产凭据。Worker 会为已入房成员签发短期 ICE 凭证。也可在偏好设置中填写自定义 `turn:` 或 `turns:` 地址及凭据，并在入房后测试。 [Realtime TURN 凭证文档](https://developers.cloudflare.com/realtime/turn/generate-credentials/)
