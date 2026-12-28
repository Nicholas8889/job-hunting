import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { DEFAULT_AI_STAGES } from '../../shared/schemas.js';
import type {
  AiCli,
  AiDiscoveryResult,
  DiscoveredCliInfo,
  DiscoveredModel,
} from '../../shared/types.js';

const execFileAsync = promisify(execFile);

const CACHE_TTL_MS = 60_000;

interface DiscoveryCache {
  result: AiDiscoveryResult;
  expiresAt: number;
}

let discoveryCache: DiscoveryCache | null = null;

/**
 * Error thrown whenever a selected CLI or model is unavailable, unauthorized,
 * or unsupported. Callers MUST surface this error instead of silently falling
 * back to a different model.
 */
export class ModelUnavailableError extends Error {
  public readonly code = 'model_unavailable' as const;
  public readonly cli: AiCli;
  public readonly requestedModel: string;
  public readonly availableModels: DiscoveredModel[];

  constructor(
    cli: AiCli,
    requestedModel: string,
    availableModels: DiscoveredModel[],
    reason?: string
  ) {
    const alternatives = availableModels
      .filter((m) => m.available)
      .slice(0, 6)
      .map((m) => m.label)
      .join(', ');
    const baseMsg =
      reason ??
      `Model "${requestedModel}" is not available on CLI "${cli}".`;
    const fullMsg = alternatives
      ? `${baseMsg} Available alternatives: ${alternatives}.`
      : `${baseMsg} No available models detected for "${cli}".`;
    super(fullMsg);
    this.name = 'ModelUnavailableError';
    this.cli = cli;
    this.requestedModel = requestedModel;
    this.availableModels = availableModels;
  }
}

/**
 * Friendly label -> preferred CLI model ID aliases.
 * Used to resolve human-readable defaults from REQUIREMENTS.md Section 6
 * to concrete installed model IDs while preserving full user choice.
 */
export const MODEL_ALIASES: Record<AiCli, Record<string, string[]>> = {
  codex: {
    'gpt-6.3 astra': ['gpt-6.3-astra', 'GPT-6.3-Astra'],
    'gpt-6.3-astra': ['gpt-6.3-astra', 'GPT-6.3-Astra'],
    'gpt-6.2 astra': ['gpt-6.2-astra', 'GPT-6.2-Astra'],
    'gpt-6.2 sol': ['gpt-6.2-sol', 'GPT-6.2-Sol'],
    'gpt-6.1 terra': ['gpt-6.1-terra', 'GPT-6.1 Terra'],
    'gpt-6.1 sol': ['gpt-6.1-sol', 'GPT-6.1-Sol'],
    'gpt-6 astra': ['gpt-6-astra', 'GPT-6-Astra'],
    'gpt-6 sol': ['gpt-6-sol', 'GPT-6-Sol'],
    'gpt-6 luna': ['gpt-6-luna', 'GPT-6-Luna'],
  },
  agy: {
    'gemini neon': [
      'gemini-4-neon-medium',
      'gemini-4-neon-high',
      'gemini-4-neon-low',
      'gemini-4-neon-xhigh',
    ],
    'gemini helium': [
      'gemini-helium-medium',
      'gemini-helium-high',
      'gemini-helium-low',
      'gemini-helium-xhigh',
    ],
    'gemini carbon': [
      'gemini-4-carbon-medium',
      'gemini-4-carbon-high',
      'gemini-4-carbon-low',
    ],
    'gemini hydrogen': [
      'gemini-4-hydrogen-medium',
      'gemini-4-hydrogen-high',
      'gemini-4-hydrogen-low',
      'gemini-4-hydrogen-xhigh',
    ],
    'orchestrator neon': ['gemini-pro-orchestrator-neon'],
    'orchestrator carbon': ['gemini-pro-orchestrator'],
    'claude opus 5.5': ['claude-opus-5-5-medium', 'claude-opus-5-5-high', 'claude-opus-5-5-low'],
    'claude sonnet 5.5': ['claude-sonnet-5-5-medium', 'claude-sonnet-5-5-high', 'claude-sonnet-5-5-low'],
  },
};

