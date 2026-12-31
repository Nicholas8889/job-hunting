import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server/app.js';
import { openStore } from '../server/db/database.js';
import { COLLECTIONS } from '../server/db/store.js';
import { LOCKOUT_DURATION_MS, MAX_FAILED_ATTEMPTS } from '../server/auth/auth.js';
import type { AuthResponse, AuthStatusResponse } from '../shared/types.js';

function extractCookie(res: Response): string {
  const setCookie = res.headers.get('set-cookie');
  if (!setCookie) throw new Error('Expected Set-Cookie header');
  return setCookie.split(';')[0]!;
}

describe('Auth gate & 10-failed-attempts -> 1-hour lockout', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jh-auth-test-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('opens the local workspace without an account and rejects foreign browser origins', async () => {
    const store = openStore({ driver: 'local', rootDir: tmpDir });
    const { app } = await createApp({ store, localWorkspace: true, serveStaticFiles: false });
    const host = '127.0.0.1:3456';
    const headers = { host, origin: 'http://' + host };
    try {
      expect(await (await app.request('/api/auth/status', { headers })).json()).toEqual({ localWorkspace: true });
      expect((await app.request('/api/auth/setup', { method: 'POST', headers })).status).toBe(404);
      expect((await app.request('/api/applications', { headers })).status).toBe(200);
      for (const foreign of [{ host: 'other.example' }, { host, origin: 'https://other.example' },
        { host, origin: 'http://127.0.0.1:4567' }, { host, 'sec-fetch-site': 'cross-site' }]) {
        expect((await app.request('/api/settings', { headers: foreign })).status).toBe(403);
      }
    } finally {
      await store.close();
    }
  });

  it('blocks unauthenticated access to protected endpoints with 401', async () => {
    const store = openStore({ driver: 'local', rootDir: tmpDir });
    const { app } = await createApp({ store, serveStaticFiles: false });

    try {
      expect((await app.request('/api/health')).status).toBe(200);
      expect((await app.request('/api/auth/status')).status).toBe(200);

      for (const route of ['/api/applications', '/api/settings', '/api/master', '/api/events']) {
        const res = await app.request(route);
        expect(res.status, `Expected 401 on ${route}`).toBe(401);
      }
    } finally {
      await store.close();
    }
  });

  it('supports first-run setup with scrypt hash persistence and rejects duplicate setup with 409', async () => {
    const store = openStore({ driver: 'local', rootDir: tmpDir });
    const { app } = await createApp({ store, serveStaticFiles: false });

    try {
      const initialStatus = (await (await app.request('/api/auth/status')).json()) as AuthStatusResponse;
      expect(initialStatus.initialized).toBe(false);
      expect(initialStatus.authenticated).toBe(false);
      expect(initialStatus.rate_limit.max_attempts).toBe(MAX_FAILED_ATTEMPTS);
      expect(initialStatus.rate_limit.remaining_attempts).toBe(MAX_FAILED_ATTEMPTS);

      const setupRes = await app.request('/api/auth/setup', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: 'nicholas', password: 'strong-password-123' }),
      });
      expect(setupRes.status).toBe(201);
      const cookie = extractCookie(setupRes);
      expect(cookie).toContain('jh_session=');
      const setupBody = (await setupRes.json()) as AuthResponse;
      expect(setupBody.user.username).toBe('nicholas');

      // Verify password is NEVER stored in plaintext in NoSQL JSON
      const users = await store.listCollection<{ password_hash: string; username: string }>(COLLECTIONS.users);
      expect(users).toHaveLength(1);
      expect(users[0].data.password_hash.startsWith('scrypt$')).toBe(true);
      expect(users[0].data.password_hash).not.toContain('strong-password-123');
      const rawUserJson = fs.readFileSync(path.join(tmpDir, 'users', `${users[0].id}.json`), 'utf-8');
      expect(rawUserJson).not.toContain('strong-password-123');

      // Duplicate setup must return 409
      const dupRes = await app.request('/api/auth/setup', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: 'hacker', password: 'other-password-999' }),
      });
      expect(dupRes.status).toBe(409);

      // Authenticated access succeeds with session cookie
      const appsRes = await app.request('/api/applications', {
        headers: { cookie },
      });
      expect(appsRes.status).toBe(200);

      // Logout invalidates the session
      const logoutRes = await app.request('/api/auth/logout', {
        method: 'POST',
        headers: { cookie },
      });
      expect(logoutRes.status).toBe(200);

      const afterLogout = await app.request('/api/applications', {
        headers: { cookie },
      });
      expect(afterLogout.status).toBe(401);
    } finally {
      await store.close();
    }
  });

  it('locks login for 1 hour after 10 failed attempts, persists across restart, rejects valid password while locked, and unlocks after 1 hour', async () => {
    let nowMs = new Date('2026-12-28T12:00:00.000Z').getTime();
    const store1 = openStore({ driver: 'local', rootDir: tmpDir });
    const bundle1 = await createApp({
      store: store1,
      authNow: () => nowMs,
      serveStaticFiles: false,
    });

    await bundle1.app.request('/api/auth/setup', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'correct-horse-battery' }),
    });

    // Attempts 1..9 must return 401 with remaining_attempts counting down 9..1
    for (let attempt = 1; attempt <= 9; attempt++) {
      const res = await bundle1.app.request('/api/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: 'admin', password: `wrong-${attempt}` }),
      });
      expect(res.status, `Attempt ${attempt} should return 401`).toBe(401);
      const body = (await res.json()) as {
        rate_limit: AuthStatusResponse['rate_limit'];
      };
      expect(body.rate_limit.failed_attempts).toBe(attempt);
      expect(body.rate_limit.remaining_attempts).toBe(10 - attempt);
      expect(body.rate_limit.locked_until).toBeNull();
    }

    // 10th failed attempt triggers 1-hour lockout (429)
    const tenthRes = await bundle1.app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'wrong-10' }),
    });
    expect(tenthRes.status).toBe(429);
    const tenthBody = (await tenthRes.json()) as {
      locked_until: string;
      retry_after_seconds: number;
      rate_limit: AuthStatusResponse['rate_limit'];
    };
    expect(tenthBody.rate_limit.failed_attempts).toBe(10);
    expect(tenthBody.rate_limit.remaining_attempts).toBe(0);
    expect(tenthBody.retry_after_seconds).toBe(3600);
    expect(new Date(tenthBody.locked_until).getTime()).toBe(nowMs + LOCKOUT_DURATION_MS);

    await store1.close();

    // Reopen store (simulate server restart) while still locked
    nowMs += 10 * 60 * 1000; // +10 minutes
    const store2 = openStore({ driver: 'local', rootDir: tmpDir });
    const bundle2 = await createApp({
      store: store2,
      authNow: () => nowMs,
      serveStaticFiles: false,
    });

    // Even VALID password must be rejected with 429 while locked!
    const validWhileLocked = await bundle2.app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'correct-horse-battery' }),
    });
    expect(validWhileLocked.status).toBe(429);

    const statusWhileLocked = (await (await bundle2.app.request('/api/auth/status')).json()) as AuthStatusResponse;
    expect(statusWhileLocked.rate_limit.locked_until).not.toBeNull();
    expect(statusWhileLocked.rate_limit.retry_after_seconds).toBe(3000); // 50 minutes remaining

    // Advance past 1-hour lockout expiry
    nowMs += 50 * 60 * 1000 + 1000;
    const statusAfterExpiry = (await (await bundle2.app.request('/api/auth/status')).json()) as AuthStatusResponse;
    expect(statusAfterExpiry.rate_limit.locked_until).toBeNull();
    expect(statusAfterExpiry.rate_limit.failed_attempts).toBe(0);
    expect(statusAfterExpiry.rate_limit.remaining_attempts).toBe(10);

    // Valid login succeeds and resets rate limit counter
    const unlockedLogin = await bundle2.app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'correct-horse-battery' }),
    });
    expect(unlockedLogin.status).toBe(200);
    const unlockedBody = (await unlockedLogin.json()) as AuthResponse;
    expect(unlockedBody.rate_limit.failed_attempts).toBe(0);
    expect(unlockedBody.rate_limit.remaining_attempts).toBe(10);

    // Subsequent failed attempt starts cleanly from 1 (9 remaining)
    const freshFail = await bundle2.app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'bad-again' }),
    });
    expect(freshFail.status).toBe(401);
    const freshFailBody = (await freshFail.json()) as { rate_limit: AuthStatusResponse['rate_limit'] };
    expect(freshFailBody.rate_limit.failed_attempts).toBe(1);
    expect(freshFailBody.rate_limit.remaining_attempts).toBe(9);

    // Successful login resets counter back to 0
    const resetLogin = await bundle2.app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'correct-horse-battery' }),
    });
    expect(resetLogin.status).toBe(200);
    const resetBody = (await resetLogin.json()) as AuthResponse;
    expect(resetBody.rate_limit.failed_attempts).toBe(0);

    await store2.close();
  });
});
