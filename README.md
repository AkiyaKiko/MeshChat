# MeshChat

MeshChat 是部署在 Cloudflare Workers 上的匿名临时语音和文字聊天室。打开大厅即可创建房间，或凭邀请链接和可选密码加入。每间房最多容纳 20 人，无须注册、登录或创建永久账户。

浏览器优先使用 WebRTC P2P Mesh。Worker 负责房间、成员权限和 WebSocket 信令，语音、文字、图片和近期消息同步都在浏览器之间传输。详见 [技术设计](docs/technical-design.md)。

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
- 生产环境通过 Cloudflare STUN 尝试 IPv4 或 IPv6 直连。“设置 → 网络”支持填写一个或多个自定义 `turn:` 或 `turns:` 地址，用逗号或空格分隔。填写用户名和密码后，可在房间内测试是否获得中继候选。未配置 TURN 时走直连。TURN 账号和密码保留在当前页面内存里。
- 语音使用浏览器原生 DTLS-SRTP，文字使用 DataChannel DTLS。生产 HTTP 和信令 WebSocket 通过 HTTPS / WSS 传输。第一版信任信令服务对 SDP 指纹的转发。
- 新成员可向在线成员同步最近 100 条消息。文字记录只存在于页面内存。语言、主题、音频偏好和最多 5 条最近访问记录保存在浏览器。服务端通过 SQLite Durable Object 保存有期限的房间数据。
- 大厅、当前房间和 `/settings` 是独立页面，浏览器前进和后退不会断开当前通话。提交其他房间的加入或创建表单时需确认切换，取消会保留已填写内容。大厅和设置侧栏提供快捷退出。最近访问房间会核对在线人数和是否仍可访问，已结束的房间可单独从本地历史删除。
- 当前房间的侧栏卡片可独立静音麦克风或扬声器。桌面会议页的成员列表和聊天记录各自滚动，手机改用上下布局。成员卡片保留发言高亮、弱连接指示和连接详情。
- 在“设置 → 通知”可分别控制消息声音、页面内通知、系统通知和系统通知静默。离开房间页面时，远端新消息可通过 Toast 提示。标签页隐藏时优先使用已授权的系统通知。权限只在点击“启用系统通知”后请求。系统通知需要页面保持打开。
- 聊天框上方显示正在输入的成员。说话人优先排序，弱连接会在头像卡片上显示图标和文字。这些显示都在浏览器内完成。
- “设置 → 音频”提供两种处理模式。默认的 Standard 使用浏览器原生回声消除、降噪和自动增益。Enhanced 在关闭原生降噪后，通过本站提供的 RNNoise 模型在浏览器内处理麦克风。回声消除和自动增益仍可单独设置。
- Enhanced 需要兼容的 AudioWorklet、WebAssembly SIMD 和 48 kHz 音频上下文，也需要浏览器确认原生降噪已关闭。首次使用加载约 3.5 MB 的模型，处理延迟约 30 ms。不可用或运行出错时会显示原因，并恢复 Standard。
- RNNoise 在本机处理音频，不上传原始音频。说话高亮和排序由本地检测驱动。第三方声明随应用分发。 [许可证](public/licenses/audio-neural-denoise-LICENSE.txt) · [版权声明](public/licenses/audio-neural-denoise-NOTICE.txt)
- 两种模式都能使用可选噪声门。噪声门默认关闭，支持自动估计底噪和手动 dBFS 阈值。麦克风设置可以用耳机试听实际处理后的输入。手机和平板在增强模式下会显示 CPU 和电池使用提示。
- “设置 → 音频”可立即切换 Opus 码率模式。自定义上限为 16–64 Kbps，默认自定义值为 32 Kbps，按每个 Peer 应用。实际发送速率可能更低。RNNoise 继续在编码前处理 PCM 音频。
- “设置 → 调试”可以开启本地调试控制台，从顶部按钮打开并按级别或模块筛选，最多保留当前页面的 2000 条日志。可复制 JSONL。调试日志不包括成员凭证、聊天内容、原始音频、SDP 或 ICE 候选原文。

## Emoji 与图片

聊天框里的 Emoji 可按类别浏览或搜索，用鼠标或键盘插入光标位置。Emoji 作为普通 Unicode 文本发送，适用原有的通知、ACK 和历史同步。

图片可选 JPEG、PNG、WebP 或 GIF，确认后才发送。原图上限 20 MB，传输上限 2 MB，每边最多 2560 像素。超限图片须确认后在当前浏览器缩放和压缩。压缩优先输出 WebP，支持的 GIF 原图保留动画，压缩 GIF 会明确提示转为静态图片。

图片字节使用独立的可靠 WebRTC DataChannel，分块传输并受 DTLS 保护。图片不经过 Cloudflare Worker，也没有服务器存储。分块校验并解码成功后才确认送达。启用历史分享时，新加入的浏览器最多接收 2 MB 的历史图片。超出预算或已逐出缓存的附件会保留消息占位。

## 安装应用

用浏览器打开 HTTPS 部署地址，或通过 `pnpm run preview` 在本机验证安装。点击顶部“安装 MeshChat”，支持原生安装的浏览器会提供系统提示。iPhone 或 iPad 可通过 Safari 分享菜单选择“添加到主屏幕”。安装后可离线打开应用外壳，加入房间和通话仍需网络。

Service Worker 缓存应用静态资源，首次使用增强模式后可缓存本站的 RNNoise 权重。房间 API 和 WebSocket 始终走网络。发现新版本时可以通过通知或顶部按钮查看更新。退出当前房间后可手动应用更新。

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
| `pnpm test:audio` | 对已构建的 RNNoise Worklet 运行确定性冒烟测试 |
| `pnpm test:audio:benchmark` | 手动比较语音样本的降噪效果和处理时间 |
| `pnpm test:turn` | 单独运行需要实际 TURN 服务的中继检查 |

首次运行端到端测试时安装 Chromium，并构建 PWA 测试使用的生产静态资源。

```sh
pnpm exec playwright install chromium
pnpm check
pnpm test:e2e
```

Playwright 自行启动和关闭本地服务，运行前需释放 5173。测试使用隔离的浏览器会话和虚拟麦克风。设置 `PLAYWRIGHT_CHANNEL=chrome` 可使用已安装的 Chrome。

在 `pnpm run build` 或 `pnpm check` 完成后运行 `pnpm test:audio`。需要比较纯人声、风扇声、键盘声和纯背景声时运行 `pnpm test:audio:benchmark`。

要在本地运行实际 TURN 中继用例，将 `PLAYWRIGHT_TURN_URL`、`PLAYWRIGHT_TURN_USERNAME` 和 `PLAYWRIGHT_TURN_PASSWORD` 传给 `pnpm test:turn`。默认 CI 使用虚拟麦克风，并在未提供环境变量时跳过真实中继。可手动触发 [TURN 集成工作流](.github/workflows/turn.yml)，由 runner 临时启动 Pion TURN。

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