const DEFAULT_CODEX_FALLBACK_MODELS: Array<{ id: string; label: string }> = [
  { id: 'gpt-6.3-astra', label: 'GPT-6.3 Astra' },
  { id: 'gpt-6.2-astra', label: 'GPT-6.2 Astra' },
  { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol' },
  { id: 'gpt-6.1-terra', label: 'GPT-6.1 Terra' },
  { id: 'gpt-6.1-sol', label: 'GPT-6.1 Sol' },
  { id: 'gpt-6-astra', label: 'GPT-6 Astra' },
  { id: 'gpt-6-sol', label: 'GPT-6 Sol' },
  { id: 'gpt-6-luna', label: 'GPT-6 Luna' },
];

const DEFAULT_MODEL_IDS = new Set<string>([
  'gpt-6.3-astra',
  'gemini-4-neon-medium',
  'gemini-helium-medium',
]);

function normalizeKey(value: string): string {
  return value.trim().toLowerCase().replace(/[\s_]+/g, ' ');
}

function normalizeCompact(value: string): string {
  return value.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
}

export function clearDiscoveryCache(): void {
  discoveryCache = null;
}

export function isModelUnavailableText(text: string): boolean {
  const lower = text.toLowerCase();
  const patterns = [
    /model\s+["'`]?[\w.-]+["'`]?\s+(is\s+)?(not\s+found|unavailable|not\s+available|not\s+supported|does\s+not\s+exist)/i,
    /unknown\s+model/i,
    /invalid\s+model/i,
    /unsupported\s+model/i,
    /no\s+access\s+to\s+model/i,
    /not\s+authorized\s+.*model/i,
    /model_not_found/i,
    /model\s+capacity\s+exhausted/i,
    /quota\s+exceeded.*model/i,
  ];
  return patterns.some((re) => re.test(lower));
}

/**
 * Locate an executable on PATH (plus common Windows install locations).
 */
export async function findExecutable(name: AiCli): Promise<string | null> {
  const isWin = process.platform === 'win32';
  const lookupCmd = isWin ? 'where.exe' : 'which';

  try {
    const { stdout } = await execFileAsync(lookupCmd, [name], {
      timeout: 5_000,
      windowsHide: true,
    });
    const first = stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l.length > 0 && existsSync(l));
    if (first) return first;
  } catch {
    // Fall through to known Windows install paths
  }

  if (isWin) {
    const localAppData = process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local');
    const candidates =
      name === 'codex'
        ? [join(localAppData, 'Programs', 'OpenAI', 'Codex', 'bin', 'codex.exe')]
        : [join(localAppData, 'agy', 'bin', 'agy.exe')];
    for (const candidate of candidates) {
      if (existsSync(candidate)) return candidate;
    }
  }

  return null;
}

async function readVersion(executable: string, args: string[]): Promise<string | null> {
  try {
    const { stdout, stderr } = await execFileAsync(executable, args, {
      timeout: 8_000,
      windowsHide: true,
    });
    const line = `${stdout}\n${stderr}`
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l.length > 0);
    return line ?? null;
  } catch {
    return null;
  }
}

interface CodexCacheEntry {
  slug?: string;
  display_name?: string;
  visibility?: string;
}

function loadCodexModelsFromCache(): DiscoveredModel[] | null {
  const codexHome = process.env.CODEX_HOME ?? join(homedir(), '.codex');
  const cachePath = join(codexHome, 'models_cache.json');
  if (!existsSync(cachePath)) return null;

  try {
    const raw = readFileSync(cachePath, 'utf-8');
    const parsed = JSON.parse(raw) as { models?: CodexCacheEntry[] };
    if (!Array.isArray(parsed.models)) return null;

    const visible = parsed.models.filter(
      (m) => typeof m.slug === 'string' && m.slug.length > 0 && m.visibility !== 'hide'
    );
    if (visible.length === 0) return null;

    return visible.map((m) => {
      const id = m.slug as string;
      const rawLabel = (m.display_name ?? id).trim();
      const label = id === 'gpt-6.3-astra' ? 'GPT-6.3 Astra' : rawLabel;
      return {
        id,
        label,
        cli: 'codex' as const,
        available: true,
        is_default: DEFAULT_MODEL_IDS.has(id),
      };
    });
  } catch {
    return null;
  }
}

