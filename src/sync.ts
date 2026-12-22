import crypto from 'node:crypto';
import { Router } from 'express';
import { HttpError, requireAuth } from './auth.ts';
import { isValidSolarIso, isoToUtcMs } from './calendarData.ts';
import { calendarDateMs, eventSpans, writeEvent } from './events.ts';
import type { EventRecord, EventVisibility, EventWithAuthor, SqliteStore } from './store.ts';

const DAY_MS = 86_400_000;
const TOKEN_PATTERN = /^[a-zA-Z0-9-]{16,80}$/;
const EXT_KEY_PATTERN = /^[nr]:[0-9]+(?::[0-9]+)?$/;
const HASH_PATTERN = /^[a-f0-9]{64}$/;
const CLOCK_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

/**
 * Deterministic JSON matching Python's `json.dumps(..., sort_keys=True, ensure_ascii=False)`
 * so existing NAS `calendar.db` revisions and receipts remain bit-for-bit compatible.
 */
export function stableJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => (v === undefined ? 'null' : stableJson(v))).join(', ')}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}: ${stableJson(obj[k])}`).join(', ')}}`;
}

export function sha256Hex(value: unknown): string {
  return crypto.createHash('sha256').update(stableJson(value), 'utf8').digest('hex');
}

export function calendarRevision(event: EventRecord): string {
  return sha256Hex({
    title: event.title,
    day: event.day,
    end_day: event.end_day,
    clock: event.clock,
    note: event.note,
    calendar_type: event.calendar_type,
    annual: event.annual,
    leap: event.leap,
    visibility: event.visibility,
    color: event.color,
  });
}

export function nativeRevision(event: EventRecord): string {
  return sha256Hex({
    title: event.title,
    day: event.day,
    end_day: event.end_day,
    clock: event.clock,
    note: event.note,
    calendar_type: event.calendar_type,
    annual: Boolean(event.annual),
    leap: Boolean(event.leap),
    visibility: event.visibility,
    color: event.color,
    category: event.category,
    owner: event.owner,
    sync_readonly: event.sync_readonly,
  });
}

function formatNativeEvent(event: EventWithAuthor | null | undefined): Record<string, unknown> | null {
  if (!event) return null;
  return {
    ...event,
    annual: Boolean(event.annual),
    leap: Boolean(event.leap),
    revision: nativeRevision(event),
  };
}

function calendarSyncOutput(
  event: EventRecord | undefined,
  projectionDay = '',
  year?: number,
): Record<string, unknown> | null {
  if (!event) return null;
  const rev = calendarRevision(event);
  let outDay = event.day;
  let outEndDay = event.end_day;
  if (projectionDay) {
    const spans = eventSpans(event, year ?? Number(projectionDay.slice(0, 4)));
    const match = spans.find(([s]) => s === projectionDay);
    if (!match) return null;
    outDay = match[0];
    outEndDay = match[1];
  }
  return {
    ...event,
    day: outDay,
    end_day: outEndDay,
    revision: rev,
    projection: Boolean(projectionDay),
  };
}

