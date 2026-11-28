export const policyName = { direct: "仅使用直连", ask: "中继前询问", auto: "自动使用中继" } as const;
export const roomStatusText = { idle: "已离线", connecting: "正在连接", connected: "信令已连接", reconnecting: "正在重连" } as const;
export const qualityName = { unknown: "未知", good: "连接良好", weak: "连接较弱" } as const;

export const routeName = {
  "IPv4 Direct": "IPv4 直连", "IPv6 Direct": "IPv6 直连", "TURN Relay": "TURN 中继",
  Connecting: "连接中", Reconnecting: "正在重连", Failed: "连接失败", Unknown: "未知",
} as const;

export const rtcStateName = {
  new: "新建", connecting: "连接中", checking: "检查中", connected: "已连接",
  completed: "已完成", disconnected: "已断开", failed: "连接失败", closed: "已关闭",
} as const;
