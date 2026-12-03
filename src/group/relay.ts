const DEV_RELAY = 'http://localhost:8788';
const configured = (import.meta.env.VITE_RELAY_ORIGIN as string | undefined) || '';

const onLocalhost = () => typeof location !== 'undefined' && (location.hostname === 'localhost' || location.hostname === '127.0.0.1');

const LOCAL_RELAY = /^http:\/\/(localhost|127\.0\.0\.1):\d+$/;
const RELAY_KEY = 'posture-relay';

/** On localhost only: a relay given as ?relay=http://localhost:PORT, remembered for the tab. */
function localOverride(): string {
  if (!onLocalhost()) return '';
  try {
    const given = new URLSearchParams(location.search).get('relay');
    if (given && LOCAL_RELAY.test(given)) sessionStorage.setItem(RELAY_KEY, given);
    const kept = sessionStorage.getItem(RELAY_KEY) ?? '';
    return LOCAL_RELAY.test(kept) ? kept : '';
  } catch { return ''; }
}

/** Relay origin from VITE_RELAY_ORIGIN, or the local dev relay on localhost. Empty when groups are off. */
export const relayOrigin = (): string => configured || (onLocalhost() ? localOverride() || DEV_RELAY : '');

export const groupsAvailable = (): boolean => relayOrigin() !== '';

export function streamUrl(code: string, params: Record<string, string>): string {
  const url = new URL(relayOrigin());
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  url.pathname = `/rooms/${code}/stream`;
  url.search = new URLSearchParams(params).toString();
  return url.href;
}

export interface GroupInfo { code: string; token: string; expiresAt: number }

export async function createGroup(): Promise<GroupInfo> {
  if (!groupsAvailable()) throw Error('Groups are not available here.');
  let response: Response;
  try { response = await fetch(relayOrigin() + '/rooms', { method: 'POST', signal: AbortSignal.timeout(10000) }); } catch { throw Error('Could not reach the group service. Check your connection and try again.'); }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Error(data.error || 'Could not start a group. Try again.');
  return data;
}

export interface GroupStatus { members: number; online: number; host: boolean; full: boolean; ended: boolean; expiresAt: number }

/** Null when the code does not name a running group. */
export async function groupStatus(code: string): Promise<GroupStatus | null> {
  try {
    const response = await fetch(`${relayOrigin()}/rooms/${code}/status`, { signal: AbortSignal.timeout(10000) });
    return response.ok ? await response.json() : null;
  } catch { throw Error('Could not reach the group service. Check your connection and try again.'); }
}
