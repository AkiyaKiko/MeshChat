export type Signal = {
  description?: RTCSessionDescriptionInit;
  candidate?: RTCIceCandidateInit | null;
  relay?: 'request' | 'accept' | 'decline';
};

export type AudioProcessingMode = 'standard' | 'enhanced';
export type BitrateMode = 'adaptive' | 'manual';
export const bitrateRange = { min: 8, max: 128, initial: 32 } as const;
export function normalizeBitrate(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(bitrateRange.min, Math.min(bitrateRange.max, Math.round(value))) : bitrateRange.initial;
}
export type NoiseGateMode = 'off' | 'auto' | 'manual';
export type AsrLang = 'auto' | 'zh-Hans' | 'zh-Hant' | 'en' | 'ja';
export type AsrThreads = 'single' | 'multi';
export type GateDiagnostics = { level: number; threshold: number; floor?: number; open: boolean; calibrating: boolean };
export type AudioProcessingIssue = 'worklet-unsupported' | 'sample-rate' | 'wasm' | 'model' | 'worklet' |
  'initialization' | 'native-ns' | 'capture' | 'runtime' | 'buffer' | 'output';
export const audioEffects = ['echoCancellation', 'noiseSuppression', 'autoGainControl'] as const;
export type AudioEffect = typeof audioEffects[number];

export interface AudioDiagnostics {
  mode: AudioProcessingMode;
  status: 'standard' | 'loading' | 'active' | 'unavailable' | 'fallback';
  issue?: AudioProcessingIssue;
  rnnoise: boolean;
  sampleRate?: number;
  effects?: Record<AudioEffect, { requested: boolean; supported: boolean; applied?: boolean }>;
  track?: Pick<MediaTrackSettings, 'channelCount' | 'sampleRate' | 'sampleSize'> & { latency?: number };
  rms: number;
  peak: number;
  clipping: boolean;
  gate?: GateDiagnostics;
}

export type GainMode = 'auto' | 'manual';
export type PeerGain = number | 'auto';
export const screenResolutions = [480, 720, 1080, 1440, 2160] as const;
export const screenFrameRates = [5, 10, 15, 24, 30, 60] as const;
export const screenBitrate = { min: 200, max: 8000, initial: 2400 } as const;
export type ScreenQuality = 'detail' | 'balanced' | 'motion';

export interface MeshSettings {
  inputDevice: string;
  outputDevice: string;
  inputVolume: number;
  outputVolume: number;
  inputGainMode: GainMode;
  outputGainMode: GainMode;
  echoCancellation: boolean;
  noiseSuppression: boolean;
  autoGainControl: boolean;
  pushToTalk: boolean;
  audioProcessingMode: AudioProcessingMode;
  noiseGateMode: NoiseGateMode;
  noiseGateThresholdDbfs: number;
  debugMode: boolean;
  membershipSounds: boolean;
  messageSoundEnabled: boolean;
  inAppNotificationsEnabled: boolean;
  desktopNotificationsEnabled: boolean;
  silentDesktopNotifications: boolean;
  bitrateMode: BitrateMode;
  maxBitrateKbps: number;
  relayPolicy: 'direct' | 'ask' | 'auto';
  turnUrl: string;
  turnUsername: string;
  turnPassword: string;
  shareHistory: boolean;
  historyBudgetMB: number;
  historyMessageLimit: number;
  showNetworkRates: boolean;
  networkIntervalMs: number;
  screenMode: BitrateMode;
  screenResolution: typeof screenResolutions[number];
  screenFps: typeof screenFrameRates[number];
  screenBitrateKbps: number;
  screenQuality: ScreenQuality;
  screenAudio: boolean;
  asrLang: AsrLang;
  asrThreads: AsrThreads;
}

export const defaultSettings: MeshSettings = {
  inputDevice: '', outputDevice: '', inputVolume: 1, outputVolume: 1,
  inputGainMode: 'manual', outputGainMode: 'manual',
  echoCancellation: true, noiseSuppression: true, autoGainControl: true,
  pushToTalk: false, membershipSounds: true, bitrateMode: 'adaptive', maxBitrateKbps: bitrateRange.initial,
  audioProcessingMode: 'standard',
  noiseGateMode: 'off', noiseGateThresholdDbfs: -48, debugMode: false,
  messageSoundEnabled: true, inAppNotificationsEnabled: true,
  desktopNotificationsEnabled: false, silentDesktopNotifications: true,
  relayPolicy: 'ask', turnUrl: '',
  turnUsername: '', turnPassword: '', shareHistory: true, historyBudgetMB: -1, historyMessageLimit: 100,
  showNetworkRates: true, networkIntervalMs: 3000,
  screenMode: 'adaptive', screenResolution: 1080, screenFps: 15,
  screenBitrateKbps: screenBitrate.initial, screenQuality: 'detail', screenAudio: false,
  asrLang: 'zh-Hans', asrThreads: 'single',
};

export interface ChatMessage {
  id: string;
  roomId: string;
  senderId: string;
  username: string;
  content: string;
  createdAt: number;
  type: 'text' | 'image' | 'rich' | 'system';
  image?: ImageAttachment;
  segments?: ChatSegment[];
  imageTransfer?: ImageTransfer;
  attachmentTransfers?: Record<string, ImageTransfer>;
  /** Known only by the original sender. */
  receivedBy: string[];
}

export interface ImageAttachment {
  id: string;
  fileName: string;
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp' | 'image/gif' | 'video/mp4' | 'video/webm';
  size: number;
  width: number;
  height: number;
  digest: string;
}

export type ImageTransferIssue = 'closed' | 'timeout' | 'invalid' | 'busy';
export type ImageTransfer = { state: 'sending' | 'receiving' | 'failed' | 'unavailable'; progress?: number; issue?: ImageTransferIssue };
export type ImagePresentation = 'inline' | 'block';
export type ChatSegment = { type: 'text'; text: string } | { type: 'image'; presentation: ImagePresentation; image: ImageAttachment };

export interface PeerStats {
  quality: 'unknown' | 'good' | 'weak';
  route: 'IPv4 Direct' | 'IPv6 Direct' | 'TURN Relay' | 'Connecting' | 'Reconnecting' | 'Failed' | 'Unknown';
  iceState: RTCIceConnectionState;
  connectionState: RTCPeerConnectionState;
  rttMs?: number;
  lossPercent?: number;
  jitterMs?: number;
  bitrateKbps?: number;
  bitrateLimitKbps?: number;
  outgoingKbps?: number;
  uploadKbps?: number;
  downloadKbps?: number;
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
  audio: AudioDiagnostics;
  muted: boolean;
  deafened: boolean;
  micReady: boolean;
  relayRequests: string[];
  syncing: boolean;
  meshKbps?: number;
  screens?: { local: MediaStream | null; remote: Readonly<Record<string, MediaStream>> };
}

export const emptySnapshot: MeshSnapshot = {
  messages: [], typingUsers: [], peers: {}, inputLevel: 0, muted: true, deafened: false,
  selfSpeaking: false,
  audio: { mode: 'standard', status: 'standard', rnnoise: false, rms: 0, peak: 0, clipping: false },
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
