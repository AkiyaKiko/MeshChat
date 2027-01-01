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
- 当前房间的侧栏卡片提供返回、麦克风、扬声器和退出四个带提示的图标。桌面会议页左侧是语音空间，右侧是聊天栏，两边独立滚动，控制栏和编辑器固定在各自底部。手机改用上下布局。成员卡片保留发言高亮、弱连接指示和连接详情。
- 在“设置 → 通知”可分别控制消息声音、页面内通知、系统通知和系统通知静默。离开房间页面时，远端新消息可通过 Toast 提示。标签页隐藏时优先使用已授权的系统通知。权限只在点击“启用系统通知”后请求。系统通知需要页面保持打开。
- 聊天框上方显示正在输入的成员。说话人优先排序，弱连接会在头像卡片上显示图标和文字。这些显示都在浏览器内完成。
- “设置 → 音频”提供两种处理模式。默认的 Standard 使用浏览器原生回声消除、降噪和自动增益。Enhanced 在关闭原生降噪后，通过本站提供的 RNNoise 模型在浏览器内处理麦克风。回声消除和自动增益仍可单独设置。
- Enhanced 需要兼容的 AudioWorklet、WebAssembly SIMD 和 48 kHz 音频上下文，也需要浏览器确认原生降噪已关闭。首次使用加载约 3.5 MB 的模型，处理延迟约 30 ms。不可用或运行出错时会显示原因，并恢复 Standard。
- RNNoise 在本机处理音频，不上传原始音频。说话高亮和排序由本地检测驱动。第三方声明随应用分发。 [许可证](public/licenses/audio-neural-denoise-LICENSE.txt) · [版权声明](public/licenses/audio-neural-denoise-NOTICE.txt)
- 两种模式都能使用可选噪声门。噪声门默认关闭，支持自动估计底噪和手动 dBFS 阈值。麦克风设置可以用耳机试听实际处理后的输入。手机和平板在增强模式下会显示 CPU 和电池使用提示。
- “设置 → 音频”提供自适应和手动两种 Opus 码率模式。默认使用自适应，上限 32 Kbps。两种模式的上限均可设为 8–128 Kbps，按每个 Peer 即时应用。自适应根据网络状况降低上限，实际码率由浏览器决定。提高上限会增加多人房间的潜在上行带宽。RNNoise 在编码前独立处理音频。
- “设置 → 调试”可以开启本地调试控制台，从顶部按钮打开并按级别或模块筛选，最多保留当前页面的 2000 条日志。可复制 JSONL。调试日志不包括成员凭证、聊天内容、原始音频、SDP 或 ICE 候选原文。

## Emoji 与图片

聊天框里的 Emoji 菜单有最近使用、预设 Emoji 和自定义 Meme 三个图标入口。预设表情可以在同一个网格浏览，也可以用 Unicode 或中英日名称搜索。最近使用将 Emoji 和 Meme 放在同尺寸网格中，按使用次数和最近时间排序，展示前 30 项，跨房间保留。

自定义 Meme 可自行上传，也可从收到的图片收藏。默认压缩到 128 KB、最长边 128 像素，也可保留不超过 128 MB、最长边 4096 像素的原图及动画。收藏保存在当前浏览器的 IndexedDB，整库最多 40 张和 256 MB。重复图片按内容摘要去重，最近使用只在 localStorage 保存元数据。

一条消息可混合多行文字、Unicode Emoji、行内 Meme 和普通图片。可从本机选择或粘贴 JPEG、PNG、WebP、GIF、MP4 或 WebM。单张图片最多 128 MB，单个视频与单条消息的附件总量均最多 1024 MB。每条最多 2000 字符和 4 个附件。压缩默认勾选，发送原始文件可保留画质和动画。视频压缩需要浏览器支持采集和重新编码，处理时间可能接近播放时长。

图片字节使用现有可靠 WebRTC DataChannel 在成员浏览器间分块传输，并受 DTLS 保护。Cloudflare Worker 负责信令，图片缓存保留在各成员浏览器。所有附件校验并解码完成后才确认整条消息送达。附件失败时保留文字及其他已接收图片。新版兼容旧版纯文字和独立图片消息。新成员的历史消息条数和附件预算可在隐私设置调整。自动预算取连接带宽估算，缺少数据时使用 2 MB。超过预算的附件保留占位。

