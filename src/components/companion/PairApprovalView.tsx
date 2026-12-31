import { useEffect, useState } from 'react';
import { Check, Laptop, ShieldAlert, X } from 'lucide-react';
import type { AgentPairInspectResponse } from '@shared/types';
import { api } from '../../lib/api';

interface PairApprovalViewProps {
  code: string;
  onDone: () => void;
  onApproved?: () => void;
}

export function PairApprovalView({ code, onDone, onApproved }: PairApprovalViewProps) {
  const [info, setInfo] = useState<AgentPairInspectResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [resultStatus, setResultStatus] = useState<'approved' | 'denied' | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    api
      .inspectPairCode(code)
      .then((res) => {
        if (active) setInfo(res);
      })
      .catch((err) => {
        if (active) {
          setError(err instanceof Error ? err.message : 'Gagal memeriksa kode pairing.');
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [code]);

  const handleDecision = async (decision: 'approve' | 'deny') => {
    setSubmitting(true);
    setError(null);
    try {
      const res = await api.approvePairCode(code, decision);
      setResultStatus(res.status);
      if (res.status === 'approved') {
        onApproved?.();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memproses persetujuan.');
    } finally {
      setSubmitting(false);
    }
  };

  const canAct = Boolean(info && info.status === 'pending' && !resultStatus);

  return (
    <div
      style={{
        minHeight: '100vh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 20,
        background: 'var(--bg-subtle)',
      }}
    >
      <div className="pair-card">
        <div className="pair-card-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <Laptop size={20} strokeWidth={2.3} />
            <h1 className="font-display" style={{ fontSize: 20, margin: 0 }}>
              Hubungkan Laptop Companion
            </h1>
          </div>
          <span className="font-mono-meta" style={{ fontSize: 11.5 }}>
            Device Pairing
          </span>
        </div>

        <div className="pair-card-body">
          <div className="pair-code-box">
            <span style={{ fontSize: 11.5, color: 'var(--ink-muted)', textTransform: 'uppercase', letterSpacing: '0.06em' }}>
              Kode Verifikasi
            </span>
            <strong className="font-mono-meta" style={{ fontSize: 26, letterSpacing: '0.12em' }}>
              {code}
            </strong>
            <span style={{ fontSize: 12, color: 'var(--ink-secondary)' }}>
              Pastikan kode ini sama persis dengan yang tampil di terminal laptop Anda.
            </span>
          </div>

          {loading && (
            <div style={{ fontSize: 13, color: 'var(--ink-muted)', textAlign: 'center', padding: 12 }}>
              Memeriksa permintaan pairing…
            </div>
          )}

          {error && <div className="banner banner-error">{error}</div>}

          {resultStatus === 'approved' && (
            <div className="banner banner-success" style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <Check size={16} />
              <span>
                Perangkat <strong>{info?.device_name}</strong> disetujui! Anda bisa kembali ke terminal atau lanjut ke workspace.
              </span>
            </div>
          )}

          {resultStatus === 'denied' && (
            <div className="banner banner-warning">
              Permintaan pairing ditolak. Kode ini tidak dapat digunakan lagi.
            </div>
          )}

          {info && !resultStatus && (
            <>
              <div className="kv-grid">
                <div className="kv-key">Nama Perangkat</div>
                <div className="kv-val">{info.device_name}</div>
                <div className="kv-key">Sistem Operasi</div>
                <div className="kv-val">
                  {info.os} · {info.arch}
                </div>
                <div className="kv-key">Versi Bridge</div>
                <div className="kv-val font-mono-meta">{info.bridge_version}</div>
                {info.masked_ip && (
                  <>
                    <div className="kv-key">IP Asal</div>
                    <div className="kv-val font-mono-meta">{info.masked_ip}</div>
                  </>
                )}
                <div className="kv-key">CLI Terdeteksi</div>
                <div className="kv-val" style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  {info.clis_preview.length > 0 ? (
                    info.clis_preview.map((cli) => (
                      <span key={cli} className="cli-chip is-online">
                        {cli}
                      </span>
                    ))
                  ) : (
                    <span style={{ color: 'var(--ink-muted)' }}>Belum dilaporkan</span>
                  )}
                </div>
                <div className="kv-key">Status Kode</div>
                <div className="kv-val">{info.status}</div>
              </div>

              {info.status === 'pending' && (
                <div className="banner banner-warning" style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
                  <ShieldAlert size={16} style={{ flexShrink: 0, marginTop: 2 }} />
                  <span>
                    Jangan setujui jika Anda tidak baru saja menjalankan <code>npx jh-bridge</code>. Perangkat yang disetujui dapat menerima pekerjaan AI lokal untuk akun Anda.
                  </span>
                </div>
              )}
            </>
          )}

          <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
            {canAct ? (
              <>
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={submitting}
                  onClick={() => handleDecision('deny')}
                >
                  <X size={14} /> Tolak
                </button>
                <button
                  type="button"
                  className="btn-primary"
                  disabled={submitting}
                  onClick={() => handleDecision('approve')}
                >
                  <Check size={14} /> {submitting ? 'Memproses…' : 'Setujui Perangkat'}
                </button>
              </>
            ) : (
              <button type="button" className="btn-primary" onClick={onDone}>
                Kembali ke Workspace
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
