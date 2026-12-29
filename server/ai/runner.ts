import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { z } from 'zod';
import { zodToJsonSchema } from 'zod-to-json-schema';
import type { AiApiKeys, AiCli, AiStage } from '../../shared/types.js';
import {
  isHttpProvider,
  isModelUnavailableText,
  ModelUnavailableError,
  resolveHttpProviderCredentials,
  resolveStageModel,
} from './discovery.js';
import type { HttpAiCli } from './discovery.js';

export interface AiStageRequest<T> {
  stage: AiStage;
  cli: AiCli;
  model: string;
  prompt: string;
  schema: z.ZodType<T, z.ZodTypeDef, unknown>;
  schemaName: string;
  webSearch?: boolean;
  imagePaths?: string[];
  timeoutMs?: number;
  apiKeys?: AiApiKeys;
  oidcToken?: string;
  runner?: AiRunnerFn;
}

export interface AiStageResult<T> {
  data: T;
  cli: AiCli;
  model: string;
  modelLabel: string;
  raw?: string;
}

export type AiRunnerFn = (params: {
  stage: AiStage;
  cli: AiCli;
  modelId: string;
  modelLabel: string;
  executable: string | null;
  prompt: string;
  schemaJson: Record<string, unknown>;
  schemaName: string;
  webSearch: boolean;
  imagePaths: string[];
  timeoutMs: number;
  args: string[];
}) => Promise<string>;

let customMockRunner: AiRunnerFn | null = null;

/**
 * Inject a custom runner (e.g. from unit/integration tests).
 * Pass null to restore normal CLI / AI_RUNNER_MODE behavior.
 */
export function setMockAiRunner(fn: AiRunnerFn | null): void {
  customMockRunner = fn;
}

/**
 * Strip all email / SMTP credentials from subprocess environment so AI CLIs
 * NEVER have access to email-sending credentials.
 */
export function buildSanitizedEnv(baseEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const sanitized: NodeJS.ProcessEnv = {};
  const blockedKeyPattern = /(smtp|mail|gmail|app_password|email_pass|imap|pop3|sendgrid|resend)/i;
  for (const [key, value] of Object.entries(baseEnv)) {
    if (blockedKeyPattern.test(key)) continue;
    sanitized[key] = value;
  }
  return sanitized;
}

function normalizeForStrictJsonSchema(
  node: unknown,
  path: string[],
  recordStringPaths: string[][]
): unknown {
  if (Array.isArray(node)) {
    return node.map((item) => normalizeForStrictJsonSchema(item, path, recordStringPaths));
  }
  if (!node || typeof node !== 'object') {
    return node;
  }

  const obj = { ...(node as Record<string, unknown>) };
  delete obj.default;

  if (obj.type === 'object' && obj.properties && typeof obj.properties === 'object') {
    const props = obj.properties as Record<string, unknown>;
    const normalizedProps: Record<string, unknown> = {};
    for (const [key, propSchema] of Object.entries(props)) {
      normalizedProps[key] = normalizeForStrictJsonSchema(propSchema, [...path, key], recordStringPaths);
    }
    obj.properties = normalizedProps;
    obj.required = Object.keys(normalizedProps);
    obj.additionalProperties = false;
    return obj;
  }

  // Open-ended z.record(...) objects are rejected by OpenAI/Codex strict structured outputs.
  // Encode them as JSON strings on the wire and transparently JSON.parse them back before Zod validation.
  if (obj.type === 'object' && !obj.properties && obj.additionalProperties !== false) {
    recordStringPaths.push(path);
    const desc = typeof obj.description === 'string' && obj.description.trim().length > 0
      ? `${obj.description} (Encode as a valid JSON object string, e.g. "{}")`
      : 'Encode this flexible object as a valid JSON object string (e.g. "{}").';
    return {
      type: 'string',
      description: desc,
    };
  }

  if (obj.items !== undefined) {
    obj.items = normalizeForStrictJsonSchema(obj.items, [...path, '*'], recordStringPaths);
  }
  for (const combo of ['anyOf', 'oneOf', 'allOf'] as const) {
    if (Array.isArray(obj[combo])) {
      obj[combo] = (obj[combo] as unknown[]).map((branch) =>
        normalizeForStrictJsonSchema(branch, path, recordStringPaths)
      );
    }
  }
  return obj;
}

export function hydrateRecordStrings(value: unknown, recordStringPaths: string[][]): unknown {
  if (!value || typeof value !== 'object' || recordStringPaths.length === 0) {
    return value;
  }
  const cloned = structuredClone(value) as Record<string, unknown>;
  for (const path of recordStringPaths) {
    if (path.length === 0) continue;
    let cursor: Record<string, unknown> = cloned;
    let valid = true;
    for (let i = 0; i < path.length - 1; i++) {
      const key = path[i]!;
      const next = cursor[key];
      if (!next || typeof next !== 'object' || Array.isArray(next)) {
        valid = false;
        break;
      }
      cursor = next as Record<string, unknown>;
    }
    if (!valid) continue;
    const leafKey = path[path.length - 1]!;
    const leafVal = cursor[leafKey];
    if (typeof leafVal === 'string') {
      const trimmed = leafVal.trim();
      if (!trimmed) {
        cursor[leafKey] = {};
      } else {
        const parsed = tryJsonParse(trimmed);
        if (parsed.ok && parsed.value && typeof parsed.value === 'object' && !Array.isArray(parsed.value)) {
          cursor[leafKey] = parsed.value;
        }
      }
    }
  }
  return cloned;
}

