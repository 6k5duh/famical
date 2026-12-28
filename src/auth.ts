import crypto from 'node:crypto';
import { Router, type NextFunction, type Request, type Response } from 'express';
import {
  USERNAME_PATTERN,
  hashPassword,
  isUniqueConstraintError,
  sessionDigest,
  toUserProfile,
  verifyPassword,
  type ShiftTeam,
  type SqliteStore,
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
export const SESSION_COOKIE_NAME = 'session';

export interface SessionData {
  uid?: number;
  csrf?: string;
  device?: string;
  expires_at?: number;
  permanent?: boolean;
}

export interface AuthOptions {
  cookieSecure?: boolean;
  allowIframePreview?: boolean;
  teamCEnabled?: boolean;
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

function signPayload(secret: string, data: SessionData): string {
  const encoded = Buffer.from(JSON.stringify(data), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

function verifyPayload(secret: string, raw: string | undefined): SessionData {
  if (!raw || typeof raw !== 'string') return {};
  const dot = raw.indexOf('.');
  if (dot <= 0) return {};
  const encoded = raw.slice(0, dot);
  const sig = raw.slice(dot + 1);
  const expected = crypto.createHmac('sha256', secret).update(encoded).digest('base64url');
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

export function createAuth(store: SqliteStore, options: AuthOptions = {}) {
  const allowIframePreview = Boolean(options.allowIframePreview);
  const teamCEnabled = options.teamCEnabled !== false;

  function isSecureCookie(req: Request): boolean {
    if (typeof options.cookieSecure === 'boolean') return options.cookieSecure;
    return req.secure;
  }

  function buildCookieHeader(req: Request, value: string, maxAgeSec?: number): string {
    const secure = isSecureCookie(req);
    const sameSiteNone = allowIframePreview && secure;
    const parts = [
      `${SESSION_COOKIE_NAME}=${value}`,
      'Path=/',
      'HttpOnly',
      sameSiteNone ? 'SameSite=None' : 'SameSite=Lax',
    ];
    if (secure) {
      parts.push('Secure');
      if (sameSiteNone) {
        parts.push('Partitioned');
      }
    }
    if (typeof maxAgeSec === 'number') {
      parts.push(`Max-Age=${Math.max(0, Math.floor(maxAgeSec))}`);
      if (maxAgeSec === 0) {
        parts.push('Expires=Thu, 01 Jan 1970 00:00:00 GMT');
      }
    }
    return parts.join('; ');
  }

  function forgetDevice(req: Request): void {
    const token = req.famicalSession.device;
    if (typeof token === 'string' && token.length > 0) {
      store.deleteDeviceSession(sessionDigest(token));
    }
  }

  function sessionMiddleware(req: Request, res: Response, next: NextFunction): void {
    const raw = req.cookies?.[SESSION_COOKIE_NAME];
    req.famicalSession = verifyPayload(store.sessionSecret, raw);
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
      const token = signPayload(store.sessionSecret, req.famicalSession);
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

  function authContextMiddleware(req: Request, _res: Response, next: NextFunction): void {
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
      const sess = store.getDeviceSession(digest);
      if (sess && sess.userId === uid && sess.expiresAt > nowSec) {
        const user = store.getUserById(uid);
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

  const authRouter = Router();

  authRouter.get('/api/me', (req, res) => {
    if (!req.famicalSession.csrf) {
      setSessionField(req, 'csrf', crypto.randomBytes(32).toString('hex'));
    }
    res.json({
      user: req.currentUser,
      csrf: req.famicalSession.csrf,
      team_c_enabled: teamCEnabled,
    });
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
      const attempt = store.reserveLoginAttempt(
        ip,
        name,
        LOGIN_WINDOW_SECONDS,
        LOGIN_IP_LIMIT,
        LOGIN_ACCOUNT_IP_LIMIT,
      );
      if (!attempt.ok) {
        const minutes = Math.ceil(attempt.retryAfter / 60);
        throw new HttpError(
          429,
          `이 IP에서 로그인 시도가 많습니다. ${minutes}분 후 다시 시도해 주세요.`,
          attempt.retryAfter,
        );
      }

      const account = store.findUserByUsername(name);
      const storedHash = account ? account.password : store.dummyHash;
      const matched = await verifyPassword(password, storedHash);

      if (!matched || !account) {
        res.status(401).json({ error: '아이디 또는 비밀번호가 맞지 않습니다.' });
        return;
      }

      const token = crypto.randomBytes(32).toString('base64url');
      const lifetimeDays = remember ? REMEMBER_DAYS : NORMAL_DAYS;
      const expiresAt = Math.floor(Date.now() / 1000) + lifetimeDays * 86400;

      const latestAccount = store.transaction(() => {
        const current = store.getUserById(account.id);
        if (!current || current.password !== storedHash) {
          return null;
        }
        store.clearLoginAttemptOnSuccess(ip, name, attempt.id);
        forgetDevice(req);
        store.putDeviceSession(sessionDigest(token), current.id, expiresAt);
        return current;
      });
      if (!latestAccount) {
        throw new HttpError(401);
      }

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
      const allowedTeams = teamCEnabled
        ? ['A', 'B', 'C1', 'C2', 'C', 'none']
        : ['A', 'B', 'none'];
      if (!allowedTeams.includes(team) || typeof enabled !== 'boolean') {
        throw new HttpError(400);
      }
      const uid = req.currentUser!.id;
      const updated = store.updateUserPreferences(uid, team as ShiftTeam, enabled);
      if (!updated) throw new HttpError(401);
      req.currentUser = toUserProfile(updated);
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
      const account = store.getUserById(uid);
      if (!account) throw new HttpError(401);
      if (!(await verifyPassword(oldPassword, account.password))) {
        res.status(400).json({ error: '현재 비밀번호가 맞지 않습니다.' });
        return;
      }
      const nextHash = await hashPassword(newPassword);
      store.transaction(() => {
        store.updateUserPassword(uid, nextHash);
        store.deleteUserSessions(uid);
      });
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
    res.json(store.listUsers());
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
      try {
        await store.createUserAsync({ username, name, password, admin });
      } catch (err) {
        if (isUniqueConstraintError(err)) {
          res.status(409).json({ error: '이미 사용 중인 아이디입니다.' });
          return;
        }
        throw err;
      }
      res.status(201).json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  return {
    sessionMiddleware,
    authContextMiddleware,
    csrfMiddleware,
    authRouter,
  };
}