export function createSyncRouter(store: SqliteStore): Router {
  const syncRouter = Router();

  function visibleEvent(eventId: number | null | undefined, uid: number): EventWithAuthor | null {
    if (typeof eventId !== 'number') return null;
    return store.getVisibleEventWithAuthor(eventId, uid) ?? null;
  }

  syncRouter.get('/api/native-sync', requireAuth, (req, res) => {
    const uid = req.currentUser!.id;
    const rows = store.listVisibleEvents(uid);
    const profile = { ...req.currentUser! };
    const events = rows.map((row) => formatNativeEvent(row)!);
    const version = sha256Hex([
      profile,
      events.map((e) => [e.id, e.revision, e.author]),
    ]);
    if (req.query.version === version) {
      res.json({ protocol: 1, user: profile, version, unchanged: true });
      return;
    }
    res.json({ protocol: 1, user: profile, version, events });
  });

  syncRouter.post('/api/native-sync', requireAuth, (req, res, next) => {
    try {
      const data = req.body;
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw new HttpError(400);

      const uid = req.currentUser!.id;
      const operation = data.operation ?? '';
      let eventId: number | null = data.id ?? null;
      const action = data.action;

      if (typeof operation !== 'string' || !TOKEN_PATTERN.test(operation)) throw new HttpError(400);
      if (
        (action !== 'save' && action !== 'delete') ||
        (eventId !== null && (!Number.isInteger(eventId) || eventId <= 0))
      ) {
        throw new HttpError(400);
      }

      const creationKey = data.creation_key ?? '';
      if (eventId === null && (typeof creationKey !== 'string' || !TOKEN_PATTERN.test(creationKey))) {
        throw new HttpError(400);
      }

      const payload = data.event ?? {};
      if (
        !payload ||
        typeof payload !== 'object' ||
        Array.isArray(payload) ||
        Object.prototype.hasOwnProperty.call(payload, 'entries')
      ) {
        throw new HttpError(400);
      }

      const digest = sha256Hex(data);

      const result = store.transaction(() => {
        const receipt = store.getNativeReceipt(uid, operation);
        if (receipt) {
          if (receipt.digest !== digest) {
            return { status: 409, body: { error: '이미 처리된 작업 번호입니다.' } };
          }
          return {
            status: 200,
            body: { ok: true, event: formatNativeEvent(visibleEvent(receipt.event_id, uid)) },
          };
        }

        if (eventId === null) {
          const creation = store.getNativeCreation(uid, creationKey);
          if (creation) {
            return {
              status: 200,
              body: {
                conflict: true,
                current: formatNativeEvent(visibleEvent(creation.event_id, uid)),
              },
            };
          }
          if (action === 'delete') {
            store.insertNativeCreation({ owner: uid, creation_key: creationKey, event_id: null });
            store.insertNativeReceipt({ owner: uid, operation, digest, event_id: null });
            return { status: 200, body: { ok: true, event: null } };
          }
        }

        const creating = eventId === null;
        if (eventId !== null) {
          const old = visibleEvent(eventId, uid);
          if (!old) {
            return { status: 200, body: { conflict: true, current: null } };
          }
          if (old.owner !== uid && !req.currentUser!.admin) {
            throw new HttpError(403);
          }
          if (data.revision !== nativeRevision(old)) {
            return { status: 200, body: { conflict: true, current: formatNativeEvent(old) } };
          }
        }

        const method = action === 'delete' ? 'DELETE' : eventId ? 'PUT' : 'POST';
        const outcome = writeEvent(store, req.currentUser!, eventId, payload, method);
        if (outcome.status >= 300) {
          return { status: outcome.status, body: outcome.body };
        }
        if (action === 'save') {
          const ids = outcome.body.ids as number[];
          eventId = ids[0];
        }
        if (creating) {
          store.insertNativeCreation({ owner: uid, creation_key: creationKey, event_id: eventId });
        }
        store.insertNativeReceipt({ owner: uid, operation, digest, event_id: eventId });
        return {
          status: 200,
          body: { ok: true, event: formatNativeEvent(visibleEvent(eventId, uid)) },
        };
      });

      res.status(result.status).json(result.body);
    } catch (err) {
      next(err);
    }
  });

  syncRouter.post('/api/calendar-sync/connection', requireAuth, (req, res, next) => {
    try {
      const uid = req.currentUser!.id;
      const d = req.body && typeof req.body === 'object' ? req.body : {};
      const token = d.connection ?? '';
      if (typeof token !== 'string' || !TOKEN_PATTERN.test(token)) throw new HttpError(400);

      const label = d.label ?? '';
      const visibility = d.visibility ?? 'private';
      if (
        typeof label !== 'string' ||
        label.length < 1 ||
        label.length > 200 ||
        (visibility !== 'private' && visibility !== 'shared')
      ) {
        throw new HttpError(400);
      }

      const result = store.transaction(() => {
        const old = store.getCalendarConnection(uid);
        if (old && old.connection !== token) {
          return {
            status: 409,
            body: {
              error:
                '다른 휴대전화 또는 캘린더가 이미 연결되어 있습니다. 먼저 기존 기기에서 연동을 해제해 주세요.',
            },
          };
        }
        store.upsertCalendarConnection({
          owner: uid,
          connection: token,
          label,
          visibility: visibility as EventVisibility,
        });
        return { status: 200, body: { ok: true } };
      });

      res.status(result.status).json(result.body);
    } catch (err) {
      next(err);
    }
  });

  syncRouter.delete('/api/calendar-sync/connection', requireAuth, (req, res, next) => {
    try {
      const uid = req.currentUser!.id;
      const d = req.body && typeof req.body === 'object' ? req.body : {};
      const token = d.connection ?? '';
      if (typeof token !== 'string' || !TOKEN_PATTERN.test(token)) throw new HttpError(400);

      const result = store.transaction(() => {
        const old = store.getCalendarConnection(uid);
        if (old && old.connection !== token) {
          return {
            status: 409,
            body: {
              error:
                '다른 휴대전화 또는 캘린더가 이미 연결되어 있습니다. 먼저 기존 기기에서 연동을 해제해 주세요.',
            },
          };
        }
        store.deleteCalendarConnection(uid);
        return { status: 200, body: { ok: true } };
      });

      res.status(result.status).json(result.body);
    } catch (err) {
      next(err);
    }
  });

  syncRouter.get('/api/calendar-sync', requireAuth, (req, res, next) => {
    try {
      const uid = req.currentUser!.id;
      const fromStr = String(req.query.from ?? '');
      const toStr = String(req.query.to ?? '');
      if (!isValidSolarIso(fromStr) || !isValidSolarIso(toStr)) throw new HttpError(400);
      const diffDays = Math.round((isoToUtcMs(toStr) - isoToUtcMs(fromStr)) / DAY_MS);
      if (diffDays < 0 || diffDays > 550) throw new HttpError(400);

      const connToken = String(req.query.connection ?? '');
      const conn = store.getCalendarConnection(uid);
      if (!conn || conn.connection !== connToken) throw new HttpError(409);

      const own = new Map<number, EventRecord>();
      for (const ev of store.listOwnEvents(uid)) {
        own.set(ev.id, ev);
      }

      const links: Record<string, unknown>[] = [];
      for (const link of store.listCalendarLinks(uid, conn.connection)) {
        const event = link.event_id !== null ? own.get(link.event_id) : undefined;
        if (event && event.category === 'personal') continue;
        links.push({
          ...link,
          event: event ? calendarSyncOutput(event, link.projection_day) : null,
        });
      }

      const fromYear = Number(fromStr.slice(0, 4));
      const toYear = Number(toStr.slice(0, 4));
      const events: Record<string, unknown>[] = [];
      for (const event of own.values()) {
        if (event.category === 'personal') continue;
        const seen = new Set<string>();
        for (let year = fromYear; year <= toYear; year++) {
          for (const [start, end] of eventSpans(event, year)) {
            if (seen.has(start) || start > toStr || end < fromStr) continue;
            seen.add(start);
            const projection = Boolean(event.annual || event.calendar_type === 'lunar');
            const formatted = calendarSyncOutput(event, projection ? start : '', year);
            if (formatted) events.push(formatted);
          }
        }
      }

      res.json({ events, links, visibility: conn.visibility, user_id: uid });
    } catch (err) {
      next(err);
    }
  });

  syncRouter.post('/api/calendar-sync/item', requireAuth, (req, res, next) => {
    try {
      const uid = req.currentUser!.id;
      const d = req.body && typeof req.body === 'object' ? req.body : {};
      const key = d.external_key ?? '';
      const action = d.action;
      const nativeHash = d.native_hash ?? '';
      if (typeof key !== 'string' || !EXT_KEY_PATTERN.test(key)) throw new HttpError(400);
      if (typeof nativeHash !== 'string' || !HASH_PATTERN.test(nativeHash)) throw new HttpError(400);

      const body = store.transaction(() => {
        const conn = store.getCalendarConnection(uid);
        if (!conn || conn.connection !== d.connection) throw new HttpError(409);

        const link = store.getCalendarLink(uid, conn.connection, key);
        const targetEventId = link ? link.event_id : d.event_id;
        let event =
          typeof targetEventId === 'number'
            ? (() => {
                const candidate = store.getEventById(targetEventId);
                return candidate && candidate.owner === uid ? candidate : undefined;
              })()
            : undefined;

        if (event && event.category === 'personal') {
          if (action === 'import' && link) {
            return { ok: true, event: null };
          }
          throw new HttpError(409);
        }

        if ((action === 'import' || action === 'attach' || action === 'rebind') && link) {
          return { ok: true, event: event ? calendarSyncOutput(event, link.projection_day) : null };
        }

        const allowedActions = new Set([
          'import',
          'attach',
          'update',
          'delete',
          'checkpoint',
          'restore',
          'rebind',
        ]);
        if (!allowedActions.has(action)) throw new HttpError(400);

        const replaced =
          action === 'rebind' && typeof d.replaces_key === 'string'
            ? store.getCalendarLink(uid, conn.connection, d.replaces_key)
            : undefined;
        if (action === 'rebind') {
          if (!replaced || !event || replaced.event_id !== event.id || key.startsWith('r:')) {
            throw new HttpError(409);
          }
        }

        if (action === 'restore') {
          if (
            !link ||
            event ||
            d.revision !== link.server_revision ||
            link.mode === 'projection'
          ) {
            throw new HttpError(409);
          }
        } else if (action !== 'import') {
          if (!event) throw new HttpError(409);
          if (d.revision !== calendarRevision(event)) throw new HttpError(409);
        }

        if ((action === 'update' || action === 'delete' || action === 'checkpoint') && !link) {
          throw new HttpError(409);
        }
        if ((action === 'update' || action === 'delete') && link?.mode === 'projection') {
          throw new HttpError(409);
        }

        if (action === 'delete') {
          store.deleteEvent(event!.id);
          return { ok: true, event: null };
        }

        if (action === 'import' || action === 'update' || action === 'restore') {
          const payload = d.event;
          if (!payload || typeof payload !== 'object') throw new HttpError(400);
          const title = payload.title ?? '';
          const note = payload.note ?? '';
          const clock = payload.clock ?? '';
          const start = payload.day ?? '';
          const end = payload.end_day ?? start;
          try {
            const diff = Math.round(
              (calendarDateMs(end, 'solar') - calendarDateMs(start, 'solar')) / DAY_MS,
            );
            if (diff < 0 || diff > 365) throw new HttpError(400);
          } catch {
            throw new HttpError(400);
          }
          if (
            typeof title !== 'string' ||
            title.length < 1 ||
            title.length > 100 ||
            typeof note !== 'string' ||
            note.length > 2000 ||
            typeof clock !== 'string' ||
            (clock && !CLOCK_PATTERN.test(clock))
          ) {
            throw new HttpError(400);
          }

          if (action === 'import' || action === 'restore') {
            const eid = store.nextEventId();
            event = {
              id: eid,
              title,
              day: start,
              end_day: end,
              clock,
              note,
              calendar_type: 'solar',
              annual: 0,
              leap: 0,
              visibility: action === 'restore' ? 'private' : conn.visibility,
              color: 'sage',
              category: 'family',
              owner: uid,
              sync_readonly: key.startsWith('r:') ? 1 : 0,
            };
            store.saveEvent(event, false);
          } else {
            if (!event || event.annual || event.calendar_type !== 'solar') throw new HttpError(409);
            event = { ...event, title, day: start, end_day: end, clock, note };
            store.saveEvent(event, true);
          }
        }

        let mode = key.startsWith('r:') ? 'occurrence' : 'normal';
        let projectionDay = '';
        if (action === 'attach' || action === 'rebind') {
          projectionDay = d.projection_day ?? '';
          if (typeof projectionDay !== 'string') throw new HttpError(400);
          if (projectionDay && !isValidSolarIso(projectionDay)) throw new HttpError(400);
          if (event!.annual || event!.calendar_type === 'lunar') {
            if (!projectionDay || !calendarSyncOutput(event, projectionDay)) throw new HttpError(400);
            mode = 'projection';
          } else if (projectionDay) {
            throw new HttpError(400);
          }
          if (replaced) {
            if (projectionDay !== replaced.projection_day) throw new HttpError(409);
            store.clearCalendarLinkEvent(uid, conn.connection, replaced.external_key);
          }
        }

        if (link) {
          projectionDay = link.projection_day;
          store.upsertCalendarLink({
            ...link,
            event_id: event!.id,
            native_hash: nativeHash,
            server_revision: calendarRevision(event!),
          });
        } else {
          if (store.hasDuplicateCalendarLink(uid, conn.connection, event!.id, projectionDay)) {
            throw new HttpError(409);
          }
          store.upsertCalendarLink({
            owner: uid,
            connection: conn.connection,
            external_key: key,
            event_id: event!.id,
            mode,
            projection_day: projectionDay,
            native_hash: nativeHash,
            server_revision: calendarRevision(event!),
          });
        }

        return { ok: true, event: calendarSyncOutput(event, projectionDay) };
      });

      res.json(body);
    } catch (err) {
      next(err);
    }
  });

  return syncRouter;
}
