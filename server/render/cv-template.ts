/**
 * Print-native A4 HTML/CSS renderer for CV data matching 02_templates/cv_design.yaml.
 * Zero external dependencies. Safely escapes all text against HTML injection while
 * supporting inline markdown (**bold**, *italic*, [label](url)).
 */

import type { TailoredCv } from '../../shared/types.js';

const MONTH_ABBR = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];

const MONTH_ABBR_ID = [
  'Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun',
  'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des',
];

const SECTION_LABELS = {
  en: {
    summary: 'Summary',
    education: 'Education',
    experience: 'Experience',
    projects: 'Projects',
    leadership: 'Leadership & Mentoring',
    skills: 'Skills & Languages',
    certifications: 'Certifications',
    present: 'Present',
  },
  id: {
    summary: 'Ringkasan',
    education: 'Pendidikan',
    experience: 'Pengalaman',
    projects: 'Proyek',
    leadership: 'Kepemimpinan & Mentoring',
    skills: 'Keahlian & Bahasa',
    certifications: 'Sertifikasi',
    present: 'Sekarang',
  },
} as const;

function escapeHtml(text: string): string {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeHref(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  if (/^(https?:|mailto:|tel:)/i.test(trimmed)) {
    return trimmed;
  }
  return null;
}

function escapeAttr(text: string): string {
  return escapeHtml(text);
}

/**
 * Safely renders limited inline markdown:
 * - [label](url) (only http/https/mailto/tel allowed)
 * - **bold**
 * - *italic*
 * - `code`
 * All non-markdown text is strictly HTML-escaped first.
 */
export function renderInlineMarkdown(input: string): string {
  if (!input) return '';
  // First tokenize links so URLs are validated and not mangled by * / _ formatting.
  const linkRegex = /\[([^\]]+)\]\(([^)\s]+)\)/g;
  const parts: string[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = linkRegex.exec(input)) !== null) {
    if (match.index > lastIndex) {
      parts.push(renderEmphasis(input.slice(lastIndex, match.index)));
    }
    const label = match[1];
    const url = sanitizeHref(match[2]);
    if (url) {
      parts.push(`<a href="${escapeAttr(url)}">${renderEmphasis(label)}</a>`);
    } else {
      parts.push(renderEmphasis(label));
    }
    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < input.length) {
    parts.push(renderEmphasis(input.slice(lastIndex)));
  }

  return parts.join('');
}

function renderEmphasis(raw: string): string {
  // Escape HTML first to prevent injection
  let out = escapeHtml(raw);
  // **bold**
  out = out.replace(/\*\*([^*]+?)\*\*/g, '<strong>$1</strong>');
  // *italic*
  out = out.replace(/(^|[^*])\*([^*\n]+?)\*(?!\*)/g, '$1<em>$2</em>');
  // `code`
  out = out.replace(/`([^`\n]+?)`/g, '<code>$1</code>');
  return out;
}

export function formatCvDate(value?: string | null, language: 'en' | 'id' = 'en'): string {
  if (!value) return '';
  const trimmed = String(value).trim();
  if (!trimmed) return '';
  if (/^(present|sekarang)$/i.test(trimmed)) {
    return SECTION_LABELS[language].present;
  }

  const months = language === 'id' ? MONTH_ABBR_ID : MONTH_ABBR;

  // Match YYYY-MM
  const ym = trimmed.match(/^(\d{4})-(\d{2})$/);
  if (ym) {
    const year = ym[1];
    const monthIdx = Number(ym[2]) - 1;
    if (monthIdx >= 0 && monthIdx < 12) {
      return `${months[monthIdx]} ${year}`;
    }
  }
  // Match YYYY-MM-DD
  const ymd = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (ymd) {
    const year = ymd[1];
    const monthIdx = Number(ymd[2]) - 1;
    if (monthIdx >= 0 && monthIdx < 12) {
      return `${months[monthIdx]} ${year}`;
    }
  }
  return trimmed;
}

export function formatDateRange(
  entry: { date?: string; start_date?: string; end_date?: string },
  language: 'en' | 'id' = 'en',
): string {
  if (entry.date && entry.date.trim()) {
    return entry.date.trim();
  }
  const start = formatCvDate(entry.start_date, language);
  const end = formatCvDate(entry.end_date, language);
  if (start && end) return `${start} - ${end}`;
  return start || end || '';
}

function buildDisplayUrl(url: string): string {
  return url.replace(/^https?:\/\//i, '').replace(/\/+$/, '');
}

function buildSocialUrl(network: string, username: string): { href: string; display: string } | null {
  const net = network.trim().toLowerCase();
  const user = username.trim().replace(/^@/, '');
  if (!user) return null;

  if (/^https?:\/\//i.test(user)) {
    return { href: user, display: buildDisplayUrl(user) };
  }
  if (net === 'linkedin') {
    const slug = user.replace(/^in\//i, '').replace(/^\/+|\/+$/g, '');
    return {
      href: `https://www.linkedin.com/in/${slug}`,
      display: `linkedin.com/in/${slug}`,
    };
  }
  if (net === 'github') {
    return { href: `https://github.com/${user}`, display: `github.com/${user}` };
  }
  if (net === 'x' || net === 'twitter') {
    return { href: `https://x.com/${user}`, display: `x.com/${user}` };
  }
  if (net === 'gitlab') {
    return { href: `https://gitlab.com/${user}`, display: `gitlab.com/${user}` };
  }
  return { href: `https://${net}.com/${user}`, display: `${net}.com/${user}` };
}

