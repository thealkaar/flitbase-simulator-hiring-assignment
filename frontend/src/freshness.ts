import { FRESHNESS_LIVE_MS, FRESHNESS_STALE_MS } from '@cockpit/protocol';
import type { FreshnessState, IncidentParticipant } from '@cockpit/protocol';

export const FRESHNESS_LABELS: Record<FreshnessState, string> = {
  live: 'Live',
  delayed: 'Delayed',
  stale: 'Stale',
  disconnected: 'Disconnected',
  unavailable: 'Unavailable',
};

export const FRESHNESS_RULES = `Live ≤ ${FRESHNESS_LIVE_MS / 1000}s · Delayed ≤ ${FRESHNESS_STALE_MS / 1000}s · Stale > ${FRESHNESS_STALE_MS / 1000}s`;

export function ageToFreshness(
  ageMs: number,
  extras: { disconnected?: boolean; unavailable?: boolean } = {},
): FreshnessState {
  if (extras.disconnected) return 'disconnected';
  if (extras.unavailable) return 'unavailable';
  if (!Number.isFinite(ageMs)) return 'unavailable';
  if (ageMs <= FRESHNESS_LIVE_MS) return 'live';
  if (ageMs <= FRESHNESS_STALE_MS) return 'delayed';
  return 'stale';
}

export function ageText(ageMs: number): string {
  if (!Number.isFinite(ageMs)) return 'no data';
  const s = Math.max(0, Math.round(ageMs / 1000));
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  return `${Math.floor(m / 60)}h ago`;
}

export function participantFreshness(participant: IncidentParticipant, now: number): FreshnessState {
  if (participant.status === 'disconnected') return 'disconnected';
  if (
    participant.latitude === undefined ||
    participant.longitude === undefined ||
    !participant.locationUpdatedAt
  ) {
    return 'unavailable';
  }
  return ageToFreshness(now - participant.locationUpdatedAt);
}

/**
 * Freshness of one telemetry attribute. `liveBug` is the stale-telemetry-live
 * product flag: old values are painted as live.
 */
export function telemetryFreshness(
  eventTime: number | undefined,
  now: number,
  socketConnected: boolean,
  liveBug = false,
): FreshnessState {
  if (eventTime === undefined) return 'unavailable';
  if (liveBug) return 'live';
  if (!socketConnected) return 'disconnected';
  return ageToFreshness(now - eventTime);
}

export function videoFreshness(
  enabled: boolean,
  playerState: string,
  lastFrameAt: number | null,
  now: number,
  frozenLiveBug = false,
): FreshnessState {
  if (!enabled) return 'unavailable';
  if (frozenLiveBug) return 'live';
  if (playerState === 'connecting') return 'delayed';
  if (playerState === 'reconnecting') return 'disconnected';
  if (lastFrameAt === null) return 'delayed';
  return ageToFreshness(now - lastFrameAt);
}
