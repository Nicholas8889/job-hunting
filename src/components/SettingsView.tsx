import { useEffect, useState } from 'react';
import { Download, LogOut, RefreshCw, Save, Send, X, Zap } from 'lucide-react';
import type {
  AiApiKeys,
  AiCli,
  AiDiscoveryResult,
  AiStage,
  AppSettings,
  FullPortfolioData,
  MasterDocuments,
  TailoredCv,
} from '@shared/types';
import { DEFAULT_VERCEL_AI_STAGES } from '@shared/schemas';
import {
  AI_PROVIDER_ORDER,
  formatModelOptionLabel,
  formatProviderLabel,
  pickPreferredModelValue,
} from '../lib/aiProviders';
import { api } from '../lib/api';
import { triggerDownload } from '../lib/format';
import { CvEditor } from './editors/CvEditor';
import { PortfolioEditor } from './editors/PortfolioEditor';

type SettingsTab = 'master' | 'ai' | 'preferences';
type MasterSubTab = 'cv' | 'portfolio' | 'fact_bank';

const AI_STAGE_LABELS: { key: AiStage; label: string; desc: string }[] = [
  {
    key: 'extract_research',
    label: 'Ekstraksi & riset perusahaan',
    desc: 'Membaca link/screenshot lowongan dan riset singkat profil perusahaan.',
  },
  {
    key: 'write_docs',
    label: 'Penulisan dokumen',
    desc: 'Menyusun CV & Portfolio khusus lowongan dari Master dan Fact Bank.',
  },
  {
    key: 'iterate',
    label: 'Iterate',
    desc: 'Sesi AI terpisah tanpa riwayat penulis untuk memberi feedback objektif.',
  },
  {
    key: 'apply_revision',
    label: 'Revisi terpilih',
    desc: 'Menerapkan hanya saran yang dicentang sambil menjaga edit manual.',
  },
  {
    key: 'contact_research',
    label: 'Riset kontak',
    desc: 'Mencari kontak publik terkait saat Finalize.',
  },
  {
    key: 'followup_drafts',
    label: 'Draft follow-up',
    desc: 'Membuat draft email & LinkedIn 2–3 kalimat setelah Mark as Applied.',
  },
];

interface SettingsViewProps {
  initialSettings: AppSettings | null;
  initialDiscovery: AiDiscoveryResult | null;
  username?: string | null;
  onLogout: () => Promise<void>;
  onClose: () => void;
  onSettingsSaved: (next: AppSettings) => void;
  onDiscoveryRefreshed: (next: AiDiscoveryResult) => void;
  onNotify: (message: string, kind?: 'info' | 'success' | 'error') => void;
}

