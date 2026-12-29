import crypto from 'node:crypto';
import { COLLECTIONS, type DocumentStore } from '../db/store.js';
import type { AuthRateLimitState, AuthUser } from '../../shared/types.js';

export const AUTH_COOKIE_NAME = 'jh_session';
export const MAX_FAILED_ATTEMPTS = 10;
export const LOCKOUT_DURATION_MS = 60 * 60 * 1000; // 1 hour
export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

const SCRYPT_KEYLEN = 64;
const DUMMY_HASH = hashPassword('__dummy_timing_equalizer__');

interface StoredUserDoc {
  id: string;
  username: string;
  username_normalized: string;
  password_hash: string;
  created_at: string;
}

interface StoredSessionDoc {
  id: string;
  user_id: string;
  username: string;
  created_at: string;
  expires_at: string;
}

interface StoredRateLimitDoc {
  failed_attempts: number;
  locked_until: string | null;
  updated_at: string;
}

export class AuthError extends Error {
  constructor(
    public readonly status: 400 | 401 | 409 | 429,
    message: string,
    public readonly rateLimit?: AuthRateLimitState
  ) {
    super(message);
    this.name = 'AuthError';
  }
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, SCRYPT_KEYLEN).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') {
    return false;
  }
  const [, salt, hashHex] = parts;
  if (!salt || !hashHex) return false;
  try {
    const derived = crypto.scryptSync(password, salt, SCRYPT_KEYLEN);
    const expected = Buffer.from(hashHex, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

function hashSessionToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

function normalizeUsername(username: string): string {
  return username.trim().toLowerCase();
}

function toPublicUser(doc: StoredUserDoc): AuthUser {
  return {
    id: doc.id,
    username: doc.username,
    created_at: doc.created_at,
  };
}

export function parseCookieHeader(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx === -1) continue;
    const key = part.slice(0, eqIdx).trim();
    const val = part.slice(eqIdx + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

export function buildSessionCookie(sessionToken: string, secure?: boolean): string {
  const maxAge = Math.floor(SESSION_TTL_MS / 1000);
  const parts = [
    `${AUTH_COOKIE_NAME}=${encodeURIComponent(sessionToken)}`,
    'HttpOnly',
    'SameSite=Lax',
    'Path=/',
    `Max-Age=${maxAge}`,
  ];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

export function buildClearSessionCookie(secure?: boolean): string {
  const parts = [
    `${AUTH_COOKIE_NAME}=`,
    'HttpOnly',
    'SameSite=Lax',
    'Path=/',
    'Max-Age=0',
  ];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

export interface AuthServiceOptions {
  now?: () => number;
  rateLimitKey?: string;
}

export class AuthService {
  private readonly nowFn: () => number;
  private readonly rateLimitKey: string;

  constructor(
    private readonly store: DocumentStore,
    options?: AuthServiceOptions
  ) {
    this.nowFn = options?.now ?? (() => Date.now());
    this.rateLimitKey = options?.rateLimitKey ?? 'global';
  }

  /**
   * Auto-seeds the initial user from APP_AUTH_USER & APP_AUTH_PASSWORD
   * only when the users collection is currently empty.
   */
  async seedFromEnvIfConfigured(): Promise<boolean> {
    const envUser = process.env.APP_AUTH_USER?.trim();
    const envPass = process.env.APP_AUTH_PASSWORD;
    if (!envUser || !envPass) return false;
    if (await this.isInitialized()) return false;

    await this.createUserRecord(envUser, envPass);
    return true;
  }

  private async createUserRecord(username: string, password: string): Promise<AuthUser> {
    const nowIso = new Date(this.nowFn()).toISOString();
    const doc: StoredUserDoc = {
      id: `usr_${crypto.randomBytes(8).toString('hex')}`,
      username: username.trim(),
      username_normalized: normalizeUsername(username),
      password_hash: hashPassword(password),
      created_at: nowIso,
    };
    await this.store.setDoc<StoredUserDoc>(COLLECTIONS.users, doc.id, doc);
    return toPublicUser(doc);
  }

  async isInitialized(): Promise<boolean> {
    const users = await this.store.listCollection<StoredUserDoc>(COLLECTIONS.users);
    return users.length > 0;
  }

  async getRateLimitState(overrideKey?: string): Promise<AuthRateLimitState> {
    const key = overrideKey || this.rateLimitKey;
    const nowMs = this.nowFn();
    const existing = await this.store.getDoc<StoredRateLimitDoc>(
      COLLECTIONS.loginRateLimits,
      key
    );

    if (!existing) {
      return {
        failed_attempts: 0,
        max_attempts: MAX_FAILED_ATTEMPTS,
        remaining_attempts: MAX_FAILED_ATTEMPTS,
        locked_until: null,
        retry_after_seconds: 0,
      };
    }

    if (existing.locked_until) {
      const lockedUntilMs = new Date(existing.locked_until).getTime();
      if (Number.isNaN(lockedUntilMs) || lockedUntilMs <= nowMs) {
        // Lockout expired — reset cleanly and persist
        await this.resetRateLimit();
        return {
          failed_attempts: 0,
          max_attempts: MAX_FAILED_ATTEMPTS,
          remaining_attempts: MAX_FAILED_ATTEMPTS,
          locked_until: null,
          retry_after_seconds: 0,
        };
      }
      const retryAfterSeconds = Math.max(1, Math.ceil((lockedUntilMs - nowMs) / 1000));
      return {
        failed_attempts: existing.failed_attempts,
        max_attempts: MAX_FAILED_ATTEMPTS,
        remaining_attempts: 0,
        locked_until: existing.locked_until,
        retry_after_seconds: retryAfterSeconds,
      };
    }

    const failed = Math.max(0, existing.failed_attempts);
    return {
      failed_attempts: failed,
      max_attempts: MAX_FAILED_ATTEMPTS,
      remaining_attempts: Math.max(0, MAX_FAILED_ATTEMPTS - failed),
      locked_until: null,
      retry_after_seconds: 0,
    };
  }

  private async resetRateLimit(): Promise<void> {
    const nowIso = new Date(this.nowFn()).toISOString();
    await this.store.setDoc<StoredRateLimitDoc>(COLLECTIONS.loginRateLimits, this.rateLimitKey, {
      failed_attempts: 0,
      locked_until: null,
      updated_at: nowIso,
    });
  }

  private async recordFailedAttempt(): Promise<AuthRateLimitState> {
    const nowMs = this.nowFn();
    const nowIso = new Date(nowMs).toISOString();
    const current = await this.getRateLimitState();
    const failed = current.failed_attempts + 1;

    if (failed >= MAX_FAILED_ATTEMPTS) {
      const lockedUntilIso = new Date(nowMs + LOCKOUT_DURATION_MS).toISOString();
      await this.store.setDoc<StoredRateLimitDoc>(COLLECTIONS.loginRateLimits, this.rateLimitKey, {
        failed_attempts: failed,
        locked_until: lockedUntilIso,
        updated_at: nowIso,
      });
      return {
        failed_attempts: failed,
        max_attempts: MAX_FAILED_ATTEMPTS,
        remaining_attempts: 0,
        locked_until: lockedUntilIso,
        retry_after_seconds: Math.ceil(LOCKOUT_DURATION_MS / 1000),
      };
    }

    await this.store.setDoc<StoredRateLimitDoc>(COLLECTIONS.loginRateLimits, this.rateLimitKey, {
      failed_attempts: failed,
      locked_until: null,
      updated_at: nowIso,
    });
    return {
      failed_attempts: failed,
      max_attempts: MAX_FAILED_ATTEMPTS,
      remaining_attempts: Math.max(0, MAX_FAILED_ATTEMPTS - failed),
      locked_until: null,
      retry_after_seconds: 0,
    };
  }

  private async createSession(user: AuthUser): Promise<string> {
    const rawToken = crypto.randomBytes(32).toString('base64url');
    const hashedId = hashSessionToken(rawToken);
    const nowMs = this.nowFn();
    const doc: StoredSessionDoc = {
      id: hashedId,
      user_id: user.id,
      username: user.username,
      created_at: new Date(nowMs).toISOString(),
      expires_at: new Date(nowMs + SESSION_TTL_MS).toISOString(),
    };
    await this.store.setDoc<StoredSessionDoc>(COLLECTIONS.sessions, hashedId, doc);
    return rawToken;
  }

  async setup(
    username: string,
    password: string
  ): Promise<{ user: AuthUser; sessionToken: string; rateLimit: AuthRateLimitState }> {
    if (await this.isInitialized()) {
      throw new AuthError(409, 'Akun sudah dibuat. Silakan login.');
    }
    const user = await this.createUserRecord(username, password);
    await this.resetRateLimit();
    const sessionToken = await this.createSession(user);
    const rateLimit = await this.getRateLimitState();
    return { user, sessionToken, rateLimit };
  }

  async login(
    username: string,
    password: string
  ): Promise<{ user: AuthUser; sessionToken: string; rateLimit: AuthRateLimitState }> {
    // 1. Check persisted lockout BEFORE checking credentials (even valid password is rejected while locked)
    const rateLimit = await this.getRateLimitState();
    if (rateLimit.locked_until) {
      throw new AuthError(
        429,
        'Terlalu banyak percobaan gagal (10/10). Akun dikunci selama 1 jam.',
        rateLimit
      );
    }

    // 2. Find user by normalized username
    const users = await this.store.listCollection<StoredUserDoc>(COLLECTIONS.users);
    const normalized = normalizeUsername(username);
    const matched = users.find((u) => u.data.username_normalized === normalized)?.data ?? null;

    // 3. Always run scrypt verification to prevent username timing leaks
    const valid = matched
      ? verifyPassword(password, matched.password_hash)
      : (verifyPassword(password, DUMMY_HASH), false);

    if (!valid || !matched) {
      const updatedRate = await this.recordFailedAttempt();
      if (updatedRate.locked_until) {
        throw new AuthError(
          429,
          'Terlalu banyak percobaan gagal (10/10). Akun dikunci selama 1 jam.',
          updatedRate
        );
      }
      throw new AuthError(
        401,
        `Username atau password salah. Sisa percobaan: ${updatedRate.remaining_attempts} dari ${MAX_FAILED_ATTEMPTS}.`,
        updatedRate
      );
    }

    // 4. Success — reset failed counter & create session
    await this.resetRateLimit();
    const user = toPublicUser(matched);
    const sessionToken = await this.createSession(user);
    const cleanRate = await this.getRateLimitState();
    return { user, sessionToken, rateLimit: cleanRate };
  }

  async verifySession(rawToken: string | null | undefined): Promise<AuthUser | null> {
    if (!rawToken || rawToken.startsWith('jhb_')) return null;
    const hashedId = hashSessionToken(rawToken);
    const session = await this.store.getDoc<StoredSessionDoc>(COLLECTIONS.sessions, hashedId);
    if (!session) return null;

    const expiresMs = new Date(session.expires_at).getTime();
    if (Number.isNaN(expiresMs) || expiresMs <= this.nowFn()) {
      await this.store.deleteDoc(COLLECTIONS.sessions, hashedId).catch(() => undefined);
      return null;
    }

    const user = await this.store.getDoc<StoredUserDoc>(COLLECTIONS.users, session.user_id);
    if (!user) {
      await this.store.deleteDoc(COLLECTIONS.sessions, hashedId).catch(() => undefined);
      return null;
    }

    return toPublicUser(user);
  }

  async logout(rawToken: string | null | undefined): Promise<void> {
    if (!rawToken) return;
    const hashedId = hashSessionToken(rawToken);
    await this.store.deleteDoc(COLLECTIONS.sessions, hashedId);
  }
}
