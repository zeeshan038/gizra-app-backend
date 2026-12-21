function envInt(name: string, fallback: number): number {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

/** Heartbeat window for POS online presence (default 30 seconds). */
export function posTerminalOnlineThresholdMs(): number {
  return envInt('POS_TERMINAL_ONLINE_THRESHOLD_SEC', 30) * 1000;
}

export const POS_TERMINAL_ID_MAX_LEN = 64;
export const POS_APP_VERSION_MAX_LEN = 64;