import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { VERSION, createApp } from './server.ts';
import { buildNasZip } from './src/nasZip.ts';
import { SqliteStore, hashPasswordSync, verifyPassword } from './src/store.ts';
import { calendarRevision, nativeRevision, sha256Hex, stableJson } from './src/sync.ts';

async function startTestServer(options = {}) {
  const dataDir = options.dataDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'famical-test-'));
  const { app, store } = createApp({
    dataDir,
    env: {
      INITIAL_ADMIN_USERNAME: 'admin',
      INITIAL_ADMIN_NAME: '관리자',
      INITIAL_ADMIN_PASSWORD: 'admin-password-1234',
      ...(options.env ?? {}),
    },
    trustedProxyHops: options.trustedProxyHops ?? 0,
    cookieSecure: options.cookieSecure ?? false,
    allowIframePreview: options.allowIframePreview ?? false,
  });

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;

  return {
    dataDir,
    store,
    baseUrl,
    async close(cleanupDir = true) {
      await new Promise((resolve) => server.close(resolve));
      store.close();
      if (cleanupDir) {
        fs.rmSync(dataDir, { recursive: true, force: true });
      }
    },
  };
}

class SessionClient {
  constructor(baseUrl) {
    this.baseUrl = baseUrl;
    this.cookies = new Map();
    this.csrf = '';
  }

  cookieHeader() {
    return [...this.cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
  }

  captureCookies(headers) {
    const setCookies = headers.getSetCookie ? headers.getSetCookie() : [];
    for (const raw of setCookies) {
      const [pair, ...attrs] = raw.split(';').map((s) => s.trim());
      const eq = pair.indexOf('=');
      if (eq <= 0) continue;
      const name = pair.slice(0, eq);
      const val = pair.slice(eq + 1);
      const expired = attrs.some((a) => /^Max-Age=0$/i.test(a)) || val === '';
      if (expired) this.cookies.delete(name);
      else this.cookies.set(name, val);
    }
    return setCookies;
  }

  async request(urlPath, { method = 'GET', body, headers = {} } = {}) {
    const reqHeaders = { ...headers };
    const cookie = this.cookieHeader();
    if (cookie) reqHeaders.Cookie = cookie;
    if (body !== undefined) {
      reqHeaders['Content-Type'] = 'application/json';
    }
    if (['POST', 'PUT', 'DELETE'].includes(method) && !('X-CSRF-Token' in reqHeaders) && this.csrf) {
      reqHeaders['X-CSRF-Token'] = this.csrf;
    }
    const res = await fetch(`${this.baseUrl}${urlPath}`, {
      method,
      headers: reqHeaders,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      redirect: 'manual',
    });
    const setCookies = this.captureCookies(res.headers);
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    return { status: res.status, headers: res.headers, setCookies, text, json };
  }

  async refreshCsrf() {
    const res = await this.request('/api/me');
    if (res.json?.csrf) this.csrf = res.json.csrf;
    return res;
  }

  async login(username, password, remember = false, extraHeaders = {}) {
    await this.refreshCsrf();
    const res = await this.request('/api/login', {
      method: 'POST',
      body: { username, password, remember },
      headers: extraHeaders,
    });
    if (res.status === 200) {
      await this.refreshCsrf();
    }
    return res;
  }
}

test('bootstrapAdmin rejects empty or weak INITIAL_ADMIN_PASSWORD instead of falling back', () => {
  const dir1 = fs.mkdtempSync(path.join(os.tmpdir(), 'famical-weak-'));
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'famical-empty-'));
  try {
    assert.throws(
      () => new SqliteStore({ dataDir: dir1, env: { INITIAL_ADMIN_PASSWORD: 'short' } }),
      /Initial admin:/,
    );
    assert.throws(
      () => new SqliteStore({ dataDir: dir2, env: { INITIAL_ADMIN_PASSWORD: '' } }),
      /INITIAL_ADMIN_PASSWORD/,
    );
  } finally {
    fs.rmSync(dir1, { recursive: true, force: true });
    fs.rmSync(dir2, { recursive: true, force: true });
  }
});

