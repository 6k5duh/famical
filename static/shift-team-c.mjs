/**
 * Temporary 2027 C-team (1직/2직/3직 + companion A/B-team status) shift schedule.
 * Isolated from core A/B shift logic so it can be toggled off or removed cleanly.
 *
 * Rotation (2027-01-04 ~ 2027-12-31, Sundays excluded):
 *   2027-01-04 ~ 2027-01-09 : 3직  (A조 주간 / B조 야간)
 *   2027-01-11 ~ 2027-01-16 : 2직  (A조 야간 / B조 주간)
 *   2027-01-18 ~ 2027-01-23 : 1직  (A조 주간 / B조 야간)
 *   (repeats every 3 weeks; shows both A-team and B-team day/night status)
 */
const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;
const AB_REF_UTC = Date.UTC(2026, 10, 16); // 2026-11-16 Mon: A야간 / B주간
const C_START_UTC = Date.UTC(2027, 0, 4);  // 2027-01-04 Mon: 3직
const C_END_UTC = Date.UTC(2027, 11, 31);  // 2027-12-31 Fri
const C_CYCLE = [
  { code: 'c3', label: '3직' },
  { code: 'c2', label: '2직' },
  { code: 'c1', label: '1직' },
];

export const TEAM_C_STORAGE_KEY = 'familyCalendar.teamCEnabled';

export function teamCShift(date) {
  if (!date || date.getDay() === 0) return null;
  const utc = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
  if (utc < C_START_UTC || utc > C_END_UTC) return null;

  const cWeeks = Math.floor((utc - C_START_UTC) / WEEK_MS);
  const slot = C_CYCLE[((cWeeks % 3) + 3) % 3];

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
