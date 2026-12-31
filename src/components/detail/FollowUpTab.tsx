import { useEffect, useState } from 'react';
import {
  Check,
  Copy,
  ExternalLink,
  RefreshCw,
  Save,
  Sparkles,
} from 'lucide-react';
import type { ApplicationDetailResponse, ContactRecord } from '@shared/types';
import { api } from '../../lib/api';
import { safeUrl } from '../../lib/format';

interface FollowUpTabProps {
  detail: ApplicationDetailResponse;
  onRefreshDetail: () => Promise<void>;
  onNotify: (message: string, kind?: 'info' | 'success' | 'error') => void;
}

export function FollowUpTab({ detail, onRefreshDetail, onNotify }: FollowUpTabProps) {
  const { application: app, contacts, follow_up_draft } = detail;

  const [selectedContactId, setSelectedContactId] = useState<string>('');
  const [emailSubject, setEmailSubject] = useState('');
  const [emailBody, setEmailBody] = useState('');
  const [linkedinMessage, setLinkedinMessage] = useState('');
  const [toEmail, setToEmail] = useState('');
  const [copiedId, setCopiedId] = useState(false);
  const [busy, setBusy] = useState(false);

  const isRunning = app.substatus === 'running';

  useEffect(() => {
    const contact = follow_up_draft
      ? contacts.find(c => c.id === follow_up_draft.contact_id)
      : contacts[0];
    setEmailSubject(follow_up_draft?.email_subject ?? '');
    setEmailBody(follow_up_draft?.email_body ?? '');
    setLinkedinMessage(follow_up_draft?.linkedin_message ?? '');
    setSelectedContactId(contact?.id ?? '');
    setToEmail(follow_up_draft?.to_email !== undefined ? follow_up_draft.to_email ?? '' : contact?.work_email ?? '');
  }, [app.id, follow_up_draft?.id, follow_up_draft?.updated_at]);

  const activeContact: ContactRecord | null =
    contacts.find((c) => c.id === selectedContactId) ?? null;

  const handleSelectContact = (contact: ContactRecord) => {
    setSelectedContactId(contact.id);
    setToEmail(contact.work_email ?? '');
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
        to_email: toEmail.trim() || null,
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

  return (
    <div className="followup-panel">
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
                          aria-label={c.name}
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

          <form
            className="gmail-compose"
            action="https://mail.google.com/mail/"
            method="get"
            target="_blank"
            rel="noopener noreferrer"
          >
            <input type="hidden" name="view" value="cm" />
            <input type="hidden" name="fs" value="1" />
            <label className="field-label" htmlFor="gmail-to">Penerima</label>
            <input id="gmail-to" name="to" type="email" className="field-input"
              placeholder="nama@perusahaan.com" value={toEmail}
              onChange={e => setToEmail(e.target.value)} />
            <label className="field-label" htmlFor="gmail-subject">Subjek</label>
            <input id="gmail-subject" name="su" className="field-input"
              placeholder="Follow-up lamaran" value={emailSubject}
              onChange={e => setEmailSubject(e.target.value)} />
            <label className="field-label" htmlFor="gmail-body">Isi email</label>
            <textarea id="gmail-body" name="body" className="field-textarea" rows={5}
              placeholder="Tulis pesan atau buat draft di atas" value={emailBody}
              onChange={e => setEmailBody(e.target.value)} />
            <div className="gmail-actions">
              <span>Periksa draft dan kirim sendiri di Gmail.</span>
              <button type="submit" className="btn-primary">
                Buka di Gmail <ExternalLink size={15} />
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}
