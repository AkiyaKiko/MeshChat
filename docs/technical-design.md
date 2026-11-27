# MeshChat 技术设计书

| 项目 | 内容 |
|---|---|
| 项目名称 | MeshChat |
| 文档版本 | v1.1 |
| 文档状态 | 技术方案设计 |
| 更新日期 | 2026-11-26 |
| 前端 | React + TypeScript + Tailwind CSS |
| 后端 | Cloudflare Workers + Hono |
| 房间管理 | Durable Objects |
| 实时通信 | WebRTC + WebSocket |
| 默认通信模式 | Full Mesh P2P |
| 最大房间人数 | 20 人 |
| 部署平台 | Cloudflare Free |
| 数据存储策略 | 无云端永久用户、房间及聊天数据存储 |

---

# 1. 项目概述

## 1.1 项目背景

MeshChat 是一个基于 WebRTC 的多人实时语音与文字聊天平台。

平台采用房间制组织用户，每个房间对应一个独立的语音和文字聊天室，最多允许 20 人同时加入。

系统默认采用 Full Mesh P2P 架构，用户之间直接建立 WebRTC 连接，尽可能避免中心服务器转发音频和聊天数据。

在网络连接方面，支持 IPv4、IPv6、STUN NAT 穿透以及 TURN 中继。当两个用户无法建立直接连接时，可以根据用户的网络设置和授权情况，使用 Cloudflare Realtime TURN 或用户自定义的 TURN 服务完成通信。

平台使用 Cloudflare Workers + Hono + Durable Objects 负责用户临时会话、房间管理和 WebRTC 信令，不承担默认模式下的音频及聊天数据转发。

## 1.2 核心设计原则

| 原则 | 说明 |
|---|---|
| P2P First | 默认使用点对点通信 |
| Full Mesh | 房间内每两个用户之间建立独立连接 |
| Direct Connection First | 优先 IPv4 / IPv6 直连 |
| Relay on Demand | 仅在必要时使用 TURN |
| User-controlled Relay | 用户可以控制是否允许使用中继 |
| End-to-End Transport Encryption | 使用 WebRTC 原生加密保护语音和数据 |
| No Persistent User Data | 云端不永久保存用户资料 |
| Ephemeral Rooms | 房间只在有成员活动期间存在 |
| No Cloud Chat Storage | 聊天内容不上传至云端持久化保存 |
| Transport Independence | 业务逻辑与媒体传输方式解耦 |

## 1.3 项目目标

1. 实现用户登录和临时用户身份管理。
2. 用户可以创建自己的语音聊天室。
3. 用户可以自定义或随机生成房间内的 Username。
4. 用户可以通过房间链接邀请其他人加入。
5. 房间支持密码保护。
6. 每个房间最多允许 20 人。
7. 每个房间同时提供语音聊天和文字聊天，不设置子频道。
8. 默认使用 Full Mesh P2P。
9. 支持 IPv4 和 IPv6 网络连接。
10. 支持 Cloudflare STUN 和 TURN。
11. 支持用户自行配置 Custom TURN。
12. 直连失败时，根据用户授权启用 TURN。
13. 实时显示每个成员相对于当前用户的连接类型。
14. 支持现代语音聊天所需的降噪、回声消除、自动增益和音频码率控制。
15. 提供网络质量监控和连接诊断。
16. 用户信息、房间状态和聊天记录不进行云端永久保存。
17. 新用户加入房间后，自动向当前在线成员请求之前的聊天记录。

## 1.4 非目标

第一阶段暂不实现：

- 视频聊天。
- 屏幕共享。
- 服务端音频混音。
- 服务端录音。
- SFU 媒体转发。
- 房间子频道。
- 云端永久聊天记录。
- 云端用户资料和永久账号数据库。
- 文件传输。
- 原生 iOS / Android 客户端。

---

# 2. 用户身份与登录设计

## 2.1 用户登录

当前版本要求用户先登录 MeshChat，才能创建或加入房间。

考虑到项目不保存永久用户信息，第一版采用临时会话登录（Ephemeral Session Login）。

这里的登录不是传统的永久账号体系，而是创建一个具有有效期的临时用户身份。

登录流程：

1. 用户打开 MeshChat。
2. 用户进入登录界面。
3. 用户发起登录。
4. Worker 生成一个临时 UserID。
5. Worker 签发具有有效期的 Session Token。
6. 前端保存临时会话信息。
7. 用户可以创建房间或加入其他房间。

Session Token 使用签名机制，Worker 可以在不查询用户数据库的情况下验证身份。

建议：

- 使用随机生成的 UserID。
- Session Token 使用短期有效的签名 Token。
- Token 保存在浏览器 Session Storage 或内存中。
- 不建立永久用户数据库。
- 用户退出登录时清除本地 Session。
- Token 过期后重新登录。

用户资料不写入 D1，也不写入其他永久云端数据库。

## 2.2 UserID 与 ParticipantID

每个用户登录后获得一个临时 UserID。

用户加入房间时，生成房间内唯一的 ParticipantID。

唯一标识由 RoomID 和 UserID 组合：

```typescript
interface ParticipantIdentity {
  roomId: string;
  userId: string;
  participantId: string;
}
```

例如：

```text
RoomID: room-123
UserID: user-456

ParticipantID:
room-123:user-456
```

唯一性规则：

