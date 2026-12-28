import { ChevronDown, ChevronRight } from 'lucide-react';
import { useState } from 'react';
import type { AiCli, AiDiscoveryResult, AiStageConfig } from '@shared/types';
import {
  AI_PROVIDER_ORDER,
  formatModelOptionLabel,
  formatProviderLabel,
  pickPreferredModelValue,
} from '../lib/aiProviders';

interface AiOverridePickerProps {
  label?: string;
  defaultConfig: AiStageConfig;
  discovery: AiDiscoveryResult | null;
  value: AiStageConfig | null;
  onChange: (next: AiStageConfig | null) => void;
  defaultExpanded?: boolean;
  compact?: boolean;
}

export function AiOverridePicker({
  label = 'Ganti Provider / Model khusus proses ini',
  defaultConfig,
  discovery,
  value,
  onChange,
  defaultExpanded = false,
  compact = false,
}: AiOverridePickerProps) {
  const [expanded, setExpanded] = useState(defaultExpanded);

  const activeConfig = value ?? defaultConfig;
  const cliInfo = discovery?.clis.find((c) => c.cli === activeConfig.cli);
  // Show ALL discovered models (never filter down to only Astra or only available)
  const displayModels = cliInfo?.models ?? [];

  const handleCliChange = (nextCli: AiCli) => {
    const info = discovery?.clis.find((c) => c.cli === nextCli);
    const chosen =
      info?.models.find((m) => m.available && m.is_default) ??
      info?.models.find((m) => m.is_default) ??
      info?.models.find((m) => m.available) ??
      info?.models[0];
    const firstModel = chosen ? pickPreferredModelValue(chosen) : defaultConfig.model;
    onChange({ cli: nextCli, model: firstModel });
  };

  const handleModelChange = (nextModel: string) => {
    onChange({ cli: activeConfig.cli, model: nextModel });
  };

  const matchesActiveModel = displayModels.some(
    (m) => m.id === activeConfig.model || m.label === activeConfig.model
  );

  return (
    <div
      className="section-box"
      style={{
        borderColor: value ? 'var(--blue)' : 'var(--border-grid)',
        background: value ? 'var(--blue-bg)' : 'var(--bg-subtle)',
      }}
    >
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        style={{
          width: '100%',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          padding: compact ? '7px 10px' : '9px 12px',
          background: 'transparent',
          border: 'none',
          cursor: 'pointer',
          fontSize: 12,
          fontWeight: 600,
          color: value ? 'var(--blue)' : 'var(--ink-secondary)',
          textAlign: 'left',
        }}
      >
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
          {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          {label}
        </span>
        <span className="font-mono-meta" style={{ fontSize: 11, fontWeight: 500 }}>
          {value
            ? `${value.cli} · ${value.model}`
            : `Default (${defaultConfig.cli} · ${defaultConfig.model})`}
        </span>
      </button>

      {expanded && (
        <div
          style={{
            padding: compact ? '10px' : '12px',
            borderTop: '1px solid var(--border-light)',
            background: 'var(--bg)',
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
          }}
        >
          <div style={{ display: 'grid', gridTemplateColumns: '190px 1fr', gap: 10 }}>
            <div>
              <label className="field-label">Provider</label>
              <select
                className="field-select"
                value={activeConfig.cli}
                onChange={(e) => handleCliChange(e.target.value as AiCli)}
              >
                {AI_PROVIDER_ORDER.map((cliKey) => {
                  const info = discovery?.clis.find((c) => c.cli === cliKey);
                  const suffix =
                    info && !info.installed ? ' (belum aktif)' : '';
                  return (
                    <option key={cliKey} value={cliKey}>
                      {formatProviderLabel(cliKey)}
                      {suffix}
                    </option>
                  );
                })}
              </select>
            </div>
            <div>
              <label className="field-label">Model ({displayModels.length})</label>
              <select
                className="field-select"
                value={activeConfig.model}
                onChange={(e) => handleModelChange(e.target.value)}
              >
                {!matchesActiveModel && (
                  <option value={activeConfig.model}>{activeConfig.model}</option>
                )}
                {displayModels.map((m) => (
                  <option key={m.id} value={pickPreferredModelValue(m)}>
                    {formatModelOptionLabel(m)}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <span style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>
              Hanya berlaku untuk proses ini. Pengaturan default di Settings tidak berubah.
            </span>
            {value && (
              <button
                type="button"
                className="btn-ghost btn-sm"
                onClick={() => onChange(null)}
              >
                Reset default
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