export function SettingsView({
  initialSettings,
  initialDiscovery,
  username,
  onLogout,
  onClose,
  onSettingsSaved,
  onDiscoveryRefreshed,
  onNotify,
}: SettingsViewProps) {
  const [activeTab, setActiveTab] = useState<SettingsTab>('master');
  const [masterSubTab, setMasterSubTab] = useState<MasterSubTab>('cv');

  const [master, setMaster] = useState<MasterDocuments | null>(null);
  const [cvDraft, setCvDraft] = useState<TailoredCv | null>(null);
  const [portfolioDraft, setPortfolioDraft] = useState<FullPortfolioData | null>(null);
  const [factBankDraft, setFactBankDraft] = useState<string>('');
  const [masterLoading, setMasterLoading] = useState(true);
  const [masterDirty, setMasterDirty] = useState(false);

  const [settingsDraft, setSettingsDraft] = useState<AppSettings | null>(initialSettings);
  const [discovery, setDiscovery] = useState<AiDiscoveryResult | null>(initialDiscovery);
  const [refreshingDiscovery, setRefreshingDiscovery] = useState(false);
  const [testingSmtp, setTestingSmtp] = useState(false);
  const [smtpTestResult, setSmtpTestResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let active = true;
    const loadMaster = async () => {
      try {
        const data = await api.getMaster();
        if (!active) return;
        setMaster(data);
        setCvDraft(structuredClone(data.master_cv));
        setPortfolioDraft(structuredClone(data.master_portfolio));
        setFactBankDraft(data.master_fact_bank);
      } catch (err) {
        onNotify(err instanceof Error ? err.message : 'Gagal memuat dokumen Master.', 'error');
      } finally {
        if (active) setMasterLoading(false);
      }
    };
    loadMaster();

    if (!settingsDraft) {
      api.getSettings().then((s) => active && setSettingsDraft(s)).catch(() => {});
    }
    return () => {
      active = false;
    };
  }, []);

  const handleSaveMaster = async () => {
    if (!cvDraft || !portfolioDraft) return;
    setSaving(true);
    try {
      const updated = await api.updateMaster({
        master_cv: cvDraft,
        master_portfolio: portfolioDraft,
        master_fact_bank: factBankDraft,
      });
      setMaster(updated);
      setMasterDirty(false);
      onNotify('Dokumen Master berhasil disimpan. Lamaran lama tidak berubah.', 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Gagal menyimpan Master.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleRefreshDiscovery = async () => {
    setRefreshingDiscovery(true);
    try {
      const res = await api.discoverAi(true);
      setDiscovery(res);
      onDiscoveryRefreshed(res);
      onNotify('Daftar CLI & model lokal diperbarui.', 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Gagal memindai CLI lokal.', 'error');
    } finally {
      setRefreshingDiscovery(false);
    }
  };

  const handleSaveSettings = async () => {
    if (!settingsDraft) return;
    setSaving(true);
    try {
      const updated = await api.updateSettings({
        writing_style: settingsDraft.writing_style,
        contact_preferences: settingsDraft.contact_preferences,
        smtp: settingsDraft.smtp,
        ai_stages: settingsDraft.ai_stages,
        ai_api_keys: settingsDraft.ai_api_keys,
      });
      setSettingsDraft(updated);
      onSettingsSaved(updated);
      // Auto-refresh discovery so saved cloud API keys immediately flip providers to Tersedia
      try {
        const refreshed = await api.discoverAi(true);
        setDiscovery(refreshed);
        onDiscoveryRefreshed(refreshed);
      } catch {
        // ignore discovery error; settings are already saved
      }
      onNotify('Pengaturan disimpan.', 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Gagal menyimpan pengaturan.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleTestSmtp = async () => {
    if (!settingsDraft) return;
    setTestingSmtp(true);
    setSmtpTestResult(null);
    try {
      const res = await api.testSmtp(settingsDraft.smtp);
      setSmtpTestResult(res);
      onNotify(res.message, res.ok ? 'success' : 'error');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Koneksi SMTP gagal.';
      setSmtpTestResult({ ok: false, message: msg });
      onNotify(msg, 'error');
    } finally {
      setTestingSmtp(false);
    }
  };

  const updateAiStage = (stage: AiStage, cli: AiCli, model?: string) => {
    if (!settingsDraft) return;
    const cliInfo = discovery?.clis.find((c) => c.cli === cli);
    const chosen =
      cliInfo?.models.find((m) => m.available && m.is_default) ??
      cliInfo?.models.find((m) => m.is_default) ??
      cliInfo?.models.find((m) => m.available) ??
      cliInfo?.models[0];
    const nextModel =
      model ??
      (chosen ? pickPreferredModelValue(chosen) : settingsDraft.ai_stages[stage].model);
    setSettingsDraft({
      ...settingsDraft,
      ai_stages: {
        ...settingsDraft.ai_stages,
        [stage]: { cli, model: nextModel },
      },
    });
  };

  const updateApiKey = (field: keyof AiApiKeys, value: string) => {
    if (!settingsDraft) return;
    const current = settingsDraft.ai_api_keys ?? {
      vercel_gateway_key: '',
      gemini_api_key: '',
      openai_api_key: '',
    };
    setSettingsDraft({
      ...settingsDraft,
      ai_api_keys: {
        ...current,
        [field]: value,
      },
    });
  };

  const applyVercelGatewayAllStages = () => {
    if (!settingsDraft) return;
    setSettingsDraft({
      ...settingsDraft,
      ai_stages: { ...DEFAULT_VERCEL_AI_STAGES },
    });
    onNotify('Semua 6 tahap diubah ke Vercel AI Gateway. Klik Simpan Pengaturan untuk menyimpan.', 'info');
  };

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="settings-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal-panel modal-panel-wide">
        <div className="modal-header">
          <div>
            <h2 id="settings-title" className="font-display" style={{ fontSize: 24, fontWeight: 600 }}>
              Settings
            </h2>
            <p style={{ margin: '2px 0 0', fontSize: 12.5, color: 'var(--ink-muted)' }}>
              Master dokumen, pilihan CLI/Model per tahap, dan preferensi pengiriman email lokal.
            </p>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            {username && (
              <span className="font-mono-meta" style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>
                {username}
              </span>
            )}
            <button type="button" className="btn-secondary btn-sm" onClick={onLogout}>
              <LogOut size={13} /> Keluar
            </button>
            <button type="button" className="btn-ghost btn-sm" onClick={onClose} aria-label="Tutup settings">
              <X size={18} />
            </button>
          </div>
        </div>

        {/* Settings Top Tabs */}
        <div className="drawer-tabs" role="tablist">
          {(
            [
              { key: 'master', label: 'Master' },
              { key: 'ai', label: 'AI' },
              { key: 'preferences', label: 'Preferensi' },
            ] as { key: SettingsTab; label: string }[]
          ).map((tab) => (
            <button
              key={tab.key}
              type="button"
              role="tab"
              aria-selected={activeTab === tab.key}
              className={`drawer-tab ${activeTab === tab.key ? 'is-active' : ''}`}
              onClick={() => setActiveTab(tab.key)}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          {/* MASTER TAB */}
          {activeTab === 'master' && (
            <>
              <div className="banner banner-info">
                Setiap lamaran memakai salinan Master saat dibuat.{' '}
                <strong>Perubahan di Master tidak akan mengubah dokumen lamaran yang sudah ada.</strong>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
                <div className="seg-toggle" role="tablist">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={masterSubTab === 'cv'}
                    className={masterSubTab === 'cv' ? 'is-active' : ''}
                    onClick={() => setMasterSubTab('cv')}
                  >
                    Master CV
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={masterSubTab === 'portfolio'}
                    className={masterSubTab === 'portfolio' ? 'is-active' : ''}
                    onClick={() => setMasterSubTab('portfolio')}
                  >
                    Master Portfolio
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={masterSubTab === 'fact_bank'}
                    className={masterSubTab === 'fact_bank' ? 'is-active' : ''}
                    onClick={() => setMasterSubTab('fact_bank')}
                  >
                    Fact Bank
                  </button>
                </div>

                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="btn-secondary btn-sm"
                    onClick={() => triggerDownload(api.masterCvPdfUrl())}
                  >
                    <Download size={13} /> Download Master CV PDF
                  </button>
                  <button
                    type="button"
                    className="btn-secondary btn-sm"
                    onClick={() => triggerDownload(api.masterPortfolioPdfUrl())}
                  >
                    <Download size={13} /> Download Master Portfolio PDF
                  </button>
                </div>
              </div>

              {masterLoading || !master ? (
                <div style={{ color: 'var(--ink-muted)', fontSize: 13 }}>Memuat Master dokumen…</div>
              ) : masterSubTab === 'cv' && cvDraft ? (
                <CvEditor
                  value={cvDraft}
                  onChange={(next) => {
                    setCvDraft(next);
                    setMasterDirty(true);
                  }}
                />
              ) : masterSubTab === 'portfolio' && portfolioDraft ? (
                <PortfolioEditor
                  value={portfolioDraft}
                  mode="master"
                  onChange={(next) => {
                    setPortfolioDraft(next as FullPortfolioData);
                    setMasterDirty(true);
                  }}
                />
              ) : (
                <div className="section-box">
                  <div className="section-box-header">
                    <span className="section-box-title">Fact Bank (master_cv.md)</span>
                  </div>
                  <div className="section-box-body">
                    <textarea
                      className="field-textarea font-mono-meta"
                      rows={22}
                      style={{ fontSize: 12 }}
                      value={factBankDraft}
                      onChange={(e) => {
                        setFactBankDraft(e.target.value);
                        setMasterDirty(true);
                      }}
                    />
                  </div>
                </div>
              )}
            </>
          )}

          {/* AI TAB */}
          {activeTab === 'ai' && settingsDraft && (
            <>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                <div style={{ fontSize: 13, color: 'var(--ink-secondary)', maxWidth: 520 }}>
                  Pilih provider &amp; model untuk tiap tahap (cloud HTTP API maupun CLI lokal). Semua model terbuka tanpa fallback diam-diam.
                </div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="btn-secondary btn-sm"
                    onClick={applyVercelGatewayAllStages}
                  >
                    <Zap size={13} /> Pakai Vercel AI Gateway untuk semua tahap
                  </button>
                  <button
                    type="button"
                    className="btn-secondary btn-sm"
                    disabled={refreshingDiscovery}
                    onClick={handleRefreshDiscovery}
                  >
                    <RefreshCw size={13} className={refreshingDiscovery ? 'animate-spin-slow' : ''} />{' '}
                    Pindai ulang model
                  </button>
                </div>
              </div>

              {/* Cloud API Keys */}
              <div className="section-box">
                <div className="section-box-header">
                  <span className="section-box-title">Cloud API Keys (Opsional)</span>
                  <span style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>
                    Simpan pengaturan untuk langsung memperbarui status ketersediaan model
                  </span>
                </div>
                <div
                  className="section-box-body"
                  style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}
                >
                  <div>
                    <label className="field-label">Vercel AI Gateway Key</label>
                    <input
                      type="password"
                      className="field-input font-mono-meta"
                      placeholder="vck_..."
                      value={settingsDraft.ai_api_keys?.vercel_gateway_key ?? ''}
                      onChange={(e) => updateApiKey('vercel_gateway_key', e.target.value)}
                    />
                    <div style={{ fontSize: 11, color: 'var(--ink-muted)', marginTop: 4 }}>
                      Opsional di Vercel, otomatis pakai OIDC bila tersedia.
                    </div>
                  </div>
                  <div>
                    <label className="field-label">Google Gemini API Key</label>
                    <input
                      type="password"
                      className="field-input font-mono-meta"
                      placeholder="AIza..."
                      value={settingsDraft.ai_api_keys?.gemini_api_key ?? ''}
                      onChange={(e) => updateApiKey('gemini_api_key', e.target.value)}
                    />
                  </div>
                  <div>
                    <label className="field-label">OpenAI API Key</label>
                    <input
                      type="password"
                      className="field-input font-mono-meta"
                      placeholder="sk-..."
                      value={settingsDraft.ai_api_keys?.openai_api_key ?? ''}
                      onChange={(e) => updateApiKey('openai_api_key', e.target.value)}
                    />
                  </div>
                </div>
              </div>

              {/* Provider Status Cards (ALL 5 providers) */}
              {discovery && (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 10 }}>
                  {AI_PROVIDER_ORDER.map((cliKey) => {
                    const cli = discovery.clis.find((c) => c.cli === cliKey);
                    if (!cli) return null;
                    const availableCount = cli.models.filter((m) => m.available).length;
                    return (
                      <div key={cli.cli} className="section-box">
                        <div className="section-box-body" style={{ padding: '10px 14px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                          <div style={{ minWidth: 0 }}>
                            <div style={{ fontWeight: 600, fontSize: 12.5 }}>
                              {formatProviderLabel(cli.cli)}
                            </div>
                            <div
                              className="font-mono-meta"
                              style={{
                                fontSize: 11,
                                color: 'var(--ink-muted)',
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                              }}
                              title={cli.installed ? cli.version || '' : cli.error || ''}
                            >
                              {cli.installed
                                ? `${cli.version || 'Aktif'} · ${availableCount || cli.models.length} model`
                                : cli.error || 'Tidak tersedia'}
                            </div>
                          </div>
                          <span
                            style={{
                              fontSize: 11.5,
                              fontWeight: 600,
                              color: cli.installed ? 'var(--green)' : 'var(--coral)',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {cli.installed ? 'Tersedia' : 'Tidak ada'}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* 6-Stage Table */}
              <div className="section-box">
                <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                  <thead>
                    <tr style={{ background: 'var(--bg-subtle)', borderBottom: '1px solid var(--border-grid)' }}>
                      <th style={{ padding: '9px 14px', textAlign: 'left', fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.05em' }}>Tahap</th>
                      <th style={{ padding: '9px 14px', textAlign: 'left', fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.05em', width: 200 }}>Provider Default</th>
                      <th style={{ padding: '9px 14px', textAlign: 'left', fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.05em', width: 300 }}>Model</th>
                    </tr>
                  </thead>
                  <tbody>
                    {AI_STAGE_LABELS.map((stage, idx) => {
                      const cfg = settingsDraft.ai_stages[stage.key];
                      const cliInfo = discovery?.clis.find((c) => c.cli === cfg.cli);
                      const models = cliInfo?.models ?? [];
                      const matchesCurrent = models.some(
                        (m) => m.id === cfg.model || m.label === cfg.model
                      );
                      return (
                        <tr
                          key={stage.key}
                          style={{
                            borderBottom:
                              idx < AI_STAGE_LABELS.length - 1 ? '1px solid var(--border-light)' : 'none',
                          }}
                        >
                          <td style={{ padding: '10px 14px' }}>
                            <div style={{ fontWeight: 600, fontSize: 13 }}>{stage.label}</div>
                            <div style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>{stage.desc}</div>
                          </td>
                          <td style={{ padding: '10px 14px' }}>
                            <select
                              className="field-select"
                              value={cfg.cli}
                              onChange={(e) => updateAiStage(stage.key, e.target.value as AiCli)}
                            >
                              {AI_PROVIDER_ORDER.map((cliKey) => (
                                <option key={cliKey} value={cliKey}>
                                  {formatProviderLabel(cliKey)}
                                </option>
                              ))}
                            </select>
                          </td>
                          <td style={{ padding: '10px 14px' }}>
                            <select
                              className="field-select"
                              value={cfg.model}
                              onChange={(e) => updateAiStage(stage.key, cfg.cli, e.target.value)}
                            >
                              {!matchesCurrent && (
                                <option value={cfg.model}>{cfg.model}</option>
                              )}
                              {models.map((m) => (
                                <option key={m.id} value={pickPreferredModelValue(m)}>
                                  {formatModelOptionLabel(m)}
                                </option>
                              ))}
                            </select>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
          )}

          {/* PREFERENSI TAB */}
          {activeTab === 'preferences' && settingsDraft && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              <div className="section-box">
                <div className="section-box-header">
                  <span className="section-box-title">Gaya Penulisan</span>
                </div>
                <div className="section-box-body">
                  <label htmlFor="writing-style-input" className="field-label">
                    Instruksi gaya penulisan (digunakan pada CV, Portfolio, dan Iterate)
                  </label>
                  <textarea
                    id="writing-style-input"
                    className="field-textarea"
                    rows={4}
                    value={settingsDraft.writing_style}
                    onChange={(e) =>
                      setSettingsDraft({ ...settingsDraft, writing_style: e.target.value })
                    }
                  />
                </div>
              </div>

              <div className="section-box">
                <div className="section-box-header">
                  <span className="section-box-title">Preferensi Target Kontak</span>
                </div>
                <div className="section-box-body">
                  <label htmlFor="contact-pref-input" className="field-label">
                    Prioritas riset kontak publik
                  </label>
                  <textarea
                    id="contact-pref-input"
                    className="field-textarea"
                    rows={3}
                    value={settingsDraft.contact_preferences}
                    onChange={(e) =>
                      setSettingsDraft({ ...settingsDraft, contact_preferences: e.target.value })
                    }
                  />
                </div>
              </div>

              <div className="section-box">
                <div className="section-box-header">
                  <span className="section-box-title">Akun Email Pengiriman (Gmail SMTP + App Password)</span>
                  <button
                    type="button"
                    className="btn-secondary btn-sm"
                    disabled={testingSmtp}
                    onClick={handleTestSmtp}
                  >
                    <Send size={12} /> {testingSmtp ? 'Menguji…' : 'Test koneksi'}
                  </button>
                </div>
                <div className="section-box-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                  <p style={{ margin: 0, fontSize: 12, color: 'var(--ink-muted)' }}>
                    Disimpan lokal di komputer Anda hanya untuk email yang Anda jadwalkan sendiri.
                    AI tidak pernah diberi akses ke kredensial maupun fungsi kirim email.
                  </p>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                    <div>
                      <label className="field-label">Alamat Gmail</label>
                      <input
                        type="email"
                        className="field-input"
                        placeholder="nama@gmail.com"
                        value={settingsDraft.smtp.user}
                        onChange={(e) =>
                          setSettingsDraft({
                            ...settingsDraft,
                            smtp: { ...settingsDraft.smtp, user: e.target.value },
                          })
                        }
                      />
                    </div>
                    <div>
                      <label className="field-label">Nama Pengirim</label>
                      <input
                        className="field-input"
                        value={settingsDraft.smtp.from_name}
                        onChange={(e) =>
                          setSettingsDraft({
                            ...settingsDraft,
                            smtp: { ...settingsDraft.smtp, from_name: e.target.value },
                          })
                        }
                      />
                    </div>
                    <div>
                      <label className="field-label">Gmail App Password</label>
                      <input
                        type="password"
                        className="field-input font-mono-meta"
                        placeholder="xxxx xxxx xxxx xxxx"
                        value={settingsDraft.smtp.app_password}
                        onChange={(e) =>
                          setSettingsDraft({
                            ...settingsDraft,
                            smtp: { ...settingsDraft.smtp, app_password: e.target.value },
                          })
                        }
                      />
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 90px', gap: 8 }}>
                      <div>
                        <label className="field-label">SMTP Host</label>
                        <input
                          className="field-input font-mono-meta"
                          value={settingsDraft.smtp.host}
                          onChange={(e) =>
                            setSettingsDraft({
                              ...settingsDraft,
                              smtp: { ...settingsDraft.smtp, host: e.target.value },
                            })
                          }
                        />
                      </div>
                      <div>
                        <label className="field-label">Port</label>
                        <input
                          type="number"
                          className="field-input font-mono-meta"
                          value={settingsDraft.smtp.port}
                          onChange={(e) =>
                            setSettingsDraft({
                              ...settingsDraft,
                              smtp: {
                                ...settingsDraft.smtp,
                                port: Number(e.target.value) || 465,
                              },
                            })
                          }
                        />
                      </div>
                    </div>
                  </div>
                  {smtpTestResult && (
                    <div
                      className={`banner ${smtpTestResult.ok ? 'banner-success' : 'banner-error'}`}
                      style={{ fontSize: 12.5 }}
                    >
                      {smtpTestResult.message}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>

        <div className="modal-footer">
          <button type="button" className="btn-secondary" onClick={onClose}>
            Tutup
          </button>
          {activeTab === 'master' ? (
            <button
              type="button"
              className="btn-primary"
              disabled={saving || !masterDirty}
              onClick={handleSaveMaster}
            >
              <Save size={14} /> {saving ? 'Menyimpan…' : 'Simpan Master'}
            </button>
          ) : (
            <button
              type="button"
              className="btn-primary"
              disabled={saving || !settingsDraft}
              onClick={handleSaveSettings}
            >
              <Save size={14} /> {saving ? 'Menyimpan…' : 'Simpan Pengaturan'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
