import { useEffect, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useStore } from 'zustand'
import { RoomClient } from './roomClient'

export { parseRoomId, randomUsername } from './protocol'
export type { Member, RoomInfo } from './protocol'
export type { CreateRoomInput, JoinRoomInput } from './roomClient'

export function useMeshChat() {
  const query = useQueryClient()
  const [client] = useState(() => new RoomClient(query))
  useEffect(() => client.start(), [client])
  const state = useStore(client.store)
  return {
    ...state,
    subscribeMessages: client.subscribeMessages,
    clearError: client.clearError,
    lookupRoom: client.lookupRoom, createRoom: client.createRoom, joinRoom: client.joinRoom,
    leaveRoom: client.leaveRoom, closeRoom: client.closeRoom, inviteLink: client.inviteLink,
    rename: client.rename, setLocked: client.setLocked, changePassword: client.changePassword,
    kick: client.kick, setMuted: client.setMuted, updateSettings: client.updateSettings,
    setSpeakingThreshold: client.setSpeakingThreshold,
  }
}

export type MeshChat = ReturnType<typeof useMeshChat>
