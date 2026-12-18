import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import bcrypt from 'bcryptjs';

export type ShiftTeam = 'A' | 'B' | 'none';
export type EventVisibility = 'shared' | 'private';
export type EventCategory = 'family' | 'work' | 'personal';
export type CalendarType = 'solar' | 'lunar';

export interface UserRecord {
  id: number;
  username: string;
  name: string;
  password: string;
  admin: 0 | 1;
  shift_team: ShiftTeam;
  shift_on: 0 | 1;
}

export interface UserProfile {
  id: number;
  username: string;
  name: string;
  admin: 0 | 1;
  shift_team: ShiftTeam;
  shift_on: 0 | 1;
}

export interface EventRecord {
  id: number;
  title: string;
  day: string;
  end_day: string;
  clock: string;
  note: string;
  calendar_type: CalendarType;
  annual: 0 | 1;
  leap: 0 | 1;
  visibility: EventVisibility;
  color: string;
  category: EventCategory;
  owner: number;
  sync_readonly: 0 | 1;
}

export interface EventWithAuthor extends EventRecord {
  author: string;
}

export interface DeviceSessionRecord {
  digest: string;
  userId: number;
  expiresAt: number;
}

export interface CalendarConnectionRecord {
  owner: number;
  connection: string;
  label: string;
  visibility: EventVisibility;
}

export interface CalendarLinkRecord {
  owner: number;
  connection: string;
  external_key: string;
  event_id: number | null;
  mode: string;
  projection_day: string;
  native_hash: string;
  server_revision: string;
}

export interface NativeReceiptRecord {
  owner: number;
  operation: string;
  digest: string;
  event_id: number | null;
}

export interface NativeCreationRecord {
  owner: number;
  creation_key: string;
  event_id: number | null;
}

export const USERNAME_PATTERN = /^[a-zA-Z0-9_.-]{1,40}$/;
const SESSION_CLEANUP_INTERVAL_SEC = 3600;
const SALT_CHARS = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';

export function toUserProfile(u: UserRecord): UserProfile {
  return {
    id: u.id,
    username: u.username,
    name: u.name,
    admin: u.admin,
    shift_team: u.shift_team,
    shift_on: u.shift_on,
  };
}

export function sessionDigest(token: string): string {
  return crypto.createHash('sha256').update(token, 'ascii').digest('hex');
}

function randomSalt(length = 16): string {
  const bytes = crypto.randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i++) {
    out += SALT_CHARS[bytes[i] % SALT_CHARS.length];
  }
  return out;
}

function scryptAsync(
  password: string,
  salt: string,
  n: number,
  r: number,
  p: number,
  dklen = 64,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const maxmem = Math.max(128 * n * r * 2, 64 * 1024 * 1024);
    crypto.scrypt(
      Buffer.from(password, 'utf8'),
      Buffer.from(salt, 'utf8'),
      dklen,
      { N: n, r, p, maxmem },
      (err, derivedKey) => {
        if (err) reject(err);
        else resolve(derivedKey);
      },
    );
  });
}

function pbkdf2Async(
  password: string,
  salt: string,
  iterations: number,
  digest: string,
): Promise<Buffer> {
  const keylen = digest === 'sha512' ? 64 : digest === 'sha1' ? 20 : 32;
  return new Promise((resolve, reject) => {
    crypto.pbkdf2(
      Buffer.from(password, 'utf8'),
      Buffer.from(salt, 'utf8'),
      iterations,
      keylen,
      digest,
      (err, derivedKey) => {
        if (err) reject(err);
        else resolve(derivedKey);
      },
    );
  });
}

