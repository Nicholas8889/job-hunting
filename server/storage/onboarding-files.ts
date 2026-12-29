import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { APP_ROOT } from '../db/database.js';

export const MAX_ONBOARDING_FILE_BYTES = 10 * 1024 * 1024;

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);

export function getOnboardingFilesRoot(): string {
  if (process.env.JOB_HUNTING_DATA_DIR) {
    return path.join(path.dirname(path.resolve(process.env.JOB_HUNTING_DATA_DIR)), 'onboarding');
  }
  if (process.env.VERCEL || process.env.K_SERVICE) {
    return path.join(os.tmpdir(), 'job-hunting-onboarding');
  }
  return path.join(APP_ROOT, 'data', 'onboarding');
}

export function isOnboardingImageExt(ext: string): boolean {
  const normalized = ext.startsWith('.') ? ext.toLowerCase() : `.${ext.toLowerCase()}`;
  return IMAGE_EXTENSIONS.has(normalized);
}

function sanitizeFilenameBase(rawBase: string): string {
  const cleaned = rawBase
    .normalize('NFKD')
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/\.{2,}/g, '.')
    .replace(/^[-._]+|[-._]+$/g, '')
    .slice(0, 64);
  return cleaned || 'source';
}

function sanitizeExtension(rawExt: string): string {
  const cleaned = rawExt.toLowerCase().replace(/[^a-z0-9.]/g, '');
  if (!cleaned || !cleaned.startsWith('.') || cleaned.length > 10) {
    return '';
  }
  return cleaned;
}

function assertContainedInRoot(rootDir: string, targetPath: string): string {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(targetPath);
  const relative = path.relative(resolvedRoot, resolvedTarget);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error('Path file onboarding berada di luar direktori penyimpanan yang diizinkan.');
  }
  return resolvedTarget;
}

export function saveOnboardingFile(params: {
  originalName: string;
  buffer: Buffer;
}): { filePath: string; safeName: string } {
  if (!Buffer.isBuffer(params.buffer) || params.buffer.length === 0) {
    throw new Error('File yang diunggah kosong.');
  }
  if (params.buffer.length > MAX_ONBOARDING_FILE_BYTES) {
    throw new Error('Ukuran file melebihi batas maksimum 10 MB.');
  }

  const rootDir = getOnboardingFilesRoot();
  fs.mkdirSync(rootDir, { recursive: true });

  const baseNameInput = path.basename(params.originalName || 'source');
  const rawExt = path.extname(baseNameInput);
  const ext = sanitizeExtension(rawExt);
  const rawBase = rawExt ? baseNameInput.slice(0, -rawExt.length) : baseNameInput;
  const sanitizedBase = sanitizeFilenameBase(rawBase);
  const safeName = `${Date.now()}_${randomUUID().slice(0, 8)}_${sanitizedBase}${ext}`;
  const fullPath = assertContainedInRoot(rootDir, path.join(rootDir, safeName));

  fs.writeFileSync(fullPath, params.buffer);
  return { filePath: fullPath, safeName };
}

export function deleteOnboardingFile(filePath: string | null | undefined): void {
  if (!filePath || !filePath.trim()) {
    return;
  }
  try {
    const resolvedRoot = path.resolve(getOnboardingFilesRoot());
    const resolvedTarget = path.resolve(filePath);
    const relative = path.relative(resolvedRoot, resolvedTarget);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
      return;
    }
    if (fs.existsSync(resolvedTarget)) {
      fs.unlinkSync(resolvedTarget);
    }
  } catch {
    // Best-effort cleanup
  }
}
