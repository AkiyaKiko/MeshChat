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
- “偏好设置 → 音频”提供两种处理模式。默认的 Standard 使用浏览器原生回声消除、降噪和自动增益。Enhanced 在关闭原生降噪后，通过本站提供的 RNNoise 模型在浏览器内处理麦克风。回声消除和自动增益仍可单独设置。
- Enhanced 需要兼容的 AudioWorklet、WebAssembly SIMD 和 48 kHz 音频上下文，也需要浏览器确认原生降噪已关闭。首次使用加载约 3.5 MB 的模型，处理延迟约 30 ms。不可用或运行出错时会显示原因，并恢复 Standard。
- RNNoise 在本机处理音频，不上传原始音频。说话高亮和排序由本地检测驱动。第三方声明随应用分发。 [许可证](public/licenses/audio-neural-denoise-LICENSE.txt) · [版权声明](public/licenses/audio-neural-denoise-NOTICE.txt)

## 开发命令

| 命令 | 用途 |
| --- | --- |
| `pnpm dev` | 在 5173 启动本地 Vite 和 Worker |
| `pnpm run build` | 检查 TypeScript 并生成前端与 Worker 产物 |
| `pnpm run preview` | 构建并本地预览生产产物 |
| `pnpm cf-typegen` | 根据仓库的 `wrangler.json` 更新 Worker 类型。修改绑定后运行 |
| `pnpm check` | 检查 Worker 类型是否最新，构建并执行 Wrangler 部署预检 |
| `pnpm lint` | 检查源码、测试和构建配置 |
| `pnpm test` | 运行 Vitest 单元测试 |
| `pnpm test:e2e` | 运行 Playwright 端到端测试 |
| `pnpm test:audio` | 对已构建的 RNNoise Worklet 运行离线音频基准 |

首次运行端到端测试时安装 Chromium。

```sh
pnpm exec playwright install chromium
pnpm test:e2e
```

Playwright 自行启动和关闭本地服务，运行前需释放 5173。测试使用隔离的浏览器会话和虚拟麦克风。设置 `PLAYWRIGHT_CHANNEL=chrome` 可使用已安装的 Chrome。

在 `pnpm run build` 或 `pnpm check` 完成后运行 `pnpm test:audio`，比较纯人声、混入风扇声或键盘声、纯背景声及数字静音的本地输出。

要在本地运行实际 TURN 中继用例，启动你自己的测试 TURN 服务，将 `PLAYWRIGHT_TURN_URL`、`PLAYWRIGHT_TURN_USERNAME` 和 `PLAYWRIGHT_TURN_PASSWORD` 传给 Playwright。CI 在 runner 上临时启动 Pion TURN 来运行该用例。

## CI 和发布

[GitHub Actions](.github/workflows/ci.yml) 在任意分支 push、PR、符合 SemVer 的版本 tag 和手动触发时执行检查。支持带或不带 `v` 的版本号、预发行后缀和构建元数据。CI 无需 Cloudflare 凭据。

使用本地 Wrangler OAuth 手动部署：

```sh
pnpm exec wrangler login
pnpm run deploy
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
| `tests/` | Vitest 单元测试、Playwright 端到端测试和离线音频基准 |
