export const LOCAL_PORT: number;
export function startRelay(options?: { port?: number; host?: string }): Promise<{ port: number; close(): void }>;
