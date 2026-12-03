export const MAX_MEMBERS: number, MAX_MESSAGE: number, MAX_NAME: number, MAX_TRACKED_SEC: number;
export const STATUSES: string[], ISSUES: string[], CODE_ALPHABET: string;
export function cleanName(value: unknown, fallback: string): string;
export function cleanStats(p: unknown): { status: string; issue: string | null; goodPct: number; trackedSec: number } | null;
export function cleanState(s: unknown): { ended: true } | null;
export function createRoom(options?: { maxMembers?: number; now?: () => number }): {
  connect(ws: any, options?: { role?: string; name?: string | null; resume?: string | null }): boolean;
  readonly status: { members: number; online: number; host: boolean; full: boolean; ended: boolean };
  close(code?: number, reason?: string): void;
};
export function normalCode(value: unknown): string;
export function validCode(value: string): boolean;
export function newCode(): string;
export function newSecret(): string;
