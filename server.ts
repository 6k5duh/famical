import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import compression from 'compression';
import cookieParser from 'cookie-parser';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import { ERROR_MESSAGES, HttpError, createAuth } from './src/auth.ts';
import { EVENT_COLORS, createEventsRouter } from './src/events.ts';
import { isTeamCEnabled } from './src/shiftTeamC.ts';
import { SqliteStore } from './src/store.ts';
import { createSyncRouter } from './src/sync.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const VERSION = fs.existsSync(path.join(__dirname, 'VERSION'))
  ? fs.readFileSync(path.join(__dirname, 'VERSION'), 'utf8').trim()
  : '2.2.4';

export interface AppOptions {
  dataDir?: string;
  env?: NodeJS.ProcessEnv;
  trustedProxyHops?: number;
  cookieSecure?: boolean;
  allowIframePreview?: boolean;
  teamCEnabled?: boolean;
}

function parseTrustedProxyHops(env: NodeJS.ProcessEnv): number {
  const raw = env.TRUSTED_PROXY_HOPS;
  if (raw === undefined || raw === '') return 0;
  if (!/^\d+$/.test(raw.trim())) {
    throw new Error('TRUSTED_PROXY_HOPS must be zero or a positive integer.');
  }
  return Number(raw.trim());
}

function parseCookieSecure(env: NodeJS.ProcessEnv): boolean | undefined {
  if (env.COOKIE_SECURE === 'true') return true;
  if (env.COOKIE_SECURE === 'false') return false;
  return undefined;
}

export function createApp(options: AppOptions = {}): { app: Express; store: SqliteStore } {
  const env = options.env ?? process.env;
  const trustedProxyHops =
    options.trustedProxyHops !== undefined ? options.trustedProxyHops : parseTrustedProxyHops(env);
  if (!Number.isInteger(trustedProxyHops) || trustedProxyHops < 0) {
    throw new Error('TRUSTED_PROXY_HOPS must be zero or a positive integer.');
  }

  const cookieSecure =
    options.cookieSecure !== undefined ? options.cookieSecure : parseCookieSecure(env);
  const allowIframePreview =
    options.allowIframePreview !== undefined
      ? options.allowIframePreview
      : env.ALLOW_IFRAME_PREVIEW === 'true';
  const teamCEnabled =
    options.teamCEnabled !== undefined ? options.teamCEnabled : isTeamCEnabled(env);

  const store = new SqliteStore({ dataDir: options.dataDir, env });
  const { sessionMiddleware, authContextMiddleware, csrfMiddleware, authRouter } = createAuth(store, {
    cookieSecure,
    allowIframePreview,
    teamCEnabled,
  });

  const app = express();
  app.set('trust proxy', trustedProxyHops);
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, 'views'));

  app.use(compression());
  app.use(express.json({ limit: '16kb' }));
  app.use(cookieParser());

  const csp = allowIframePreview
    ? "default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self'; base-uri 'self'; form-action 'self'"
    : "default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'";

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('Content-Security-Policy', csp);
    res.setHeader('X-Famical-Version', VERSION);
    if (req.path === '/' || req.path.startsWith('/api/')) {
      res.setHeader('Cache-Control', 'no-store');
    }
    next();
  });

  app.use(
    '/static',
    express.static(path.join(__dirname, 'static'), {
      maxAge: '7d',
      etag: true,
      lastModified: true,
      setHeaders(res, filePath) {
        if (res.req.url.includes(`v=${VERSION}`)) {
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        } else if (/\.(?:m?js|css)$/i.test(filePath)) {
          res.setHeader('Cache-Control', 'public, no-cache');
        }
      },
    }),
  );

  app.use(sessionMiddleware);
  app.use(authContextMiddleware);
  app.use(csrfMiddleware);

  app.get('/', (req, res) => {
    res.render('index', {
      version: VERSION,
      desktop: req.query.view === 'desktop',
      event_colors: EVENT_COLORS,
      team_c_enabled: teamCEnabled,
    });
  });

  app.get('/api/version', (_req, res) => {
    res.json({ version: VERSION });
  });

  app.get('/sw.js', (_req, res) => {
    res.setHeader('Content-Type', 'application/javascript');
    res.setHeader('Cache-Control', 'no-cache');
    res.send(
      "self.addEventListener('install',e=>self.skipWaiting());" +
        "self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()));" +
        "self.addEventListener('fetch',e=>{});",
    );
  });

  app.use(authRouter);
  app.use(createEventsRouter(store));
  app.use(createSyncRouter(store));

  app.use('/api', (_req, _res, next) => {
    next(new HttpError(404));
  });

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError) {
      if (err.retryAfter) {
        res.setHeader('Retry-After', String(err.retryAfter));
      }
      res.status(err.status).json({ error: err.message });
      return;
    }
    const maybeStatus = (err as { status?: number; type?: string } | null)?.status;
    if (maybeStatus === 413) {
      res.status(413).json({ error: ERROR_MESSAGES[413] });
      return;
    }
    if (maybeStatus === 400) {
      res.status(400).json({ error: ERROR_MESSAGES[400] });
      return;
    }
    console.error('[Famical] Unhandled error:', err);
    res.status(500).json({ error: '서버 오류가 발생했습니다.' });
  });

  return { app, store };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const PORT = Number(process.env.PORT) || 3000;
  const HOST = '0.0.0.0';
  const { app, store } = createApp();
  const server = app.listen(PORT, HOST, () => {
    console.log(`Famical v${VERSION} running at http://${HOST}:${PORT}`);
  });

  let shuttingDown = false;
  const shutdown = (signal: NodeJS.Signals) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[Famical] Received ${signal}, shutting down gracefully...`);
    const forceTimer = setTimeout(() => {
      try {
        store.close();
      } catch {
        // Ignore close error on forced timeout.
      }
      process.exit(0);
    }, 8000);
    forceTimer.unref();

    server.close(() => {
      clearTimeout(forceTimer);
      try {
        store.close();
      } catch (err) {
        console.error('[Famical] Error closing database:', err);
      }
      process.exit(0);
    });
    server.closeIdleConnections?.();
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}
