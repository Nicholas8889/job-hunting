import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CalendarClock,
  Check,
  Copy,
  ExternalLink,
  RefreshCw,
  Save,
  Sparkles,
  XCircle,
} from 'lucide-react';
import type { ApplicationDetailResponse, ContactRecord, ScheduledEmailRecord } from '@shared/types';
import { api } from '../../lib/api';
import { formatDateTime, safeUrl, toLocalDateTimeInput } from '../../lib/format';

interface FollowUpTabProps {
  detail: ApplicationDetailResponse;
  onRefreshDetail: () => Promise<void>;
  onNotify: (message: string, kind?: 'info' | 'success' | 'error') => void;
}

export function FollowUpTab({ detail, onRefreshDetail, onNotify }: FollowUpTabProps) {
  const { application: app, contacts, follow_up_draft, scheduled_emails } = detail;

  const [selectedContactId, setSelectedContactId] = useState<string>('');
  const [emailSubject, setEmailSubject] = useState('');
  const [emailBody, setEmailBody] = useState('');
  const [linkedinMessage, setLinkedinMessage] = useState('');
  const [toEmail, setToEmail] = useState('');
  const [scheduledAt, setScheduledAt] = useState(toLocalDateTimeInput());
  const [rescheduleTarget, setRescheduleTarget] = useState<ScheduledEmailRecord | null>(null);
  const [rescheduleTime, setRescheduleTime] = useState(toLocalDateTimeInput());
  const [copiedId, setCopiedId] = useState(false);
  const [busy, setBusy] = useState(false);

  const isRunning = app.substatus === 'running';
  const missedEmails = scheduled_emails.filter((e) => e.status === 'missed');

  useEffect(() => {
    if (follow_up_draft) {
      setEmailSubject(follow_up_draft.email_subject);
      setEmailBody(follow_up_draft.email_body);
      setLinkedinMessage(follow_up_draft.linkedin_message);
      if (follow_up_draft.contact_id) setSelectedContactId(follow_up_draft.contact_id);
    }
  }, [follow_up_draft?.id, follow_up_draft?.updated_at]);

  useEffect(() => {
    if (!selectedContactId && contacts.length > 0) {
      const first = contacts[0];
      setSelectedContactId(first.id);
      if (!toEmail && first.work_email) setToEmail(first.work_email);
    }
  }, [contacts]);

  const activeContact: ContactRecord | null =
    contacts.find((c) => c.id === selectedContactId) ?? null;

  const handleSelectContact = (contact: ContactRecord) => {
    setSelectedContactId(contact.id);
    if (contact.work_email) setToEmail(contact.work_email);
  };

  const handleRefreshContacts = async () => {
    setBusy(true);
    try {
      await api.refreshContacts(app.id);
      onNotify('Mencari kontak profesional publik…', 'info');
      await onRefreshDetail();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Gagal mencari kontak.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleGenerateDrafts = async () => {
    setBusy(true);
    try {
      await api.generateFollowUpDrafts(app.id, selectedContactId || null);
      onNotify('Menyiapkan draft email & LinkedIn…', 'info');
      await onRefreshDetail();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Gagal membuat draft follow-up.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveDraft = async () => {
    setBusy(true);
    try {
      await api.saveFollowUpDraft(app.id, {
        contact_id: selectedContactId || null,
        email_subject: emailSubject,
        email_body: emailBody,
        linkedin_message: linkedinMessage,
      });
      onNotify('Draft follow-up tersimpan.', 'success');
      await onRefreshDetail();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Gagal menyimpan draft.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleCopyLinkedin = async () => {
    try {
      await navigator.clipboard.writeText(linkedinMessage);
      setCopiedId(true);
      onNotify('Pesan LinkedIn disalin ke clipboard.', 'success');
      window.setTimeout(() => setCopiedId(false), 1800);
    } catch {
      onNotify('Gagal menyalin pesan.', 'error');
    }
  };

  const handleScheduleEmail = async () => {
    if (!toEmail.trim()) {
      onNotify('Masukkan alamat email penerima.', 'error');
      return;
    }
    if (!emailSubject.trim() || !emailBody.trim()) {
      onNotify('Subjek dan isi email wajib diisi.', 'error');
      return;
    }
    if (!scheduledAt) {
      onNotify('Pilih tanggal dan jam pengiriman.', 'error');
      return;
    }
    const iso = new Date(scheduledAt).toISOString();
    setBusy(true);
    try {
      await api.scheduleEmail(app.id, {
        contact_id: selectedContactId || null,
        to_email: toEmail.trim(),
        subject: emailSubject.trim(),
        body: emailBody.trim(),
        scheduled_at: iso,
      });
      onNotify('Email berhasil dijadwalkan.', 'success');
      await onRefreshDetail();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Gagal menjadwalkan email.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleCancelEmail = async (emailId: string) => {
    setBusy(true);
    try {
      await api.cancelEmail(emailId);
      onNotify('Jadwal email dibatalkan.', 'info');
      if (rescheduleTarget?.id === emailId) setRescheduleTarget(null);
      await onRefreshDetail();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Gagal membatalkan email.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmReschedule = async () => {
    if (!rescheduleTarget || !rescheduleTime) return;
    setBusy(true);
    try {
      await api.rescheduleEmail(rescheduleTarget.id, {
        scheduled_at: new Date(rescheduleTime).toISOString(),
      });
      setRescheduleTarget(null);
      onNotify('Email berhasil dijadwalkan ulang.', 'success');
      await onRefreshDetail();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Gagal menjadwalkan ulang.', 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {/* Missed Schedule Alert */}
      {missedEmails.map((missed) => (
        <div key={missed.id} className="banner banner-error" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600 }}>
            <AlertTriangle size={15} /> Jadwal email terlewat (tidak dikirim otomatis)
          </div>
          <div style={{ fontSize: 12.5 }}>
            Email ke <strong>{missed.to_email}</strong> yang dijadwalkan pada{' '}
            <span className="font-mono-meta">{formatDateTime(missed.scheduled_at)}</span> terlewat saat aplikasi lokal tertutup.
            Silakan jadwalkan ulang atau batalkan.
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn-primary btn-sm"
              disabled={busy}
              onClick={() => {
                setRescheduleTarget(missed);
                setRescheduleTime(toLocalDateTimeInput());
              }}
            >
              <CalendarClock size={13} /> Jadwalkan ulang
            </button>
            <button
              type="button"
              className="btn-danger btn-sm"
              disabled={busy}
              onClick={() => handleCancelEmail(missed.id)}
            >
              <XCircle size={13} /> Batalkan
            </button>
          </div>
        </div>
      ))}

      {/* Public Contacts List */}
      <div className="section-box">
        <div className="section-box-header">
          <span className="section-box-title">Kontak Profesional Publik ({contacts.length})</span>
          <button
            type="button"
            className="btn-secondary btn-sm"
            disabled={busy || isRunning}
            onClick={handleRefreshContacts}
          >
            <RefreshCw size={12} /> Riset kontak
          </button>
        </div>
        <div className="section-box-body" style={{ padding: contacts.length === 0 ? 14 : 0 }}>
          {contacts.length === 0 ? (
            <p style={{ margin: 0, fontSize: 13, color: 'var(--ink-muted)' }}>
              Belum ada kontak publik ditemukan. Riset kontak berjalan otomatis saat Finalize; alamat email tidak pernah ditebak.
            </p>
          ) : (
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <tbody>
                {contacts.map((c, idx) => {
                  const selected = c.id === selectedContactId;
                  const linkedinHref = safeUrl(c.linkedin_url);
                  const srcHref = safeUrl(c.source_url);
                  return (
                    <tr
                      key={c.id}
                      onClick={() => handleSelectContact(c)}
                      style={{
                        borderBottom: idx < contacts.length - 1 ? '1px solid var(--border-light)' : 'none',
                        background: selected ? 'var(--blue-bg)' : 'var(--bg)',
                        cursor: 'pointer',
                      }}
                    >
                      <td style={{ padding: '10px 14px', verticalAlign: 'top', width: 28 }}>
                        <input
                          type="radio"
                          name="selected-contact"
                          checked={selected}
                          onChange={() => handleSelectContact(c)}
                          style={{ accentColor: 'var(--ink)', marginTop: 2 }}
                        />
                      </td>
                      <td style={{ padding: '10px 14px 10px 0' }}>
                        <div style={{ fontWeight: 600, fontSize: 13 }}>
                          {c.name}{' '}
                          <span style={{ fontWeight: 400, color: 'var(--ink-secondary)' }}>
                            · {c.title}
                          </span>
                        </div>
                        <div style={{ fontSize: 12, color: 'var(--ink-secondary)', marginTop: 2 }}>
                          {c.relevance_reason}
                        </div>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, marginTop: 5, fontSize: 12 }}>
                          {c.work_email && (
                            <span className="font-mono-meta" style={{ color: 'var(--ink)' }}>
                              {c.work_email}
                            </span>
                          )}
                          {linkedinHref && (
                            <a
                              href={linkedinHref}
                              target="_blank"
                              rel="noreferrer"
                              onClick={(e) => e.stopPropagation()}
                              style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}
                            >
                              LinkedIn <ExternalLink size={11} />
                            </a>
                          )}
                          {srcHref && (
                            <a
                              href={srcHref}
                              target="_blank"
                              rel="noreferrer"
                              onClick={(e) => e.stopPropagation()}
                              style={{ display: 'inline-flex', alignItems: 'center', gap: 3, color: 'var(--ink-muted)' }}
                            >
                              Sumber <ExternalLink size={11} />
                            </a>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </div>

      {/* Follow-up Drafts */}
      <div className="section-box">
        <div className="section-box-header">
          <span className="section-box-title">Draft Follow-up (Opsional)</span>
          <div style={{ display: 'flex', gap: 6 }}>
            <button
              type="button"
              className="btn-secondary btn-sm"
              disabled={busy || isRunning}
              onClick={handleGenerateDrafts}
            >
              <Sparkles size={12} /> {follow_up_draft ? 'Buat ulang draft' : 'Buat draft'}
            </button>
            <button
              type="button"
              className="btn-secondary btn-sm"
              disabled={busy}
              onClick={handleSaveDraft}
            >
              <Save size={12} /> Simpan
            </button>
          </div>
        </div>
        <div className="section-box-body" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {!app.applied_at && (
            <div style={{ fontSize: 12, color: 'var(--ink-muted)' }}>
              Draft otomatis disiapkan setelah <strong>Mark as Applied</strong>. Follow-up selalu opsional dan tidak menghambat perubahan status.
            </div>
          )}

          {/* LinkedIn Message (Manual Send Only) */}
          <div style={{ border: '1px solid var(--border-light)', padding: 12, background: 'var(--bg-subtle)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
              <label className="field-label" style={{ margin: 0 }}>Pesan LinkedIn (2–3 kalimat · kirim manual)</label>
              <div style={{ display: 'flex', gap: 6 }}>
                <button
                  type="button"
                  className="btn-secondary btn-sm"
                  disabled={!linkedinMessage.trim()}
                  onClick={handleCopyLinkedin}
                >
                  {copiedId ? <Check size={12} /> : <Copy size={12} />} {copiedId ? 'Tersalin' : 'Salin pesan'}
                </button>
                {activeContact && safeUrl(activeContact.linkedin_url) && (
                  <a
                    className="btn-secondary btn-sm"
                    href={safeUrl(activeContact.linkedin_url)!}
                    target="_blank"
                    rel="noreferrer"
                    style={{ textDecoration: 'none' }}
                  >
                    Buka Profil <ExternalLink size={12} />
                  </a>
                )}
              </div>
            </div>
            <textarea
              className="field-textarea"
              rows={3}
              value={linkedinMessage}
              placeholder="Tulis atau generate pesan LinkedIn singkat…"
              onChange={(e) => setLinkedinMessage(e.target.value)}
            />
          </div>

          {/* Email Schedule Form */}
          <div style={{ border: '1px solid var(--border-light)', padding: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
            <span className="field-label" style={{ margin: 0 }}>Jadwalkan Email Follow-up</span>
            <div>
              <label className="field-label">Penerima</label>
              <input
                type="email"
                className="field-input"
                placeholder="nama@perusahaan.com"
                value={toEmail}
                onChange={(e) => setToEmail(e.target.value)}
              />
            </div>
            <div>
              <label className="field-label">Subjek</label>
              <input
                className="field-input"
                value={emailSubject}
                placeholder="Follow-up lamaran..."
                onChange={(e) => setEmailSubject(e.target.value)}
              />
            </div>
            <div>
              <label className="field-label">Isi Email (2–3 kalimat)</label>
              <textarea
                className="field-textarea"
                rows={4}
                value={emailBody}
                placeholder="Tulis atau generate isi email singkat…"
                onChange={(e) => setEmailBody(e.target.value)}
              />
            </div>
            <div style={{ display: 'flex', alignItems: 'flex-end', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
              <div>
                <label className="field-label">Tanggal &amp; Jam Kirim</label>
                <input
                  type="datetime-local"
                  className="field-input font-mono-meta"
                  style={{ width: 220 }}
                  value={scheduledAt}
                  onChange={(e) => setScheduledAt(e.target.value)}
                />
              </div>
              <button
                type="button"
                className="btn-primary btn-sm"
                disabled={busy}
                onClick={handleScheduleEmail}
              >
                <CalendarClock size={13} /> Schedule Email
              </button>
            </div>
            <span style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>
              Tidak ada email terkirim sebelum Anda menekan <strong>Schedule Email</strong>. AI tidak memiliki akses ke akun email Anda.
            </span>
          </div>
        </div>
      </div>

      {/* Scheduled Email List */}
      {scheduled_emails.length > 0 && (
        <div className="section-box">
          <div className="section-box-header">
            <span className="section-box-title">Riwayat &amp; Jadwal Email ({scheduled_emails.length})</span>
          </div>
          <div className="section-box-body" style={{ padding: 0 }}>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <tbody>
                {scheduled_emails.map((em, idx) => {
                  const statusColor =
                    em.status === 'sent'
                      ? 'var(--green)'
                      : em.status === 'missed' || em.status === 'failed'
                      ? 'var(--coral)'
                      : em.status === 'cancelled'
                      ? 'var(--ink-muted)'
                      : 'var(--blue)';
                  const statusText =
                    em.status === 'scheduled'
                      ? 'Terjadwal'
                      : em.status === 'sent'
                      ? 'Terkirim'
                      : em.status === 'cancelled'
                      ? 'Dibatalkan'
                      : em.status === 'missed'
                      ? 'Terlewat'
                      : 'Gagal';

                  return (
                    <tr
                      key={em.id}
                      style={{
                        borderBottom:
                          idx < scheduled_emails.length - 1 ? '1px solid var(--border-light)' : 'none',
                      }}
                    >
                      <td style={{ padding: '10px 14px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                          <strong style={{ fontSize: 12.5, color: statusColor }}>{statusText}</strong>
                          <span className="font-mono-meta" style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>
                            {formatDateTime(em.scheduled_at)}
                          </span>
                        </div>
                        <div style={{ fontSize: 12.5, fontWeight: 500, marginTop: 2 }}>
                          {em.subject}
                        </div>
                        <div style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>
                          Kepada: {em.to_email}
                        </div>
                        {em.error_message && (
                          <div style={{ fontSize: 11.5, color: 'var(--coral)', marginTop: 2 }}>
                            {em.error_message}
                          </div>
                        )}
                      </td>
                      <td style={{ padding: '10px 14px', textAlign: 'right', whiteSpace: 'nowrap', verticalAlign: 'middle' }}>
                        {(em.status === 'scheduled' || em.status === 'missed') && (
                          <div style={{ display: 'inline-flex', gap: 6 }}>
                            <button
                              type="button"
                              className="btn-secondary btn-sm"
                              disabled={busy}
                              onClick={() => {
                                setRescheduleTarget(em);
                                setRescheduleTime(toLocalDateTimeInput());
                              }}
                            >
                              Ubah jadwal
                            </button>
                            <button
                              type="button"
                              className="btn-danger btn-sm"
                              disabled={busy}
                              onClick={() => handleCancelEmail(em.id)}
                            >
                              Cancel
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Inline Reschedule Box */}
      {rescheduleTarget && (
        <div className="section-box" style={{ borderColor: 'var(--ink)', background: 'var(--bg-subtle)' }}>
          <div className="section-box-header">
            <span className="section-box-title">Jadwalkan ulang ke {rescheduleTarget.to_email}</span>
          </div>
          <div className="section-box-body" style={{ display: 'flex', alignItems: 'flex-end', gap: 10, flexWrap: 'wrap' }}>
            <div>
              <label className="field-label">Waktu baru</label>
              <input
                type="datetime-local"
                className="field-input font-mono-meta"
                style={{ width: 220 }}
                value={rescheduleTime}
                onChange={(e) => setRescheduleTime(e.target.value)}
              />
            </div>
            <button
              type="button"
              className="btn-primary btn-sm"
              disabled={busy}
              onClick={handleConfirmReschedule}
            >
              Simpan jadwal baru
            </button>
            <button type="button" className="btn-ghost btn-sm" onClick={() => setRescheduleTarget(null)}>
              Batal
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
