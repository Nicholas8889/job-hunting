import { useCallback, useEffect, useRef, useState } from 'react';
import { Plus, Settings } from 'lucide-react';
import type {
  AiDiscoveryResult,
  AiStageConfig,
  AppSettings,
  ApplicationDetailResponse,
  ApplicationOutcome,
  ApplicationRecord,
  AuthResponse,
  AuthStatusResponse,
  SseEventMessage,
} from '@shared/types';
import { AddApplicationModal } from './components/AddApplicationModal';
import { ApplicationsTable } from './components/ApplicationsTable';
import { AuthGate } from './components/AuthGate';
import {
  ApplicationDetailDrawer,
  type DetailTab,
} from './components/detail/ApplicationDetailDrawer';
import { SettingsView } from './components/SettingsView';
import { ToastProvider, useToast } from './components/Toast';
import { useSse, type LiveSyncMode } from './hooks/useSse';
import { api, setUnauthorizedHandler } from './lib/api';

function WorkspaceApp({
  username,
  onLogout,
}: {
  username: string | null;
  onLogout: () => Promise<void>;
}) {
  const { pushToast } = useToast();

  const [applications, setApplications] = useState<ApplicationRecord[]>([]);
  const [loadingList, setLoadingList] = useState(true);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<ApplicationDetailResponse | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [detailTab, setDetailTab] = useState<DetailTab>('overview');

  const [showAddModal, setShowAddModal] = useState(false);
  const [showSettings, setShowSettings] = useState(false);

  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [discovery, setDiscovery] = useState<AiDiscoveryResult | null>(null);
  const [syncMode, setSyncMode] = useState<LiveSyncMode>('sse');

  const selectedIdRef = useRef<string | null>(null);
  selectedIdRef.current = selectedId;

  const loadApplications = useCallback(async () => {
    try {
      const list = await api.listApplications();
      setApplications(list);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Gagal memuat daftar lamaran.', 'error');
    } finally {
      setLoadingList(false);
    }
  }, [pushToast]);

  const loadDetail = useCallback(
    async (id: string, silent = false) => {
      if (!silent) setLoadingDetail(true);
      try {
        const data = await api.getApplicationDetail(id);
        if (selectedIdRef.current === id) {
          setDetail(data);
        }
      } catch (err) {
        if (!silent) {
          pushToast(err instanceof Error ? err.message : 'Gagal memuat detail lamaran.', 'error');
        }
      } finally {
        if (!silent) setLoadingDetail(false);
      }
    },
    [pushToast]
  );

  useEffect(() => {
    loadApplications();
    api.getSettings().then(setSettings).catch(() => {});
    api.discoverAi(false).then(setDiscovery).catch(() => {});
  }, [loadApplications]);

  // Real-time SSE updates (only connected when WorkspaceApp is mounted, i.e. authenticated)
  const handleSseEvent = useCallback(
    (event: SseEventMessage) => {
      if (event.type === 'connected') return;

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
    [loadApplications, loadDetail]
  );

  useSse(handleSseEvent, syncMode === 'sse', setSyncMode);

  // Serverless polling fallback (Vercel): poll every 2.5s whenever any application is running
  const hasRunningApp = applications.some((a) => a.substatus === 'running');
  useEffect(() => {
    if (syncMode !== 'poll' || !hasRunningApp) return;
    const timer = window.setInterval(() => {
      loadApplications();
      if (selectedIdRef.current) {
        loadDetail(selectedIdRef.current, true);
      }
    }, 2500);
    return () => window.clearInterval(timer);
  }, [syncMode, hasRunningApp, loadApplications, loadDetail]);

  const handleSelectRow = (app: ApplicationRecord) => {
    setSelectedId(app.id);
    loadDetail(app.id);
  };

  const handleCreateApplication = async (payload: {
    source_type: 'link' | 'screenshot';
    source_url?: string;
    screenshot_file?: File;
    ai_override?: AiStageConfig;
  }) => {
    const created = await api.createApplication(payload);
    setApplications((prev) => [created, ...prev.filter((a) => a.id !== created.id)]);
    pushToast('Lamaran ditambahkan. Pemrosesan berjalan di latar belakang.', 'success');
  };

  const handleRetry = async (override?: AiStageConfig) => {
    if (!selectedId) return;
    try {
      await api.retryStage(selectedId, override);
      pushToast('Menjalankan ulang tahap yang gagal…', 'info');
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
    stage: 'interview' | 'outcome',
    outcome?: ApplicationOutcome | null
  ) => {
    if (!selectedId) return;
    try {
      await api.updateStatus(selectedId, stage, outcome);
      pushToast('Status lamaran diperbarui.', 'success');
      await Promise.all([loadApplications(), loadDetail(selectedId, true)]);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Gagal memperbarui status.', 'error');
    }
  };

  const handleDeleteApplication = async () => {
    if (!selectedId) return;
    const idToDelete = selectedId;
    try {
      await api.deleteApplication(idToDelete);
      setApplications((prev) => prev.filter((a) => a.id !== idToDelete));
      setSelectedId(null);
      setDetail(null);
      pushToast('Lamaran dihapus.', 'info');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Gagal menghapus lamaran.', 'error');
    }
  };

  return (
    <div className="app-shell">
      {/* Top Bar: ONLY title, Add Application, and Settings */}
      <header className="topbar">
        <div className="topbar-brand">
          <span className="topbar-mark" aria-hidden="true" />
          <h1 className="topbar-title">Job Hunting</h1>
        </div>
        <div className="topbar-actions">
          <button
            type="button"
            className="btn-primary"
            onClick={() => setShowAddModal(true)}
          >
            <Plus size={15} strokeWidth={2.5} /> Add Application
          </button>
          <button
            type="button"
            className="btn-secondary"
            onClick={() => setShowSettings(true)}
          >
            <Settings size={14} /> Settings
          </button>
        </div>
      </header>

      {/* Main Split Workspace — table keeps scroll & row position when drawer opens */}
      <main className="workspace-body">
        <section className="table-pane">
          <ApplicationsTable
            applications={applications}
            selectedId={selectedId}
            onSelect={handleSelectRow}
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
            onUpdateStatus={handleUpdateStatus}
            onDelete={handleDeleteApplication}
            onNotify={pushToast}
          />
        )}
      </main>

      {showAddModal && (
        <AddApplicationModal
          settings={settings}
          discovery={discovery}
          onClose={() => setShowAddModal(false)}
          onSubmit={handleCreateApplication}
        />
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
          onNotify={pushToast}
        />
      )}
    </div>
  );
}

function AuthControlledApp() {
  const [authStatus, setAuthStatus] = useState<AuthStatusResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [bootError, setBootError] = useState<string | null>(null);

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
        Memeriksa sesi…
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

  if (!authStatus.authenticated) {
    return (
      <AuthGate
        status={authStatus}
        onAuthenticated={handleAuthenticated}
        onRefreshStatus={refreshAuthStatus}
      />
    );
  }

  return (
    <WorkspaceApp
      username={authStatus.user?.username ?? null}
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