function renderHighlights(highlights?: string[]): string {
  if (!Array.isArray(highlights) || highlights.length === 0) return '';
  const items = highlights
    .map((h) => (typeof h === 'string' ? h.trim() : ''))
    .filter(Boolean);
  if (items.length === 0) return '';
  return `<ul class="cv-highlights">${items
    .map((item) => `<li>${renderInlineMarkdown(item)}</li>`)
    .join('\n')}</ul>`;
}

function renderTwoColHeader(leftHtml: string, rightText: string): string {
  if (!rightText) {
    return `<div class="cv-entry-head"><div class="cv-entry-main">${leftHtml}</div></div>`;
  }
  return `<div class="cv-entry-head">
  <div class="cv-entry-main">${leftHtml}</div>
  <div class="cv-entry-date">${escapeHtml(rightText)}</div>
</div>`;
}

function renderSectionHtml(title: string, bodyHtml: string): string {
  if (!bodyHtml.trim()) return '';
  return `<section class="cv-section">
  <h2 class="cv-section-title">${escapeHtml(title)}</h2>
  ${bodyHtml}
</section>`;
}

/** Structural input interface; compatible with TailoredCv from shared/schemas.ts. */
export interface CvHeaderInput {
  name?: string;
  headline?: string | null;
  location?: string | null;
  email?: string | null;
  phone?: string | null;
  website?: string | null;
  linkedin?: string | null;
  social_networks?: Array<{ network: string; username: string }>;
}

export interface CvEducationEntry {
  institution: string;
  area?: string;
  degree?: string;
  date?: string;
  start_date?: string;
  end_date?: string;
  location?: string;
  summary?: string;
  highlights?: string[];
}

export interface CvExperienceEntry {
  company: string;
  position: string;
  date?: string;
  start_date?: string;
  end_date?: string;
  location?: string;
  summary?: string;
  highlights?: string[];
}

export interface CvProjectEntry {
  name: string;
  date?: string;
  start_date?: string;
  end_date?: string;
  location?: string;
  summary?: string;
  highlights?: string[];
}

export interface CvOneLineEntry {
  label: string;
  details: string;
}

export interface CvRenderInput
  extends Omit<
      Partial<TailoredCv>,
      'name' | 'location' | 'email' | 'phone' | 'website' | 'social_networks' | 'summary' | 'education' | 'experience' | 'projects' | 'leadership' | 'skills'
    >,
    CvHeaderInput {
  header?: CvHeaderInput;
  summary?: string | string[];
  education?: CvEducationEntry[];
  experience?: CvExperienceEntry[];
  projects?: CvProjectEntry[];
  leadership?: CvExperienceEntry[];
  skills?: CvOneLineEntry[];
  certifications?: Array<string | CvProjectEntry | CvOneLineEntry>;
  sections?: Record<string, unknown>;
}

function renderEducationSection(entries: CvEducationEntry[], language: 'en' | 'id' = 'en'): string {
  return entries
    .map((e) => {
      const institution = e.institution ? `<strong>${renderInlineMarkdown(e.institution)}</strong>` : '';
      const areaRaw = [e.degree, e.area].filter(Boolean).join(' in ');
      const area = areaRaw ? ` - <em>${renderInlineMarkdown(areaRaw)}</em>` : '';
      const dateStr = formatDateRange(e, language);
      const summaryHtml = e.summary ? `<div class="cv-entry-summary">${renderInlineMarkdown(e.summary)}</div>` : '';
      return `<article class="cv-entry">
  ${renderTwoColHeader(`${institution}${area}`, dateStr)}
  ${summaryHtml}
  ${renderHighlights(e.highlights)}
</article>`;
    })
    .join('\n');
}

