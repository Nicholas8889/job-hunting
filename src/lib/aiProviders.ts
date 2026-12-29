import type { AgentDevicePublic, AiCli, AiDiscoveryResult, ApplicationRecord, DiscoveredModel } from '@shared/types';

export const AI_PROVIDER_META: Record<
  AiCli,
  { label: string; shortLabel: string; kind: 'cloud' | 'local' }
> = {
  'vercel-gateway': {
    label: 'Vercel AI Gateway',
    shortLabel: 'Vercel AI Gateway',
    kind: 'cloud',
  },
  gemini: {
    label: 'Google Gemini API',
    shortLabel: 'Google Gemini',
    kind: 'cloud',
  },
  openai: {
    label: 'OpenAI API',
    shortLabel: 'OpenAI',
    kind: 'cloud',
  },
  codex: {
    label: 'Codex · codex exec',
    shortLabel: 'Codex',
    kind: 'local',
  },
  agy: {
    label: 'Antigravity · agy -p',
    shortLabel: 'Antigravity',
    kind: 'local',
  },
};

export const AI_PROVIDER_ORDER: AiCli[] = [
  'vercel-gateway',
  'gemini',
  'openai',
  'codex',
  'agy',
];

export function formatProviderLabel(cli: AiCli): string {
  return AI_PROVIDER_META[cli]?.label ?? cli;
}

export function formatModelOptionLabel(model: DiscoveredModel): string {
  const base =
    model.label && model.label !== model.id
      ? `${model.label} (${model.id})`
      : model.id || model.label;
  return model.available ? base : `${base} · belum aktif`;
}

export function pickPreferredModelValue(model: DiscoveredModel): string {
  if (AI_PROVIDER_META[model.cli]?.kind === 'cloud') {
    return model.id;
  }
  return model.id || model.label;
}

export function isApplicationBusy(app: Pick<ApplicationRecord, 'substatus'>): boolean {
  return app.substatus === 'running' || app.substatus === 'waiting_agent';
}

export function isApplicationQueued(
  app: Pick<ApplicationRecord, 'stage' | 'substatus' | 'job_data'>
): boolean {
  return app.stage === 'prepare' && app.substatus === 'idle' && !app.job_data;
}

export interface ProviderAvailability {
  status: 'ready' | 'offline_bridge' | 'cli_missing' | 'key_missing' | 'needs_bridge';
  badge: string;
  deviceName?: string;
  detail: string;
}

export function getProviderAvailability(
  cli: AiCli,
  discovery: AiDiscoveryResult | null,
  devices: AgentDevicePublic[]
): ProviderAvailability {
  const meta = AI_PROVIDER_META[cli];
  const info = discovery?.clis.find((c) => c.cli === cli);
  if (meta.kind === 'cloud') {
    if (info?.installed) {
      return { status: 'ready', badge: 'Tersedia', detail: 'Berjalan langsung di server cloud.' };
    }
    return {
      status: 'key_missing',
      badge: 'Butuh API Key',
      detail: 'Isi API key di Settings → AI.',
    };
  }

  const active = devices.filter((d) => d.status === 'active');
  const onlineWithCli = active.find(
    (d) => d.online && d.capabilities.clis.some((c) => c.id === cli && c.installed)
  );
  if (onlineWithCli) {
    return {
      status: 'ready',
      badge: `Via ${onlineWithCli.device_name}`,
      deviceName: onlineWithCli.device_name,
      detail: `Berjalan di laptop ${onlineWithCli.device_name}.`,
    };
  }
  const onlineAny = active.find((d) => d.online);
  if (onlineAny) {
    return {
      status: 'cli_missing',
      badge: `Tidak ditemukan di ${onlineAny.device_name}`,
      deviceName: onlineAny.device_name,
      detail: `${meta.shortLabel} belum terpasang di laptop ${onlineAny.device_name}.`,
    };
  }
  if (active.length > 0) {
    return {
      status: 'offline_bridge',
      badge: 'Laptop Offline (antre)',
      deviceName: active[0]!.device_name,
      detail: 'Tugas akan diantrekan sampai laptop companion aktif kembali.',
    };
  }
  if (info?.installed) {
    return { status: 'ready', badge: 'Tersedia Lokal', detail: 'Berjalan langsung di mesin ini.' };
  }
  return {
    status: 'needs_bridge',
    badge: 'Butuh Companion',
    detail: 'Hubungkan laptop dengan npx jh-bridge untuk menjalankan CLI lokal.',
  };
}
