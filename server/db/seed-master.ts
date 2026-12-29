import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import YAML from 'yaml';
import {
  DEFAULT_AI_STAGES,
  DEFAULT_CONTACT_PREFERENCES,
  DEFAULT_VERCEL_AI_STAGES,
  DEFAULT_WRITING_STYLE,
  FullPortfolioDataSchema,
  MasterOnboardingStateSchema,
  TailoredCvSchema,
} from '../../shared/schemas.js';
import type {
  AppSettings,
  FullPortfolioData,
  MasterOnboardingState,
  TailoredCv,
} from '../../shared/types.js';
import { WORKSPACE_ROOT } from './database.js';
import { COLLECTIONS, type DocumentStore } from './store.js';

export const MASTER_ONBOARDING_DOC_ID = 'master_onboarding';

export const MASTER_DIR = path.join(WORKSPACE_ROOT, '00_master');
export const MASTER_CV_YAML_PATH = path.join(MASTER_DIR, 'master_cv.yaml');
export const MASTER_CV_MD_PATH = path.join(MASTER_DIR, 'master_cv.md');
export const MASTER_PORTFOLIO_JS_PATH = path.join(
  MASTER_DIR,
  'master_portofolio',
  'pdf',
  'data',
  'master-data.js'
);

interface RawYamlCv {
  cv?: {
    name?: string;
    location?: string;
    email?: string;
    phone?: string;
    website?: string;
    social_networks?: Array<{ network: string; username: string }>;
    sections?: {
      Summary?: string[];
      Education?: Array<{
        institution?: string;
        area?: string;
        date?: string;
        highlights?: string[];
      }>;
      Experience?: Array<{
        company?: string;
        position?: string;
        start_date?: string;
        end_date?: string;
        highlights?: string[];
      }>;
      Projects?: Array<{
        name?: string;
        date?: string;
        highlights?: string[];
      }>;
      'Leadership & Mentoring'?: Array<{
        company?: string;
        position?: string;
        start_date?: string;
        end_date?: string;
        highlights?: string[];
      }>;
      'Skills & Languages'?: Array<{
        label?: string;
        details?: string;
      }>;
    };
  };
  locale?: { language?: string };
  settings?: { pdf_title?: string };
}

export function loadMasterCvFromDisk(yamlPath: string = MASTER_CV_YAML_PATH): TailoredCv {
  if (!fs.existsSync(yamlPath)) {
    return TailoredCvSchema.parse({
      name: 'Nicholas Yuwito',
      location: 'Tangerang, Banten',
      email: 'ncholsywto@gmail.com',
      phone: '+62 812-9089-7030',
      website: 'https://nicholasyu.me',
      social_networks: [{ network: 'LinkedIn', username: 'nicholas-yuwito' }],
      language: 'en',
      summary: ['Business Analyst Intern at BCA and BINUS Information Systems senior.'],
      education: [],
      experience: [],
      projects: [],
      leadership: [],
      skills: [],
      pdf_title: 'Nicholas Yuwito - CV',
    });
  }

  const rawText = fs.readFileSync(yamlPath, 'utf-8');
  const parsed = YAML.parse(rawText) as RawYamlCv;
  const cv = parsed?.cv ?? {};
  const sections = cv.sections ?? {};
  const lang = parsed?.locale?.language?.toLowerCase().startsWith('id') ? 'id' : 'en';

  return TailoredCvSchema.parse({
    name: cv.name ?? '',
    location: cv.location ?? '',
    email: cv.email ?? '',
    phone: cv.phone ?? '',
    website: cv.website ?? '',
    social_networks: cv.social_networks ?? [],
    language: lang,
    summary: sections.Summary ?? [''],
    education: (sections.Education ?? []).map((e) => ({
      institution: e.institution ?? '',
      area: e.area ?? '',
      date: e.date ?? '',
      highlights: e.highlights ?? [],
    })),
    experience: (sections.Experience ?? []).map((e) => ({
      company: e.company ?? '',
      position: e.position ?? '',
      start_date: String(e.start_date ?? ''),
      end_date: String(e.end_date ?? ''),
      highlights: e.highlights ?? [],
    })),
    projects: (sections.Projects ?? []).map((p) => ({
      name: p.name ?? '',
      date: p.date ?? '',
      highlights: p.highlights ?? [],
    })),
    leadership: (sections['Leadership & Mentoring'] ?? []).map((l) => ({
      company: l.company ?? '',
      position: l.position ?? '',
      start_date: String(l.start_date ?? ''),
      end_date: String(l.end_date ?? ''),
      highlights: l.highlights ?? [],
    })),
    skills: (sections['Skills & Languages'] ?? []).map((s) => ({
      label: s.label ?? '',
      details: s.details ?? '',
    })),
    pdf_title: parsed?.settings?.pdf_title ?? (cv.name ? `${cv.name} - CV` : 'Master CV'),
  });
}

export function loadMasterFactBankFromDisk(mdPath: string = MASTER_CV_MD_PATH): string {
  if (!fs.existsSync(mdPath)) {
    return '';
  }
  return fs.readFileSync(mdPath, 'utf-8');
}

