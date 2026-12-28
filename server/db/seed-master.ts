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
  TailoredCvSchema,
} from '../../shared/schemas.js';
import type { AppSettings, FullPortfolioData, TailoredCv } from '../../shared/types.js';
import { WORKSPACE_ROOT } from './database.js';
import { COLLECTIONS, type DocumentStore } from './store.js';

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
    pdf_title: parsed?.settings?.pdf_title ?? 'Nicholas Yuwito - CV',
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
    ai_stages: process.env.VERCEL ? { ...DEFAULT_VERCEL_AI_STAGES } : { ...DEFAULT_AI_STAGES },
    ai_api_keys: {
      vercel_gateway_key: '',
      gemini_api_key: '',
      openai_api_key: '',
    },
  };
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

  const existingCv = await store.getDoc(COLLECTIONS.masterDocuments, 'master_cv');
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

  const existingSettings = await store.getDoc(COLLECTIONS.settings, 'app_settings');
  if (!existingSettings) {
    await store.setDoc(COLLECTIONS.settings, 'app_settings', {
      value: getDefaultSettings(),
      updated_at: now,
    });
  }
}
