import type { ApplicationRecord } from '@shared/types';
import { formatShortDate } from '../lib/format';
import { ProgressTrack } from './ProgressTrack';

interface ApplicationsTableProps {
  applications: ApplicationRecord[];
  selectedId: string | null;
  onSelect: (app: ApplicationRecord) => void;
  onOpenAdd: () => void;
  loading: boolean;
}

export function ApplicationsTable({
  applications,
  selectedId,
  onSelect,
  onOpenAdd,
  loading,
}: ApplicationsTableProps) {
  if (loading) {
    return (
      <div style={{ padding: '48px 28px', color: 'var(--ink-muted)', fontSize: 13 }}>
        Memuat daftar lamaran…
      </div>
    );
  }

  if (applications.length === 0) {
    return (
      <div
        style={{
          padding: '72px 28px',
          maxWidth: 520,
        }}
      >
        <h2
          className="font-display"
          style={{ fontSize: 28, fontWeight: 500, marginBottom: 10 }}
        >
          Belum ada lamaran.
        </h2>
        <p style={{ color: 'var(--ink-secondary)', margin: '0 0 20px', fontSize: 14 }}>
          Tempel satu link lowongan atau unggah screenshot. Aplikasi akan menyiapkan CV dan
          portfolio yang disesuaikan dari master Anda, lalu melacak progresnya di sini.
        </p>
        <button type="button" className="btn-primary" onClick={onOpenAdd}>
          + Add Application
        </button>
      </div>
    );
  }

  return (
    <table className="sheet-table" aria-label="Daftar lamaran">
      <thead>
        <tr>
          <th className="col-application">Application</th>
          <th className="col-date">Tanggal kirim</th>
          <th className="col-progress">Progress</th>
        </tr>
      </thead>
      <tbody>
        {applications.map((app) => {
          const isSelected = app.id === selectedId;
          const role = app.role_title || 'Memproses lowongan…';
          const company = app.company_name || '—';

          return (
            <tr
              key={app.id}
              className={isSelected ? 'row-selected' : undefined}
              onClick={() => onSelect(app)}
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onSelect(app);
                }
              }}
              aria-selected={isSelected}
            >
              <td className="col-application">
                <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                  <span
                    style={{
                      fontWeight: 600,
                      color: 'var(--ink)',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {role}{' '}
                    <span style={{ color: 'var(--ink-muted)', fontWeight: 400 }}>·</span>{' '}
                    <span style={{ fontWeight: 500, color: 'var(--ink-secondary)' }}>
                      {company}
                    </span>
                  </span>
                </div>
              </td>
              <td className="col-date">
                <span
                  className="font-mono-meta"
                  style={{
                    fontSize: 12.5,
                    color: app.applied_at ? 'var(--ink)' : 'var(--ink-muted)',
                  }}
                >
                  {formatShortDate(app.applied_at)}
                </span>
              </td>
              <td className="col-progress">
                <ProgressTrack application={app} />
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
