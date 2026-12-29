import { useCallback, useEffect, useRef, useState } from 'react';
import { Laptop, Plus, Settings } from 'lucide-react';
import type {
  AiDiscoveryResult,
  AiStageConfig,
  AppSettings,
  ApplicationDetailResponse,
  ApplicationOutcome,
  ApplicationRecord,
  AuthResponse,
  AuthStatusResponse,
  MasterOnboardingState,
  SseEventMessage,
} from '@shared/types';
import { AddApplicationModal } from './components/AddApplicationModal';
import { ApplicationsTable } from './components/ApplicationsTable';
import { AuthGate } from './components/AuthGate';
import { CompanionModal } from './components/companion/CompanionModal';
import { PairApprovalView } from './components/companion/PairApprovalView';
import {
  ApplicationDetailDrawer,
  type DetailTab,
} from './components/detail/ApplicationDetailDrawer';
import { OnboardingWizard } from './components/onboarding/OnboardingWizard';
import { SettingsView } from './components/SettingsView';
import { ToastProvider, useToast } from './components/Toast';
import { useCompanionStatus } from './hooks/useCompanionStatus';
import { useSse, type LiveSyncMode } from './hooks/useSse';
import { api, setUnauthorizedHandler } from './lib/api';
import {
  clearPairUrl,
  parsePairRoute,
  readPendingPairCode,
  savePendingPairCode,
} from './lib/route';

