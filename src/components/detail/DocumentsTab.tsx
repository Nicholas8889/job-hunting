import { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  Download,
  FileText,
  Save,
  Sparkles,
} from 'lucide-react';
import type {
  AiDiscoveryResult,
  AiStageConfig,
  AppSettings,
  ApplicationDetailResponse,
  DocType,
  MotivationLetter,
  PortfolioOverrides,
  TailoredCv,
} from '@shared/types';
import { DEFAULT_AI_STAGES } from '@shared/schemas';
import { api } from '../../lib/api';
import { formatDateTime, todayInputValue, triggerDownload } from '../../lib/format';
import { AiOverridePicker } from '../AiOverridePicker';
import { CvEditor } from '../editors/CvEditor';
import { MotivationLetterEditor } from '../editors/MotivationLetterEditor';
import { PortfolioEditor } from '../editors/PortfolioEditor';

interface DocumentsTabProps {
  detail: ApplicationDetailResponse;
  settings: AppSettings | null;
  discovery: AiDiscoveryResult | null;
  onRefreshDetail: () => Promise<void>;
  onNotify: (message: string, kind?: 'info' | 'success' | 'error') => void;
}

export function DocumentsTab({
  detail,
  settings,
  discovery,
  onRefreshDetail,
  onNotify,
}: DocumentsTabProps) {
  const { application: app, documents, iterate_runs } = detail;

  const [activeDoc, setActiveDoc] = useState<DocType>('cv');
  const [selectedCvVer, setSelectedCvVer] = useState<number | null>(null);
  const [selectedPortVer, setSelectedPortVer] = useState<number | null>(null);
  const [selectedLetterVer, setSelectedLetterVer] = useState<number | null>(null);

  const [cvDraft, setCvDraft] = useState<TailoredCv | null>(null);
  const [cvDirty, setCvDirty] = useState(false);

  const [portDraft, setPortDraft] = useState<PortfolioOverrides | null>(null);
  const [portDirty, setPortDirty] = useState(false);

  const [letterDraft, setLetterDraft] = useState<MotivationLetter | null>(null);
  const [letterDirty, setLetterDirty] = useState(false);

  const [iterateOverride, setIterateOverride] = useState<AiStageConfig | null>(null);
  const [showFinalReview, setShowFinalReview] = useState(false);
  const [showMarkApplied, setShowMarkApplied] = useState(false);
  const [appliedDate, setAppliedDate] = useState<string>(todayInputValue());
  const [busy, setBusy] = useState(false);

  const latestCvRec = documents.cv[documents.cv.length - 1] ?? null;
  const latestPortRec = documents.portfolio[documents.portfolio.length - 1] ?? null;
  const latestLetterRec = documents.motivation_letter[documents.motivation_letter.length - 1] ?? null;

  const viewedCvRec = useMemo(() => {
    if (selectedCvVer == null) return latestCvRec;
    return documents.cv.find((v) => v.version_num === selectedCvVer) ?? latestCvRec;
  }, [documents.cv, selectedCvVer, latestCvRec]);

  const viewedPortRec = useMemo(() => {
    if (selectedPortVer == null) return latestPortRec;
    return documents.portfolio.find((v) => v.version_num === selectedPortVer) ?? latestPortRec;
  }, [documents.portfolio, selectedPortVer, latestPortRec]);

  const viewedLetterRec = useMemo(() => {
    if (selectedLetterVer == null) return latestLetterRec;
    return documents.motivation_letter.find((v) => v.version_num === selectedLetterVer) ?? latestLetterRec;
  }, [documents.motivation_letter, selectedLetterVer, latestLetterRec]);

  // Sync draft editors whenever underlying selected record ID changes (unless dirty)
  useEffect(() => {
    if (viewedCvRec && !cvDirty) {
      setCvDraft(structuredClone(viewedCvRec.content));
    }
  }, [viewedCvRec?.id]);

  useEffect(() => {
    if (viewedPortRec && !portDirty) {
      setPortDraft(structuredClone(viewedPortRec.content));
    }
  }, [viewedPortRec?.id]);

  useEffect(() => {
    if (viewedLetterRec && !letterDirty) {
      setLetterDraft(structuredClone(viewedLetterRec.content));
    }
  }, [viewedLetterRec?.id]);

  const latestRun = iterate_runs[iterate_runs.length - 1] ?? null;
  const selectedFeedbackIds = useMemo(
    () => (latestRun ? latestRun.items.filter((i) => i.selected && !i.applied).map((i) => i.id) : []),
    [latestRun]
  );

  const isRunning = app.substatus === 'running';
  const defaultIterateConfig = settings?.ai_stages.iterate ?? DEFAULT_AI_STAGES.iterate;

  const handleSaveCurrent = async () => {
    setBusy(true);
    try {
      if (activeDoc === 'cv' && cvDraft) {
        await api.saveDocument(app.id, 'cv', cvDraft);
        setCvDirty(false);
        setSelectedCvVer(null);
        onNotify('Perubahan CV tersimpan sebagai versi baru.', 'success');
      } else if (activeDoc === 'portfolio' && portDraft) {
        await api.saveDocument(app.id, 'portfolio', portDraft);
        setPortDirty(false);
        setSelectedPortVer(null);
        onNotify('Perubahan Portfolio tersimpan sebagai versi baru.', 'success');
      } else if (activeDoc === 'motivation_letter' && letterDraft) {
        await api.saveDocument(app.id, 'motivation_letter', letterDraft);
        setLetterDirty(false);
        setSelectedLetterVer(null);
        onNotify('Motivation Letter tersimpan.', 'success');
      }
      await onRefreshDetail();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Gagal menyimpan dokumen.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleGenerateLetter = async () => {
    setBusy(true);
    try {
      await api.generateMotivationLetter(app.id);
      onNotify('Membuat Motivation Letter…', 'info');
      await onRefreshDetail();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Gagal membuat Motivation Letter.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleIterate = async () => {
    if (cvDirty || portDirty) {
      onNotify('Simpan perubahan manual terlebih dahulu sebelum menjalankan Iterate.', 'error');
      return;
    }
    setBusy(true);
    try {
      await api.runIterate(app.id, iterateOverride ?? undefined);
      onNotify('Menjalankan sesi Iterate baru…', 'info');
      await onRefreshDetail();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Gagal menjalankan Iterate.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleToggleItem = async (itemId: string, nextChecked: boolean) => {
    try {
      await api.toggleFeedbackItem(app.id, itemId, nextChecked);
      await onRefreshDetail();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Gagal memperbarui pilihan feedback.', 'error');
    }
  };

  const handleApplySelected = async () => {
    if (selectedFeedbackIds.length === 0) return;
    if (cvDirty || portDirty) {
      onNotify('Simpan perubahan manual terlebih dahulu sebelum Apply Selected.', 'error');
      return;
    }
    setBusy(true);
    try {
      await api.applySelectedFeedback(app.id, selectedFeedbackIds, iterateOverride ?? undefined);
      setSelectedCvVer(null);
      setSelectedPortVer(null);
      onNotify(`Menerapkan ${selectedFeedbackIds.length} saran terpilih…`, 'info');
      await onRefreshDetail();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Gagal menerapkan saran.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleFinalize = async () => {
    setBusy(true);
    try {
      if (cvDirty && cvDraft) {
        await api.saveDocument(app.id, 'cv', cvDraft);
        setCvDirty(false);
      }
      if (portDirty && portDraft) {
        await api.saveDocument(app.id, 'portfolio', portDraft);
        setPortDirty(false);
      }
      await api.finalizeApplication(app.id);
      setShowFinalReview(false);
      onNotify('Dokumen difinalisasi. Unduhan PDF siap dan riset kontak dimulai.', 'success');
      await onRefreshDetail();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Gagal memfinalisasi lamaran.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmApplied = async () => {
    setBusy(true);
    try {
      await api.markApplied(app.id, appliedDate || todayInputValue());
      setShowMarkApplied(false);
      onNotify('Lamaran ditandai terkirim.', 'success');
      await onRefreshDetail();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Gagal menandai terkirim.', 'error');
    } finally {
      setBusy(false);
    }
  };

  // No documents generated yet
  if (!latestCvRec && !latestPortRec) {
    return (
      <div className="section-box">
        <div className="section-box-body" style={{ padding: 24 }}>
          <h3 className="font-display" style={{ fontSize: 19, marginBottom: 6 }}>
            Dokumen belum tersedia
          </h3>
          <p style={{ margin: 0, fontSize: 13, color: 'var(--ink-secondary)' }}>
            {isRunning
              ? app.activity_text || 'AI sedang menyiapkan CV dan Portfolio yang disesuaikan…'
              : 'Selesaikan tahap ekstraksi di tab Overview untuk menghasilkan CV dan Portfolio.'}
          </p>
        </div>
      </div>
    );
  }

  // Final Review Summary View (triggered by Next — works even if Iterate skipped)
  if (showFinalReview) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        <div className="banner banner-info">
          <strong>Final Review</strong> — Periksa ringkasan versi terkini sebelum memfinalisasi.
          Setelah <strong>Finalize</strong>, unduhan PDF terpisah siap dan riset kontak publik otomatis berjalan.
          Tanggal kirim tetap <strong>—</strong> sampai Anda mengonfirmasi <strong>Mark as Applied</strong>.
        </div>

        <div className="section-box">
          <div className="section-box-header">
            <span className="section-box-title">Dokumen yang akan difinalisasi</span>
          </div>
          <div className="section-box-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid var(--border-light)', paddingBottom: 10 }}>
              <div>
                <div style={{ fontWeight: 600 }}>CV · v{latestCvRec?.version_num ?? '—'}</div>
                <div style={{ fontSize: 12, color: 'var(--ink-muted)' }}>
                  {latestCvRec?.content.experience.length ?? 0} pengalaman ·{' '}
                  {latestCvRec?.content.projects.length ?? 0} proyek ·{' '}
                  {latestCvRec?.content.skills.length ?? 0} kelompok skill
                </div>
              </div>
              <button
                type="button"
                className="btn-secondary btn-sm"
                onClick={() => triggerDownload(api.cvPdfUrl(app.id, latestCvRec?.version_num))}
              >
                <Download size={13} /> Download CV PDF
              </button>
            </div>

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: latestLetterRec ? '1px solid var(--border-light)' : 'none', paddingBottom: latestLetterRec ? 10 : 0 }}>
              <div>
                <div style={{ fontWeight: 600 }}>Portfolio · v{latestPortRec?.version_num ?? '—'}</div>
                <div style={{ fontSize: 12, color: 'var(--ink-muted)' }}>
                  {latestPortRec?.content.slideOrder?.length ?? 13} slide dalam urutan
                </div>
              </div>
              <button
                type="button"
                className="btn-secondary btn-sm"
                onClick={() => triggerDownload(api.portfolioPdfUrl(app.id, latestPortRec?.version_num))}
              >
                <Download size={13} /> Download Portfolio PDF
              </button>
            </div>

            {latestLetterRec && (
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <div>
                  <div style={{ fontWeight: 600 }}>Motivation Letter · v{latestLetterRec.version_num}</div>
                  <div style={{ fontSize: 12, color: 'var(--ink-muted)' }}>
                    {latestLetterRec.content.subject || 'Tanpa subjek'}
                  </div>
                </div>
                <span style={{ fontSize: 12, color: 'var(--green)' }}>Tersimpan</span>
              </div>
            )}
          </div>
        </div>

        {(cvDirty || portDirty) && (
          <div className="banner banner-warning">
            Ada perubahan manual yang belum disimpan. Klik Finalize akan menyimpan perubahan tersebut sebelum memfinalisasi.
          </div>
        )}

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
          <button type="button" className="btn-secondary" onClick={() => setShowFinalReview(false)}>
            <ArrowLeft size={14} /> Kembali Edit
          </button>
          <button
            type="button"
            className="btn-primary"
            disabled={busy || isRunning}
            onClick={handleFinalize}
          >
            <CheckCircle2 size={14} /> {busy ? 'Memfinalisasi…' : 'Finalize'}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {/* Action Header: Direct PDF Download + Workflow Actions */}
      <div
        className="section-box"
        style={{ background: 'var(--bg-subtle)' }}
      >
        <div
          className="section-box-body"
          style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
        >
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', justifyContent: 'space-between' }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              <button
                type="button"
                className="btn-secondary btn-sm"
                disabled={!viewedCvRec}
                onClick={() => triggerDownload(api.cvPdfUrl(app.id, viewedCvRec?.version_num))}
              >
                <Download size={13} /> Download CV PDF
              </button>
              <button
                type="button"
                className="btn-secondary btn-sm"
                disabled={!viewedPortRec}
                onClick={() => triggerDownload(api.portfolioPdfUrl(app.id, viewedPortRec?.version_num))}
              >
                <Download size={13} /> Download Portfolio PDF
              </button>
            </div>

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              {app.stage === 'review' && (
                <button
                  type="button"
                  className="btn-primary btn-sm"
                  disabled={isRunning}
                  onClick={() => setShowFinalReview(true)}
                >
                  Next <ArrowRight size={13} />
                </button>
              )}
              {(app.stage === 'ready' || app.stage === 'review') && (
                <button
                  type="button"
                  className={app.stage === 'ready' ? 'btn-primary btn-sm' : 'btn-secondary btn-sm'}
                  disabled={busy || isRunning || app.stage === 'review'}
                  title={app.stage === 'review' ? 'Klik Next → Finalize terlebih dahulu' : undefined}
                  onClick={() => {
                    setAppliedDate(todayInputValue());
                    setShowMarkApplied(true);
                  }}
                >
                  <Check size={13} /> Mark as Applied
                </button>
              )}
            </div>
          </div>

          {app.applied_at && (
            <div style={{ fontSize: 12, color: 'var(--green)' }}>
              Terkirim {app.applied_at}
              {app.applied_cv_version != null && ` · CV v${app.applied_cv_version}`}
              {app.applied_portfolio_version != null && ` · Portfolio v${app.applied_portfolio_version}`}
            </div>
          )}

          {showMarkApplied && (
            <div
              style={{
                borderTop: '1px solid var(--border-grid)',
                paddingTop: 10,
                display: 'flex',
                alignItems: 'flex-end',
                gap: 10,
                flexWrap: 'wrap',
              }}
            >
              <div>
                <label className="field-label">Konfirmasi Tanggal Kirim</label>
                <input
                  type="date"
                  className="field-input"
                  style={{ width: 170 }}
                  value={appliedDate}
                  onChange={(e) => setAppliedDate(e.target.value)}
                />
              </div>
              <button type="button" className="btn-primary btn-sm" disabled={busy} onClick={handleConfirmApplied}>
                Konfirmasi Terkirim
              </button>
              <button type="button" className="btn-ghost btn-sm" onClick={() => setShowMarkApplied(false)}>
                Batal
              </button>
              <span style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>
                Mencatat CV v{latestCvRec?.version_num} &amp; Portfolio v{latestPortRec?.version_num} yang dikirim.
              </span>
            </div>
          )}
        </div>
      </div>

      {/* Document Switcher + Version Selector + Save */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
        <div className="seg-toggle" role="tablist" aria-label="Pilih dokumen">
          <button
            type="button"
            role="tab"
            aria-selected={activeDoc === 'cv'}
            className={activeDoc === 'cv' ? 'is-active' : ''}
            onClick={() => setActiveDoc('cv')}
          >
            CV{cvDirty ? ' *' : ''}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeDoc === 'portfolio'}
            className={activeDoc === 'portfolio' ? 'is-active' : ''}
            onClick={() => setActiveDoc('portfolio')}
          >
            Portfolio{portDirty ? ' *' : ''}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeDoc === 'motivation_letter'}
            className={activeDoc === 'motivation_letter' ? 'is-active' : ''}
            onClick={() => setActiveDoc('motivation_letter')}
          >
            Motivation Letter{letterDirty ? ' *' : ''}
          </button>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {activeDoc === 'cv' && documents.cv.length > 0 && (
            <select
              className="field-select"
              style={{ width: 145, padding: '5px 8px', fontSize: 12 }}
              value={viewedCvRec?.version_num ?? ''}
              aria-label="Versi CV"
              onChange={(e) => {
                setCvDirty(false);
                setSelectedCvVer(Number(e.target.value));
              }}
            >
              {[...documents.cv].reverse().map((v) => (
                <option key={v.id} value={v.version_num}>
                  v{v.version_num} · {v.is_final ? 'Final' : v.created_by === 'manual_edit' ? 'Edit' : v.created_by === 'ai_revision' ? 'Revisi' : 'Awal'}
                </option>
              ))}
            </select>
          )}
          {activeDoc === 'portfolio' && documents.portfolio.length > 0 && (
            <select
              className="field-select"
              style={{ width: 145, padding: '5px 8px', fontSize: 12 }}
              value={viewedPortRec?.version_num ?? ''}
              aria-label="Versi Portfolio"
              onChange={(e) => {
                setPortDirty(false);
                setSelectedPortVer(Number(e.target.value));
              }}
            >
              {[...documents.portfolio].reverse().map((v) => (
                <option key={v.id} value={v.version_num}>
                  v{v.version_num} · {v.is_final ? 'Final' : v.created_by === 'manual_edit' ? 'Edit' : v.created_by === 'ai_revision' ? 'Revisi' : 'Awal'}
                </option>
              ))}
            </select>
          )}

          {((activeDoc === 'cv' && cvDraft) ||
            (activeDoc === 'portfolio' && portDraft) ||
            (activeDoc === 'motivation_letter' && letterDraft)) && (
            <button
              type="button"
              className="btn-secondary btn-sm"
              disabled={
                busy ||
                (activeDoc === 'cv' && !cvDirty) ||
                (activeDoc === 'portfolio' && !portDirty) ||
                (activeDoc === 'motivation_letter' && !letterDirty)
              }
              onClick={handleSaveCurrent}
            >
              <Save size={13} /> Save
            </button>
          )}
        </div>
      </div>

      {/* Iterate Panel (Selective AI Feedback) */}
      <div className="section-box">
        <div className="section-box-header">
          <span className="section-box-title">Review &amp; Iterate (Opsional)</span>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <button
              type="button"
              className="btn-secondary btn-sm"
              disabled={busy || isRunning}
              onClick={handleIterate}
            >
              <Sparkles size={13} /> {latestRun ? 'Iterate ulang' : 'Iterate'}
            </button>
            <button
              type="button"
              className="btn-primary btn-sm"
              disabled={busy || isRunning || selectedFeedbackIds.length === 0}
              onClick={handleApplySelected}
            >
              Apply Selected{selectedFeedbackIds.length > 0 ? ` (${selectedFeedbackIds.length})` : ''}
            </button>
          </div>
        </div>
        <div className="section-box-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <AiOverridePicker
            label="Ganti CLI / Model khusus Iterate"
            defaultConfig={defaultIterateConfig}
            discovery={discovery}
            value={iterateOverride}
            onChange={setIterateOverride}
            compact
          />

          {!latestRun ? (
            <p style={{ margin: 0, fontSize: 12.5, color: 'var(--ink-muted)' }}>
              Iterate menjalankan sesi AI baru tanpa riwayat penulis untuk membandingkan kecocokan dengan
              lowongan dan akurasi terhadap master. Anda boleh melewati langkah ini dan langsung klik{' '}
              <strong>Next</strong>.
            </p>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ fontSize: 11.5, color: 'var(--ink-muted)' }} className="font-mono-meta">
                {latestRun.cli} · {latestRun.model} · {formatDateTime(latestRun.created_at)}
              </div>

              {latestRun.strengths.length > 0 && (
                <div>
                  <div className="field-label">Kekuatan</div>
                  <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12.5, color: 'var(--ink-secondary)' }}>
                    {latestRun.strengths.map((s, i) => (
                      <li key={i}>{s}</li>
                    ))}
                  </ul>
                </div>
              )}

              <div>
                <div className="field-label">
                  Usulan Perubahan ({latestRun.items.length}) — centang yang ingin diterapkan
                </div>
                {latestRun.items.length === 0 ? (
                  <p style={{ margin: 0, fontSize: 12.5, color: 'var(--ink-muted)' }}>
                    Tidak ada saran tambahan.
                  </p>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', border: '1px solid var(--border-grid)' }}>
                    {latestRun.items.map((item, idx) => (
                      <label
                        key={item.id}
                        style={{
                          display: 'flex',
                          alignItems: 'flex-start',
                          gap: 10,
                          padding: '10px 12px',
                          borderBottom:
                            idx < latestRun.items.length - 1 ? '1px solid var(--border-light)' : 'none',
                          background: item.applied
                            ? 'var(--green-bg)'
                            : item.selected
                            ? 'var(--blue-bg)'
                            : 'var(--bg)',
                          cursor: item.applied ? 'default' : 'pointer',
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={item.selected || item.applied}
                          disabled={item.applied || isRunning}
                          onChange={(e) => handleToggleItem(item.id, e.target.checked)}
                          style={{ marginTop: 3, width: 15, height: 15, accentColor: 'var(--ink)' }}
                        />
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 3 }}>
                            <strong style={{ fontSize: 12, textTransform: 'uppercase' }}>
                              {item.document}
                            </strong>
                            <span style={{ fontSize: 12, color: 'var(--ink-muted)' }}>· {item.section}</span>
                            {item.applied && (
                              <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--green)' }}>
                                Diterapkan
                              </span>
                            )}
                          </div>
                          <div style={{ fontSize: 12.5, color: 'var(--ink-secondary)', marginBottom: 4 }}>
                            {item.reason}
                          </div>
                          <div
                            style={{
                              fontSize: 12.5,
                              color: 'var(--ink)',
                              background: 'var(--bg-subtle)',
                              border: '1px solid var(--border-light)',
                              padding: '6px 8px',
                            }}
                          >
                            {item.proposal}
                          </div>
                        </div>
                      </label>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Structured Text Editors (NO iframe preview) */}
      {activeDoc === 'cv' && cvDraft && (
        <CvEditor
          value={cvDraft}
          disabled={isRunning}
          onChange={(next) => {
            setCvDraft(next);
            setCvDirty(true);
          }}
        />
      )}

      {activeDoc === 'portfolio' && portDraft && (
        <PortfolioEditor
          value={portDraft}
          mode="overrides"
          disabled={isRunning}
          onChange={(next) => {
            setPortDraft(next as PortfolioOverrides);
            setPortDirty(true);
          }}
        />
      )}

      {activeDoc === 'motivation_letter' && (
        <>
          {letterDraft ? (
            <MotivationLetterEditor
              value={letterDraft}
              disabled={isRunning}
              onChange={(next) => {
                setLetterDraft(next);
                setLetterDirty(true);
              }}
            />
          ) : (
            <div className="section-box">
              <div className="section-box-body" style={{ padding: 24, display: 'flex', flexDirection: 'column', gap: 10, alignItems: 'flex-start' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600 }}>
                  <FileText size={16} /> Motivation Letter tidak dibuat otomatis
                </div>
                <p style={{ margin: 0, fontSize: 13, color: 'var(--ink-secondary)' }}>
                  Buat Motivation Letter hanya jika lowongan ini memintanya. Dokumen akan menggunakan data terverifikasi dari Master CV &amp; Fact Bank.
                </p>
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={busy || isRunning}
                  onClick={handleGenerateLetter}
                >
                  Generate Motivation Letter
                </button>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
