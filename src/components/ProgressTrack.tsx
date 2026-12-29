import { Check } from 'lucide-react';
import type { ApplicationRecord, ApplicationStage } from '@shared/types';

export const STAGES: { key: ApplicationStage; label: string }[] = [
  { key: 'prepare', label: 'Siapkan' },
  { key: 'review', label: 'Review' },
  { key: 'ready', label: 'Siap' },
  { key: 'applied', label: 'Terkirim' },
  { key: 'interview', label: 'Interview' },
  { key: 'outcome', label: 'Hasil' },
];

const STAGE_INDEX: Record<ApplicationStage, number> = {
  prepare: 0,
  review: 1,
  ready: 2,
  applied: 3,
  interview: 4,
  outcome: 5,
};

function outcomeLabel(app: ApplicationRecord): string {
  if (app.outcome === 'accepted') return 'Diterima';
  if (app.outcome === 'rejected') return 'Ditolak';
  return 'Hasil';
}

interface ProgressTrackProps {
  application: ApplicationRecord;
  compact?: boolean;
}

export function ProgressTrack({ application, compact = false }: ProgressTrackProps) {
  const activeIdx = STAGE_INDEX[application.stage] ?? 0;

  let sublineText: string | null = null;
  let sublineClass = '';
  let dotClass = '';

  if (application.substatus === 'error') {
    sublineClass = 'is-error';
    dotClass = 'dot-error';
    if (application.error_code === 'login_wall') {
      sublineText = 'Link terhalang login · Unggah screenshot';
    } else if (application.error_code === 'model_unavailable') {
      sublineText = 'Model tidak tersedia · Pilih model lain';
    } else if (application.error_code === 'agent_offline' || application.error_code === 'agent_timeout') {
      sublineText = 'Laptop tidak merespons · Coba lagi atau ganti ke Cloud AI';
    } else if (application.error_code === 'unreadable') {
      sublineText = 'Input tidak terbaca · Ganti sumber atau retry';
    } else {
      sublineText = application.error_message || 'Kendala pada tahap ini · Retry tersedia';
    }
  } else if (application.substatus === 'waiting_agent') {
    sublineClass = application.active_device_name ? 'is-running' : 'is-waiting';
    dotClass = application.active_device_name ? 'dot-live' : 'dot-waiting';
    sublineText = application.active_device_name
      ? `Dijalankan di ${application.active_device_name}…`
      : application.activity_text || 'Menunggu laptop terhubung…';
  } else if (application.substatus === 'running') {
    sublineClass = 'is-running';
    dotClass = 'dot-live';
    sublineText = application.activity_text || 'Memproses…';
  } else if (application.substatus === 'waiting') {
    sublineClass = 'is-waiting';
    dotClass = 'dot-waiting';
    sublineText = application.waiting_action
      ? `Waiting · ${application.waiting_action}`
      : 'Waiting · Perlu tindakan';
  } else if (application.stage === 'prepare' && application.substatus === 'idle' && !application.job_data) {
    sublineClass = 'is-waiting';
    dotClass = 'dot-waiting';
    sublineText = application.activity_text || 'Disimpan di antrian · belum diproses';
  }

  return (
    <div className="progress-track-wrap">
      <div className="progress-nodes" role="list" aria-label="Progress lamaran">
        {STAGES.map((step, idx) => {
          const isSkipped = step.key === 'interview' && application.interview_skipped;
          const isDone =
            !isSkipped &&
            (idx < activeIdx || (step.key === 'outcome' && application.outcome === 'accepted'));
          const isActive = idx === activeIdx && !isSkipped;

          const classes = ['progress-step'];
          if (isSkipped) {
            classes.push('is-skipped');
          } else if (isActive) {
            classes.push('is-active');
            if (application.substatus === 'error') classes.push('is-error');
            else if (application.substatus === 'waiting') classes.push('is-waiting');
            if (step.key === 'outcome' && application.outcome === 'accepted') {
              classes.push('is-outcome-accepted');
            } else if (step.key === 'outcome' && application.outcome === 'rejected') {
              classes.push('is-outcome-rejected');
            }
          } else if (isDone) {
            classes.push('is-done');
          }

          const displayLabel = step.key === 'outcome' ? outcomeLabel(application) : step.label;
          const connectorDone = idx < activeIdx && !isSkipped;
          const connectorSkipped =
            step.key === 'applied' && application.interview_skipped;

          return (
            <div
              key={step.key}
              className="progress-node"
              role="listitem"
              aria-current={isActive ? 'step' : undefined}
            >
              <span
                className={classes.join(' ')}
                title={isSkipped ? 'Interview dilewati (langsung ditolak)' : undefined}
              >
                {isDone && !isActive && <Check size={12} strokeWidth={2.6} aria-hidden="true" />}
                <span>{displayLabel}</span>
                {isSkipped && (
                  <span style={{ fontSize: 10.5, textDecoration: 'none', color: 'var(--ink-faint)' }}>
                    (dilewati)
                  </span>
                )}
              </span>
              {idx < STAGES.length - 1 && (
                <span
                  aria-hidden="true"
                  className={`progress-connector ${
                    connectorSkipped ? 'is-skipped' : connectorDone ? 'is-done' : ''
                  }`}
                />
              )}
            </div>
          );
        })}
      </div>

      {!compact && (sublineText || application.company_data?.partial) && (
        <div className={`progress-subline ${sublineClass}`}>
          {sublineText ? (
            <>
              <span className={dotClass} aria-hidden="true" />
              <span
                style={{
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                  maxWidth: 520,
                }}
              >
                {sublineText}
              </span>
            </>
          ) : (
            <span style={{ color: 'var(--ink-muted)' }}>Info perusahaan sebagian</span>
          )}
        </div>
      )}
    </div>
  );
}
