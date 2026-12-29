import { useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  FileUp,
  RefreshCw,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type { ChatGptImportResult, MasterBundleDiff } from '@shared/types';
import { api } from '../../lib/api';
import { triggerDownload } from '../../lib/format';

export interface ChatGptSyncPanelProps {
  source: 'draft' | 'master';
  target: 'draft' | 'master';
  onApplied: (result: ChatGptImportResult) => void;
  onNotify?: (message: string, kind?: 'info' | 'success' | 'error') => void;
  compact?: boolean;
}

async function copyText(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback below
    }
  }
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

function formatDelta(before: number, after: number, unit = ''): { text: string; tone: 'up' | 'down' | 'same' } {
  const diff = after - before;
  if (diff === 0) return { text: 'tetap', tone: 'same' };
  const suffix = unit ? ` ${unit}` : '';
  return diff > 0
    ? { text: `+${diff}${suffix}`, tone: 'up' }
    : { text: `${diff}${suffix}`, tone: 'down' };
}

function DiffPreview({ diff }: { diff: MasterBundleDiff }) {
  const rows = [
    { label: 'Experience', before: diff.experience_before, after: diff.experience_after, unit: '' },
    { label: 'Projects', before: diff.projects_before, after: diff.projects_after, unit: '' },
    { label: 'Education', before: diff.education_before, after: diff.education_after, unit: '' },
    { label: 'Skills', before: diff.skills_before, after: diff.skills_after, unit: '' },
    { label: 'Portfolio Slides', before: diff.slides_before, after: diff.slides_after, unit: '' },
    {
      label: 'Fact Bank',
      before: diff.fact_bank_chars_before,
      after: diff.fact_bank_chars_after,
      unit: 'kar.',
    },
  ];

  return (
    <div className="chatgpt-diff-box">
      <div className="chatgpt-diff-meta">
        <div className="chatgpt-diff-kv">
          <span className="chatgpt-diff-label">Nama</span>
          <span className="chatgpt-diff-value">
            {diff.name_changed ? (
              <>
                <span className="chatgpt-diff-old">{diff.old_name || '(kosong)'}</span>
                <span aria-hidden="true"> → </span>
                <strong>{diff.new_name || '(kosong)'}</strong>
              </>
            ) : (
              <span>{diff.new_name || diff.old_name || '(kosong)'} (tidak berubah)</span>
            )}
          </span>
        </div>
        <div className="chatgpt-diff-kv">
          <span className="chatgpt-diff-label">Summary</span>
          <span className="chatgpt-diff-value">
            {diff.summary_changed ? (
              <span className="chatgpt-delta is-up">Berubah</span>
            ) : (
              <span className="chatgpt-delta is-same">Tidak berubah</span>
            )}
          </span>
        </div>
      </div>

      <div className="chatgpt-diff-grid">
        {rows.map((row) => {
          const delta = formatDelta(row.before, row.after, row.unit);
          return (
            <div key={row.label} className="chatgpt-diff-card">
              <div className="chatgpt-diff-card-label">{row.label}</div>
              <div className="chatgpt-diff-card-nums font-mono-meta">
                <span>{row.before.toLocaleString('id-ID')}</span>
                <span style={{ color: 'var(--ink-faint)' }}>→</span>
                <strong>{row.after.toLocaleString('id-ID')}</strong>
              </div>
              <span className={`chatgpt-delta is-${delta.tone}`}>{delta.text}</span>
            </div>
          );
        })}
      </div>

      {diff.notes.length > 0 && (
        <div className="chatgpt-diff-notes">
          <div className="field-label" style={{ marginBottom: 4 }}>Catatan Perubahan</div>
          <ul>
            {diff.notes.map((note, idx) => (
              <li key={idx}>{note}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

export function ChatGptSyncPanel({
  source,
  target,
  onApplied,
  onNotify,
  compact = false,
}: ChatGptSyncPanelProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [promptLoading, setPromptLoading] = useState(false);
  const [promptText, setPromptText] = useState<string | null>(null);
  const [showPromptPreview, setShowPromptPreview] = useState(false);
  const [promptCopied, setPromptCopied] = useState(false);

  const [rawText, setRawText] = useState('');
  const [validating, setValidating] = useState(false);
  const [applying, setApplying] = useState(false);
  const [result, setResult] = useState<ChatGptImportResult | null>(null);
  const [requestError, setRequestError] = useState<string | null>(null);

  const [fixCopied, setFixCopied] = useState(false);
  const [showFixPreview, setShowFixPreview] = useState(false);

  const handleCopyPrompt = async () => {
    setPromptLoading(true);
    try {
      const res = await api.getOnboardingChatGptPrompt(source);
      setPromptText(res.prompt);
      const ok = await copyText(res.prompt);
      if (ok) {
        setPromptCopied(true);
        window.setTimeout(() => setPromptCopied(false), 2500);
        onNotify?.('Prompt untuk ChatGPT disalin ke clipboard.', 'success');
      } else {
        setShowPromptPreview(true);
        onNotify?.('Clipboard diblokir browser. Salin manual dari kotak preview.', 'info');
      }
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : 'Gagal mengambil prompt ChatGPT.', 'error');
    } finally {
      setPromptLoading(false);
    }
  };

  const handleDownloadJson = () => {
    triggerDownload(api.getOnboardingExportJsonUrl(source), 'master-bundle.json');
    onNotify?.('Mengunduh master-bundle.json…', 'info');
  };

  const handleTogglePromptPreview = async () => {
    if (!showPromptPreview && !promptText) {
      setPromptLoading(true);
      try {
        const res = await api.getOnboardingChatGptPrompt(source);
        setPromptText(res.prompt);
      } catch (err) {
        onNotify?.(err instanceof Error ? err.message : 'Gagal memuat preview prompt.', 'error');
        return;
      } finally {
        setPromptLoading(false);
      }
    }
    setShowPromptPreview((v) => !v);
  };

  const handleLoadFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      setRawText(text);
      setResult(null);
      setRequestError(null);
      setShowFixPreview(false);
      onNotify?.(`File "${file.name}" dimuat ke kotak teks.`, 'info');
    } catch {
      onNotify?.('Gagal membaca file lokal.', 'error');
    }
  };

  const handleValidate = async () => {
    if (!rawText.trim()) return;
    setValidating(true);
    setRequestError(null);
    setShowFixPreview(false);
    try {
      const res = await api.importOnboardingBundle({
        raw_text: rawText,
        apply: false,
        target,
      });
      setResult(res);
      if (res.valid) {
        onNotify?.('JSON valid! Periksa preview perubahan lalu terapkan.', 'success');
      }
    } catch (err) {
      setResult(null);
      setRequestError(err instanceof Error ? err.message : 'Gagal memvalidasi JSON.');
    } finally {
      setValidating(false);
    }
  };

  const handleCopyFixPrompt = async () => {
    if (!result?.fix_prompt) return;
    const ok = await copyText(result.fix_prompt);
    if (ok) {
      setFixCopied(true);
      window.setTimeout(() => setFixCopied(false), 2500);
      onNotify?.('Fix prompt disalin. Paste balik ke ChatGPT untuk perbaikan cepat.', 'success');
    } else {
      setShowFixPreview(true);
      onNotify?.('Salin manual fix prompt dari kotak di bawah.', 'info');
    }
  };

  const handleApply = async () => {
    if (!rawText.trim() || !result?.valid) return;
    setApplying(true);
    setRequestError(null);
    try {
      const applied = await api.importOnboardingBundle({
        raw_text: rawText,
        apply: true,
        target,
      });
      setResult(applied);
      if (applied.valid && applied.applied) {
        setRawText('');
        onApplied(applied);
        onNotify?.(
          target === 'master'
            ? 'Perubahan dari ChatGPT berhasil diterapkan ke Master.'
            : 'Perubahan dari ChatGPT berhasil diterapkan ke Draft.',
          'success'
        );
      } else if (!applied.valid) {
        onNotify?.('Validasi gagal saat menerapkan perubahan.', 'error');
      }
    } catch (err) {
      setRequestError(err instanceof Error ? err.message : 'Gagal menerapkan hasil impor.');
    } finally {
      setApplying(false);
    }
  };

  const applyLabel = target === 'master' ? 'Terapkan ke Master' : 'Terapkan ke Draft';

  return (
    <div className={`chatgpt-sync-panel ${compact ? 'is-compact' : ''}`}>
      {/* Export Section */}
      <div className="section-box">
        <div className="section-box-header">
          <span className="section-box-title">
            <Sparkles size={13} style={{ display: 'inline', verticalAlign: '-2px', marginRight: 6 }} />
            Export untuk ChatGPT
          </span>
          <span className="font-mono-meta" style={{ fontSize: 11, color: 'var(--ink-muted)' }}>
            sumber: {source === 'master' ? 'Master saat ini' : 'Draft onboarding'}
          </span>
        </div>
        <div className="section-box-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <ol className="chatgpt-steps">
            <li><strong>1. Copy prompt</strong> berisi data saat ini &amp; aturan format</li>
            <li><strong>2. Edit bareng ChatGPT</strong> (rapikan bullet, tambah proyek, dll.)</li>
            <li><strong>3. Paste JSON</strong> hasil akhir di bawah untuk validasi &amp; preview</li>
          </ol>

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <button
              type="button"
              className="btn-primary"
              disabled={promptLoading}
              onClick={handleCopyPrompt}
            >
              {promptCopied ? <Check size={14} /> : <Copy size={14} />}
              {promptLoading
                ? 'Menyiapkan prompt…'
                : promptCopied
                ? 'Prompt Tersalin!'
                : 'Copy Prompt untuk ChatGPT'}
            </button>
            <button
              type="button"
              className="btn-secondary"
              onClick={handleDownloadJson}
            >
              <Download size={14} /> Download .json
            </button>
            <button
              type="button"
              className="btn-ghost btn-sm"
              disabled={promptLoading}
              onClick={handleTogglePromptPreview}
            >
              {showPromptPreview ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
              {showPromptPreview ? 'Sembunyikan preview' : 'Preview prompt'}
            </button>
          </div>

          {showPromptPreview && promptText !== null && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <label className="field-label" style={{ marginBottom: 0 }}>
                Preview / salin manual prompt ChatGPT
              </label>
              <textarea
                className="field-textarea font-mono-meta"
                rows={7}
                readOnly
                value={promptText}
                style={{ fontSize: 11.5, background: 'var(--bg-subtle)' }}
                onFocus={(e) => e.currentTarget.select()}
              />
            </div>
          )}
        </div>
      </div>

      {/* Import Section */}
      <div className="section-box">
        <div className="section-box-header">
          <span className="section-box-title">Import Hasil dari ChatGPT</span>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,.txt,.md,application/json,text/plain"
              style={{ display: 'none' }}
              onChange={handleLoadFile}
            />
            <button
              type="button"
              className="btn-secondary btn-sm"
              onClick={() => fileInputRef.current?.click()}
            >
              <FileUp size={13} /> Muat file .json / .txt
            </button>
          </div>
        </div>
        <div className="section-box-body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div>
            <label htmlFor={`chatgpt-import-${target}`} className="field-label">
              Paste output JSON (boleh langsung raw JSON atau blok ```json```)
            </label>
            <textarea
              id={`chatgpt-import-${target}`}
              className="field-textarea font-mono-meta"
              rows={compact ? 7 : 10}
              style={{ fontSize: 12 }}
              placeholder={'```json\n{\n  "schema_version": 1,\n  "master_cv": { ... },\n  "master_fact_bank": "...",\n  "master_portfolio": { ... }\n}\n```'}
              value={rawText}
              onChange={(e) => {
                setRawText(e.target.value);
                if (result) setResult(null);
                if (requestError) setRequestError(null);
              }}
            />
          </div>

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <button
              type="button"
              className="btn-secondary"
              disabled={!rawText.trim() || validating || applying}
              onClick={handleValidate}
            >
              {validating ? (
                <RefreshCw size={14} className="animate-spin-slow" />
              ) : (
                <CheckCircle2 size={14} />
              )}
              {validating ? 'Memvalidasi…' : 'Validasi & Preview'}
            </button>
            {rawText && (
              <button
                type="button"
                className="btn-ghost btn-sm"
                disabled={validating || applying}
                onClick={() => {
                  setRawText('');
                  setResult(null);
                  setRequestError(null);
                  setShowFixPreview(false);
                }}
              >
                <Trash2 size={13} /> Bersihkan
              </button>
            )}
          </div>

          {requestError && (
            <div className="banner banner-error" role="alert">
              <strong>Gagal memvalidasi:</strong> {requestError}
            </div>
          )}

          {/* Validation Error Banner */}
          {result && !result.valid && (
            <div className="banner banner-error" role="alert" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 700 }}>
                <AlertTriangle size={15} />
                Format JSON belum sesuai ({result.errors.length} masalah ditemukan)
              </div>
              <ul className="chatgpt-error-list font-mono-meta">
                {result.errors.map((err, idx) => (
                  <li key={`${err.path}-${idx}`}>
                    <strong>{err.path || 'root'}:</strong> {err.message}
                  </li>
                ))}
              </ul>
              {result.fix_prompt && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                    <button
                      type="button"
                      className="btn-primary btn-sm"
                      onClick={handleCopyFixPrompt}
                    >
                      {fixCopied ? <Check size={13} /> : <Copy size={13} />}
                      {fixCopied ? 'Fix Prompt Tersalin!' : 'Copy Fix Prompt'}
                    </button>
                    <button
                      type="button"
                      className="btn-secondary btn-sm"
                      onClick={() => setShowFixPreview((v) => !v)}
                    >
                      {showFixPreview ? 'Sembunyikan fix prompt' : 'Lihat fix prompt'}
                    </button>
                  </div>
                  {showFixPreview && (
                    <textarea
                      className="field-textarea font-mono-meta"
                      rows={5}
                      readOnly
                      value={result.fix_prompt}
                      style={{ fontSize: 11.5, background: '#fff' }}
                      onFocus={(e) => e.currentTarget.select()}
                    />
                  )}
                </div>
              )}
            </div>
          )}

          {/* Validation Success + Diff Preview */}
          {result && result.valid && result.diff && (
            <div className="chatgpt-valid-wrap">
              <div className="banner banner-success" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <CheckCircle2 size={16} />
                <span>
                  <strong>JSON valid!</strong> Periksa ringkasan perubahan di bawah sebelum menerapkan ke{' '}
                  {target === 'master' ? 'Master' : 'Draft'}.
                </span>
              </div>

              <DiffPreview diff={result.diff} />

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button
                  type="button"
                  className="btn-primary"
                  disabled={applying}
                  onClick={handleApply}
                >
                  {applying ? (
                    <RefreshCw size={14} className="animate-spin-slow" />
                  ) : (
                    <Check size={14} />
                  )}
                  {applying ? 'Menerapkan…' : applyLabel}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