/**
 * Parse tab-separated output of `agy models`.
 * Example line: `gemini-4-neon-medium\tGemini Neon (Medium)`
 */
export function parseAgyModelsOutput(stdout: string): DiscoveredModel[] {
  const models: DiscoveredModel[] = [];
  const seen = new Set<string>();

  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || /^fetching\s+/i.test(line)) continue;

    const tabIdx = line.indexOf('\t');
    let id: string;
    let label: string;
    if (tabIdx !== -1) {
      id = line.slice(0, tabIdx).trim();
      label = line.slice(tabIdx + 1).trim() || id;
    } else {
      const parts = line.split(/\s{2,}/);
      id = (parts[0] ?? '').trim();
      label = (parts[1] ?? id).trim();
    }

    if (!id || !/^[a-z0-9][a-z0-9._-]*$/i.test(id)) continue;
    if (seen.has(id)) continue;
    seen.add(id);

    models.push({
      id,
      label,
      cli: 'agy',
      available: true,
      is_default: DEFAULT_MODEL_IDS.has(id),
    });
  }

  return models;
}

async function discoverCodex(): Promise<DiscoveredCliInfo> {
  const executable = await findExecutable('codex');
  if (!executable) {
    return {
      cli: 'codex',
      installed: false,
      executable: null,
      version: null,
      models: [],
      error: 'codex CLI not found in PATH or default install location.',
    };
  }

  const version = await readVersion(executable, ['exec', '--version']);
  const cachedModels = loadCodexModelsFromCache();
  const models: DiscoveredModel[] =
    cachedModels ??
    DEFAULT_CODEX_FALLBACK_MODELS.map((m) => ({
      id: m.id,
      label: m.label,
      cli: 'codex' as const,
      available: true,
      is_default: DEFAULT_MODEL_IDS.has(m.id),
    }));

  return {
    cli: 'codex',
    installed: true,
    executable,
    version,
    models,
    error: null,
  };
}

async function discoverAgy(): Promise<DiscoveredCliInfo> {
  const executable = await findExecutable('agy');
  if (!executable) {
    return {
      cli: 'agy',
      installed: false,
      executable: null,
      version: null,
      models: [],
      error: 'agy CLI not found in PATH or default install location.',
    };
  }

  const version = await readVersion(executable, ['--version']);
  try {
    const { stdout } = await execFileAsync(executable, ['models'], {
      timeout: 20_000,
      windowsHide: true,
      maxBuffer: 2 * 1024 * 1024,
    });
    const models = parseAgyModelsOutput(stdout);
    return {
      cli: 'agy',
      installed: true,
      executable,
      version,
      models,
      error: models.length === 0 ? 'agy models returned no parseable models.' : null,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      cli: 'agy',
      installed: true,
      executable,
      version,
      models: [],
      error: `Failed to list agy models: ${message}`,
    };
  }
}

export async function discoverAiClis(forceRefresh = false): Promise<AiDiscoveryResult> {
  const now = Date.now();
  if (!forceRefresh && discoveryCache && discoveryCache.expiresAt > now) {
    return discoveryCache.result;
  }

  const [codexInfo, agyInfo] = await Promise.all([discoverCodex(), discoverAgy()]);
  const result: AiDiscoveryResult = {
    clis: [codexInfo, agyInfo],
    defaults: DEFAULT_AI_STAGES,
    checked_at: new Date().toISOString(),
  };

  discoveryCache = {
    result,
    expiresAt: now + CACHE_TTL_MS,
  };
  return result;
}