- 同一个用户在不同房间拥有不同的 ParticipantID。
- 同一个房间内，每个 UserID 只能对应一个有效 ParticipantID。
- ParticipantID 用于 WebRTC PeerConnection、聊天消息和房间成员管理。
- UserID 只在临时会话有效期内存在。
- 不使用 Username 作为身份标识。

## 2.3 Username

用户进入房间时，可以选择自己的 Username。

支持：

- 自定义 Username。
- 随机生成 Username。
- 进入不同房间时使用不同 Username。
- 在房间内修改 Username。

例如：

```text
UserID: user-456

Room A:
Username: Alice

Room B:
Username: Player_082
```

Username 仅作为显示名称，不承担身份认证作用。

建议：

- 最大长度 24 个字符。
- 不允许空字符串。
- 进行 HTML 转义和输入校验。
- 同名用户可以存在，通过 ParticipantID 区分。
- Username 仅保存在当前房间的临时状态中。

---

# 3. 房间系统设计

## 3.1 房间基本概念

一个房间就是一个完整的语音和文字聊天室。

不设置房间内的子频道，也不区分语音频道和文字频道。

每个房间包含：

- 一个房间标识。
- 一个房间名称。
- 一个房主。
- 最多 20 名成员。
- 一个语音聊天空间。
- 一个文字聊天空间。
- 一个房间密码（可选）。

## 3.2 房间功能列表

| 功能 | 说明 | 优先级 |
|---|---|---|
| 创建房间 | 用户创建新的聊天室 | P0 |
| 自定义房间名称 | 设置房间名称 | P0 |
| 随机生成房间 ID | 创建时生成随机标识 | P0 |
| 设置 Username | 自定义房间内名称 | P0 |
| 随机 Username | 自动生成显示名称 | P0 |
| 分享房间链接 | 生成邀请 URL | P0 |
| 房间密码 | 创建时设置可选密码 | P0 |
| 修改房间密码 | 房主可以修改密码 | P1 |
| 加入房间 | 通过分享链接进入 | P0 |
| 退出房间 | 主动退出 | P0 |
| 房间成员列表 | 显示所有在线用户 | P0 |
| 房间人数 | 实时显示在线人数 | P0 |
| 人数限制 | 最多 20 人 | P0 |
| 房主身份 | 创建房间的用户为房主 | P0 |
| 踢出成员 | 房主移除成员 | P1 |
| 锁定房间 | 禁止新用户加入 | P1 |
| 自动销毁 | 所有人退出后销毁房间数据 | P0 |

## 3.3 房间分享链接

每个房间创建时生成随机 RoomID。

分享格式：

```text
https://meshchat.example.com/room/{roomId}
```

用户打开链接后：

1. 检查是否存在有效房间。
2. 如果房间有密码，要求输入密码。
3. 验证通过后进入 Username 设置界面。
4. 用户确认后加入房间。
5. 建立 WebSocket 和 WebRTC 连接。

RoomID 使用足够高熵的随机标识，避免通过猜测访问房间。

房间密码不应该直接放入 URL，也不能作为 URL Query 参数传递。

## 3.4 房间密码

房间创建者可以选择是否设置密码。

| 房间类型 | 加入要求 |
|---|---|
| 公开链接房间 | 持有有效房间链接即可加入 |
| 密码保护房间 | 必须提供正确密码 |
| 锁定房间 | 禁止新成员加入 |

密码处理：

- 密码通过 HTTPS 提交。
- Worker 不记录密码日志。
- DO 只保存带随机 Salt 的密码验证信息。
- 使用安全的密码哈希机制。
- 对密码验证接口进行限流。
- 密码修改后，后续加入必须使用新密码。

房间密码只用于访问控制，不直接作为 WebRTC 的媒体加密密钥。

## 3.5 房间生命周期

房间是临时存在的，不进行永久保存。

生命周期：

```mermaid
flowchart TD
    A["用户创建房间"]
    B["创建 Room Durable Object"]
    C["用户加入房间"]
    D["多人在线聊天"]
    E["成员退出"]
    F{"是否还有其他成员？"}
    G["继续运行房间"]
    H["启动清理计时器"]
    I{"宽限期内是否有人重新加入？"}
    J["恢复房间"]
    K["删除房间全部临时数据"]
    L["Room ID 失效"]

    A --> B --> C --> D --> E --> F
    F -->|Yes| G --> D
    F -->|No| H --> I
    I -->|Yes| J --> D
    I -->|No| K --> L
```

建议最后一名成员离开后设置 30～60 秒的重新加入宽限期，防止网络短暂中断造成房间立即销毁。

宽限期结束后：

- 删除房间成员信息。
- 删除 Username。
- 删除房间密码验证信息。
- 删除房间配置。
- 删除临时会话关联信息。
- 房间分享链接失效。
- 不保存聊天记录。

DO 使用 Alarm 完成延迟清理。

注意：DO 的持久化存储虽然属于 Cloudflare Durable Objects Storage，但在这里仅作为房间活动期间的临时状态存储，清理后不保留房间内容。

---

# 4. 数据存储与隐私设计

## 4.1 总体原则

MeshChat 不保存永久用户资料、房间内容和聊天内容。

第一版不使用 D1 作为业务持久化数据库。