function renderExperienceSection(entries: CvExperienceEntry[], language: 'en' | 'id' = 'en'): string {
  return entries
    .map((e) => {
      const company = e.company ? `<strong>${renderInlineMarkdown(e.company)}</strong>` : '';
      const position = e.position ? ` - <em>${renderInlineMarkdown(e.position)}</em>` : '';
      const dateStr = formatDateRange(e, language);
      const summaryHtml = e.summary ? `<div class="cv-entry-summary">${renderInlineMarkdown(e.summary)}</div>` : '';
      return `<article class="cv-entry">
  ${renderTwoColHeader(`${company}${position}`, dateStr)}
  ${summaryHtml}
  ${renderHighlights(e.highlights)}
</article>`;
    })
    .join('\n');
}

function renderProjectsSection(entries: CvProjectEntry[], language: 'en' | 'id' = 'en'): string {
  return entries
    .map((e) => {
      const nameHtml = e.name ? `<strong>${renderInlineMarkdown(e.name)}</strong>` : '';
      const dateStr = formatDateRange(e, language);
      const summaryHtml = e.summary ? `<div class="cv-entry-summary">${renderInlineMarkdown(e.summary)}</div>` : '';
      return `<article class="cv-entry">
  ${renderTwoColHeader(nameHtml, dateStr)}
  ${summaryHtml}
  ${renderHighlights(e.highlights)}
</article>`;
    })
    .join('\n');
}

function renderOneLineSection(entries: CvOneLineEntry[]): string {
  return entries
    .map((e) => {
      const label = e.label ? `<strong>${renderInlineMarkdown(e.label)}:</strong> ` : '';
      return `<div class="cv-text-entry">${label}${renderInlineMarkdown(e.details || '')}</div>`;
    })
    .join('\n');
}

function renderSummarySection(summary: string | string[]): string {
  const lines = Array.isArray(summary) ? summary : [summary];
  return lines
    .map((line) => (typeof line === 'string' ? line.trim() : ''))
    .filter(Boolean)
    .map((line) => `<p class="cv-text-entry">${renderInlineMarkdown(line)}</p>`)
    .join('\n');
}

function renderGenericEntries(items: unknown[], language: 'en' | 'id' = 'en'): string {
  if (!items.length) return '';
  const first = items[0];

  if (typeof first === 'string') {
    return renderSummarySection(items as string[]);
  }
  if (first && typeof first === 'object') {
    const rec = first as Record<string, unknown>;
    if ('institution' in rec) {
      return renderEducationSection(items as CvEducationEntry[], language);
    }
    if ('company' in rec && 'position' in rec) {
      return renderExperienceSection(items as CvExperienceEntry[], language);
    }
    if ('label' in rec && 'details' in rec) {
      return renderOneLineSection(items as CvOneLineEntry[]);
    }
    if ('name' in rec) {
      return renderProjectsSection(items as CvProjectEntry[], language);
    }
  }
  return '';
}

function renderConnections(header: CvHeaderInput): string {
  const items: string[] = [];

  if (header.location && header.location.trim()) {
    items.push(`<span class="cv-conn-item">${escapeHtml(header.location.trim())}</span>`);
  }
  if (header.email && header.email.trim()) {
    const email = header.email.trim();
    items.push(
      `<a class="cv-conn-item" href="mailto:${escapeAttr(email)}">${escapeHtml(email)}</a>`,
    );
  }
  if (header.phone && header.phone.trim()) {
    const phone = header.phone.trim();
    const telHref = `tel:${phone.replace(/[^\d+]/g, '')}`;
    items.push(
      `<a class="cv-conn-item" href="${escapeAttr(telHref)}">${escapeHtml(phone)}</a>`,
    );
  }
  if (header.website && header.website.trim()) {
    const rawWeb = header.website.trim();
    const href = /^https?:\/\//i.test(rawWeb) ? rawWeb : `https://${rawWeb}`;
    const safe = sanitizeHref(href);
    if (safe) {
      items.push(
        `<a class="cv-conn-item" href="${escapeAttr(safe)}">${escapeHtml(buildDisplayUrl(safe))}</a>`,
      );
    }
  }

  let hasLinkedInInSocial = false;
  if (Array.isArray(header.social_networks)) {
    for (const sn of header.social_networks) {
      if (!sn || !sn.network || !sn.username) continue;
      if (sn.network.trim().toLowerCase() === 'linkedin') {
        hasLinkedInInSocial = true;
      }
      const built = buildSocialUrl(sn.network, sn.username);
      if (built) {
        items.push(
          `<a class="cv-conn-item" href="${escapeAttr(built.href)}">${escapeHtml(built.display)}</a>`,
        );
      }
    }
  }

  if (!hasLinkedInInSocial && header.linkedin && header.linkedin.trim()) {
    const built = buildSocialUrl('LinkedIn', header.linkedin);
    if (built) {
      items.push(
        `<a class="cv-conn-item" href="${escapeAttr(built.href)}">${escapeHtml(built.display)}</a>`,
      );
    }
  }

  if (items.length === 0) return '';
  return `<div class="cv-connections">${items.join('<span class="cv-conn-sep">|</span>')}</div>`;
}

