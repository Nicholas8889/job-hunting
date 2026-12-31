import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WORKSPACE_ROOT } from '../db/database.js';
import type { DocType } from '../../shared/types.js';

export const APPLICATIONS_ROOT = path.join(WORKSPACE_ROOT, '01_applications');

function sanitizeSegment(input: string, fallback: string): string {
  const cleaned = input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  return cleaned || fallback;
}

export function buildApplicationSlug(
  companyName: string,
  roleTitle: string,
  shortId: string,
  date: Date = new Date()
): string {
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  const company = sanitizeSegment(companyName, 'company');
  const role = sanitizeSegment(roleTitle, 'role');
  return `${yyyy}-${mm}-${dd}_${company}_${role}_${shortId.slice(0, 6)}`;
}

export function getApplicationsRoot(): string {
  if (process.env.JOB_HUNTING_APPS_DIR) {
    return process.env.JOB_HUNTING_APPS_DIR;
  }
  if (process.env.VERCEL || process.env.K_SERVICE) {
    return path.join(os.tmpdir(), 'job-hunting-applications');
  }
  return APPLICATIONS_ROOT;
}

export function getApplicationDir(slug: string): string {
  const dir = path.join(getApplicationsRoot(), slug);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

export function saveSourceScreenshot(
  slug: string,
  filename: string,
  data: Buffer
): string {
  const sourceDir = path.join(getApplicationDir(slug), 'source');
  if (!fs.existsSync(sourceDir)) {
    fs.mkdirSync(sourceDir, { recursive: true });
  }
  const safeExt = path.extname(filename || '.png').toLowerCase() || '.png';
  const allowedExt = ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp'];
  const ext = allowedExt.includes(safeExt) ? safeExt : '.png';
  const baseName = sanitizeSegment(path.basename(filename, safeExt), 'screenshot');
  const fullPath = path.join(sourceDir, `${baseName}_${Date.now()}${ext}`);
  fs.writeFileSync(fullPath, data);
  return fullPath;
}

export function saveJsonArtifact(
  slug: string,
  filename: string,
  data: unknown
): string {
  const versionsDir = path.join(getApplicationDir(slug), 'versions');
  if (!fs.existsSync(versionsDir)) {
    fs.mkdirSync(versionsDir, { recursive: true });
  }
  const safeName = filename.replace(/[^a-zA-Z0-9._-]/g, '_');
  const fullPath = path.join(versionsDir, safeName);
  fs.writeFileSync(fullPath, JSON.stringify(data, null, 2), 'utf-8');
  return fullPath;
}

export function saveDocumentVersionSnapshot(
  slug: string,
  docType: DocType,
  versionNum: number,
  content: unknown
): string {
  return saveJsonArtifact(slug, `${docType}_v${versionNum}.json`, content);
}

export function getPdfOutputPath(
  slug: string,
  docType: 'cv' | 'portfolio',
  versionNum?: number,
  isFinal?: boolean
): string {
  const dir = getApplicationDir(slug);
  if (docType === 'cv') {
    if (isFinal || versionNum === undefined) {
      return path.join(dir, 'CV.pdf');
    }
    return path.join(dir, 'versions', `CV_v${versionNum}.pdf`);
  }
  if (isFinal || versionNum === undefined) {
    return path.join(dir, 'Portfolio.pdf');
  }
  return path.join(dir, 'versions', `Portfolio_v${versionNum}.pdf`);
}

export function getMasterPdfOutputPath(docType: 'cv' | 'portfolio'): string {
  const root = path.join(getApplicationsRoot(), '_master_exports');
  if (!fs.existsSync(root)) {
    fs.mkdirSync(root, { recursive: true });
  }
  return path.join(root, docType === 'cv' ? 'Master_CV.pdf' : 'Master_Portfolio.pdf');
}

export function parseDataUrl(dataUrl: string): { buffer: Buffer; ext: string } {
  const match = /^data:image\/([a-zA-Z0-9+]+);base64,(.+)$/.exec(dataUrl.trim());
  if (!match) {
    throw new Error('Invalid image data URL');
  }
  const subtype = match[1].toLowerCase();
  const extMap: Record<string, string> = {
    png: '.png',
    jpeg: '.jpg',
    jpg: '.jpg',
    webp: '.webp',
    gif: '.gif',
    bmp: '.bmp',
  };
  const ext = extMap[subtype] ?? '.png';
  return { buffer: Buffer.from(match[2], 'base64'), ext };
}
