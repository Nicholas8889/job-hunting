import React, { useRef, useState } from 'react';
import { ImagePlus, Link2, Upload, X } from 'lucide-react';
import type {
  AgentDevicePublic,
  AiDiscoveryResult,
  AiStageConfig,
  ApplicationRecord,
  AppSettings,
} from '@shared/types';
import { DEFAULT_AI_STAGES } from '@shared/schemas';
import { getProviderAvailability } from '../lib/aiProviders';
import { AiOverridePicker } from './AiOverridePicker';

function jobLinkKey(value: string) {
  try {
    const url = new URL(value);
    for (const key of [...url.searchParams.keys()]) {
      if (/^(utm_|trk$|trackingId$|refId$)/i.test(key)) url.searchParams.delete(key);
    }
    url.searchParams.sort();
    return url.href;
  } catch {
    return null;
  }
}

interface AddApplicationModalProps {
  applications: ApplicationRecord[];
  onOpenExisting: (app: ApplicationRecord) => void;
  settings: AppSettings | null;
  discovery: AiDiscoveryResult | null;
  companionDevices?: AgentDevicePublic[];
  onboardingReady?: boolean;
  onClose: () => void;
  onSubmit: (payload: {
    source_type: 'link' | 'screenshot';
    source_url?: string;
    screenshot_file?: File;
    ai_override?: AiStageConfig;
    defer_processing?: boolean;
  }) => Promise<void>;
}