export function createStrictCliSchema(
  zodSchema: z.ZodTypeAny,
  name: string
): { schema: Record<string, unknown>; recordStringPaths: string[][] } {
  const base = createJsonSchemaForCli(zodSchema, name);
  const recordStringPaths: string[][] = [];
  const normalized = normalizeForStrictJsonSchema(base, [], recordStringPaths) as Record<string, unknown>;
  if (!normalized.$schema) {
    normalized.$schema = 'http://json-schema.org/draft-07/schema#';
  }
  return { schema: normalized, recordStringPaths };
}

function formatCliErrorOutput(stderr: string, stdout: string): string {
  const combined = `${stderr}\n${stdout}`.trim();
  const errorLines = combined
    .split(/\r?\n/)
    .filter((line) => /^\s*(ERROR:|error:|fatal:|invalid_json_schema)/i.test(line));
  if (errorLines.length > 0) {
    return errorLines.slice(-4).join(' | ').slice(0, 800);
  }
  return combined.length > 800 ? combined.slice(-800) : combined;
}

/**
 * Convert a Zod schema into a clean JSON Schema Draft-07 object suitable for
 * `codex exec --output-schema` and `agy -p --json-schema`.
 */
export function createJsonSchemaForCli(
  zodSchema: z.ZodTypeAny,
  name: string
): Record<string, unknown> {
  const generated = zodToJsonSchema(zodSchema, {
    name,
    target: 'jsonSchema7',
    $refStrategy: 'none',
  }) as Record<string, unknown>;

  // Unwrap top-level definitions wrapper produced when `name` is set
  let root: Record<string, unknown> = generated;
  if (
    typeof generated.$ref === 'string' &&
    generated.definitions &&
    typeof generated.definitions === 'object'
  ) {
    const defKey = generated.$ref.replace(/^#\/definitions\//, '');
    const defs = generated.definitions as Record<string, unknown>;
    if (defs[defKey] && typeof defs[defKey] === 'object') {
      root = { ...(defs[defKey] as Record<string, unknown>) };
    }
  }

  if (!root.$schema) {
    root.$schema = 'http://json-schema.org/draft-07/schema#';
  }
  return root;
}

/**
 * Build exact argument array for `codex exec`.
 * Exported as a pure helper so tests can assert security/flag construction.
 */
export function buildCodexArgs(opts: {
  modelId: string;
  schemaFilePath: string;
  outputFilePath: string;
  webSearch?: boolean;
  imagePaths?: string[];
  useStdinPrompt?: boolean;
}): string[] {
  const args: string[] = [
    'exec',
    '-m',
    opts.modelId,
    '-s',
    'read-only',
    '-c',
    'approval_policy="never"',
    '--ephemeral',
    '--skip-git-repo-check',
    '--output-schema',
    opts.schemaFilePath,
    '-o',
    opts.outputFilePath,
  ];

  if (opts.webSearch) {
    args.push('--web-search', 'live');
  }

  if (opts.imagePaths && opts.imagePaths.length > 0) {
    for (const img of opts.imagePaths) {
      args.push('-i', img);
    }
  }

  if (opts.useStdinPrompt !== false) {
    args.push('-');
  }

  return args;
}

/**
 * Build exact argument array for `agy -p`.
 * GUARANTEED fresh session: never passes --continue/-c/--resume/-r/--conversation.
 * Exported as a pure helper so tests can assert security/flag construction.
 */
export function buildAgyArgs(opts: {
  prompt: string;
  modelId: string;
  schemaFilePath: string;
  addDirs?: string[];
}): string[] {
  const args: string[] = [
    '-p',
    opts.prompt,
    '--model',
    opts.modelId,
    '--output-format',
    'json',
    '--json-schema',
    opts.schemaFilePath,
    '--sandbox',
    '--disable-slash-commands',
  ];

  if (opts.addDirs && opts.addDirs.length > 0) {
    for (const dir of opts.addDirs) {
      args.push('--add-dir', dir);
    }
  }

  return args;
}

function tryJsonParse(text: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false };
  }
}

function extractFromMarkdownFence(text: string): unknown | undefined {
  const fenceRegex = /```(?:json)?\s*([\s\S]*?)```/gi;
  let match: RegExpExecArray | null;
  while ((match = fenceRegex.exec(text)) !== null) {
    const inner = match[1]?.trim();
    if (!inner) continue;
    const parsed = tryJsonParse(inner);
    if (parsed.ok) return parsed.value;
  }
  return undefined;
}

function extractFirstJsonObject(text: string): unknown | undefined {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) return undefined;
  const candidate = text.slice(start, end + 1);
  const parsed = tryJsonParse(candidate);
  return parsed.ok ? parsed.value : undefined;
}