| 数据 | 云端存储 | 客户端存储 |
|---|---|---|
| UserID | 临时 | Session Storage |
| Username | 房间活动期间临时保存 | 内存 |
| RoomID | 房间活动期间临时保存 | 可保存在分享链接 |
| 房间配置 | 临时 | 当前页面状态 |
| 房间成员 | 临时 | 当前页面状态 |
| 房间密码验证信息 | 临时 | 不保存明文 |
| 聊天内容 | 不保存 | 内存 |
| 历史聊天记录 | 不保存 | 内存 |
| 音频数据 | 不保存 | 实时处理 |
| TURN 临时凭证 | 不永久保存 | 连接期间内存 |
| 用户音频设置 | 不保存 | 本地设置 |

## 4.2 Cloudflare 数据处理

Cloudflare Workers 和 Durable Objects 只处理必要的运行时数据。

Durable Objects 可以使用内部 Storage 保存活动房间的临时状态，以支持 Hibernation 和实例恢复。

房间结束时清理对应数据。

不使用：

- D1 用户表。
- D1 房间表。
- 云端聊天消息表。
- 云端用户资料表。
- 云端音频存储。

## 4.3 聊天记录存储

默认不使用 IndexedDB 保存聊天记录。

聊天记录保存在客户端内存中。

原因：

1. 不需要云端保存聊天数据。
2. 不需要长期保存本地聊天数据。
3. 用户离开房间后可以清理本地记录。
4. 新用户可以从当前在线的其他成员处获取历史记录。

当用户退出房间时，清理对应房间的本地消息缓存。

如果用户刷新页面或浏览器关闭，内存中的聊天记录可能丢失。

新用户只能从当前仍然在线、并且仍然持有聊天记录的成员处获取历史消息。

---

# 5. 聊天记录同步设计

## 5.1 基本原则

新用户加入房间后，自动向当前房间内的其他成员请求历史聊天记录。

聊天历史不经过 Cloudflare，也不经过服务器持久化。

传输方式：

RTCDataChannel。

每个 PeerConnection 都有独立的 DataChannel。

新用户可以向所有当前在线成员发送历史记录请求。

## 5.2 历史记录同步流程

```mermaid
sequenceDiagram
    participant N as New User
    participant DO as Room DO
    participant A as Existing User A
    participant B as Existing User B

    N->>DO: room.join
    DO-->>N: room.snapshot
    DO-->>A: participant.joined
    DO-->>B: participant.joined

    A->>N: WebRTC DataChannel Established
    B->>N: WebRTC DataChannel Established

    N->>A: chat.history.request
    N->>B: chat.history.request

    A-->>N: chat.history.batch
    B-->>N: chat.history.batch

    N->>N: Merge and Deduplicate
    N->>N: Display Chat History
```

## 5.3 历史消息请求

```typescript
interface ChatHistoryRequest {
  type: "chat.history.request";

  roomId: string;
  requesterId: string;

  limit: number;
  before?: number;
}
```

## 5.4 历史消息响应

```typescript
interface ChatHistoryBatch {
  type: "chat.history.batch";

  roomId: string;
  senderId: string;

  messages: ChatMessage[];

  hasMore: boolean;
}
```

## 5.5 消息结构

```typescript
interface ChatMessage {
  id: string;

  roomId: string;
  senderId: string;

  username: string;

  content: string;

  createdAt: number;

  type: "text" | "system";
}
```

消息 ID 使用 UUID。

收到历史记录后，根据 Message ID 去重。

多个成员可能发送重复的消息，因此需要合并。

建议第一版：

- 自动同步最近 100 条消息。
- 每次响应不超过 256 KB。
- 大批量消息分块发送。
- 通过 DataChannel 的 bufferedAmount 控制发送速率。
- 历史同步完成后再展示完整聊天记录。
- 同步失败不影响正常加入语音房间。

默认允许在线成员共享历史记录，但可以在设置中关闭自动共享。

## 5.6 历史记录的限制

由于不使用服务器保存聊天内容：

- 新用户只能获得当前在线成员仍然保留的记录。
- 如果所有之前的成员都离开，历史消息将无法恢复。
- 如果所有成员都刷新页面或关闭浏览器，历史记录将丢失。
- 无法保证历史消息完整性。
- 多个成员的消息可能存在时间顺序差异。

这是无云端持久化 P2P 聊天模式的预期行为。

---

# 6. 加密与密钥管理设计

## 6.1 加密目标

MeshChat 的语音和文字通信必须加密。

要求：

1. 音频不能以明文形式通过网络传输。
2. 文字聊天不能以明文形式通过网络传输。
3. TURN 中继服务器不能解密音频和聊天内容。
4. Cloudflare Workers 不接收音频和聊天内容。
5. SDP 和 ICE 信令通过 TLS 保护。
6. 加密密钥不能通过普通 HTTP 或 WebSocket 明文传输。
7. 不将媒体加密密钥保存到 Cloudflare。

## 6.2 加密技术分层

| 通信层 | 加密方式 | 作用 |
|---|---|---|
| HTTP API | HTTPS / TLS 1.2+ | 保护 API 请求 |
| WebSocket | WSS / TLS 1.2+ | 保护信令通信 |
| WebRTC 音频 | DTLS-SRTP | 音频端到端传输加密 |
| WebRTC DataChannel | DTLS | 文字及数据传输加密 |
| TURN 连接 | UDP / TCP / TLS | 保护客户端到 TURN 的传输链路 |

## 6.3 语音加密

WebRTC 原生强制使用 DTLS-SRTP 保护音频和视频数据。

密钥建立流程：

