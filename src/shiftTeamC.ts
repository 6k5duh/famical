/**
 * Temporary 2027 C-team (3-shift) feature toggle.
 * Kept isolated so C-team support can be disabled via ENABLE_TEAM_C=false
 * or removed cleanly once temporary operation ends.
 */
export const TEAM_C_DEFAULT_ENABLED = true;

export function isTeamCEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env.ENABLE_TEAM_C;
  if (raw === undefined || raw === '') return TEAM_C_DEFAULT_ENABLED;
  return raw.trim().toLowerCase() !== 'false' && raw.trim() !== '0';
}
