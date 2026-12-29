import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { DEFAULT_AI_STAGES, DEFAULT_VERCEL_AI_STAGES } from '../../shared/schemas.js';
import type {
  AiApiKeys,
  AiCli,
  AiDiscoveryOptions,
  AiDiscoveryResult,
  DiscoveredCliInfo,
  DiscoveredModel,
} from '../../shared/types.js';

const execFileAsync = promisify(execFile);

const LOCAL_CACHE_TTL_MS = 60_000;
const REMOTE_CATALOG_CACHE_TTL_MS = 5 * 60_000;

export type LocalAiCli = 'codex' | 'agy';
export type HttpAiCli = 'vercel-gateway' | 'gemini' | 'openai';

export function isHttpProvider(cli: AiCli): cli is HttpAiCli {
  return cli === 'vercel-gateway' || cli === 'gemini' || cli === 'openai';
}

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

let codexCliCache: CacheEntry<DiscoveredCliInfo> | null = null;
let agyCliCache: CacheEntry<DiscoveredCliInfo> | null = null;
let gatewayCatalogCache: CacheEntry<Array<{ id: string; label: string }>> | null = null;
let geminiCatalogCache: CacheEntry<{ keyHash: string; models: Array<{ id: string; label: string }> }> | null = null;
let openaiCatalogCache: CacheEntry<{ keyHash: string; models: Array<{ id: string; label: string }> }> | null = null;

function hashTokenHint(token: string): string {
  // Non-reversible short length + tail fingerprint strictly for in-memory cache keying
  return token ? `${token.length}:${token.slice(-4)}` : 'none';
}

