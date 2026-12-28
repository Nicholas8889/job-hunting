import nodemailer from 'nodemailer';
import type { JobHuntingRepo } from '../db/repo.js';
import type { ScheduledEmailRecord, SmtpSettings } from '../../shared/types.js';
import { sseHub } from '../sse.js';

export const MISSED_THRESHOLD_MS = 2 * 60 * 1000; // 2 minutes
export const DEFAULT_POLL_INTERVAL_MS = 30 * 1000; // 30 seconds

export type SendMailFn = (params: {
  smtp: SmtpSettings;
  to: string;
  subject: string;
  body: string;
}) => Promise<void>;

async function defaultSendMail(params: {
  smtp: SmtpSettings;
  to: string;
  subject: string;
  body: string;
}): Promise<void> {
  const { smtp } = params;
  if (!smtp.user || !smtp.app_password) {
    throw new Error('Konfigurasi Gmail SMTP belum lengkap. Isi email dan App Password di Settings.');
  }

  const transporter = nodemailer.createTransport({
    host: smtp.host || 'smtp.gmail.com',
    port: smtp.port || 465,
    secure: smtp.secure ?? smtp.port === 465,
    auth: {
      user: smtp.user,
      pass: smtp.app_password,
    },
  });

  await transporter.sendMail({
    from: smtp.from_name ? `"${smtp.from_name}" <${smtp.user}>` : smtp.user,
    to: params.to,
    subject: params.subject,
    text: params.body,
  });
}

export async function testSmtpConnection(
  smtp: SmtpSettings
): Promise<{ ok: boolean; message: string }> {
  if (!smtp.user || !smtp.app_password) {
    return {
      ok: false,
      message: 'Email Gmail dan App Password wajib diisi.',
    };
  }

  try {
    const transporter = nodemailer.createTransport({
      host: smtp.host || 'smtp.gmail.com',
      port: smtp.port || 465,
      secure: smtp.secure ?? smtp.port === 465,
      auth: {
        user: smtp.user,
        pass: smtp.app_password,
      },
    });
    await transporter.verify();
    return { ok: true, message: `Koneksi SMTP berhasil (${smtp.user}).` };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, message: `Koneksi SMTP gagal: ${message}` };
  }
}

export class EmailScheduler {
  private timer: NodeJS.Timeout | null = null;
  private processing = false;
  private readonly sendMail: SendMailFn;
  private readonly pollIntervalMs: number;
  private readonly nowFn: () => Date;

  constructor(
    private readonly repo: JobHuntingRepo,
    options?: {
      sendMail?: SendMailFn;
      pollIntervalMs?: number;
      now?: () => Date;
    }
  ) {
    this.sendMail = options?.sendMail ?? defaultSendMail;
    this.pollIntervalMs = options?.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    this.nowFn = options?.now ?? (() => new Date());
  }

  start(): void {
    if (this.timer) return;
    // Immediately check on startup so overdue emails become `missed` and never auto-send
    void this.tick();
    this.timer = setInterval(() => {
      void this.tick();
    }, this.pollIntervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async tick(): Promise<{
    sent: ScheduledEmailRecord[];
    missed: ScheduledEmailRecord[];
    failed: ScheduledEmailRecord[];
  }> {
    const result = {
      sent: [] as ScheduledEmailRecord[],
      missed: [] as ScheduledEmailRecord[],
      failed: [] as ScheduledEmailRecord[],
    };
    if (this.processing) return result;
    this.processing = true;

    try {
      const pending = await this.repo.listPendingScheduledEmails();
      const nowMs = this.nowFn().getTime();
      const settings = await this.repo.getSettings();

      for (const email of pending) {
        const scheduledMs = new Date(email.scheduled_at).getTime();
        if (Number.isNaN(scheduledMs)) {
          const updated = (await this.repo.updateScheduledEmailStatus(email.id, 'failed', {
            error_message: 'Format tanggal jadwal email tidak valid.',
          }))!;
          const log = await this.repo.addActivityLog(
            email.application_id,
            `Gagal mengirim email ke ${email.to_email}: jadwal tidak valid`
          );
          sseHub.emit('email:updated', updated, email.application_id);
          sseHub.emit('activity:added', log, email.application_id);
          result.failed.push(updated);
          continue;
        }

        const overdueMs = nowMs - scheduledMs;

        // CRITICAL SAFETY GUARD: Never auto-send if overdue > 2 minutes (app was closed)
        if (overdueMs > MISSED_THRESHOLD_MS) {
          const updated = (await this.repo.updateScheduledEmailStatus(email.id, 'missed', {
            error_message:
              'Jadwal terlewat saat aplikasi tidak aktif. Tidak dikirim otomatis — silakan jadwalkan ulang.',
          }))!;
          const log = await this.repo.addActivityLog(
            email.application_id,
            `Jadwal email ke ${email.to_email} terlewat — perlu dijadwalkan ulang`
          );
          sseHub.emit('email:updated', updated, email.application_id);
          sseHub.emit('activity:added', log, email.application_id);
          result.missed.push(updated);
          continue;
        }

        // Not due yet
        if (overdueMs < 0) continue;

        // Due within active window [0, 2 min]
        try {
          await this.sendMail({
            smtp: settings.smtp,
            to: email.to_email,
            subject: email.subject,
            body: email.body,
          });
          const sentAt = this.nowFn().toISOString();
          const updated = (await this.repo.updateScheduledEmailStatus(email.id, 'sent', {
            sent_at: sentAt,
            error_message: null,
          }))!;
          const log = await this.repo.addActivityLog(
            email.application_id,
            `Email follow-up terkirim ke ${email.to_email}`
          );
          sseHub.emit('email:updated', updated, email.application_id);
          sseHub.emit('activity:added', log, email.application_id);
          result.sent.push(updated);
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          const updated = (await this.repo.updateScheduledEmailStatus(email.id, 'failed', {
            error_message: message,
          }))!;
          const log = await this.repo.addActivityLog(
            email.application_id,
            `Gagal mengirim email ke ${email.to_email}`
          );
          sseHub.emit('email:updated', updated, email.application_id);
          sseHub.emit('activity:added', log, email.application_id);
          result.failed.push(updated);
        }
      }
    } finally {
      this.processing = false;
    }

    return result;
  }
}
