import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Briefcase,
  Check,
  CheckCircle2,
  FileText,
  Globe,
  Info,
  Link2,
  RefreshCw,
  Save,
  Settings,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import type {
  AiDiscoveryResult,
  AiStageConfig,
  AppSettings,
  ChatGptImportResult,
  FullPortfolioData,
  MasterOnboardingState,
  MasterSynthesisResult,
  OnboardingSource,
  OnboardingSourceType,
  TailoredCv,
} from '@shared/types';
import {
  formatModelOptionLabel,
  formatProviderLabel,
} from '../../lib/aiProviders';
import { api } from '../../lib/api';
import { CvEditor } from '../editors/CvEditor';
import { PortfolioEditor } from '../editors/PortfolioEditor';
import { RemoteJobBanner } from '../companion/RemoteJobBanner';
import { ChatGptSyncPanel } from './ChatGptSyncPanel';

export interface OnboardingWizardProps {
  state: MasterOnboardingState;
  settings: AppSettings | null;
  discovery: AiDiscoveryResult | null;
  onStateChange: (next: MasterOnboardingState) => void;
  onOpenSettings: () => void;
  onOpenCompanion?: () => void;
  onOpenJobs?: () => void;
  onNotify: (message: string, kind?: 'info' | 'success' | 'error') => void;
}

type WizardStep = 'sources' | 'review' | 'confirm';
type ReviewMode = 'chatgpt' | 'app';
type EditorSubTab = 'cv' | 'portfolio' | 'fact_bank';

const SOURCE_TYPE_META: Record<
  OnboardingSourceType,
  { label: string; accept: string }
> = {
  cv: {
    label: 'CV',
    accept: '.pdf,.docx,.txt,.md,.json,image/*',
  },
  portfolio: {
    label: 'Portfolio',
    accept: '.pdf,.docx,.txt,.md,.json,image/*',
  },
  linkedin: {
    label: 'LinkedIn',
    accept: '.pdf,.docx,.txt,.md,image/*',
  },
  other: {
    label: 'Lainnya',
    accept: '.pdf,.docx,.txt,.md,.json,image/*',
  },
};

function createEmptyDraft(): MasterSynthesisResult {
  return {
    master_cv: {
      name: '',
      location: '',
      email: '',
      phone: '',
      website: '',
      social_networks: [],
      language: 'en',
      summary: ['Ringkasan singkat profil dan pengalaman utama.'],
      education: [],
      experience: [],
      projects: [],
      leadership: [],
      skills: [],
      pdf_title: 'Master CV',
    },
    master_fact_bank:
      '# Fact Bank\n\nTambahkan fakta terverifikasi tentang pengalaman, proyek, metrik, dan keterampilan Anda di sini.\n',
    master_portfolio: {
      meta: {
        edition: 'Master',
        roleSummary: '',
        positioning: '',
        status: '',
        currentRole: '',
      },
      slideOrder: ['cover', 'profile', 'closing'],
      slides: {
        cover: {},
        profile: {},
        closing: {},
      },
    },
    conflicts: [],
    missing_info: [],
  };
}

function formatAiChoice(settings: AppSettings | null, discovery: AiDiscoveryResult | null): AiStageConfig | null {
  const cfg = settings?.ai_stages.master_synthesis ?? settings?.ai_stages.write_docs;
  if (cfg) return cfg;
  const fallback = discovery?.defaults.master_synthesis ?? discovery?.defaults.write_docs;
  return fallback ?? null;
}

function SourceListItem({
  source,
  deleting,
  onDelete,
}: {
  source: OnboardingSource;
  deleting: boolean;
  onDelete: (id: string) => void;
}) {
  const meta = SOURCE_TYPE_META[source.source_type];
  const kindLabel =
    source.input_kind === 'url'
      ? 'URL'
      : source.input_kind === 'text'
      ? 'Teks'
      : source.input_kind === 'image'
      ? 'Gambar'
      : 'File';

  return (
    <div className="onboarding-source-item">
      <div className="onboarding-source-item-main">
        <div className="onboarding-source-badges">
          <span className={`onboarding-type-badge is-${source.source_type}`}>{meta.label}</span>
          <span className="onboarding-kind-badge font-mono-meta">{kindLabel}</span>
          <span className={`onboarding-status-pill ${source.parsed_ok ? 'is-ok' : 'is-warn'}`}>
            {source.parsed_ok ? (
              <>
                <Check size={11} /> Terbaca
              </>
            ) : (
              <>
                <AlertTriangle size={11} /> Perlu perhatian
              </>
            )}
          </span>
        </div>
        <div className="onboarding-source-label">{source.label}</div>
        {source.source_url && (
          <div className="onboarding-source-meta font-mono-meta">{source.source_url}</div>
        )}
        {source.warning && (
          <div className="banner banner-warning onboarding-source-warning">
            {source.warning}
          </div>
        )}
      </div>
      <button
        type="button"
        className="btn-ghost btn-sm"
        aria-label={`Hapus sumber ${source.label}`}
        disabled={deleting}
        onClick={() => onDelete(source.id)}
      >
        <Trash2 size={14} />
      </button>
    </div>
  );
}