/**
 * Resolve a requested model (ID or friendly label like "Gemini Neon" or
 * "GPT-6.3 Astra") to a concrete installed model ID on the given CLI.
 *
 * STRICT RULE: Never silently fall back to another model. Throws
 * ModelUnavailableError if the CLI is missing or the requested model does not
 * match any available model.
 */
export async function resolveStageModel(
  cli: AiCli,
  requestedModel: string,
  options?: { discovery?: AiDiscoveryResult; isMockMode?: boolean }
): Promise<{ cli: AiCli; modelId: string; modelLabel: string; executable: string | null }> {
  const trimmed = requestedModel.trim();
  const isMock = options?.isMockMode ?? process.env.AI_RUNNER_MODE === 'mock';

  if (isMock) {
    const forcedUnavailable = (process.env.MOCK_UNAVAILABLE_MODEL ?? '')
      .split(',')
      .map((s) => normalizeKey(s))
      .filter(Boolean);
    const reqKey = normalizeKey(trimmed);
    if (
      !trimmed ||
      /unavailable|nonexistent|missing[-_ ]?model/i.test(trimmed) ||
      forcedUnavailable.includes(reqKey)
    ) {
      const mockAlternatives: DiscoveredModel[] =
        cli === 'codex'
          ? DEFAULT_CODEX_FALLBACK_MODELS.slice(0, 3).map((m) => ({
              id: m.id,
              label: m.label,
              cli: 'codex',
              available: true,
              is_default: m.id === 'gpt-6.3-astra',
            }))
          : [
              { id: 'gemini-4-neon-medium', label: 'Gemini Neon (Medium)', cli: 'agy', available: true, is_default: true },
              { id: 'gemini-helium-medium', label: 'Gemini Helium (Medium)', cli: 'agy', available: true, is_default: true },
            ];
      throw new ModelUnavailableError(cli, requestedModel, mockAlternatives);
    }

    const aliasCandidates = MODEL_ALIASES[cli][reqKey];
    return {
      cli,
      modelId: aliasCandidates?.[0] ?? trimmed,
      modelLabel: trimmed,
      executable: null,
    };
  }

  const discovery = options?.discovery ?? (await discoverAiClis());
  const cliInfo = discovery.clis.find((c) => c.cli === cli);

  if (!cliInfo || !cliInfo.installed) {
    throw new ModelUnavailableError(
      cli,
      requestedModel,
      [],
      `CLI "${cli}" is not installed or not accessible locally.`
    );
  }

  const available = cliInfo.models.filter((m) => m.available);
  if (available.length === 0) {
    throw new ModelUnavailableError(
      cli,
      requestedModel,
      [],
      cliInfo.error ?? `No models are available for CLI "${cli}".`
    );
  }

  const reqLower = normalizeKey(trimmed);
  const reqCompact = normalizeCompact(trimmed);

  // 1. Exact ID or label match (case-insensitive)
  const exact = available.find(
    (m) =>
      normalizeKey(m.id) === reqLower ||
      normalizeKey(m.label) === reqLower ||
      normalizeCompact(m.id) === reqCompact ||
      normalizeCompact(m.label) === reqCompact
  );
  if (exact) {
    return {
      cli,
      modelId: exact.id,
      modelLabel: exact.label,
      executable: cliInfo.executable,
    };
  }

  // 2. Friendly alias match (e.g. "Gemini Neon" -> "gemini-4-neon-medium")
  const aliasCandidates = MODEL_ALIASES[cli][reqLower] ?? [];
  for (const candidate of aliasCandidates) {
    const found = available.find(
      (m) =>
        normalizeKey(m.id) === normalizeKey(candidate) ||
        normalizeKey(m.label) === normalizeKey(candidate)
    );
    if (found) {
      return {
        cli,
        modelId: found.id,
        modelLabel: found.label,
        executable: cliInfo.executable,
      };
    }
  }

  // 3. No match found -> FAIL LOUDLY (never silently fall back!)
  throw new ModelUnavailableError(cli, requestedModel, available);
}
