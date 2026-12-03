import { streamUrl, type GroupInfo } from './relay.ts';
import { GroupSocket, type Wire } from './socket.ts';
import type { MemberStats } from './tally.ts';

export interface RosterEntry {
  id: string;
  name: string;
  /** False while the member's device is disconnected. */
  on: boolean;
  /** Null until the member has sent a first update. */
  stats: (Omit<MemberStats, 'issue'> & { issue: MemberStats['issue'] | null }) | null;
  /** Relay clock (ms) of the last update, null if none yet. */
  updated: number | null;
}

export interface HostHandlers {
  onRoster(members: RosterEntry[]): void;
  /** False while reconnecting. */
  onConnection?(online: boolean): void;
  /** The connection can not continue: the group expired, or the host opened it in another tab. */
  onClosed?(message: string): void;
}

export interface HostConnection {
  /** Ends the group for every member. */
  end(): void;
  /** Disconnects without ending the group. */
  close(): void;
}

export function connectHost(group: Pick<GroupInfo, 'code' | 'token'>, handlers: HostHandlers): HostConnection {
  const socket = new GroupSocket(
    () => streamUrl(group.code, { role: 'host', token: group.token }),
    (m: Wire) => { if (m.type === 'roster' && Array.isArray(m.members)) handlers.onRoster(m.members as RosterEntry[]); },
    (online, finalCode) => {
      handlers.onConnection?.(online);
      if (finalCode === 4010) handlers.onClosed?.('This group is open in another tab, so this one stopped.');
      else if (finalCode) handlers.onClosed?.('This group has ended.');
    },
  );
  return {
    end: () => { socket.send({ type: 'state', state: { ended: true } }); },
    close: () => socket.close(),
  };
}
