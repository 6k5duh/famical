import { Router, type Request } from 'express';
import { HttpError, requireAuth } from './auth.ts';
import {
  calendarData,
  daysInSolarMonth,
  isValidSolarIso,
  isoToUtcMs,
  utcMsToIso,
  weekdayMon0,
} from './calendarData.ts';
import type {
  CalendarType,
  EventCategory,
  EventRecord,
  EventVisibility,
  SqliteStore,
  UserProfile,
} from './store.ts';

const DAY_MS = 86_400_000;
const MONTH_PATTERN = /^(19|20)\d{2}-(0[1-9]|1[0-2])$/;
const DATE_PATTERN = /^(19|20)\d{2}-\d{2}-\d{2}$/;
const CLOCK_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;
const IMMUTABLE_MONTH_CACHE = 'private, max-age=86400';

export const EVENT_COLORS = [
  { id: 'sage', label: '숲초록', hex: '#36705b' },
  { id: 'blue', label: '파랑', hex: '#3568a1' },
  { id: 'rose', label: '진분홍', hex: '#a74d6d' },
  { id: 'amber', label: '황토', hex: '#9d5c1d' },
  { id: 'violet', label: '보라', hex: '#7454a1' },
  { id: 'red', label: '빨강', hex: '#b52e32' },
  { id: 'coral', label: '산호', hex: '#b9473a' },
  { id: 'orange', label: '주황', hex: '#b84b00' },
  { id: 'gold', label: '금빛', hex: '#876500' },
  { id: 'lime', label: '올리브', hex: '#4f7200' },
  { id: 'teal', label: '청록', hex: '#007a70' },
  { id: 'cyan', label: '하늘', hex: '#007594' },
  { id: 'indigo', label: '남보라', hex: '#5146b8' },
  { id: 'magenta', label: '자홍', hex: '#ac287a' },
  { id: 'brown', label: '갈색', hex: '#84532b' },
  { id: 'slate', label: '회색', hex: '#52616b' },
];

const VALID_COLORS = new Set(EVENT_COLORS.map((c) => c.id));

function requestedMonth(req: Request): string {
  const month = typeof req.query.month === 'string' ? req.query.month : '';
  if (!MONTH_PATTERN.test(month)) {
    throw new HttpError(400);
  }
  return month;
}

export function calendarDateMs(stamp: unknown, kind: CalendarType, leap = false): number {
  if (typeof stamp !== 'string' || !DATE_PATTERN.test(stamp)) {
    throw new Error('날짜는 YYYY-MM-DD 형식으로 입력해 주세요.');
  }
  if (kind === 'lunar') {
    const [y, m, d] = stamp.split('-').map(Number);
    const converted = calendarData.lunarToSolar(y, m, d, leap);
    if (!converted) {
      throw new Error('유효하지 않은 음력 날짜입니다. 윤달 여부와 지원 범위를 확인해 주세요.');
    }
    return isoToUtcMs(converted);
  }
  if (!isValidSolarIso(stamp)) {
    throw new Error('유효하지 않은 날짜입니다.');
  }
  return isoToUtcMs(stamp);
}

export function eventSpans(event: EventRecord, year: number): [string, string][] {
  const startSource = event.day;
  const endSource = event.end_day || startSource;
  if (!event.annual && event.calendar_type === 'solar') {
    return [[startSource, endSource]];
  }
  const startYear = Number(startSource.slice(0, 4));
  const yearOffset = Number(endSource.slice(0, 4)) - startYear;
  const years = event.annual ? [year - 1, year, year + 1] : [startYear];
  const spans: [string, string][] = [];

  for (const y of years) {
    const start = `${String(y).padStart(4, '0')}${startSource.slice(4)}`;
    const end = `${String(y + yearOffset).padStart(4, '0')}${endSource.slice(4)}`;
    try {
      const startMs = calendarDateMs(start, event.calendar_type, Boolean(event.leap));
      const endMs = calendarDateMs(end, event.calendar_type, Boolean(event.leap));
      const diffDays = Math.round((endMs - startMs) / DAY_MS);
      if (diffDays >= 0 && diffDays <= 365) {
        spans.push([utcMsToIso(startMs), utcMsToIso(endMs)]);
      }
    } catch {
      continue;
    }
  }
  return spans;
}

interface CalendarSegment {
  day: string;
  end_day: string;
  occurrence_start?: string;
  occurrence_end?: string;
  work_day_offset?: number;
  work_day_total?: number;
}

function calendarSegments(event: EventRecord, start: string, end: string): CalendarSegment[] {
  if (event.category !== 'work' || start === end) {
    return [{ day: start, end_day: end }];
  }

  let currentMs = isoToUtcMs(start);
  const lastMs = isoToUtcMs(end);
  const startWd = weekdayMon0(currentMs);
  if (startWd >= 5) {
    currentMs += (7 - startWd) * DAY_MS;
  }

  const spans: { first: number; through: number; offset: number }[] = [];
  let elapsed = 0;
  while (currentMs <= lastMs) {
    const wd = weekdayMon0(currentMs);
    const fridayMs = currentMs + (4 - wd) * DAY_MS;
    const throughMs = Math.min(fridayMs, lastMs);
    spans.push({ first: currentMs, through: throughMs, offset: elapsed });
    elapsed += Math.round((throughMs - currentMs) / DAY_MS) + 1;
    currentMs = fridayMs + 3 * DAY_MS;
  }

  return spans.map(({ first, through, offset }) => ({
    day: utcMsToIso(first),
    end_day: utcMsToIso(through),
    occurrence_start: start,
    occurrence_end: end,
    work_day_offset: offset,
    work_day_total: elapsed,
  }));
}

