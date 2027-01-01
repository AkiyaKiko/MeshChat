import { bitrateRange, normalizeBitrate, type MeshSettings, type PeerStats } from './types';

type Counters = { time: number; bytes?: number; received?: { id: string; packets: number; lost: number } };
export type PreviousSample = { counters?: Counters; transport?: { id: string; time: number; sent?: number; received?: number } };
const weakThresholds = { rttMs: 350, lossPercent: 5, jitterMs: 40 };
export type QualityHistory = { quality: PeerStats['quality']; weak: number; normal: number };

export function assessQuality(history: QualityHistory, stats: PeerStats): PeerStats['quality'] {
  if (!isConnected(stats)) {
    history.weak = history.normal = 0;
    history.quality = 'unknown';
    return history.quality;
  }
  const available = (Object.keys(weakThresholds) as (keyof typeof weakThresholds)[])
    .flatMap(key => { const value = stats[key]; return value !== undefined && Number.isFinite(value) ? [value >= weakThresholds[key]] : []; });
  if (available.includes(true)) {
    history.normal = 0;
    if (++history.weak >= 2) history.quality = 'weak';
  } else if (available.length) {
    history.weak = 0;
    if (++history.normal >= 3) history.quality = 'good';
  } else {
    // Missing samples break a streak without discarding the last usable result.
    history.weak = history.normal = 0;
  }
  return history.quality;
}

export function isConnected({ connectionState, iceState }: Pick<PeerStats, 'connectionState' | 'iceState'>) {
  return connectionState === 'connected' && (iceState === 'connected' || iceState === 'completed');
}

interface Stat {
  id: string; type: string; timestamp: number; selectedCandidatePairId?: string;
  mid?: string;
  selected?: boolean; nominated?: boolean; state?: string;
  localCandidateId?: string; remoteCandidateId?: string; candidateType?: string;
  address?: string; ip?: string; protocol?: string; currentRoundTripTime?: number;
  availableOutgoingBitrate?: number; kind?: string; mediaType?: string;
  bytesSent?: number; bytesReceived?: number; packetsReceived?: number; packetsLost?: number; jitter?: number;
}