/**
 * CSS faithfully matching 02_templates/cv_design.yaml:
 * - Page A4 (210mm x 297mm), margins 0.5in top, 0.48in bottom, 0.45in left/right
 * - Arial: body 8.9pt, name 21pt bold centered, headline 9pt, connections 8.6pt
 * - Section titles: bold 1.07em with full-width 0.5pt bottom rule
 * - Links: rgb(0, 51, 102), no underline
 * - Bullet: •, tight spacing, two-column headers with right-aligned date (5.1cm)
 */
const CV_PRINT_CSS = `
  @page {
    size: 210mm 297mm;
    margin: 0.5in 0.45in 0.48in 0.45in;
  }

  *, *::before, *::after {
    box-sizing: border-box;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }

  html, body {
    margin: 0;
    padding: 0;
    background: #ffffff;
    color: rgb(0, 0, 0);
    font-family: Arial, Helvetica, sans-serif;
    font-size: 8.9pt;
    line-height: 1.18;
    text-align: left;
  }

  a {
    color: rgb(0, 51, 102);
    text-decoration: none;
  }

  .cv-header {
    text-align: center;
    margin-bottom: 0.18cm;
  }

  .cv-name {
    margin: 0 0 0.12cm 0;
    padding: 0;
    font-family: Arial, Helvetica, sans-serif;
    font-size: 21pt;
    font-weight: 700;
    line-height: 1.08;
    color: rgb(0, 0, 0);
    letter-spacing: 0;
  }

  .cv-headline {
    margin: 0 0 0.1cm 0;
    padding: 0;
    font-family: Arial, Helvetica, sans-serif;
    font-size: 9pt;
    font-weight: 400;
    line-height: 1.2;
    color: rgb(40, 40, 40);
  }

  .cv-connections {
    font-family: Arial, Helvetica, sans-serif;
    font-size: 8.6pt;
    font-weight: 400;
    line-height: 1.2;
    color: rgb(0, 0, 0);
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    align-items: center;
    gap: 0.06cm 0.18cm;
  }

  .cv-connections a {
    color: rgb(0, 51, 102);
    text-decoration: none;
  }

  .cv-conn-sep {
    color: rgb(0, 0, 0);
    font-weight: 400;
    user-select: none;
  }

  .cv-section {
    margin-top: 0.2cm;
  }

  .cv-header + .cv-section {
    margin-top: 0;
  }

  .cv-section-title {
    margin: 0 0 0.1cm 0;
    padding: 0 0 0.04cm 0;
    font-family: Arial, Helvetica, sans-serif;
    font-size: 1.07em;
    font-weight: 700;
    line-height: 1.15;
    color: rgb(0, 0, 0);
    border-bottom: 0.5pt solid rgb(0, 0, 0);
    break-after: avoid;
    page-break-after: avoid;
  }

  .cv-entry {
    margin-bottom: 0.12cm;
    break-inside: avoid;
    page-break-inside: avoid;
  }

  .cv-entry:last-child {
    margin-bottom: 0;
  }

  .cv-entry-head {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    gap: 0.15cm;
  }

  .cv-entry-main {
    flex: 1 1 auto;
    min-width: 0;
  }

  .cv-entry-date {
    flex: 0 0 auto;
    max-width: 5.1cm;
    text-align: right;
    white-space: nowrap;
    font-weight: 400;
    color: rgb(0, 0, 0);
  }

  .cv-entry-summary {
    margin: 0.04cm 0 0 0;
    padding: 0;
  }

  .cv-text-entry {
    margin: 0 0 0.05cm 0;
    padding: 0;
  }

  .cv-text-entry:last-child {
    margin-bottom: 0;
  }

  .cv-highlights {
    margin: 0.05cm 0 0 0;
    padding: 0;
    list-style: none;
  }

  .cv-highlights li {
    position: relative;
    padding-left: 0.85em;
    margin-bottom: 0.045cm;
  }

  .cv-highlights li:last-child {
    margin-bottom: 0;
  }

  .cv-highlights li::before {
    content: "•";
    position: absolute;
    left: 0;
    top: 0;
    font-weight: 400;
  }

  code {
    font-family: Consolas, Menlo, monospace;
    font-size: 0.92em;
  }

  strong {
    font-weight: 700;
  }

  em {
    font-style: italic;
  }

  @media screen {
    body {
      max-width: 210mm;
      margin: 0 auto;
      padding: 0.5in 0.45in 0.48in 0.45in;
    }
  }
`;

