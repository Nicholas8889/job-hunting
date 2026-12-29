import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../server/app.js';
import { LocalNoSqlStore } from '../server/db/store.js';
import type { AiEngineModule, ApplicationRecord } from '../shared/types.js';

function createStubAiEngine(opts: { cliInstalled: boolean }) {
  const runIntakeAndGenerate = vi.fn(async () => {});
  const retryFailedStage = vi.fn(async () => {});
  const engine: AiEngineModule = {
    discoverAiClis: vi.fn(async () => ({
      clis: [
        {
          cli: 'codex',
          installed: opts.cliInstalled,
          executable: opts.cliInstalled ? '/usr/bin/codex' : null,
          version: opts.cliInstalled ? '1.0.0' : null,
          models: [],
          error: null,
        },
        {
          cli: 'agy',
          installed: false,
          executable: null,
          version: null,
          models: [],
          error: null,
        },
        {
          cli: 'vercel-gateway',
          installed: false,
          executable: null,
          version: null,
          models: [],
          error: null,
        },
        {
          cli: 'gemini',
          installed: false,
          executable: null,
          version: null,
          models: [],
          error: null,
        },
        {
          cli: 'openai',
          installed: false,
          executable: null,
          version: null,
          models: [],
          error: null,
        },
      ],
      defaults: {
        extract_research: { cli: 'codex', model: 'gpt-5' },
        write_docs: { cli: 'codex', model: 'gpt-5' },
        master_synthesis: { cli: 'codex', model: 'gpt-5' },
        iterate: { cli: 'codex', model: 'gpt-5' },
        apply_revision: { cli: 'codex', model: 'gpt-5' },
        contact_research: { cli: 'codex', model: 'gpt-5' },
        followup_drafts: { cli: 'codex', model: 'gpt-5' },
      },
      checked_at: new Date().toISOString(),
    })),
    runIntakeAndGenerate,
    retryFailedStage,
    runMotivationLetter: vi.fn(async () => ({}) as never),
    runIterate: vi.fn(async () => ({}) as never),
    runApplySelected: vi.fn(async () => ({}) as never),
    runContactResearch: vi.fn(async () => []),
    runFollowUpDrafts: vi.fn(async () => []),
  };
  return { engine, runIntakeAndGenerate, retryFailedStage };
}

describe('Queue-first job opening intake', () => {
  const savedEnv = { ...process.env };
  let tempDir = '';

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jh-queue-intake-'));
    delete process.env.AI_RUNNER_MODE;
    process.env.JOB_HUNTING_DATA_DIR = tempDir;
  });

  afterEach(() => {
    process.env = { ...savedEnv };
    if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('auto-queues job links when onboarding is not finished or CLI is unavailable', async () => {
    const store = new LocalNoSqlStore(tempDir);
    const { engine, runIntakeAndGenerate } = createStubAiEngine({ cliInstalled: false });
    const { app, repo } = await createApp({
      store,
      aiEngine: engine,
      localWorkspace: true,
      serveStaticFiles: false,
    });

    // Ensure onboarding is not_started
    await repo.reopenOnboarding();

    const res = await app.request('/api/applications', {
      method: 'POST',
      headers: { Host: '127.0.0.1:3456', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        source_type: 'link',
        source_url: 'https://example.com/jobs/senior-product-designer',
      }),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { application: ApplicationRecord; queued: boolean };
    expect(body.queued).toBe(true);
    expect(body.application.stage).toBe('prepare');
    expect(body.application.substatus).toBe('idle');
    expect(body.application.waiting_action).toBe('Belum diproses');
    expect(body.application.activity_text).toContain('antrian');
    expect(body.application.role_title).toContain('senior product designer');
    expect(runIntakeAndGenerate).not.toHaveBeenCalled();
  });

  it('processes queued applications via /process-queued and /retry (running initial intake)', async () => {
    const store = new LocalNoSqlStore(tempDir);
    const { engine, runIntakeAndGenerate, retryFailedStage } = createStubAiEngine({
      cliInstalled: true,
    });
    const { app, repo } = await createApp({
      store,
      aiEngine: engine,
      localWorkspace: true,
      serveStaticFiles: false,
    });

    // Queue 2 links explicitly even though CLI is installed
    const r1 = await app.request('/api/applications', {
      method: 'POST',
      headers: { Host: '127.0.0.1:3456', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        source_type: 'link',
        source_url: 'https://example.com/jobs/frontend-engineer',
        defer_processing: true,
      }),
    });
    const r2 = await app.request('/api/applications', {
      method: 'POST',
      headers: { Host: '127.0.0.1:3456', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        source_type: 'link',
        source_url: 'https://example.com/jobs/backend-engineer',
        defer_processing: true,
      }),
    });
    const app1 = ((await r1.json()) as { application: ApplicationRecord }).application;
    const app2 = ((await r2.json()) as { application: ApplicationRecord }).application;
    expect(runIntakeAndGenerate).not.toHaveBeenCalled();

    // Update Master Fact Bank before processing to verify snapshot refresh
    const master = await repo.getMasterDocuments();
    await repo.updateMasterDocuments({
      master_cv: master.master_cv,
      master_fact_bank: '# Updated Fact Bank After Setup',
      master_portfolio: master.master_portfolio,
    });

    // Process app1 via /retry
    const retryRes = await app.request(`/api/applications/${app1.id}/retry`, {
      method: 'POST',
      headers: { Host: '127.0.0.1:3456', 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(retryRes.status).toBe(200);

    // Process remaining queued (app2) via /process-queued
    const bulkRes = await app.request('/api/applications/process-queued', {
      method: 'POST',
      headers: { Host: '127.0.0.1:3456', 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(bulkRes.status).toBe(202);
    const bulkBody = (await bulkRes.json()) as { started_count: number };
    expect(bulkBody.started_count).toBe(1);

    // Wait briefly for queued microtasks to finish
    await new Promise((r) => setTimeout(r, 80));
    expect(runIntakeAndGenerate).toHaveBeenCalledTimes(2);
    expect(retryFailedStage).not.toHaveBeenCalled();

    const firstCallCtx = (runIntakeAndGenerate.mock.calls[0] as unknown as [{ masterSnapshot: { master_fact_bank: string } }])[0];
    expect(firstCallCtx.masterSnapshot.master_fact_bank).toBe('# Updated Fact Bank After Setup');
    expect(app2.id).toBeTruthy();
  });
});