function unwrapEnvelope(value: unknown, depth = 0): unknown {
  if (depth > 4 || value === null || typeof value !== 'object' || Array.isArray(value)) {
    return value;
  }

  const obj = value as Record<string, unknown>;

  // Priority keys used by `agy --output-format json` and similar CLI wrappers
  if (obj.structured_output !== undefined) {
    if (typeof obj.structured_output === 'string') {
      const parsed = tryJsonParse(obj.structured_output);
      if (parsed.ok) return unwrapEnvelope(parsed.value, depth + 1);
    }
    if (typeof obj.structured_output === 'object' && obj.structured_output !== null) {
      return obj.structured_output;
    }
  }

  const wrapperKeys = ['result', 'response', 'output', 'text', 'content', 'message'];
  const looksLikeEnvelope =
    Object.keys(obj).some((k) => wrapperKeys.includes(k)) &&
    (obj.type === 'result' ||
      obj.status !== undefined ||
      obj.session_id !== undefined ||
      obj.conversation_id !== undefined ||
      obj.usage !== undefined ||
      obj.model !== undefined ||
      Object.keys(obj).length <= 3);

  if (looksLikeEnvelope) {
    for (const key of wrapperKeys) {
      const inner = obj[key];
      if (inner === undefined || inner === null) continue;
      if (typeof inner === 'string') {
        const direct = tryJsonParse(inner.trim());
        if (direct.ok) return unwrapEnvelope(direct.value, depth + 1);
        const fenced = extractFromMarkdownFence(inner);
        if (fenced !== undefined) return unwrapEnvelope(fenced, depth + 1);
        const objExtracted = extractFirstJsonObject(inner);
        if (objExtracted !== undefined) return unwrapEnvelope(objExtracted, depth + 1);
      } else if (typeof inner === 'object') {
        // Avoid unwrapping if key is merely domain data (e.g. `{ status: 'ok', role_title: ... }`)
        if (obj.role_title !== undefined || obj.cv !== undefined || obj.suggestions !== undefined) {
          return obj;
        }
        return unwrapEnvelope(inner, depth + 1);
      }
    }
  }

  return obj;
}

/**
 * Parse raw JSON output from either `codex exec -o` (raw JSON) or
 * `agy -p --output-format json` (envelope JSON or fenced JSON).
 */
export function parseJsonOutput(rawOutput: string): unknown {
  const trimmed = rawOutput.trim();
  if (!trimmed) {
    throw new Error('AI CLI returned empty output.');
  }

  const direct = tryJsonParse(trimmed);
  if (direct.ok) {
    return unwrapEnvelope(direct.value);
  }

  const fenced = extractFromMarkdownFence(trimmed);
  if (fenced !== undefined) {
    return unwrapEnvelope(fenced);
  }

  const extracted = extractFirstJsonObject(trimmed);
  if (extracted !== undefined) {
    return unwrapEnvelope(extracted);
  }

  throw new Error(`Failed to parse JSON from AI CLI output: ${trimmed.slice(0, 240)}`);
}

function spawnProcess(params: {
  command: string;
  args: string[];
  stdinText?: string;
  timeoutMs: number;
  cwd?: string;
}): Promise<{ stdout: string; stderr: string; exitCode: number | null }> {
  return new Promise((resolve, reject) => {
    const child = spawn(params.command, params.args, {
      cwd: params.cwd,
      env: buildSanitizedEnv(),
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });

    let stdout = '';
    let stderr = '';
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill('SIGTERM');
      reject(new Error(`AI CLI timed out after ${Math.round(params.timeoutMs / 1000)}s.`));
    }, params.timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf-8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf-8');
    });

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ stdout, stderr, exitCode: code });
    });

    if (params.stdinText !== undefined) {
      child.stdin.write(params.stdinText, 'utf-8');
    }
    child.stdin.end();
  });
}

