import { useI18n } from "../i18n";
import { useEffect, useState } from "react";
import { Dice5, KeyRound, UsersRound } from "lucide-react";
import { randomUsername, type MeshChat, type RoomInfo } from "../state/useMeshChat";
import { Button } from "./ui/Button";

export function Admission({ app, roomId, onDone }: { app: MeshChat; roomId?: string; onDone(): void }) {
  const { t, language } = useI18n();
  const [name, setName] = useState("");
  const [username, setUsername] = useState(() => randomUsername(language));
  const [password, setPassword] = useState("");
  const [maxMembers, setMaxMembers] = useState(20);
  const [info, setInfo] = useState<RoomInfo | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const lookup = app.lookupRoom;
  useEffect(() => {
    let live = true;
    if (roomId) void lookup(roomId).then(room => { if (live) setInfo(room); }).catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [roomId, lookup, attempt]);
  if (roomId && !info) return <div className="form-stack"><p className="muted-text">{failed ? t("暂时无法打开此房间，请检查邀请链接。") : t("正在查询房间…")}</p>{failed && <Button variant="secondary" onClick={() => { setFailed(false); app.clearError(); setAttempt(attempt + 1); }}>{t("重新查询")}</Button>}</div>;
  const full = info && info.memberCount >= info.maxMembers;
  return <form className="form-stack" onSubmit={async e => {
    e.preventDefault();
    try {
      if (!app.session) await app.login();
      if (roomId) await app.joinRoom({ roomId, username: username.trim(), password });
      else await app.createRoom({ name: name.trim(), username: username.trim(), maxMembers, password });
      onDone();
    } catch { /* API errors are shown by the surrounding dialog. */ }
  }}>
    {info ? <div className="join-summary"><strong>{info.name}</strong><span><UsersRound size={15} />{info.memberCount} / {info.maxMembers}{info.hasPassword && <KeyRound size={15} />}</span></div> :
      <label>{t("房间名称")}<input value={name} onChange={e => setName(e.target.value)} placeholder={t("给你的房间起个名字")} maxLength={64} required pattern=".*\S.*" /></label>}
    <label>{t("房间内昵称")}<div className="input-action"><input value={username} maxLength={24} required pattern=".*\S.*" onChange={e => setUsername(e.target.value)} /><Button type="button" variant="secondary" size="icon" aria-label={t("随机昵称")} onClick={() => setUsername(randomUsername(language))}><Dice5 /></Button></div></label>
    {(!roomId || info?.hasPassword) && <label>{t("房间密码")}{!roomId && <small>{t("可选")}</small>}<input type="password" autoComplete={roomId ? "current-password" : "new-password"} value={password} maxLength={128} required={!!info?.hasPassword} onChange={e => setPassword(e.target.value)} placeholder={roomId ? t("输入房主设置的密码") : t("留空即可凭邀请链接加入")} /></label>}
    {!roomId && <label>{t("人数上限")}<input type="number" min={1} max={20} required value={maxMembers || ""} onChange={e => setMaxMembers(e.target.valueAsNumber || 0)} /></label>}
    {!app.session && <p className="form-note">{t("继续将创建临时身份，有效期内可用于加入其他房间。")}</p>}
    <Button disabled={app.busy || !!info?.locked || !!full}>{info?.locked ? t("房间已锁定") : full ? t("房间已满") : app.busy ? t("正在连接…") : roomId
      ? t(app.session ? "加入房间" : "登录并加入房间")
      : t(app.session ? "创建房间" : "登录并创建房间")}</Button>
  </form>;
}
