import { ArrowDown, ArrowUp, Plus } from 'lucide-react';
import { useState } from 'react';
import type { FullPortfolioData, PortfolioOverrides, SlideKey } from '@shared/types';

const ALL_SLIDES: { key: SlideKey; label: string }[] = [
  { key: 'cover', label: '01 · Cover' },
  { key: 'profile', label: '02 · Profile & Skills' },
  { key: 'bcaOverview', label: '03 · BCA Overview' },
  { key: 'bcaWork', label: '04 · BCA Work' },
  { key: 'bcaSupport', label: '05 · BCA Support' },
  { key: 'tajuk1', label: '06 · Tajuk (1/2)' },
  { key: 'tajuk2', label: '07 · Tajuk (2/2)' },
  { key: 'pilo1', label: '08 · Pilo (1/2)' },
  { key: 'pilo2', label: '09 · Pilo (2/2)' },
  { key: 'sayit', label: '10 · SayIt' },
  { key: 'supporting', label: '11 · Supporting Projects' },
  { key: 'background', label: '12 · Background' },
  { key: 'closing', label: '13 · Closing' },
];

const SLIDE_LABEL_MAP = Object.fromEntries(ALL_SLIDES.map((s) => [s.key, s.label])) as Record<string, string>;

const COMMON_META_KEYS = [
  { key: 'edition', label: 'Edition Label' },
  { key: 'roleSummary', label: 'Role Summary' },
  { key: 'positioning', label: 'Positioning Statement' },
  { key: 'status', label: 'Status' },
  { key: 'currentRole', label: 'Current Role' },
];

function moveItem<T>(list: T[], from: number, to: number): T[] {
  if (to < 0 || to >= list.length) return list;
  const copy = [...list];
  const [item] = copy.splice(from, 1);
  copy.splice(to, 0, item);
  return copy;
}

interface PortfolioEditorProps {
  value: PortfolioOverrides | FullPortfolioData;
  onChange: (next: PortfolioOverrides | FullPortfolioData) => void;
  disabled?: boolean;
  mode?: 'overrides' | 'master';
}

