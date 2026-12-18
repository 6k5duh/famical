import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import compression from 'compression';
import cookieParser from 'cookie-parser';
import express, { type NextFunction, type Request, type Response } from 'express';
import {
  ERROR_MESSAGES,
  HttpError,
  authContextMiddleware,
  authRouter,
  csrfMiddleware,
  sessionMiddleware,
} from './src/auth.ts';
import { EVENT_COLORS, eventsRouter } from './src/events.ts';
import { syncRouter } from './src/sync.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const VERSION = fs.existsSync(path.join(__dirname, 'VERSION'))
  ? fs.readFileSync(path.join(__dirname, 'VERSION'), 'utf8').trim()
  : '2.2.4';

const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';

const app = express();
app.set('trust proxy', true);
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));

app.use(compression());
app.use(express.json({ limit: '16kb' }));
app.use(cookieParser());

// Security and caching headers (allowing iframe embedding in preview environments)
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self'; base-uri 'self'; form-action 'self'",
  );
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
    setHeaders(res, _filePath) {
      if (res.req.url.includes(`v=${VERSION}`)) {
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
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
app.use(eventsRouter);
app.use(syncRouter);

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

app.listen(PORT, HOST, () => {
  console.log(`Famical v${VERSION} running at http://${HOST}:${PORT}`);
});
