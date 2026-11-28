export type Signal = {
  description?: RTCSessionDescriptionInit;
  candidate?: RTCIceCandidateInit | null;
  relay?: 'request' | 'accept' | 'decline';
};

export const voiceThreshold = { min: -60, max: -20, step: 1, defaultValue: -38 } as const;

export function isVoiceThreshold(value: number) {
  return Number.isInteger(value) && value >= voiceThreshold.min && value <= voiceThreshold.max;
}

export interface MeshSettings {
  inputDevice: string;
  outputDevice: string;
  inputVolume: number;
  outputVolume: number;
  echoCancellation: boolean;
  noiseSuppression: boolean;
  autoGainControl: boolean;
  pushToTalk: boolean;
  speakingThresholdDbfs: number;
  membershipSounds: boolean;
  messageSoundEnabled: boolean;
  inAppNotificationsEnabled: boolean;
  desktopNotificationsEnabled: boolean;
  silentDesktopNotifications: boolean;
  bitrate: 'adaptive' | 'economy' | 'standard' | 'clear' | 'high' | 'custom';
  customKbps: number;
  relayPolicy: 'direct' | 'ask' | 'auto';
  turnUrl: string;
  turnUsername: string;
  turnPassword: string;
  shareHistory: boolean;
}

export const defaultSettings: MeshSettings = {
  inputDevice: '', outputDevice: '', inputVolume: 1, outputVolume: 1,
  echoCancellation: true, noiseSuppression: true, autoGainControl: true,
  pushToTalk: false, membershipSounds: true, bitrate: 'adaptive', customKbps: 32,
  speakingThresholdDbfs: voiceThreshold.defaultValue,
  messageSoundEnabled: true, inAppNotificationsEnabled: true,
  desktopNotificationsEnabled: false, silentDesktopNotifications: true,
  relayPolicy: 'ask', turnUrl: '',
  turnUsername: '', turnPassword: '', shareHistory: true,
};

export interface ChatMessage {
  id: string;
  roomId: string;
  senderId: string;
  username: string;
  content: string;
  createdAt: number;
  type: 'text' | 'system';
  /** Known only by the original sender. */
  receivedBy: string[];
}

export interface PeerStats {
  quality: 'unknown' | 'good' | 'weak';
  route: 'IPv4 Direct' | 'IPv6 Direct' | 'TURN Relay' | 'Connecting' | 'Reconnecting' | 'Failed' | 'Unknown';
  iceState: RTCIceConnectionState;
  connectionState: RTCPeerConnectionState;
  rttMs?: number;
  lossPercent?: number;
  jitterMs?: number;
  bitrateKbps?: number;
  outgoingKbps?: number;
  bytesSent?: number;
  bytesReceived?: number;
  localType?: string;
  remoteType?: string;
  protocol?: string;
  ipv4Candidates?: number;
  ipv6Candidates?: number;
  speaking: boolean;
  chatReady: boolean;
}

export interface MeshSnapshot {
  messages: ChatMessage[];
  typingUsers: string[];
  peers: Record<string, PeerStats>;
  inputLevel: number;
  selfSpeaking: boolean;
  muted: boolean;
  deafened: boolean;
  micReady: boolean;
  relayRequests: string[];
  syncing: boolean;
}

export const emptySnapshot: MeshSnapshot = {
  messages: [], typingUsers: [], peers: {}, inputLevel: 0, muted: true, deafened: false,
  selfSpeaking: false,
  micReady: false, relayRequests: [], syncing: false,
};

export interface MeshOptions {
  roomId: string;
  selfId: string;
  username: string;
  settings: MeshSettings;
  sendSignal: (to: string, signal: Signal) => void;
  onChange: (snapshot: MeshSnapshot) => void;
  onMessage: (message: ChatMessage) => void;
  onError: (message: string) => void;
}
