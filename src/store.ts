import crypto from 'node:crypto';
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

export interface DeviceSessionRecord {
  digest: string;
  userId: number;
  expiresAt: number;
}

export interface LoginAttemptRecord {
  id: number;
  ip: string;
  username: string | null;
  started: number;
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

class InMemoryStore {
  users = new Map<number, UserRecord>();
  events = new Map<number, EventRecord>();
  deviceSessions = new Map<string, DeviceSessionRecord>();
  loginAttempts: LoginAttemptRecord[] = [];
  calendarConnections = new Map<number, CalendarConnectionRecord>();
  calendarLinks = new Map<string, CalendarLinkRecord>();
  nativeReceipts = new Map<string, NativeReceiptRecord>();
  nativeCreations = new Map<string, NativeCreationRecord>();

  private userIdSeq = 0;
  private eventIdSeq = 0;
  private attemptIdSeq = 0;
  private nextSessionCleanupSec = 0;
  private _eventsVersion = 1;

  readonly dummyHash: string;
  readonly sessionSecret: string;

  constructor() {
    this.dummyHash = bcrypt.hashSync(crypto.randomBytes(16).toString('hex'), 10);
    this.sessionSecret = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
    this.bootstrapAdmin();
  }

  get eventsVersion(): number {
    return this._eventsVersion;
  }

  bumpEventsVersion(): void {
    this._eventsVersion++;
  }

  private bootstrapAdmin(): void {
    if (this.users.size > 0) return;
    const username = (process.env.INITIAL_ADMIN_USERNAME || 'admin').trim();
    const name = (process.env.INITIAL_ADMIN_NAME || '관리자').trim();
    const password = process.env.INITIAL_ADMIN_PASSWORD || 'admin12345678';
    const validUsername = USERNAME_PATTERN.test(username) ? username : 'admin';
    const validName = name.length >= 1 && name.length <= 80 ? name : '관리자';
    const validPassword = password.length >= 12 && password.length <= 200 ? password : 'admin12345678';

    this.createUserSync({
      username: validUsername,
      name: validName,
      password: validPassword,
      admin: true,
    });
  }

  nextEventId(): number {
    return ++this.eventIdSeq;
  }

  nextAttemptId(): number {
    return ++this.attemptIdSeq;
  }

  findUserByUsername(username: string): UserRecord | undefined {
    for (const user of this.users.values()) {
      if (user.username === username) return user;
    }
    return undefined;
  }

  private createUserSync(input: {
    username: string;
    name: string;
    password: string;
    admin: boolean;
  }): UserRecord {
    const id = ++this.userIdSeq;
    const record: UserRecord = {
      id,
      username: input.username,
      name: input.name,
      password: bcrypt.hashSync(input.password, 10),
      admin: input.admin ? 1 : 0,
      shift_team: 'A',
      shift_on: 1,
    };
    this.users.set(id, record);
    return record;
  }

  async createUserAsync(input: {
    username: string;
    name: string;
    password: string;
    admin: boolean;
  }): Promise<UserRecord> {
    const passwordHash = await bcrypt.hash(input.password, 10);
    const id = ++this.userIdSeq;
    const record: UserRecord = {
      id,
      username: input.username,
      name: input.name,
      password: passwordHash,
      admin: input.admin ? 1 : 0,
      shift_team: 'A',
      shift_on: 1,
    };
    this.users.set(id, record);
    return record;
  }

  deleteUserSessions(userId: number): void {
    for (const [digest, sess] of this.deviceSessions.entries()) {
      if (sess.userId === userId) {
        this.deviceSessions.delete(digest);
      }
    }
  }

  maybePruneExpiredSessions(nowSec: number): void {
    if (nowSec < this.nextSessionCleanupSec) return;
    this.nextSessionCleanupSec = nowSec + SESSION_CLEANUP_INTERVAL_SEC;
    for (const [digest, sess] of this.deviceSessions.entries()) {
      if (sess.expiresAt <= nowSec) {
        this.deviceSessions.delete(digest);
      }
    }
  }

  saveEvent(record: EventRecord): void {
    this.events.set(record.id, record);
    this.bumpEventsVersion();
  }

  deleteEvent(eventId: number): void {
    this.events.delete(eventId);
    for (const link of this.calendarLinks.values()) {
      if (link.event_id === eventId) link.event_id = null;
    }
    for (const creation of this.nativeCreations.values()) {
      if (creation.event_id === eventId) creation.event_id = null;
    }
    this.bumpEventsVersion();
  }

  linkKey(owner: number, connection: string, externalKey: string): string {
    return `${owner}:${connection}:${externalKey}`;
  }

  receiptKey(owner: number, operation: string): string {
    return `${owner}:${operation}`;
  }

  creationKey(owner: number, key: string): string {
    return `${owner}:${key}`;
  }
}

export const store = new InMemoryStore();
