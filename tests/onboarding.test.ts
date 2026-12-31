import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server/app.js';
import { openStore } from '../server/db/database.js';
import { JobHuntingRepo } from '../server/db/repo.js';
import {
  MASTER_ONBOARDING_DOC_ID,
  seedDefaultsIfNeeded,
} from '../server/db/seed-master.js';
import { COLLECTIONS } from '../server/db/store.js';
import {
  MAX_SOURCE_TEXT_CHARS,
  parseOnboardingFileSource,
  parseOnboardingTextOrUrlSource,
} from '../server/ai/source-parser.js';
import { getOnboardingFilesRoot } from '../server/storage/onboarding-files.js';
import {
  MasterBundleSchema,
  PortfolioOverridesSchema,
} from '../shared/schemas.js';
import type {
  ChatGptImportResult,
  MasterBundle,
  MasterOnboardingState,
  OnboardingSource,
} from '../shared/types.js';

function restoreEnv(key: string, value: string | undefined): void {
  if (value === undefined) {
    delete process.env[key];
  } else {
    process.env[key] = value;
  }
}

function makeSampleBundle(overrides?: Partial<MasterBundle>): MasterBundle {
  return {
    schema_version: 1,
    master_cv: {
      name: 'Rina Kusuma',
      location: 'Jakarta, Indonesia',
      email: 'rina@example.com',
      phone: '+62 811-0000-0000',
      website: 'https://rina.example.com',
      social_networks: [{ network: 'LinkedIn', username: 'rina-kusuma' }],
      language: 'id',
      summary: ['Product Operations Analyst dengan pengalaman 3 tahun.'],
      education: [
        {
          institution: 'Universitas Indonesia',
          area: 'Sistem Informasi',
          date: '2019 - 2023',
          highlights: ['IPK 3.85/4.00'],
        },
      ],
      experience: [
        {
          company: 'PT Maju Bersama',
          position: 'Product Operations Analyst',
          start_date: '2023-06',
          end_date: 'Present',
          highlights: ['Meningkatkan akurasi dashboard KPI mingguan.'],
        },
      ],
      projects: [
        {
          name: 'Portal Analytics Internal',
          date: '2024',
          highlights: ['Membangun pelacakan funnel otomatis dengan SQL.'],
        },
      ],
      leadership: [],
      skills: [
        {
          label: 'Analytics',
          details: 'SQL, Excel, Looker Studio',
        },
      ],
      pdf_title: 'Rina Kusuma - CV',
    },
    master_fact_bank: '# Fact Bank Rina Kusuma\n\n- Bekerja di PT Maju Bersama sejak Juni 2023.',
    master_portfolio: {
      meta: { name: 'Rina Kusuma', role: 'Product Operations Analyst' },
      slideOrder: ['intro', 'case-study-1', 'closing'],
      slides: {
        intro: { title: 'Rina Kusuma Portfolio' },
        'case-study-1': { title: 'Portal Analytics Internal' },
        closing: { title: 'Kontak & Terima Kasih' },
      },
    },
    ...overrides,
  };
}

const LOCAL_HOST = '127.0.0.1:3456';
const LOCAL_HEADERS = { host: LOCAL_HOST, origin: `http://${LOCAL_HOST}` };

async function waitForDraftingComplete(
  app: Awaited<ReturnType<typeof createApp>>['app'],
  timeoutMs = 5000
): Promise<MasterOnboardingState> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await app.request('/api/onboarding', { headers: LOCAL_HEADERS });
    const state = (await res.json()) as MasterOnboardingState;
    if (state.status !== 'drafting') {
      return state;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('Timed out waiting for onboarding synthesis to finish');
}

// Minimal valid 1x1 transparent PNG
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64'
);

