import type { Doubt, Kind } from './types.ts';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Kinds that report on a schedule of their own, so silence means something sooner. */
const PERIODIC: ReadonlySet<Kind> = new Set(['temperature', 'humidity', 'illuminance', 'power']);
const GAPS_KEPT = 50;
const GAPS_NEEDED = 20;

/** How long a device usually stays quiet, learned from the gaps between its reports. */
export interface Rhythm {
  gaps: number[];
}

export function learnGap(rhythm: Rhythm, gapMs: number): Rhythm {
  return gapMs > 0 ? { gaps: [...rhythm.gaps, gapMs].slice(-GAPS_KEPT) } : rhythm;
}

/** The longest silence that still counts as normal for this device. */
export function silenceLimit(rhythm: Rhythm, kinds: Kind[]): number {
  if (rhythm.gaps.length < GAPS_NEEDED) return DAY;
  const sorted = [...rhythm.gaps].sort((a, b) => a - b);
  // The 95th percentile, so one long outage does not teach us that outages are normal.
  const usual = sorted[Math.floor((sorted.length - 1) * 0.95)] ?? DAY;
  const floor = kinds.some((k) => PERIODIC.has(k)) ? HOUR : DAY;
  return Math.min(Math.max(usual * 3, floor), 7 * DAY);
}

export function doubtAbout(d: {
  linkUp: boolean;
  gone: boolean;
  heardAt: string | null;
  noticesLoss: boolean;
  rhythm: Rhythm;
  points: { kind: Kind; known: boolean }[];
  now: number;
}): Doubt | null {
  if (!d.linkUp) return 'link-down';
  if (d.gone) return 'gone';
  if (d.points.length > 0 && d.points.every((p) => !p.known)) return 'offline';
  if (d.noticesLoss) return null;
  if (!d.heardAt) return 'not-heard-yet';
  const limit = silenceLimit(
    d.rhythm,
    d.points.map((p) => p.kind),
  );
  return d.now - Date.parse(d.heardAt) > limit ? 'silent' : null;
}