function defaultMockPayload(
  stage: AiStage,
  prompt: string,
  schemaName: string
): Record<string, unknown> {
  if (schemaName === 'MasterSynthesisResult') {
    return {
      master_cv: {
        name: 'Candidate Name',
        location: 'Jakarta, Indonesia',
        email: 'candidate@example.com',
        phone: '+62 812-0000-0000',
        website: 'https://example.com',
        social_networks: [{ network: 'LinkedIn', username: 'candidate-profile' }],
        language: 'en',
        summary: [
          'Structured analyst and product builder synthesizing verified experience from uploaded onboarding sources.',
        ],
        education: [
          {
            institution: 'Example University',
            area: 'Information Systems',
            date: '2022 - 2026',
            highlights: ['**GPA:** 3.80 / 4.00'],
          },
        ],
        experience: [
          {
            company: 'Example Tech Corp',
            position: 'Business Analyst Intern',
            start_date: '2025-06',
            end_date: '2025-12',
            highlights: [
              'Gathered stakeholder requirements and documented functional specifications for internal workflow tools.',
            ],
          },
        ],
        projects: [
          {
            name: '[Portfolio Project](https://example.com/project) - Workflow Tracker *(SQL, Figma)*',
            date: '2025',
            highlights: [
              'Designed end-to-end user flows and acceptance criteria validated in UAT.',
            ],
          },
        ],
        leadership: [],
        skills: [
          { label: 'Analysis & Tools', details: 'Requirements Gathering, BPMN, SQL, Figma, UAT' },
        ],
        pdf_title: 'Candidate Name - CV',
      },
      master_fact_bank: [
        '# Verified Master Fact Bank',
        '',
        '## Identity',
        '- Name: Candidate Name',
        '- Location: Jakarta, Indonesia',
        '',
        '## Experience',
        '- Business Analyst Intern at Example Tech Corp (2025-06 to 2025-12)',
        '- Documented functional specifications and supported UAT validation.',
        '',
        '## Education',
        '- Example University, Information Systems (2022 - 2026), GPA 3.80 / 4.00',
      ].join('\n'),
      master_portfolio: {
        meta: {
          title: 'Candidate Portfolio',
          edition: 'MASTER PORTFOLIO · 2026',
          roleSummary: 'Business Analyst Candidate',
        },
        slideOrder: ['cover', 'profile', 'experience_1', 'project_1', 'skills', 'closing'],
        slides: {
          cover: {
            kicker: 'PORTFOLIO · 2026',
            title: 'Candidate Name',
            tagline: 'Turning complex workflows into clear specifications and working systems.',
          },
          profile: {
            headline: 'Profile',
            about: 'Structured analyst grounded in verified project and internship outcomes.',
          },
          experience_1: {
            headline: 'Example Tech Corp',
            role: 'Business Analyst Intern (2025-06 – 2025-12)',
            highlights: ['Documented functional specifications for internal workflow tools.'],
          },
          project_1: {
            headline: 'Workflow Tracker',
            summary: 'End-to-end user flows and acceptance criteria validated in UAT.',
          },
          skills: {
            headline: 'Skills & Tools',
            groups: [{ label: 'Analysis & Tools', details: 'Requirements Gathering, BPMN, SQL, Figma, UAT' }],
          },
          closing: {
            headline: 'Thank You',
            note: 'Contact: candidate@example.com',
          },
        },
      },
      conflicts: [
        {
          field: 'experience[0].end_date',
          sources: ['CV PDF', 'LinkedIn'],
          detail: 'Tanggal akhir magang berbeda antar sumber (Des 2025 vs masih berlangsung). Mohon konfirmasi.',
        },
      ],
      missing_info: [
        'Tautan GitHub atau website portofolio belum tercantum di sumber yang diunggah.',
      ],
    };
  }

  if (schemaName === 'CompanyResearch') {
    return {
      company_name: 'Sample Corp',
      industry: 'Technology & Digital Products',
      summary: 'Sample Corp develops workflow automation and analytics software for enterprise teams.',
      products_services: ['Workflow Platform', 'Analytics Suite'],
      target_customers: ['Enterprise Operations', 'Product Teams'],
      sources: [{ title: 'Company Overview', url: 'https://example.com/about' }],
      partial: false,
      notes: null,
    };
  }

  if (schemaName === 'ExtractedJob') {
    const isLoginWall = /login_wall_mock/i.test(prompt);
    if (isLoginWall) {
      return {
        status: 'login_wall',
        role_title: '',
        company_name: '',
        location: '',
        employment_type: '',
        description: '',
        responsibilities: [],
        requirements: [],
        skills: [],
        language: 'en',
        source_url: null,
        named_contacts: [],
        error_reason: 'Sign-in required to view this job posting.',
      };
    }
    return {
      status: 'ok',
      role_title: 'Business Analyst',
      company_name: 'Sample Corp',
      location: 'Jakarta / Hybrid',
      employment_type: 'Full-time',
      description: 'Analyze business processes, translate requirements into functional specs, and coordinate UAT with engineering.',
      responsibilities: [
        'Gather and document functional requirements with stakeholders',
        'Map operational workflows and identify process improvements',
        'Support SIT and UAT testing cycles',
      ],
      requirements: [
        'Degree in Information Systems or related field',
        'Experience with requirements modeling, Figma, and SQL',
      ],
      skills: ['Requirements Engineering', 'BPMN', 'SQL', 'Figma', 'UAT'],
      language: 'en',
      source_url: 'https://example.com/jobs/business-analyst',
      named_contacts: [],
      error_reason: null,
    };
  }

  if (schemaName === 'TailoredDocsResult' || (stage === 'write_docs' && schemaName !== 'MotivationLetter')) {
    // Extract master_cv block if embedded so mock preserves real user facts
    let baseCv: Record<string, unknown> = {
      name: 'Nicholas Yuwito',
      location: 'Tangerang, Banten',
      email: 'ncholsywto@gmail.com',
      phone: '+62 812-9089-7030',
      website: 'https://nicholasyu.me',
      social_networks: [{ network: 'LinkedIn', username: 'nicholas-yuwito' }],
      language: 'en',
      summary: [
        'Business Analyst Intern at BCA (Branch Banking Design) and BINUS Information Systems senior (GPA 3.89/4.00) with end-to-end ownership across 4 development phases.',
      ],
      education: [
        {
          institution: 'BINUS University',
          area: 'Information Systems',
          date: 'Sep 2023 - Feb 2027 (Exp.)',
          highlights: ['**GPA:** 3.89 / 4.00', '**Certification:** AWS Certified Cloud Practitioner (2025, Active)'],
        },
      ],
      experience: [
        {
          company: 'PT Bank Central Asia Tbk (BCA)',
          position: 'Business Analyst Intern (Branch Banking Design, GPOL)',
          start_date: '2026-02',
          end_date: 'present',
          highlights: [
            'Owned end-to-end BA delivery across 4 development phases of Pepermint.',
          ],
        },
      ],
      projects: [],
      leadership: [],
      skills: [
        { label: 'Business & System Analysis', details: 'Requirements Gathering, BPMN/UML, SIT/UAT, SQL, Figma' },
      ],
      pdf_title: 'Nicholas Yuwito - CV',
    };
    const masterIdx = prompt.indexOf('=== VERIFIED MASTER CV & PORTFOLIO ===');
    if (masterIdx !== -1) {
      const rest = prompt.slice(masterIdx + 38);
      const nextSection = rest.indexOf('===');
      const jsonChunk = (nextSection !== -1 ? rest.slice(0, nextSection) : rest).trim();
      const parsed = tryJsonParse(jsonChunk);
      if (parsed.ok && parsed.value && typeof parsed.value === 'object') {
        const maybeMaster = (parsed.value as Record<string, unknown>).master_cv;
        if (maybeMaster && typeof maybeMaster === 'object') {
          baseCv = maybeMaster as Record<string, unknown>;
        }
      }
    }
    return {
      cv: baseCv,
      portfolio_overrides: {
        meta: {
          edition: 'TAILORED PORTFOLIO · 2026',
          roleSummary: 'Business Analyst Candidate · Available Feb 2027',
        },
        slideOrder: [
          'cover',
          'profile',
          'bcaOverview',
          'bcaWork',
          'bcaSupport',
          'tajuk1',
          'tajuk2',
          'pilo1',
          'pilo2',
          'sayit',
          'supporting',
          'background',
          'closing',
        ],
        slides: {},
      },
      tailoring_notes: 'Tailored summary emphasis and project ordering using verified Master data.',
    };
  }

  if (stage === 'iterate') {
    return {
      strengths: [
        'Strong end-to-end BCA internship ownership across 4 development phases.',
        'All quantified testing metrics match the verified Master Fact Bank.',
      ],
      suggestions: [
        {
          id: 's1',
          document: 'cv',
          section: 'Summary',
          reason: 'Lead directly with stakeholder discovery and SIT/UAT validation highlighted in the role.',
          proposal: 'Tighten the opening sentence to emphasize requirements gathering, workflow mapping, and SIT/UAT coordination.',
        },
        {
          id: 's2',
          document: 'cv',
          section: 'Projects',
          reason: 'Move CV Tajuk to the top for strongest order-to-cash process analysis relevance.',
          proposal: 'Keep CV Tajuk first and highlight 478 unit tests and 185 integration scenarios.',
        },
        {
          id: 's3',
          document: 'portfolio',
          section: 'cover',
          reason: 'Align cover edition line with the target role.',
          proposal: 'Update cover edition tagline to reference Business Analyst role alignment.',
        },
      ],
    };
  }

  if (stage === 'apply_revision') {
    // Parse current CV & Portfolio from prompt so mock strictly preserves manual edits!
    const cvMarker = '=== CURRENT TAILORED CV (BASE — PRESERVE ALL UNRELATED EDITS) ===';
    const portMarker = '=== CURRENT PORTFOLIO OVERRIDES (BASE — PRESERVE ALL UNRELATED EDITS) ===';
    const sugMarker = '=== SELECTED SUGGESTIONS TO APPLY (ONLY THESE) ===';
    const extractBlock = (marker: string): unknown => {
      const idx = prompt.indexOf(marker);
      if (idx === -1) return null;
      const after = prompt.slice(idx + marker.length);
      const end = after.indexOf('\n===');
      const chunk = (end !== -1 ? after.slice(0, end) : after).trim();
      const parsed = tryJsonParse(chunk);
      return parsed.ok ? parsed.value : null;
    };
    const cv = (extractBlock(cvMarker) as Record<string, unknown> | null) ?? defaultMockPayload('write_docs', prompt, 'TailoredDocsResult').cv as Record<string, unknown>;
    const portfolio = (extractBlock(portMarker) as Record<string, unknown> | null) ?? { slides: {} };
    const selected = (extractBlock(sugMarker) as Array<{ suggestion_id?: string; document?: string; section?: string; proposal?: string }> | null) ?? [];

    const nextCv = structuredClone(cv) as Record<string, unknown>;
    const nextPortfolio = structuredClone(portfolio) as Record<string, unknown>;

    for (const s of selected) {
      if (s.document === 'cv' && (s.section ?? '').toLowerCase() === 'summary') {
        const currentSummary = Array.isArray(nextCv.summary) ? [...nextCv.summary] : [];
        currentSummary[0] = `${String(currentSummary[0] ?? '')} [Revised: ${s.suggestion_id ?? 'selected'}]`.trim();
        nextCv.summary = currentSummary;
      } else if (s.document === 'portfolio') {
        const meta = (nextPortfolio.meta && typeof nextPortfolio.meta === 'object')
          ? { ...(nextPortfolio.meta as Record<string, unknown>) }
          : {};
        meta.revisionTag = `Applied ${s.suggestion_id ?? 'selected'}`;
        nextPortfolio.meta = meta;
      }
    }

    return {
      cv: nextCv,
      portfolio_overrides: nextPortfolio,
      summary: `Applied ${selected.length} selected suggestion(s) while preserving unrelated manual edits.`,
    };
  }

  if (stage === 'contact_research') {
    return {
      contacts: [
        {
          name: 'Alex Tan',
          title: 'Talent Acquisition Specialist',
          relevance_reason: 'Recruiter supporting product and business analyst roles at Sample Corp.',
          source_url: 'https://www.linkedin.com/in/example-recruiter',
          linkedin_url: 'https://www.linkedin.com/in/example-recruiter',
          work_email: null,
        },
      ],
      notes: 'Only publicly verified profile links included; work email not publicly published.',
    };
  }

  if (stage === 'followup_drafts') {
    return {
      email_subject: 'Application Follow-Up — Business Analyst',
      email_body:
        'Hi Alex, I recently submitted my application for the Business Analyst role at Sample Corp. My recent BCA internship covered end-to-end requirements, workflow mapping, and SIT/UAT across 4 development phases, and I would be glad to discuss how I can support the team. Thank you for your time and consideration.',
      linkedin_message:
        'Hi Alex, I just applied for the Business Analyst role at Sample Corp. With hands-on experience in requirements gathering, BPMN/SQL, and SIT/UAT at BCA, I would love to connect regarding the opportunity.',
    };
  }

  return {
    subject: 'Application for Business Analyst',
    greeting: 'Dear Hiring Team,',
    paragraphs: [
      'I am writing to express my interest in the Business Analyst position, bringing hands-on experience from my internship at PT Bank Central Asia Tbk (BCA).',
      'Across four development phases of Pepermint, I led requirement gathering, mapped end-to-end asset workflows, standardized Figma components, and coordinated SIT and UAT.',
      'I would welcome the opportunity to contribute my structured analysis and cross-functional collaboration skills to your team.',
    ],
    closing: 'Best regards,',
    signature: 'Nicholas Yuwito',
    language: 'en',
  };
}

