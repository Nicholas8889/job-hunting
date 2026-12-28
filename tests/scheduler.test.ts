import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openStore } from '../server/db/database.js';
import { seedDefaultsIfNeeded } from '../server/db/seed-master.js';
import { JobHuntingRepo } from '../server/db/repo.js';
import { EmailScheduler, MISSED_THRESHOLD_MS } from '../server/mail/scheduler.js';

describe('Email scheduler safety guards', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jh-sched-test-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('marks overdue (>2 min) scheduled emails as missed on restart and NEVER auto-sends them', async () => {
    const store = openStore({ driver: 'local', rootDir: tmpDir });
    await seedDefaultsIfNeeded(store);
    const repo = new JobHuntingRepo(store);
    const sendMail = vi.fn(async () => {});

    const app = await repo.createApplication({
      source_type: 'link',
      source_value: 'https://example.com/job',
      role_title: 'Analyst',
      company_name: 'PT Contoh',
    });

    const baseNow = new Date('2026-12-28T10:00:00.000Z');
    const overdueAt = new Date(baseNow.getTime() - MISSED_THRESHOLD_MS - 3 * 60 * 1000).toISOString();

    const email = await repo.createScheduledEmail({
      application_id: app.id,
      contact_id: null,
      to_email: 'hr@contoh.co.id',
      subject: 'Follow-up Analyst',
      body: 'Halo HR, izin follow-up.',
      scheduled_at: overdueAt,
    });

    const scheduler = new EmailScheduler(repo, {
      sendMail,
      now: () => baseNow,
    });

    const res = await scheduler.tick();
    expect(sendMail).not.toHaveBeenCalled();
    expect(res.sent).toHaveLength(0);
    expect(res.missed).toHaveLength(1);
    expect(res.missed[0].id).toBe(email.id);
    expect(res.missed[0].status).toBe('missed');

    const persisted = await repo.getScheduledEmail(email.id);
    expect(persisted?.status).toBe('missed');
    expect(persisted?.sent_at).toBeNull();
    expect(persisted?.error_message).toContain('Tidak dikirim otomatis');

    const logs = await repo.listActivityLogs(app.id);
    expect(logs.some((l) => l.message.toLowerCase().includes('terlewat'))).toBe(true);

    await store.close();
  });

  it('sends emails due within the active [0, 2 min] window and does not send future emails', async () => {
    const store = openStore({ driver: 'local', rootDir: tmpDir });
    await seedDefaultsIfNeeded(store);
    const repo = new JobHuntingRepo(store);
    const sendMail = vi.fn(async () => {});

    const app = await repo.createApplication({
      source_type: 'link',
      source_value: 'https://example.com/job2',
      role_title: 'PM',
      company_name: 'PT Maju',
    });

    const now = new Date('2026-12-28T10:00:00.000Z');
    const dueEmail = await repo.createScheduledEmail({
      application_id: app.id,
      contact_id: null,
      to_email: 'due@maju.co.id',
      subject: 'Due now',
      body: 'Hello',
      scheduled_at: new Date(now.getTime() - 30 * 1000).toISOString(),
    });
    const futureEmail = await repo.createScheduledEmail({
      application_id: app.id,
      contact_id: null,
      to_email: 'future@maju.co.id',
      subject: 'Future',
      body: 'Hello later',
      scheduled_at: new Date(now.getTime() + 10 * 60 * 1000).toISOString(),
    });

    const scheduler = new EmailScheduler(repo, {
      sendMail,
      now: () => now,
    });

    const res = await scheduler.tick();
    expect(sendMail).toHaveBeenCalledTimes(1);
    expect(sendMail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'due@maju.co.id',
        subject: 'Due now',
      })
    );
    expect(res.sent).toHaveLength(1);
    expect(res.sent[0].id).toBe(dueEmail.id);
    expect((await repo.getScheduledEmail(dueEmail.id))?.status).toBe('sent');
    expect((await repo.getScheduledEmail(futureEmail.id))?.status).toBe('scheduled');

    await store.close();
  });

  it('allows cancelling a scheduled email before it is sent', async () => {
    const store = openStore({ driver: 'local', rootDir: tmpDir });
    await seedDefaultsIfNeeded(store);
    const repo = new JobHuntingRepo(store);
    const sendMail = vi.fn(async () => {});

    const app = await repo.createApplication({
      source_type: 'link',
      source_value: 'https://example.com/job3',
      role_title: 'BA',
      company_name: 'PT Jaya',
    });

    const now = new Date('2026-12-28T10:00:00.000Z');
    const email = await repo.createScheduledEmail({
      application_id: app.id,
      contact_id: null,
      to_email: 'cancel@jaya.co.id',
      subject: 'To cancel',
      body: 'Never send',
      scheduled_at: new Date(now.getTime() - 10 * 1000).toISOString(),
    });

    const cancelled = await repo.cancelScheduledEmail(email.id);
    expect(cancelled.status).toBe('cancelled');

    const scheduler = new EmailScheduler(repo, {
      sendMail,
      now: () => now,
    });
    const res = await scheduler.tick();
    expect(sendMail).not.toHaveBeenCalled();
    expect(res.sent).toHaveLength(0);

    const logs = await repo.listActivityLogs(app.id);
    expect(logs.some((l) => l.message.toLowerCase().includes('dibatalkan'))).toBe(true);

    await store.close();
  });

  it('supports rescheduling a missed email back to scheduled', async () => {
    const store = openStore({ driver: 'local', rootDir: tmpDir });
    await seedDefaultsIfNeeded(store);
    const repo = new JobHuntingRepo(store);
    const sendMail = vi.fn(async () => {});

    const app = await repo.createApplication({
      source_type: 'link',
      source_value: 'https://example.com/job4',
      role_title: 'BA',
      company_name: 'PT Resched',
    });

    const now = new Date('2026-12-28T10:00:00.000Z');
    const email = await repo.createScheduledEmail({
      application_id: app.id,
      contact_id: null,
      to_email: 'hr@resched.co.id',
      subject: 'Missed email',
      body: 'Follow-up body',
      scheduled_at: new Date(now.getTime() - 10 * 60 * 1000).toISOString(),
    });

    const scheduler = new EmailScheduler(repo, {
      sendMail,
      now: () => now,
    });
    await scheduler.tick();
    expect((await repo.getScheduledEmail(email.id))?.status).toBe('missed');

    const newTime = new Date(now.getTime() + 60 * 60 * 1000).toISOString();
    const rescheduled = await repo.rescheduleEmail(email.id, { scheduled_at: newTime });
    expect(rescheduled.status).toBe('scheduled');
    expect(rescheduled.scheduled_at).toBe(newTime);
    expect(rescheduled.error_message).toBeNull();

    await scheduler.tick();
    expect(sendMail).not.toHaveBeenCalled();

    await store.close();
  });
});
