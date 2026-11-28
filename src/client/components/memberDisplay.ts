import type { MeshSnapshot } from '../rtc/types'
import type { Member } from '../state/protocol'

export function isMemberSpeaking(id: string, selfId: string | null, media: MeshSnapshot) {
  return id === selfId ? !media.muted && media.inputLevel > 0.06 : Boolean(media.peers[id]?.speaking)
}

export function speakingFirst(members: Member[], selfId: string | null, media: MeshSnapshot) {
  const speaking: Member[] = []
  const others: Member[] = []
  for (const member of members) {
    const group = isMemberSpeaking(member.participantId, selfId, media) ? speaking : others
    group.push(member)
  }
  return [...speaking, ...others]
}
