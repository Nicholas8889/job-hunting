import { Plus, Trash2 } from 'lucide-react';
import type { MotivationLetter } from '@shared/types';

interface MotivationLetterEditorProps {
  value: MotivationLetter;
  onChange: (next: MotivationLetter) => void;
  disabled?: boolean;
}

export function MotivationLetterEditor({
  value,
  onChange,
  disabled = false,
}: MotivationLetterEditorProps) {
  const update = <K extends keyof MotivationLetter>(key: K, nextVal: MotivationLetter[K]) => {
    onChange({ ...value, [key]: nextVal });
  };

  return (
    <div className="section-box">
      <div className="section-box-header">
        <span className="section-box-title">Motivation Letter (Opsional)</span>
        <select
          className="field-select"
          style={{ width: 120, padding: '4px 8px', fontSize: 12 }}
          value={value.language}
          disabled={disabled}
          onChange={(e) => update('language', e.target.value as 'en' | 'id')}
        >
          <option value="en">English</option>
          <option value="id">Indonesia</option>
        </select>
      </div>
      <div className="section-box-body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div>
          <label className="field-label">Subjek</label>
          <input
            className="field-input"
            value={value.subject}
            disabled={disabled}
            onChange={(e) => update('subject', e.target.value)}
          />
        </div>
        <div>
          <label className="field-label">Salam Pembuka</label>
          <input
            className="field-input"
            value={value.greeting}
            disabled={disabled}
            onChange={(e) => update('greeting', e.target.value)}
          />
        </div>
        <div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 5 }}>
            <label className="field-label" style={{ margin: 0 }}>
              Isi Surat
            </label>
            <button
              type="button"
              className="btn-ghost btn-sm"
              disabled={disabled}
              onClick={() => update('paragraphs', [...value.paragraphs, ''])}
            >
              <Plus size={12} /> Paragraf
            </button>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {value.paragraphs.map((p, idx) => (
              <div key={idx} style={{ display: 'flex', gap: 6, alignItems: 'flex-start' }}>
                <textarea
                  className="field-textarea"
                  rows={4}
                  value={p}
                  disabled={disabled}
                  onChange={(e) => {
                    const next = [...value.paragraphs];
                    next[idx] = e.target.value;
                    update('paragraphs', next);
                  }}
                />
                {value.paragraphs.length > 1 && (
                  <button
                    type="button"
                    className="btn-ghost btn-sm"
                    disabled={disabled}
                    onClick={() => update('paragraphs', value.paragraphs.filter((_, i) => i !== idx))}
                  >
                    <Trash2 size={13} />
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
          <div>
            <label className="field-label">Penutup</label>
            <input
              className="field-input"
              value={value.closing}
              disabled={disabled}
              onChange={(e) => update('closing', e.target.value)}
            />
          </div>
          <div>
            <label className="field-label">Tanda tangan</label>
            <input
              className="field-input"
              value={value.signature}
              disabled={disabled}
              onChange={(e) => update('signature', e.target.value)}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
