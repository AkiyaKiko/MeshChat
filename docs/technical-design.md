# MeshChat 技术设计

## 架构

MeshChat 是匿名临时聊天室，默认使用 P2P Mesh，每对浏览器独立协商 WebRTC 路径。浏览器可配置按需中继。Cloudflare Worker 处理创建房间、加入资格、成员权限、WebSocket 信令和房间清理。每间房使用一个 SQLite Durable Object 串行处理状态变更和休眠 WebSocket。应用无需 D1、永久账号系统或媒体密钥服务。

房间数据包括名称、人数上限、房主、锁定状态、可选密码验证值、成员凭证摘要和到期时间。房间结束时清除活跃存储。历史数据的基础设施恢复能力受 Cloudflare 的 SQLite Durable Object 存储保留政策约束。 [Cloudflare SQLite 存储](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/)

## 成员身份与授权

1. 创建房间时由 Worker 生成随机 RoomID。创建或加入时，Room Durable Object 生成随机的公开成员 UUID，另用 32 字节密码学随机数据生成私有 `memberToken`。
2. Durable Object 仅持久化成员凭证的 SHA-256 摘要。原始凭证只在创建或加入的 HTTPS 响应中返回给该浏览器。浏览器按房间存入 `sessionStorage`，响应和实时快照分开，其他成员只看到公开 ID、房间昵称和连接状态。
3. 后续 HTTP 管理及重连请求使用 `Authorization: Bearer <memberToken>`。Worker 转给目标房间对象，房间对象计算摘要、匹配本房间内的成员并检查期限、连接状态及房主身份。房主权限只来自存储中的房主 ID，客户端提交的角色、昵称或公开 ID 无法取得权限。
4. 创建、加入、重连会签发用途独立的随机 WebSocket 票据。票据通过 `Sec-WebSocket-Protocol` 的第二项传递，第一项是 `meshchat`。票据最多存活 30 秒，且在升级成功后立即销毁。未使用但仍有效的票据占用一个席位，防止并发加入超额。
5. 成员凭证的绝对有效期为 8 小时，更新票据不会延长期限。断线后成员可在 45 秒内重连并恢复原身份，前提是房间仍有可用席位。刷新页面时使用同一标签页保存的凭证恢复，回复只包含新票据及房间快照。主动离开、被移出或到期后，服务端撤销该成员的房间权限。
6. 房主离开而仍有在线成员时，权限转交给最早加入且在线的成员。创建者的初始票据有效时先保留房主身份。末位成员离线后启动 45 秒空房清理，期间恢复连接会取消空房倒计时。过期成员和票据由房间闹钟清除。

成员凭证不会进入邀请链接、信令消息、共享快照、应用日志或 `localStorage`。邀请链接只包含房间路径和公开 RoomID。

## 房间访问控制

新成员必须满足锁定状态、密码验证及人数限制，单个房间最多允许 20 人。密码使用 PBKDF2-SHA-256、随机 16 字节盐和 100,000 次迭代生成验证值。修改密码或锁房时尚未建立过信令的旧入房授权会失效，已加入的成员在期限内仍可恢复。Worker 对同一来源的创建、加入和重连限流，加入按房间区分。限流是 Cloudflare 边缘的近似限制。 [Workers Rate Limiting](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/)

| 方法 | 路径 | 凭证与用途 |
| --- | --- | --- |
| GET | `/api/health` | 健康检查 |
| POST | `/api/rooms` | 创建房间，获得成员凭证和首次票据 |
| GET | `/api/rooms/:id` | 查询邀请所需的房间概要 |
| POST | `/api/rooms/:id/join` | 校验房间密码及状态，发放新成员凭证和票据 |
| POST | `/api/rooms/:id/reconnect` | 成员凭证，重发一次性票据 |
| POST | `/api/rooms/:id/leave` | 成员凭证，退出并撤销成员资格 |
| POST | `/api/rooms/:id/invites` | 在线成员凭证，获取邀请链接 |
| PATCH | `/api/rooms/:id` | 在线房主凭证，更新密码或锁定状态 |
| POST | `/api/rooms/:id/kick` | 在线房主凭证，移出指定成员 |
| DELETE | `/api/rooms/:id` | 在线房主凭证，关闭房间 |
| GET | `/ws/rooms/:id` | 一次性 WebSocket 票据，升级信令连接 |

WebSocket 负责成员快照、昵称和静音状态、SDP、ICE 候选和每对成员的中继授权。连接用票据绑定的身份发送信令，Worker 检查目标是否属于当前房间。

## 语音、文字与加密

