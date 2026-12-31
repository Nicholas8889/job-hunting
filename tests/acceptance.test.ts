import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server/app.js';
import { openStore } from '../server/db/database.js';
import * as aiEngine from '../server/ai/index.js';
import * as pdfEngine from '../server/render/index.js';
import type {
  ApplicationDetailResponse,
  ApplicationRecord,
  DocumentVersionRecord,
  TailoredCv,
} from '../shared/types.js';

async function waitFor(
  predicate: () => Promise<boolean> | boolean,
  timeoutMs = 10_000,
  intervalMs = 50
): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await predicate()) return;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`Timed out waiting for condition after ${timeoutMs}ms`);
}

function getCookie(res: Response): string {
  const header = res.headers.get('set-cookie');
  if (!header) throw new Error('Expected Set-Cookie header');
  return header.split(';')[0]!;
}

describe('End-to-end Acceptance Criteria (NoSQL + Auth + REQUIREMENTS.md)', () => {
  let tmpDir: string;
  let origMockEnv: string | undefined;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jh-accept-nosql-'));
    origMockEnv = process.env.AI_RUNNER_MODE;
    process.env.AI_RUNNER_MODE = 'mock';
  });

  afterEach(() => {
    aiEngine.setMockAiRunner(null);
    if (origMockEnv === undefined) {
      delete process.env.AI_RUNNER_MODE;
    } else {
      process.env.AI_RUNNER_MODE = origMockEnv;
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('covers Auth setup, App #1 (without Iterate), App #2 (1 of 3 Iterate suggestions + manual edit + Master isolation), PDF downloads before applied_at, and restart persistence', async () => {
    const store = openStore({ driver: 'local', rootDir: tmpDir });
    const bundle = await createApp({
      store,
      aiEngine,
      pdfEngine,

      serveStaticFiles: false,
    });
    const { app, repo } = bundle;

    // Authenticate via first-run setup
    const setupRes = await app.request('/api/auth/setup', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'nicholas', password: 'test-password-123' }),
    });
    expect(setupRes.status).toBe(201);
    const cookie = getCookie(setupRes);
    const authHeaders = (extra?: Record<string, string>) => ({ cookie, ...(extra ?? {}) });

    const originalMasterCv = JSON.parse(
      JSON.stringify((await repo.getMasterDocuments()).master_cv)
    ) as TailoredCv;

    let lastApplyPrompt = '';
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (urlStr.startsWith('http://127.0.0.1') || urlStr.startsWith('http://localhost')) {
        return originalFetch(input, init);
      }
      return new Response('<html><body><h1>Business Analyst</h1><p>PT Uji Satu — Jakarta. Gather requirements, SQL, BPMN.</p></body></html>', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      });
    }) as typeof fetch;

    aiEngine.setMockAiRunner(async ({ schemaName, prompt }) => {
      if (schemaName === 'ExtractedJob') {
        return JSON.stringify({
          status: 'ok',
          role_title: 'Business Analyst',
          company_name: 'PT Uji Satu',
          location: 'Jakarta',
          employment_type: 'Full-time',
          description: 'Analyze requirements, workflow mapping, and SIT/UAT.',
          responsibilities: ['Gather requirements', 'Map BPMN flows', 'Coordinate SIT/UAT'],
          requirements: ['SQL', 'Figma', 'Structured analysis'],
          skills: ['SQL', 'BPMN', 'Figma'],
          language: 'en',
          source_url: 'https://jobs.example.com/ba',
          named_contacts: ['Rina HR'],
          error_reason: null,
        });
      }
      if (schemaName === 'CompanyResearch') {
        return JSON.stringify({
          company_name: 'PT Uji Satu',
          industry: 'Financial Services',
          summary: 'Digital banking and payment services.',
          products_services: ['Mobile Banking'],
          target_customers: ['Retail & SME'],
          sources: [{ title: 'Official Site', url: 'https://example.com' }],
          partial: false,
          notes: null,
        });
      }
      if (schemaName === 'TailoredDocsResult') {
        return JSON.stringify({
          cv: {
            ...originalMasterCv,
            summary: ['Initial AI summary tailored for Business Analyst.'],
          },
          portfolio_overrides: {
            slideOrder: ['cover', 'profile', 'bcaOverview', 'closing'],
          },
          tailoring_notes: 'Prioritized BCA internship and Pepermint case study.',
        });
      }
      if (schemaName === 'IterateFeedback') {
        return JSON.stringify({
          strengths: ['Strong BCA internship alignment', 'Fact-anchored project metrics'],
          suggestions: [
            { id: 's1', document: 'cv', section: 'summary', reason: 'Lead with 4 development phases.', proposal: 'Highlight 4 development phases in opening summary sentence.' },
            { id: 's2', document: 'cv', section: 'experience', reason: 'Reorder SQL bullet first.', proposal: 'Move SQL query optimization bullet to top of Experience.' },
            { id: 's3', document: 'portfolio', section: 'slideOrder', reason: 'Add bcaWork slide.', proposal: 'Include bcaWork slide after bcaOverview.' },
          ],
        });
      }
      if (schemaName === 'ApplyRevisionResult') {
        lastApplyPrompt = prompt;
        return JSON.stringify({
          cv: {
            ...originalMasterCv,
            summary: ['[MANUAL EDIT PRESERVED] Applied suggestion s1: 4 development phases.'],
          },
          portfolio_overrides: {
            slideOrder: ['cover', 'profile', 'bcaOverview', 'closing'],
          },
          summary: 'Applied only s1; preserved manual edits and skipped s2 & s3.',
        });
      }
      if (schemaName === 'ContactsResult') {
        return JSON.stringify({
          contacts: [
            {
              name: 'Rina HR',
              title: 'Talent Acquisition Specialist',
              relevance_reason: 'Named directly in job posting',
              source_url: 'https://linkedin.com/in/rina-hr-example',
              linkedin_url: 'https://linkedin.com/in/rina-hr-example',
              work_email: null,
            },
          ],
          notes: null,
        });
      }
      if (schemaName === 'FollowUpDrafts') {
        return JSON.stringify({
          email_subject: 'Follow-Up: Business Analyst Application',
          email_body: 'Hi Rina, I recently applied for the Business Analyst role. My BCA internship covered requirements, BPMN, and SIT/UAT across 4 phases. Happy to discuss further.',
          linkedin_message: 'Hi Rina, I just submitted my application for Business Analyst at PT Uji Satu. Would love to connect!',
        });
      }
      throw new Error(`Unexpected schemaName: ${schemaName}`);
    });

    const createdSlugs: string[] = [];
    let storeClosed = false;
    try {
      // (a) Application #1 — WITHOUT Iterate
      const res1 = await app.request('/api/applications', {
        method: 'POST',
        headers: authHeaders({ 'content-type': 'application/json' }),
        body: JSON.stringify({ source_type: 'link', source_url: 'https://jobs.example.com/ba-1' }),
      });
      expect(res1.status).toBe(201);
      const { application: app1 } = (await res1.json()) as { application: ApplicationRecord };
      createdSlugs.push(app1.slug);

      await waitFor(async () => {
        const cur = await repo.getApplication(app1.id);
        return cur?.stage === 'review' && cur?.substatus === 'waiting';
      });

      const detail1BeforeFinalize = (await repo.getApplicationDetail(app1.id))!;
      expect(detail1BeforeFinalize.documents.cv).toHaveLength(1);
      expect(detail1BeforeFinalize.documents.portfolio).toHaveLength(1);
      expect(detail1BeforeFinalize.documents.motivation_letter).toHaveLength(0);
      expect(detail1BeforeFinalize.iterate_runs).toHaveLength(0);

      // Finalize WITHOUT Iterate
      const fin1 = await app.request(`/api/applications/${app1.id}/finalize`, {
        method: 'POST',
        headers: authHeaders(),
      });
      expect(fin1.status).toBe(200);
      const { application: app1Final } = (await fin1.json()) as { application: ApplicationRecord };
      expect(app1Final.stage).toBe('ready');
      expect(app1Final.applied_at).toBeNull();

      // Download separate CV & Portfolio PDFs WHILE applied_at IS STILL NULL
      const cvPdfRes1 = await app.request(`/api/applications/${app1.id}/pdf/cv`, { headers: authHeaders() });
      expect(cvPdfRes1.status).toBe(200);
      expect(cvPdfRes1.headers.get('content-type')).toContain('application/pdf');
      const cvBuf1 = Buffer.from(await cvPdfRes1.arrayBuffer());
      expect(cvBuf1.subarray(0, 5).toString('ascii')).toBe('%PDF-');
      expect(cvBuf1.length).toBeGreaterThan(1000);

      const pfPdfRes1 = await app.request(`/api/applications/${app1.id}/pdf/portfolio`, { headers: authHeaders() });
      expect(pfPdfRes1.status).toBe(200);
      expect(pfPdfRes1.headers.get('content-type')).toContain('application/pdf');
      const pfBuf1 = Buffer.from(await pfPdfRes1.arrayBuffer());
      expect(pfBuf1.subarray(0, 5).toString('ascii')).toBe('%PDF-');
      expect(pfBuf1.length).toBeGreaterThan(5000);

      await waitFor(async () => (await repo.listContacts(app1.id)).length === 1);
      expect((await repo.listContacts(app1.id))[0].work_email).toBeNull();

      // Mark as Applied
      const apply1 = await app.request(`/api/applications/${app1.id}/mark-applied`, {
        method: 'POST',
        headers: authHeaders({ 'content-type': 'application/json' }),
        body: JSON.stringify({ applied_at: '2026-12-28' }),
      });
      expect(apply1.status).toBe(200);
      const { application: app1Applied } = (await apply1.json()) as { application: ApplicationRecord };
      expect(app1Applied.stage).toBe('applied');
      expect(app1Applied.applied_at).toBe('2026-12-28');
      expect(app1Applied.applied_cv_version).toBe(1);
      expect(app1Applied.applied_portfolio_version).toBe(1);

      await waitFor(async () => (await repo.getFollowUpDraft(app1.id)) !== null);

      // (b) Application #2 — Iterate (3 suggestions), select ONLY 1 of 3
      const res2 = await app.request('/api/applications', {
        method: 'POST',
        headers: authHeaders({ 'content-type': 'application/json' }),
        body: JSON.stringify({ source_type: 'link', source_url: 'https://jobs.example.com/ba-2' }),
      });
      expect(res2.status).toBe(201);
      const { application: app2 } = (await res2.json()) as { application: ApplicationRecord };
      createdSlugs.push(app2.slug);

      await waitFor(async () => {
        const cur = await repo.getApplication(app2.id);
        return cur?.stage === 'review' && cur?.substatus === 'waiting';
      });

      const currentCv2 = (await repo.getLatestDocument<TailoredCv>(app2.id, 'cv'))!;
      const manualSaveRes = await app.request(`/api/applications/${app2.id}/documents/cv`, {
        method: 'PUT',
        headers: authHeaders({ 'content-type': 'application/json' }),
        body: JSON.stringify({
          content: { ...currentCv2.content, summary: ['[MANUAL EDIT PRESERVED] Original user edit.'] },
        }),
      });
      expect(manualSaveRes.status).toBe(200);
      const { version: manualCvVer } = (await manualSaveRes.json()) as { version: DocumentVersionRecord<TailoredCv> };
      expect(manualCvVer.version_num).toBe(2);
      expect(manualCvVer.created_by).toBe('manual_edit');

      const iterRes = await app.request(`/api/applications/${app2.id}/iterate`, {
        method: 'POST',
        headers: authHeaders({ 'content-type': 'application/json' }),
        body: JSON.stringify({}),
      });
      expect(iterRes.status).toBe(200);
      await waitFor(async () => (await repo.listIterateRuns(app2.id)).length === 1);

      const iterRun = (await repo.listIterateRuns(app2.id))[0];
      expect(iterRun.items).toHaveLength(3);
      expect(iterRun.items.every((i) => i.selected === false && i.applied === false)).toBe(true);

      const item1 = iterRun.items.find((i) => i.suggestion_id === 's1')!;
      const patchRes = await app.request(`/api/applications/${app2.id}/feedback/${item1.id}`, {
        method: 'PATCH',
        headers: authHeaders({ 'content-type': 'application/json' }),
        body: JSON.stringify({ selected: true }),
      });
      expect(patchRes.status).toBe(200);

      const applySelRes = await app.request(`/api/applications/${app2.id}/apply-selected`, {
        method: 'POST',
        headers: authHeaders({ 'content-type': 'application/json' }),
        body: JSON.stringify({ selected_ids: [item1.id] }),
      });
      expect(applySelRes.status).toBe(200);

      // CV persistence precedes the feedback flags and the final status update.
      await waitFor(async () => (await repo.getApplication(app2.id))?.waiting_action === 'Review hasil revisi');
      expect((await repo.listDocuments(app2.id, 'cv')).length).toBeGreaterThanOrEqual(3);

      const afterRun = (await repo.listIterateRuns(app2.id))[0];
      expect(afterRun.items.filter((i) => i.applied)).toHaveLength(1);
      expect(afterRun.items.find((i) => i.suggestion_id === 's1')?.applied).toBe(true);
      expect(afterRun.items.find((i) => i.suggestion_id === 's2')?.applied).toBe(false);
      expect(afterRun.items.find((i) => i.suggestion_id === 's3')?.applied).toBe(false);

      expect(lastApplyPrompt).toContain('[MANUAL EDIT PRESERVED]');
      expect(lastApplyPrompt).toContain('Highlight 4 development phases');
      expect(lastApplyPrompt).not.toContain('Move SQL query optimization bullet');
      expect(lastApplyPrompt).not.toContain('Include bcaWork slide');

      const cvVersions2 = await repo.listDocuments<TailoredCv>(app2.id, 'cv');
      expect(cvVersions2).toHaveLength(3);
      expect(cvVersions2[1].content.summary[0]).toBe('[MANUAL EDIT PRESERVED] Original user edit.');
      expect(cvVersions2[2].created_by).toBe('ai_revision');
      expect(cvVersions2[2].content.summary[0]).toContain('[MANUAL EDIT PRESERVED]');

      // Master CV MUST remain untouched
      expect((await repo.getMasterDocuments()).master_cv).toEqual(originalMasterCv);

      const fin2 = await app.request(`/api/applications/${app2.id}/finalize`, {
        method: 'POST',
        headers: authHeaders(),
      });
      expect(fin2.status).toBe(200);
      expect((await repo.getApplication(app2.id))?.applied_at).toBeNull();

      const cvPdfRes2 = await app.request(`/api/applications/${app2.id}/pdf/cv`, { headers: authHeaders() });
      expect(cvPdfRes2.status).toBe(200);
      expect(Buffer.from(await cvPdfRes2.arrayBuffer()).subarray(0, 5).toString('ascii')).toBe('%PDF-');

      // Legacy scheduling is retired. A draft is saved for manual use in Gmail.
      const schedRes = await app.request(`/api/applications/${app1.id}/emails/schedule`, {
        method: 'POST',
        headers: authHeaders({ 'content-type': 'application/json' }),
        body: JSON.stringify({
          to_email: 'rina@example.com',
          subject: 'Follow-up',
          body: 'Halo Rina',
          scheduled_at: new Date().toISOString(),
        }),
      });
      expect(schedRes.status).toBe(410);
      const draftRes = await app.request(`/api/applications/${app1.id}/followup`, {
        method: 'PUT', headers: authHeaders({ 'content-type': 'application/json' }),
        body: JSON.stringify({ to_email: 'rina+hr@example.com', email_subject: 'Follow-up', email_body: 'Halo Rina', linkedin_message: '' }),
      });
      expect(draftRes.status).toBe(200);

      await waitFor(async () => (await repo.listContacts(app2.id)).length === 1);
      await store.close();
      storeClosed = true;

      // (c) Restart / Reopen NoSQL store check (session cookie must also persist!)
      const storeRestart = openStore({ driver: 'local', rootDir: tmpDir });
      try {
        const restartBundle = await createApp({
          store: storeRestart,
          aiEngine,
          pdfEngine,

          serveStaticFiles: false,
        });

        expect(restartBundle).not.toHaveProperty('scheduler');

        const d1Res = await restartBundle.app.request(`/api/applications/${app1.id}`, {
          headers: authHeaders(),
        });
        expect(d1Res.status).toBe(200);
        const d1 = (await d1Res.json()) as ApplicationDetailResponse;
        expect(d1.application.stage).toBe('applied');
        expect(d1.application.applied_at).toBe('2026-12-28');
        expect(d1.scheduled_emails).toHaveLength(0);
        expect(d1.follow_up_draft?.to_email).toBe('rina+hr@example.com');
        expect(d1.activity_logs.length).toBeGreaterThan(2);

        const d2Res = await restartBundle.app.request(`/api/applications/${app2.id}`, {
          headers: authHeaders(),
        });
        expect(d2Res.status).toBe(200);
        const d2 = (await d2Res.json()) as ApplicationDetailResponse;
        expect(d2.application.stage).toBe('ready');
        expect(d2.documents.cv).toHaveLength(3);
        expect(d2.iterate_runs).toHaveLength(1);
        expect(d2.iterate_runs[0].items.filter((i) => i.applied)).toHaveLength(1);
      } finally {
        await storeRestart.close();
      }
    } finally {
      if (!storeClosed) {
        await store.close().catch(() => undefined);
      }
      const appsDir = path.resolve(process.cwd(), '..', '01_applications');
      for (const slug of createdSlugs) {
        const dir = path.join(appsDir, slug);
        if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
      }
      globalThis.fetch = originalFetch;
    }
  }, 90_000);
});