export function AddApplicationModal({
  applications,
  onOpenExisting,
  settings,
  discovery,
  companionDevices = [],
  onboardingReady = true,
  onClose,
  onSubmit,
}: AddApplicationModalProps) {
  const [sourceType, setSourceType] = useState<'link' | 'screenshot'>('link');
  const [sourceUrl, setSourceUrl] = useState('');
  const [screenshotFile, setScreenshotFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [aiOverride, setAiOverride] = useState<AiStageConfig | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const linkKey = sourceType === 'link' && jobLinkKey(sourceUrl);
  const existing = linkKey && applications.find(app =>
    app.source_type === 'link' && jobLinkKey(app.source_value) === linkKey
  );
  const defaultConfig = settings?.ai_stages.extract_research ?? DEFAULT_AI_STAGES.extract_research;
  const effectiveConfig = aiOverride ?? defaultConfig;
  const availability = getProviderAvailability(effectiveConfig.cli, discovery, companionDevices);
  const canProcessNow = onboardingReady && availability.status === 'ready';

  const handleFile = (file: File | null) => {
    setError(null);
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    if (!file) {
      setScreenshotFile(null);
      setPreviewUrl(null);
      return;
    }
    if (!file.type.startsWith('image/')) {
      setError('Pilih file gambar (PNG, JPG, WebP).');
      return;
    }
    setScreenshotFile(file);
    setPreviewUrl(URL.createObjectURL(file));
  };

  const submitWithMode = async (deferProcessing: boolean) => {
    setError(null);

    if (sourceType === 'link') {
      const trimmed = sourceUrl.trim();
      if (!trimmed || !/^https?:\/\//i.test(trimmed)) {
        setError('Masukkan URL lowongan yang valid (diawali http:// atau https://).');
        return;
      }
    } else if (!screenshotFile) {
      setError('Unggah screenshot atau foto lowongan terlebih dahulu.');
      return;
    }

    setSubmitting(true);
    try {
      await onSubmit({
        source_type: sourceType,
        source_url: sourceType === 'link' ? sourceUrl.trim() : undefined,
        screenshot_file: sourceType === 'screenshot' ? screenshotFile ?? undefined : undefined,
        ai_override: aiOverride ?? undefined,
        defer_processing: deferProcessing,
      });
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menambahkan lamaran.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await submitWithMode(!canProcessNow);
  };

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="add-app-title"
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitting) onClose();
      }}
    >
      <form className="modal-panel" onSubmit={handleSubmit}>
        <div className="modal-header">
          <div>
            <h2 id="add-app-title" className="font-display" style={{ fontSize: 22, fontWeight: 600 }}>
              Add Application
            </h2>
            <p style={{ margin: '3px 0 0', fontSize: 12.5, color: 'var(--ink-muted)' }}>
              {canProcessNow
                ? 'Baris langsung muncul di tabel. Bisa langsung diproses atau disimpan ke antrian dulu.'
                : 'Lowongan disimpan ke antrian dulu dan siap diproses begitu setup Master & CLI selesai.'}
            </p>
          </div>
          <button
            type="button"
            className="btn-ghost btn-sm"
            onClick={onClose}
            disabled={submitting}
            aria-label="Tutup modal"
          >
            <X size={16} />
          </button>
        </div>

        <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          {!canProcessNow && (
            <div className="banner banner-info" style={{ fontSize: 12.5 }}>
              <strong>Mode antrian aktif:</strong>{' '}
              {!onboardingReady && availability.status !== 'ready'
                ? 'Setup Master dan akses AI CLI / API Key belum siap. '
                : !onboardingReady
                  ? 'Setup Master belum selesai. '
                  : `${availability.detail} `}
              Link tetap bisa disimpan sekarang dan diproses nanti kapan saja.
            </div>
          )}

          <div>
            <label className="field-label">Sumber lowongan</label>
            <div className="seg-toggle" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={sourceType === 'link'}
                className={sourceType === 'link' ? 'is-active' : ''}
                onClick={() => {
                  setSourceType('link');
                  setError(null);
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <Link2 size={13} /> Link lowongan
                </span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={sourceType === 'screenshot'}
                className={sourceType === 'screenshot' ? 'is-active' : ''}
                onClick={() => {
                  setSourceType('screenshot');
                  setError(null);
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <ImagePlus size={13} /> Screenshot / Foto
                </span>
              </button>
            </div>
          </div>

          {sourceType === 'link' ? (
            <div>
              <label htmlFor="job-url-input" className="field-label">
                URL Lowongan
              </label>
              <input
                id="job-url-input"
                type="url"
                className="field-input"
                placeholder="https://www.linkedin.com/jobs/view/..."
                value={sourceUrl}
                onChange={(e) => setSourceUrl(e.target.value)}
                autoFocus
                disabled={submitting}
              />
              <p style={{ margin: '6px 0 0', fontSize: 11.5, color: 'var(--ink-muted)' }}>
                Jika halaman terhalang login, Anda dapat mengunggah screenshot pada baris yang sama.
              </p>
              {existing && (
                <div role="status" className="banner banner-info" style={{ marginTop: 10 }}>
                  Link ini sudah ada di <strong>{existing.role_title} · {existing.company_name}</strong>.
                  <button className="btn-secondary btn-sm" type="button" disabled={submitting}
                    onClick={() => onOpenExisting(existing)} style={{ marginLeft: 8 }}>
                    Buka lamaran
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div>
              <label className="field-label">Unggah Screenshot atau Foto</label>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                style={{ display: 'none' }}
                onChange={(e) => handleFile(e.target.files?.[0] ?? null)}
              />
              <div
                onClick={() => fileInputRef.current?.click()}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  handleFile(e.dataTransfer.files?.[0] ?? null);
                }}
                style={{
                  border: '1px dashed var(--border-strong)',
                  background: 'var(--bg-subtle)',
                  padding: '20px 16px',
                  textAlign: 'center',
                  cursor: 'pointer',
                  borderRadius: 'var(--radius-xs)',
                }}
              >
                {previewUrl ? (
                  <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10 }}>
                    <img
                      src={previewUrl}
                      alt="Pratinjau screenshot lowongan"
                      style={{
                        maxHeight: 190,
                        maxWidth: '100%',
                        border: '1px solid var(--border-grid)',
                        objectFit: 'contain',
                      }}
                    />
                    <span style={{ fontSize: 12, color: 'var(--ink-secondary)' }}>
                      {screenshotFile?.name} · Klik untuk ganti
                    </span>
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6 }}>
                    <Upload size={18} color="var(--ink-secondary)" />
                    <span style={{ fontSize: 13, fontWeight: 500 }}>
                      Klik atau seret gambar ke sini
                    </span>
                    <span style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>
                      PNG, JPG, atau WebP
                    </span>
                  </div>
                )}
              </div>
            </div>
          )}

          <AiOverridePicker
            defaultConfig={defaultConfig}
            discovery={discovery}
            value={aiOverride}
            onChange={setAiOverride}
          />

          {error && (
            <div className="banner banner-error" role="alert">
              {error}
            </div>
          )}
        </div>

        <div className="modal-footer">
          <button type="button" className="btn-secondary" onClick={onClose} disabled={submitting}>
            Batal
          </button>
          {canProcessNow && (
            <button
              type="button"
              className="btn-secondary"
              disabled={submitting}
              onClick={() => void submitWithMode(true)}
            >
              Simpan ke antrian
            </button>
          )}
          <button type="submit" className="btn-primary" disabled={submitting}>
            {submitting
              ? 'Menyimpan…'
              : !canProcessNow
                ? existing
                  ? 'Tetap simpan ke antrian'
                  : 'Simpan ke antrian'
                : existing
                  ? 'Tetap tambahkan'
                  : 'Submit'}
          </button>
        </div>
      </form>
    </div>
  );
}