1. 两个用户通过 WebSocket 交换 SDP。
2. SDP 中包含 DTLS Certificate Fingerprint。
3. 双方建立 ICE 连接。
4. 双方通过 DTLS Handshake 协商密钥。
5. 从 DTLS 协商结果派生 SRTP 密钥。
6. 使用 SRTP 加密音频。
7. 对端解密并播放音频。

重要：

- 不需要自行生成 SRTP 密钥。
- 不需要通过 Worker 传递媒体密钥。
- SDP 中交换的是证书指纹等协商信息，不是实际的媒体密钥。
- DTLS 密钥在两个 Peer 之间协商。
- TURN 只转发加密数据，不能解密音频。

## 6.4 文字聊天加密

RTCDataChannel 原生使用 DTLS 加密。

因此：

- 普通文字消息通过 DataChannel 发送。
- 历史消息通过 DataChannel 同步。
- 消息内容不会经过 Worker。
- TURN 中继也无法读取聊天内容。

## 6.5 TLS 与 WebRTC DTLS 的关系

需要区分两种加密：

**TLS：**

保护浏览器与 Cloudflare 之间的 HTTPS 和 WSS 通信。

**DTLS：**

保护两个 WebRTC Peer 之间的音频和 DataChannel 通信。

二者不是同一条加密连接。

实际架构：

```text
Browser A
   |
   | WSS / TLS
   v
Cloudflare Worker
   |
   | WSS / TLS
   v
Browser B


Browser A
   |
   | DTLS-SRTP
   | Encrypted Audio
   |
   v
Browser B
```

即使 A 和 B 使用 TURN，音频仍然由 A 和 B 之间的 DTLS-SRTP 保护。

## 6.6 信令安全与身份验证的边界

WSS 可以防止普通网络中间人篡改信令。

但是，TLS 终止于 Cloudflare，不能单独证明 Cloudflare 自身无法主动替换 SDP 中的 DTLS Fingerprint。

WebRTC 标准也指出，如果需要防御恶意信令服务器的主动中间人攻击，需要额外的身份验证机制。

因此第一版的安全模型为：

- 信任 Cloudflare 作为房间信令协调方。
- 使用 WSS 保护信令链路。
- 使用 WebRTC DTLS-SRTP 保护媒体。
- 使用 DataChannel DTLS 保护聊天。
- TURN 不具备读取媒体内容的能力。

后续可以增加：

- 临时身份密钥对。
- SDP Fingerprint 签名。
- Short Authentication String（SAS）验证。
- 用户之间的密钥指纹验证。

用于进一步防止恶意信令服务进行主动 MITM。

第一版不自行实现音频加密算法，也不尝试通过 JavaScript 获取 WebRTC 内部 SRTP 密钥。

## 6.7 房间密码与媒体加密的关系

房间密码只用于控制谁能够加入房间。

房间密码不直接作为音频或聊天加密密钥。

媒体加密仍然由 WebRTC DTLS 完成。

未来如果需要进一步实现独立于信令服务的应用层 E2EE，可以另外设计房间密钥管理和成员密钥轮换机制。

---

# 7. WebRTC P2P 网络架构

## 7.1 Full Mesh

房间内每两个用户建立一条独立 PeerConnection。

连接数量：

\[
Connections = \frac{N(N-1)}{2}
\]

每个用户维护：

\[
Connections_{client}=N-1
\]

20 人房间：

- 整个房间最多 190 条 PeerConnection。
- 每个客户端最多 19 条 PeerConnection。
- 每个客户端最多发送 19 路音频。
- 每个客户端最多接收 19 路音频。

## 7.2 PeerConnection 管理

每个远端用户对应一个 PeerConnection。

```text
PeerConnectionManager
├── User A
│   ├── RTCPeerConnection
│   ├── Audio Track
│   └── RTCDataChannel
│
├── User B
│   ├── RTCPeerConnection
│   ├── Audio Track
│   └── RTCDataChannel
│
└── User C
    ├── RTCPeerConnection
    ├── Audio Track
    └── RTCDataChannel
```

PeerConnection 同时负责：

- 音频传输。
- DataChannel 文字聊天。
- ICE 连接。
- DTLS 加密。
- 连接质量统计。

## 7.3 连接建立

1. 用户加入房间。
2. DO 广播 `participant.joined`。
3. 新用户和已有成员分别创建 PeerConnection。
4. 建立 DataChannel。
5. 添加本地音频 Track。
6. 交换 SDP Offer / Answer。
7. 交换 ICE Candidate。
8. ICE 检查 IPv4 和 IPv6 候选地址。
9. 选择可用连接路径。
10. DTLS 握手。
11. 开始音频和数据通信。

建议采用 Perfect Negotiation 处理双方同时发起 Offer 的情况。

---

# 8. IPv4 / IPv6 / STUN / TURN

## 8.1 默认 ICE 配置

```typescript
const rtcConfiguration: RTCConfiguration = {
  iceServers: [
    {
      urls: "stun:stun.cloudflare.com:3478",
    },
  ],

  iceTransportPolicy: "all",

  bundlePolicy: "max-bundle",
};
```

默认不配置 TURN，首先尝试直连。

浏览器自动收集：

- IPv4 Host Candidate。
- IPv6 Host Candidate。
- IPv4 Server Reflexive Candidate。
- IPv6 Server Reflexive Candidate。
- Peer Reflexive Candidate。

最终连接结果以 ICE Connectivity Checks 为准。

## 8.2 TURN Provider

支持：

- Cloudflare Realtime TURN。
- 用户自定义 TURN。

