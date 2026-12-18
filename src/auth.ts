import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { Router, type NextFunction, type Request, type Response } from 'express';
import {
  USERNAME_PATTERN,
  sessionDigest,
  store,
  toUserProfile,
  type ShiftTeam,
  type UserProfile,
} from './store.ts';

export const ERROR_MESSAGES: Record<number, string> = {
  400: '입력값을 확인해 주세요.',
  401: '로그인이 필요합니다.',
  403: '권한이 없거나 세션이 만료되었습니다. 새로고침해 주세요.',
  404: '항목을 찾을 수 없습니다.',
  409: '정보가 변경되었습니다.',
  413: '입력 내용이 너무 깁니다.',
};

const LOGIN_WINDOW_SECONDS = 15 * 60;
const LOGIN_ACCOUNT_IP_LIMIT = 10;
const LOGIN_IP_LIMIT = 30;
const REMEMBER_DAYS = 90;
const NORMAL_DAYS = 7;
const SESSION_COOKIE_NAME = 'famical_session';

export interface SessionData {
  uid?: number;
  csrf?: string;
  device?: string;
  expires_at?: number;
  permanent?: boolean;
}

declare global {
  namespace Express {
    interface Request {
      famicalSession: SessionData;
      sessionDirty: boolean;
      sessionCleared: boolean;
      currentUser: UserProfile | null;
    }
  }
}

export class HttpError extends Error {
  status: number;
  retryAfter?: number;

