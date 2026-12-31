import React, { useEffect, useState } from 'react';
import { Lock } from 'lucide-react';
import type { AuthRateLimitState, AuthResponse, AuthStatusResponse } from '@shared/types';
import { ApiError, api } from '../lib/api';

interface AuthGateProps {
  status: AuthStatusResponse;
  bannerMessage?: string | null;
  onAuthenticated: (res: AuthResponse) => void;
  onRefreshStatus: () => Promise<void>;
}

function formatCountdown(totalSeconds: number): string {
  const clamped = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function computeRemainingSeconds(rateLimit: AuthRateLimitState): number {
  if (rateLimit.locked_until) {
    const ms = new Date(rateLimit.locked_until).getTime() - Date.now();
    if (Number.isFinite(ms)) {
      return Math.max(0, Math.ceil(ms / 1000));
    }
  }
  return Math.max(0, rateLimit.retry_after_seconds || 0);
}

export function AuthGate({ status, bannerMessage, onAuthenticated, onRefreshStatus }: AuthGateProps) {
  const isSetup = !status.initialized;
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [rateLimit, setRateLimit] = useState<AuthRateLimitState>(status.rate_limit);
  const [remainingSecs, setRemainingSecs] = useState<number>(() =>
    computeRemainingSeconds(status.rate_limit)
  );
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    setRateLimit(status.rate_limit);
    setRemainingSecs(computeRemainingSeconds(status.rate_limit));
  }, [status.rate_limit]);

  const isLocked = !isSetup && remainingSecs > 0;

  useEffect(() => {
    if (!isLocked) return;
    const timer = window.setInterval(() => {
      const next = computeRemainingSeconds(rateLimit);
      setRemainingSecs(next);
      if (next <= 0) {
        window.clearInterval(timer);
        setError(null);
        onRefreshStatus().catch(() => {});
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [isLocked, rateLimit, onRefreshStatus]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const trimmedUser = username.trim();
    if (!trimmedUser) {
      setError('Username atau email wajib diisi.');
      return;
    }

    if (isSetup) {
      if (password.length < 6) {
        setError('Password minimal 6 karakter.');
        return;
      }
      if (password !== confirmPassword) {
        setError('Konfirmasi password tidak cocok.');
        return;
      }
      setSubmitting(true);
      try {
        const res = await api.authSetup({ username: trimmedUser, password });
        onAuthenticated(res);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Gagal membuat akun awal.');
      } finally {
        setSubmitting(false);
      }
      return;
    }

    if (!password) {
      setError('Password wajib diisi.');
      return;
    }
    if (isLocked) return;

    setSubmitting(true);
    try {
      const res = await api.authLogin({ username: trimmedUser, password });
      onAuthenticated(res);
    } catch (err) {
      if (err instanceof ApiError) {
        const payload = err.data as {
          error?: string;
          rate_limit?: AuthRateLimitState;
          locked_until?: string | null;
          retry_after_seconds?: number;
        } | null;

        if (payload?.rate_limit) {
          const nextLimit: AuthRateLimitState = {
            ...payload.rate_limit,
            locked_until: payload.locked_until ?? payload.rate_limit.locked_until,
            retry_after_seconds:
              payload.retry_after_seconds ?? payload.rate_limit.retry_after_seconds,
          };
          setRateLimit(nextLimit);
          const secs = computeRemainingSeconds(nextLimit);
          setRemainingSecs(secs);

          if (err.status === 429 || secs > 0) {
            setError(null);
            return;
          }

          setError(
            `Username atau password salah. Sisa percobaan: ${nextLimit.remaining_attempts} dari ${nextLimit.max_attempts}.`
          );
          return;
        }

        if (err.status === 429) {
          const secs = payload?.retry_after_seconds ?? 3600;
          const lockedUntil =
            payload?.locked_until ?? new Date(Date.now() + secs * 1000).toISOString();
          setRateLimit({
            failed_attempts: 10,
            max_attempts: 10,
            remaining_attempts: 0,
            locked_until: lockedUntil,
            retry_after_seconds: secs,
          });
          setRemainingSecs(secs);
          setError(null);
          return;
        }
      }
      setError(err instanceof Error ? err.message : 'Gagal masuk.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      style={{
        minHeight: '100vh',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 24,
        background: 'var(--paper)',
      }}
    >
      <div
        style={{
          width: '100%',
          maxWidth: 440,
          boxShadow: '7px 7px 0 var(--ink)',
          border: '2px solid var(--border-strong)',
          borderRadius: 'var(--radius-xs)',
          background: 'var(--bg)',
        }}
      >
        <div
          style={{
            padding: '22px 24px 18px',
            borderBottom: '1.5px solid var(--border-strong)',
            background: 'var(--yellow)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10 }}>
            <span className="topbar-mark" aria-hidden="true" />
            <span
              className="font-mono-meta"
              style={{ fontSize: 11, fontWeight: 600, letterSpacing: '0.06em', color: 'var(--ink-secondary)', textTransform: 'uppercase' }}
            >
              Job Hunting Workspace
            </span>
          </div>
          <h1 className="font-display" style={{ fontSize: 34, fontWeight: 900, lineHeight: 1.15 }}>
            {isSetup ? 'Buat akun lokal' : 'Masuk'}
          </h1>
          <p style={{ margin: '6px 0 0', fontSize: 13, color: 'var(--ink-secondary)' }}>
            {isSetup
              ? 'Buat akun lokal pertama untuk melindungi daftar lamaran, dokumen, dan draft follow-up Anda.'
              : 'Masukkan username atau email dan password untuk membuka workspace lamaran Anda.'}
          </p>
        </div>
        {bannerMessage && (
          <div className="banner banner-info" style={{ margin: '14px 24px 0', fontSize: 12.5 }}>
            {bannerMessage}
          </div>
        )}

        <form
          onSubmit={handleSubmit}
          style={{ padding: '20px 24px 24px', display: 'flex', flexDirection: 'column', gap: 14 }}
        >
          {isLocked && (
            <div className="banner banner-error" role="alert" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 700 }}>
                <Lock size={14} /> Akses terkunci sementara
              </div>
              <div style={{ fontSize: 12.5 }}>
                Terlalu banyak percobaan gagal ({rateLimit.max_attempts}/{rateLimit.max_attempts}). Tunggu 1 jam sebelum mencoba lagi.
              </div>
              <div
                className="font-mono-meta"
                aria-live="polite"
                style={{ fontSize: 18, fontWeight: 700, color: 'var(--coral)', marginTop: 2 }}
              >
                {formatCountdown(remainingSecs)}
              </div>
            </div>
          )}

          {error && !isLocked && (
            <div className="banner banner-error" role="alert" style={{ fontSize: 12.5 }}>
              {error}
            </div>
          )}

          <div>
            <label htmlFor="auth-username" className="field-label">
              Username atau Email
            </label>
            <input
              id="auth-username"
              type="text"
              className="field-input"
              autoComplete="username"
              autoFocus
              value={username}
              disabled={submitting || isLocked}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="nama@email.com"
            />
          </div>

          <div>
            <label htmlFor="auth-password" className="field-label">
              Password
            </label>
            <input
              id="auth-password"
              type="password"
              className="field-input"
              autoComplete={isSetup ? 'new-password' : 'current-password'}
              value={password}
              disabled={submitting || isLocked}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={isSetup ? 'Minimal 6 karakter' : '••••••••'}
            />
          </div>

          {isSetup && (
            <div>
              <label htmlFor="auth-confirm" className="field-label">
                Konfirmasi Password
              </label>
              <input
                id="auth-confirm"
                type="password"
                className="field-input"
                autoComplete="new-password"
                value={confirmPassword}
                disabled={submitting}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Ulangi password"
              />
            </div>
          )}

          <button
            type="submit"
            className="btn-primary"
            style={{ width: '100%', marginTop: 4, padding: '11px 14px' }}
            disabled={submitting || isLocked}
          >
            {submitting
              ? 'Memproses…'
              : isLocked
              ? `Terkunci (${formatCountdown(remainingSecs)})`
              : isSetup
              ? 'Buat Akun & Masuk'
              : 'Masuk'}
          </button>

          {!isSetup && !isLocked && rateLimit.failed_attempts > 0 && (
            <div className="font-mono-meta" style={{ fontSize: 11.5, color: 'var(--ink-muted)', textAlign: 'center' }}>
              Sisa percobaan sebelum kunci 1 jam: {rateLimit.remaining_attempts}/{rateLimit.max_attempts}
            </div>
          )}
        </form>
      </div>
    </div>
  );
}