Custom TURN 兼容：

- Coturn。
- Pion TURN。
- 其他兼容标准 TURN 协议的服务。

## 8.3 连接策略

提供：

| 策略 | 说明 |
|---|---|
| Direct Only | 只允许直连 |
| Ask Before Relay | 直连失败时询问 |
| Automatic Relay | 直连失败后自动尝试中继 |

默认使用 Ask Before Relay。

## 8.4 连接级别的 TURN 判断

TURN 不是房间级别的开关。

每一对用户独立判断。

例如：

```text
Room A
|
+-- User A <---- IPv6 P2P ----> User B
|
+-- User A <---- IPv4 P2P ----> User C
|
+-- User A <---- TURN --------> User D
|
+-- User B <---- TURN --------> User D
```

同一个房间可以同时存在：

- IPv4 P2P。
- IPv6 P2P。
- TURN Relay。

如果一方使用 TURN 后仍然无法建立连接，可以在双方同意的情况下尝试双端 TURN。

Cloudflare TURN 的客户端接入支持 IPv4 和 IPv6，但目前只提供 IPv4 Relay Address。因此严格 IPv6-only 用户可能需要双端中继，或者使用支持 IPv6 Relay Address 的自定义 TURN 服务。

## 8.5 TURN 动态配置

```typescript
async function enableRelay(
  pc: RTCPeerConnection,
  iceServers: RTCIceServer[]
) {
  pc.setConfiguration({
    ...pc.getConfiguration(),
    iceServers,
    iceTransportPolicy: "all",
  });

  pc.restartIce();
}
```

重新执行 SDP / ICE 协商后，由浏览器重新选择可用的 Candidate Pair。

---

# 9. 网络连接状态展示

## 9.1 连接类型

每个成员相对于当前用户显示独立连接类型。

| 类型 | 显示 |
|---|---|
| IPv4 直连 | IPv4 Direct |
| IPv6 直连 | IPv6 Direct |
| TURN 中继 | TURN Relay |
| 连接中 | Connecting |
| 暂时断开 | Reconnecting |
| 连接失败 | Failed |
| 无法判断 | Unknown |

例如：

```text
Gaming Room

Alice       IPv6 Direct       Connected
Bob         IPv4 Direct       Connected
Charlie     TURN Relay        Connected
David       Connecting        Checking ICE
Eric        Reconnecting      Disconnected
```

连接方式必须以当前 PeerConnection 的实际选中 Candidate Pair 为依据。

## 9.2 WebRTC Stats

使用：

`RTCPeerConnection.getStats()`

获取：

- selectedCandidatePairId。
- localCandidateId。
- remoteCandidateId。
- candidateType。
- protocol。
- address family。
- currentRoundTripTime。
- packetsLost。
- jitter。
- bytesSent。
- bytesReceived。
- availableOutgoingBitrate（如提供）。

判断逻辑：

1. 找到当前选中的 Candidate Pair。
2. 获取本地和远端 Candidate。
3. 如果任意一端为 relay，显示 TURN Relay。
4. 如果不是 relay，根据地址族判断 IPv4 / IPv6。
5. 如果浏览器不提供足够信息，显示 Unknown。

不在 UI 中显示真实 IP 地址。

## 9.3 网络质量

| 指标 | 用途 |
|---|---|
| RTT | 网络延迟 |
| Packet Loss | 丢包率 |
| Jitter | 抖动 |
| Audio Bitrate | 实际音频码率 |
| Connection Type | 当前连接类型 |
| ICE State | 连接状态 |

建议每 2～5 秒更新一次统计信息。

---

# 10. 音频系统

## 10.1 音频技术

| 技术 | 用途 |
|---|---|
| Opus | 音频编码 |
| WebRTC Audio Processing | 音频预处理 |
| AEC | 回声消除 |
| NS | 噪声抑制 |
| AGC | 自动增益 |
| DTX | 静音期间减少数据发送 |
| FEC | 丢包恢复辅助 |
| Web Audio API | 音量控制和分析 |

## 10.2 麦克风采集

默认配置：

```typescript
const audioConstraints: MediaTrackConstraints = {
  channelCount: {
    ideal: 1,
  },

  echoCancellation: {
    ideal: true,
  },

  noiseSuppression: {
    ideal: true,
  },

  autoGainControl: {
    ideal: true,
  },
};
```

所有音频采集只维护一个本地 MediaStream。

同一条音频 Track 共享给所有 PeerConnection。

## 10.3 音频质量设置

| 模式 | 目标最大码率 |
|---|---:|
| Economy | 16 Kbps |
| Standard | 24 Kbps |
| Clear | 32 Kbps |
| High | 48 Kbps |
| Custom | 16～64 Kbps |
| Adaptive | 自动调整 |

码率通过 `RTCRtpSender.setParameters()` 设置。

每个 PeerConnection 的音频 Sender 都需要同步用户设置。

注意：

- 目标码率不等于实际恒定码率。
- 最终码率还受浏览器和网络拥塞控制影响。
- Adaptive 模式可以根据 RTT、丢包和可用带宽调整码率。

## 10.4 音频设置列表