/**
 * Redact API keys / bearer tokens from error messages so secrets are never leaked.
 */
export function redactSecrets(text: string, secrets: string[]): string {
  let out = text;
  for (const secret of secrets) {
    const trimmed = secret.trim();
    if (trimmed.length >= 4) {
      out = out.split(trimmed).join('[REDACTED]');
    }
  }
  return out.replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]');
}

function guessImageMimeType(pathOrUrl: string): string {
  const ext = extname(pathOrUrl.split('?')[0] ?? '').toLowerCase();
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.gif') return 'image/gif';
  return 'image/png';
}

function imageInputToDataUrl(imgPathOrUrl: string): string | null {
  const trimmed = imgPathOrUrl.trim();
  if (!trimmed) return null;
  if (/^data:image\//i.test(trimmed)) return trimmed;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (!existsSync(trimmed)) return null;
  const buf = readFileSync(trimmed);
  const mime = guessImageMimeType(trimmed);
  return `data:${mime};base64,${buf.toString('base64')}`;
}

export interface HttpChatRequestSpec {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

/**
 * Build OpenAI-compatible HTTP chat completion payload for cloud providers
 * (`vercel-gateway`, `gemini`, `openai`). Exported for unit testing.
 */
export function buildHttpChatRequest(params: {
  cli: HttpAiCli;
  modelId: string;
  endpoint: string;
  token: string;
  prompt: string;
  schemaJson: Record<string, unknown>;
  schemaName: string;
  imagePaths?: string[];
}): HttpChatRequestSpec {
  const systemPrompt = [
    'You are a strict structured JSON assistant.',
    'Respond ONLY with a single valid JSON object matching the JSON Schema below.',
    'Do NOT include markdown fences, commentary, or extra prose.',
    'You have NO email-sending tools and NO access to email credentials.',
    `JSON_SCHEMA (${params.schemaName}):\n${JSON.stringify(params.schemaJson)}`,
  ].join('\n\n');

  const imageDataUrls = (params.imagePaths ?? [])
    .map((p) => imageInputToDataUrl(p))
    .filter((u): u is string => Boolean(u));

  const userContent: string | Array<Record<string, unknown>> =
    imageDataUrls.length > 0
      ? [
          { type: 'text', text: params.prompt },
          ...imageDataUrls.map((url) => ({
            type: 'image_url',
            image_url: { url },
          })),
        ]
      : params.prompt;

  const isReasoningModel = /(^|\/)(o1|o3|o4|gpt-5)/i.test(params.modelId);
  const body: Record<string, unknown> = {
    model: params.modelId,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userContent },
    ],
    response_format: { type: 'json_object' },
  };
  if (!isReasoningModel) {
    body.temperature = 0.2;
  }

  return {
    url: params.endpoint,
    headers: {
      Authorization: `Bearer ${params.token}`,
      'Content-Type': 'application/json',
    },
    body,
  };
}