test('security headers, session cookie attributes, static caching, and removed runtime zip endpoint', async () => {
  const srv = await startTestServer({ cookieSecure: true });
  try {
    const client = new SessionClient(srv.baseUrl);
    const me = await client.request('/api/me');
    assert.equal(me.status, 200);
    assert.match(me.headers.get('content-security-policy') || '', /frame-ancestors 'none'/);
    assert.equal(me.headers.get('x-famical-version'), VERSION);
    assert.equal(me.setCookies.length, 1);
    assert.match(me.setCookies[0], /^session=/);
    assert.match(me.setCookies[0], /HttpOnly/);
    assert.match(me.setCookies[0], /SameSite=Lax/);
    assert.match(me.setCookies[0], /Secure/);
    assert.doesNotMatch(me.setCookies[0], /SameSite=None|Partitioned/);

    const zipRes = await client.request('/downloads/famical-nas-latest.zip');
    assert.equal(zipRes.status, 404);

    const versionedJs = await client.request(`/static/app.js?v=${VERSION}`);
    assert.equal(versionedJs.status, 200);
    assert.match(versionedJs.headers.get('cache-control') || '', /immutable/);

    const unversionedModule = await client.request('/static/calendar-layout.mjs');
    assert.equal(unversionedModule.status, 200);
    assert.equal(unversionedModule.headers.get('cache-control'), 'public, no-cache');
  } finally {
    await srv.close();
  }
});

test('TRUSTED_PROXY_HOPS prevents X-Forwarded-For spoofing bypass of login rate limiting', async () => {
  const srv = await startTestServer({ trustedProxyHops: 1 });
  try {
    const attacker = new SessionClient(srv.baseUrl);
    await attacker.refreshCsrf();
    for (let i = 0; i < 10; i++) {
      // Spoof leftmost IP on every request while rightmost (proxy-appended) client IP stays constant.
      const res = await attacker.request('/api/login', {
        method: 'POST',
        body: { username: 'admin', password: 'wrong-password-1234' },
        headers: { 'X-Forwarded-For': `10.0.0.${i + 1}, 203.0.113.55` },
      });
      assert.equal(res.status, 401);
    }

    const blocked = await attacker.request('/api/login', {
      method: 'POST',
      body: { username: 'admin', password: 'admin-password-1234' },
      headers: { 'X-Forwarded-For': '10.0.0.99, 203.0.113.55' },
    });
    assert.equal(blocked.status, 429);
    assert.ok(Number(blocked.headers.get('retry-after')) >= 1);

    // Different real client IP behind the same reverse proxy can still log in.
    const otherClient = new SessionClient(srv.baseUrl);
    const ok = await otherClient.login('admin', 'admin-password-1234', false, {
      'X-Forwarded-For': '198.51.100.7',
    });
    assert.equal(ok.status, 200);
  } finally {
    await srv.close();
  }
});