| 功能 | 默认 | 用户可调节 |
|---|---|---|
| 麦克风选择 | 系统默认 | 是 |
| 音频输出设备 | 系统默认 | 浏览器支持时 |
| 麦克风开关 | 开启 | 是 |
| Push-to-Talk | 关闭 | 是 |
| Echo Cancellation | 开启 | 是 |
| Noise Suppression | 开启 | 是 |
| Auto Gain Control | 开启 | 是 |
| DTX | 开启或浏览器默认 | 视支持情况 |
| Audio Bitrate | Adaptive | 是 |
| Input Volume | 默认 | 是 |
| Output Volume | 默认 | 是 |
| Per-user Volume | 100% | 是 |

## 10.5 音量控制

使用 Web Audio API 的 GainNode 实现每个远端用户独立音量控制。

每个用户拥有独立的播放链：

```text
Remote MediaStream
       |
       v
MediaStreamAudioSourceNode
       |
       v
GainNode
       |
       v
Audio Destination
```

支持：

- 单用户音量调节。
- 单用户静音。
- 全局 Deafen。
- 当前说话人高亮。
- 输入音量指示器。

## 10.6 降噪

第一版使用浏览器内置 WebRTC Audio Processing。

后续可以考虑 RNNoise WASM 等更高级的降噪方案。

需要注意：

- 浏览器的降噪实现因平台而异。
- 某些设备可能不支持全部音频处理参数。
- 应通过 `getSupportedConstraints()` 和 `getSettings()` 检查实际能力。

---

# 11. 文字聊天

## 11.1 传输方式

使用 RTCDataChannel。

每个 PeerConnection 建立一个可靠、有序的聊天 DataChannel。

```typescript
const channel = pc.createDataChannel(
  "meshchat-chat",
  {
    ordered: true,
  }
);
```

不设置最大重传次数，使用可靠传输。

## 11.2 聊天功能

| 功能 | 说明 |
|---|---|
| 实时文字聊天 | P2P 发送 |
| Emoji | 表情支持 |
| Username 显示 | 显示消息发送者 |
| 时间显示 | 消息时间 |
| 消息去重 | Message ID |
| 消息历史同步 | 新成员加入时自动请求 |
| 消息确认 | 记录各 Peer 的接收状态 |
| 本地缓存 | 内存保存 |
| 自动清理 | 退出房间时清除 |
| Markdown | 后续扩展 |

## 11.3 消息发送

```text
User A
  |
  +---- DataChannel ----> User B
  |
  +---- DataChannel ----> User C
  |
  +---- DataChannel ----> User D
```

所有聊天消息都通过现有 PeerConnection 的 DataChannel 发送。

Cloudflare Worker 不参与聊天内容的广播。

---

# 12. 用户界面功能列表

## 12.1 登录页面

- 临时会话登录。
- 登录状态。
- 会话过期提示。
- 退出登录。

## 12.2 首页

- 创建房间。
- 加入房间。
- 输入房间链接。
- 最近访问的房间（仅本地记录，可选）。

## 12.3 创建房间

- 设置房间名称。
- 设置 Username。
- 随机生成 Username。
- 设置房间密码。
- 设置房间人数上限（最大 20）。
- 创建并生成分享链接。

## 12.4 房间页面

- 房间名称。
- 房间成员列表。
- 当前在线人数。
- 每个成员的 Username。
- 每个成员的麦克风状态。
- 当前说话人指示。
- 每个成员的连接类型。
- 网络质量。
- 文字聊天。
- 聊天历史同步。
- 邀请链接复制。
- 房间设置。
- 退出房间。

## 12.5 音频设置

- 输入设备选择。
- 输出设备选择。
- 麦克风测试。
- 输入音量。
- 输出音量。
- 降噪开关。
- 回声消除开关。
- 自动增益开关。
- 音频码率。
- 自适应码率。
- Push-to-Talk。

## 12.6 网络设置

- Direct Only。
- Ask Before Relay。
- Automatic Relay。
- Cloudflare TURN。
- Custom TURN。
- TURN 服务测试。
- 当前连接类型。
- 网络诊断。
- IPv4 / IPv6 能力展示。

---

# 13. Backend 项目结构

```text
worker/
│
├── index.ts
│
├── routes/
│   ├── auth.ts
│   ├── rooms.ts
│   ├── turn.ts
│   └── health.ts
│
├── durable-objects/
│   └── RoomDurableObject.ts
│
├── services/
│   ├── AuthService.ts
│   ├── RoomService.ts
│   ├── InviteService.ts
│   └── TurnCredentialService.ts
│
├── middleware/
│   ├── auth.ts
│   ├── rate-limit.ts
│   └── validation.ts
│
└── schemas/
    ├── auth.ts
    ├── room.ts
    └── signaling.ts
```

## 13.1 API

| API | 方法 | 用途 |
|---|---|---|
| `/api/auth/session` | POST | 创建临时登录会话 |
| `/api/auth/session` | DELETE | 结束当前会话 |
| `/api/rooms` | POST | 创建房间 |
| `/api/rooms/:id` | GET | 查询活动房间 |
| `/api/rooms/:id` | DELETE | 关闭房间 |
| `/api/rooms/:id/join` | POST | 加入房间 |
| `/api/rooms/:id/leave` | POST | 退出房间 |
| `/api/rooms/:id/invites` | POST | 创建邀请链接 |
| `/api/turn/cloudflare/credentials` | POST | 获取 Cloudflare TURN 临时凭证 |
| `/api/health` | GET | 健康检查 |
| `/ws/rooms/:id` | GET | WebSocket 信令连接 |

## 13.2 不使用 D1

当前版本不需要 D1。

原因：