function WorkspaceApp({
  username,
  localWorkspace,
  onOpenPairCode,
  onLogout,
}: {
  username: string | null;
  localWorkspace: boolean;
  onOpenPairCode: (code: string) => void;
  onLogout?: () => Promise<void>;
}) {
  const { pushToast } = useToast();
  const companion = useCompanionStatus(!localWorkspace);

  const [applications, setApplications] = useState<ApplicationRecord[]>([]);
  const [filterVersion, setFilterVersion] = useState(0);
  const [loadingList, setLoadingList] = useState(true);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<ApplicationDetailResponse | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [detailTab, setDetailTab] = useState<DetailTab>('overview');

  const [showAddModal, setShowAddModal] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showCompanionModal, setShowCompanionModal] = useState(false);

  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [discovery, setDiscovery] = useState<AiDiscoveryResult | null>(null);
  const [onboarding, setOnboarding] = useState<MasterOnboardingState | null>(null);
  const [showOnboardingMode, setShowOnboardingMode] = useState(false);
  const [processingQueue, setProcessingQueue] = useState(false);
  const [syncMode, setSyncMode] = useState<LiveSyncMode>('sse');

  const selectedIdRef = useRef<string | null>(null);
  selectedIdRef.current = selectedId;

  const listRequest = useRef(0);
  const loadApplications = useCallback(async () => {
    const request = ++listRequest.current;
    try {
      const list = await api.listApplications();
      if (request === listRequest.current) setApplications(list);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Gagal memuat daftar lamaran.', 'error');
    } finally {
      if (request === listRequest.current) setLoadingList(false);
    }
  }, [pushToast]);

  const loadOnboarding = useCallback(async () => {
    try {
      const state = await api.getOnboarding();
      setOnboarding(state);
    } catch {
      // Non-fatal: keep workspace usable if onboarding endpoint is unavailable
    }
  }, []);

  const detailRequest = useRef(0);
  const loadDetail = useCallback(
    async (id: string, silent = false) => {
      const request = ++detailRequest.current;
      if (!silent) setLoadingDetail(true);
      try {
        const data = await api.getApplicationDetail(id);
        if (selectedIdRef.current === id && request === detailRequest.current) {
          setDetail(data);
        }
      } catch (err) {
        if (!silent) {
          pushToast(err instanceof Error ? err.message : 'Gagal memuat detail lamaran.', 'error');
        }
      } finally {
        if (request === detailRequest.current) setLoadingDetail(false);
      }
    },
    [pushToast]
  );

  useEffect(() => {
    loadApplications();
    loadOnboarding();
    api.getSettings().then(setSettings).catch(() => {});
    api.discoverAi(false).then(setDiscovery).catch(() => {});
  }, [loadApplications, loadOnboarding]);

  // Real-time updates while the workspace is open.
  const hasConnected = useRef(false);
  const handleSseEvent = useCallback(
    (event: SseEventMessage) => {
      if (event.type === 'connected') {
        if (!hasConnected.current) {
          hasConnected.current = true;
          return;
        }
        // Updates may have been missed while the local server was offline.
        loadApplications();
        loadOnboarding();
        if (selectedIdRef.current) loadDetail(selectedIdRef.current, true);
        return;
      }

      if (event.type === 'onboarding:updated') {
        loadOnboarding();
        return;
      }

      if (event.type === 'companion:updated') {
        void companion.refresh();
        return;
      }

      if (
        event.type === 'application:created' ||
        event.type === 'application:updated' ||
        event.type === 'email:updated'
      ) {
        loadApplications();
      }

      if (event.applicationId && event.applicationId === selectedIdRef.current) {
        loadDetail(event.applicationId, true);
      }
    },
    [loadApplications, loadOnboarding, loadDetail, companion.refresh]
  );

  useSse(handleSseEvent, syncMode === 'sse', setSyncMode);

  // Serverless polling fallback (Vercel): faster while running/drafting, slower while waiting_agent, paused when tab hidden
  const hasRunningApp = applications.some((a) => a.substatus === 'running');
  const hasQueuedApp = applications.some((a) => a.substatus === 'waiting_agent');
  const isOnboardingActive =
    onboarding?.status === 'drafting' || onboarding?.status === 'waiting_agent';
  useEffect(() => {
    if (syncMode !== 'poll' || (!hasRunningApp && !hasQueuedApp && !isOnboardingActive)) return;
    const intervalMs = hasRunningApp || onboarding?.status === 'drafting' ? 2500 : 5000;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      if (hasRunningApp || hasQueuedApp) {
        loadApplications();
        if (selectedIdRef.current) {
          loadDetail(selectedIdRef.current, true);
        }
      }
      if (isOnboardingActive) {
        loadOnboarding();
      }
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [syncMode, hasRunningApp, hasQueuedApp, isOnboardingActive, onboarding?.status, loadApplications, loadOnboarding, loadDetail]);

  const handleSelectRow = (app: ApplicationRecord) => {
    if (selectedId !== app.id) {
      setDetail(null);
      setDetailTab('overview');
    }
    selectedIdRef.current = app.id;
    setSelectedId(app.id);
    loadDetail(app.id);
  };

  const handleCreateApplication = async (payload: {
    source_type: 'link' | 'screenshot';
    source_url?: string;
    screenshot_file?: File;
    ai_override?: AiStageConfig;
    defer_processing?: boolean;
  }) => {
    const created = await api.createApplication(payload);
    void loadApplications();
    setFilterVersion(version => version + 1);
    setApplications((prev) => [created, ...prev.filter((a) => a.id !== created.id)]);
    if (created.stage === 'prepare' && created.substatus === 'idle' && !created.job_data) {
      pushToast('Lowongan disimpan ke antrian. Siap diproses setelah setup / akses CLI siap.', 'info');
    } else {
      pushToast('Lamaran ditambahkan. Pemrosesan berjalan di latar belakang.', 'success');
    }
  };

  const handleProcessQueued = async (ids?: string[]) => {
    setProcessingQueue(true);
    try {
      const res = await api.processQueuedApplications(ids ? { ids } : undefined);
      if (res.started_count === 0) {
        pushToast('Tidak ada lowongan antrean yang perlu diproses.', 'info');
      } else {
        pushToast(
          res.started_count === 1
            ? 'Memulai pemrosesan lowongan dari antrian…'
            : `Memulai pemrosesan ${res.started_count} lowongan dari antrian…`,
          'success'
        );
      }
      await Promise.all([
        loadApplications(),
        selectedIdRef.current ? loadDetail(selectedIdRef.current, true) : Promise.resolve(),
      ]);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Gagal memulai antrian.', 'error');
    } finally {
      setProcessingQueue(false);
    }
  };

  const handleRetry = async (override?: AiStageConfig) => {
    if (!selectedId) return;
    try {
      await api.retryStage(selectedId, override);
      pushToast('Menjalankan pemrosesan lowongan…', 'info');
      await Promise.all([loadApplications(), loadDetail(selectedId, true)]);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Gagal menjalankan Retry.', 'error');
    }
  };

  const handleUploadRecoveryScreenshot = async (file: File) => {
    if (!selectedId) return;
    try {
      await api.uploadRecoveryScreenshot(selectedId, file);
      pushToast('Screenshot diunggah. Memproses ulang baris ini…', 'success');
      await Promise.all([loadApplications(), loadDetail(selectedId, true)]);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Gagal mengunggah screenshot.', 'error');
    }
  };

  const handleUpdateStatus = async (
    id: string,
    stage: 'interview' | 'outcome' | 'ongoing',
    outcome?: ApplicationOutcome | null
  ) => {
    try {
      const updated = await api.updateStatus(id, stage, outcome);
      setApplications(prev => prev.map(row => row.id === id ? updated : row));
      pushToast('Status lamaran diperbarui.', 'success');
      await Promise.all([loadApplications(), selectedIdRef.current === id && loadDetail(id, true)]);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Gagal memperbarui status.', 'error');
    }
  };

  const handleDeleteApplication = async () => {
    if (!selectedId) return;
    const idToDelete = selectedId;
    try {
      await api.deleteApplication(idToDelete);
      ++listRequest.current;
      setApplications((prev) => prev.filter((a) => a.id !== idToDelete));
      setSelectedId(null);
      setDetail(null);
      pushToast('Lamaran dihapus.', 'info');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Gagal menghapus lamaran.', 'error');
    }
  };

  const onboardingIncomplete = onboarding !== null && onboarding.status !== 'ready';
  const showOnboardingWizard = showOnboardingMode && onboardingIncomplete;

  return (
    <div className="app-shell">
      {showOnboardingWizard ? (
        <OnboardingWizard
          state={onboarding}
          settings={settings}
          discovery={discovery}
          onStateChange={(next) => {
            setOnboarding(next);
            if (next.status === 'ready') {
              setShowOnboardingMode(false);
              void loadApplications();
            }
          }}
          onOpenSettings={() => setShowSettings(true)}
          onOpenCompanion={!localWorkspace ? () => setShowCompanionModal(true) : undefined}
          onOpenJobs={() => setShowOnboardingMode(false)}
          onNotify={pushToast}
        />
      ) : (
        <>
          {/* Top Bar: ONLY title, Add Application, and Settings */}
          <header className="topbar">
            <div className="topbar-brand">
              <span className="topbar-mark" aria-hidden="true" />
              <h1 className="topbar-title">Job Hunting</h1>
            </div>
            <div className="topbar-actions">
              {!localWorkspace && (
                <button
                  type="button"
                  className="companion-pill"
                  onClick={() => setShowCompanionModal(true)}
                  aria-label={
                    companion.onlineDevices.length > 0
                      ? `Laptop companion terhubung: ${companion.onlineDevices[0]!.device_name}`
                      : 'Laptop companion offline — klik untuk hubungkan'
                  }
                >
                  <span
                    className={`companion-status-dot ${
                      companion.onlineDevices.length > 0
                        ? 'is-online'
                        : hasQueuedApp
                          ? 'is-stale'
                          : 'is-offline'
                    }`}
                    aria-hidden="true"
                  />
                  <Laptop size={14} />
                  <span className="companion-pill-label">
                    {companion.onlineDevices.length > 0
                      ? companion.onlineDevices.length > 1
                        ? `${companion.onlineDevices[0]!.device_name} (+${companion.onlineDevices.length - 1})`
                        : companion.onlineDevices[0]!.device_name
                      : hasQueuedApp
                        ? 'Menunggu laptop…'
                        : 'Companion'}
                  </span>
                </button>
              )}
              <button
                type="button"
                className="btn-primary"
                onClick={() => setShowAddModal(true)}
              >
                <Plus size={15} strokeWidth={2.5} /> Add Application
              </button>
              <button
                type="button"
                className="btn-secondary" aria-label="Settings"
                onClick={() => setShowSettings(true)}
              >
                <Settings size={16} /><span>Settings</span>
              </button>
            </div>
          </header>

          {onboardingIncomplete && (
            <div
              className="banner banner-info"
              role="status"
              style={{
                borderRadius: 0,
                borderLeft: 0,
                borderRight: 0,
                borderTop: 0,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
                padding: '10px 24px',
                flexWrap: 'wrap',
              }}
            >
              <span style={{ fontSize: 12.5 }}>
                <strong>Setup Master belum selesai.</strong> Anda tetap bisa menambahkan dan
                mengantrekan link lowongan sekarang, lalu memprosesnya begitu Master &amp; akses CLI siap.
              </span>
              <button
                type="button"
                className="btn-secondary btn-sm"
                onClick={() => setShowOnboardingMode(true)}
              >
                Setup Master
              </button>
            </div>
          )}

          {/* Main Split Workspace — table keeps scroll & row position when drawer opens */}
          <main className="workspace-body">
            <section className="table-pane">
              <ApplicationsTable
                key={filterVersion}
                applications={applications}
                selectedId={selectedId}
                onSelect={handleSelectRow}
                onOutcomeChange={(id, outcome) => handleUpdateStatus(id, outcome ? 'outcome' : 'ongoing', outcome)}
                onProcessQueued={handleProcessQueued}
                processingQueue={processingQueue}
                onOpenAdd={() => setShowAddModal(true)}
                loading={loadingList}
              />
            </section>

            {selectedId && (
              <ApplicationDetailDrawer
                detail={detail}
                loading={loadingDetail}
                activeTab={detailTab}
                onTabChange={setDetailTab}
                settings={settings}
                discovery={discovery}
                onClose={() => {
                  setSelectedId(null);
                  setDetail(null);
                }}
                onRefreshDetail={async () => {
                  await Promise.all([loadApplications(), loadDetail(selectedId, true)]);
                }}
                onRetry={handleRetry}
                onUploadScreenshot={handleUploadRecoveryScreenshot}
                onUpdateStatus={(stage, outcome) => handleUpdateStatus(selectedId, stage, outcome)}
                onDelete={handleDeleteApplication}
                onNotify={pushToast}
              />
            )}
          </main>

          {showAddModal && (
            <AddApplicationModal
              applications={applications}
              onOpenExisting={app => {
                setShowAddModal(false);
                handleSelectRow(app);
              }}
              settings={settings}
              discovery={discovery}
              companionDevices={companion.devices}
              onboardingReady={!onboardingIncomplete}
              onClose={() => setShowAddModal(false)}
              onSubmit={handleCreateApplication}
            />
          )}
        </>
      )}

      {showSettings && (
        <SettingsView
          initialSettings={settings}
          initialDiscovery={discovery}
          username={username}
          onLogout={onLogout}
          onClose={() => setShowSettings(false)}
          onSettingsSaved={setSettings}
          onDiscoveryRefreshed={setDiscovery}
          onOpenOnboarding={(nextState) => {
            if (nextState) {
              setOnboarding(nextState);
              if (nextState.status !== 'ready') setShowOnboardingMode(true);
            } else {
              void loadOnboarding();
              setShowOnboardingMode(true);
            }
          }}
          companionDevices={!localWorkspace ? companion.devices : undefined}
          companionLoading={!localWorkspace ? companion.loading : undefined}
          onRefreshCompanion={!localWorkspace ? companion.refresh : undefined}
          onRevokeCompanion={
            !localWorkspace
              ? async (id) => {
                  await companion.revokeDevice(id);
                  api.discoverAi(true).then(setDiscovery).catch(() => {});
                }
              : undefined
          }
          onOpenPairCode={!localWorkspace ? onOpenPairCode : undefined}
          onNotify={pushToast}
        />
      )}
      {showCompanionModal && (
        <CompanionModal
          devices={companion.devices}
          loading={companion.loading}
          onRefresh={companion.refresh}
          onRevoke={async (id) => {
            await companion.revokeDevice(id);
            api.discoverAi(true).then(setDiscovery).catch(() => {});
          }}
          onOpenManualCode={(code) => onOpenPairCode(code)}
          onClose={() => setShowCompanionModal(false)}
          onNotify={pushToast}
        />
      )}
    </div>
  );
}