function safeHexEqual(aHex: string, bHex: string): boolean {
  const a = Buffer.from(aHex, 'utf8');
  const b = Buffer.from(bHex, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** Generate a Werkzeug 3.x compatible scrypt hash (cross-compatible with Python Flask & Node.js). */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomSalt(16);
  const derived = await scryptAsync(password, salt, 32768, 8, 1, 64);
  return `scrypt:32768:8:1$${salt}$${derived.toString('hex')}`;
}

export function hashPasswordSync(password: string): string {
  const salt = randomSalt(16);
  const derived = crypto.scryptSync(
    Buffer.from(password, 'utf8'),
    Buffer.from(salt, 'utf8'),
    64,
    { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 },
  );
  return `scrypt:32768:8:1$${salt}$${derived.toString('hex')}`;
}

/** Verify Werkzeug scrypt/pbkdf2 hashes (existing NAS DB) as well as bcrypt hashes. */
export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  if (!storedHash || typeof storedHash !== 'string') return false;
  if (storedHash.startsWith('$2a$') || storedHash.startsWith('$2b$') || storedHash.startsWith('$2y$')) {
    return bcrypt.compare(password, storedHash);
  }
  const parts = storedHash.split('$');
  if (parts.length !== 3) return false;
  const [method, salt, expectedHex] = parts;
  if (method.startsWith('scrypt:')) {
    const [, nStr, rStr, pStr] = method.split(':');
    const n = Number(nStr);
    const r = Number(rStr);
    const p = Number(pStr);
    if (!Number.isInteger(n) || !Number.isInteger(r) || !Number.isInteger(p) || n <= 0 || r <= 0 || p <= 0) {
      return false;
    }
    const derived = await scryptAsync(password, salt, n, r, p, expectedHex.length / 2 || 64);
    return safeHexEqual(derived.toString('hex'), expectedHex);
  }
  if (method.startsWith('pbkdf2:')) {
    const [, digest = 'sha256', iterStr = '600000'] = method.split(':');
    const iterations = Number(iterStr);
    if (!Number.isInteger(iterations) || iterations <= 0) return false;
    const derived = await pbkdf2Async(password, salt, iterations, digest);
    return safeHexEqual(derived.toString('hex'), expectedHex);
  }
  return false;
}

function loadSessionKey(dataDir: string): string {
  if (process.env.SESSION_SECRET) return process.env.SESSION_SECRET;
  const keyPath = path.join(dataDir, 'secret.key');
  if (fs.existsSync(keyPath)) {
    const existing = fs.readFileSync(keyPath, 'ascii').trim();
    if (existing) return existing;
  }
  const generated = crypto.randomBytes(32).toString('hex');
  try {
    fs.writeFileSync(keyPath, generated, { encoding: 'ascii', flag: 'wx' });
    return generated;
  } catch {
    if (fs.existsSync(keyPath)) {
      return fs.readFileSync(keyPath, 'ascii').trim();
    }
    return generated;
  }
}

class SqliteStore {
  private readonly db: DatabaseSync;
  private nextSessionCleanupSec = 0;
  private _eventsVersion = 1;

  readonly dataDir: string;
  readonly dummyHash: string;
  readonly sessionSecret: string;

  constructor() {
    this.dataDir = path.resolve(process.env.DATA_DIR || path.join(process.cwd(), 'data'));
    fs.mkdirSync(this.dataDir, { recursive: true });

    const dbPath = path.join(this.dataDir, 'calendar.db');
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 20000;');
    this.migrate();

    this.dummyHash = hashPasswordSync(crypto.randomBytes(16).toString('hex'));
    this.sessionSecret = loadSessionKey(this.dataDir);
    this.bootstrapAdmin();
  }