export interface WriteEventResult {
  status: number;
  body: Record<string, unknown>;
}

export function writeEvent(
  store: SqliteStore,
  currentUser: UserProfile,
  eid: number | null,
  payload: Record<string, unknown>,
  method: 'POST' | 'PUT' | 'DELETE',
): WriteEventResult {
  return store.transaction(() => {
    let old: EventRecord | undefined;
    if (eid !== null) {
      const candidate = store.getEventById(eid);
      if (!candidate || (candidate.visibility !== 'shared' && candidate.owner !== currentUser.id)) {
        throw new HttpError(404);
      }
      old = candidate;
      if (old.owner !== currentUser.id && !currentUser.admin) {
        throw new HttpError(403);
      }
      if (old.sync_readonly) {
        return {
          status: 409,
          body: { error: '휴대전화의 반복 일정입니다. 원본 캘린더에서 수정·삭제해 주세요.' },
        };
      }
    }

    if (method === 'DELETE') {
      store.deleteEvent(eid!);
      return { status: 200, body: { ok: true } };
    }

    const rawTitle = payload.title ?? '';
    const rawDay = payload.day ?? '';
    const rawClock = payload.clock ?? '';
    const rawNote = payload.note ?? '';
    const kind = (payload.calendar_type ?? 'solar') as CalendarType;
    const rawAnnual = payload.annual ?? false;
    const rawLeap = payload.leap ?? false;

    if (
      typeof rawDay !== 'string' ||
      typeof rawNote !== 'string' ||
      (kind !== 'solar' && kind !== 'lunar') ||
      typeof rawAnnual !== 'boolean' ||
      typeof rawLeap !== 'boolean'
    ) {
      throw new HttpError(400);
    }
    const day = rawDay;
    const note = rawNote;
    const annual: boolean = rawAnnual;
    let leap: boolean = rawLeap;

    const rawEndDay = payload.end_day;
    if (rawEndDay !== undefined && rawEndDay !== null && typeof rawEndDay !== 'string') {
      throw new HttpError(400);
    }
    const endDay = rawEndDay || day;
    let visibility = (payload.visibility ?? 'shared') as EventVisibility;
    const color = payload.color ?? 'sage';

    if (
      (visibility !== 'shared' && visibility !== 'private') ||
      typeof color !== 'string' ||
      !VALID_COLORS.has(color)
    ) {
      throw new HttpError(400);
    }

    if (eid !== null && old && (old.calendar_type !== kind || Boolean(old.annual) !== annual)) {
      if (store.hasCalendarLinkForEvent(eid)) {
        return {
          status: 409,
          body: {
            error:
              '연동 중인 일정의 날짜 기준·반복 설정은 변경할 수 없습니다. 새 일정으로 등록해 주세요.',
          },
        };
      }
    }

    if (kind === 'solar') {
      leap = false;
    }

    let startMs: number;
    let endMs: number;
    try {
      startMs = calendarDateMs(day, kind, leap);
      endMs = calendarDateMs(endDay, kind, leap);
    } catch {
      return {
        status: 400,
        body: { error: '날짜가 유효하지 않습니다. 음력은 윤달 여부도 확인해 주세요.' },
      };
    }

    const diffDays = Math.round((endMs - startMs) / DAY_MS);
    if (diffDays < 0 || diffDays > 365) {
      return {
        status: 400,
        body: { error: '종료일은 시작일 이후여야 하며 일정 기간은 최대 366일입니다.' },
      };
    }

    const hasEntries = Object.prototype.hasOwnProperty.call(payload, 'entries');
    if (hasEntries && eid !== null) {
      throw new HttpError(400);
    }
    const entries = hasEntries ? payload.entries : [{ title: rawTitle, clock: rawClock }];
    if (!Array.isArray(entries) || entries.length < 1 || entries.length > 50 || note.length > 2000) {
      throw new HttpError(400);
    }

    const titlesAndTimes: [string, string][] = [];
    for (const entry of entries) {
      if (!entry || typeof entry !== 'object') {
        throw new HttpError(400);
      }
      const entryTitle = (entry as Record<string, unknown>).title;
      const entryClock = (entry as Record<string, unknown>).clock ?? '';
      if (typeof entryTitle !== 'string') throw new HttpError(400);
      const trimmed = entryTitle.trim();
      if (trimmed.length < 1 || trimmed.length > 100) throw new HttpError(400);
      if (typeof entryClock !== 'string' || (entryClock && !CLOCK_PATTERN.test(entryClock))) {
        throw new HttpError(400);
      }
      titlesAndTimes.push([trimmed, entryClock]);
    }

    const category = (payload.category ?? (old ? old.category : 'family')) as EventCategory;
    if (category !== 'family' && category !== 'work' && category !== 'personal') {
      throw new HttpError(400);
    }
    if (category === 'personal') {
      if (old && old.owner !== currentUser.id) {
        throw new HttpError(403);
      }
      visibility = 'private';
    }

    const ids: number[] = [];
    for (const [entryTitle, entryClock] of titlesAndTimes) {
      const targetId = eid ?? store.nextEventId();
      ids.push(targetId);
      const record: EventRecord = {
        id: targetId,
        title: entryTitle,
        day,
        end_day: endDay,
        clock: entryClock,
        note,
        calendar_type: kind,
        annual: annual ? 1 : 0,
        leap: leap ? 1 : 0,
        visibility,
        color,
        category,
        owner: old ? old.owner : currentUser.id,
        sync_readonly: old ? old.sync_readonly : 0,
      };
      store.saveEvent(record, eid !== null);
    }

    return { status: 200, body: { ok: true, ids } };
  });
}

