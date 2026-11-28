import type { MeshSettings } from './types';

export function customTurnServer({ turnUrl, turnUsername, turnPassword }: MeshSettings): RTCIceServer | undefined {
  if (!turnUrl.trim()) return undefined;
  const urls = turnUrl.split(/[\s,]+/).filter(Boolean);
  if (!urls.length || urls.some(url => !/^turns?:(?:\[[0-9a-f:.]+\]|[\w.-]+)(?::\d{1,5})?(?:\?transport=(?:udp|tcp))?$/i.test(url))) {
    throw new Error('请输入有效的 turn: 或 turns: 服务器地址。');
  }
  if (!turnUsername.trim() || !turnPassword) throw new Error('请填写 TURN 用户名和密码。');
  return { urls, username: turnUsername.trim(), credential: turnPassword };
}