  private migrate(): void {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const versionRow = this.db.prepare('PRAGMA user_version').get() as { user_version: number };
      const version = Number(versionRow?.user_version ?? 0);
      if (version < 0 || version > 1) {
        throw new Error(`Unsupported calendar.db user_version ${version}; supported versions are 0..1.`);
      }
      if (version === 0) {
        this.adoptSchema();
        this.db.exec('PRAGMA user_version = 1');
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  private adoptSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY,
        username TEXT UNIQUE NOT NULL,
        name TEXT NOT NULL,
        password TEXT NOT NULL,
        admin INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS events (
        id INTEGER PRIMARY KEY,
        title TEXT NOT NULL,
        day TEXT NOT NULL,
        clock TEXT NOT NULL,
        note TEXT NOT NULL,
        owner INTEGER NOT NULL REFERENCES users(id)
      );
    `);

    const eventCols = new Set(
      (this.db.prepare('PRAGMA table_info(events)').all() as { name: string }[]).map((r) => r.name),
    );
    const extraEventCols: [string, string][] = [
      ['calendar_type', "TEXT NOT NULL DEFAULT 'solar'"],
      ['annual', 'INTEGER NOT NULL DEFAULT 0'],
      ['leap', 'INTEGER NOT NULL DEFAULT 0'],
      ['end_day', "TEXT NOT NULL DEFAULT ''"],
      ['visibility', "TEXT NOT NULL DEFAULT 'shared'"],
      ['color', "TEXT NOT NULL DEFAULT 'sage'"],
    ];
    for (const [col, def] of extraEventCols) {
      if (!eventCols.has(col)) {
        this.db.exec(`ALTER TABLE events ADD COLUMN ${col} ${def}`);
      }
    }
    this.db.exec("UPDATE events SET end_day=day WHERE end_day=''");

    const userCols = new Set(
      (this.db.prepare('PRAGMA table_info(users)').all() as { name: string }[]).map((r) => r.name),
    );
    if (!userCols.has('shift_team')) {
      this.db.exec("ALTER TABLE users ADD COLUMN shift_team TEXT NOT NULL DEFAULT 'A'");
    }
    if (!userCols.has('shift_on')) {
      this.db.exec('ALTER TABLE users ADD COLUMN shift_on INTEGER NOT NULL DEFAULT 1');
    }

    const addCategory = `
      ALTER TABLE events ADD COLUMN category TEXT NOT NULL DEFAULT 'family'
      CHECK(category IN ('family','work','personal') AND (category != 'personal' OR visibility='private'))
    `;
    if (!eventCols.has('category')) {
      this.db.exec(addCategory);
    } else {
      const schemaRow = this.db
        .prepare("SELECT sql FROM sqlite_schema WHERE type='table' AND name='events'")
        .get() as { sql: string } | undefined;
      if (schemaRow && !schemaRow.sql.includes("'personal'")) {
        this.db.exec('ALTER TABLE events RENAME COLUMN category TO previous_category');
        this.db.exec(addCategory);
        this.db.exec('UPDATE events SET category=previous_category');
        this.db.exec('ALTER TABLE events DROP COLUMN previous_category');
      }
    }
    if (!eventCols.has('sync_readonly')) {
      this.db.exec('ALTER TABLE events ADD COLUMN sync_readonly INTEGER NOT NULL DEFAULT 0');
    }

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS event_ids(id INTEGER PRIMARY KEY AUTOINCREMENT);
      INSERT OR IGNORE INTO event_ids(id) SELECT MAX(id) FROM events HAVING MAX(id)>0;
      CREATE TABLE IF NOT EXISTS calendar_connections (
        owner INTEGER PRIMARY KEY REFERENCES users(id),
        connection TEXT NOT NULL,
        label TEXT NOT NULL,
        visibility TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS calendar_links (
        owner INTEGER NOT NULL REFERENCES users(id),
        connection TEXT NOT NULL,
        external_key TEXT NOT NULL,
        event_id INTEGER REFERENCES events(id) ON DELETE SET NULL,
        mode TEXT NOT NULL,
        projection_day TEXT NOT NULL DEFAULT '',
        native_hash TEXT NOT NULL,
        server_revision TEXT NOT NULL,
        PRIMARY KEY(owner,connection,external_key)
      );
      CREATE TABLE IF NOT EXISTS native_receipts (
        owner INTEGER NOT NULL REFERENCES users(id),
        operation TEXT NOT NULL,
        digest TEXT NOT NULL,
        event_id INTEGER,
        PRIMARY KEY(owner,operation)
      );
      CREATE TABLE IF NOT EXISTS native_creations (
        owner INTEGER NOT NULL REFERENCES users(id),
        creation_key TEXT NOT NULL,
        event_id INTEGER REFERENCES events(id) ON DELETE SET NULL,
        PRIMARY KEY(owner,creation_key)
      );
      CREATE TABLE IF NOT EXISTS login_attempts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ip TEXT NOT NULL,
        username TEXT,
        started REAL NOT NULL
      );
      CREATE INDEX IF NOT EXISTS login_attempts_ip ON login_attempts(ip, started);
      CREATE INDEX IF NOT EXISTS login_attempts_age ON login_attempts(started);
      DROP TABLE IF EXISTS attempts;
      CREATE TABLE IF NOT EXISTS device_sessions (
        digest TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        expires_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS device_sessions_expiry ON device_sessions(expires_at);
    `);
  }