export function createEventsRouter(store: SqliteStore): Router {
  const eventsRouter = Router();

  eventsRouter.get('/api/holidays', requireAuth, (req, res, next) => {
    try {
      const month = requestedMonth(req);
      res.setHeader('Cache-Control', IMMUTABLE_MONTH_CACHE);
      res.json(calendarData.holidaysForMonth(month));
    } catch (err) {
      next(err);
    }
  });

  eventsRouter.get('/api/lunar-picker-month', requireAuth, (req, res, next) => {
    try {
      const stamp = requestedMonth(req);
      const [year, month] = stamp.split('-').map(Number);
      const leap = req.query.leap === '1';
      res.setHeader('Cache-Control', IMMUTABLE_MONTH_CACHE);
      res.json(calendarData.lunarPickerMonth(year, month, leap));
    } catch (err) {
      next(err);
    }
  });

  eventsRouter.get('/api/lunar', requireAuth, (req, res, next) => {
    try {
      const stamp = requestedMonth(req);
      const [year, month] = stamp.split('-').map(Number);
      res.setHeader('Cache-Control', IMMUTABLE_MONTH_CACHE);
      res.json(calendarData.lunarMonth(year, month));
    } catch (err) {
      next(err);
    }
  });

  eventsRouter.get('/api/events', requireAuth, (req, res, next) => {
    try {
      const stamp = requestedMonth(req);
      const uid = req.currentUser!.id;
      const etag = `W/"ev-${store.eventsTag()}-${uid}-${stamp}"`;
      res.setHeader('ETag', etag);
      res.setHeader('Cache-Control', 'private, no-cache');
      if (req.headers['if-none-match'] === etag) {
        res.status(304).end();
        return;
      }

      const [year, month] = stamp.split('-').map(Number);
      const first = `${stamp}-01`;
      const last = `${stamp}-${String(daysInSolarMonth(year, month)).padStart(2, '0')}`;

      const result: Record<string, unknown>[] = [];
      for (const event of store.listVisibleEventsForRange(uid, first, last)) {
        for (const [start, end] of eventSpans(event, year)) {
          if (start > last || end < first) continue;
          for (const segment of calendarSegments(event, start, end)) {
            if (segment.day <= last && segment.end_day >= first) {
              result.push({
                ...event,
                source_day: event.day,
                source_end_day: event.end_day,
                ...segment,
              });
            }
          }
        }
      }

      result.sort((a, b) => {
        const aDay = String(a.day);
        const bDay = String(b.day);
        if (aDay !== bDay) return aDay < bDay ? -1 : 1;
        const aClock = String(a.clock);
        const bClock = String(b.clock);
        if (aClock !== bClock) return aClock < bClock ? -1 : 1;
        return Number(a.id) - Number(b.id);
      });

      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  eventsRouter.post('/api/events', requireAuth, (req, res, next) => {
    try {
      const payload = req.body && typeof req.body === 'object' ? req.body : {};
      const outcome = writeEvent(store, req.currentUser!, null, payload, 'POST');
      res.status(outcome.status).json(outcome.body);
    } catch (err) {
      next(err);
    }
  });

  eventsRouter.put('/api/events/:eid', requireAuth, (req, res, next) => {
    try {
      const eid = Number(req.params.eid);
      if (!Number.isInteger(eid) || eid <= 0) throw new HttpError(404);
      const payload = req.body && typeof req.body === 'object' ? req.body : {};
      const outcome = writeEvent(store, req.currentUser!, eid, payload, 'PUT');
      res.status(outcome.status).json(outcome.body);
    } catch (err) {
      next(err);
    }
  });

  eventsRouter.delete('/api/events/:eid', requireAuth, (req, res, next) => {
    try {
      const eid = Number(req.params.eid);
      if (!Number.isInteger(eid) || eid <= 0) throw new HttpError(404);
      const outcome = writeEvent(store, req.currentUser!, eid, {}, 'DELETE');
      res.status(outcome.status).json(outcome.body);
    } catch (err) {
      next(err);
    }
  });

  return eventsRouter;
}