describe('Master Onboarding & Option A ChatGPT Sync', () => {
  let tmpParent: string;
  let tmpDataDir: string;
  let prevDataDir: string | undefined;
  let prevRunnerMode: string | undefined;
  let prevFetch: typeof globalThis.fetch;

  beforeEach(() => {
    tmpParent = fs.mkdtempSync(path.join(os.tmpdir(), 'jh-onboarding-test-'));
    tmpDataDir = path.join(tmpParent, 'data');
    fs.mkdirSync(tmpDataDir, { recursive: true });

    prevDataDir = process.env.JOB_HUNTING_DATA_DIR;
    prevRunnerMode = process.env.AI_RUNNER_MODE;
    prevFetch = globalThis.fetch;

    process.env.JOB_HUNTING_DATA_DIR = tmpDataDir;
    process.env.AI_RUNNER_MODE = 'mock';
  });

  afterEach(() => {
    globalThis.fetch = prevFetch;
    restoreEnv('JOB_HUNTING_DATA_DIR', prevDataDir);
    restoreEnv('AI_RUNNER_MODE', prevRunnerMode);
    fs.rmSync(tmpParent, { recursive: true, force: true });
  });

  describe('Source parser (server/ai/source-parser.ts)', () => {
    it('extracts text cleanly from .md and .txt files with parsed_ok: true', async () => {
      const mdSource = await parseOnboardingFileSource({
        sourceType: 'cv',
        originalName: 'resume.md',
        mimeType: 'text/markdown',
        buffer: Buffer.from('# Budi Santoso\n\nExperience: Data Analyst at Acme Corp (2022-2025).', 'utf-8'),
      });
      expect(mdSource.parsed_ok).toBe(true);
      expect(mdSource.input_kind).toBe('file');
      expect(mdSource.source_type).toBe('cv');
      expect(mdSource.raw_text).toContain('Budi Santoso');
      expect(mdSource.raw_text).toContain('Data Analyst at Acme Corp');
      expect(mdSource.warning).toBeNull();
      expect(mdSource.file_path).toBeTruthy();
      expect(fs.existsSync(mdSource.file_path!)).toBe(true);

      const txtSource = await parseOnboardingFileSource({
        sourceType: 'portfolio',
        originalName: 'projects.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('Project Alpha: Built automated reporting pipeline.', 'utf-8'),
      });
      expect(txtSource.parsed_ok).toBe(true);
      expect(txtSource.input_kind).toBe('file');
      expect(txtSource.raw_text).toContain('Project Alpha');
      expect(txtSource.warning).toBeNull();
    });

    it('returns parsed_ok: false with an Indonesian warning for corrupt PDF without throwing', async () => {
      const source = await parseOnboardingFileSource({
        sourceType: 'cv',
        originalName: 'corrupt.pdf',
        mimeType: 'application/pdf',
        buffer: Buffer.from('not-a-valid-pdf-binary-content', 'utf-8'),
      });
      expect(source.parsed_ok).toBe(false);
      expect(source.warning).toBeTruthy();
      expect(source.warning!).toMatch(/PDF|gagal|screenshot|paste/i);
    });

    it('saves uploaded .png image to JOB_HUNTING_DATA_DIR sibling dir with image_path and input_kind: image', async () => {
      const source = await parseOnboardingFileSource({
        sourceType: 'linkedin',
        originalName: 'linkedin-profile.png',
        mimeType: 'image/png',
        buffer: TINY_PNG,
      });
      const expectedRoot = path.join(path.dirname(path.resolve(tmpDataDir)), 'onboarding');
      expect(getOnboardingFilesRoot()).toBe(expectedRoot);
      expect(source.parsed_ok).toBe(true);
      expect(source.input_kind).toBe('image');
      expect(source.image_path).toBeTruthy();
      expect(source.file_path).toBe(source.image_path);
      expect(path.dirname(source.image_path!)).toBe(expectedRoot);
      expect(fs.existsSync(source.image_path!)).toBe(true);
      expect(source.raw_text).toBe('');
    });

    it('throws for unsupported file extensions', async () => {
      await expect(
        parseOnboardingFileSource({
          sourceType: 'other',
          originalName: 'archive.zip',
          buffer: Buffer.from('PK\x03\x04fake-zip', 'utf-8'),
        })
      ).rejects.toThrow(/tidak didukung/i);
    });

    it('truncates text sources exceeding MAX_SOURCE_TEXT_CHARS (28,000) with a warning', async () => {
      const longText = 'A'.repeat(MAX_SOURCE_TEXT_CHARS + 500);
      const source = await parseOnboardingTextOrUrlSource({
        sourceType: 'cv',
        inputKind: 'text',
        text: longText,
        label: 'Long CV Paste',
      });
      expect(source.parsed_ok).toBe(true);
      expect(source.input_kind).toBe('text');
      expect(source.raw_text.length).toBe(MAX_SOURCE_TEXT_CHARS);
      expect(source.warning).toBeTruthy();
      expect(source.warning!).toMatch(/dipotong|28,000/i);
    });

    it('handles LinkedIn URL fetch failure and login wall with Indonesian guidance and no throw', async () => {
      const savedMode = process.env.AI_RUNNER_MODE;
      const savedFetch = globalThis.fetch;
      delete process.env.AI_RUNNER_MODE;

      try {
        // Case 1: Network / fetch failure
        globalThis.fetch = (async () => {
          throw new Error('ECONNRESET simulated network error');
        }) as typeof globalThis.fetch;

        const failedSource = await parseOnboardingTextOrUrlSource({
          sourceType: 'linkedin',
          inputKind: 'url',
          url: 'https://www.linkedin.com/in/contoh-kandidat',
        });
        expect(failedSource.parsed_ok).toBe(false);
        expect(failedSource.input_kind).toBe('url');
        expect(failedSource.warning).toBeTruthy();
        expect(failedSource.warning!).toMatch(/Save to PDF/i);
        expect(failedSource.warning!).toMatch(/paste/i);
        expect(failedSource.warning!).toMatch(/screenshot/i);

        // Case 2: Login wall redirect / HTML response
        globalThis.fetch = (async () =>
          new Response('<html><body>Please sign in to view this LinkedIn profile. Join LinkedIn.</body></html>', {
            status: 200,
            headers: { 'content-type': 'text/html' },
          })) as typeof globalThis.fetch;

        const walledSource = await parseOnboardingTextOrUrlSource({
          sourceType: 'linkedin',
          inputKind: 'url',
          url: 'https://www.linkedin.com/in/contoh-kandidat-wall',
        });
        expect(walledSource.parsed_ok).toBe(false);
        expect(walledSource.input_kind).toBe('url');
        expect(walledSource.warning).toBeTruthy();
        expect(walledSource.warning!).toMatch(/Save to PDF/i);
        expect(walledSource.warning!).toMatch(/paste/i);
        expect(walledSource.warning!).toMatch(/screenshot/i);
      } finally {
        globalThis.fetch = savedFetch;
        restoreEnv('AI_RUNNER_MODE', savedMode);
      }
    });
  });

  describe('Migration-safe seeding & legacy settings compatibility', () => {
    it('initializes master_onboarding.status === not_started on a fresh empty store with no 00_master/', async () => {
      const store = openStore({ driver: 'local', rootDir: tmpDataDir });
      try {
        const missingMasterYaml = path.join(tmpParent, 'no_00_master', 'master_cv.yaml');
        await seedDefaultsIfNeeded(store, {
          cvYamlPath: missingMasterYaml,
          factBankMdPath: path.join(tmpParent, 'no_00_master', 'master_cv.md'),
          portfolioJsPath: path.join(tmpParent, 'no_00_master', 'master-data.js'),
        });

        const doc = await store.getDoc<{ value: MasterOnboardingState }>(
          COLLECTIONS.masterDocuments,
          MASTER_ONBOARDING_DOC_ID
        );
        expect(doc).not.toBeNull();
        expect(doc!.value.status).toBe('not_started');
        expect(doc!.value.finalized_at).toBeNull();
      } finally {
        await store.close();
      }
    });

    it('initializes master_onboarding.status === ready when master_cv is pre-populated', async () => {
      const store = openStore({ driver: 'local', rootDir: tmpDataDir });
      try {
        const bundle = makeSampleBundle();
        await store.setDoc(COLLECTIONS.masterDocuments, 'master_cv', {
          value: bundle.master_cv,
          updated_at: new Date().toISOString(),
        });

        const missingMasterYaml = path.join(tmpParent, 'no_00_master', 'master_cv.yaml');
        await seedDefaultsIfNeeded(store, {
          cvYamlPath: missingMasterYaml,
          factBankMdPath: path.join(tmpParent, 'no_00_master', 'master_cv.md'),
          portfolioJsPath: path.join(tmpParent, 'no_00_master', 'master-data.js'),
        });

        const repo = new JobHuntingRepo(store);
        const state = await repo.getOnboardingState();
        expect(state.status).toBe('ready');
        expect(state.finalized_at).not.toBeNull();
      } finally {
        await store.close();
      }
    });

    it('initializes master_onboarding.status === ready when at least one application exists', async () => {
      const store = openStore({ driver: 'local', rootDir: tmpDataDir });
      try {
        const repo = new JobHuntingRepo(store);
        await repo.createApplication({
          source_type: 'link',
          source_value: 'https://example.com/jobs/existing',
          role_title: 'Existing Role',
          company_name: 'Existing Corp',
        });

        const missingMasterYaml = path.join(tmpParent, 'no_00_master', 'master_cv.yaml');
        await seedDefaultsIfNeeded(store, {
          cvYamlPath: missingMasterYaml,
          factBankMdPath: path.join(tmpParent, 'no_00_master', 'master_cv.md'),
          portfolioJsPath: path.join(tmpParent, 'no_00_master', 'master-data.js'),
        });

        const state = await repo.getOnboardingState();
        expect(state.status).toBe('ready');
        expect(state.finalized_at).not.toBeNull();
      } finally {
        await store.close();
      }
    });

    it('falls back cleanly to ai_stages.write_docs when legacy app_settings omits master_synthesis', async () => {
      const store = openStore({ driver: 'local', rootDir: tmpDataDir });
      try {
        await seedDefaultsIfNeeded(store, {
          cvYamlPath: path.join(tmpParent, 'no_00_master', 'master_cv.yaml'),
          factBankMdPath: path.join(tmpParent, 'no_00_master', 'master_cv.md'),
          portfolioJsPath: path.join(tmpParent, 'no_00_master', 'master-data.js'),
        });

        const raw = await store.getDoc<{ value: Record<string, unknown>; updated_at: string }>(
          COLLECTIONS.settings,
          'app_settings'
        );
        expect(raw).not.toBeNull();
        const aiStages = { ...(raw!.value.ai_stages as Record<string, unknown>) };
        delete aiStages.master_synthesis;
        aiStages.write_docs = { cli: 'gemini', model: 'legacy-write-docs-model' };

        await store.setDoc(COLLECTIONS.settings, 'app_settings', {
          value: { ...raw!.value, ai_stages: aiStages },
          updated_at: new Date().toISOString(),
        });

        const repo = new JobHuntingRepo(store);
        const settings = await repo.getSettings();
        expect(settings.ai_stages.master_synthesis).toEqual({
          cli: 'gemini',
          model: 'legacy-write-docs-model',
        });
      } finally {
        await store.close();
      }
    });
  });

  describe('End-to-end Onboarding API flow', () => {
    it('blocks unauthenticated GET /api/onboarding with 401 when localWorkspace is false', async () => {
      const store = openStore({ driver: 'local', rootDir: tmpDataDir });
      try {
        const { app } = await createApp({
          store,
          localWorkspace: false,
          serveStaticFiles: false,
        });
        const res = await app.request('/api/onboarding');
        expect(res.status).toBe(401);
      } finally {
        await store.close();
      }
    });

    it('runs full upload, delete, generate, export, import, draft edit, finalize isolation, reopen, and skip flow', async () => {
      const store = openStore({ driver: 'local', rootDir: tmpDataDir });
      try {
        const { app, repo } = await createApp({
          store,
          localWorkspace: true,
          serveStaticFiles: false,
        });

        const req = (url: string, init?: RequestInit) =>
          app.request(url, {
            ...init,
            headers: {
              ...LOCAL_HEADERS,
              ...(init?.headers as Record<string, string> | undefined),
            },
          });

        // Start from a clean onboarding state with zero sources and no draft
        await repo.saveOnboardingState({
          status: 'not_started',
          sources: [],
          draft: null,
          error_message: null,
          activity_text: null,
          updated_at: new Date().toISOString(),
          finalized_at: null,
        });

        // 1. Generate with no readable sources -> 400
        const genEmptyRes = await req('/api/onboarding/generate', {
          method: 'POST',
        });
        expect(genEmptyRes.status).toBe(400);

        // 2. Upload file source (multipart) -> 201, then DELETE -> 200 and remove file on disk
        const form = new FormData();
        form.append('source_type', 'cv');
        form.append('label', 'Temp CV File');
        form.append('file', new File(['Temporary CV content for deletion test.'], 'temp-cv.md', { type: 'text/markdown' }));

        const uploadRes = await req('/api/onboarding/sources', {
          method: 'POST',
          body: form,
        });
        expect(uploadRes.status).toBe(201);
        const uploadBody = (await uploadRes.json()) as {
          source: OnboardingSource;
          state: MasterOnboardingState;
        };
        expect(uploadBody.source.parsed_ok).toBe(true);
        expect(uploadBody.source.file_path).toBeTruthy();
        expect(fs.existsSync(uploadBody.source.file_path!)).toBe(true);

        const deleteRes = await req(`/api/onboarding/sources/${uploadBody.source.id}`, {
          method: 'DELETE',
        });
        expect(deleteRes.status).toBe(200);
        expect(fs.existsSync(uploadBody.source.file_path!)).toBe(false);
        const deleteBody = (await deleteRes.json()) as { state: MasterOnboardingState };
        expect(deleteBody.state.sources).toHaveLength(0);

        // 3. Add text source -> 201
        const textRes = await req('/api/onboarding/sources', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            source_type: 'cv',
            input_kind: 'text',
            label: 'Main CV Paste',
            text: 'Budi Pratama - Product Analyst with 3 years experience in SQL and Looker.',
          }),
        });
        expect(textRes.status).toBe(201);
        const textBody = (await textRes.json()) as { source: OnboardingSource };
        expect(textBody.source.parsed_ok).toBe(true);

        // 4. Generate with readable source -> 202 and async transition to 'reviewing'
        const genRes = await req('/api/onboarding/generate', {
          method: 'POST',
        });
        expect(genRes.status).toBe(202);
        const afterGen = await waitForDraftingComplete(app);
        expect(afterGen.status).toBe('reviewing');
        expect(afterGen.draft).not.toBeNull();
        expect(afterGen.draft!.master_cv.name.length).toBeGreaterThan(0);
        expect(afterGen.draft!.master_fact_bank.length).toBeGreaterThan(0);
        expect(afterGen.draft!.master_portfolio.slideOrder.length).toBeGreaterThan(0);
        expect(Array.isArray(afterGen.draft!.conflicts)).toBe(true);
        expect(afterGen.draft!.conflicts.length).toBeGreaterThan(0);
        expect(Array.isArray(afterGen.draft!.missing_info)).toBe(true);
        expect(afterGen.draft!.missing_info.length).toBeGreaterThan(0);

        const initialDraft = afterGen.draft!;

        // 5. Export prompt and downloadable JSON bundle
        const exportPromptRes = await req('/api/onboarding/export?format=prompt&source=draft');
        expect(exportPromptRes.status).toBe(200);
        const exportPromptBody = (await exportPromptRes.json()) as { prompt: string; filename: string };
        expect(exportPromptBody.prompt).toContain('MasterBundle');
        expect(exportPromptBody.prompt).toContain(initialDraft.master_cv.name);
        expect(exportPromptBody.prompt).toContain(initialDraft.conflicts[0]!.detail);
        expect(exportPromptBody.prompt).toContain(initialDraft.missing_info[0]!);

        const exportJsonRes = await req('/api/onboarding/export?format=json&source=draft');
        expect(exportJsonRes.status).toBe(200);
        expect(exportJsonRes.headers.get('content-disposition')).toContain('master-bundle.json');
        const exportedBundleRaw = await exportJsonRes.json();
        const exportedBundle = MasterBundleSchema.parse(exportedBundleRaw);
        expect(exportedBundle.schema_version).toBe(1);

        // 6. Import: invalid JSON -> { valid: false, applied: false, errors, fix_prompt }
        const invalidJsonRes = await req('/api/onboarding/import', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ raw_text: '{not valid json', apply: false }),
        });
        expect(invalidJsonRes.status).toBe(200);
        const invalidJsonBody = (await invalidJsonRes.json()) as ChatGptImportResult;
        expect(invalidJsonBody.valid).toBe(false);
        expect(invalidJsonBody.applied).toBe(false);
        expect(invalidJsonBody.errors.length).toBeGreaterThan(0);
        expect(invalidJsonBody.fix_prompt).toBeTruthy();

        // 7. Import: valid JSON missing required schema field -> fix_prompt contains missing field path
        const missingFieldPayload = {
          schema_version: 1,
          master_cv: exportedBundle.master_cv,
          master_fact_bank: exportedBundle.master_fact_bank,
          // master_portfolio intentionally omitted (required in MasterBundleSchema)
        };
        const missingFieldRes = await req('/api/onboarding/import', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ raw_text: JSON.stringify(missingFieldPayload), apply: false }),
        });
        expect(missingFieldRes.status).toBe(200);
        const missingFieldBody = (await missingFieldRes.json()) as ChatGptImportResult;
        expect(missingFieldBody.valid).toBe(false);
        expect(missingFieldBody.applied).toBe(false);
        expect(missingFieldBody.errors.some((e) => e.path.includes('master_portfolio'))).toBe(true);
        expect(missingFieldBody.fix_prompt).toContain('master_portfolio');

        // 8. Import: valid fenced JSON with apply: false -> preview diff without mutating draft
        const draftCandidate = makeSampleBundle();
        const fencedRaw = `Berikut hasil revisinya:\n\`\`\`json\n${JSON.stringify(draftCandidate, null, 2)}\n\`\`\``;
        const previewRes = await req('/api/onboarding/import', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ raw_text: fencedRaw, apply: false, target: 'draft' }),
        });
        expect(previewRes.status).toBe(200);
        const previewBody = (await previewRes.json()) as ChatGptImportResult;
        expect(previewBody.valid).toBe(true);
        expect(previewBody.applied).toBe(false);
        expect(previewBody.diff).not.toBeNull();
        expect(previewBody.diff!.new_name).toBe('Rina Kusuma');

        const stateAfterPreview = (await (await req('/api/onboarding')).json()) as MasterOnboardingState;
        expect(stateAfterPreview.draft!.master_cv.name).toBe(initialDraft.master_cv.name);

        // 9. Import: apply: true, target: 'draft' -> updates draft
        const applyDraftRes = await req('/api/onboarding/import', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ raw_text: fencedRaw, apply: true, target: 'draft' }),
        });
        expect(applyDraftRes.status).toBe(200);
        const applyDraftBody = (await applyDraftRes.json()) as ChatGptImportResult;
        expect(applyDraftBody.valid).toBe(true);
        expect(applyDraftBody.applied).toBe(true);

        const stateAfterApplyDraft = (await (await req('/api/onboarding')).json()) as MasterOnboardingState;
        expect(stateAfterApplyDraft.draft!.master_cv.name).toBe('Rina Kusuma');
        expect(stateAfterApplyDraft.draft!.conflicts).toEqual(initialDraft.conflicts);
        expect(stateAfterApplyDraft.draft!.missing_info).toEqual(initialDraft.missing_info);

        // 10. Import: apply: true, target: 'master' -> updates master_documents directly
        const directMasterBundle = makeSampleBundle({
          master_fact_bank: '# Direct Master Import Fact Bank',
          master_cv: {
            ...draftCandidate.master_cv,
            name: 'Direct Master Candidate',
          },
        });
        const applyMasterRes = await req('/api/onboarding/import', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            raw_text: JSON.stringify(directMasterBundle),
            apply: true,
            target: 'master',
          }),
        });
        expect(applyMasterRes.status).toBe(200);
        const applyMasterBody = (await applyMasterRes.json()) as ChatGptImportResult;
        expect(applyMasterBody.valid).toBe(true);
        expect(applyMasterBody.applied).toBe(true);

        const masterAfterDirectImport = await repo.getMasterDocuments();
        expect(masterAfterDirectImport.master_cv.name).toBe('Direct Master Candidate');
        expect(masterAfterDirectImport.master_fact_bank).toBe('# Direct Master Import Fact Bank');

        // 11. PUT /api/onboarding/draft updates draft and preserves conflicts/missing_info when omitted
        const putDraftRes = await req('/api/onboarding/draft', {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            master_cv: { ...draftCandidate.master_cv, name: 'Rina Kusuma Final' },
            master_fact_bank: '# Fact Bank Final\n\nTerverifikasi.',
            master_portfolio: draftCandidate.master_portfolio,
          }),
        });
        expect(putDraftRes.status).toBe(200);
        const putDraftBody = (await putDraftRes.json()) as { state: MasterOnboardingState };
        expect(putDraftBody.state.status).toBe('reviewing');
        expect(putDraftBody.state.draft!.master_cv.name).toBe('Rina Kusuma Final');
        expect(putDraftBody.state.draft!.conflicts).toEqual(initialDraft.conflicts);
        expect(putDraftBody.state.draft!.missing_info).toEqual(initialDraft.missing_info);

        // Create an existing application BEFORE finalize to verify snapshot isolation
        const existingApp = await repo.createApplication({
          source_type: 'link',
          source_value: 'https://example.com/jobs/snapshot-check',
          role_title: 'Analyst',
          company_name: 'Snapshot Corp',
        });
        const snapshotBeforeFinalize = await repo.getApplicationMasterSnapshot(existingApp.id);
        expect(snapshotBeforeFinalize).not.toBeNull();
        expect(snapshotBeforeFinalize!.master_cv.name).toBe('Direct Master Candidate');

        // 12. POST /api/onboarding/finalize writes master docs, sets ready, leaves existing snapshot untouched
        const finalizeRes = await req('/api/onboarding/finalize', {
          method: 'POST',
        });
        expect(finalizeRes.status).toBe(200);
        const finalizeBody = (await finalizeRes.json()) as { state: MasterOnboardingState };
        expect(finalizeBody.state.status).toBe('ready');
        expect(finalizeBody.state.finalized_at).not.toBeNull();

        const masterAfterFinalize = await repo.getMasterDocuments();
        expect(masterAfterFinalize.master_cv.name).toBe('Rina Kusuma Final');
        expect(masterAfterFinalize.master_fact_bank).toBe('# Fact Bank Final\n\nTerverifikasi.');
        expect(masterAfterFinalize.master_portfolio.slideOrder).toEqual(['intro', 'case-study-1', 'closing']);

        const snapshotAfterFinalize = await repo.getApplicationMasterSnapshot(existingApp.id);
        expect(snapshotAfterFinalize).toEqual(snapshotBeforeFinalize);

        // 13. POST /api/onboarding/reopen reopens to 'reviewing'
        const reopenRes = await req('/api/onboarding/reopen', {
          method: 'POST',
        });
        expect(reopenRes.status).toBe(200);
        const reopenBody = (await reopenRes.json()) as { state: MasterOnboardingState };
        expect(reopenBody.state.status).toBe('reviewing');

        // 14. POST /api/onboarding/skip sets 'ready' without overwriting existing master docs
        const skipRes = await req('/api/onboarding/skip', {
          method: 'POST',
        });
        expect(skipRes.status).toBe(200);
        const skipBody = (await skipRes.json()) as { state: MasterOnboardingState };
        expect(skipBody.state.status).toBe('ready');

        const masterAfterSkip = await repo.getMasterDocuments();
        expect(masterAfterSkip.master_cv.name).toBe('Rina Kusuma Final');
        expect(masterAfterSkip.master_fact_bank).toBe('# Fact Bank Final\n\nTerverifikasi.');
        expect(masterAfterSkip.master_portfolio.slideOrder).toEqual(['intro', 'case-study-1', 'closing']);
      } finally {
        await store.close();
      }
    });
  });

  describe('Portfolio arbitrary slideOrder compatibility', () => {
    it('accepts arbitrary non-hardcoded slideOrder keys in PortfolioOverridesSchema', () => {
      const parsed = PortfolioOverridesSchema.parse({
        slideOrder: ['intro', 'case-study-1', 'closing'],
      });
      expect(parsed.slideOrder).toEqual(['intro', 'case-study-1', 'closing']);
    });
  });
});