  private bootstrapAdmin(): void {
    const hasUsers = this.db.prepare('SELECT 1 FROM users LIMIT 1').get();
    if (hasUsers) return;

    const envPassword = process.env.INITIAL_ADMIN_PASSWORD;
    const isProduction = process.env.NODE_ENV === 'production';
    if (isProduction && !envPassword) {
      return;
    }

    const username = (process.env.INITIAL_ADMIN_USERNAME || 'admin').trim();
    const name = (process.env.INITIAL_ADMIN_NAME || '관리자').trim();
    const password = envPassword || 'admin12345678';
    const validUsername = USERNAME_PATTERN.test(username) ? username : 'admin';
    const validName = name.length >= 1 && name.length <= 80 ? name : '관리자';
    const validPassword = password.length >= 12 && password.length <= 200 ? password : 'admin12345678';

    this.db
      .prepare('INSERT INTO users(username,name,password,admin) VALUES(?,?,?,1)')
      .run(validUsername, validName, hashPasswordSync(validPassword));
  }

  get eventsVersion(): number {
    return this._eventsVersion;
  }

  bumpEventsVersion(): void {
    this._eventsVersion++;
  }

  private mapUser(row: Record<string, unknown> | undefined): UserRecord | undefined {
    if (!row) return undefined;
    return {
      id: Number(row.id),
      username: String(row.username),
      name: String(row.name),
      password: String(row.password),
      admin: Number(row.admin) ? 1 : 0,
      shift_team: (row.shift_team === 'B' || row.shift_team === 'none' ? row.shift_team : 'A') as ShiftTeam,
      shift_on: Number(row.shift_on) ? 1 : 0,
    };
  }

  private mapEvent(row: Record<string, unknown>): EventRecord {
    return {
      id: Number(row.id),
      title: String(row.title),
      day: String(row.day),
      end_day: String(row.end_day || row.day),
      clock: String(row.clock ?? ''),
      note: String(row.note ?? ''),
      calendar_type: (row.calendar_type === 'lunar' ? 'lunar' : 'solar') as CalendarType,
      annual: Number(row.annual) ? 1 : 0,
      leap: Number(row.leap) ? 1 : 0,
      visibility: (row.visibility === 'private' ? 'private' : 'shared') as EventVisibility,
      color: String(row.color || 'sage'),
      category: (row.category === 'work' || row.category === 'personal' ? row.category : 'family') as EventCategory,
      owner: Number(row.owner),
      sync_readonly: Number(row.sync_readonly) ? 1 : 0,
    };
  }

  getUserById(id: number): UserRecord | undefined {
    const row = this.db.prepare('SELECT * FROM users WHERE id=?').get(id) as Record<string, unknown> | undefined;
    return this.mapUser(row);
  }

  findUserByUsername(username: string): UserRecord | undefined {
    const row = this.db
      .prepare('SELECT * FROM users WHERE username=?')
      .get(username) as Record<string, unknown> | undefined;
    return this.mapUser(row);
  }

  listUsers(): { id: number; username: string; name: string; admin: 0 | 1 }[] {
    const rows = this.db
      .prepare('SELECT id, username, name, admin FROM users ORDER BY id')
      .all() as Record<string, unknown>[];
    return rows.map((r) => ({
      id: Number(r.id),
      username: String(r.username),
      name: String(r.name),
      admin: Number(r.admin) ? 1 : 0,
    }));
  }

