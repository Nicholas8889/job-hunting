import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { APP_ROOT, resolveStorageDriver } from '../db/database.js';

export const MAX_VERCEL_UPLOAD_BYTES = 4 * 1024 * 1024; // Leave headroom under Vercel Hobby 4.5 MB body limit
export const MAX_LOCAL_UPLOAD_BYTES = 10 * 1024 * 1024;

export function getMaxDirectUploadBytes(): number {
  return process.env.VERCEL ? MAX_VERCEL_UPLOAD_BYTES : MAX_LOCAL_UPLOAD_BYTES;
}

export interface StoredBlobRef {
  storage_key: string;
  sha256: string;
  size_bytes: number;
  mime_type: string;
  filename: string;
}

function sanitizeKey(key: string): string {
  const normalized = key.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!normalized || normalized.includes('..') || !/^[a-zA-Z0-9._\-/]+$/.test(normalized)) {
    throw new Error(`Invalid storage key: ${key}`);
  }
  return normalized;
}

function getLocalBlobsRoot(): string {
  if (process.env.JOB_HUNTING_DATA_DIR) {
    return path.resolve(path.dirname(process.env.JOB_HUNTING_DATA_DIR), 'blobs');
  }
  if (process.env.VERCEL) {
    return path.join(os.tmpdir(), 'job-hunting-blobs');
  }
  return path.join(APP_ROOT, 'data', 'blobs');
}

function resolveLocalBlobPath(storageKey: string): string {
  const safeKey = sanitizeKey(storageKey);
  const root = path.resolve(getLocalBlobsRoot());
  const full = path.resolve(root, safeKey);
  const rel = path.relative(root, full);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`Storage key escapes blob root: ${storageKey}`);
  }
  return full;
}

async function getFirebaseBucket() {
  const appMod = await import('firebase-admin/app');
  const storageMod = await import('firebase-admin/storage');
  const appName = 'job-hunting-mvp';
  const app = appMod.getApps().find((a) => a.name === appName) ?? appMod.getApp();
  const bucketName =
    process.env.FIREBASE_STORAGE_BUCKET?.trim() ||
    (process.env.FIREBASE_PROJECT_ID ? `${process.env.FIREBASE_PROJECT_ID}.firebasestorage.app` : undefined);
  return bucketName ? storageMod.getStorage(app).bucket(bucketName) : storageMod.getStorage(app).bucket();
}

export function sha256Hex(buffer: Buffer): string {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

export async function putBlob(params: {
  storageKey: string;
  buffer: Buffer;
  mimeType: string;
  filename: string;
}): Promise<StoredBlobRef> {
  const maxBytes = getMaxDirectUploadBytes();
  if (params.buffer.length === 0) {
    throw new Error('File kosong.');
  }
  if (params.buffer.length > maxBytes) {
    const mb = Math.round(maxBytes / (1024 * 1024));
    throw new Error(`Ukuran file melebihi batas ${mb} MB.`);
  }

  const safeKey = sanitizeKey(params.storageKey);
  const hash = sha256Hex(params.buffer);

  if (resolveStorageDriver() === 'firestore') {
    const bucket = await getFirebaseBucket();
    await bucket.file(safeKey).save(params.buffer, {
      resumable: false,
      contentType: params.mimeType,
      metadata: {
        metadata: {
          sha256: hash,
          filename: params.filename,
        },
      },
    });
  } else {
    const fullPath = resolveLocalBlobPath(safeKey);
    await fs.promises.mkdir(path.dirname(fullPath), { recursive: true });
    await fs.promises.writeFile(fullPath, params.buffer);
  }

  return {
    storage_key: safeKey,
    sha256: hash,
    size_bytes: params.buffer.length,
    mime_type: params.mimeType,
    filename: params.filename,
  };
}

export async function getBlobSignedReadUrl(
  storageKey: string,
  ttlMs = 5 * 60_000
): Promise<string> {
  const safeKey = sanitizeKey(storageKey);
  if (resolveStorageDriver() === 'firestore') {
    const bucket = await getFirebaseBucket();
    const [url] = await bucket.file(safeKey).getSignedUrl({
      version: 'v4',
      action: 'read',
      expires: Date.now() + ttlMs,
    });
    return url;
  }
  // Local fallback: Go bridge or tests can fetch via authenticated local route if needed
  return `local-blob://${safeKey}`;
}

export async function getBlobBuffer(storageKey: string): Promise<Buffer | null> {
  const safeKey = sanitizeKey(storageKey);
  if (resolveStorageDriver() === 'firestore') {
    const bucket = await getFirebaseBucket();
    const file = bucket.file(safeKey);
    const [exists] = await file.exists();
    if (!exists) return null;
    const [buf] = await file.download();
    return buf;
  }
  const fullPath = resolveLocalBlobPath(safeKey);
  try {
    return await fs.promises.readFile(fullPath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return null;
    throw err;
  }
}

export async function deleteBlob(storageKey: string | null | undefined): Promise<void> {
  if (!storageKey) return;
  try {
    const safeKey = sanitizeKey(storageKey);
    if (resolveStorageDriver() === 'firestore') {
      const bucket = await getFirebaseBucket();
      await bucket.file(safeKey).delete({ ignoreNotFound: true });
    } else {
      const fullPath = resolveLocalBlobPath(safeKey);
      await fs.promises.unlink(fullPath).catch(() => undefined);
    }
  } catch {
    // Best-effort cleanup
  }
}
