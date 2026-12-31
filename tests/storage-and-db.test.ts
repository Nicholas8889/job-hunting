import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openStore } from '../server/db/database.js';
import {
  parseServiceAccountJson,
  resolveFirestoreCollectionName,
  sanitizeCollectionPrefix,
} from '../server/db/firestore-store.js';
import { seedDefaultsIfNeeded } from '../server/db/seed-master.js';
import { JobHuntingRepo } from '../server/db/repo.js';
import type { TailoredCv } from '../shared/types.js';

function makeTempStoreDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'jh-nosql-test-'));
}

function collectSourceFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectSourceFiles(full));
    } else if (/\.(ts|tsx|js|mjs|cjs)$/.test(entry.name)) {
      results.push(full);
    }
  }
  return results;
}

describe('Firestore-compatible NoSQL storage, persistence & master isolation', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = makeTempStoreDir();
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('has zero node:sqlite or DatabaseSync dependencies remaining in app source', () => {
    const appRoot = path.resolve(process.cwd());
    const files = [
      ...collectSourceFiles(path.join(appRoot, 'server')),
      ...collectSourceFiles(path.join(appRoot, 'shared')),
      ...collectSourceFiles(path.join(appRoot, 'api')),
    ];
    expect(files.length).toBeGreaterThan(5);
    for (const file of files) {
      const content = fs.readFileSync(file, 'utf-8');
      expect(content, `Unexpected sqlite import in ${file}`).not.toMatch(/node:sqlite|DatabaseSync/);
    }
  });

  it('persists applications, documents, scheduled emails, and activity logs across store reopen', async () => {
    const store1 = openStore({ driver: 'local', rootDir: tmpDir });
    await seedDefaultsIfNeeded(store1);
    const repo1 = new JobHuntingRepo(store1);

    const app = await repo1.createApplication({
      source_type: 'link',
      source_value: 'https://example.com/jobs/product-analyst',
      role_title: 'Product Analyst',
      company_name: 'Perusahaan B',
    });

    const master = await repo1.getMasterDocuments();
    const doc = await repo1.saveDocumentVersion<TailoredCv>({
      application_id: app.id,
      doc_type: 'cv',
      content: { ...master.master_cv, summary: ['Tailored summary for Perusahaan B'] },
      created_by: 'ai_initial',
      persistToDisk: false,
    });

    const futureIso = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const email = await repo1.createScheduledEmail({
      application_id: app.id,
      contact_id: null,
      to_email: 'recruiter@perusahaanb.com',
      subject: 'Follow-up Product Analyst',
      body: 'Halo, saya ingin menindaklanjuti lamaran saya.',
      scheduled_at: futureIso,
    });

    await repo1.addActivityLog(app.id, 'Dokumen dibuat');
    await store1.close();

    // Confirm Firestore-shaped JSON collections exist on disk
    expect(fs.existsSync(path.join(tmpDir, 'applications', `${app.id}.json`))).toBe(true);
    expect(fs.existsSync(path.join(tmpDir, 'document_versions', `${doc.id}.json`))).toBe(true);
    expect(fs.existsSync(path.join(tmpDir, 'scheduled_emails', `${email.id}.json`))).toBe(true);

    // Reopen store cleanly (simulating app restart)
    const store2 = openStore({ driver: 'local', rootDir: tmpDir });
    await seedDefaultsIfNeeded(store2);
    const repo2 = new JobHuntingRepo(store2);

    const detail = await repo2.getApplicationDetail(app.id);
    expect(detail).not.toBeNull();
    expect(detail!.application.role_title).toBe('Product Analyst');
    expect(detail!.application.company_name).toBe('Perusahaan B');
    expect(detail!.documents.cv).toHaveLength(1);
    expect(detail!.documents.cv[0].id).toBe(doc.id);
    expect(detail!.documents.cv[0].content.summary[0]).toBe('Tailored summary for Perusahaan B');
    expect(detail!.scheduled_emails).toHaveLength(1);
    expect(detail!.scheduled_emails[0].id).toBe(email.id);
    expect(detail!.scheduled_emails[0].status).toBe('scheduled');
    expect(detail!.activity_logs.some((l) => l.message === 'Dokumen dibuat')).toBe(true);

    await store2.close();
  });

  it('isolates existing applications when Master CV or Fact Bank is edited', async () => {
    const store = openStore({ driver: 'local', rootDir: tmpDir });
    await seedDefaultsIfNeeded(store);
    const repo = new JobHuntingRepo(store);

    const originalMaster = await repo.getMasterDocuments();
    const originalSummary = originalMaster.master_cv.summary[0];
    const originalFactBank = originalMaster.master_fact_bank;

    const app = await repo.createApplication({
      source_type: 'link',
      source_value: 'https://example.com/jobs/ba',
      role_title: 'Business Analyst',
      company_name: 'Perusahaan A',
    });

    await repo.saveDocumentVersion<TailoredCv>({
      application_id: app.id,
      doc_type: 'cv',
      content: { ...originalMaster.master_cv },
      created_by: 'ai_initial',
      persistToDisk: false,
    });

    const modifiedCv: TailoredCv = {
      ...originalMaster.master_cv,
      summary: ['COMPLETELY DIFFERENT MASTER SUMMARY'],
      location: 'Singapore',
    };
    await repo.updateMasterDocuments({
      master_cv: modifiedCv,
      master_fact_bank: '# Completely replaced fact bank',
    });

    // Existing application snapshot and saved docs MUST be unchanged
    const snapshot = await repo.getApplicationMasterSnapshot(app.id);
    expect(snapshot).not.toBeNull();
    expect(snapshot!.master_cv.summary[0]).toBe(originalSummary);
    expect(snapshot!.master_cv.location).not.toBe('Singapore');
    expect(snapshot!.master_fact_bank).toBe(originalFactBank);

    const savedDoc = await repo.getLatestDocument<TailoredCv>(app.id, 'cv');
    expect(savedDoc!.content.summary[0]).toBe(originalSummary);

    // Master edits apply to NEW applications
    const updatedMaster = await repo.getMasterDocuments();
    expect(updatedMaster.master_cv.summary[0]).toBe('COMPLETELY DIFFERENT MASTER SUMMARY');

    const newApp = await repo.createApplication({
      source_type: 'link',
      source_value: 'https://example.com/jobs/new',
      role_title: 'Data Analyst',
      company_name: 'Perusahaan C',
    });
    const newSnapshot = await repo.getApplicationMasterSnapshot(newApp.id);
    expect(newSnapshot!.master_cv.summary[0]).toBe('COMPLETELY DIFFERENT MASTER SUMMARY');

    await store.close();
  });

  it('does not overwrite edited Master documents on restart seeding', async () => {
    const store1 = openStore({ driver: 'local', rootDir: tmpDir });
    await seedDefaultsIfNeeded(store1);
    const repo1 = new JobHuntingRepo(store1);
    const master1 = await repo1.getMasterDocuments();
    await repo1.updateMasterDocuments({
      master_cv: { ...master1.master_cv, summary: ['Custom user master summary'] },
    });
    await store1.close();

    const store2 = openStore({ driver: 'local', rootDir: tmpDir });
    await seedDefaultsIfNeeded(store2);
    const repo2 = new JobHuntingRepo(store2);
    expect((await repo2.getMasterDocuments()).master_cv.summary[0]).toBe('Custom user master summary');
    await store2.close();
  });

  it('reopens a draft with the same action and no invented send date after restart', async () => {
    const store = openStore({ driver: 'local', rootDir: tmpDir });
    await seedDefaultsIfNeeded(store);
    const repo = new JobHuntingRepo(store);
    const app = await repo.createApplication({ source_type: 'link', source_value: 'https://example.com/c' });
    await repo.updateApplication(app.id, { substatus: 'running' });
    await expect(repo.updateManualStatus(app.id, 'outcome', 'rejected')).rejects.toThrow('Tunggu');
    await repo.updateApplication(app.id, { stage: 'review', substatus: 'waiting', waiting_action: 'Review dokumen' });
    await repo.updateManualStatus(app.id, 'outcome', 'accepted');
    await repo.updateManualStatus(app.id, 'outcome', 'rejected');
    await store.close();
    const reopened = openStore({ driver: 'local', rootDir: tmpDir });
    const next = new JobHuntingRepo(reopened);
    expect(await next.updateManualStatus(app.id, 'ongoing')).toMatchObject({
      stage: 'review', substatus: 'waiting', waiting_action: 'Review dokumen', applied_at: null, outcome: null,
    });
    await reopened.close();
  });

  it('handles manual state transitions and marks interview as skipped on direct rejection', async () => {
    const store = openStore({ driver: 'local', rootDir: tmpDir });
    await seedDefaultsIfNeeded(store);
    const repo = new JobHuntingRepo(store);

    const appA = await repo.createApplication({
      source_type: 'link',
      source_value: 'https://example.com/a',
      role_title: 'Analyst A',
      company_name: 'Company A',
    });
    await repo.markApplied(appA.id, '2026-12-10');
    const rejectedDirect = await repo.updateManualStatus(appA.id, 'outcome', 'rejected');
    expect(rejectedDirect.stage).toBe('outcome');
    expect(rejectedDirect.outcome).toBe('rejected');
    expect(rejectedDirect.interview_skipped).toBe(true);

    const appB = await repo.createApplication({
      source_type: 'link',
      source_value: 'https://example.com/b',
      role_title: 'Analyst B',
      company_name: 'Company B',
    });
    await repo.markApplied(appB.id, '2026-12-11');
    const interviewed = await repo.updateManualStatus(appB.id, 'interview');
    expect(interviewed.stage).toBe('interview');
    expect(interviewed.interview_skipped).toBe(false);

    const accepted = await repo.updateManualStatus(appB.id, 'outcome', 'accepted');
    expect(accepted.stage).toBe('outcome');
    expect(accepted.outcome).toBe('accepted');
    expect(accepted.interview_skipped).toBe(false);

    const reopened = await repo.updateManualStatus(appA.id, 'ongoing');
    expect(reopened).toMatchObject({ stage: 'applied', outcome: null, interview_skipped: false, applied_at: '2026-12-10' });
    await repo.updateManualStatus(appB.id, 'outcome', 'rejected');
    expect(await repo.updateManualStatus(appB.id, 'ongoing')).toMatchObject({
      stage: 'interview', outcome: null, applied_at: '2026-12-11',
    });

    const logsA = await repo.listActivityLogs(appA.id);
    expect(logsA.some((l) => l.message.includes('Ditolak'))).toBe(true);
    const logsB = await repo.listActivityLogs(appB.id);
    expect(logsB.some((l) => l.message.includes('Interview'))).toBe(true);
    expect(logsB.some((l) => l.message.includes('Diterima'))).toBe(true);

    await store.close();
  });

  it('recovers interrupted running jobs on startup as error with Retry available', async () => {
    const store = openStore({ driver: 'local', rootDir: tmpDir });
    await seedDefaultsIfNeeded(store);
    const repo = new JobHuntingRepo(store);

    const app = await repo.createApplication({
      source_type: 'link',
      source_value: 'https://example.com/interrupted',
    });
    await repo.updateApplication(app.id, {
      substatus: 'running',
      activity_text: 'Mengekstrak lowongan…',
    });

    const recovered = await repo.markInterruptedJobsOnStartup();
    expect(recovered).toHaveLength(1);
    expect(recovered[0].substatus).toBe('error');
    expect(recovered[0].error_code).toBe('generic');
    expect(recovered[0].activity_text).toBeNull();
    expect(recovered[0].error_message).toContain('Retry');

    await store.close();
  });

  it('isolates Cloud Firestore collection names with FIRESTORE_COLLECTION_PREFIX and validates inputs', () => {
    expect(sanitizeCollectionPrefix(undefined)).toBe('');
    expect(sanitizeCollectionPrefix('  jh_  ')).toBe('jh_');
    expect(resolveFirestoreCollectionName('applications', 'jh_')).toBe('jh_applications');
    expect(resolveFirestoreCollectionName('login_rate_limits', 'jh_')).toBe('jh_login_rate_limits');
    expect(resolveFirestoreCollectionName('users', '')).toBe('users');

    // Reject slashes, backslashes, path traversal, and invalid chars
    expect(() => sanitizeCollectionPrefix('jh/bad')).toThrow();
    expect(() => sanitizeCollectionPrefix('jh\\bad')).toThrow();
    expect(() => sanitizeCollectionPrefix('..jh')).toThrow();
    expect(() => sanitizeCollectionPrefix('jh.bad')).toThrow();
    expect(() => resolveFirestoreCollectionName('apps/sub', 'jh_')).toThrow();
    expect(() => resolveFirestoreCollectionName('', 'jh_')).toThrow();

    // Service account JSON parser handles trimmed raw JSON and newline-wrapped base64
    const sampleSa = { project_id: 'kane-d003c', client_email: 'sa@kane-d003c.iam.gserviceaccount.com' };
    expect(parseServiceAccountJson(`\n  ${JSON.stringify(sampleSa)}  \n`)).toEqual(sampleSa);
    const b64 = Buffer.from(JSON.stringify(sampleSa), 'utf-8').toString('base64');
    const wrappedB64 = `${b64.slice(0, 20)}\n  ${b64.slice(20)}\r\n`;
    expect(parseServiceAccountJson(wrappedB64)).toEqual(sampleSa);

    // Firebase project config files match eastern-agency-t6t0w
    const appRoot = path.resolve(process.cwd());
    const rc = JSON.parse(fs.readFileSync(path.join(appRoot, '.firebaserc'), 'utf-8')) as {
      projects: { default: string };
    };
    expect(rc.projects.default).toBe('eastern-agency-t6t0w');
    const fbJson = JSON.parse(fs.readFileSync(path.join(appRoot, 'firebase.json'), 'utf-8')) as {
      firestore: { rules: string; indexes: string };
    };
    expect(fbJson.firestore.rules).toBe('firestore.rules');
    expect(fbJson.firestore.indexes).toBe('firestore.indexes.json');
  });
});
