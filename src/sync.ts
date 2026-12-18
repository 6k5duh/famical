import crypto from 'node:crypto';
import { Router } from 'express';
import { HttpError, requireAuth } from './auth.ts';
import { isValidSolarIso, isoToUtcMs } from './calendarData.ts';
import { calendarDateMs, eventSpans, writeEvent } from './events.ts';
import { store, type EventRecord, type EventVisibility } from './store.ts';

const DAY_MS = 86_400_000;
const TOKEN_PATTERN = /^[a-zA-Z0-9-]{16,80}$/;
const EXT_KEY_PATTERN = /^[nr]:[0-9]+(?::[0-9]+)?$/;
const HASH_PATTERN = /^[a-f0-9]{64}$/;
const CLOCK_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

function stableJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableJson(obj[k])}`).join(',')}}`;
}

function sha256Hex(value: unknown): string {
  return crypto.createHash('sha256').update(stableJson(value), 'utf8').digest('hex');
}

function calendarRevision(event: EventRecord): string {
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

function nativeRevision(event: EventRecord): string {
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

function formatNativeEvent(event: EventRecord | null | undefined): Record<string, unknown> | null {
  if (!event) return null;
  const author = store.users.get(event.owner)?.name ?? '';
  return {
    ...event,
    author,
    annual: Boolean(event.annual),
    leap: Boolean(event.leap),
    revision: nativeRevision(event),
  };
}

function visibleEvent(eventId: number | null | undefined, uid: number): EventRecord | null {
  if (typeof eventId !== 'number') return null;
  const event = store.events.get(eventId);
  if (!event) return null;
  if (event.visibility !== 'shared' && event.owner !== uid) return null;
  return event;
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

export const syncRouter = Router();

syncRouter.get('/api/native-sync', requireAuth, (req, res) => {
  const uid = req.currentUser!.id;
  const rows = [...store.events.values()]
    .filter((e) => e.visibility === 'shared' || e.owner === uid)
    .sort((a, b) => a.id - b.id);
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
    const receipt = store.nativeReceipts.get(store.receiptKey(uid, operation));
    if (receipt) {
      if (receipt.digest !== digest) {
        res.status(409).json({ error: '이미 처리된 작업 번호입니다.' });
        return;
      }
      res.json({ ok: true, event: formatNativeEvent(visibleEvent(receipt.event_id, uid)) });
      return;
    }

    if (eventId === null) {
      const creation = store.nativeCreations.get(store.creationKey(uid, creationKey));
      if (creation) {
        res.json({
          conflict: true,
          current: formatNativeEvent(visibleEvent(creation.event_id, uid)),
        });
        return;
      }
      if (action === 'delete') {
        store.nativeCreations.set(store.creationKey(uid, creationKey), {
          owner: uid,
          creation_key: creationKey,
          event_id: null,
        });
        store.nativeReceipts.set(store.receiptKey(uid, operation), {
          owner: uid,
          operation,
          digest,
          event_id: null,
        });
        res.json({ ok: true, event: null });
        return;
      }
    }

    const creating = eventId === null;
    if (eventId !== null) {
      const old = visibleEvent(eventId, uid);
      if (!old) {
        res.json({ conflict: true, current: null });
        return;
      }
      if (old.owner !== uid && !req.currentUser!.admin) {
        throw new HttpError(403);
      }
      if (data.revision !== nativeRevision(old)) {
        res.json({ conflict: true, current: formatNativeEvent(old) });
        return;
      }
    }

    const method = action === 'delete' ? 'DELETE' : eventId ? 'PUT' : 'POST';
    const outcome = writeEvent(req.currentUser!, eventId, payload, method);
    if (outcome.status >= 300) {
      res.status(outcome.status).json(outcome.body);
      return;
    }
    if (action === 'save') {
      const ids = outcome.body.ids as number[];
      eventId = ids[0];
    }
    if (creating) {
      store.nativeCreations.set(store.creationKey(uid, creationKey), {
        owner: uid,
        creation_key: creationKey,
        event_id: eventId,
      });
    }
    store.nativeReceipts.set(store.receiptKey(uid, operation), {
      owner: uid,
      operation,
      digest,
      event_id: eventId,
    });
    res.json({ ok: true, event: formatNativeEvent(visibleEvent(eventId, uid)) });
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

    const old = store.calendarConnections.get(uid);
    if (old && old.connection !== token) {
      res.status(409).json({
        error:
          '다른 휴대전화 또는 캘린더가 이미 연결되어 있습니다. 먼저 기존 기기에서 연동을 해제해 주세요.',
      });
      return;
    }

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

    store.calendarConnections.set(uid, {
      owner: uid,
      connection: token,
      label,
      visibility: visibility as EventVisibility,
    });
    res.json({ ok: true });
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

    const old = store.calendarConnections.get(uid);
    if (old && old.connection !== token) {
      res.status(409).json({
        error:
          '다른 휴대전화 또는 캘린더가 이미 연결되어 있습니다. 먼저 기존 기기에서 연동을 해제해 주세요.',
      });
      return;
    }

    store.calendarConnections.delete(uid);
    res.json({ ok: true });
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
    const conn = store.calendarConnections.get(uid);
    if (!conn || conn.connection !== connToken) throw new HttpError(409);

    const own = new Map<number, EventRecord>();
    for (const ev of store.events.values()) {
      if (ev.owner === uid) own.set(ev.id, ev);
    }

    const links: Record<string, unknown>[] = [];
    for (const link of store.calendarLinks.values()) {
      if (link.owner !== uid || link.connection !== conn.connection) continue;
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

    const conn = store.calendarConnections.get(uid);
    if (!conn || conn.connection !== d.connection) throw new HttpError(409);

    const link = store.calendarLinks.get(store.linkKey(uid, conn.connection, key));
    const targetEventId = link ? link.event_id : d.event_id;
    let event =
      typeof targetEventId === 'number'
        ? (() => {
            const candidate = store.events.get(targetEventId);
            return candidate && candidate.owner === uid ? candidate : undefined;
          })()
        : undefined;

    if (event && event.category === 'personal') {
      if (action === 'import' && link) {
        res.json({ ok: true, event: null });
        return;
      }
      throw new HttpError(409);
    }

    if ((action === 'import' || action === 'attach' || action === 'rebind') && link) {
      res.json({ ok: true, event: event ? calendarSyncOutput(event, link.projection_day) : null });
      return;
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
        ? store.calendarLinks.get(store.linkKey(uid, conn.connection, d.replaces_key))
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
      res.json({ ok: true, event: null });
      return;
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
        store.saveEvent(event);
      } else {
        if (!event || event.annual || event.calendar_type !== 'solar') throw new HttpError(409);
        event.title = title;
        event.day = start;
        event.end_day = end;
        event.clock = clock;
        event.note = note;
        store.bumpEventsVersion();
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
        replaced.event_id = null;
      }
    }

    if (link) {
      link.event_id = event!.id;
      link.native_hash = nativeHash;
      link.server_revision = calendarRevision(event!);
      projectionDay = link.projection_day;
    } else {
      for (const existing of store.calendarLinks.values()) {
        if (
          existing.owner === uid &&
          existing.connection === conn.connection &&
          existing.event_id === event!.id &&
          existing.projection_day === projectionDay
        ) {
          throw new HttpError(409);
        }
      }
      store.calendarLinks.set(store.linkKey(uid, conn.connection, key), {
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

    res.json({ ok: true, event: calendarSyncOutput(event, projectionDay) });
  } catch (err) {
    next(err);
  }
});