export function PortfolioEditor({
  value,
  onChange,
  disabled = false,
  mode = 'overrides',
}: PortfolioEditorProps) {
  const [rawMode, setRawMode] = useState(false);
  const [rawText, setRawText] = useState('');
  const [rawError, setRawError] = useState<string | null>(null);
  const [selectedSlide, setSelectedSlide] = useState<string>('cover');

  const slideOrder = (value.slideOrder ?? ALL_SLIDES.map((s) => s.key)) as string[];
  const meta = (value.meta ?? {}) as Record<string, unknown>;
  const slides = (value.slides ?? {}) as Record<string, Record<string, unknown>>;

  const enterRawMode = () => {
    setRawText(JSON.stringify(value, null, 2));
    setRawError(null);
    setRawMode(true);
  };

  const applyRawJson = () => {
    try {
      const parsed = JSON.parse(rawText) as PortfolioOverrides | FullPortfolioData;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        setRawError('JSON harus berupa objek.');
        return;
      }
      setRawError(null);
      onChange(parsed);
      setRawMode(false);
    } catch (err) {
      setRawError(err instanceof Error ? err.message : 'Format JSON tidak valid.');
    }
  };

  const updateMetaField = (key: string, nextVal: string) => {
    onChange({
      ...value,
      meta: {
        ...meta,
        [key]: nextVal,
      },
    });
  };

  const updateSlideOrder = (nextOrder: string[]) => {
    onChange({
      ...value,
      slideOrder: nextOrder as SlideKey[],
    });
  };

  const updateSlideField = (slideKey: string, fieldKey: string, nextVal: unknown) => {
    const currentSlide = slides[slideKey] ?? {};
    onChange({
      ...value,
      slides: {
        ...slides,
        [slideKey]: {
          ...currentSlide,
          [fieldKey]: nextVal,
        },
      },
    });
  };

  const currentSlideObj = slides[selectedSlide] ?? {};
  const editableStringFields = Object.entries(currentSlideObj).filter(
    ([, v]) => typeof v === 'string' || (Array.isArray(v) && v.every((x) => typeof x === 'string'))
  );

  if (rawMode) {
    return (
      <div className="section-box">
        <div className="section-box-header">
          <span className="section-box-title">
            {mode === 'master' ? 'Master Portfolio JSON' : 'Portfolio Overrides JSON'}
          </span>
          <div style={{ display: 'flex', gap: 6 }}>
            <button type="button" className="btn-secondary btn-sm" onClick={() => setRawMode(false)}>
              Kembali ke Editor Form
            </button>
            <button type="button" className="btn-primary btn-sm" onClick={applyRawJson}>
              Terapkan JSON
            </button>
          </div>
        </div>
        <div className="section-box-body" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {rawError && <div className="banner banner-error">{rawError}</div>}
          <textarea
            className="field-textarea font-mono-meta"
            rows={20}
            value={rawText}
            onChange={(e) => setRawText(e.target.value)}
            style={{ fontSize: 12 }}
          />
        </div>
      </div>
    );
  }

  const unusedSlides = ALL_SLIDES.filter((s) => !slideOrder.includes(s.key));

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <span style={{ fontSize: 12, color: 'var(--ink-muted)' }}>
          {mode === 'master'
            ? 'Edit urutan slide dan teks utama Master Portfolio.'
            : 'Perubahan diterapkan sebagai override di atas template Master Portfolio.'}
        </span>
        <button type="button" className="btn-ghost btn-sm" onClick={enterRawMode}>
          Mode JSON
        </button>
      </div>

      {/* Meta Overrides */}
      <div className="section-box">
        <div className="section-box-header">
          <span className="section-box-title">Metadata &amp; Positioning</span>
        </div>
        <div className="section-box-body" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
          {COMMON_META_KEYS.map(({ key, label }) => {
            const val = typeof meta[key] === 'string' ? (meta[key] as string) : '';
            const isLong = key === 'positioning' || key === 'roleSummary';
            return (
              <div key={key} style={{ gridColumn: isLong ? '1 / -1' : undefined }}>
                <label className="field-label">{label}</label>
                {isLong ? (
                  <textarea
                    className="field-textarea"
                    rows={2}
                    value={val}
                    disabled={disabled}
                    placeholder={mode === 'overrides' ? '(Menggunakan nilai master jika kosong)' : ''}
                    onChange={(e) => updateMetaField(key, e.target.value)}
                  />
                ) : (
                  <input
                    className="field-input"
                    value={val}
                    disabled={disabled}
                    placeholder={mode === 'overrides' ? '(Default master)' : ''}
                    onChange={(e) => updateMetaField(key, e.target.value)}
                  />
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Slide Order */}
      <div className="section-box">
        <div className="section-box-header">
          <span className="section-box-title">Urutan Slide ({slideOrder.length})</span>
          {unusedSlides.length > 0 && (
            <select
              className="field-select"
              style={{ width: 200, padding: '4px 8px', fontSize: 12 }}
              value=""
              disabled={disabled}
              onChange={(e) => {
                if (e.target.value) updateSlideOrder([...slideOrder, e.target.value]);
              }}
            >
              <option value="">+ Tambahkan slide…</option>
              {unusedSlides.map((s) => (
                <option key={s.key} value={s.key}>
                  {s.label}
                </option>
              ))}
            </select>
          )}
        </div>
        <div className="section-box-body" style={{ padding: 0 }}>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <tbody>
              {slideOrder.map((key, idx) => (
                <tr
                  key={key}
                  style={{
                    borderBottom: idx < slideOrder.length - 1 ? '1px solid var(--border-light)' : 'none',
                    background: selectedSlide === key ? 'var(--blue-bg)' : 'transparent',
                  }}
                >
                  <td
                    style={{ padding: '7px 12px', fontSize: 12.5, cursor: 'pointer', fontWeight: selectedSlide === key ? 600 : 400 }}
                    onClick={() => setSelectedSlide(key)}
                  >
                    <span className="font-mono-meta" style={{ fontSize: 11, color: 'var(--ink-muted)', marginRight: 8 }}>
                      {String(idx + 1).padStart(2, '0')}
                    </span>
                    {SLIDE_LABEL_MAP[key] ?? key}
                    {slides[key] && Object.keys(slides[key]).length > 0 && mode === 'overrides' && (
                      <span style={{ marginLeft: 8, fontSize: 11, color: 'var(--blue)' }}>
                        (diubah)
                      </span>
                    )}
                  </td>
                  <td style={{ padding: '4px 8px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                    <button
                      type="button"
                      className="btn-ghost btn-sm"
                      disabled={disabled || idx === 0}
                      onClick={() => updateSlideOrder(moveItem(slideOrder, idx, idx - 1))}
                      title="Naikkan"
                    >
                      <ArrowUp size={12} />
                    </button>
                    <button
                      type="button"
                      className="btn-ghost btn-sm"
                      disabled={disabled || idx === slideOrder.length - 1}
                      onClick={() => updateSlideOrder(moveItem(slideOrder, idx, idx + 1))}
                      title="Turunkan"
                    >
                      <ArrowDown size={12} />
                    </button>
                    {slideOrder.length > 1 && key !== 'cover' && key !== 'closing' && (
                      <button
                        type="button"
                        className="btn-ghost btn-sm"
                        disabled={disabled}
                        onClick={() => updateSlideOrder(slideOrder.filter((k) => k !== key))}
                        title="Sembunyikan dari urutan"
                      >
                        Hapus
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Selected Slide Content Editor */}
      <div className="section-box">
        <div className="section-box-header">
          <span className="section-box-title">
            Isi Slide: {SLIDE_LABEL_MAP[selectedSlide] ?? selectedSlide}
          </span>
          <select
            className="field-select"
            style={{ width: 200, padding: '4px 8px', fontSize: 12 }}
            value={selectedSlide}
            onChange={(e) => setSelectedSlide(e.target.value)}
          >
            {ALL_SLIDES.map((s) => (
              <option key={s.key} value={s.key}>
                {s.label}
              </option>
            ))}
          </select>
        </div>
        <div className="section-box-body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {editableStringFields.length === 0 ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <span style={{ fontSize: 12.5, color: 'var(--ink-muted)' }}>
                {mode === 'overrides'
                  ? 'Slide ini belum memiliki teks override. Tambahkan teks headline / tagline jika ingin menyesuaikan.'
                  : 'Tidak ada field teks sederhana untuk slide ini. Gunakan Mode JSON untuk struktur kompleks.'}
              </span>
              {mode === 'overrides' && (
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  {['headline', 'tagline', 'kicker', 'sectionTitle'].map((field) => (
                    <button
                      key={field}
                      type="button"
                      className="btn-secondary btn-sm"
                      disabled={disabled}
                      onClick={() => updateSlideField(selectedSlide, field, '')}
                    >
                      <Plus size={12} /> {field}
                    </button>
                  ))}
                </div>
              )}
            </div>
          ) : (
            editableStringFields.map(([fieldKey, fieldVal]) => {
              if (Array.isArray(fieldVal)) {
                return (
                  <div key={fieldKey}>
                    <label className="field-label">{fieldKey} (satu baris per item)</label>
                    <textarea
                      className="field-textarea"
                      rows={Math.max(2, fieldVal.length)}
                      value={fieldVal.join('\n')}
                      disabled={disabled}
                      onChange={(e) =>
                        updateSlideField(selectedSlide, fieldKey, e.target.value.split('\n'))
                      }
                    />
                  </div>
                );
              }
              const strVal = String(fieldVal);
              return (
                <div key={fieldKey}>
                  <label className="field-label">{fieldKey}</label>
                  {strVal.length > 90 || fieldKey === 'about' || fieldKey === 'tagline' ? (
                    <textarea
                      className="field-textarea"
                      rows={3}
                      value={strVal}
                      disabled={disabled}
                      onChange={(e) => updateSlideField(selectedSlide, fieldKey, e.target.value)}
                    />
                  ) : (
                    <input
                      className="field-input"
                      value={strVal}
                      disabled={disabled}
                      onChange={(e) => updateSlideField(selectedSlide, fieldKey, e.target.value)}
                    />
                  )}
                </div>
              );
            })
          )}
          {mode === 'overrides' && editableStringFields.length > 0 && (
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', paddingTop: 4 }}>
              {['headline', 'tagline', 'kicker'].filter((f) => !(f in currentSlideObj)).map((field) => (
                <button
                  key={field}
                  type="button"
                  className="btn-ghost btn-sm"
                  disabled={disabled}
                  onClick={() => updateSlideField(selectedSlide, field, '')}
                >
                  <Plus size={12} /> Tambah {field}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
