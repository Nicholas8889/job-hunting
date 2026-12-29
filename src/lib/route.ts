const PENDING_PAIR_STORAGE_KEY = 'jh_pending_pair_code';

export function normalizePairCode(raw: string): string | null {
  const clean = raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (clean.length === 8) {
    return `${clean.slice(0, 4)}-${clean.slice(4)}`;
  }
  return null;
}

export function parsePairRoute(): { isPairPage: boolean; code: string | null } {
  if (typeof window === 'undefined') {
    return { isPairPage: false, code: null };
  }
  const pathname = window.location.pathname.replace(/\/+$/, '') || '/';
  const isPairPage = pathname === '/pair';
  const params = new URLSearchParams(window.location.search);
  const rawCode = params.get('code');
  const code = rawCode ? normalizePairCode(rawCode) : null;
  return { isPairPage, code };
}

export function savePendingPairCode(code: string | null): void {
  try {
    if (code) {
      sessionStorage.setItem(PENDING_PAIR_STORAGE_KEY, code);
    } else {
      sessionStorage.removeItem(PENDING_PAIR_STORAGE_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

export function readPendingPairCode(): string | null {
  try {
    const raw = sessionStorage.getItem(PENDING_PAIR_STORAGE_KEY);
    return raw ? normalizePairCode(raw) : null;
  } catch {
    return null;
  }
}

export function clearPairUrl(): void {
  if (typeof window === 'undefined') return;
  savePendingPairCode(null);
  if (window.location.pathname !== '/' || window.location.search) {
    window.history.replaceState({}, '', '/');
  }
}

export function detectClientOs(): 'windows' | 'macos' | 'linux' {
  if (typeof navigator === 'undefined') return 'windows';
  const ua = (navigator.userAgent || '').toLowerCase();
  if (ua.includes('mac')) return 'macos';
  if (ua.includes('linux')) return 'linux';
  return 'windows';
}