/**
 * Error thrown whenever a selected CLI/provider or model is unavailable,
 * unconfigured, unauthorized, or unsupported. Callers MUST surface this error
 * instead of silently falling back to a different model.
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
      `Model "${requestedModel}" is not available on provider "${cli}".`;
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
 * Friendly label -> preferred CLI model ID aliases for local CLIs.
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
  'vercel-gateway': {},
  gemini: {},
  openai: {},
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

export const CURATED_GATEWAY_MODELS: Array<{ id: string; label: string }> = [
  { id: 'google/gemini-2.5-flash', label: 'Gemini 2.5 Flash (Google)' },
  { id: 'google/gemini-2.5-pro', label: 'Gemini 2.5 Pro (Google)' },
  { id: 'google/gemini-2.0-flash', label: 'Gemini 2.0 Flash (Google)' },
  { id: 'openai/gpt-4.1', label: 'GPT-4.1 (OpenAI)' },
  { id: 'openai/gpt-4.1-mini', label: 'GPT-4.1 Mini (OpenAI)' },
  { id: 'openai/gpt-4o', label: 'GPT-4o (OpenAI)' },
  { id: 'openai/gpt-4o-mini', label: 'GPT-4o Mini (OpenAI)' },
  { id: 'openai/o4-mini', label: 'o4-mini (OpenAI)' },
  { id: 'anthropic/claude-sonnet-4.5', label: 'Claude Sonnet 4.5 (Anthropic)' },
  { id: 'anthropic/claude-opus-4.5', label: 'Claude Opus 4.5 (Anthropic)' },
];

export const CURATED_GEMINI_MODELS: Array<{ id: string; label: string }> = [
  { id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash' },
  { id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro' },
  { id: 'gemini-2.5-flash-lite', label: 'Gemini 2.5 Flash Lite' },
  { id: 'gemini-2.0-flash', label: 'Gemini 2.0 Flash' },
  { id: 'gemini-2.0-flash-lite', label: 'Gemini 2.0 Flash Lite' },
];

export const CURATED_OPENAI_MODELS: Array<{ id: string; label: string }> = [
  { id: 'gpt-4.1', label: 'GPT-4.1' },
  { id: 'gpt-4.1-mini', label: 'GPT-4.1 Mini' },
  { id: 'gpt-4o', label: 'GPT-4o' },
  { id: 'gpt-4o-mini', label: 'GPT-4o Mini' },
  { id: 'o4-mini', label: 'o4-mini' },
  { id: 'gpt-5', label: 'GPT-5' },
  { id: 'gpt-5-mini', label: 'GPT-5 Mini' },
];

const DEFAULT_MODEL_IDS = new Set<string>([
  'gpt-6.3-astra',
  'gemini-4-neon-medium',
  'gemini-helium-medium',
  'google/gemini-2.5-flash',
  'openai/gpt-4.1',
  'gemini-2.5-flash',
  'gpt-4.1',
]);

function normalizeKey(value: string): string {
  return value.trim().toLowerCase().replace(/[\s_]+/g, ' ');
}

function normalizeCompact(value: string): string {
  return value.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
}

function mergeModels(
  cli: AiCli,
  available: boolean,
  ...lists: Array<Array<{ id: string; label: string }>>
): DiscoveredModel[] {
  const seen = new Set<string>();
  const merged: DiscoveredModel[] = [];
  for (const list of lists) {
    for (const item of list) {
      const id = item.id.trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      merged.push({
        id,
        label: item.label?.trim() || id,
        cli,
        available,
        is_default: DEFAULT_MODEL_IDS.has(id),
      });
    }
  }
  return merged;
}

export function clearDiscoveryCache(): void {
  codexCliCache = null;
  agyCliCache = null;
  gatewayCatalogCache = null;
  geminiCatalogCache = null;
  openaiCatalogCache = null;
}

export function isModelUnavailableText(text: string): boolean {
  const lower = text.toLowerCase();
  const patterns = [
    /model\s+["'`]?[\w./-]+["'`]?\s+(is\s+)?(not\s+found|unavailable|not\s+available|not\s+supported|does\s+not\s+exist)/i,
    /unknown\s+model/i,
    /invalid\s+model/i,
    /unsupported\s+model/i,
    /no\s+access\s+to\s+model/i,
    /not\s+authorized\s+.*model/i,
    /model_not_found/i,
    /model\s+capacity\s+exhausted/i,
    /quota\s+exceeded.*model/i,
    /invalid\s+api\s+key/i,
    /api\s+key\s+not\s+valid/i,
    /unauthorized/i,
  ];
  return patterns.some((re) => re.test(lower));
}

export interface HttpProviderCredentials {
  endpoint: string;
  token: string;
  authSource: string;
}

export function resolveHttpProviderCredentials(
  cli: HttpAiCli,
  apiKeys?: AiApiKeys,
  oidcToken?: string
): HttpProviderCredentials | null {
  if (cli === 'vercel-gateway') {
    const userKey = apiKeys?.vercel_gateway_key?.trim() ?? '';
    const envKey = process.env.AI_GATEWAY_API_KEY?.trim() ?? '';
    const reqOidc = oidcToken?.trim() ?? '';
    const envOidc = process.env.VERCEL_OIDC_TOKEN?.trim() ?? '';
    const token = userKey || envKey || reqOidc || envOidc;
    if (!token) return null;
    const authSource = userKey || envKey ? 'API Key' : 'OIDC Token';
    return {
      endpoint: 'https://ai-gateway.vercel.sh/v1/chat/completions',
      token,
      authSource,
    };
  }

  if (cli === 'gemini') {
    const token =
      apiKeys?.gemini_api_key?.trim() ||
      process.env.GEMINI_API_KEY?.trim() ||
      process.env.GOOGLE_API_KEY?.trim() ||
      '';
    if (!token) return null;
    return {
      endpoint: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
      token,
      authSource: 'API Key',
    };
  }

  const token = apiKeys?.openai_api_key?.trim() || process.env.OPENAI_API_KEY?.trim() || '';
  if (!token) return null;
  return {
    endpoint: 'https://api.openai.com/v1/chat/completions',
    token,
    authSource: 'API Key',
  };
}

/**
 * Locate a local CLI executable on PATH (plus common Windows install locations).
 */