生产 HTTPS / WSS 依靠 TLS 保护浏览器与 Worker 的请求和信令。浏览器使用 `RTCPeerConnection` 协商 DTLS，从 DTLS 派生 SRTP 密钥并保护语音。文字使用 `RTCDataChannel` 和 DTLS。房间密码只控制加入，不参与媒体密钥协商。TURN 服务器转发 WebRTC 加密包。 [WebRTC 规范](https://www.w3.org/TR/webrtc/)

第一版信任信令 Worker。若信令服务主动替换 SDP 中的证书指纹，当前实现没有独立的身份验证机制来阻止该攻击。

DataChannel 负责实时聊天、送达确认和最近 100 条历史的同步。历史留在页面内存，由在线成员择机共享，可在设置中关闭。刷新页面丢弃本地历史，恢复连接后可向在线成员请求同步。

### Emoji 与图片协议

Emoji 通过普通 `chat.message` 文本字段发送。图片消息的文字字段为空，`meshchat-chat` 只携带附件 UUID、名称、MIME、大小、尺寸和 SHA-256。发送方为每个 Peer 发出一次性附件许可。接收方预留接收状态后才发出 `chat.file.request`，从而允许两个 DataChannel 独立调度。实时图片只有在完整校验后才触发本机通知及 `chat.ack`。历史和重复图片不触发通知。

每个 Peer 的 `meshchat-files` 是有序、可靠的二进制通道，使用现有连接的 DTLS。23 字节 Header 包含 1 字节版本、16 字节 UUID，以及各 2 字节的分块序号、总块数和载荷长度。DataView 使用网络字节序。载荷最多 12 KiB，同时遵循 SCTP 协商的单消息上限。发送端用 `Blob.slice()` 按需读取，在 256 KiB 高水位暂停，收到低于 64 KiB 的事件后恢复。整个房间最多并发发送给两个 Peer。

接收方独立核对序号、尺寸声明、总字节数、文件签名、SHA-256 和浏览器解码结果。只接收 JPEG、PNG、WebP、GIF。接收预留总量为 8 MB，每个来源同时接收一个文件。传输有 30 秒空闲超时和 120 秒总期限。房间图片缓存为 12 MB，逐出旧 Blob 时界面释放相应 Object URL。附件和调试日志不经过信令或 Worker API。

历史同步仅在 JSON 批次携带元数据。每个提供方给同一新 Peer 的附件预算为 2 MB，接收端从各提供方合计预留最多 2 MB。提供方优先选择较新的可用图片，超预算或已清理的图片显示占位。禁用 `shareHistory` 时不提供历史附件。打开图片发送确认后，本地压缩最长边到 2560 像素，首选 WebP 质量 0.82。超过 2 MB 时降低质量和尺寸，浏览器无法编码 WebP 时可使用透明 PNG。GIF 需要压缩时由用户确认转换为静态图片。解码前拒绝超过 50 百万像素或任一边超过 12000 像素的原图，以限制解码峰值内存。

浏览器采集和播放音频，默认开启回声消除、降噪和自动增益。用户可以选择输入和输出设备、调节输入和输出音量、启用空格键按住说话、调整每位成员音量并选择 Opus 码率。加入和离开时的提示音由当前浏览器播放，遵循输出设备、音量和听筒设置。

自定义 Opus 上限范围为 16–64 Kbps，默认自定义值为 32 Kbps。每个 Peer 的音频发送端通过 `RTCRtpSender.getParameters()` / `setParameters()` 应用，单位为 bit/s。更新按 Sender 串行执行，保留其他编码参数。Adaptive 和原有预设继续沿用对应限制。设置修改、连通及音轨替换都可更新上限。RNNoise、噪声门和输入增益位于 PCM 链路，码率设置在其后的 Opus/RTP 阶段生效。

### 麦克风音频处理

| 模式 | 采集设置 | 本地处理链路 |
| --- | --- | --- |
| Standard（默认） | 按用户偏好请求浏览器的 AEC、NS 和 AGC | 麦克风 → 可选噪声门 → 输入 Gain → 发送音轨与本地监听 |
| Enhanced | 保留独立的 AEC 和 AGC 设置，要求原生 NS 实际关闭 | 麦克风 → RNNoise AudioWorklet → 可选噪声门 → 输入 Gain → 同一条发送音轨与本地监听 |

一个房间使用一个 AudioContext、一个共享的 MediaStreamDestination 和至多一个正在处理麦克风的 RNNoise 节点。浏览器负责对采集音频做采样率转换。切换时先初始化处理器及新麦克风轨，再断开旧链路、停止旧采集并接入新链路。发送音轨在整个过程中保持同一对象。

增强模式固定使用 `@audio/neural-denoise@0.8.3`。Vite 打包官方处理器及其本地适配层，延迟加载单声道 Worklet 和约 3.5 MB 的站内模型。官方处理器将渲染块拼为 480 样本帧，并以 16 dB 限制最大衰减。48 kHz 且渲染块为 128 样本时延迟为 1408 样本，约 29.3 ms。RNNoise 使用 JavaScript DSP 与 WebAssembly SIMD 推理内核，所有处理都在设备本地。模型字节在页面内缓存，Worklet 注册按 AudioContext 缓存。 [库说明](https://www.npmjs.com/package/@audio/neural-denoise) · [许可证](../public/licenses/audio-neural-denoise-LICENSE.txt) · [版权声明](../public/licenses/audio-neural-denoise-NOTICE.txt)

缺少 AudioWorklet、SIMD、48 kHz 或无法确认原生 NS 已关闭时回退到 Standard。模型、初始化、处理器异常、缓冲异常和非有限输出都会触发诊断及回退。音频设置同时显示请求约束、支持情况、轨道实际设置、采样率、RMS、峰值和削波提示。这些诊断留在本机。浏览器未公开底层设备掉帧时，页面无法直接测量硬件欠载。

RNNoise 继续使用上游对 480 样本帧的分帧与预填充。只要旧环形缓冲的容量和队列足够，变化的渲染块大小可继续使用现有缓冲。帧号跳变、输入重新接入或队列暂时不匹配时，重新分配并预填充静音。队列元数据损坏、重新同步后仍然无效或出现非有限输出时，停止故障节点并回退。日志记录当前和期望帧号、渲染块大小及队列状态。

噪声门默认关闭。手动阈值为 −60 至 −25 dBFS，默认 −48 dBFS，调整即时生效。自动模式使用去噪后信号的 RMS、过零率、一阶差分能量与信噪比作为语音证据。发布版 Worklet 未公开语音概率，因此不绑定其内部 VAD 缓冲。自动模式使用安静期 EMA 估计噪声底，语音和保持期间冻结更新，打开阈值为噪声底加 10 dB，并限制在 −60 至 −31 dBFS。两秒校准采用安静样本的第 35 百分位。噪声门在 AudioWorklet 中运行，进入约 9 ms，保持 200 ms，释放约 250 ms，迟滞 4 dB，最多衰减 27 dB。

头像发言状态独立读取噪声门前的信号，仍使用内部 dBFS 阈值和迟滞。在房监听复用当前音频图，从输入增益后分到本机输出，维持发送轨的静音和 PTT 状态。大厅监听使用临时 RoomAudio，离开音频设置或结束测试时停止采集并关闭 AudioContext。

## 房间连接与页面导航

App 按 URL 显示大厅、当前房间或设置。应用级设置的分类在 `/settings/:tab`。RoomClient 与 Zustand store 在 App 层保持存在，房间的 WebSocket、MeshTransport、麦克风、DataChannel 和聊天记录由此持有。Admission 表单与断开确认分开，取消保留输入和当前房间，确认后等待退出完成才提交目标房间。目标加入失败时可从 Toast 重新打开旧房间的 Admission。侧栏退出沿用同一个退出流程。

侧栏快捷开关复用会话的麦克风静音和远端播放静音，设置状态跟随同一 MeshTransport。桌面房间按视口分配语音主区与 300–360 像素聊天栏。成员卡片宽度最多 220 像素，成员网格和聊天记录各自滚动。手机使用上下布局，聊天输入区留出底部安全区域。

大厅最多并行核对 5 条本地记录，通过 React Query 复用房间概要请求。404 标记为结束，其他请求失败标记为无法核对。进入大厅、标签页恢复、网络恢复及手动刷新可触发检查。当前房间使用 WebSocket 快照中的实时人数。

Room 组件卸载时释放 PTT 和本机打字状态。主动离开、房间关闭、被踢和凭证失效按房间生命周期清理连接。浏览器 `pagehide` 释放本地设备。刷新和 BFCache 恢复可用标签页保存的房间 ID、成员凭证和原 45 秒宽限期重连，即使刷新前停留在大厅。

## 消息通知与打字状态

RoomChat 只对首次收到的远端 `chat.message` 发出通知事件。消息 ID 在当前连接会话内去重，历史同步、ACK 和本机发送均不会发出该事件。事件由 MeshTransport 和 RoomClient 转给 App 层。消息声音与两种通知独立设置，默认开启声音和页面内通知，关闭系统通知，系统静默默认开启。

当前房间可见时由聊天界面展示消息。离开房间页面时，聊天通知与普通应用通知共用 Toast 宿主，保持独立的消息内容和操作。Toast 支持按键去重、限量堆叠、暂停计时与手动关闭。页面隐藏时优先显示已获授权的系统通知。点击通知可回到仍连着的房间。

## PWA 与本地诊断

`vite-plugin-pwa@1.2.0` 在 Vite 客户端产物中生成 Workbox Service Worker。预缓存按版本收录同源 HTML、图标和构建资源。RNNoise 权重使用单独的按需缓存。导航回退排除 `/api/*` 和 `/ws/*`。浏览器首次打开应用后可离线访问已缓存外壳。更新由用户确认并在没有活跃房间时应用。只有发起确认的页面监听激活后重新加载。

调试控制台开启后最多在页面内存保存 2000 条日志。API 记录方法、脱敏端点、HTTP 状态和耗时。房间、WebRTC、音频和通知记录结构化状态变化。日志详情使用字段和值白名单，捕获全局错误时仅记录类别。控制台支持筛选、暂停滚动、清空和 JSONL 复制。

打字事件使用现有 `meshchat-chat` DataChannel，格式为 `{type: "chat.typing", roomId, isTyping}`。接收方从通道取得成员 ID，再由成员列表获取昵称。首次输入发送 `true`，持续输入最多每 1.2 秒刷新一次，停止 1.8 秒或发送、清空、失焦、卸载时发送 `false`。远端 3 秒未收到刷新便清除，成员断开时也立即清除。状态仅保留在当前连接内存，拥堵时可丢弃，不参与历史或 ACK。

## ICE 与自定义 TURN

生产环境保留 `stun:stun.cloudflare.com:3478` 进行地址发现，开发环境默认本地直连。ICE 根据可用候选协商 IPv4 或 IPv6 路径。每对成员独立协商，界面读取 WebRTC 统计并显示所选路径、往返时间、丢包、抖动和音频码率。

成员卡片在本地按说话状态分组，两组各自保留原成员顺序。本机使用输入音量判定，静音或 PTT 未按时不参与说话组。连接质量沿用每 3 秒的 WebRTC 采样。RTT ≥ 350 ms、丢包 ≥ 5% 或抖动 ≥ 40 ms 任一达标即记为弱样本。连续两次判为弱，连续三次正常采样判为良好。缺失数据打断计数并保留已判定状态。连接中、重连或失败时质量重置为未知。TURN 路径本身不影响质量判定。排序和质量状态仅用于本机显示。

说话检测每 100 ms 从输入增益之后采样，Enhanced 读取 RNNoise 已处理的信号。远端在播放增益之前采样。每条音轨独立用内部固定的 dBFS 参数判断，进入和退出分别有 200 ms 和 400 ms 的延时。说话状态只控制高亮和排序。

网络设置接收以逗号或空格分隔的 `turn:` / `turns:` 地址及同一组用户名和密码。配置仅供当前页面使用，浏览器直接将这些值装入 ICE Server 配置。没有配置时继续尝试直连，关闭中继授权提示。

- **只直连**。始终使用直连配置。
- **中继前询问**。直连失败后，双方根据各自的设置处理这对成员的中继授权。
- **自动使用中继**。已填写自定义服务器时自动授权。双方授权后加入各自配置的服务器，并执行 ICE Restart。

“应用并测试 TURN”使用单独的临时 PeerConnection，只收集中继候选。测试成功表示当前浏览器取得了中继候选。连接各方的实际媒体路径仍由 ICE 检查决定。

## 配置与迁移

`wrangler.json` 保留 Worker 名称、入口、原兼容日期、React SPA 资源、`/api/*` 和 `/ws/*` 优先交 Worker 的路由、`ROOMS` 与 `ADMISSIONS` 两个绑定。Worker 使用 Web 平台 API，不依赖 Node.js 兼容层。运行 `pnpm cf-typegen` 重新生成绑定类型。

迁移保留原 `v1` 历史，后续 `v2` 删除旧会话对象类及其存储，不触及房间对象命名空间。已存在的房间加载时丢弃旧版授权，保留房名、密码验证值和其他房间设置，仍遵循空房清理规则。旧客户端需刷新后重新加入。 [Cloudflare 迁移文档](https://developers.cloudflare.com/durable-objects/reference/durable-object-class-migrations-legacy/)

GitHub Actions 运行冻结安装、lint、Vitest、部署预检、RNNoise 冒烟测试与虚拟麦克风 Playwright 测试。真实 TURN 独立为手动集成工作流，性能基准通过 `pnpm test:audio:benchmark` 手动运行。发布时使用 `pnpm run deploy` 构建和部署。此次功能没有新增 Durable Object 数据迁移。