- 不保存永久用户资料。
- 不保存永久房间信息。
- 不保存聊天记录。
- 不需要历史用户查询。
- 房间状态全部由 Durable Objects 临时管理。

这样可以减少数据库设计、读写操作和数据清理工作。

---

# 14. 项目目录设计

```text
meshchat/
│
├── src/                              # React Frontend
│   │
│   ├── app/
│   │   ├── App.tsx
│   │   ├── router.tsx
│   │   └── providers.tsx
│   │
│   ├── pages/
│   │   ├── LoginPage.tsx
│   │   ├── HomePage.tsx
│   │   ├── CreateRoomPage.tsx
│   │   ├── RoomPage.tsx
│   │   └── SettingsPage.tsx
│   │
│   ├── features/
│   │   ├── auth/
│   │   ├── rooms/
│   │   ├── participants/
│   │   ├── voice/
│   │   ├── chat/
│   │   ├── network/
│   │   └── settings/
│   │
│   ├── core/
│   │   ├── api/
│   │   │
│   │   ├── signaling/
│   │   │   ├── SignalingClient.ts
│   │   │   ├── SignalingProtocol.ts
│   │   │   └── SignalingEvents.ts
│   │   │
│   │   ├── media/
│   │   │   └── mesh/
│   │   │       ├── MeshProvider.ts
│   │   │       ├── PeerManager.ts
│   │   │       ├── PeerConnection.ts
│   │   │       ├── NegotiationManager.ts
│   │   │       ├── IceManager.ts
│   │   │       ├── RelayManager.ts
│   │   │       ├── ConnectionPolicy.ts
│   │   │       └── ConnectionDiagnostics.ts
│   │   │
│   │   ├── audio/
│   │   │   ├── AudioManager.ts
│   │   │   ├── MicrophoneManager.ts
│   │   │   ├── AudioDeviceManager.ts
│   │   │   ├── AudioProcessing.ts
│   │   │   └── AudioLevelMonitor.ts
│   │   │
│   │   ├── messaging/
│   │   │   ├── DataChannelManager.ts
│   │   │   ├── MessageManager.ts
│   │   │   ├── HistorySync.ts
│   │   │   └── MessageBuffer.ts
│   │   │
│   │   └── security/
│   │       ├── SessionManager.ts
│   │       └── TransportSecurity.ts
│   │
│   ├── components/
│   │   ├── ui/
│   │   ├── layout/
│   │   └── common/
│   │
│   ├── stores/
│   │   ├── authStore.ts
│   │   ├── roomStore.ts
│   │   ├── participantStore.ts
│   │   ├── connectionStore.ts
│   │   └── settingsStore.ts
│   │
│   ├── hooks/
│   └── lib/
│
├── worker/
│   ├── index.ts
│   ├── routes/
│   ├── services/
│   ├── middleware/
│   ├── schemas/
│   └── durable-objects/
│
├── shared/
│   ├── types/
│   ├── schemas/
│   ├── protocols/
│   └── constants/
│
├── tests/
│   ├── unit/
│   ├── integration/
│   └── e2e/
│
├── public/
│
├── package.json
├── pnpm-workspace.yaml
├── tsconfig.json
├── vite.config.ts
└── wrangler.jsonc
```

---

# 15. 测试方案

## 15.1 功能测试

| 测试项目 | 预期结果 |
|---|---|
| 用户登录 | 创建临时会话 |
| 用户退出 | 清除当前会话 |
| 创建房间 | 成功 |
| 自定义 Username | 正常显示 |
| 随机 Username | 正常生成 |
| 分享房间链接 | 可以加入 |
| 房间密码 | 正确密码允许加入 |
| 错误密码 | 拒绝加入 |
| 房间人数 20 | 允许加入 |
| 第 21 人 | 拒绝加入 |
| 房间成员退出 | 实时同步 |
| 所有用户退出 | 清理房间数据 |
| 新用户加入 | 自动请求历史消息 |
| 历史消息同步 | 正常合并和去重 |
| 聊天内容 | 不经过 Worker |
| 语音传输 | 正常加密 |

## 15.2 网络测试

| 测试环境 | 预期结果 |
|---|---|
| IPv4 双栈用户 | IPv4 直连 |
| IPv6 双栈用户 | IPv6 直连 |
| IPv4 NAT 用户 | 尝试 STUN 打洞 |
| IPv6 Only 用户 | 尝试 IPv6 直连 |
| IPv4 / IPv6 混合 | 自动尝试可用路径 |
| 直连失败 | 询问是否启用 TURN |
| Cloudflare TURN | 可以建立中继 |
| Custom TURN | 可以建立中继 |
| 双端 TURN | 支持跨地址族回退 |
| TURN 拒绝 | 不使用中继 |
| TURN 凭证过期 | 重新获取凭证并恢复连接 |

## 15.3 性能测试

测试房间人数：

- 2 人。
- 5 人。
- 10 人。
- 15 人。
- 20 人。

主要指标：

- CPU 使用率。
- 内存使用量。
- 音频延迟。
- RTT。
- Packet Loss。
- Jitter。
- 实际音频码率。
- PeerConnection 数量。
- 浏览器响应速度。
- 移动设备耗电。
- 连续 8 小时运行稳定性。

## 15.4 安全测试