export function loadMasterPortfolioFromDisk(jsPath: string = MASTER_PORTFOLIO_JS_PATH): FullPortfolioData {
  if (!fs.existsSync(jsPath)) {
    return {
      meta: { name: 'Nicholas Yuwito' },
      slideOrder: ['cover'],
      slides: { cover: { id: 'slide-cover' } },
    };
  }

  const code = fs.readFileSync(jsPath, 'utf-8');
  const sandbox: { window?: Record<string, unknown>; module?: { exports: unknown } } = {
    window: {},
    module: { exports: {} },
  };
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: 'master-data.js', timeout: 2000 });
  const raw = (sandbox.window?.PORTFOLIO_MASTER ?? sandbox.module?.exports) as unknown;
  // Clone via JSON to strip VM realm prototypes before Zod validation
  const plain = JSON.parse(JSON.stringify(raw));
  return FullPortfolioDataSchema.parse(plain);
}

export function getDefaultSettings(): AppSettings {
  const baseStages =
    process.env.VERCEL || process.env.K_SERVICE ? DEFAULT_VERCEL_AI_STAGES : DEFAULT_AI_STAGES;
  return {
    writing_style: DEFAULT_WRITING_STYLE,
    contact_preferences: DEFAULT_CONTACT_PREFERENCES,
    smtp: {
      host: 'smtp.gmail.com',
      port: 465,
      secure: true,
      user: '',
      app_password: '',
      from_name: 'Nicholas Yuwito',
    },
    ai_stages: {
      ...baseStages,
      master_synthesis: baseStages.master_synthesis ?? baseStages.write_docs,
    },
    ai_api_keys: {
      vercel_gateway_key: '',
      gemini_api_key: '',
      openai_api_key: '',
    },
  };
}

export function isPopulatedMasterCv(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  const cv = value as Partial<TailoredCv>;
  return (
    (Array.isArray(cv.experience) && cv.experience.length > 0) ||
    (Array.isArray(cv.projects) && cv.projects.length > 0) ||
    (Array.isArray(cv.education) && cv.education.length > 0)
  );
}

/**
 * Computes migration-safe default onboarding state when `master_onboarding` doc is missing.
 * Existing users (disk `00_master/master_cv.yaml`, populated stored `master_cv`, or >=1 application)
 * start as `'ready'`; brand-new instances start as `'not_started'`.
 */
export async function buildDefaultOnboardingState(
  store: DocumentStore,
  options?: {
    cvYamlPath?: string;
    existingCvDoc?: { value?: unknown } | null;
  }
): Promise<MasterOnboardingState> {
  const now = new Date().toISOString();
  const yamlPath = options?.cvYamlPath ?? MASTER_CV_YAML_PATH;
  const hasDiskMaster = fs.existsSync(yamlPath);

  const cvDoc =
    options && 'existingCvDoc' in options
      ? options.existingCvDoc
      : await store.getDoc<{ value?: unknown }>(COLLECTIONS.masterDocuments, 'master_cv');
  const hasStoredMaster = isPopulatedMasterCv(cvDoc?.value);

  const apps = await store.listCollection(COLLECTIONS.applications);
  const hasApplications = apps.length >= 1;

  const isExistingUser = hasDiskMaster || hasStoredMaster || hasApplications;

  return MasterOnboardingStateSchema.parse({
    status: isExistingUser ? 'ready' : 'not_started',
    sources: [],
    draft: null,
    error_message: null,
    activity_text: null,
    updated_at: now,
    finalized_at: isExistingUser ? now : null,
  });
}

/**
 * Seeds `master_documents` and `settings` ONLY if documents are absent.
 * Never overwrites user edits on restart, and never mutates existing applications.
 */
export async function seedDefaultsIfNeeded(
  store: DocumentStore,
  options?: {
    cvYamlPath?: string;
    factBankMdPath?: string;
    portfolioJsPath?: string;
  }
): Promise<void> {
  const now = new Date().toISOString();

  const existingCv = await store.getDoc<{ value?: unknown }>(
    COLLECTIONS.masterDocuments,
    'master_cv'
  );
  if (!existingCv) {
    const cv = loadMasterCvFromDisk(options?.cvYamlPath);
    await store.setDoc(COLLECTIONS.masterDocuments, 'master_cv', {
      value: cv,
      updated_at: now,
    });
  }

  const existingFactBank = await store.getDoc(COLLECTIONS.masterDocuments, 'master_fact_bank');
  if (!existingFactBank) {
    const md = loadMasterFactBankFromDisk(options?.factBankMdPath);
    await store.setDoc(COLLECTIONS.masterDocuments, 'master_fact_bank', {
      value: md,
      updated_at: now,
    });
  }

  const existingPortfolio = await store.getDoc(COLLECTIONS.masterDocuments, 'master_portfolio');
  if (!existingPortfolio) {
    const portfolio = loadMasterPortfolioFromDisk(options?.portfolioJsPath);
    await store.setDoc(COLLECTIONS.masterDocuments, 'master_portfolio', {
      value: portfolio,
      updated_at: now,
    });
  }

  const existingOnboarding = await store.getDoc(
    COLLECTIONS.masterDocuments,
    MASTER_ONBOARDING_DOC_ID
  );
  if (!existingOnboarding) {
    const onboardingState = await buildDefaultOnboardingState(store, {
      cvYamlPath: options?.cvYamlPath,
      existingCvDoc: existingCv,
    });
    await store.setDoc(COLLECTIONS.masterDocuments, MASTER_ONBOARDING_DOC_ID, {
      value: onboardingState,
      updated_at: onboardingState.updated_at,
    });
  }

  const existingSettings = await store.getDoc(COLLECTIONS.settings, 'app_settings');
  if (!existingSettings) {
    await store.setDoc(COLLECTIONS.settings, 'app_settings', {
      value: getDefaultSettings(),
      updated_at: now,
    });
  }
}