  async createUserAsync(input: {
    username: string;
    name: string;
    password: string;
    admin: boolean;
  }): Promise<UserRecord> {
    const passwordHash = await hashPassword(input.password);
    const res = this.db
      .prepare('INSERT INTO users(username,name,password,admin) VALUES(?,?,?,?)')
      .run(input.username, input.name, passwordHash, input.admin ? 1 : 0);
    return this.getUserById(Number(res.lastInsertRowid))!;
  }

  updateUserPreferences(uid: number, team: ShiftTeam, enabled: boolean): UserRecord | undefined {
    this.db
      .prepare('UPDATE users SET shift_team=?, shift_on=? WHERE id=?')
      .run(team, enabled ? 1 : 0, uid);
    return this.getUserById(uid);
  }

  updateUserPassword(uid: number, passwordHash: string): void {
    this.db.prepare('UPDATE users SET password=? WHERE id=?').run(passwordHash, uid);
  }

  getDeviceSession(digest: string): DeviceSessionRecord | undefined {
    const row = this.db
      .prepare('SELECT digest, user_id, expires_at FROM device_sessions WHERE digest=?')
      .get(digest) as Record<string, unknown> | undefined;
    if (!row) return undefined;
    return {
      digest: String(row.digest),
      userId: Number(row.user_id),
      expiresAt: Number(row.expires_at),
    };
  }

  putDeviceSession(digest: string, userId: number, expiresAt: number): void {
    this.db
      .prepare('INSERT OR REPLACE INTO device_sessions(digest, user_id, expires_at) VALUES(?,?,?)')
      .run(digest, userId, expiresAt);
  }

  deleteDeviceSession(digest: string): void {
    this.db.prepare('DELETE FROM device_sessions WHERE digest=?').run(digest);
  }

  deleteUserSessions(userId: number): void {
    this.db.prepare('DELETE FROM device_sessions WHERE user_id=?').run(userId);
  }

  maybePruneExpiredSessions(nowSec: number): void {
    if (nowSec < this.nextSessionCleanupSec) return;
    this.nextSessionCleanupSec = nowSec + SESSION_CLEANUP_INTERVAL_SEC;
    try {
      this.db
        .prepare(
          'DELETE FROM device_sessions WHERE rowid IN (SELECT rowid FROM device_sessions WHERE expires_at<=? ORDER BY expires_at LIMIT 256)',
        )
        .run(nowSec);
    } catch {
      // Expiry is also enforced on every lookup.
    }
  }

  reserveLoginAttempt(
    ip: string,
    username: string,
    windowSec: number,
    ipLimit: number,
    accountIpLimit: number,
  ): { ok: true; id: number } | { ok: false; retryAfter: number } {
    const now = Date.now() / 1000;
    this.db.prepare('DELETE FROM login_attempts WHERE started <= ?').run(now - windowSec);
    const attempts = this.db
      .prepare('SELECT username, started FROM login_attempts WHERE ip=? ORDER BY started')
      .all(ip) as { username: string | null; started: number }[];
    const accountAttempts = attempts.filter((a) => a.username === username);

    const fullWindows: number[] = [];
    if (attempts.length >= ipLimit) fullWindows.push(attempts[0].started);
    if (accountAttempts.length >= accountIpLimit) fullWindows.push(accountAttempts[0].started);
    if (fullWindows.length > 0) {
      const retryAfter = Math.max(1, Math.ceil(Math.max(...fullWindows) + windowSec - now));
      return { ok: false, retryAfter };
    }
    const res = this.db
      .prepare('INSERT INTO login_attempts(ip,username,started) VALUES(?,?,?)')
      .run(ip, username, now);
    return { ok: true, id: Number(res.lastInsertRowid) };
  }

  clearLoginAttemptOnSuccess(ip: string, username: string, attemptId: number): void {
    this.db.prepare('DELETE FROM login_attempts WHERE id=?').run(attemptId);
    this.db
      .prepare('UPDATE login_attempts SET username=NULL WHERE ip=? AND username=? AND id<?')
      .run(ip, username, attemptId);
  }

