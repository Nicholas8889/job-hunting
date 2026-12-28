import type { ActivityLogRecord } from '@shared/types';
import { formatLogDay, formatLogTime } from '../../lib/format';

interface ActivityTabProps {
  logs: ActivityLogRecord[];
}

export function ActivityTab({ logs }: ActivityTabProps) {
  if (logs.length === 0) {
    return (
      <div className="section-box">
        <div className="section-box-body" style={{ padding: 20, color: 'var(--ink-muted)', fontSize: 13 }}>
          Belum ada catatan aktivitas.
        </div>
      </div>
    );
  }

  // Group chronologically (newest first) by day
  const sorted = [...logs].sort(
    (a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()
  );

  const groups: { day: string; entries: ActivityLogRecord[] }[] = [];
  for (const log of sorted) {
    const day = formatLogDay(log.timestamp);
    const last = groups[groups.length - 1];
    if (last && last.day === day) {
      last.entries.push(log);
    } else {
      groups.push({ day, entries: [log] });
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {groups.map((group) => (
        <div key={group.day} className="section-box">
          <div className="section-box-header">
            <span className="section-box-title">{group.day}</span>
          </div>
          <div className="section-box-body" style={{ padding: 0 }}>
            <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
              {group.entries.map((entry, idx) => (
                <li
                  key={entry.id}
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '64px 1fr',
                    gap: 10,
                    padding: '9px 14px',
                    borderBottom:
                      idx < group.entries.length - 1 ? '1px solid var(--border-light)' : 'none',
                    fontSize: 13,
                  }}
                >
                  <span className="font-mono-meta" style={{ fontSize: 12, color: 'var(--ink-muted)' }}>
                    {formatLogTime(entry.timestamp)}
                  </span>
                  <span style={{ color: 'var(--ink)' }}>{entry.message}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      ))}
    </div>
  );
}
