import { CHECK_IDS } from './types.ts';
import type { MinuteRec } from './minutes.ts';

export const CSV_HEADER = [
  'minute_start', 'good_s', ...CHECK_IDS.map((id) => `issue_${id}_s`), 'cannot_assess_s', 'away_s', 'blinks', 'incomplete_blinks',
  'blink_observed_s', 'face_touches', 'breaks', 'twenty_done', 'twenty_skipped',
];

export function toCsv(recs: MinuteRec[], sample = false): string {
  const rows = [...recs].sort((a, b) => a.t - b.t).map((r) =>
    [new Date(r.t).toISOString(), r.good, ...CHECK_IDS.map((id) => r.issue[id] ?? 0), r.unknown, r.away, r.blinks, r.incomplete, r.observed, r.touches, r.breaks, r.twentyDone, r.twentySkipped].join(','),
  );
  return [...(sample ? ['# Sample data, not real tracking'] : []), CSV_HEADER.join(','), ...rows].join('\n') + '\n';
}

export const toJson = (recs: MinuteRec[], exportedAt: Date, sample = false): string =>
  JSON.stringify({ version: 2, ...(sample ? { sample: true } : {}), exportedAt: exportedAt.toISOString(), unit: 'seconds per minute', minutes: [...recs].sort((a, b) => a.t - b.t) }, null, 2);
