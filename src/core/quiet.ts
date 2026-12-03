export interface QuietState {
  lastDelivered: number | null;
}
export const initialQuiet = (): QuietState => ({ lastDelivered: null });

/** With quiet on, one nudge passes per interval and the rest are dropped. With quiet off every nudge passes. */
export function gateNudge(
  prev: QuietState,
  t: number,
  s: { quiet: boolean; quietEveryMin: number },
): { deliver: boolean; state: QuietState } {
  if (!s.quiet) return { deliver: true, state: prev };
  if (prev.lastDelivered !== null && t - prev.lastDelivered < s.quietEveryMin * 60_000) return { deliver: false, state: prev };
  return { deliver: true, state: { lastDelivered: t } };
}