- HTTPS / WSS 是否强制启用。
- 房间密码是否泄漏到 URL 或日志。
- Worker 是否暴露长期 TURN 密钥。
- TURN 凭证是否过期。
- WebRTC 是否使用 DTLS-SRTP。
- DataChannel 是否启用 DTLS。
- TURN 是否只能转发加密内容。
- 聊天内容是否意外进入 Worker 日志。
- 房间销毁后 DO 临时数据是否清理。
- 用户退出后临时 Username 是否清理。
- 历史消息是否仅通过加密 DataChannel 传输。

---

# 16. 开发阶段规划

## Phase 1：项目基础设施

- React + TypeScript + Vite。
- Tailwind CSS。
- shadcn/ui。
- Cloudflare Workers。
- Hono。
- Durable Objects。
- Wrangler 本地开发环境。

## Phase 2：用户与房间

- 临时登录。
- Session Token。
- UserID。
- Username。
- 随机 Username。
- 房间创建。
- 房间分享链接。
- 房间密码。
- 房间人数限制。
- 房间生命周期。
- 自动清理。

## Phase 3：WebSocket 信令

- WebSocket。
- Durable Objects Hibernation。
- Room Presence。
- Participant Management。
- SDP Offer / Answer。
- ICE Candidate。
- 房间事件广播。
- 断线重连。

## Phase 4：WebRTC Mesh

- 麦克风采集。
- PeerConnection。
- Perfect Negotiation。
- IPv4。
- IPv6。
- STUN。
- 多人 Mesh。
- 连接状态管理。

## Phase 5：TURN

- Cloudflare TURN。
- 临时凭证。
- TURN 授权。
- ICE Restart。
- Custom TURN。
- 双端 TURN。
- 网络路径显示。

## Phase 6：文字聊天

- RTCDataChannel。
- 消息广播。
- 消息去重。
- 历史消息请求。
- 历史消息同步。
- 内存消息缓存。
- 退出房间时清理。

## Phase 7：音频系统

- Opus。
- 音频码率调节。
- 自适应码率。
- 降噪。
- 回声消除。
- 自动增益。
- DTX。
- FEC。
- Push-to-Talk。
- 音频设备管理。
- 独立用户音量。

## Phase 8：安全与优化

- TLS。
- DTLS-SRTP。
- DataChannel DTLS。
- 房间密码安全。
- TURN 凭证安全。
- 网络诊断。
- 20 人压力测试。
- 长时间运行测试。

## Phase 9：正式发布

- UI 完善。
- 移动端适配。
- 浏览器兼容性。
- CI/CD。
- Cloudflare 部署。
- 监控和错误处理。

---

# 17. 最终技术方案

| 模块 | 技术 |
|---|---|
| 前端框架 | React |
| 编程语言 | TypeScript |
| 构建工具 | Vite |
| 样式 | Tailwind CSS |
| UI | shadcn/ui |
| 状态管理 | Zustand |
| API 数据 | TanStack Query |
| 数据验证 | Zod |
| 后端运行时 | Cloudflare Workers |
| 后端框架 | Hono |
| 房间管理 | Durable Objects |
| 数据库 | 第一版不使用 D1 |
| 用户登录 | 临时 Session Token |
| 信令 | WebSocket |
| 语音通信 | WebRTC |
| 音频编码 | Opus |
| 音频处理 | WebRTC Audio Processing |
| 文字聊天 | RTCDataChannel |
| 网络穿透 | ICE + STUN |
| IPv4 | WebRTC ICE |
| IPv6 | WebRTC ICE |
| 默认 TURN | Cloudflare Realtime TURN |
| 自定义 TURN | Custom TURN / Coturn |
| 音频加密 | DTLS-SRTP |
| 文字加密 | DTLS |
| API 加密 | HTTPS / TLS |
| 信令加密 | WSS / TLS |
| 本地聊天缓存 | 内存 |
| 网络诊断 | WebRTC getStats |
| 测试 | Vitest + Playwright |
| 部署 | Cloudflare Workers |

# 18. 项目最终定位

MeshChat 是一个以 Full Mesh P2P 为核心的临时多人语音和文字聊天平台。

核心通信理念：

**Peer-to-peer by default. Relay only when necessary.**

默认情况下：

- 用户通过临时会话登录。
- 用户创建或加入一个独立聊天室。
- Username 可以自定义或随机生成。
- 房间通过链接分享。
- 房间可以设置密码。
- 房间最多 20 人。
- 每个房间只有一个语音和文字聊天空间。
- 用户之间直接建立 WebRTC P2P 连接。
- 支持 IPv4 和 IPv6。
- 音频和聊天内容通过 WebRTC 加密传输。
- 新用户通过 P2P DataChannel 向现有成员请求历史消息。
- Cloudflare 只负责用户临时会话、房间管理和信令。

当直连失败时：

- 使用 STUN 和 ICE 检查连接。
- 根据用户设置和授权启用 TURN。
- 支持 Cloudflare Realtime TURN。
- 支持用户自定义 TURN。
- 必要时使用双端 TURN。
- 不影响房间内其他已经建立的 P2P 连接。

数据生命周期：

- 不保存永久用户资料。
- 不保存永久房间信息。
- 不保存云端聊天记录。
- 房间活动期间仅保留必要的临时状态。
- 所有成员退出并超过清理宽限期后，删除房间临时数据。
- 客户端聊天历史仅保存在当前运行会话的内存中。

**MeshChat 的核心目标是提供一个轻量、低成本、隐私优先、默认完全 P2P 的多人实时聊天平台，同时保留未来扩展其他媒体传输方式的能力。**