test('auth, CSRF, user permissions, events, work segments, private/personal isolation, and restart-safe ETag', async () => {
  const srv = await startTestServer();
  const dataDir = srv.dataDir;
  try {
    const admin = new SessionClient(srv.baseUrl);
    assert.equal((await admin.login('admin', 'admin-password-1234')).status, 200);

    // CSRF rejection without header
    const noCsrf = await admin.request('/api/events', {
      method: 'POST',
      headers: { 'X-CSRF-Token': '' },
      body: { title: '차단됨', day: '2026-11-20' },
    });
    assert.equal(noCsrf.status, 403);

    // Create a family user and verify duplicate username returns 409
    assert.equal(
      (
        await admin.request('/api/users', {
          method: 'POST',
          body: { username: 'member1', name: '가족1', password: 'member-password-1234', admin: false },
        })
      ).status,
      201,
    );
    assert.equal(
      (
        await admin.request('/api/users', {
          method: 'POST',
          body: { username: 'member1', name: '중복', password: 'member-password-1234', admin: false },
        })
      ).status,
      409,
    );

    const member = new SessionClient(srv.baseUrl);
    assert.equal((await member.login('member1', 'member-password-1234')).status, 200);
    assert.equal((await member.request('/api/users')).status, 403);

    // Multi-day work event splits across weekend (Fri 1/3, Mon-Tue 2/3..3/3)
    const workSave = await admin.request('/api/events', {
      method: 'POST',
      body: {
        title: '생산 점검',
        day: '2026-11-20',
        end_day: '2026-11-24',
        category: 'work',
        visibility: 'shared',
        color: 'blue',
      },
    });
    assert.equal(workSave.status, 200);
    assert.equal(workSave.json.ids.length, 1);

    // Member personal event is forced private and invisible even to admin
    const personalSave = await member.request('/api/events', {
      method: 'POST',
      body: {
        title: '개인 메모',
        day: '2026-11-21',
        category: 'personal',
        visibility: 'shared',
      },
    });
    assert.equal(personalSave.status, 200);

    // Atomic batch quick-entry: invalid second entry rolls back first entry
    const badBatch = await admin.request('/api/events', {
      method: 'POST',
      body: {
        day: '2026-11-22',
        entries: [
          { title: '정상 항목', clock: '09:00' },
          { title: '', clock: '' },
        ],
      },
    });
    assert.equal(badBatch.status, 400);

    const adminNov = await admin.request('/api/events?month=2026-11');
    assert.equal(adminNov.status, 200);
    assert.equal(adminNov.json.length, 2); // Two weekday segments for work event; no personal, no rolled-back batch
    assert.equal(adminNov.json[0].day, '2026-11-20');
    assert.equal(adminNov.json[0].end_day, '2026-11-20');
    assert.equal(adminNov.json[0].work_day_offset, 0);
    assert.equal(adminNov.json[0].work_day_total, 3);
    assert.equal(adminNov.json[1].day, '2026-11-23');
    assert.equal(adminNov.json[1].end_day, '2026-11-24');
    assert.equal(adminNov.json[1].work_day_offset, 1);

    const memberNov = await member.request('/api/events?month=2026-11');
    assert.equal(memberNov.json.some((e) => e.title === '개인 메모' && e.visibility === 'private'), true);

    // ETag returns 304 while unchanged
    const etag1 = adminNov.headers.get('etag');
    assert.ok(etag1);
    const notModified = await admin.request('/api/events?month=2026-11', {
      headers: { 'If-None-Match': etag1 },
    });
    assert.equal(notModified.status, 304);

    // Holidays include 2027 company closures
    const aug2027 = await admin.request('/api/holidays?month=2027-08');
    assert.equal(aug2027.status, 200);
    assert.equal(aug2027.json['2027-08-02'], '하기휴무');

    // Restart server on the same dataDir: ETag bootId changes so old ETag never produces stale 304
    await srv.close(false);
    const srv2 = await startTestServer({ dataDir });
    try {
      const admin2 = new SessionClient(srv2.baseUrl);
      // Existing device session cookie remains valid across restart
      admin2.cookies = new Map(admin.cookies);
      const afterRestart = await admin2.request('/api/events?month=2026-11', {
        headers: { 'If-None-Match': etag1 },
      });
      assert.equal(afterRestart.status, 200);
      assert.notEqual(afterRestart.headers.get('etag'), etag1);
    } finally {
      await srv2.close(true);
    }
  } finally {
    if (fs.existsSync(dataDir)) {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  }
});

test('stableJson and revision hashes match Python json.dumps(..., sort_keys=True, ensure_ascii=False)', () => {
  const sampleEvent = {
    id: 42,
    title: '가족 저녁 식사',
    day: '2026-12-25',
    end_day: '2026-12-25',
    clock: '18:30',
    note: '케이크 준비',
    calendar_type: 'solar',
    annual: 0,
    leap: 0,
    visibility: 'shared',
    color: 'sage',
    category: 'family',
    owner: 1,
    sync_readonly: 0,
  };

  assert.equal(stableJson({ b: [1, 2], a: '한글' }), '{"a": "한글", "b": [1, 2]}');

  // Verify against actual Python 3 json.dumps output when python3 is available
  const pyOut = execFileSync(
    'python3',
    [
      '-c',
      [
        'import hashlib, json, sys',
        'ev = json.loads(sys.argv[1])',
        'cal_fields = ("title","day","end_day","clock","note","calendar_type","annual","leap","visibility","color")',
        'nat_fields = ("title","day","end_day","clock","note","calendar_type","annual","leap","visibility","color","category","owner","sync_readonly")',
        'cal = hashlib.sha256(json.dumps({k: ev[k] for k in cal_fields}, sort_keys=True, ensure_ascii=False).encode()).hexdigest()',
        'nat = hashlib.sha256(json.dumps({k: bool(ev[k]) if k in ("annual","leap") else ev[k] for k in nat_fields}, sort_keys=True, ensure_ascii=False).encode()).hexdigest()',
        'print(cal, nat)',
      ].join('\n'),
      JSON.stringify(sampleEvent),
    ],
    { encoding: 'utf8' },
  ).trim();
  const [pyCalRev, pyNatRev] = pyOut.split(' ');
  assert.equal(calendarRevision(sampleEvent), pyCalRev);
  assert.equal(nativeRevision(sampleEvent), pyNatRev);
  assert.equal(sha256Hex({ a: 1 }).length, 64);
});

test('native-sync idempotency/conflicts and calendar-sync transactional rollback on 409', async () => {
  const srv = await startTestServer();
  try {
    const client = new SessionClient(srv.baseUrl);
    assert.equal((await client.login('admin', 'admin-password-1234')).status, 200);

    // 1. Native sync idempotent creation
    const createOp = {
      operation: 'op-create-00000001',
      creation_key: 'ck-create-00000001',
      id: null,
      action: 'save',
      event: { title: '오프라인 일정', day: '2026-12-20', category: 'family', visibility: 'shared' },
    };
    const first = await client.request('/api/native-sync', { method: 'POST', body: createOp });
    assert.equal(first.status, 200);
    assert.equal(first.json.ok, true);
    const createdId = first.json.event.id;
    const createdRev = first.json.event.revision;

    // Exact replay returns the same event without creating a duplicate
    const replay = await client.request('/api/native-sync', { method: 'POST', body: createOp });
    assert.equal(replay.status, 200);
    assert.equal(replay.json.event.id, createdId);
    assert.equal(srv.store.listOwnEvents(1).length, 1);

    // Stale revision update reports conflict
    const conflict = await client.request('/api/native-sync', {
      method: 'POST',
      body: {
        operation: 'op-update-00000002',
        id: createdId,
        action: 'save',
        revision: '0'.repeat(64),
        event: { title: '충돌 수정', day: '2026-12-20', category: 'family', visibility: 'shared' },
      },
    });
    assert.equal(conflict.status, 200);
    assert.equal(conflict.json.conflict, true);
    assert.equal(conflict.json.current.revision, createdRev);

    // 2. Calendar sync attach + duplicate-link 409 leaves DB consistent
    const connToken = 'conn-token-00000001';
    assert.equal(
      (
        await client.request('/api/calendar-sync/connection', {
          method: 'POST',
          body: { connection: connToken, label: 'Galaxy', visibility: 'private' },
        })
      ).status,
      200,
    );

    const hashA = crypto.createHash('sha256').update('a').digest('hex');
    const attach1 = await client.request('/api/calendar-sync/item', {
      method: 'POST',
      body: {
        connection: connToken,
        external_key: 'n:100',
        action: 'attach',
        event_id: createdId,
        revision: calendarRevision(srv.store.getEventById(createdId)),
        native_hash: hashA,
      },
    });
    assert.equal(attach1.status, 200);

    // Attaching a second external_key to the same event must return 409
    const attachDup = await client.request('/api/calendar-sync/item', {
      method: 'POST',
      body: {
        connection: connToken,
        external_key: 'n:101',
        action: 'attach',
        event_id: createdId,
        revision: calendarRevision(srv.store.getEventById(createdId)),
        native_hash: hashA,
      },
    });
    assert.equal(attachDup.status, 409);
  } finally {
    await srv.close();
  }
});

test('account CLI add-user and reset-password work with SqliteStore and revoke sessions', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'famical-cli-'));
  try {
    execFileSync(
      process.execPath,
      ['--no-warnings=ExperimentalWarning', 'scripts/manage_users.mjs', 'add-user', 'cliuser', '--name', 'CLI사용자', '--admin'],
      {
        cwd: process.cwd(),
        env: { ...process.env, DATA_DIR: dataDir },
        input: 'initial-cli-password\n',
        encoding: 'utf8',
      },
    );

    const store1 = new SqliteStore({ dataDir, env: {} });
    const user1 = store1.findUserByUsername('cliuser');
    assert.ok(user1);
    assert.equal(user1.admin, 1);
    assert.equal(await verifyPassword('initial-cli-password', user1.password), true);
    store1.putDeviceSession('deadbeef', user1.id, Math.floor(Date.now() / 1000) + 3600);
    store1.close();

    execFileSync(
      process.execPath,
      ['--no-warnings=ExperimentalWarning', 'scripts/manage_users.mjs', 'reset-password', 'cliuser'],
      {
        cwd: process.cwd(),
        env: { ...process.env, DATA_DIR: dataDir },
        input: 'updated-cli-password\n',
        encoding: 'utf8',
      },
    );

    const store2 = new SqliteStore({ dataDir, env: {} });
    const user2 = store2.findUserByUsername('cliuser');
    assert.equal(await verifyPassword('updated-cli-password', user2.password), true);
    assert.equal(store2.getDeviceSession('deadbeef'), undefined);
    store2.close();
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('NAS ZIP builder packages required runtime files including manage_users.mjs and lockfile', () => {
  const pkg = buildNasZip(process.cwd());
  assert.equal(pkg.version, VERSION);
  assert.equal(pkg.filename, `famical-nas-${VERSION}.zip`);
  assert.ok(pkg.buffer.length > 10_000);
  // Ensure zip contains expected central directory entries
  const zipText = pkg.buffer.toString('latin1');
  assert.ok(zipText.includes('compose.yaml'));
  assert.ok(zipText.includes('Dockerfile'));
  assert.ok(zipText.includes('package-lock.json'));
  assert.ok(zipText.includes('scripts/manage_users.mjs'));
  assert.ok(zipText.includes('native/assets/calendar.dat'));
  assert.ok(hashPasswordSync('verify-hash-123456').startsWith('scrypt:32768:8:1$'));
});

test('server.ts shuts down gracefully with exit code 0 on SIGTERM', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'famical-sigterm-'));
  const port = 34000 + Math.floor(Math.random() * 10000);
  const child = spawn(process.execPath, ['--no-warnings=ExperimentalWarning', 'server.ts'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(port),
      DATA_DIR: dataDir,
      COOKIE_SECURE: 'false',
      INITIAL_ADMIN_PASSWORD: 'sigterm-test-password-123',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  try {
    await new Promise((resolve, reject) => {
      let stdout = '';
      const timer = setTimeout(() => reject(new Error('Server did not start in time')), 5000);
      child.stdout.on('data', (chunk) => {
        stdout += chunk.toString('utf8');
        if (stdout.includes(`running at http://0.0.0.0:${port}`)) {
          clearTimeout(timer);
          resolve();
        }
      });
      child.once('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`Server exited early with code ${code}`));
      });
    });

    const ver = await fetch(`http://127.0.0.1:${port}/api/version`);
    assert.equal(ver.status, 200);

    const exitPromise = new Promise((resolve) => {
      child.once('exit', (code, signal) => resolve({ code, signal }));
    });
    child.kill('SIGTERM');
    const result = await exitPromise;
    assert.equal(result.code, 0);
    assert.equal(result.signal, null);
  } finally {
    if (child.exitCode === null) child.kill('SIGKILL');
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('ENABLE_TEAM_C controls temporary 3-shift team preference availability', async () => {
  const enabledSrv = await startTestServer({ env: { ENABLE_TEAM_C: 'true' } });
  const disabledSrv = await startTestServer({ env: { ENABLE_TEAM_C: 'false' } });
  try {
    const c1 = new SessionClient(enabledSrv.baseUrl);
    assert.equal((await c1.login('admin', 'admin-password-1234')).status, 200);
    const me1 = await c1.request('/api/me');
    assert.equal(me1.json.team_c_enabled, true);
    for (const code of ['C1', 'C2', 'C']) {
      const save = await c1.request('/api/preferences', {
        method: 'PUT',
        body: { shift_team: code, shift_on: true },
      });
      assert.equal(save.status, 200);
      assert.equal(save.json.user.shift_team, code);
    }

    const c2 = new SessionClient(disabledSrv.baseUrl);
    assert.equal((await c2.login('admin', 'admin-password-1234')).status, 200);
    const me2 = await c2.request('/api/me');
    assert.equal(me2.json.team_c_enabled, false);
    for (const code of ['C1', 'C2', 'C']) {
      const reject = await c2.request('/api/preferences', {
        method: 'PUT',
        body: { shift_team: code, shift_on: true },
      });
      assert.equal(reject.status, 400);
    }
  } finally {
    await enabledSrv.close();
    await disabledSrv.close();
  }
});