  nextEventId(): number {
    const res = this.db.prepare('INSERT INTO event_ids DEFAULT VALUES').run();
    return Number(res.lastInsertRowid);
  }

  getEventById(id: number): EventRecord | undefined {
    const row = this.db.prepare('SELECT * FROM events WHERE id=?').get(id) as Record<string, unknown> | undefined;
    return row ? this.mapEvent(row) : undefined;
  }

  getVisibleEventWithAuthor(id: number, uid: number): EventWithAuthor | undefined {
    const row = this.db
      .prepare(
        "SELECT e.*, u.name AS author FROM events e JOIN users u ON e.owner=u.id WHERE e.id=? AND (e.visibility='shared' OR e.owner=?)",
      )
      .get(id, uid) as Record<string, unknown> | undefined;
    if (!row) return undefined;
    return { ...this.mapEvent(row), author: String(row.author ?? '') };
  }

  listVisibleEvents(uid: number): EventWithAuthor[] {
    const rows = this.db
      .prepare(
        "SELECT e.*, u.name AS author FROM events e JOIN users u ON e.owner=u.id WHERE e.visibility='shared' OR e.owner=? ORDER BY e.id",
      )
      .all(uid) as Record<string, unknown>[];
    return rows.map((r) => ({ ...this.mapEvent(r), author: String(r.author ?? '') }));
  }