function AuthControlledApp() {
  const [authStatus, setAuthStatus] = useState<AuthStatusResponse | { localWorkspace: true } | null>(null);
  const [loading, setLoading] = useState(true);
  const [bootError, setBootError] = useState<string | null>(null);
  const [pairCode, setPairCode] = useState<string | null>(() => {
    const parsed = parsePairRoute();
    if (parsed.isPairPage && parsed.code) {
      savePendingPairCode(parsed.code);
      return parsed.code;
    }
    return readPendingPairCode();
  });

  useEffect(() => {
    const onPopState = () => {
      const parsed = parsePairRoute();
      if (parsed.isPairPage && parsed.code) {
        savePendingPairCode(parsed.code);
        setPairCode(parsed.code);
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const refreshAuthStatus = useCallback(async () => {
    try {
      const status = await api.authStatus();
      setAuthStatus(status);
      setBootError(null);
    } catch (err) {
      setBootError(err instanceof Error ? err.message : 'Gagal menghubungi server lokal.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refreshAuthStatus();
  }, [refreshAuthStatus]);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      refreshAuthStatus();
    });
    return () => setUnauthorizedHandler(null);
  }, [refreshAuthStatus]);

  const handleAuthenticated = useCallback((res: AuthResponse) => {
    setAuthStatus({
      initialized: true,
      authenticated: true,
      user: res.user,
      rate_limit: res.rate_limit,
    });
  }, []);

  const handleLogout = useCallback(async () => {
    try {
      await api.authLogout();
    } finally {
      await refreshAuthStatus();
    }
  }, [refreshAuthStatus]);

  const handleExitPair = useCallback(() => {
    setPairCode(null);
    clearPairUrl();
  }, []);

  if (loading) {
    return (
      <div
        style={{
          minHeight: '100vh',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          color: 'var(--ink-muted)',
          fontSize: 13,
        }}
      >
        Memuat lamaran…
      </div>
    );
  }

  if (bootError || !authStatus) {
    return (
      <div
        style={{
          minHeight: '100vh',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: 24,
        }}
      >
        <div
          style={{
            maxWidth: 420,
            border: '2px solid var(--border-strong)',
            padding: 24,
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
          }}
        >
          <h1 className="font-display" style={{ fontSize: 22 }}>
            Tidak dapat terhubung ke server
          </h1>
          <div className="banner banner-error" style={{ fontSize: 12.5 }}>
            {bootError || 'Status autentikasi tidak tersedia.'}
          </div>
          <button type="button" className="btn-primary btn-sm" onClick={refreshAuthStatus}>
            Coba lagi
          </button>
        </div>
      </div>
    );
  }

  if ('localWorkspace' in authStatus) {
    return (
      <WorkspaceApp
        username={null}
        localWorkspace
        onOpenPairCode={(code) => setPairCode(code)}
      />
    );
  }

  if (!authStatus.authenticated) {
    return (
      <AuthGate
        status={authStatus}
        bannerMessage={
          pairCode
            ? `Masuk untuk menyetujui koneksi Laptop Companion baru (kode: ${pairCode}).`
            : null
        }
        onAuthenticated={handleAuthenticated}
        onRefreshStatus={refreshAuthStatus}
      />
    );
  }

  if (pairCode) {
    return <PairApprovalView code={pairCode} onDone={handleExitPair} />;
  }

  return (
    <WorkspaceApp
      username={authStatus.user?.username ?? null}
      localWorkspace={false}
      onOpenPairCode={(code) => {
        savePendingPairCode(code);
        setPairCode(code);
      }}
      onLogout={handleLogout}
    />
  );
}

export default function App() {
  return (
    <ToastProvider>
      <AuthControlledApp />
    </ToastProvider>
  );
}
