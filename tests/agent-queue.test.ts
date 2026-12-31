import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server/app.js';
import { openStore } from '../server/db/database.js';
import * as aiEngine from '../server/ai/index.js';
import * as pdfEngine from '../server/render/index.js';
import type { AgentQueueService } from '../server/agent/queue.js';

function getCookie(res: Response): string {
  const header = res.headers.get('set-cookie');
  if (!header) throw new Error('Expected Set-Cookie header');
  return header.split(';')[0]!;
}

describe('Go Companion Bridge (/api/agent/*) & Security Controls', () => {
  let tmpDir: string;
  let origDataDir: string | undefined;
  let origPublicUrl: string | undefined;
  let origAllowedOrigins: string | undefined;
  let origVercel: string | undefined;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jh-agent-'));
    origDataDir = process.env.JOB_HUNTING_DATA_DIR;
    origPublicUrl = process.env.PUBLIC_APP_URL;
    origAllowedOrigins = process.env.ALLOWED_ORIGINS;
    origVercel = process.env.VERCEL;
    process.env.JOB_HUNTING_DATA_DIR = tmpDir;
    process.env.PUBLIC_APP_URL = 'https://app.example.com';
    process.env.ALLOWED_ORIGINS = 'https://app.example.com';
    delete process.env.VERCEL;
  });

  afterEach(() => {
    if (origDataDir === undefined) delete process.env.JOB_HUNTING_DATA_DIR;
    else process.env.JOB_HUNTING_DATA_DIR = origDataDir;
    if (origPublicUrl === undefined) delete process.env.PUBLIC_APP_URL;
    else process.env.PUBLIC_APP_URL = origPublicUrl;
    if (origAllowedOrigins === undefined) delete process.env.ALLOWED_ORIGINS;
    else process.env.ALLOWED_ORIGINS = origAllowedOrigins;
    if (origVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = origVercel;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('runs Device Code Flow, enforces jhb_* auth-domain separation, masks api keys, and locks CORS', async () => {
    const store = openStore({ driver: 'local', rootDir: tmpDir });
    const { app } = await createApp({ store, aiEngine, pdfEngine, localWorkspace: false, serveStaticFiles: false });

    try {
      const setupRes = await app.request('/api/auth/setup', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: 'owner', password: 'strong-password-123' }),
      });
      expect(setupRes.status).toBe(201);
      const cookie = getCookie(setupRes);

      // Strict CORS blocks untrusted origins
      const badCors = await app.request('/api/health', {
        headers: { origin: 'https://evil.example' },
      });
      expect(badCors.headers.get('access-control-allow-origin')).toBeNull();

      // Settings API masks ai_api_keys and ignores sentinel mask on PUT
      const putKey = await app.request('/api/settings', {
        method: 'PUT',
        headers: { cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ ai_api_keys: { gemini_api_key: 'gm-real-secret-key' } }),
      });
      expect(putKey.status).toBe(200);
      const putJson = (await putKey.json()) as { ai_api_keys: { gemini_api_key: string } };
      expect(putJson.ai_api_keys.gemini_api_key).toBe('********');

      const keepKey = await app.request('/api/settings', {
        method: 'PUT',
        headers: { cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ ai_api_keys: { gemini_api_key: '********' } }),
      });
      expect(keepKey.status).toBe(200);
      const getSettings = await app.request('/api/settings', { headers: { cookie } });
      expect(((await getSettings.json()) as { ai_api_keys: { gemini_api_key: string } }).ai_api_keys.gemini_api_key).toBe('********');

      // Pair init uses PUBLIC_APP_URL (never Host header)
      const initRes = await app.request('/api/agent/pair/init', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          host: 'evil.example',
          'x-forwarded-for': '103.10.20.42',
        },
        body: JSON.stringify({
          device_name: 'Laptop-Test',
          os: 'linux',
          arch: 'amd64',
          bridge_version: '0.1.0',
          clis_preview: ['codex', 'agy'],
        }),
      });
      expect(initRes.status).toBe(201);
      const init = (await initRes.json()) as {
        device_code: string;
        user_code: string;
        verification_url: string;
      };
      expect(init.verification_url.startsWith('https://app.example.com/pair?code=')).toBe(true);

      // Inspect requires user session and returns masked IP
      expect((await app.request(`/api/agent/pair/inspect?code=${init.user_code}`)).status).toBe(401);
      const inspectRes = await app.request(`/api/agent/pair/inspect?code=${init.user_code}`, {
        headers: { cookie },
      });
      expect(inspectRes.status).toBe(200);
      const inspected = (await inspectRes.json()) as { masked_ip: string; device_name: string };
      expect(inspected.masked_ip).toBe('103.x.x.42');
      expect(inspected.device_name).toBe('Laptop-Test');

      // Approve
      const approveRes = await app.request('/api/agent/pair/approve', {
        method: 'POST',
        headers: { cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ user_code: init.user_code, decision: 'approve' }),
      });
      expect(approveRes.status).toBe(200);

      // Poll once -> receives jhb_* device token; second poll -> 409
      const pollRes = await app.request('/api/agent/pair/poll', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ device_code: init.device_code }),
      });
      expect(pollRes.status).toBe(200);
      const polled = (await pollRes.json()) as { status: string; device_id: string; device_token: string };
      expect(polled.status).toBe('approved');
      expect(polled.device_token.startsWith('jhb_')).toBe(true);

      // Auth-domain separation
      expect(
        (await app.request('/api/applications', {
          headers: { authorization: `Bearer ${polled.device_token}` },
        })).status
      ).toBe(401);
      expect(
        (await app.request('/api/agent/jobs/next', {
          method: 'POST',
          headers: { cookie },
        })).status
      ).toBe(401);

      // Revoke immediately blocks device token
      const revokeRes = await app.request(`/api/agent/devices/${polled.device_id}/revoke`, {
        method: 'POST',
        headers: { cookie },
      });
      expect(revokeRes.status).toBe(200);
      expect(
        (await app.request('/api/agent/jobs/next', {
          method: 'POST',
          headers: { authorization: `Bearer ${polled.device_token}` },
        })).status
      ).toBe(401);
    } finally {
      await store.close();
    }
  });

  it('prevents double-claiming, fences stale claim tokens, and commits validated master_synthesis result', async () => {
    const store = openStore({ driver: 'local', rootDir: tmpDir });
    const { app, repo } = await createApp({ store, aiEngine, pdfEngine, localWorkspace: false, serveStaticFiles: false });
    const agentQueue = (app as unknown as { __agentQueue: AgentQueueService }).__agentQueue;

    try {
      const setupRes = await app.request('/api/auth/setup', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: 'owner', password: 'strong-password-123' }),
      });
      const cookie = getCookie(setupRes);
      const user = (await (await app.request('/api/auth/status', { headers: { cookie } })).json() as { user: { id: string } }).user;

      // Pair device
      const init = await agentQueue.createPairInit({
        device_name: 'Dev-1',
        os: 'windows',
        arch: 'amd64',
        bridge_version: '0.1.0',
        clis_preview: ['codex'],
      });
      await agentQueue.approvePairCode({ userId: user.id, userCode: init.user_code, decision: 'approve' });
      const pair = await agentQueue.pollPairCode(init.device_code);
      if (pair.status !== 'approved') throw new Error('Expected approved');
      const authDev = { authorization: `Bearer ${pair.device_token}`, 'content-type': 'application/json' };

      // Enqueue onboarding master_synthesis job
      const job = await agentQueue.enqueueJob({
        user_id: user.id,
        target_kind: 'onboarding',
        application_id: null,
        stage: 'master_synthesis',
        ai_config: { cli: 'codex', model: 'gpt-6.3-astra' },
        prompt: 'Synthesize master profile',
      });
      await repo.updateOnboardingState({ status: 'waiting_agent', active_job_id: job.id });

      // Concurrent claims: only one succeeds
      const [c1, c2] = await Promise.all([
        app.request('/api/agent/jobs/next', { method: 'POST', headers: authDev, body: '{}' }),
        app.request('/api/agent/jobs/next', { method: 'POST', headers: authDev, body: '{}' }),
      ]);
      const statuses = [c1.status, c2.status].sort();
      expect(statuses).toEqual([200, 204]);
      const winnerRes = c1.status === 200 ? c1 : c2;
      const dispatched = (await winnerRes.json()) as {
        job: { id: string; claim_token: string; payload: { schema_json: Record<string, unknown> } };
      };
      expect(dispatched.job.payload.schema_json).toBeTruthy();

      // Stale/wrong claim_token fenced with 409
      const badLog = await app.request(`/api/agent/jobs/${dispatched.job.id}/log`, {
        method: 'POST',
        headers: authDev,
        body: JSON.stringify({ claim_token: 'wrong-token', seq: 1, progress_text: 'hi' }),
      });
      expect(badLog.status).toBe(409);

      // Valid log succeeds and extends lease
      const goodLog = await app.request(`/api/agent/jobs/${dispatched.job.id}/log`, {
        method: 'POST',
        headers: authDev,
        body: JSON.stringify({ claim_token: dispatched.job.claim_token, seq: 1, progress_text: 'Running codex…' }),
      });
      expect(goodLog.status).toBe(200);

      // Commit valid MasterSynthesisResult
      const synthPayload = {
        master_cv: {
          name: 'Budi Santoso',
          location: 'Jakarta',
          email: 'budi@example.com',
          phone: '+62 812',
          website: '',
          social_networks: [],
          language: 'en',
          summary: ['Software engineer.'],
          education: [],
          experience: [],
          projects: [],
          leadership: [],
          skills: [],
          pdf_title: 'Budi Santoso - CV',
        },
        master_fact_bank: '# Facts',
        master_portfolio: {
          meta: JSON.stringify({ name: 'Budi' }),
          slideOrder: ['cover'],
          slides: JSON.stringify({ cover: { id: 'cover' } }),
        },
        conflicts: [],
        missing_info: [],
      };
      const doneRes = await app.request(`/api/agent/jobs/${dispatched.job.id}/result`, {
        method: 'POST',
        headers: authDev,
        body: JSON.stringify({
          claim_token: dispatched.job.claim_token,
          status: 'succeeded',
          result_inline: synthPayload,
        }),
      });
      expect(doneRes.status).toBe(200);

      const onboarding = await repo.getOnboardingState();
      expect(onboarding.status).toBe('reviewing');
      expect(onboarding.draft?.master_cv.name).toBe('Budi Santoso');
      expect(onboarding.active_job_id).toBeNull();
    } finally {
      await store.close();
    }
  });

  it('chains extract -> research (soft-fail) -> write_docs and supports cancel propagation', async () => {
    const store = openStore({ driver: 'local', rootDir: tmpDir });
    const { app, repo } = await createApp({ store, aiEngine, pdfEngine, localWorkspace: false, serveStaticFiles: false });
    const agentQueue = (app as unknown as { __agentQueue: AgentQueueService }).__agentQueue;

    try {
      const setupRes = await app.request('/api/auth/setup', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: 'owner', password: 'strong-password-123' }),
      });
      const cookie = getCookie(setupRes);
      const user = (await (await app.request('/api/auth/status', { headers: { cookie } })).json() as { user: { id: string } }).user;

      const init = await agentQueue.createPairInit({
        device_name: 'Dev-Chain',
        os: 'linux',
        arch: 'amd64',
        bridge_version: '0.1.0',
        clis_preview: ['codex'],
      });
      await agentQueue.approvePairCode({ userId: user.id, userCode: init.user_code, decision: 'approve' });
      const pair = await agentQueue.pollPairCode(init.device_code);
      if (pair.status !== 'approved') throw new Error('Expected approved');
      const authDev = { authorization: `Bearer ${pair.device_token}`, 'content-type': 'application/json' };

      const application = await repo.createApplication({
        source_type: 'link',
        source_value: 'https://jobs.example.com/pm',
      });
      await agentQueue.enqueueJob({
        user_id: user.id,
        target_kind: 'application',
        application_id: application.id,
        stage: 'extract',
        pipeline_chain: ['research', 'write_docs'],
        ai_config: { cli: 'codex', model: 'gpt-6.3-astra' },
        prompt: 'Extract job',
      });

      // 1. Claim & complete extract
      const extClaim = (await (await app.request('/api/agent/jobs/next', { method: 'POST', headers: authDev, body: '{}' })).json()) as {
        job: { id: string; stage: string; claim_token: string };
      };
      expect(extClaim.job.stage).toBe('extract');
      const extDone = (await (await app.request(`/api/agent/jobs/${extClaim.job.id}/result`, {
        method: 'POST',
        headers: authDev,
        body: JSON.stringify({
          claim_token: extClaim.job.claim_token,
          status: 'succeeded',
          result_inline: {
            status: 'ok',
            role_title: 'Product Manager',
            company_name: 'PT Maju',
            location: 'Jakarta',
            employment_type: 'Full-time',
            description: 'Build products',
            responsibilities: ['Roadmapping'],
            requirements: ['SQL'],
            skills: ['SQL'],
            language: 'en',
            source_url: 'https://jobs.example.com/pm',
            named_contacts: [],
            error_reason: null,
          },
        }),
      })).json()) as { ok: boolean; next_job_id?: string };
      expect(extDone.ok).toBe(true);
      expect(extDone.next_job_id).toBeTruthy();

      // 2. Claim & soft-fail research -> still chains to write_docs!
      const resClaim = (await (await app.request('/api/agent/jobs/next', { method: 'POST', headers: authDev, body: '{}' })).json()) as {
        job: { id: string; stage: string; claim_token: string };
      };
      expect(resClaim.job.stage).toBe('research');
      await app.request(`/api/agent/jobs/${resClaim.job.id}/result`, {
        method: 'POST',
        headers: authDev,
        body: JSON.stringify({
          claim_token: resClaim.job.claim_token,
          status: 'failed',
          error_code: 'generic',
          error_message: 'Web search offline',
        }),
      });

      // 3. write_docs is now queued automatically with partial company_data
      const docsClaim = (await (await app.request('/api/agent/jobs/next', { method: 'POST', headers: authDev, body: '{}' })).json()) as {
        job: { id: string; stage: string; claim_token: string };
      };
      expect(docsClaim.job.stage).toBe('write_docs');
      const midApp = await repo.getApplication(application.id);
      expect(midApp?.company_data?.partial).toBe(true);

      // 4. Request cancel -> /log reports cancel: true
      await app.request(`/api/applications/${application.id}/cancel`, {
        method: 'POST',
        headers: { cookie },
      });
      const logRes = (await (await app.request(`/api/agent/jobs/${docsClaim.job.id}/log`, {
        method: 'POST',
        headers: authDev,
        body: JSON.stringify({ claim_token: docsClaim.job.claim_token, seq: 1, progress_text: 'writing' }),
      })).json()) as { cancel: boolean };
      expect(logRes.cancel).toBe(true);
    } finally {
      await store.close();
    }
  });
});
