/**
 * Temporary 2027 3-shift (1직/2직/3직 + companion A/B-team status) schedule.
 * Isolated from core A/B shift logic so it can be toggled off or removed cleanly.
 *
 * Rotation (2027-01-04 ~ 2027-12-31, Sundays excluded; repeats every 3 weeks):
 *   Week 0 (2027-01-04 ~ 2027-01-09, A조 주간 / B조 야간): C1=1직, C2=2직, C=3직
 *   Week 1 (2027-01-11 ~ 2027-01-16, A조 야간 / B조 주간): C1=3직, C2=1직, C=2직
 *   Week 2 (2027-01-18 ~ 2027-01-23, A조 주간 / B조 야간): C1=2직, C2=3직, C=1직
 */
const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;
const AB_REF_UTC = Date.UTC(2026, 10, 16); // 2026-11-16 Mon: A야간 / B주간
const C_START_UTC = Date.UTC(2027, 0, 4);  // 2027-01-04 Mon
const C_END_UTC = Date.UTC(2027, 11, 31);  // 2027-12-31 Fri
const C_CYCLE = [
  { code: 'c3', label: '3직' },
  { code: 'c2', label: '2직' },
  { code: 'c1', label: '1직' },
];

export const TEAM_C_STORAGE_KEY = 'familyCalendar.teamCEnabled';
export const TEAM_C_CODES = ['C1', 'C2', 'C'];

export function isTeamC(team) {
  return team === 'C' || team === 'C1' || team === 'C2';
}

export function fallbackTeamForDisabled(team) {
  return team === 'C1' ? 'A' : 'B';
}

export function teamCShift(date, team = 'C') {
  if (!date || date.getDay() === 0 || !isTeamC(team)) return null;
  const utc = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
  if (utc < C_START_UTC || utc > C_END_UTC) return null;

  const cWeeks = Math.floor((utc - C_START_UTC) / WEEK_MS);
  const startOffset = team === 'C1' ? 2 : team === 'C2' ? 1 : 0;
  const slot = C_CYCLE[(((cWeeks + startOffset) % 3) + 3) % 3];

  const abWeeks = Math.floor((utc - AB_REF_UTC) / WEEK_MS);
  const aNight = ((abWeeks % 2) + 2) % 2 === 0;
  const aStatus = aNight ? 'A조 야간' : 'A조 주간';
  const bStatus = aNight ? 'B조 주간' : 'B조 야간';

  return {
    code: slot.code,
    shortLabel: slot.label,
    aStatus,
    bStatus,
    label: `${slot.label} ${aStatus} / ${bStatus}`,
  };
}