export function OnboardingWizard({
  state,
  settings,
  discovery,
  onStateChange,
  onOpenSettings,
  onOpenCompanion,
  onOpenJobs,
  onNotify,
}: OnboardingWizardProps) {
  const [step, setStep] = useState<WizardStep>(() =>
    state.status === 'reviewing' && state.draft && !state.error_message ? 'review' : 'sources'
  );
  const [reviewMode, setReviewMode] = useState<ReviewMode>('chatgpt');
  const [editorSubTab, setEditorSubTab] = useState<EditorSubTab>('cv');

  // Local source upload/input state
  const [busySource, setBusySource] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const [cvText, setCvText] = useState('');
  const [cvPasteOpen, setCvPasteOpen] = useState(false);
  const cvFileRef = useRef<HTMLInputElement | null>(null);

  const [portfolioUrl, setPortfolioUrl] = useState('');
  const [portfolioText, setPortfolioText] = useState('');
  const [portfolioPasteOpen, setPortfolioPasteOpen] = useState(false);
  const portfolioFileRef = useRef<HTMLInputElement | null>(null);

  const [linkedinUrl, setLinkedinUrl] = useState('');
  const [linkedinText, setLinkedinText] = useState('');
  const [linkedinPasteOpen, setLinkedinPasteOpen] = useState(false);
  const linkedinFileRef = useRef<HTMLInputElement | null>(null);

  // Generation / transition states
  const [generating, setGenerating] = useState(false);
  const [creatingTemplate, setCreatingTemplate] = useState(false);
  const [savingDraft, setSavingDraft] = useState(false);
  const [finalizing, setFinalizing] = useState(false);
  const [skipping, setSkipping] = useState(false);

  // Draft editing state (mirrors state.draft)
  const [cvDraft, setCvDraft] = useState<TailoredCv | null>(state.draft?.master_cv ?? null);
  const [portfolioDraft, setPortfolioDraft] = useState<FullPortfolioData | null>(
    state.draft?.master_portfolio ?? null
  );
  const [factBankDraft, setFactBankDraft] = useState<string>(state.draft?.master_fact_bank ?? '');
  const [draftDirty, setDraftDirty] = useState(false);

  const prevStatusRef = useRef(state.status);
  const prevUpdatedRef = useRef(state.updated_at);

  useEffect(() => {
    const wasDrafting = prevStatusRef.current === 'drafting';
    const transitionedToReview =
      wasDrafting && state.status === 'reviewing' && state.draft && !state.error_message;
    const failedDrafting =
      wasDrafting && state.status !== 'drafting' && Boolean(state.error_message);
    prevStatusRef.current = state.status;
    if (transitionedToReview) {
      setStep('review');
      onNotify('Draft Master selesai disusun! Silakan review & sesuaikan.', 'success');
    } else if (failedDrafting && state.error_message) {
      onNotify(`Gagal menyusun draft Master: ${state.error_message}`, 'error');
    }
  }, [state.status, state.draft, state.error_message, onNotify]);

  useEffect(() => {
    if (state.draft && (!draftDirty || prevUpdatedRef.current !== state.updated_at)) {
      if (!draftDirty) {
        setCvDraft(structuredClone(state.draft.master_cv));
        setPortfolioDraft(structuredClone(state.draft.master_portfolio));
        setFactBankDraft(state.draft.master_fact_bank);
      }
      prevUpdatedRef.current = state.updated_at;
    }
  }, [state.draft, state.updated_at, draftDirty]);

  const activeAiConfig = formatAiChoice(settings, discovery);
  const activeCliInfo = activeAiConfig
    ? discovery?.clis.find((c) => c.cli === activeAiConfig.cli)
    : undefined;
  const activeModelInfo = activeCliInfo?.models.find(
    (m) => m.id === activeAiConfig?.model || m.label === activeAiConfig?.model
  );
  const hasAnyProviderReady = discovery?.clis.some((c) => c.installed) ?? false;

  const isDrafting =
    state.status === 'drafting' || state.status === 'waiting_agent' || generating;

  const handleUploadFile = async (sourceType: OnboardingSourceType, file: File | undefined) => {
    if (!file) return;
    setBusySource(sourceType);
    try {
      const res = await api.addOnboardingFileSource({
        source_type: sourceType,
        file,
        label: file.name,
      });
      onStateChange(res.state);
      onNotify(`${SOURCE_TYPE_META[sourceType].label} "${file.name}" ditambahkan.`, 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Gagal mengunggah file sumber.', 'error');
    } finally {
      setBusySource(null);
    }
  };

  const handleAddTextOrUrl = async (
    sourceType: OnboardingSourceType,
    inputKind: 'url' | 'text',
    value: string,
    clearFn: () => void,
    label?: string
  ) => {
    const trimmed = value.trim();
    if (!trimmed) return;
    setBusySource(sourceType);
    try {
      const res = await api.addOnboardingTextSource({
        source_type: sourceType,
        input_kind: inputKind,
        label:
          label ||
          (inputKind === 'url'
            ? trimmed
            : `${SOURCE_TYPE_META[sourceType].label} (teks)`),
        ...(inputKind === 'url' ? { url: trimmed } : { text: trimmed }),
      });
      onStateChange(res.state);
      clearFn();
      onNotify(`${SOURCE_TYPE_META[sourceType].label} ditambahkan.`, 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Gagal menambahkan sumber.', 'error');
    } finally {
      setBusySource(null);
    }
  };

  const handleDeleteSource = async (sourceId: string) => {
    setDeletingId(sourceId);
    try {
      const res = await api.deleteOnboardingSource(sourceId);
      onStateChange(res.state);
      onNotify('Sumber dihapus.', 'info');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Gagal menghapus sumber.', 'error');
    } finally {
      setDeletingId(null);
    }
  };

  const handleGenerateDraft = async () => {
    setGenerating(true);
    try {
      const res = await api.generateOnboardingDraft(activeAiConfig ?? undefined);
      onStateChange(res.state);
      if (res.state.status === 'reviewing' && res.state.draft && !res.state.error_message) {
        setStep('review');
      } else if (res.state.error_message && res.state.status !== 'drafting') {
        onNotify(`Gagal menyusun draft Master: ${res.state.error_message}`, 'error');
      } else {
        onNotify('Menyusun draft Master dari sumber Anda…', 'info');
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Gagal memulai penyusunan draft.', 'error');
    } finally {
      setGenerating(false);
    }
  };

  const handleStartFromEmptyTemplate = async () => {
    if (state.draft) {
      setReviewMode('chatgpt');
      setStep('review');
      return;
    }
    setCreatingTemplate(true);
    try {
      const empty = createEmptyDraft();
      const res = await api.saveOnboardingDraft(empty);
      onStateChange(res.state);
      setCvDraft(structuredClone(empty.master_cv));
      setPortfolioDraft(structuredClone(empty.master_portfolio));
      setFactBankDraft(empty.master_fact_bank);
      setDraftDirty(false);
      setReviewMode('chatgpt');
      setStep('review');
      onNotify('Template kosong siap. Edit di ChatGPT atau langsung di aplikasi.', 'info');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Gagal membuat template awal.', 'error');
    } finally {
      setCreatingTemplate(false);
    }
  };

  const handleSaveDraft = async (): Promise<boolean> => {
    if (!cvDraft || !portfolioDraft) return false;
    setSavingDraft(true);
    try {
      const res = await api.saveOnboardingDraft({
        master_cv: cvDraft,
        master_fact_bank: factBankDraft,
        master_portfolio: portfolioDraft,
        conflicts: state.draft?.conflicts ?? [],
        missing_info: state.draft?.missing_info ?? [],
      });
      onStateChange(res.state);
      setDraftDirty(false);
      onNotify('Draft Master disimpan.', 'success');
      return true;
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Gagal menyimpan draft.', 'error');
      return false;
    } finally {
      setSavingDraft(false);
    }
  };

  const handleChatGptApplied = async (applied: ChatGptImportResult) => {
    if (applied.bundle) {
      setCvDraft(structuredClone(applied.bundle.master_cv));
      setPortfolioDraft(structuredClone(applied.bundle.master_portfolio));
      setFactBankDraft(applied.bundle.master_fact_bank);
      setDraftDirty(false);
    }
    try {
      const fresh = await api.getOnboarding();
      onStateChange(fresh);
    } catch {
      // ignore refresh failure; local draft state already synced
    }
  };

  const handleFinalize = async () => {
    setFinalizing(true);
    try {
      const bundle =
        cvDraft && portfolioDraft
          ? {
              schema_version: 1 as const,
              master_cv: cvDraft,
              master_fact_bank: factBankDraft,
              master_portfolio: portfolioDraft,
            }
          : undefined;
      const res = await api.finalizeOnboarding(bundle);
      onStateChange(res.state);
      onNotify('Master dokumen siap! Selamat berburu pekerjaan.', 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Gagal menyimpan Master.', 'error');
    } finally {
      setFinalizing(false);
    }
  };

  const handleSkip = async () => {
    setSkipping(true);
    try {
      const res = await api.skipOnboarding();
      onStateChange(res.state);
      onNotify('Onboarding dilewati. Anda bisa edit Master kapan saja di Settings.', 'info');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Gagal melewati onboarding.', 'error');
    } finally {
      setSkipping(false);
    }
  };

  const currentCv = cvDraft ?? state.draft?.master_cv ?? null;
  const currentPortfolio = portfolioDraft ?? state.draft?.master_portfolio ?? null;
  const currentFactBank = cvDraft ? factBankDraft : (state.draft?.master_fact_bank ?? '');
  const conflicts = state.draft?.conflicts ?? [];
  const missingInfo = state.draft?.missing_info ?? [];

  const stepIndex = step === 'sources' ? 0 : step === 'review' ? 1 : 2;
  const hasDraft = Boolean(state.draft || (cvDraft && portfolioDraft));

  return (
    <div className="onboarding-shell">
      <header className="topbar">
        <div className="topbar-brand">
          <span className="topbar-mark" aria-hidden="true" />
          <h1 className="topbar-title">Job Hunting</h1>
          <span className="onboarding-header-pill font-mono-meta">Setup Master</span>
        </div>
        <div className="topbar-actions">
          {onOpenJobs && (
            <button
              type="button"
              className="btn-secondary btn-sm"
              onClick={onOpenJobs}
            >
              <ArrowLeft size={14} /> Daftar Lowongan
            </button>
          )}
          <button
            type="button"
            className="btn-ghost btn-sm"
            disabled={skipping}
            onClick={handleSkip}
          >
            Lewati &amp; edit manual nanti
          </button>
          <button type="button" className="btn-secondary" onClick={onOpenSettings}>
            <Settings size={16} /> <span>Settings</span>
          </button>
        </div>
      </header>

      <main className="onboarding-main">
        <div className="onboarding-container">
          {/* Stepper */}
          <nav className="onboarding-stepper" aria-label="Langkah onboarding">
            {(
              [
                { key: 'sources', num: '1', label: 'Sumber Data' },
                { key: 'review', num: '2', label: 'Review & Edit' },
                { key: 'confirm', num: '3', label: 'Konfirmasi' },
              ] as { key: WizardStep; num: string; label: string }[]
            ).map((item, idx) => {
              const isActive = step === item.key;
              const isDone = idx < stepIndex;
              const canJump = item.key === 'sources' || hasDraft;
              return (
                <button
                  key={item.key}
                  type="button"
                  disabled={!canJump}
                  className={`onboarding-step ${isActive ? 'is-active' : ''} ${isDone ? 'is-done' : ''}`}
                  onClick={() => canJump && setStep(item.key)}
                >
                  <span className="onboarding-step-num font-mono-meta">
                    {isDone ? <Check size={12} strokeWidth={3} /> : item.num}
                  </span>
                  <span className="onboarding-step-label">{item.label}</span>
                </button>
              );
            })}
          </nav>

          {/* STEP 1 — SOURCES */}
          {step === 'sources' && (
            <div className="onboarding-stage">
              <div className="onboarding-hero">
                <h2 className="font-display">Bangun Master CV &amp; Portfolio Anda</h2>
                <p>
                  Unggah CV, tautkan portfolio, atau masukkan profil LinkedIn. Aplikasi akan
                  menggabungkannya menjadi draft Master CV, Fact Bank, dan Portfolio — atau Anda
                  bisa langsung mulai dari template kosong &amp; mengedit lewat ChatGPT.
                </p>
              </div>

              {state.status === 'drafting' && (
                <div className="banner banner-info onboarding-live-banner" role="status">
                  <span className="dot-live" />
                  <span>
                    <strong>Sedang menyusun draft Master…</strong>{' '}
                    {state.activity_text || 'Membaca sumber dan mengekstrak fakta.'}
                  </span>
                </div>
              )}

              {state.status === 'waiting_agent' && (
                <RemoteJobBanner
                  deviceName={state.active_device_name}
                  activityText={state.activity_text}
                  queuedAt={state.queued_at}
                  onOpenCompanion={() => (onOpenCompanion ? onOpenCompanion() : onOpenSettings())}
                  onCancel={async () => {
                    try {
                      const res = await api.cancelOnboardingJob();
                      onStateChange(res.state);
                      onNotify('Antrean sintesis dibatalkan.', 'info');
                    } catch (err) {
                      onNotify(
                        err instanceof Error ? err.message : 'Gagal membatalkan antrean.',
                        'error'
                      );
                    }
                  }}
                />
              )}

              {state.error_message &&
                state.status !== 'drafting' &&
                state.status !== 'waiting_agent' && (
                <div className="banner banner-error onboarding-error-banner" role="alert">
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 700 }}>
                    <AlertTriangle size={15} /> Gagal menyusun draft Master
                  </div>
                  <div>{state.error_message}</div>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 4 }}>
                    <button
                      type="button"
                      className="btn-primary btn-sm"
                      disabled={state.sources.length === 0 || isDrafting}
                      onClick={handleGenerateDraft}
                    >
                      <RefreshCw size={13} /> Coba Lagi
                    </button>
                    <button
                      type="button"
                      className="btn-secondary btn-sm"
                      onClick={onOpenSettings}
                    >
                      <Settings size={13} /> Atur AI / API Key
                    </button>
                  </div>
                </div>
              )}

              {/* 3 Source Cards */}
              <div className="onboarding-source-grid">
                {/* CV Card */}
                <section className="section-box onboarding-card">
                  <div className="section-box-header">
                    <span className="section-box-title">
                      <FileText size={13} style={{ display: 'inline', verticalAlign: '-2px', marginRight: 6 }} />
                      CV
                    </span>
                    <span className="font-mono-meta" style={{ fontSize: 10.5, color: 'var(--ink-muted)' }}>
                      Rekomendasi
                    </span>
                  </div>
                  <div className="section-box-body onboarding-card-body">
                    <p className="onboarding-card-desc">
                      Upload file <code>.pdf</code>, <code>.docx</code>, <code>.txt</code>,{' '}
                      <code>.md</code>, <code>.json</code>, atau gambar scan CV.
                    </p>
                    <input
                      ref={cvFileRef}
                      type="file"
                      accept={SOURCE_TYPE_META.cv.accept}
                      style={{ display: 'none' }}
                      onChange={(e) => {
                        void handleUploadFile('cv', e.target.files?.[0]);
                        e.target.value = '';
                      }}
                    />
                    <button
                      type="button"
                      className="btn-secondary"
                      disabled={busySource === 'cv'}
                      onClick={() => cvFileRef.current?.click()}
                    >
                      <Upload size={14} />
                      {busySource === 'cv' ? 'Mengunggah…' : 'Upload File CV'}
                    </button>

                    <button
                      type="button"
                      className="btn-ghost btn-sm"
                      style={{ alignSelf: 'flex-start' }}
                      onClick={() => setCvPasteOpen((v) => !v)}
                    >
                      {cvPasteOpen ? 'Tutup kotak paste teks' : 'Atau paste teks CV'}
                    </button>

                    {cvPasteOpen && (
                      <div className="onboarding-inline-form">
                        <textarea
                          className="field-textarea"
                          rows={5}
                          placeholder="Tempel isi teks CV Anda di sini…"
                          value={cvText}
                          onChange={(e) => setCvText(e.target.value)}
                        />
                        <button
                          type="button"
                          className="btn-secondary btn-sm"
                          disabled={!cvText.trim() || busySource === 'cv'}
                          onClick={() =>
                            handleAddTextOrUrl('cv', 'text', cvText, () => {
                              setCvText('');
                              setCvPasteOpen(false);
                            })
                          }
                        >
                          Tambahkan Teks CV
                        </button>
                      </div>
                    )}
                  </div>
                </section>

                {/* Portfolio Card */}
                <section className="section-box onboarding-card">
                  <div className="section-box-header">
                    <span className="section-box-title">
                      <Globe size={13} style={{ display: 'inline', verticalAlign: '-2px', marginRight: 6 }} />
                      Portfolio
                    </span>
                    <span className="font-mono-meta" style={{ fontSize: 10.5, color: 'var(--ink-muted)' }}>
                      Opsional
                    </span>
                  </div>
                  <div className="section-box-body onboarding-card-body">
                    <p className="onboarding-card-desc">
                      Masukkan URL publik portfolio, upload file (<code>.pdf</code>,{' '}
                      <code>.md</code>, <code>.json</code>, gambar), atau tulis deskripsi proyek.
                    </p>
                    <div className="onboarding-url-row">
                      <input
                        type="url"
                        className="field-input"
                        placeholder="https://portfolio-anda.com"
                        value={portfolioUrl}
                        onChange={(e) => setPortfolioUrl(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && portfolioUrl.trim()) {
                            void handleAddTextOrUrl('portfolio', 'url', portfolioUrl, () =>
                              setPortfolioUrl('')
                            );
                          }
                        }}
                      />
                      <button
                        type="button"
                        className="btn-secondary btn-sm"
                        disabled={!portfolioUrl.trim() || busySource === 'portfolio'}
                        onClick={() =>
                          handleAddTextOrUrl('portfolio', 'url', portfolioUrl, () =>
                            setPortfolioUrl('')
                          )
                        }
                      >
                        <Link2 size={13} /> Tambah
                      </button>
                    </div>
                    <input
                      ref={portfolioFileRef}
                      type="file"
                      accept={SOURCE_TYPE_META.portfolio.accept}
                      style={{ display: 'none' }}
                      onChange={(e) => {
                        void handleUploadFile('portfolio', e.target.files?.[0]);
                        e.target.value = '';
                      }}
                    />
                    <button
                      type="button"
                      className="btn-secondary"
                      disabled={busySource === 'portfolio'}
                      onClick={() => portfolioFileRef.current?.click()}
                    >
                      <Upload size={14} />
                      {busySource === 'portfolio' ? 'Mengunggah…' : 'Upload File Portfolio'}
                    </button>

                    <button
                      type="button"
                      className="btn-ghost btn-sm"
                      style={{ alignSelf: 'flex-start' }}
                      onClick={() => setPortfolioPasteOpen((v) => !v)}
                    >
                      {portfolioPasteOpen ? 'Tutup deskripsi manual' : 'Atau paste deskripsi proyek'}
                    </button>

                    {portfolioPasteOpen && (
                      <div className="onboarding-inline-form">
                        <textarea
                          className="field-textarea"
                          rows={5}
                          placeholder="Ceritakan proyek utama, peran, stack, dan hasil terukur…"
                          value={portfolioText}
                          onChange={(e) => setPortfolioText(e.target.value)}
                        />
                        <button
                          type="button"
                          className="btn-secondary btn-sm"
                          disabled={!portfolioText.trim() || busySource === 'portfolio'}
                          onClick={() =>
                            handleAddTextOrUrl('portfolio', 'text', portfolioText, () => {
                              setPortfolioText('');
                              setPortfolioPasteOpen(false);
                            })
                          }
                        >
                          Tambahkan Deskripsi
                        </button>
                      </div>
                    )}
                  </div>
                </section>

                {/* LinkedIn Card */}
                <section className="section-box onboarding-card">
                  <div className="section-box-header">
                    <span className="section-box-title">
                      <Briefcase size={13} style={{ display: 'inline', verticalAlign: '-2px', marginRight: 6 }} />
                      LinkedIn
                    </span>
                    <span className="font-mono-meta" style={{ fontSize: 10.5, color: 'var(--ink-muted)' }}>
                      Opsional
                    </span>
                  </div>
                  <div className="section-box-body onboarding-card-body">
                    <div className="banner banner-info" style={{ fontSize: 12, padding: '8px 10px' }}>
                      <strong>Tips terbaik:</strong> di LinkedIn buka{' '}
                      <em>Profile → More → Save to PDF</em>, lalu upload PDF-nya di sini.
                    </div>
                    <input
                      ref={linkedinFileRef}
                      type="file"
                      accept={SOURCE_TYPE_META.linkedin.accept}
                      style={{ display: 'none' }}
                      onChange={(e) => {
                        void handleUploadFile('linkedin', e.target.files?.[0]);
                        e.target.value = '';
                      }}
                    />
                    <button
                      type="button"
                      className="btn-secondary"
                      disabled={busySource === 'linkedin'}
                      onClick={() => linkedinFileRef.current?.click()}
                    >
                      <Upload size={14} />
                      {busySource === 'linkedin' ? 'Mengunggah…' : 'Upload PDF / Screenshot'}
                    </button>

                    <div className="onboarding-url-row">
                      <input
                        type="url"
                        className="field-input"
                        placeholder="https://linkedin.com/in/..."
                        value={linkedinUrl}
                        onChange={(e) => setLinkedinUrl(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && linkedinUrl.trim()) {
                            void handleAddTextOrUrl('linkedin', 'url', linkedinUrl, () =>
                              setLinkedinUrl('')
                            );
                          }
                        }}
                      />
                      <button
                        type="button"
                        className="btn-secondary btn-sm"
                        disabled={!linkedinUrl.trim() || busySource === 'linkedin'}
                        onClick={() =>
                          handleAddTextOrUrl('linkedin', 'url', linkedinUrl, () =>
                            setLinkedinUrl('')
                          )
                        }
                      >
                        <Link2 size={13} /> Tambah
                      </button>
                    </div>
                    <span className="onboarding-hint">
                      Catatan: URL LinkedIn bersifat best-effort karena sering dibatasi login wall.
                    </span>

                    <button
                      type="button"
                      className="btn-ghost btn-sm"
                      style={{ alignSelf: 'flex-start' }}
                      onClick={() => setLinkedinPasteOpen((v) => !v)}
                    >
                      {linkedinPasteOpen ? 'Tutup paste teks' : 'Atau paste teks profil'}
                    </button>

                    {linkedinPasteOpen && (
                      <div className="onboarding-inline-form">
                        <textarea
                          className="field-textarea"
                          rows={5}
                          placeholder="Tempel bagian About, Experience, atau Education dari LinkedIn…"
                          value={linkedinText}
                          onChange={(e) => setLinkedinText(e.target.value)}
                        />
                        <button
                          type="button"
                          className="btn-secondary btn-sm"
                          disabled={!linkedinText.trim() || busySource === 'linkedin'}
                          onClick={() =>
                            handleAddTextOrUrl('linkedin', 'text', linkedinText, () => {
                              setLinkedinText('');
                              setLinkedinPasteOpen(false);
                            })
                          }
                        >
                          Tambahkan Teks LinkedIn
                        </button>
                      </div>
                    )}
                  </div>
                </section>
              </div>

              {/* Added Sources List */}
              {state.sources.length > 0 && (
                <section className="section-box">
                  <div className="section-box-header">
                    <span className="section-box-title">
                      Sumber Ditambahkan ({state.sources.length})
                    </span>
                  </div>
                  <div className="onboarding-source-list">
                    {state.sources.map((src) => (
                      <SourceListItem
                        key={src.id}
                        source={src}
                        deleting={deletingId === src.id}
                        onDelete={handleDeleteSource}
                      />
                    ))}
                  </div>
                </section>
              )}

              {/* Actions Bar */}
              <div className="onboarding-action-bar">
                <div className="onboarding-ai-hint">
                  <Sparkles size={14} />
                  {activeAiConfig ? (
                    <span>
                      AI Sintesis:{' '}
                      <strong>{formatProviderLabel(activeAiConfig.cli)}</strong> ·{' '}
                      <span className="font-mono-meta">
                        {activeModelInfo
                          ? formatModelOptionLabel(activeModelInfo)
                          : activeAiConfig.model}
                      </span>
                    </span>
                  ) : (
                    <span>Belum ada AI provider terkonfigurasi.</span>
                  )}
                  <button
                    type="button"
                    className="btn-ghost btn-sm"
                    onClick={onOpenSettings}
                  >
                    Ubah di Settings
                  </button>
                </div>

                <div className="onboarding-action-buttons">
                  <button
                    type="button"
                    className="btn-secondary"
                    disabled={creatingTemplate || isDrafting}
                    onClick={handleStartFromEmptyTemplate}
                  >
                    {creatingTemplate
                      ? 'Menyiapkan…'
                      : 'Mulai dari template kosong / Edit di ChatGPT'}
                  </button>
                  <button
                    type="button"
                    className="btn-primary"
                    disabled={state.sources.length === 0 || isDrafting}
                    onClick={handleGenerateDraft}
                  >
                    {isDrafting ? (
                      <RefreshCw size={14} className="animate-spin-slow" />
                    ) : (
                      <Sparkles size={14} />
                    )}
                    {isDrafting ? 'Menyusun Draft…' : 'Buat Draft Master'}
                  </button>
                </div>
              </div>

              {!hasAnyProviderReady && (
                <div className="banner banner-warning" style={{ fontSize: 12.5 }}>
                  <strong>Tidak ada AI API key / CLI lokal aktif?</strong> Anda tetap bisa memakai
                  tombol <strong>Mulai dari template kosong / Edit di ChatGPT</strong> di atas,
                  lalu menyempurnakan Master lewat ChatGPT tanpa biaya API.
                </div>
              )}
            </div>
          )}

          {/* STEP 2 — REVIEW & EDIT */}
          {step === 'review' && (
            <div className="onboarding-stage">
              <div className="onboarding-hero">
                <h2 className="font-display">Review &amp; Edit Draft Master</h2>
                <p>
                  Rapikan bersama ChatGPT (rekomendasi, cepat &amp; fleksibel) atau edit langsung
                  menggunakan form di bawah.
                </p>
              </div>

              {conflicts.length > 0 && (
                <div className="banner banner-warning onboarding-callout-list">
                  <div className="onboarding-callout-title">
                    <AlertTriangle size={15} />
                    Ditemukan {conflicts.length} perbedaan antar sumber (cek sebelum finalisasi)
                  </div>
                  <ul>
                    {conflicts.map((conflict, idx) => (
                      <li key={`${conflict.field}-${idx}`}>
                        <strong>{conflict.field}</strong>
                        {conflict.sources.length > 0 && (
                          <span className="font-mono-meta"> ({conflict.sources.join(', ')})</span>
                        )}
                        : {conflict.detail}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {missingInfo.length > 0 && (
                <div className="banner banner-info onboarding-callout-list">
                  <div className="onboarding-callout-title">
                    <Info size={15} />
                    Info yang belum lengkap ({missingInfo.length})
                  </div>
                  <ul>
                    {missingInfo.map((info, idx) => (
                      <li key={idx}>{info}</li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Mode toggle */}
              <div className="onboarding-review-toolbar">
                <div className="seg-toggle" role="tablist">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={reviewMode === 'chatgpt'}
                    className={reviewMode === 'chatgpt' ? 'is-active' : ''}
                    onClick={() => setReviewMode('chatgpt')}
                  >
                    Edit di ChatGPT
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={reviewMode === 'app'}
                    className={reviewMode === 'app' ? 'is-active' : ''}
                    onClick={() => setReviewMode('app')}
                  >
                    Edit di App
                  </button>
                </div>

                {reviewMode === 'app' && currentCv && currentPortfolio && (
                  <button
                    type="button"
                    className="btn-secondary btn-sm"
                    disabled={savingDraft || !draftDirty}
                    onClick={handleSaveDraft}
                  >
                    <Save size={13} />
                    {savingDraft ? 'Menyimpan…' : draftDirty ? 'Simpan Draft' : 'Tersimpan'}
                  </button>
                )}
              </div>

              {reviewMode === 'chatgpt' ? (
                <ChatGptSyncPanel
                  source="draft"
                  target="draft"
                  onApplied={handleChatGptApplied}
                  onNotify={onNotify}
                />
              ) : currentCv && currentPortfolio ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                  <div className="seg-toggle" role="tablist" style={{ alignSelf: 'flex-start' }}>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={editorSubTab === 'cv'}
                      className={editorSubTab === 'cv' ? 'is-active' : ''}
                      onClick={() => setEditorSubTab('cv')}
                    >
                      Master CV
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={editorSubTab === 'portfolio'}
                      className={editorSubTab === 'portfolio' ? 'is-active' : ''}
                      onClick={() => setEditorSubTab('portfolio')}
                    >
                      Master Portfolio
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={editorSubTab === 'fact_bank'}
                      className={editorSubTab === 'fact_bank' ? 'is-active' : ''}
                      onClick={() => setEditorSubTab('fact_bank')}
                    >
                      Fact Bank
                    </button>
                  </div>

                  {editorSubTab === 'cv' && (
                    <CvEditor
                      value={currentCv}
                      onChange={(next) => {
                        setCvDraft(next);
                        if (!portfolioDraft) setPortfolioDraft(structuredClone(currentPortfolio));
                        setDraftDirty(true);
                      }}
                    />
                  )}

                  {editorSubTab === 'portfolio' && (
                    <PortfolioEditor
                      value={currentPortfolio}
                      mode="master"
                      onChange={(next) => {
                        setPortfolioDraft(next as FullPortfolioData);
                        if (!cvDraft) setCvDraft(structuredClone(currentCv));
                        setDraftDirty(true);
                      }}
                    />
                  )}

                  {editorSubTab === 'fact_bank' && (
                    <div className="section-box">
                      <div className="section-box-header">
                        <span className="section-box-title">Fact Bank (master_cv.md)</span>
                      </div>
                      <div className="section-box-body">
                        <textarea
                          className="field-textarea font-mono-meta"
                          rows={18}
                          style={{ fontSize: 12 }}
                          value={currentFactBank}
                          onChange={(e) => {
                            if (!cvDraft) setCvDraft(structuredClone(currentCv));
                            if (!portfolioDraft) {
                              setPortfolioDraft(structuredClone(currentPortfolio));
                            }
                            setFactBankDraft(e.target.value);
                            setDraftDirty(true);
                          }}
                        />
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <div className="banner banner-info">
                  Belum ada draft. Kembali ke langkah Sumber Data untuk membuat draft atau mulai
                  dari template kosong.
                </div>
              )}

              <div className="onboarding-nav-footer">
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => setStep('sources')}
                >
                  <ArrowLeft size={14} /> Kembali ke Sumber
                </button>
                <button
                  type="button"
                  className="btn-primary"
                  disabled={!hasDraft || savingDraft}
                  onClick={async () => {
                    if (draftDirty) {
                      const saved = await handleSaveDraft();
                      if (!saved) return;
                    }
                    setStep('confirm');
                  }}
                >
                  Lanjut Konfirmasi <ArrowRight size={14} />
                </button>
              </div>
            </div>
          )}

          {/* STEP 3 — CONFIRM */}
          {step === 'confirm' && (
            <div className="onboarding-stage">
              <div className="onboarding-hero">
                <h2 className="font-display">Konfirmasi &amp; Mulai</h2>
                <p>
                  Periksa ringkasan Master Anda. Setelah disimpan, semua lamaran baru akan memakai
                  salinan dari Master ini (dan Anda selalu bisa mengeditnya nanti lewat Settings).
                </p>
              </div>

              {currentCv && currentPortfolio ? (
                <section className="section-box">
                  <div className="section-box-header">
                    <span className="section-box-title">Ringkasan Master Dokumen</span>
                    <span className="onboarding-status-pill is-ok">
                      <CheckCircle2 size={12} /> Siap disimpan
                    </span>
                  </div>
                  <div className="section-box-body" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                    <dl className="kv-grid">
                      <dt>Nama</dt>
                      <dd><strong>{currentCv.name || '—'}</strong></dd>
                      <dt>Email</dt>
                      <dd>{currentCv.email || '—'}</dd>
                      <dt>Lokasi</dt>
                      <dd>{currentCv.location || '—'}</dd>
                      <dt>Konflik tersisa</dt>
                      <dd>
                        {conflicts.length > 0 ? (
                          <span style={{ color: 'var(--amber)', fontWeight: 600 }}>
                            {conflicts.length} catatan konflik (tetap bisa direview nanti)
                          </span>
                        ) : (
                          <span style={{ color: 'var(--green)', fontWeight: 600 }}>Tidak ada</span>
                        )}
                      </dd>
                    </dl>

                    <div className="chatgpt-diff-grid">
                      <div className="chatgpt-diff-card">
                        <div className="chatgpt-diff-card-label">Experience</div>
                        <div className="chatgpt-diff-card-nums font-mono-meta">
                          <strong>{currentCv.experience.length}</strong>
                        </div>
                      </div>
                      <div className="chatgpt-diff-card">
                        <div className="chatgpt-diff-card-label">Projects</div>
                        <div className="chatgpt-diff-card-nums font-mono-meta">
                          <strong>{currentCv.projects.length}</strong>
                        </div>
                      </div>
                      <div className="chatgpt-diff-card">
                        <div className="chatgpt-diff-card-label">Education</div>
                        <div className="chatgpt-diff-card-nums font-mono-meta">
                          <strong>{currentCv.education.length}</strong>
                        </div>
                      </div>
                      <div className="chatgpt-diff-card">
                        <div className="chatgpt-diff-card-label">Skills</div>
                        <div className="chatgpt-diff-card-nums font-mono-meta">
                          <strong>{currentCv.skills.length}</strong>
                        </div>
                      </div>
                      <div className="chatgpt-diff-card">
                        <div className="chatgpt-diff-card-label">Portfolio Slides</div>
                        <div className="chatgpt-diff-card-nums font-mono-meta">
                          <strong>{currentPortfolio.slideOrder.length}</strong>
                        </div>
                      </div>
                      <div className="chatgpt-diff-card">
                        <div className="chatgpt-diff-card-label">Fact Bank</div>
                        <div className="chatgpt-diff-card-nums font-mono-meta">
                          <strong>{currentFactBank.length.toLocaleString('id-ID')} kar.</strong>
                        </div>
                      </div>
                    </div>
                  </div>
                </section>
              ) : (
                <div className="banner banner-warning">
                  Data draft tidak ditemukan. Silakan kembali ke langkah sebelumnya.
                </div>
              )}

              <div className="onboarding-nav-footer">
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={finalizing}
                  onClick={() => setStep('review')}
                >
                  <ArrowLeft size={14} /> Kembali ke Review
                </button>
                <button
                  type="button"
                  className="btn-primary"
                  disabled={finalizing || !currentCv || !currentPortfolio}
                  onClick={handleFinalize}
                >
                  {finalizing ? (
                    <RefreshCw size={14} className="animate-spin-slow" />
                  ) : (
                    <Check size={14} />
                  )}
                  {finalizing ? 'Menyimpan Master…' : 'Simpan Master & Mulai'}
                </button>
              </div>
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
