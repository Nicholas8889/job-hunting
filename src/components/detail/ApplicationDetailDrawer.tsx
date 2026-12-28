import { useState } from 'react';
import { Trash2, X } from 'lucide-react';
import type {
  AiDiscoveryResult,
  AiStageConfig,
  AppSettings,
  ApplicationDetailResponse,
  ApplicationOutcome,
} from '@shared/types';
import { ProgressTrack } from '../ProgressTrack';
import { ActivityTab } from './ActivityTab';
import { DocumentsTab } from './DocumentsTab';
import { FollowUpTab } from './FollowUpTab';
import { OverviewTab } from './OverviewTab';

export type DetailTab = 'overview' | 'documents' | 'followup' | 'activity';

interface ApplicationDetailDrawerProps {
  detail: ApplicationDetailResponse | null;
  loading: boolean;
  activeTab: DetailTab;
  onTabChange: (tab: DetailTab) => void;
  settings: AppSettings | null;
  discovery: AiDiscoveryResult | null;
  onClose: () => void;
  onRefreshDetail: () => Promise<void>;
  onRetry: (override?: AiStageConfig) => Promise<void>;
  onUploadScreenshot: (file: File) => Promise<void>;
  onUpdateStatus: (stage: 'interview' | 'outcome', outcome?: ApplicationOutcome | null) => Promise<void>;
  onDelete: () => Promise<void>;
  onNotify: (message: string, kind?: 'info' | 'success' | 'error') => void;
}

export function ApplicationDetailDrawer({
  detail,
  loading,
  activeTab,
  onTabChange,
  settings,
  discovery,
  onClose,
  onRefreshDetail,
  onRetry,
  onUploadScreenshot,
  onUpdateStatus,
  onDelete,
  onNotify,
}: ApplicationDetailDrawerProps) {
  const [confirmDelete, setConfirmDelete] = useState(false);

  const app = detail?.application;

  return (
    <aside className="detail-drawer" aria-label="Detail lamaran">
      <div className="drawer-header">
        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12 }}>
          <div style={{ minWidth: 0 }}>
            <h2
              className="font-display"
              style={{
                fontSize: 22,
                fontWeight: 600,
                lineHeight: 1.15,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {app?.role_title || (loading ? 'Memuat…' : 'Lamaran')}
            </h2>
            <div style={{ fontSize: 13, color: 'var(--ink-secondary)', marginTop: 2 }}>
              {app?.company_name || '—'}
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
            {app && !confirmDelete && (
              <button
                type="button"
                className="btn-ghost btn-sm"
                title="Hapus lamaran"
                aria-label="Hapus lamaran"
                onClick={() => setConfirmDelete(true)}
              >
                <Trash2 size={14} />
              </button>
            )}
            <button
              type="button"
              className="btn-ghost btn-sm"
              aria-label="Tutup detail"
              onClick={onClose}
            >
              <X size={16} />
            </button>
          </div>
        </div>

        {confirmDelete && app && (
          <div
            className="banner banner-error"
            style={{
              marginTop: 10,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
            }}
          >
            <span style={{ fontSize: 12.5 }}>Hapus lamaran ini secara permanen?</span>
            <div style={{ display: 'flex', gap: 6 }}>
              <button
                type="button"
                className="btn-danger btn-sm"
                onClick={async () => {
                  setConfirmDelete(false);
                  await onDelete();
                }}
              >
                Hapus
              </button>
              <button
                type="button"
                className="btn-ghost btn-sm"
                onClick={() => setConfirmDelete(false)}
              >
                Batal
              </button>
            </div>
          </div>
        )}

        {app && (
          <div style={{ marginTop: 12, overflowX: 'auto' }}>
            <ProgressTrack application={app} compact />
          </div>
        )}
      </div>

      <nav className="drawer-tabs" role="tablist" aria-label="Bagian detail lamaran">
        {(
          [
            { key: 'overview', label: 'Overview' },
            { key: 'documents', label: 'Documents' },
            {
              key: 'followup',
              label:
                detail && detail.scheduled_emails.some((e) => e.status === 'missed')
                  ? 'Follow-up (!)'
                  : 'Follow-up',
            },
            { key: 'activity', label: 'Activity' },
          ] as { key: DetailTab; label: string }[]
        ).map((tab) => (
          <button
            key={tab.key}
            type="button"
            role="tab"
            aria-selected={activeTab === tab.key}
            className={`drawer-tab ${activeTab === tab.key ? 'is-active' : ''}`}
            onClick={() => onTabChange(tab.key)}
          >
            {tab.label}
          </button>
        ))}
      </nav>

      <div className="drawer-body">
        {loading && !detail ? (
          <div style={{ color: 'var(--ink-muted)', fontSize: 13 }}>Memuat detail lamaran…</div>
        ) : !detail ? (
          <div style={{ color: 'var(--ink-muted)', fontSize: 13 }}>Data lamaran tidak ditemukan.</div>
        ) : activeTab === 'overview' ? (
          <OverviewTab
            detail={detail}
            settings={settings}
            discovery={discovery}
            onRetry={onRetry}
            onUploadScreenshot={onUploadScreenshot}
            onUpdateStatus={onUpdateStatus}
            onGoToTab={(t) => onTabChange(t)}
          />
        ) : activeTab === 'documents' ? (
          <DocumentsTab
            detail={detail}
            settings={settings}
            discovery={discovery}
            onRefreshDetail={onRefreshDetail}
            onNotify={onNotify}
          />
        ) : activeTab === 'followup' ? (
          <FollowUpTab
            detail={detail}
            onRefreshDetail={onRefreshDetail}
            onNotify={onNotify}
          />
        ) : (
          <ActivityTab logs={detail.activity_logs} />
        )}
      </div>
    </aside>
  );
}