export async function findExecutable(name: AiCli): Promise<string | null> {
  if (isHttpProvider(name)) return null;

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

    // Open ALL real models (skip only internal auto-review utility)
    const usable = parsed.models.filter(
      (m) =>
        typeof m.slug === 'string' &&
        m.slug.trim().length > 0 &&
        m.slug !== 'codex-auto-review'
    );
    if (usable.length === 0) return null;

    return usable.map((m) => {
      const id = m.slug!.trim();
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

async function discoverCodex(forceRefresh: boolean): Promise<DiscoveredCliInfo> {
  const now = Date.now();
  if (!forceRefresh && codexCliCache && codexCliCache.expiresAt > now) {
    return codexCliCache.value;
  }

  const executable = await findExecutable('codex');
  if (!executable) {
    const info: DiscoveredCliInfo = {
      cli: 'codex',
      installed: false,
      executable: null,
      version: null,
      models: [],
      error: 'codex CLI not found in PATH or default install location.',
    };
    codexCliCache = { value: info, expiresAt: now + LOCAL_CACHE_TTL_MS };
    return info;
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

  const info: DiscoveredCliInfo = {
    cli: 'codex',
    installed: true,
    executable,
    version,
    models,
    error: null,
  };
  codexCliCache = { value: info, expiresAt: now + LOCAL_CACHE_TTL_MS };
  return info;
}

async function discoverAgy(forceRefresh: boolean): Promise<DiscoveredCliInfo> {
  const now = Date.now();
  if (!forceRefresh && agyCliCache && agyCliCache.expiresAt > now) {
    return agyCliCache.value;
  }

  const executable = await findExecutable('agy');
  if (!executable) {
    const info: DiscoveredCliInfo = {
      cli: 'agy',
      installed: false,
      executable: null,
      version: null,
      models: [],
      error: 'agy CLI not found in PATH or default install location.',
    };
    agyCliCache = { value: info, expiresAt: now + LOCAL_CACHE_TTL_MS };
    return info;
  }

  const version = await readVersion(executable, ['--version']);
  try {
    const { stdout } = await execFileAsync(executable, ['models'], {
      timeout: 20_000,
      windowsHide: true,
      maxBuffer: 2 * 1024 * 1024,
    });
    const models = parseAgyModelsOutput(stdout);
    const info: DiscoveredCliInfo = {
      cli: 'agy',
      installed: true,
      executable,
      version,
      models,
      error: models.length === 0 ? 'agy models returned no parseable models.' : null,
    };
    agyCliCache = { value: info, expiresAt: now + LOCAL_CACHE_TTL_MS };
    return info;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const info: DiscoveredCliInfo = {
      cli: 'agy',
      installed: true,
      executable,
      version,
      models: [],
      error: `Failed to list agy models: ${message}`,
    };
    agyCliCache = { value: info, expiresAt: now + LOCAL_CACHE_TTL_MS };
    return info;
  }
}

async function fetchJsonWithTimeout(url: string, headers: Record<string, string>, timeoutMs = 6_000): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { headers, signal: controller.signal });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function discoverVercelGateway(
  forceRefresh: boolean,
  options?: AiDiscoveryOptions
): Promise<DiscoveredCliInfo> {
  const creds = resolveHttpProviderCredentials('vercel-gateway', options?.apiKeys, options?.oidcToken);
  const hasAuth = creds !== null;
  const now = Date.now();

  let liveModels: Array<{ id: string; label: string }> = [];
  if (!forceRefresh && gatewayCatalogCache && gatewayCatalogCache.expiresAt > now) {
    liveModels = gatewayCatalogCache.value;
  } else if (process.env.AI_RUNNER_MODE !== 'mock') {
    try {
      const headers: Record<string, string> = {};
      if (creds) headers.Authorization = `Bearer ${creds.token}`;
      const payload = (await fetchJsonWithTimeout('https://ai-gateway.vercel.sh/v1/models', headers)) as {
        data?: Array<{ id?: string; name?: string; type?: string }>;
      };
      if (Array.isArray(payload?.data)) {
        liveModels = payload.data
          .filter((m) => typeof m.id === 'string' && (!m.type || m.type === 'language'))
          .map((m) => ({
            id: m.id!.trim(),
            label: (m.name?.trim() || m.id!.trim()),
          }));
        if (liveModels.length > 0) {
          gatewayCatalogCache = { value: liveModels, expiresAt: now + REMOTE_CATALOG_CACHE_TTL_MS };
        }
      }
    } catch {
      // Gracefully fall back to curated catalog when remote fetch is unreachable
    }
  }

  const models = mergeModels('vercel-gateway', hasAuth, CURATED_GATEWAY_MODELS, liveModels);
  return {
    cli: 'vercel-gateway',
    installed: hasAuth || Boolean(process.env.VERCEL),
    executable: null,
    version: hasAuth ? `OIDC / API Key (${creds.authSource})` : 'Butuh AI_GATEWAY_API_KEY',
    models,
    error: hasAuth ? null : 'Set AI_GATEWAY_API_KEY (atau aktifkan Vercel OIDC) untuk memakai Vercel AI Gateway.',
  };
}

async function discoverGemini(
  forceRefresh: boolean,
  options?: AiDiscoveryOptions
): Promise<DiscoveredCliInfo> {
  const creds = resolveHttpProviderCredentials('gemini', options?.apiKeys, options?.oidcToken);
  const hasKey = creds !== null;
  const now = Date.now();
  const keyHash = hashTokenHint(creds?.token ?? '');

  let liveModels: Array<{ id: string; label: string }> = [];
  if (
    hasKey &&
    !forceRefresh &&
    geminiCatalogCache &&
    geminiCatalogCache.expiresAt > now &&
    geminiCatalogCache.value.keyHash === keyHash
  ) {
    liveModels = geminiCatalogCache.value.models;
  } else if (hasKey && process.env.AI_RUNNER_MODE !== 'mock') {
    try {
      const payload = (await fetchJsonWithTimeout(
        `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(creds.token)}`,
        {}
      )) as {
        models?: Array<{
          name?: string;
          displayName?: string;
          supportedGenerationMethods?: string[];
        }>;
      };
      if (Array.isArray(payload?.models)) {
        liveModels = payload.models
          .filter(
            (m) =>
              typeof m.name === 'string' &&
              (!m.supportedGenerationMethods || m.supportedGenerationMethods.includes('generateContent'))
          )
          .map((m) => {
            const id = m.name!.replace(/^models\//, '').trim();
            return {
              id,
              label: m.displayName?.trim() || id,
            };
          })
          .filter((m) => /gemini/i.test(m.id));
        if (liveModels.length > 0) {
          geminiCatalogCache = {
            value: { keyHash, models: liveModels },
            expiresAt: now + REMOTE_CATALOG_CACHE_TTL_MS,
          };
        }
      }
    } catch {
      // Never leak API key; fall back to curated Gemini catalog
    }
  }

  const models = mergeModels('gemini', hasKey, CURATED_GEMINI_MODELS, liveModels);
  return {
    cli: 'gemini',
    installed: hasKey,
    executable: null,
    version: hasKey ? 'API Key' : 'Butuh GEMINI_API_KEY',
    models,
    error: hasKey ? null : 'Tambahkan Google Gemini API Key di Settings atau env GEMINI_API_KEY.',
  };
}

async function discoverOpenAi(
  forceRefresh: boolean,
  options?: AiDiscoveryOptions
): Promise<DiscoveredCliInfo> {
  const creds = resolveHttpProviderCredentials('openai', options?.apiKeys, options?.oidcToken);
  const hasKey = creds !== null;
  const now = Date.now();
  const keyHash = hashTokenHint(creds?.token ?? '');

  let liveModels: Array<{ id: string; label: string }> = [];
  if (
    hasKey &&
    !forceRefresh &&
    openaiCatalogCache &&
    openaiCatalogCache.expiresAt > now &&
    openaiCatalogCache.value.keyHash === keyHash
  ) {
    liveModels = openaiCatalogCache.value.models;
  } else if (hasKey && process.env.AI_RUNNER_MODE !== 'mock') {
    try {
      const payload = (await fetchJsonWithTimeout('https://api.openai.com/v1/models', {
        Authorization: `Bearer ${creds.token}`,
      })) as {
        data?: Array<{ id?: string }>;
      };
      if (Array.isArray(payload?.data)) {
        const chatModelPattern = /^(gpt-|o1|o3|o4|chatgpt-)/i;
        const excludePattern = /(embedding|tts|whisper|audio|realtime|transcribe|image|dall-e|moderation|search)/i;
        liveModels = payload.data
          .filter((m) => typeof m.id === 'string' && chatModelPattern.test(m.id) && !excludePattern.test(m.id))
          .map((m) => ({ id: m.id!.trim(), label: m.id!.trim() }))
          .sort((a, b) => a.id.localeCompare(b.id));
        if (liveModels.length > 0) {
          openaiCatalogCache = {
            value: { keyHash, models: liveModels },
            expiresAt: now + REMOTE_CATALOG_CACHE_TTL_MS,
          };
        }
      }
    } catch {
      // Never leak API key; fall back to curated OpenAI catalog
    }
  }

  const models = mergeModels('openai', hasKey, CURATED_OPENAI_MODELS, liveModels);
  return {
    cli: 'openai',
    installed: hasKey,
    executable: null,
    version: hasKey ? 'API Key' : 'Butuh OPENAI_API_KEY',
    models,
    error: hasKey ? null : 'Tambahkan OpenAI API Key di Settings atau env OPENAI_API_KEY.',
  };
}

export async function discoverAiClis(
  forceRefresh = false,
  options?: AiDiscoveryOptions
): Promise<AiDiscoveryResult> {
  const isRemote = Boolean(process.env.VERCEL || process.env.K_SERVICE);
  const [gatewayInfo, geminiInfo, openaiInfo, codexInfo, agyInfo] = await Promise.all([
    discoverVercelGateway(forceRefresh, options),
    discoverGemini(forceRefresh, options),
    discoverOpenAi(forceRefresh, options),
    discoverCodex(forceRefresh),
    discoverAgy(forceRefresh),
  ]);

  const clis: DiscoveredCliInfo[] = isRemote
    ? [gatewayInfo, geminiInfo, openaiInfo, codexInfo, agyInfo]
    : [codexInfo, agyInfo, gatewayInfo, geminiInfo, openaiInfo];

  return {
    clis,
    defaults: isRemote ? DEFAULT_VERCEL_AI_STAGES : DEFAULT_AI_STAGES,
    checked_at: new Date().toISOString(),
  };
}

/**
 * Resolve a requested model (ID or friendly label) to a concrete model ID on
 * the chosen local CLI or cloud HTTP provider.
 *
 * STRICT RULE: Never silently fall back to another model or provider. Throws
 * ModelUnavailableError when credentials/CLI are missing or model is invalid.
 */
export async function resolveStageModel(
  cli: AiCli,
  requestedModel: string,
  options?: {
    discovery?: AiDiscoveryResult;
    isMockMode?: boolean;
    apiKeys?: AiApiKeys;
    oidcToken?: string;
  }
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
          : cli === 'vercel-gateway'
            ? mergeModels('vercel-gateway', true, CURATED_GATEWAY_MODELS.slice(0, 3))
            : cli === 'gemini'
              ? mergeModels('gemini', true, CURATED_GEMINI_MODELS.slice(0, 3))
              : cli === 'openai'
                ? mergeModels('openai', true, CURATED_OPENAI_MODELS.slice(0, 3))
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

  // Cloud HTTP providers check credentials strictly first (never silently fall back)
  if (isHttpProvider(cli)) {
    const creds = resolveHttpProviderCredentials(cli, options?.apiKeys, options?.oidcToken);
    if (!creds) {
      const keyHint =
        cli === 'vercel-gateway'
          ? 'AI_GATEWAY_API_KEY (or Vercel OIDC token)'
          : cli === 'gemini'
            ? 'GEMINI_API_KEY'
            : 'OPENAI_API_KEY';
      throw new ModelUnavailableError(
        cli,
        requestedModel,
        [],
        `Provider "${cli}" requires ${keyHint}. Configure it in Settings or environment variables.`
      );
    }

    if (!trimmed || /unavailable|nonexistent|missing[-_ ]?model/i.test(trimmed)) {
      throw new ModelUnavailableError(cli, requestedModel, []);
    }

    // Match catalog label/ID when available; otherwise accept any explicit valid model ID
    const catalogList =
      cli === 'vercel-gateway'
        ? CURATED_GATEWAY_MODELS
        : cli === 'gemini'
          ? CURATED_GEMINI_MODELS
          : CURATED_OPENAI_MODELS;
    const reqLower = normalizeKey(trimmed);
    const match = catalogList.find(
      (m) => normalizeKey(m.id) === reqLower || normalizeKey(m.label) === reqLower
    );
    if (match) {
      return {
        cli,
        modelId: match.id,
        modelLabel: match.label,
        executable: null,
      };
    }

    return {
      cli,
      modelId: trimmed,
      modelLabel: trimmed,
      executable: null,
    };
  }

  const discovery =
    options?.discovery ??
    (await discoverAiClis(false, {
      apiKeys: options?.apiKeys,
      oidcToken: options?.oidcToken,
    }));
  const cliInfo = discovery.clis.find((c) => c.cli === cli);

  if (!cliInfo || !cliInfo.installed) {
    throw new ModelUnavailableError(
      cli,
      requestedModel,
      [],
      `CLI "${cli}" is not installed or not accessible in this environment.`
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
