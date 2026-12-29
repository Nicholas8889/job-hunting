import { useEffect, useRef, useState } from 'react';
import { Play, Search, RotateCcw } from 'lucide-react';
import type { ApplicationOutcome, ApplicationRecord } from '@shared/types';
import { isApplicationQueued } from '../lib/aiProviders';
import { formatShortDate } from '../lib/format';
import { ProgressTrack, STAGES } from './ProgressTrack';

const outcomes = { ongoing: 'Ongoing', accepted: 'Diterima', rejected: 'Ditolak' };
const emptyFilters = { application: '', date: '', stage: '', status: '' };

function OutcomeSelect({ app, onChange }: {
  app: ApplicationRecord;
  onChange: ApplicationsTableProps['onOutcomeChange'];
}) {
  const [saving, setSaving] = useState(false);
  const running = app.substatus === 'running';
  return (
    <select
      className="outcome-select"
      data-status={app.outcome ?? 'ongoing'}
      aria-label={`Status ${app.role_title} di ${app.company_name}`}
      title={running ? 'Tunggu proses AI selesai' : 'Ubah status lamaran'}
      value={app.outcome ?? 'ongoing'}
      disabled={saving || running}
      onChange={async event => {
        const value = event.target.value;
        setSaving(true);
        try {
          await onChange(app.id, value === 'ongoing' ? null : value as ApplicationOutcome);
        } finally {
          setSaving(false);
        }
      }}
    >
      {Object.entries(outcomes).map(([key, text]) => <option key={key} value={key}>{text}</option>)}
    </select>
  );
}

