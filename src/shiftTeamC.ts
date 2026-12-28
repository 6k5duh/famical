/**
 * Temporary 2027 3-shift (A조 1직 시작 / B조 2직 시작 / C조 3직 시작) feature toggle.
 * Kept isolated so 3-shift support can be disabled via ENABLE_TEAM_C=false
 * or removed cleanly once temporary operation ends.
 */
export const TEAM_C_DEFAULT_ENABLED = true;
export const TEAM_C_CODES = ['C1', 'C2', 'C'] as const;

export function isTeamCEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env.ENABLE_TEAM_C;
  if (raw === undefined || raw === '') return TEAM_C_DEFAULT_ENABLED;
  return raw.trim().toLowerCase() !== 'false' && raw.trim() !== '0';
}
