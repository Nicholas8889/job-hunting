import { useState } from 'react';
import { Check, Copy, Laptop, RefreshCw, Trash2 } from 'lucide-react';
import type { AgentDevicePublic } from '@shared/types';
import { detectClientOs, normalizePairCode } from '../../lib/route';

interface CompanionPanelProps {
  devices: AgentDevicePublic[];
  loading: boolean;
  onRefresh: () => Promise<void>;
  onRevoke: (deviceId: string) => Promise<void>;
  onOpenManualCode: (code: string) => void;
  onNotify?: (message: string, kind?: 'info' | 'success' | 'error') => void;
}

const NPX_COMMAND = 'npx jh-bridge';

function formatRelative(iso: string): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (diffSec < 60) return `${diffSec} dtk lalu`;
  const min = Math.floor(diffSec / 60);
  if (min < 60) return `${min} mnt lalu`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr} jam lalu`;
  return `${Math.floor(hr / 24)} hari lalu`;
}

export function CompanionPanel({
  devices,
  loading,
  onRefresh,
  onRevoke,
  onOpenManualCode,
  onNotify,
}: CompanionPanelProps) {
  const [osTab, setOsTab] = useState<'windows' | 'macos' | 'linux'>(() => detectClientOs());
  const [copied, setCopied] = useState(false);
  const [manualCode, setManualCode] = useState('');
  const [manualError, setManualError] = useState<string | null>(null);
  const [confirmRevokeId, setConfirmRevokeId] = useState<string | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);

  const activeDevices = devices.filter((d) => d.status === 'active');

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(NPX_COMMAND);
      setCopied(true);
      onNotify?.('Perintah disalin ke clipboard.', 'success');
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      onNotify?.(`Salin manual: ${NPX_COMMAND}`, 'info');
    }
  };

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const normalized = normalizePairCode(manualCode);
    if (!normalized) {
      setManualError('Masukkan kode pairing 8 karakter (contoh: ABCD-EFGH).');
      return;
    }
    setManualError(null);
    onOpenManualCode(normalized);
  };

  const handleConfirmRevoke = async (id: string) => {
    setRevokingId(id);
    try {
      await onRevoke(id);
      setConfirmRevokeId(null);
      onNotify?.('Akses perangkat berhasil dicabut.', 'success');
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : 'Gagal mencabut perangkat.', 'error');
    } finally {
      setRevokingId(null);
    }
  };

  const osHint =
    osTab === 'windows'
      ? 'Buka PowerShell atau Terminal Windows (tidak perlu Run as Administrator).'
      : osTab === 'macos'
        ? 'Buka Terminal (Cmd+Space → Terminal).'
        : 'Buka Terminal di Linux Anda.';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="section-box">
        <div className="section-box-header">
          <span className="section-box-title">Hubungkan Laptop (npx)</span>
          <div className="seg-toggle" role="tablist" aria-label="Pilih OS">
            {(['windows', 'macos', 'linux'] as const).map((os) => (
              <button
                key={os}
                type="button"
                role="tab"
                aria-selected={osTab === os}
                className={osTab === os ? 'is-active' : ''}
                onClick={() => setOsTab(os)}
              >
                {os === 'windows' ? 'Windows' : os === 'macos' ? 'macOS' : 'Linux'}
              </button>
            ))}
          </div>
        </div>
        <div className="section-box-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <p style={{ margin: 0, fontSize: 13, color: 'var(--ink-secondary)' }}>
            Jalankan satu perintah berikut agar CLI lokal (<strong>Codex</strong> / <strong>Antigravity</strong>) terhubung otomatis ke web app tanpa perlu membuka server sendiri.
          </p>
          <div className="companion-cmd-row">
            <code className="font-mono-meta" style={{ fontSize: 14, flex: 1 }}>
              {NPX_COMMAND}
            </code>
            <button type="button" className="btn-primary btn-sm" onClick={handleCopy}>
              {copied ? <Check size={13} /> : <Copy size={13} />} {copied ? 'Tersalin' : 'Salin'}
            </button>
          </div>
          <div style={{ fontSize: 12, color: 'var(--ink-muted)' }}>{osHint}</div>
          <ol style={{ margin: 0, paddingLeft: 18, fontSize: 12.5, color: 'var(--ink-secondary)', display: 'flex', flexDirection: 'column', gap: 4 }}>
            <li>Jalankan perintah <code>{NPX_COMMAND}</code> di terminal.</li>
            <li>Browser akan membuka halaman persetujuan <code>/pair</code>.</li>
            <li>Pastikan kode &amp; nama laptop cocok, lalu klik <strong>Setujui Perangkat</strong>.</li>
          </ol>

          <form
            onSubmit={handleManualSubmit}
            style={{
              display: 'flex',
              gap: 8,
              alignItems: 'center',
              flexWrap: 'wrap',
              paddingTop: 8,
              borderTop: '1px solid var(--border-light)',
            }}
          >
            <input
              type="text"
              className="field-input font-mono-meta"
              placeholder="ABCD-EFGH"
              value={manualCode}
              onChange={(e) => setManualCode(e.target.value)}
              style={{ maxWidth: 180 }}
              aria-label="Kode pairing manual"
            />
            <button type="submit" className="btn-secondary btn-sm">
              Verifikasi Kode Manual
            </button>
            {manualError && (
              <span style={{ fontSize: 12, color: 'var(--coral)' }}>{manualError}</span>
            )}
          </form>
        </div>
      </div>

      <div className="section-box">
        <div className="section-box-header">
          <span className="section-box-title">Perangkat Terhubung ({activeDevices.length})</span>
          <button
            type="button"
            className="btn-secondary btn-sm"
            disabled={loading}
            onClick={() => void onRefresh()}
          >
            <RefreshCw size={12} /> Segarkan
          </button>
        </div>
        <div className="section-box-body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {activeDevices.length === 0 ? (
            <p style={{ margin: 0, fontSize: 13, color: 'var(--ink-muted)' }}>
              Belum ada laptop companion terhubung. Anda tetap bisa memakai <strong>Cloud AI</strong> atau <strong>Edit di ChatGPT</strong> kapan saja.
            </p>
          ) : (
            activeDevices.map((d) => {
              const dotClass = d.online
                ? 'is-online'
                : d.stale
                  ? 'is-stale'
                  : 'is-offline';
              const statusLabel = d.online ? 'Online' : d.stale ? 'Koneksi lemah' : 'Offline';
              const confirming = confirmRevokeId === d.id;
              return (
                <div key={d.id} className="companion-device-card">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <Laptop size={16} />
                      <strong style={{ fontSize: 13.5 }}>{d.device_name}</strong>
                      <span className={`companion-status-dot ${dotClass}`} title={statusLabel} />
                      <span style={{ fontSize: 12, color: 'var(--ink-secondary)' }}>{statusLabel}</span>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      {confirming ? (
                        <>
                          <button
                            type="button"
                            className="btn-danger btn-sm"
                            disabled={revokingId === d.id}
                            onClick={() => void handleConfirmRevoke(d.id)}
                          >
                            {revokingId === d.id ? 'Mencabut…' : 'Ya, Revoke'}
                          </button>
                          <button
                            type="button"
                            className="btn-secondary btn-sm"
                            onClick={() => setConfirmRevokeId(null)}
                          >
                            Batal
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          className="btn-danger btn-sm"
                          onClick={() => setConfirmRevokeId(d.id)}
                        >
                          <Trash2 size={12} /> Revoke
                        </button>
                      )}
                    </div>
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--ink-muted)', display: 'flex', gap: 12, flexWrap: 'wrap' }}>
                    <span>
                      {d.os} · {d.arch}
                    </span>
                    <span className="font-mono-meta">v{d.bridge_version}</span>
                    <span title={d.last_seen_at}>Terakhir aktif: {formatRelative(d.last_seen_at)}</span>
                  </div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {d.capabilities.clis.map((cli) => (
                      <span
                        key={cli.id}
                        className={`cli-chip ${cli.installed ? 'is-online' : 'is-offline'}`}
                      >
                        {cli.id} {cli.installed ? (cli.version ? `(${cli.version})` : '✓') : '— tidak ada'}
                      </span>
                    ))}
                    {d.capabilities.chrome_available && (
                      <span className="cli-chip is-online">chrome ✓</span>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