/**
 * Renders structured CV JSON into a complete, self-contained A4 print-native HTML document.
 */
export function renderCvHtml(cv: TailoredCv | CvRenderInput): string {
  const input = cv as CvRenderInput;
  const language: 'en' | 'id' = input.language === 'id' ? 'id' : 'en';
  const labels = SECTION_LABELS[language];

  const header: CvHeaderInput = {
    name: input.header?.name ?? input.name ?? '',
    headline: input.header?.headline ?? input.headline ?? null,
    location: input.header?.location ?? input.location ?? null,
    email: input.header?.email ?? input.email ?? null,
    phone: input.header?.phone ?? input.phone ?? null,
    website: input.header?.website ?? input.website ?? null,
    linkedin: input.header?.linkedin ?? input.linkedin ?? null,
    social_networks: input.header?.social_networks ?? input.social_networks,
  };

  const titleName = input.pdf_title?.trim() || (header.name ? `${header.name} - CV` : 'CV');
  const sectionsHtml: string[] = [];

  if (input.sections && typeof input.sections === 'object' && Object.keys(input.sections).length > 0) {
    for (const [sectionTitle, sectionValue] of Object.entries(input.sections)) {
      if (typeof sectionValue === 'string') {
        sectionsHtml.push(renderSectionHtml(sectionTitle, renderSummarySection(sectionValue)));
      } else if (Array.isArray(sectionValue)) {
        sectionsHtml.push(renderSectionHtml(sectionTitle, renderGenericEntries(sectionValue, language)));
      }
    }
  } else {
    if (input.summary) {
      sectionsHtml.push(renderSectionHtml(labels.summary, renderSummarySection(input.summary)));
    }
    if (Array.isArray(input.education) && input.education.length > 0) {
      sectionsHtml.push(renderSectionHtml(labels.education, renderEducationSection(input.education, language)));
    }
    if (Array.isArray(input.experience) && input.experience.length > 0) {
      sectionsHtml.push(renderSectionHtml(labels.experience, renderExperienceSection(input.experience, language)));
    }
    if (Array.isArray(input.projects) && input.projects.length > 0) {
      sectionsHtml.push(renderSectionHtml(labels.projects, renderProjectsSection(input.projects, language)));
    }
    if (Array.isArray(input.leadership) && input.leadership.length > 0) {
      sectionsHtml.push(
        renderSectionHtml(labels.leadership, renderExperienceSection(input.leadership, language)),
      );
    }
    if (Array.isArray(input.skills) && input.skills.length > 0) {
      sectionsHtml.push(renderSectionHtml(labels.skills, renderOneLineSection(input.skills)));
    }
    if (Array.isArray(input.certifications) && input.certifications.length > 0) {
      sectionsHtml.push(
        renderSectionHtml(labels.certifications, renderGenericEntries(input.certifications, language)),
      );
    }
  }

  const headlineHtml = header.headline && header.headline.trim()
    ? `<p class="cv-headline">${renderInlineMarkdown(header.headline.trim())}</p>`
    : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>${escapeHtml(titleName)}</title>
  <style>${CV_PRINT_CSS}</style>
</head>
<body>
  <header class="cv-header">
    <h1 class="cv-name">${escapeHtml(header.name || '')}</h1>
    ${headlineHtml}
    ${renderConnections(header)}
  </header>
  <main class="cv-body">
    ${sectionsHtml.filter(Boolean).join('\n')}
  </main>
</body>
</html>`;
}
