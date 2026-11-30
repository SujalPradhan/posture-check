export function median(values: number[]): number {
  if (!values.length) return NaN;
  const s = [...values].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export function mad(values: number[]): number {
  const m = median(values);
  return median(values.map((v) => Math.abs(v - m)));
}

/** Standard deviation estimate that ignores outliers. */
export function robustSigma(values: number[]): number {
  return 1.4826 * mad(values);
}

/** Smoothing factor for an exponential average with time constant tauMs. */
export function emaAlpha(dtMs: number, tauMs: number): number {
  return 1 - Math.exp(-Math.max(0, dtMs) / tauMs);
}
