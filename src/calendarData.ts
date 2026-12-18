import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CALENDAR_DAT_PATH = path.resolve(__dirname, '..', 'native', 'assets', 'calendar.dat');

const DAY_MS = 86_400_000;
const MIN_SOLAR = '1900-01-01';
const MAX_SOLAR = '2050-12-31';
const EMPTY_HOLIDAYS: Readonly<Record<string, string>> = Object.freeze({});

type RawCalendarData = {
  months: [string, number, number, number][];
  holidays: Record<string, string>;
};

export interface LunarMonthEntry {
  solarStart: string;
  solarStartMs: number;
  lunarYear: number;
  lunarMonth: number;
  isLeap: boolean;
  length: number;
}

export interface LunarDateInfo {
  month: number;
  day: number;
  leap: boolean;
}

export function isoToUtcMs(iso: string): number {
  const [y, m, d] = iso.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}

export function utcMsToIso(ms: number): string {
  const dt = new Date(ms);
  const y = String(dt.getUTCFullYear()).padStart(4, '0');
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function isValidSolarIso(stamp: string): boolean {
  if (!/^(19|20)\d{2}-\d{2}-\d{2}$/.test(stamp)) return false;
  const [y, m, d] = stamp.split('-').map(Number);
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function daysInSolarMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function weekdayMon0(ms: number): number {
  // Python date.weekday(): Monday=0 .. Sunday=6
  return (new Date(ms).getUTCDay() + 6) % 7;
}

class KoreanCalendarData {
  readonly entries: LunarMonthEntry[] = [];
  readonly byLunarKey = new Map<string, LunarMonthEntry>();
  readonly holidays: Record<string, string> = {};
  private readonly holidaysByMonth = new Map<string, Record<string, string>>();
  private readonly lunarMonthCache = new Map<string, Record<string, LunarDateInfo>>();

  constructor() {
    if (!fs.existsSync(CALENDAR_DAT_PATH)) {
      console.warn('[Famical] calendar.dat not found; lunar/holiday data will be empty.');
      return;
    }
    const raw = zlib.gunzipSync(fs.readFileSync(CALENDAR_DAT_PATH)).toString('utf8');
    const parsed = JSON.parse(raw) as RawCalendarData;
    this.holidays = parsed.holidays || {};

    // Pre-index holidays by YYYY-MM for O(1) monthly lookups.
    for (const [day, reason] of Object.entries(this.holidays)) {
      const monthKey = day.slice(0, 7);
      let bucket = this.holidaysByMonth.get(monthKey);
      if (!bucket) {
        bucket = {};
        this.holidaysByMonth.set(monthKey, bucket);
      }
      bucket[day] = reason;
    }

    const maxMs = isoToUtcMs(MAX_SOLAR);
    const months = parsed.months || [];
    for (let i = 0; i < months.length; i++) {
      const [solarStart, lunarYear, lunarMonth, leapFlag] = months[i];
      const solarStartMs = isoToUtcMs(solarStart);
      const nextMs = i + 1 < months.length ? isoToUtcMs(months[i + 1][0]) : maxMs + DAY_MS;
      const length = Math.min(30, Math.max(0, Math.round((nextMs - solarStartMs) / DAY_MS)));
      const entry: LunarMonthEntry = {
        solarStart,
        solarStartMs,
        lunarYear,
        lunarMonth,
        isLeap: Boolean(leapFlag),
        length,
      };
      this.entries.push(entry);
      this.byLunarKey.set(`${lunarYear}-${lunarMonth}-${leapFlag ? 1 : 0}`, entry);
    }
  }

  lunarToSolar(year: number, month: number, day: number, leap = false): string | null {
    const entry = this.byLunarKey.get(`${year}-${month}-${leap ? 1 : 0}`);
    if (!entry || day < 1 || day > entry.length) return null;
    const ms = entry.solarStartMs + (day - 1) * DAY_MS;
    const iso = utcMsToIso(ms);
    if (iso < MIN_SOLAR || iso > MAX_SOLAR) return null;
    return iso;
  }

  lunarPickerMonth(year: number, month: number, leap = false): { first: string | null; days: number } {
    const entry = this.byLunarKey.get(`${year}-${month}-${leap ? 1 : 0}`);
    if (!entry || entry.length <= 0) return { first: null, days: 0 };
    return { first: entry.solarStart, days: entry.length };
  }

  solarToLunar(solarIso: string): LunarDateInfo | null {
    if (solarIso < MIN_SOLAR || solarIso > MAX_SOLAR || this.entries.length === 0) return null;
    const targetMs = isoToUtcMs(solarIso);
    let low = 0;
    let high = this.entries.length - 1;
    let found = -1;
    while (low <= high) {
      const mid = (low + high) >> 1;
      if (this.entries[mid].solarStartMs <= targetMs) {
        found = mid;
        low = mid + 1;
      } else {
        high = mid - 1;
      }
    }
    if (found < 0) return null;
    const entry = this.entries[found];
    const day = Math.round((targetMs - entry.solarStartMs) / DAY_MS) + 1;
    if (day < 1 || day > entry.length) return null;
    return { month: entry.lunarMonth, day, leap: entry.isLeap };
  }

  lunarMonth(year: number, month: number): Record<string, LunarDateInfo> {
    const cacheKey = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}`;
    const cached = this.lunarMonthCache.get(cacheKey);
    if (cached) return cached;

    const result: Record<string, LunarDateInfo> = {};
    const totalDays = daysInSolarMonth(year, month);
    const prefix = `${cacheKey}-`;
    for (let d = 1; d <= totalDays; d++) {
      const stamp = `${prefix}${String(d).padStart(2, '0')}`;
      const info = this.solarToLunar(stamp);
      if (info) {
        result[stamp] = info;
      }
    }
    this.lunarMonthCache.set(cacheKey, result);
    return result;
  }

  holidaysForMonth(monthStamp: string): Readonly<Record<string, string>> {
    return this.holidaysByMonth.get(monthStamp) ?? EMPTY_HOLIDAYS;
  }
}

export const calendarData = new KoreanCalendarData();