## 安装应用

用浏览器打开 HTTPS 部署地址，或通过 `pnpm run preview` 在本机验证安装。点击顶部“安装 MeshChat”，支持原生安装的浏览器会提供系统提示。iPhone 或 iPad 可通过 Safari 分享菜单选择“添加到主屏幕”。安装后可离线打开应用外壳，加入房间和通话仍需网络。

Service Worker 缓存应用静态资源，首次使用增强模式后可缓存本站的 RNNoise 权重。房间 API 和 WebSocket 始终走网络。发现新版本时可以通过通知或顶部按钮查看更新。退出当前房间后可手动应用更新。

房间信息显示已探测 Mesh 链路中最低的带宽估计。底部的实时上行和下行统计默认每 3 秒更新，可关闭或改为最短 0.5 秒。接收超过 16 MB 的附件需要浏览器支持 OPFS 并有足够的本地存储空间。

## 屏幕共享

在房间点击「共享屏幕」，使用浏览器的捕捉窗口选择显示器、窗口、标签页或其他浏览器支持的来源。可在「设置 → 屏幕共享」配置桌面音频、画面质量偏好、分辨率、帧率和每位观看者的视频码率上限。自动模式会根据可用上行和观看人数调低发送参数。建议房间控制在 5 人以内，观看者增多会占用更多共享上行带宽。

桌面和手机都通过顶部抽屉观看。抽屉默认收起，点击或向下拖动手柄可展开，向上拖动可收起。可观看全部共享者或选择单个共享者全屏播放。暂停、收起或离开房间页面会取消本机对应订阅，分享端停止向本机发送画面和桌面音频。实际捕捉来源和桌面音频选项由浏览器和操作系统提供。 [WebRTC 捕捉说明](https://webrtc.org/getting-started/media-capture-and-constraints)

## 实时字幕模型

字幕在浏览器本地识别。每次进入房间时字幕默认关闭，在房间的语音工具栏开启。字幕面板可在可拖拽、缩放的悬浮框和右侧抽屉之间切换，返回大厅或打开设置时会保留。设置页可以测试麦克风、预先下载模型、查看各模型占用的空间或清理本地副本。手动选择语言时只加载对应的语音模型，简繁中文共享一个模型。自动检测会先用 TinyLID 判断每位说话人的语言，再请求中、英、日语中匹配的模型。

字幕也可停靠在房间聊天栏，通过顶部标签切换文字聊天与字幕。桌面可拖动两栏之间的分隔线。字幕按说话人分段存入当前浏览器的 IndexedDB，先显示最近的段落，向上滚动可加载更早内容。所有房间的本地字幕记录可在字幕设置中清除，模型缓存可单独管理。

音频设置支持最高 200% 的自动增益和最高 300% 的手动增益。每位远端成员默认继承全局输出设置，可在成员详情单独覆盖。输入增益在 RNNoise、噪声门和字幕采集之前。Standard 的浏览器原生降噪在提供麦克风轨道之前就已执行。

部署字幕功能前，将兼容同一版本的 `tinyasr.wasm`、`tinyasr-mt.wasm`、`silero_vad.onnx.gz`、`tinypar.tpar.gz`、`zh.tzf.gz`、`en-ru-uk.tzf.gz`、`ja.tzf.gz`、`tinylid.bin.gz` 放入 `public/tinyasr/`。Git 会忽略该目录。 [TinyASR 接入文档](https://github.com/dkaraush/tinyasr/blob/main/INTEGRATION.md) · [官方模型目录](https://huggingface.co/TelegramMessenger/TinyASR/tree/main/models)

`pnpm build` 会将生产语音模型各拆成两块，满足 Workers 静态资源的单文件上限。`public/_headers` 提供多线程所需的跨源隔离响应头。放好模型后可用 `pnpm exec playwright test tests/e2e/captions.spec.ts` 验证字幕。 [Cloudflare 静态资源限制](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/)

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