  constructor(status: number, message?: string, retryAfter?: number) {
    super(message || ERROR_MESSAGES[status] || '요청에 실패했습니다.');
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

function signPayload(data: SessionData): string {
  const encoded = Buffer.from(JSON.stringify(data), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', store.sessionSecret)
    .update(encoded)
    .digest('base64url');
  return `${encoded}.${sig}`;
}

function verifyPayload(raw: string | undefined): SessionData {
  if (!raw || typeof raw !== 'string') return {};
  const dot = raw.indexOf('.');
  if (dot <= 0) return {};
  const encoded = raw.slice(0, dot);
  const sig = raw.slice(dot + 1);
  const expected = crypto
    .createHmac('sha256', store.sessionSecret)
    .update(encoded)
    .digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return {};
  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    if (parsed && typeof parsed === 'object') return parsed as SessionData;
  } catch {
    return {};
  }
  return {};
}

function isHttpsRequest(req: Request): boolean {
  if (process.env.COOKIE_SECURE === 'true') return true;
  if (req.secure) return true;
  const proto = req.headers['x-forwarded-proto'];
  if (typeof proto === 'string' && proto.split(',')[0].trim() === 'https') return true;
  return false;
}

function buildCookieHeader(req: Request, value: string, maxAgeSec?: number): string {
  const secure = isHttpsRequest(req);
  const parts = [
    `${SESSION_COOKIE_NAME}=${value}`,
    'Path=/',
    'HttpOnly',
    secure ? 'SameSite=None' : 'SameSite=Lax',
  ];
  if (secure) {
    parts.push('Secure');
    parts.push('Partitioned');
  }
  if (typeof maxAgeSec === 'number') {
    parts.push(`Max-Age=${Math.max(0, Math.floor(maxAgeSec))}`);
    if (maxAgeSec === 0) {
      parts.push('Expires=Thu, 01 Jan 1970 00:00:00 GMT');
    }
  }
  return parts.join('; ');
}

function appendSetCookie(res: Response, cookieStr: string): void {
  const existing = res.getHeader('Set-Cookie');
  if (!existing) {
    res.setHeader('Set-Cookie', cookieStr);
  } else if (Array.isArray(existing)) {
    res.setHeader('Set-Cookie', [...existing, cookieStr]);
  } else {
    res.setHeader('Set-Cookie', [String(existing), cookieStr]);
  }
}

export function clearSession(req: Request): void {
  req.famicalSession = {};
  req.sessionDirty = true;
  req.sessionCleared = true;
}

export function setSessionField<K extends keyof SessionData>(
  req: Request,
  key: K,
  value: SessionData[K],
): void {
  req.famicalSession[key] = value;
  req.sessionDirty = true;
  req.sessionCleared = false;
}

export function sessionMiddleware(req: Request, res: Response, next: NextFunction): void {
  const raw = req.cookies?.[SESSION_COOKIE_NAME];
  req.famicalSession = verifyPayload(raw);
  req.sessionDirty = false;
  req.sessionCleared = false;
  req.currentUser = null;

  const origWriteHead = res.writeHead.bind(res) as typeof res.writeHead;
  let committed = false;
  const commit = () => {
    if (committed) return;
    committed = true;
    if (!req.sessionDirty) return;
    if (req.sessionCleared && Object.keys(req.famicalSession).length === 0) {
      appendSetCookie(res, buildCookieHeader(req, '', 0));
      return;
    }
    const token = signPayload(req.famicalSession);
    let maxAge: number | undefined;
    if (req.famicalSession.permanent && typeof req.famicalSession.expires_at === 'number') {
      maxAge = Math.max(0, req.famicalSession.expires_at - Math.floor(Date.now() / 1000));
    }
    appendSetCookie(res, buildCookieHeader(req, token, maxAge));
  };

  res.writeHead = ((...args: Parameters<typeof res.writeHead>) => {
    commit();
    return origWriteHead(...args);
  }) as typeof res.writeHead;

  next();
}

export function authContextMiddleware(req: Request, _res: Response, next: NextFunction): void {
  if (!req.path.startsWith('/api/')) {
    next();
    return;
  }
  const nowSec = Date.now() / 1000;
  store.maybePruneExpiredSessions(nowSec);
  req.currentUser = null;

  const { uid, device } = req.famicalSession;
  if (typeof uid !== 'number') {
    next();
    return;
  }
  if (typeof device === 'string' && device.length > 0) {
    const digest = sessionDigest(device);
    const sess = store.deviceSessions.get(digest);
    if (sess && sess.userId === uid && sess.expiresAt > nowSec) {
      const user = store.users.get(uid);
      if (user) {
        req.currentUser = toUserProfile(user);
        next();
        return;
      }
    }
  }
  clearSession(req);
  next();
}

export function csrfMiddleware(req: Request, _res: Response, next: NextFunction): void {
  if (req.method === 'POST' || req.method === 'PUT' || req.method === 'DELETE') {
    const headerToken = req.get('X-CSRF-Token') || '';
    const expectedToken = req.famicalSession.csrf || '!';
    const a = Buffer.from(headerToken, 'utf8');
    const b = Buffer.from(expectedToken, 'utf8');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      next(new HttpError(403));
      return;
    }
  }
  next();
}

export function requireAuth(req: Request, _res: Response, next: NextFunction): void {
  if (!req.currentUser) {
    next(new HttpError(401));
    return;
  }
  next();
}

function getClientIp(req: Request): string {
  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  return ip.startsWith('::ffff:') ? ip.slice(7) : ip;
}

function forgetDevice(req: Request): void {
  const token = req.famicalSession.device;
  if (typeof token === 'string' && token.length > 0) {
    store.deviceSessions.delete(sessionDigest(token));
  }
}

function reserveLoginAttempt(ip: string, username: string): number {
  const now = Date.now() / 1000;
  const cutoff = now - LOGIN_WINDOW_SECONDS;
  store.loginAttempts = store.loginAttempts.filter((a) => a.started > cutoff);

  const ipAttempts = store.loginAttempts.filter((a) => a.ip === ip);
  const accountAttempts = ipAttempts.filter((a) => a.username === username);

  const fullWindows: number[] = [];
  if (ipAttempts.length >= LOGIN_IP_LIMIT) fullWindows.push(ipAttempts[0].started);
  if (accountAttempts.length >= LOGIN_ACCOUNT_IP_LIMIT) fullWindows.push(accountAttempts[0].started);

  if (fullWindows.length > 0) {
    const retryAfter = Math.max(1, Math.ceil(Math.max(...fullWindows) + LOGIN_WINDOW_SECONDS - now));
    const minutes = Math.ceil(retryAfter / 60);
    throw new HttpError(
      429,
      `이 IP에서 로그인 시도가 많습니다. ${minutes}분 후 다시 시도해 주세요.`,
      retryAfter,
    );
  }

  const id = store.nextAttemptId();
  store.loginAttempts.push({ id, ip, username, started: now });
  return id;
}

export const authRouter = Router();

authRouter.get('/api/me', (req, res) => {
  if (!req.famicalSession.csrf) {
    setSessionField(req, 'csrf', crypto.randomBytes(32).toString('hex'));
  }
  res.json({ user: req.currentUser, csrf: req.famicalSession.csrf });
});

authRouter.post('/api/login', async (req, res, next) => {
  try {
    const data = req.body && typeof req.body === 'object' ? req.body : {};
    const name = String(data.username ?? '').slice(0, 80);
    const password = String(data.password ?? '');
    const hasRemember = Object.prototype.hasOwnProperty.call(data, 'remember');
    const remember = data.remember;
    if (hasRemember && typeof remember !== 'boolean') {
      throw new HttpError(400);
    }

    const ip = getClientIp(req);
    const attemptId = reserveLoginAttempt(ip, name);
    const account = store.findUserByUsername(name);
    const storedHash = account ? account.password : store.dummyHash;
    const matched = await bcrypt.compare(password, storedHash);

    if (!matched || !account) {
      res.status(401).json({ error: '아이디 또는 비밀번호가 맞지 않습니다.' });
      return;
    }

    // Re-check stored hash in case a password reset raced the async bcrypt comparison.
    const latestAccount = store.users.get(account.id);
    if (!latestAccount || latestAccount.password !== storedHash) {
      throw new HttpError(401);
    }

    store.loginAttempts = store.loginAttempts.filter((a) => a.id !== attemptId);
    for (const attempt of store.loginAttempts) {
      if (attempt.ip === ip && attempt.username === name && attempt.id < attemptId) {
        attempt.username = null;
      }
    }

    forgetDevice(req);
    const token = crypto.randomBytes(32).toString('base64url');
    const lifetimeDays = remember ? REMEMBER_DAYS : NORMAL_DAYS;
    const expiresAt = Math.floor(Date.now() / 1000) + lifetimeDays * 86400;
    store.deviceSessions.set(sessionDigest(token), {
      digest: sessionDigest(token),
      userId: latestAccount.id,
      expiresAt,
    });

    req.famicalSession = {
      uid: latestAccount.id,
      csrf: crypto.randomBytes(32).toString('hex'),
      device: token,
      expires_at: expiresAt,
      permanent: remember !== false,
    };
    req.sessionDirty = true;
    req.sessionCleared = false;
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/api/logout', (req, res) => {
  forgetDevice(req);
  clearSession(req);
  res.json({ ok: true });
});

authRouter.put('/api/preferences', requireAuth, (req, res, next) => {
  try {
    const data = req.body && typeof req.body === 'object' ? req.body : {};
    const team = data.shift_team;
    const enabled = data.shift_on;
    if (!['A', 'B', 'none'].includes(team) || typeof enabled !== 'boolean') {
      throw new HttpError(400);
    }
    const uid = req.currentUser!.id;
    const user = store.users.get(uid);
    if (!user) throw new HttpError(401);
    user.shift_team = team as ShiftTeam;
    user.shift_on = enabled ? 1 : 0;
    req.currentUser = toUserProfile(user);
    res.json({ user: req.currentUser });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/api/password', requireAuth, async (req, res, next) => {
  try {
    const data = req.body && typeof req.body === 'object' ? req.body : {};
    const oldPassword = String(data.old ?? '');
    const newPassword = String(data.new ?? '');
    if (newPassword.length < 12 || newPassword.length > 200) {
      throw new HttpError(400);
    }
    const uid = req.currentUser!.id;
    const account = store.users.get(uid);
    if (!account) throw new HttpError(401);
    if (!(await bcrypt.compare(oldPassword, account.password))) {
      res.status(400).json({ error: '현재 비밀번호가 맞지 않습니다.' });
      return;
    }
    account.password = await bcrypt.hash(newPassword, 10);
    store.deleteUserSessions(uid);
    clearSession(req);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

authRouter.get('/api/users', requireAuth, (req, res, next) => {
  if (!req.currentUser!.admin) {
    next(new HttpError(403));
    return;
  }
  const rows = [...store.users.values()]
    .sort((a, b) => a.id - b.id)
    .map((u) => ({ id: u.id, username: u.username, name: u.name, admin: u.admin }));
  res.json(rows);
});

authRouter.post('/api/users', requireAuth, async (req, res, next) => {
  try {
    if (!req.currentUser!.admin) {
      throw new HttpError(403);
    }
    const data = req.body && typeof req.body === 'object' ? req.body : {};
    const username = String(data.username ?? '').trim();
    const name = String(data.name ?? '').trim();
    const password = String(data.password ?? '');
    const admin = data.admin ?? false;
    if (
      !USERNAME_PATTERN.test(username) ||
      name.length < 1 ||
      name.length > 80 ||
      password.length < 12 ||
      password.length > 200 ||
      typeof admin !== 'boolean'
    ) {
      throw new HttpError(400);
    }
    if (store.findUserByUsername(username)) {
      res.status(409).json({ error: '이미 사용 중인 아이디입니다.' });
      return;
    }
    await store.createUserAsync({ username, name, password, admin });
    res.status(201).json({ ok: true });
  } catch (err) {
    next(err);
  }
});
