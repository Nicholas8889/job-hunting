import React, { useRef, useState } from 'react';
import { ExternalLink, Play, RefreshCw, Upload } from 'lucide-react';
import type {
  AiDiscoveryResult,
  AiStageConfig,
  AppSettings,
  ApplicationDetailResponse,
  ApplicationOutcome,
} from '@shared/types';
import { DEFAULT_AI_STAGES } from '@shared/schemas';
import { isApplicationQueued } from '../../lib/aiProviders';
import { formatDateTime, formatShortDate, safeUrl } from '../../lib/format';
import { AiOverridePicker } from '../AiOverridePicker';

interface OverviewTabProps {
  detail: ApplicationDetailResponse;
  settings: AppSettings | null;
  discovery: AiDiscoveryResult | null;
  onRetry: (override?: AiStageConfig) => Promise<void>;
  onUploadScreenshot: (file: File) => Promise<void>;
  onUpdateStatus: (stage: 'interview' | 'outcome', outcome?: ApplicationOutcome | null) => Promise<void>;
  onGoToTab: (tab: 'documents' | 'followup' | 'activity') => void;
}

export function OverviewTab({
  detail,
  settings,
  discovery,
  onRetry,
  onUploadScreenshot,
  onUpdateStatus,
  onGoToTab,
}: OverviewTabProps) {
  const { application: app } = detail;
  const job = app.job_data;
  const company = app.company_data;
  const [busy, setBusy] = useState(false);
  const [modelOverride, setModelOverride] = useState<AiStageConfig | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const isRunning = app.substatus === 'running';
  const isQueued = isApplicationQueued(app);
  const defaultStageConfig = settings?.ai_stages.extract_research ?? DEFAULT_AI_STAGES.extract_research;

  const handleRetry = async () => {
    setBusy(true);
    try {
      await onRetry(modelOverride ?? undefined);
    } finally {
      setBusy(false);
    }
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setBusy(true);
    try {
      await onUploadScreenshot(file);
    } finally {
      setBusy(false);
      e.target.value = '';
    }
  };

  const handleManualStatus = async (
    stage: 'interview' | 'outcome',
    outcome?: ApplicationOutcome | null
  ) => {
    setBusy(true);
    try {
      await onUpdateStatus(stage, outcome);
    } finally {
      setBusy(false);
    }
  };

  const sourceHref = app.source_type === 'link' ? safeUrl(app.source_value) : null;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {/* Queued / Unprocessed Banner */}
      {isQueued && (
        <div className="banner banner-info" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div>
            <strong>Tersimpan di antrian (belum diproses)</strong>
            <div style={{ marginTop: 3 }}>
              {app.activity_text ||
                'Link ini sudah aman disimpan. Klik Proses sekarang begitu CLI / API Key dan Master siap.'}
            </div>
          </div>
          <AiOverridePicker
            label="Model / CLI untuk memproses"
            defaultConfig={defaultStageConfig}
            discovery={discovery}
            value={modelOverride}
            onChange={setModelOverride}
            compact
          />
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn-primary btn-sm"
              disabled={busy || isRunning}
              onClick={handleRetry}
            >
              <Play size={13} /> {busy ? 'Memulai…' : 'Proses sekarang'}
            </button>
          </div>
        </div>
      )}

      {/* Error / Recovery Banners */}
      {app.substatus === 'error' && (
        <div className="banner banner-error" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div>
            <strong>
              {app.error_code === 'login_wall'
                ? 'Link terhalang halaman login'
                : app.error_code === 'model_unavailable'
                ? 'Model AI tidak tersedia'
                : app.error_code === 'unreadable'
                ? 'Sumber lowongan tidak terbaca'
                : `Kendala pada tahap ${app.error_stage || 'pemrosesan'}`}
            </strong>
            <div style={{ marginTop: 3 }}>
              {app.error_message || 'Silakan coba ulang atau ganti input sumber.'}
            </div>
          </div>

          {app.error_code === 'login_wall' && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                style={{ display: 'none' }}
                onChange={handleFileChange}
              />
              <button
                type="button"
                className="btn-primary btn-sm"
                disabled={busy}
                onClick={() => fileInputRef.current?.click()}
              >
                <Upload size={13} /> Upload screenshot
              </button>
              <span style={{ fontSize: 12 }}>
                Mengganti input untuk baris ini tanpa membuat lamaran baru.
              </span>
            </div>
          )}

          {app.error_code === 'model_unavailable' && (
            <AiOverridePicker
              label="Pilih model lain untuk Retry"
              defaultConfig={defaultStageConfig}
              discovery={discovery}
              value={modelOverride}
              onChange={setModelOverride}
              defaultExpanded
              compact
            />
          )}

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn-secondary btn-sm"
              disabled={busy}
              onClick={handleRetry}
            >
              <RefreshCw size={13} />{' '}
              {app.error_code === 'model_unavailable' && modelOverride
                ? 'Retry dengan model ini'
                : 'Retry tahap gagal'}
            </button>
            {app.error_code === 'unreadable' && (
              <>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/*"
                  style={{ display: 'none' }}
                  onChange={handleFileChange}
                />
                <button
                  type="button"
                  className="btn-secondary btn-sm"
                  disabled={busy}
                  onClick={() => fileInputRef.current?.click()}
                >
                  <Upload size={13} /> Ganti screenshot
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {/* Next Action Prompt */}
      {app.substatus === 'running' && (
        <div className="banner banner-info" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span className="dot-live" />
          <span>{app.activity_text || 'Sedang memproses di latar belakang…'}</span>
        </div>
      )}

      {app.substatus !== 'error' && app.substatus !== 'running' && app.stage === 'review' && (
        <div className="banner banner-warning" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <span>
            <strong>Langkah berikutnya:</strong> Periksa CV &amp; Portfolio, lalu jalankan Iterate atau langsung Finalize.
          </span>
          <button type="button" className="btn-primary btn-sm" onClick={() => onGoToTab('documents')}>
            Buka Documents
          </button>
        </div>
      )}

      {app.substatus !== 'error' && app.substatus !== 'running' && app.stage === 'ready' && (
        <div className="banner banner-success" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <span>
            <strong>Dokumen final siap.</strong> Unduh PDF terpisah, unggah ke portal lowongan, lalu klik Mark as Applied.
          </span>
          <button type="button" className="btn-primary btn-sm" onClick={() => onGoToTab('documents')}>
            PDF &amp; Mark Applied
          </button>
        </div>
      )}

      {app.substatus !== 'error' && app.substatus !== 'running' && app.stage === 'applied' && (
        <div className="banner banner-info" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <span>
            Lamaran sudah terkirim ({formatShortDate(app.applied_at)}). Follow-up bersifat opsional.
          </span>
          <button type="button" className="btn-secondary btn-sm" onClick={() => onGoToTab('followup')}>
            Buka Follow-up
          </button>
        </div>
      )}

      {/* Manual Status Controls */}
      <div className="section-box">
        <div className="section-box-header">
          <span className="section-box-title">Status Lamaran (Manual)</span>
          {app.interview_skipped && (
            <span style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>
              Interview ditandai dilewati
            </span>
          )}
        </div>
        <div className="section-box-body" style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <button
            type="button"
            className={`btn-secondary btn-sm ${app.stage === 'interview' ? 'btn-active-blue' : ''}`}
            disabled={busy || isRunning}
            onClick={() => handleManualStatus('interview')}
          >
            Interview
          </button>
          <button
            type="button"
            className={`btn-secondary btn-sm ${app.outcome === 'accepted' ? 'btn-active-green' : ''}`}
            disabled={busy || isRunning}
            onClick={() => handleManualStatus('outcome', 'accepted')}
          >
            Diterima
          </button>
          <button
            type="button"
            className={`btn-secondary btn-sm ${app.outcome === 'rejected' ? 'btn-active-coral' : ''}`}
            disabled={busy || isRunning}
            onClick={() => handleManualStatus('outcome', 'rejected')}
          >
            Ditolak
          </button>
          <span style={{ fontSize: 11.5, color: 'var(--ink-muted)', marginLeft: 4 }}>
            Jika langsung Ditolak sebelum Interview, tahap Interview tetap terlihat dilewati.
          </span>
        </div>
      </div>

      {/* Metadata */}
      <div className="section-box">
        <div className="section-box-header">
          <span className="section-box-title">Ringkasan</span>
        </div>
        <div className="section-box-body" style={{ padding: '4px 14px 10px' }}>
          <dl className="kv-grid">
            <dt>Posisi</dt>
            <dd>{app.role_title || '—'}</dd>
            <dt>Perusahaan</dt>
            <dd>{app.company_name || '—'}</dd>
            <dt>Lokasi</dt>
            <dd>{job?.location || '—'}</dd>
            <dt>Sumber asli</dt>
            <dd>
              {sourceHref ? (
                <a href={sourceHref} target="_blank" rel="noreferrer" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                  {app.source_value}
                  <ExternalLink size={12} />
                </a>
              ) : (
                <span>{app.source_type === 'screenshot' ? `Screenshot (${app.source_value})` : app.source_value || '—'}</span>
              )}
            </dd>
            <dt>Ditambahkan</dt>
            <dd className="font-mono-meta" style={{ fontSize: 12.5 }}>{formatDateTime(app.created_at)}</dd>
            <dt>Tanggal kirim</dt>
            <dd className="font-mono-meta" style={{ fontSize: 12.5 }}>
              {formatShortDate(app.applied_at)}
              {app.applied_cv_version != null && app.applied_portfolio_version != null && (
                <span style={{ color: 'var(--ink-muted)', marginLeft: 8 }}>
                  (CV v{app.applied_cv_version} · Portfolio v{app.applied_portfolio_version})
                </span>
              )}
            </dd>
          </dl>
        </div>
      </div>

      {/* Extracted Job Details */}
      <div className="section-box">
        <div className="section-box-header">
          <span className="section-box-title">Hasil Ekstraksi Lowongan</span>
          {job?.language && (
            <span className="font-mono-meta" style={{ fontSize: 11, color: 'var(--ink-muted)' }}>
              {job.language.toUpperCase()}
            </span>
          )}
        </div>
        <div className="section-box-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {!job ? (
            <span style={{ fontSize: 13, color: 'var(--ink-muted)' }}>
              Data lowongan belum tersedia.
            </span>
          ) : (
            <>
              {job.description && (
                <div>
                  <div className="field-label">Deskripsi</div>
                  <p style={{ margin: 0, fontSize: 13, color: 'var(--ink-secondary)' }}>{job.description}</p>
                </div>
              )}
              {job.responsibilities.length > 0 && (
                <div>
                  <div className="field-label">Tanggung Jawab</div>
                  <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13, display: 'flex', flexDirection: 'column', gap: 3 }}>
                    {job.responsibilities.map((r, i) => (
                      <li key={i}>{r}</li>
                    ))}
                  </ul>
                </div>
              )}
              {job.requirements.length > 0 && (
                <div>
                  <div className="field-label">Persyaratan</div>
                  <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13, display: 'flex', flexDirection: 'column', gap: 3 }}>
                    {job.requirements.map((r, i) => (
                      <li key={i}>{r}</li>
                    ))}
                  </ul>
                </div>
              )}
              {job.skills.length > 0 && (
                <div>
                  <div className="field-label">Skill &amp; Tools</div>
                  <p style={{ margin: 0, fontSize: 13, color: 'var(--ink-secondary)' }}>
                    {job.skills.join(' · ')}
                  </p>
                </div>
              )}
              {job.named_contacts.length > 0 && (
                <div>
                  <div className="field-label">Nama pada lowongan</div>
                  <p style={{ margin: 0, fontSize: 13 }}>{job.named_contacts.join(', ')}</p>
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {/* Company Profile */}
      <div className="section-box">
        <div className="section-box-header">
          <span className="section-box-title">Profil Perusahaan</span>
          {company?.partial && (
            <span style={{ fontSize: 11.5, color: 'var(--amber)' }}>Informasi sebagian</span>
          )}
        </div>
        <div className="section-box-body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {!company ? (
            <span style={{ fontSize: 13, color: 'var(--ink-muted)' }}>
              Riset perusahaan belum tersedia.
            </span>
          ) : (
            <>
              {company.partial && (
                <div className="banner banner-warning" style={{ fontSize: 12.5 }}>
                  {company.notes || 'Sebagian informasi perusahaan belum tersedia saat riset berlangsung. Proses dokumen tetap dilanjutkan.'}
                </div>
              )}
              {company.industry && (
                <div>
                  <div className="field-label">Bidang Usaha</div>
                  <div style={{ fontSize: 13 }}>{company.industry}</div>
                </div>
              )}
              {company.summary && (
                <div>
                  <div className="field-label">Ringkasan</div>
                  <p style={{ margin: 0, fontSize: 13, color: 'var(--ink-secondary)' }}>{company.summary}</p>
                </div>
              )}
              {company.products_services.length > 0 && (
                <div>
                  <div className="field-label">Produk / Jasa</div>
                  <div style={{ fontSize: 13 }}>{company.products_services.join(' · ')}</div>
                </div>
              )}
              {company.target_customers.length > 0 && (
                <div>
                  <div className="field-label">Pelanggan</div>
                  <div style={{ fontSize: 13 }}>{company.target_customers.join(' · ')}</div>
                </div>
              )}
              {company.sources.length > 0 && (
                <div>
                  <div className="field-label">Sumber Riset</div>
                  <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12.5, display: 'flex', flexDirection: 'column', gap: 3 }}>
                    {company.sources.map((src, i) => {
                      const href = safeUrl(src.url);
                      return (
                        <li key={i}>
                          {href ? (
                            <a href={href} target="_blank" rel="noreferrer" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                              {src.title || src.url} <ExternalLink size={11} />
                            </a>
                          ) : (
                            src.title || src.url
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