  listOwnEvents(uid: number): EventRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM events WHERE owner=? ORDER BY id')
      .all(uid) as Record<string, unknown>[];
    return rows.map((r) => this.mapEvent(r));
  }

  saveEvent(record: EventRecord, isUpdate = false): void {
    if (isUpdate) {
      this.db
        .prepare(
          'UPDATE events SET title=?,day=?,clock=?,note=?,calendar_type=?,annual=?,leap=?,end_day=?,visibility=?,color=?,category=? WHERE id=?',
        )
        .run(
          record.title,
          record.day,
          record.clock,
          record.note,
          record.calendar_type,
          record.annual,
          record.leap,
          record.end_day,
          record.visibility,
          record.color,
          record.category,
          record.id,
        );
    } else {
      this.db
        .prepare(
          'INSERT INTO events(id,title,day,clock,note,calendar_type,annual,leap,end_day,visibility,color,category,owner,sync_readonly) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
        )
        .run(
          record.id,
          record.title,
          record.day,
          record.clock,
          record.note,
          record.calendar_type,
          record.annual,
          record.leap,
          record.end_day,
          record.visibility,
          record.color,
          record.category,
          record.owner,
          record.sync_readonly,
        );
    }
    this.bumpEventsVersion();
  }

  deleteEvent(eventId: number): void {
    this.db.prepare('DELETE FROM events WHERE id=?').run(eventId);
    this.bumpEventsVersion();
  }

  // Calendar sync helpers
  getCalendarConnection(owner: number): CalendarConnectionRecord | undefined {
    const row = this.db
      .prepare('SELECT * FROM calendar_connections WHERE owner=?')
      .get(owner) as Record<string, unknown> | undefined;
    if (!row) return undefined;
    return {
      owner: Number(row.owner),
      connection: String(row.connection),
      label: String(row.label),
      visibility: (row.visibility === 'shared' ? 'shared' : 'private') as EventVisibility,
    };
  }

  upsertCalendarConnection(record: CalendarConnectionRecord): void {
    this.db
      .prepare(
        'INSERT INTO calendar_connections(owner,connection,label,visibility) VALUES(?,?,?,?) ON CONFLICT(owner) DO UPDATE SET label=excluded.label, visibility=excluded.visibility',
      )
      .run(record.owner, record.connection, record.label, record.visibility);
  }

  deleteCalendarConnection(owner: number): void {
    this.db.prepare('DELETE FROM calendar_connections WHERE owner=?').run(owner);
  }

  private mapLink(row: Record<string, unknown>): CalendarLinkRecord {
    return {
      owner: Number(row.owner),
      connection: String(row.connection),
      external_key: String(row.external_key),
      event_id: row.event_id === null || row.event_id === undefined ? null : Number(row.event_id),
      mode: String(row.mode),
      projection_day: String(row.projection_day ?? ''),
      native_hash: String(row.native_hash),
      server_revision: String(row.server_revision),
    };
  }

  listCalendarLinks(owner: number, connection: string): CalendarLinkRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM calendar_links WHERE owner=? AND connection=?')
      .all(owner, connection) as Record<string, unknown>[];
    return rows.map((r) => this.mapLink(r));
  }

  getCalendarLink(owner: number, connection: string, externalKey: string): CalendarLinkRecord | undefined {
    const row = this.db
      .prepare('SELECT * FROM calendar_links WHERE owner=? AND connection=? AND external_key=?')
      .get(owner, connection, externalKey) as Record<string, unknown> | undefined;
    return row ? this.mapLink(row) : undefined;
  }

  hasCalendarLinkForEvent(eventId: number): boolean {
    return Boolean(this.db.prepare('SELECT 1 FROM calendar_links WHERE event_id=? LIMIT 1').get(eventId));
  }

  hasDuplicateCalendarLink(owner: number, connection: string, eventId: number, projectionDay: string): boolean {
    return Boolean(
      this.db
        .prepare(
          'SELECT 1 FROM calendar_links WHERE owner=? AND connection=? AND event_id=? AND projection_day=? LIMIT 1',
        )
        .get(owner, connection, eventId, projectionDay),
    );
  }

  upsertCalendarLink(record: CalendarLinkRecord): void {
    this.db
      .prepare(
        `INSERT INTO calendar_links(owner,connection,external_key,event_id,mode,projection_day,native_hash,server_revision)
         VALUES(?,?,?,?,?,?,?,?)
         ON CONFLICT(owner,connection,external_key) DO UPDATE SET
           event_id=excluded.event_id,
           native_hash=excluded.native_hash,
           server_revision=excluded.server_revision`,
      )
      .run(
        record.owner,
        record.connection,
        record.external_key,
        record.event_id,
        record.mode,
        record.projection_day,
        record.native_hash,
        record.server_revision,
      );
  }

  clearCalendarLinkEvent(owner: number, connection: string, externalKey: string): void {
    this.db
      .prepare('UPDATE calendar_links SET event_id=NULL WHERE owner=? AND connection=? AND external_key=?')
      .run(owner, connection, externalKey);
  }

  // Native sync helpers
  getNativeReceipt(owner: number, operation: string): NativeReceiptRecord | undefined {
    const row = this.db
      .prepare('SELECT * FROM native_receipts WHERE owner=? AND operation=?')
      .get(owner, operation) as Record<string, unknown> | undefined;
    if (!row) return undefined;
    return {
      owner: Number(row.owner),
      operation: String(row.operation),
      digest: String(row.digest),
      event_id: row.event_id === null || row.event_id === undefined ? null : Number(row.event_id),
    };
  }

  insertNativeReceipt(record: NativeReceiptRecord): void {
    this.db
      .prepare('INSERT INTO native_receipts(owner,operation,digest,event_id) VALUES(?,?,?,?)')
      .run(record.owner, record.operation, record.digest, record.event_id);
  }

  getNativeCreation(owner: number, creationKey: string): NativeCreationRecord | undefined {
    const row = this.db
      .prepare('SELECT * FROM native_creations WHERE owner=? AND creation_key=?')
      .get(owner, creationKey) as Record<string, unknown> | undefined;
    if (!row) return undefined;
    return {
      owner: Number(row.owner),
      creation_key: String(row.creation_key),
      event_id: row.event_id === null || row.event_id === undefined ? null : Number(row.event_id),
    };
  }

  insertNativeCreation(record: NativeCreationRecord): void {
    this.db
      .prepare('INSERT INTO native_creations(owner,creation_key,event_id) VALUES(?,?,?)')
      .run(record.owner, record.creation_key, record.event_id);
  }
}

export const store = new SqliteStore();