/**
 * Execute a structured JSON request against a cloud HTTP provider
 * (`vercel-gateway`, `gemini`, `openai`).
 */
export async function runHttpStructuredAi(params: {
  cli: HttpAiCli;
  modelId: string;
  requestedModel: string;
  prompt: string;
  schemaJson: Record<string, unknown>;
  schemaName: string;
  imagePaths: string[];
  timeoutMs: number;
  apiKeys?: AiApiKeys;
  oidcToken?: string;
}): Promise<string> {
  const creds = resolveHttpProviderCredentials(params.cli, params.apiKeys, params.oidcToken);
  if (!creds) {
    throw new ModelUnavailableError(
      params.cli,
      params.requestedModel,
      [],
      `Provider "${params.cli}" is missing API credentials.`
    );
  }

  const req = buildHttpChatRequest({
    cli: params.cli,
    modelId: params.modelId,
    endpoint: creds.endpoint,
    token: creds.token,
    prompt: params.prompt,
    schemaJson: params.schemaJson,
    schemaName: params.schemaName,
    imagePaths: params.imagePaths,
  });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), params.timeoutMs);

  try {
    const res = await fetch(req.url, {
      method: 'POST',
      headers: req.headers,
      body: JSON.stringify(req.body),
      signal: controller.signal,
    });

    const rawText = await res.text();
    if (!res.ok) {
      const safeMsg = redactSecrets(rawText, [creds.token]).slice(0, 600);
      if (res.status === 401 || res.status === 403 || res.status === 404 || isModelUnavailableText(safeMsg)) {
        throw new ModelUnavailableError(
          params.cli,
          params.requestedModel,
          [],
          `Provider "${params.cli}" rejected model "${params.modelId}" (HTTP ${res.status}): ${safeMsg}`
        );
      }
      throw new Error(`Provider "${params.cli}" returned HTTP ${res.status}: ${safeMsg}`);
    }

    const parsed = tryJsonParse(rawText);
    if (!parsed.ok || !parsed.value || typeof parsed.value !== 'object') {
      throw new Error(`Provider "${params.cli}" returned non-JSON HTTP response.`);
    }

    const payload = parsed.value as {
      choices?: Array<{ message?: { content?: unknown } }>;
      error?: { message?: string };
    };
    if (payload.error?.message) {
      const safeErr = redactSecrets(payload.error.message, [creds.token]);
      if (isModelUnavailableText(safeErr)) {
        throw new ModelUnavailableError(params.cli, params.requestedModel, [], safeErr);
      }
      throw new Error(`Provider "${params.cli}" error: ${safeErr}`);
    }

    const content = payload.choices?.[0]?.message?.content;
    if (typeof content === 'string') {
      return content;
    }
    if (Array.isArray(content)) {
      return content
        .map((part) => (part && typeof part === 'object' && 'text' in part ? String((part as { text: unknown }).text) : ''))
        .join('\n')
        .trim();
    }
    throw new Error(`Provider "${params.cli}" returned an empty completion.`);
  } catch (err) {
    if (err instanceof ModelUnavailableError) throw err;
    const rawMsg = err instanceof Error ? err.message : String(err);
    throw new Error(redactSecrets(rawMsg, [creds.token]));
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Execute a structured AI stage against either a local CLI (`codex exec`,
 * `agy -p`) or a cloud HTTP provider (`vercel-gateway`, `gemini`, `openai`),
 * strictly enforcing:
 * - No silent fallback when a model/provider is unavailable
 * - Read-only / sandboxed non-interactive execution for CLIs
 * - Fresh session on every call (critical for Iterate independence)
 * - No SMTP/email credentials leaked to subprocess env or prompts
 * - Strict Zod validation on parsed JSON output
 */
export async function runStructuredAi<T>(
  request: AiStageRequest<T>
): Promise<AiStageResult<T>> {
  const isMockMode =
    request.runner !== undefined ||
    customMockRunner !== null ||
    process.env.AI_RUNNER_MODE === 'mock';

  // Resolve requested model (throws ModelUnavailableError on mismatch; NEVER silently falls back)
  const resolved = await resolveStageModel(request.cli, request.model, {
    isMockMode,
    apiKeys: request.apiKeys,
    oidcToken: request.oidcToken,
  });

  const isHttp = isHttpProvider(resolved.cli);
  const isCodex = resolved.cli === 'codex';
  const strictBundle = isCodex
    ? createStrictCliSchema(request.schema, request.schemaName)
    : { schema: createJsonSchemaForCli(request.schema, request.schemaName), recordStringPaths: [] as string[][] };
  const schemaJson = strictBundle.schema;
  const recordStringPaths = strictBundle.recordStringPaths;
  const wirePrompt =
    recordStringPaths.length > 0
      ? `${request.prompt}\n\nWIRE FORMAT NOTE (STRICT JSON SCHEMA):\nFor these flexible object fields, output a valid JSON-encoded object string (for example "{}") instead of a raw nested JSON object: ${recordStringPaths.map((p) => p.join('.')).join(', ')}.`
      : request.prompt;
  const timeoutMs = request.timeoutMs ?? 180_000;
  const imagePaths = (request.imagePaths ?? []).filter((p) => p && p.trim().length > 0);
  const webSearch = Boolean(request.webSearch);

  const activeRunner = request.runner ?? customMockRunner;

  // Cloud HTTP path: zero temp files / subprocesses (Vercel serverless native)
  if (isHttp) {
    let rawOutput: string;
    if (activeRunner) {
      rawOutput = await activeRunner({
        stage: request.stage,
        cli: resolved.cli,
        modelId: resolved.modelId,
        modelLabel: resolved.modelLabel,
        executable: null,
        prompt: request.prompt,
        schemaJson,
        schemaName: request.schemaName,
        webSearch,
        imagePaths,
        timeoutMs,
        args: [],
      });
    } else if (process.env.AI_RUNNER_MODE === 'mock') {
      rawOutput = JSON.stringify(defaultMockPayload(request.stage, request.prompt, request.schemaName));
    } else {
      rawOutput = await runHttpStructuredAi({
        cli: resolved.cli as HttpAiCli,
        modelId: resolved.modelId,
        requestedModel: request.model,
        prompt: request.prompt,
        schemaJson,
        schemaName: request.schemaName,
        imagePaths,
        timeoutMs,
        apiKeys: request.apiKeys,
        oidcToken: request.oidcToken,
      });
    }

    const parsedJson = parseJsonOutput(rawOutput);
    const validated = request.schema.parse(parsedJson);
    return {
      data: validated,
      cli: resolved.cli,
      model: resolved.modelId,
      modelLabel: resolved.modelLabel,
      raw: rawOutput,
    };
  }

  // Local CLI path (`codex` / `agy`): build temp directory for schema/output files
  const tempDir = join(tmpdir(), `jobhunt-ai-${randomUUID()}`);
  mkdirSync(tempDir, { recursive: true });
  const schemaFilePath = join(tempDir, `${request.schemaName}.schema.json`);
  const outputFilePath = join(tempDir, `${request.schemaName}.out.json`);
  writeFileSync(schemaFilePath, JSON.stringify(schemaJson, null, 2), 'utf-8');

  try {
    let rawOutput: string;
    let builtArgs: string[];

    if (resolved.cli === 'codex') {
      builtArgs = buildCodexArgs({
        modelId: resolved.modelId,
        schemaFilePath,
        outputFilePath,
        webSearch,
        imagePaths,
        useStdinPrompt: true,
      });
    } else {
      // Handle Windows command-line length limit (~32KB) safely if prompt is huge
      let agyPrompt = request.prompt;
      const addDirs: string[] = [];
      if (process.platform === 'win32' && request.prompt.length > 22_000) {
        const promptFile = join(tempDir, 'prompt.txt');
        writeFileSync(promptFile, request.prompt, 'utf-8');
        addDirs.push(tempDir);
        agyPrompt = `Read the complete task instructions and data in ${promptFile} and return ONLY valid JSON matching the provided JSON schema.`;
      }
      if (imagePaths.length > 0) {
        const imgDir = imagePaths[0]!;
        const parent = imgDir.replace(/[\\/][^\\/]+$/, '');
        if (parent && existsSync(parent) && !addDirs.includes(parent)) {
          addDirs.push(parent);
        }
      }
      builtArgs = buildAgyArgs({
        prompt: agyPrompt,
        modelId: resolved.modelId,
        schemaFilePath,
        addDirs,
      });
    }

    if (activeRunner) {
      rawOutput = await activeRunner({
        stage: request.stage,
        cli: resolved.cli,
        modelId: resolved.modelId,
        modelLabel: resolved.modelLabel,
        executable: resolved.executable,
        prompt: request.prompt,
        schemaJson,
        schemaName: request.schemaName,
        webSearch,
        imagePaths,
        timeoutMs,
        args: builtArgs,
      });
    } else if (process.env.AI_RUNNER_MODE === 'mock') {
      rawOutput = JSON.stringify(defaultMockPayload(request.stage, request.prompt, request.schemaName));
    } else {
      if (!resolved.executable) {
        throw new ModelUnavailableError(
          resolved.cli,
          request.model,
          [],
          `Executable for CLI "${resolved.cli}" is unavailable.`
        );
      }

      const result = await spawnProcess({
        command: resolved.executable,
        args: builtArgs,
        stdinText: resolved.cli === 'codex' ? wirePrompt : undefined,
        timeoutMs,
        cwd: tempDir,
      });

      const combinedLogs = `${result.stderr}\n${result.stdout}`.trim();
      if (result.exitCode !== 0) {
        if (isModelUnavailableText(combinedLogs)) {
          throw new ModelUnavailableError(
            resolved.cli,
            request.model,
            [],
            `CLI "${resolved.cli}" rejected model "${resolved.modelId}": ${formatCliErrorOutput(result.stderr, result.stdout)}`
          );
        }
        throw new Error(
          `CLI "${resolved.cli}" exited with code ${result.exitCode}: ${formatCliErrorOutput(result.stderr, result.stdout)}`
        );
      }

      if (resolved.cli === 'codex' && existsSync(outputFilePath)) {
        rawOutput = readFileSync(outputFilePath, 'utf-8');
      } else {
        rawOutput = result.stdout;
      }
    }

    const parsedJson = parseJsonOutput(rawOutput);
    const hydratedJson = hydrateRecordStrings(parsedJson, recordStringPaths);
    const validated = request.schema.parse(hydratedJson);

    return {
      data: validated,
      cli: resolved.cli,
      model: resolved.modelId,
      modelLabel: resolved.modelLabel,
      raw: rawOutput,
    };
  } finally {
    try {
      rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // Best-effort temp cleanup
    }
  }
}
