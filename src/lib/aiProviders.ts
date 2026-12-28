import type { AiCli, DiscoveredModel } from '@shared/types';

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
  // Cloud providers use exact model IDs (e.g. google/gemini-2.5-flash, gpt-4.1).
  // Local CLIs accept either exact ID or friendly label cleanly.
  if (AI_PROVIDER_META[model.cli]?.kind === 'cloud') {
    return model.id;
  }
  return model.id || model.label;
}