function family(address?: string) {
  if (address?.includes(':')) return 'IPv6 Direct';
  if (address && /^\d{1,3}(\.\d{1,3}){3}$/.test(address)) return 'IPv4 Direct';
  return undefined;
}
export function initialStats(pc: RTCPeerConnection): PeerStats {
  return { iceState: pc.iceConnectionState, connectionState: pc.connectionState, route: 'Connecting',
    quality: 'unknown', speaking: false, chatReady: false };
}
export function connectionRoute(pc: RTCPeerConnection, selected?: PeerStats['route']): PeerStats['route'] {
  if (pc.iceConnectionState === 'failed' || pc.connectionState === 'failed') return 'Failed';
  if (pc.iceConnectionState === 'disconnected' || pc.connectionState === 'disconnected') return 'Reconnecting';
  if (pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed') return selected ?? 'Unknown';
  return 'Connecting';
}
export async function sampleStats(pc: RTCPeerConnection, previous: PreviousSample, microphone?: RTCRtpTransceiver): Promise<PeerStats> {
  const result = await pc.getStats();
  const rows: Stat[] = [];
  result.forEach(stat => rows.push(stat));
  const get = (id?: string): Stat | undefined => id ? result.get(id) : undefined;
  const transport = rows.find(s => s.type === 'transport' && s.selectedCandidatePairId);
  const pairs = rows.filter(s => s.type === 'candidate-pair' && s.state === 'succeeded');
  const nominated = pairs.filter(s => s.nominated);
  const pair = get(transport?.selectedCandidatePairId) ?? pairs.find(s => s.selected) ??
    (nominated.length === 1 ? nominated[0] : undefined);
  const local = get(pair?.localCandidateId);
  const remote = get(pair?.remoteCandidateId);
  const route = local?.candidateType === 'relay' || remote?.candidateType === 'relay'
    ? 'TURN Relay' : family(local?.address ?? local?.ip) ?? family(remote?.address ?? remote?.ip);
  const audio = rows.filter(s => (s.kind ?? s.mediaType) === 'audio');
  const reportedAddresses = new Set(rows.filter(s => s.type === 'local-candidate')
    .map(s => s.address ?? s.ip).filter(address => family(address)));
  async function microphoneStats(type: 'outbound-rtp' | 'inbound-rtp') {
    const streams = audio.filter(stat => stat.type === type);
    if (!microphone) return streams[0];
    const matching = streams.find(stat => stat.mid !== undefined && stat.mid === microphone.mid);
    if (matching || streams.every(stat => stat.mid !== undefined)) return matching;
    const endpoint = type === 'outbound-rtp' ? microphone.sender : microphone.receiver;
    const report = await endpoint.getStats();
    return Array.from(report.values()).find((stat: Stat) => stat.type === type && (stat.kind ?? stat.mediaType) === 'audio') as Stat | undefined;
  }
  const [sending, receiving] = await Promise.all([microphoneStats('outbound-rtp'), microphoneStats('inbound-rtp')]);
  const stats: PeerStats = {
    ...initialStats(pc), route: connectionRoute(pc, route),
    localType: local?.candidateType, remoteType: remote?.candidateType, protocol: local?.protocol ?? remote?.protocol,
    bytesSent: pair?.bytesSent, bytesReceived: pair?.bytesReceived,
    ipv4Candidates: reportedAddresses.size ? [...reportedAddresses].filter(address => family(address) === 'IPv4 Direct').length : undefined,
    ipv6Candidates: reportedAddresses.size ? [...reportedAddresses].filter(address => family(address) === 'IPv6 Direct').length : undefined,
    rttMs: pair?.currentRoundTripTime === undefined ? undefined : Math.round(pair.currentRoundTripTime * 1000),
    jitterMs: receiving?.jitter === undefined ? undefined : Math.round(receiving.jitter * 1000),
    outgoingKbps: pair?.availableOutgoingBitrate === undefined ? undefined : Math.round(pair.availableOutgoingBitrate / 1000),
  };
  if (pair) {
    const last = previous.transport;
    const elapsed = pair.timestamp - (last?.time ?? pair.timestamp);
    if (last?.id === pair.id && elapsed > 0) {
      const rate = (now?: number, before?: number) => now !== undefined && before !== undefined && now >= before
        ? (now - before) * 8 / elapsed : undefined;
      stats.uploadKbps = rate(pair.bytesSent, last.sent);
      stats.downloadKbps = rate(pair.bytesReceived, last.received);
    }
    previous.transport = { id: pair.id, time: pair.timestamp, sent: pair.bytesSent, received: pair.bytesReceived };
  } else delete previous.transport;
  const time = sending?.timestamp ?? receiving?.timestamp;
  if (time !== undefined) {
    const received = receiving?.packetsReceived !== undefined && receiving.packetsLost !== undefined
      ? { id: receiving.id, packets: receiving.packetsReceived, lost: receiving.packetsLost } : undefined;
    const sample = { time, bytes: sending?.bytesSent, received };
    const last = previous.counters;
    if (last && time > last.time) {
      if (sample.bytes !== undefined && last.bytes !== undefined && sample.bytes >= last.bytes) {
        stats.bitrateKbps = Math.round((sample.bytes - last.bytes) * 8 / (time - last.time));
      }
      if (received && last.received?.id === received.id && received.packets >= last.received.packets) {
        const losses = Math.max(0, received.lost - last.received.lost);
        const total = received.packets - last.received.packets + losses;
        if (total) stats.lossPercent = Math.round(losses * 1000 / total) / 10;
      }
    }
    previous.counters = sample;
  } else delete previous.counters;
  return stats;
}

export function bitrateLimit(settings: MeshSettings, stats: PeerStats) {
  const cap = normalizeBitrate(settings.maxBitrateKbps);
  if (settings.bitrateMode === 'manual') return cap * 1000;
  const { outgoingKbps } = stats;
  const hasRtt = Number.isFinite(stats.rttMs) && stats.rttMs! >= 0;
  const hasLoss = Number.isFinite(stats.lossPercent) && stats.lossPercent! >= 0 && stats.lossPercent! <= 100;
  const rttMs = hasRtt ? stats.rttMs! : 0;
  const lossPercent = hasLoss ? stats.lossPercent! : 0;
  const bandwidth = outgoingKbps !== undefined && Number.isFinite(outgoingKbps) && outgoingKbps > 0
    ? outgoingKbps * 0.65 : undefined;
  const qualityCap = lossPercent >= 10 || rttMs >= 600 ? 8
    : lossPercent >= 5 || rttMs > 350 ? 16
    : lossPercent >= 2 || rttMs > 180 || stats.quality === 'weak' ? 24
    : stats.connectionState === 'connected' && (bandwidth !== undefined || (hasRtt && hasLoss))
      ? bitrateRange.max : bitrateRange.initial;
  return Math.round(Math.max(bitrateRange.min, Math.min(cap, qualityCap, bandwidth ?? Infinity)) * 1000);
}

const senderUpdates = new WeakMap<RTCRtpSender, Promise<number | undefined>>();

export function limitBitrate(sender: RTCRtpSender | undefined, settings: MeshSettings, stats: PeerStats) {
  if (!sender) return Promise.resolve();
  const cap = bitrateLimit(settings, stats);
  const next = (senderUpdates.get(sender) ?? Promise.resolve()).catch(() => {}).then(async () => {
    if (!sender.track) return;
    const params = sender.getParameters();
    if (!params.encodings?.length) return;
    if (params.encodings.some(encoding => encoding.maxBitrate !== cap)) {
      for (const encoding of params.encodings) encoding.maxBitrate = cap;
      await sender.setParameters(params);
    }
    return cap;
  });
  senderUpdates.set(sender, next);
  return next.finally(() => { if (senderUpdates.get(sender) === next) senderUpdates.delete(sender); });
}

export function formatNetworkRate(rate: number | undefined, language: string) {
  if (rate === undefined) return '—';
  return new Intl.NumberFormat(language, { maximumFractionDigits: 1 }).format(rate >= 1000 ? rate / 1000 : rate)
    + (rate >= 1000 ? ' Mbps' : ' Kbps');
}
