import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import type { TailoredCv } from '@shared/types';

interface CvEditorProps {
  value: TailoredCv;
  onChange: (next: TailoredCv) => void;
  disabled?: boolean;
}

function moveItem<T>(list: T[], from: number, to: number): T[] {
  if (to < 0 || to >= list.length) return list;
  const copy = [...list];
  const [item] = copy.splice(from, 1);
  copy.splice(to, 0, item);
  return copy;
}

function linesToArray(text: string): string[] {
  return text.split('\n');
}

function arrayToLines(items: string[]): string {
  return items.join('\n');
}

export function CvEditor({ value, onChange, disabled = false }: CvEditorProps) {
  const update = <K extends keyof TailoredCv>(key: K, nextVal: TailoredCv[K]) => {
    onChange({ ...value, [key]: nextVal });
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {/* Header & Contact */}
      <div className="section-box">
        <div className="section-box-header">
          <span className="section-box-title">Header &amp; Kontak</span>
          <select
            className="field-select"
            style={{ width: 120, padding: '4px 8px', fontSize: 12 }}
            value={value.language}
            disabled={disabled}
            onChange={(e) => update('language', e.target.value as 'en' | 'id')}
            aria-label="Bahasa CV"
          >
            <option value="en">English</option>
            <option value="id">Indonesia</option>
          </select>
        </div>
        <div className="section-box-body" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
          <div>
            <label className="field-label">Nama</label>
            <input
              className="field-input"
              value={value.name}
              disabled={disabled}
              onChange={(e) => update('name', e.target.value)}
            />
          </div>
          <div>
            <label className="field-label">Lokasi</label>
            <input
              className="field-input"
              value={value.location}
              disabled={disabled}
              onChange={(e) => update('location', e.target.value)}
            />
          </div>
          <div>
            <label className="field-label">Email</label>
            <input
              className="field-input"
              value={value.email}
              disabled={disabled}
              onChange={(e) => update('email', e.target.value)}
            />
          </div>
          <div>
            <label className="field-label">Telepon</label>
            <input
              className="field-input"
              value={value.phone}
              disabled={disabled}
              onChange={(e) => update('phone', e.target.value)}
            />
          </div>
          <div>
            <label className="field-label">Website</label>
            <input
              className="field-input"
              value={value.website}
              disabled={disabled}
              onChange={(e) => update('website', e.target.value)}
            />
          </div>
          <div>
            <label className="field-label">Judul PDF</label>
            <input
              className="field-input"
              value={value.pdf_title}
              disabled={disabled}
              onChange={(e) => update('pdf_title', e.target.value)}
            />
          </div>
        </div>
      </div>

      {/* Summary */}
      <div className="section-box">
        <div className="section-box-header">
          <span className="section-box-title">Summary</span>
          <button
            type="button"
            className="btn-ghost btn-sm"
            disabled={disabled}
            onClick={() => update('summary', [...value.summary, ''])}
          >
            <Plus size={12} /> Paragraf
          </button>
        </div>
        <div className="section-box-body" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {value.summary.map((para, idx) => (
            <div key={idx} style={{ display: 'flex', gap: 6, alignItems: 'flex-start' }}>
              <textarea
                className="field-textarea"
                rows={3}
                value={para}
                disabled={disabled}
                onChange={(e) => {
                  const next = [...value.summary];
                  next[idx] = e.target.value;
                  update('summary', next);
                }}
              />
              {value.summary.length > 1 && (
                <button
                  type="button"
                  className="btn-ghost btn-sm"
                  disabled={disabled}
                  title="Hapus paragraf"
                  onClick={() => update('summary', value.summary.filter((_, i) => i !== idx))}
                >
                  <Trash2 size={13} />
                </button>
              )}
            </div>
          ))}
        </div>
      </div>

      {/* Experience */}
      <div className="section-box">
        <div className="section-box-header">
          <span className="section-box-title">Experience ({value.experience.length})</span>
          <button
            type="button"
            className="btn-ghost btn-sm"
            disabled={disabled}
            onClick={() =>
              update('experience', [
                ...value.experience,
                { company: '', position: '', start_date: '', end_date: '', highlights: [''] },
              ])
            }
          >
            <Plus size={12} /> Tambah
          </button>
        </div>
        <div className="section-box-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {value.experience.length === 0 && (
            <span style={{ fontSize: 12.5, color: 'var(--ink-muted)' }}>Belum ada pengalaman.</span>
          )}
          {value.experience.map((exp, idx) => (
            <div
              key={idx}
              style={{
                border: '1px solid var(--border-light)',
                padding: 12,
                background: 'var(--bg-subtle)',
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span className="font-mono-meta" style={{ fontSize: 11, color: 'var(--ink-muted)' }}>
                  #{idx + 1}
                </span>
                <div style={{ display: 'flex', gap: 4 }}>
                  <button
                    type="button"
                    className="btn-ghost btn-sm"
                    disabled={disabled || idx === 0}
                    onClick={() => update('experience', moveItem(value.experience, idx, idx - 1))}
                    title="Naikkan"
                  >
                    <ArrowUp size={12} />
                  </button>
                  <button
                    type="button"
                    className="btn-ghost btn-sm"
                    disabled={disabled || idx === value.experience.length - 1}
                    onClick={() => update('experience', moveItem(value.experience, idx, idx + 1))}
                    title="Turunkan"
                  >
                    <ArrowDown size={12} />
                  </button>
                  <button
                    type="button"
                    className="btn-ghost btn-sm"
                    disabled={disabled}
                    onClick={() => update('experience', value.experience.filter((_, i) => i !== idx))}
                    title="Hapus"
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                <div>
                  <label className="field-label">Perusahaan</label>
                  <input
                    className="field-input"
                    value={exp.company}
                    disabled={disabled}
                    onChange={(e) => {
                      const next = [...value.experience];
                      next[idx] = { ...exp, company: e.target.value };
                      update('experience', next);
                    }}
                  />
                </div>
                <div>
                  <label className="field-label">Posisi</label>
                  <input
                    className="field-input"
                    value={exp.position}
                    disabled={disabled}
                    onChange={(e) => {
                      const next = [...value.experience];
                      next[idx] = { ...exp, position: e.target.value };
                      update('experience', next);
                    }}
                  />
                </div>
                <div>
                  <label className="field-label">Mulai</label>
                  <input
                    className="field-input"
                    value={exp.start_date}
                    disabled={disabled}
                    onChange={(e) => {
                      const next = [...value.experience];
                      next[idx] = { ...exp, start_date: e.target.value };
                      update('experience', next);
                    }}
                  />
                </div>
                <div>
                  <label className="field-label">Selesai</label>
                  <input
                    className="field-input"
                    value={exp.end_date}
                    disabled={disabled}
                    onChange={(e) => {
                      const next = [...value.experience];
                      next[idx] = { ...exp, end_date: e.target.value };
                      update('experience', next);
                    }}
                  />
                </div>
              </div>
              <div>
                <label className="field-label">Poin pencapaian (satu poin per baris)</label>
                <textarea
                  className="field-textarea"
                  rows={Math.max(3, exp.highlights.length)}
                  value={arrayToLines(exp.highlights)}
                  disabled={disabled}
                  onChange={(e) => {
                    const next = [...value.experience];
                    next[idx] = { ...exp, highlights: linesToArray(e.target.value) };
                    update('experience', next);
                  }}
                />
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Projects */}
      <div className="section-box">
        <div className="section-box-header">
          <span className="section-box-title">Projects ({value.projects.length})</span>
          <button
            type="button"
            className="btn-ghost btn-sm"
            disabled={disabled}
            onClick={() =>
              update('projects', [...value.projects, { name: '', date: '', highlights: [''] }])
            }
          >
            <Plus size={12} /> Tambah
          </button>
        </div>
        <div className="section-box-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {value.projects.length === 0 && (
            <span style={{ fontSize: 12.5, color: 'var(--ink-muted)' }}>Belum ada proyek.</span>
          )}
          {value.projects.map((proj, idx) => (
            <div
              key={idx}
              style={{
                border: '1px solid var(--border-light)',
                padding: 12,
                background: 'var(--bg-subtle)',
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span className="font-mono-meta" style={{ fontSize: 11, color: 'var(--ink-muted)' }}>
                  #{idx + 1}
                </span>
                <div style={{ display: 'flex', gap: 4 }}>
                  <button
                    type="button"
                    className="btn-ghost btn-sm"
                    disabled={disabled || idx === 0}
                    onClick={() => update('projects', moveItem(value.projects, idx, idx - 1))}
                  >
                    <ArrowUp size={12} />
                  </button>
                  <button
                    type="button"
                    className="btn-ghost btn-sm"
                    disabled={disabled || idx === value.projects.length - 1}
                    onClick={() => update('projects', moveItem(value.projects, idx, idx + 1))}
                  >
                    <ArrowDown size={12} />
                  </button>
                  <button
                    type="button"
                    className="btn-ghost btn-sm"
                    disabled={disabled}
                    onClick={() => update('projects', value.projects.filter((_, i) => i !== idx))}
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 140px', gap: 8 }}>
                <div>
                  <label className="field-label">Nama Proyek (mendukung markdown link)</label>
                  <input
                    className="field-input"
                    value={proj.name}
                    disabled={disabled}
                    onChange={(e) => {
                      const next = [...value.projects];
                      next[idx] = { ...proj, name: e.target.value };
                      update('projects', next);
                    }}
                  />
                </div>
                <div>
                  <label className="field-label">Tanggal</label>
                  <input
                    className="field-input"
                    value={proj.date}
                    disabled={disabled}
                    onChange={(e) => {
                      const next = [...value.projects];
                      next[idx] = { ...proj, date: e.target.value };
                      update('projects', next);
                    }}
                  />
                </div>
              </div>
              <div>
                <label className="field-label">Highlights (satu poin per baris)</label>
                <textarea
                  className="field-textarea"
                  rows={Math.max(2, proj.highlights.length)}
                  value={arrayToLines(proj.highlights)}
                  disabled={disabled}
                  onChange={(e) => {
                    const next = [...value.projects];
                    next[idx] = { ...proj, highlights: linesToArray(e.target.value) };
                    update('projects', next);
                  }}
                />
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Education */}
      <div className="section-box">
        <div className="section-box-header">
          <span className="section-box-title">Education ({value.education.length})</span>
          <button
            type="button"
            className="btn-ghost btn-sm"
            disabled={disabled}
            onClick={() =>
              update('education', [
                ...value.education,
                { institution: '', area: '', date: '', highlights: [] },
              ])
            }
          >
            <Plus size={12} /> Tambah
          </button>
        </div>
        <div className="section-box-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {value.education.map((edu, idx) => (
            <div
              key={idx}
              style={{
                border: '1px solid var(--border-light)',
                padding: 12,
                background: 'var(--bg-subtle)',
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                <button
                  type="button"
                  className="btn-ghost btn-sm"
                  disabled={disabled}
                  onClick={() => update('education', value.education.filter((_, i) => i !== idx))}
                >
                  <Trash2 size={12} />
                </button>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 140px', gap: 8 }}>
                <div>
                  <label className="field-label">Institusi</label>
                  <input
                    className="field-input"
                    value={edu.institution}
                    disabled={disabled}
                    onChange={(e) => {
                      const next = [...value.education];
                      next[idx] = { ...edu, institution: e.target.value };
                      update('education', next);
                    }}
                  />
                </div>
                <div>
                  <label className="field-label">Jurusan / Area</label>
                  <input
                    className="field-input"
                    value={edu.area}
                    disabled={disabled}
                    onChange={(e) => {
                      const next = [...value.education];
                      next[idx] = { ...edu, area: e.target.value };
                      update('education', next);
                    }}
                  />
                </div>
                <div>
                  <label className="field-label">Periode</label>
                  <input
                    className="field-input"
                    value={edu.date}
                    disabled={disabled}
                    onChange={(e) => {
                      const next = [...value.education];
                      next[idx] = { ...edu, date: e.target.value };
                      update('education', next);
                    }}
                  />
                </div>
              </div>
              <div>
                <label className="field-label">Highlights (satu poin per baris)</label>
                <textarea
                  className="field-textarea"
                  rows={Math.max(2, edu.highlights.length)}
                  value={arrayToLines(edu.highlights)}
                  disabled={disabled}
                  onChange={(e) => {
                    const next = [...value.education];
                    next[idx] = { ...edu, highlights: linesToArray(e.target.value) };
                    update('education', next);
                  }}
                />
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Leadership */}
      <div className="section-box">
        <div className="section-box-header">
          <span className="section-box-title">Leadership &amp; Organisasi ({value.leadership.length})</span>
          <button
            type="button"
            className="btn-ghost btn-sm"
            disabled={disabled}
            onClick={() =>
              update('leadership', [
                ...value.leadership,
                { company: '', position: '', start_date: '', end_date: '', highlights: [''] },
              ])
            }
          >
            <Plus size={12} /> Tambah
          </button>
        </div>
        <div className="section-box-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {value.leadership.length === 0 && (
            <span style={{ fontSize: 12.5, color: 'var(--ink-muted)' }}>Tidak ada entri organisasi.</span>
          )}
          {value.leadership.map((lead, idx) => (
            <div
              key={idx}
              style={{
                border: '1px solid var(--border-light)',
                padding: 12,
                background: 'var(--bg-subtle)',
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                <button
                  type="button"
                  className="btn-ghost btn-sm"
                  disabled={disabled}
                  onClick={() => update('leadership', value.leadership.filter((_, i) => i !== idx))}
                >
                  <Trash2 size={12} />
                </button>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                <div>
                  <label className="field-label">Organisasi</label>
                  <input
                    className="field-input"
                    value={lead.company}
                    disabled={disabled}
                    onChange={(e) => {
                      const next = [...value.leadership];
                      next[idx] = { ...lead, company: e.target.value };
                      update('leadership', next);
                    }}
                  />
                </div>
                <div>
                  <label className="field-label">Peran</label>
                  <input
                    className="field-input"
                    value={lead.position}
                    disabled={disabled}
                    onChange={(e) => {
                      const next = [...value.leadership];
                      next[idx] = { ...lead, position: e.target.value };
                      update('leadership', next);
                    }}
                  />
                </div>
                <div>
                  <label className="field-label">Mulai</label>
                  <input
                    className="field-input"
                    value={lead.start_date}
                    disabled={disabled}
                    onChange={(e) => {
                      const next = [...value.leadership];
                      next[idx] = { ...lead, start_date: e.target.value };
                      update('leadership', next);
                    }}
                  />
                </div>
                <div>
                  <label className="field-label">Selesai</label>
                  <input
                    className="field-input"
                    value={lead.end_date}
                    disabled={disabled}
                    onChange={(e) => {
                      const next = [...value.leadership];
                      next[idx] = { ...lead, end_date: e.target.value };
                      update('leadership', next);
                    }}
                  />
                </div>
              </div>
              <div>
                <label className="field-label">Highlights (satu poin per baris)</label>
                <textarea
                  className="field-textarea"
                  rows={Math.max(2, lead.highlights.length)}
                  value={arrayToLines(lead.highlights)}
                  disabled={disabled}
                  onChange={(e) => {
                    const next = [...value.leadership];
                    next[idx] = { ...lead, highlights: linesToArray(e.target.value) };
                    update('leadership', next);
                  }}
                />
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Skills */}
      <div className="section-box">
        <div className="section-box-header">
          <span className="section-box-title">Skills ({value.skills.length})</span>
          <button
            type="button"
            className="btn-ghost btn-sm"
            disabled={disabled}
            onClick={() => update('skills', [...value.skills, { label: '', details: '' }])}
          >
            <Plus size={12} /> Tambah
          </button>
        </div>
        <div className="section-box-body" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {value.skills.map((skill, idx) => (
            <div key={idx} style={{ display: 'grid', gridTemplateColumns: '170px 1fr auto', gap: 8, alignItems: 'center' }}>
              <input
                className="field-input"
                placeholder="Kategori"
                value={skill.label}
                disabled={disabled}
                onChange={(e) => {
                  const next = [...value.skills];
                  next[idx] = { ...skill, label: e.target.value };
                  update('skills', next);
                }}
              />
              <input
                className="field-input"
                placeholder="Daftar skill / tools"
                value={skill.details}
                disabled={disabled}
                onChange={(e) => {
                  const next = [...value.skills];
                  next[idx] = { ...skill, details: e.target.value };
                  update('skills', next);
                }}
              />
              <button
                type="button"
                className="btn-ghost btn-sm"
                disabled={disabled}
                onClick={() => update('skills', value.skills.filter((_, i) => i !== idx))}
              >
                <Trash2 size={12} />
              </button>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