interface ApplicationsTableProps {
  onOutcomeChange: (id: string, outcome: ApplicationOutcome | null) => Promise<void>;
  onProcessQueued?: (ids?: string[]) => Promise<void>;
  processingQueue?: boolean;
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
  onOutcomeChange,
  onProcessQueued,
  processingQueue = false,
  onOpenAdd,
  loading,
}: ApplicationsTableProps) {
  const [filters, setFilters] = useState(emptyFilters);
  const [query, setQuery] = useState('');
  const [modeFilter, setModeFilter] = useState<'all' | 'action' | 'queued'>('all');

  const search = useRef<HTMLInputElement>(null);
  useEffect(() => {
    function focusSearch(event: KeyboardEvent) {
      if (event.key !== '/' || event.ctrlKey || event.altKey || event.metaKey || event.isComposing) return;
      if (document.querySelector('[aria-modal="true"]') || selectedId) return;
      if (event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable]')) return;
      if (search.current) {
        event.preventDefault();
        search.current.focus();
        search.current.select();
      }
    }
    window.addEventListener('keydown', focusSearch);
    return () => window.removeEventListener('keydown', focusSearch);
  }, [selectedId]);

  if (loading) {
    return (
      <div style={{ padding: '48px 28px', color: 'var(--ink-muted)', fontSize: 13 }}>
        Memuat daftar lamaran…
      </div>
    );
  }

  if (applications.length === 0) {
    return (
      <div className="empty-sheet">
        <h2 className="font-display">Belum ada lamaran</h2>
        <p>
          Tempel link atau unggah screenshot lowongan sekarang — meskipun setup Master atau CLI
          belum selesai, link akan disimpan di antrian dulu.
        </p>
        <button type="button" className="btn-primary" onClick={onOpenAdd}>
          + Add Application
        </button>
      </div>
    );
  }

  const needsAction = (app: ApplicationRecord) =>
    app.substatus === 'waiting' || app.substatus === 'error';
  const terms = query.trim().toLowerCase().split(/\s+/);
  const matches = applications.filter(app => {
    const { application, date, stage, status } = filters;
    if (application && application !== app.company_name && application !== app.role_title) return false;
    if (date === 'sent' && !app.applied_at) return false;
    if (date === 'unsent' && app.applied_at) return false;
    if (date && date !== 'sent' && date !== 'unsent' && date !== app.applied_at) return false;
    if (stage && stage !== app.stage) return false;
    if (status && status !== (app.outcome ?? 'ongoing')) return false;
    const text = [
      app.role_title, app.company_name, app.source_value, app.applied_at, formatShortDate(app.applied_at),
      STAGES.find(s => s.key === app.stage)?.label, outcomes[app.outcome ?? 'ongoing'],
    ].join(' ').toLowerCase();
    return terms.every(term => text.includes(term));
  });

  const values = (key: 'role_title' | 'company_name' | 'applied_at') =>
    [...new Set(applications.map(app => app[key]).filter((v): v is string => !!v))].sort();
  const options = (key: 'role_title' | 'company_name') =>
    values(key).map(v => <option key={v} value={v}>{v}</option>);
  const columnFilter = (key: keyof typeof filters, label: string, choices: React.ReactNode) => (
    <th scope="col" className={`col-${key === 'stage' ? 'progress' : key}`}>
      <select
        aria-label={`Filter ${label}`}
        value={filters[key]}
        data-active={!!filters[key]}
        onChange={event => setFilters({ ...filters, [key]: event.target.value })}
      >
        <option value="">{label}</option>
        {choices}
      </select>
    </th>
  );
  const reset = () => {
    setFilters(emptyFilters);
    setQuery('');
    setModeFilter('all');
  };
  const filtered = query || modeFilter !== 'all' || Object.values(filters).some(Boolean);
  const pending = matches.filter(needsAction);
  const queued = matches.filter(isApplicationQueued);
  const totalQueued = applications.filter(isApplicationQueued);
  const rows = modeFilter === 'action' ? pending : modeFilter === 'queued' ? queued : matches;

  return (
    <>
      <div className="sheet-tools">
        <div role="group" aria-label="Filter lamaran">
          <button aria-pressed={modeFilter === 'all'} onClick={() => setModeFilter('all')}>
            Semua <b>{matches.length}</b>
          </button>
          <button aria-pressed={modeFilter === 'action'} onClick={() => setModeFilter('action')}>
            Perlu tindakan <b>{pending.length}</b>
          </button>
          {(totalQueued.length > 0 || modeFilter === 'queued') && (
            <button aria-pressed={modeFilter === 'queued'} onClick={() => setModeFilter('queued')}>
              Antrean <b>{queued.length}</b>
            </button>
          )}
        </div>
        {onProcessQueued && totalQueued.length > 0 && (
          <button
            type="button"
            className="btn-secondary btn-sm"
            disabled={processingQueue}
            onClick={() => void onProcessQueued()}
          >
            <Play size={12} />{' '}
            {processingQueue ? 'Memulai…' : `Proses antrian (${totalQueued.length})`}
          </button>
        )}
        {filtered && <button className="reset-filters" onClick={reset}><RotateCcw size={14} /> Reset filter</button>}
        <label>
          <Search size={17} aria-hidden="true" />
          <input ref={search} aria-keyshortcuts="/" type="search" placeholder="Cari posisi atau perusahaan" aria-label="Cari posisi atau perusahaan"
            value={query} onChange={event => setQuery(event.target.value)} />
          {!selectedId && !query && <kbd aria-hidden="true">/</kbd>}
        </label>
      </div>
      <table className="sheet-table" aria-label="Daftar lamaran">
        <thead>
          <tr>
            {columnFilter('application', 'Application', <>
              <optgroup label="Perusahaan">{options('company_name')}</optgroup>
              <optgroup label="Posisi">{options('role_title')}</optgroup>
            </>)}
            {columnFilter('date', 'Tanggal kirim', <>
              <option value="unsent">Belum dikirim</option>
              <option value="sent">Sudah dikirim</option>
              {values('applied_at').reverse().map(d => <option key={d} value={d}>{formatShortDate(d)}</option>)}
            </>)}
            {columnFilter('stage', 'Progress', STAGES.map(s =>
              <option key={s.key} value={s.key}>{s.label}</option>
            ))}
            {columnFilter('status', 'Status', Object.entries(outcomes).map(([key, text]) =>
              <option key={key} value={key}>{text}</option>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((app) => {
            const isSelected = app.id === selectedId;
            const isQueued = isApplicationQueued(app);
            const role = app.role_title || (isQueued ? 'Lowongan (belum diproses)' : 'Memproses lowongan…');
            const company = app.company_name || '—';

            return (
              <tr
                key={app.id}
                className={isSelected ? 'row-selected' : undefined}
                onClick={() => onSelect(app)}
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.target !== e.currentTarget) return;
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onSelect(app);
                  }
                }}
                aria-selected={isSelected}
              >
                <td className="col-application">
                  <strong>{role}</strong>
                  <span>{company}</span>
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
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                    <ProgressTrack application={app} />
                    {isQueued && onProcessQueued && (
                      <button
                        type="button"
                        className="btn-secondary btn-sm"
                        disabled={processingQueue}
                        onClick={(e) => {
                          e.stopPropagation();
                          void onProcessQueued([app.id]);
                        }}
                        style={{ flexShrink: 0 }}
                      >
                        <Play size={11} /> Proses
                      </button>
                    )}
                  </div>
                </td>
                <td className="col-status" onClick={e => e.stopPropagation()}>
                  <OutcomeSelect app={app} onChange={onOutcomeChange} />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {!rows.length && (
        <div className="no-results" role="status">
          Tidak ada lamaran yang cocok.
          <button className="btn-secondary" onClick={reset}>
            Tampilkan semua
          </button>
        </div>
      )}
    </>
  );
}
