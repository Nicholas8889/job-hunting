import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { APP_ROOT, openStore, resolveStorageDriver } from '../db/database.js';
import { COLLECTIONS, type DocumentStore } from '../db/store.js';

export const MAX_VERCEL_UPLOAD_BYTES = 4 * 1024 * 1024; // Leave headroom under Vercel Hobby 4.5 MB body limit
export const MAX_LOCAL_UPLOAD_BYTES = 10 * 1024 * 1024;
export const MAX_FIRESTORE_BLOB_BYTES = 5 * 1024 * 1024; // Max 5 MB (~9 chunks of 600 KB) to protect 1 GiB free tier
export const FIRESTORE_CHUNK_BYTES = 600 * 1024; // 600 KB raw -> ~800 KB base64 (< 1 MiB Firestore doc limit)
export const BLOB_PATH_PREFIX = 'blob://';

export type BlobDriver = 'local' | 'firebase' | 'gdrive' | 'firestore';

let boundDocumentStore: DocumentStore | null = null;

export function setBlobDocumentStore(store: DocumentStore | null): void {
  boundDocumentStore = store;
}

function getBlobDocumentStore(): DocumentStore {
  if (!boundDocumentStore) {
    boundDocumentStore = openStore();
  }
  return boundDocumentStore;
}

export function resolveBlobDriver(): BlobDriver {
  const explicit = process.env.BLOB_DRIVER?.trim().toLowerCase();
  if (
    explicit === 'firestore' ||
    explicit === 'gdrive' ||
    explicit === 'firebase' ||
    explicit === 'local'
  ) {
    return explicit;
  }
  return resolveStorageDriver() === 'firestore' ? 'firebase' : 'local';
}

/**
 * Only opt uploads into remote blob storage when explicitly configured via BLOB_DRIVER
 * (`firestore`, `gdrive`, or `firebase`), so Firestore-only deployments without a Storage bucket
 * or Drive OAuth credentials do not break unexpectedly.
 */
export function shouldUseRemoteBlobStore(): boolean {
  const explicit = process.env.BLOB_DRIVER?.trim().toLowerCase();
  return explicit === 'firestore' || explicit === 'gdrive' || explicit === 'firebase';
}

export function isBlobPath(value: string | null | undefined): value is string {
  return typeof value === 'string' && value.startsWith(BLOB_PATH_PREFIX);
}

export function encodeBlobPath(storageKey: string): string {
  return `${BLOB_PATH_PREFIX}${sanitizeKey(storageKey)}`;
}

export function decodeBlobPath(value: string): string {
  if (!isBlobPath(value)) {
    throw new Error(`Not a blob path: ${value}`);
  }
  return sanitizeKey(value.slice(BLOB_PATH_PREFIX.length));
}

export function getMaxDirectUploadBytes(): number {
  if (resolveBlobDriver() === 'firestore') {
    return process.env.VERCEL
      ? Math.min(MAX_VERCEL_UPLOAD_BYTES, MAX_FIRESTORE_BLOB_BYTES)
      : MAX_FIRESTORE_BLOB_BYTES;
  }
  return process.env.VERCEL ? MAX_VERCEL_UPLOAD_BYTES : MAX_LOCAL_UPLOAD_BYTES;
}

export interface StoredBlobRef {
  storage_key: string;
  sha256: string;
  size_bytes: number;
  mime_type: string;
  filename: string;
}

export interface BlobWithMeta {
  buffer: Buffer;
  mimeType: string;
  filename: string;
}

const MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.pdf': 'application/pdf',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
};

export function inferMimeType(filename: string, fallback = 'application/octet-stream'): string {
  const ext = path.extname(filename || '').toLowerCase();
  return MIME_BY_EXT[ext] ?? fallback;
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
  if (process.env.VERCEL || process.env.K_SERVICE) {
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

/* --------------------------------------------------------------------------
 * Google Drive API v3 OAuth2 (`drive.file` scope, zero external dependencies)
 * -------------------------------------------------------------------------- */

const GDRIVE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GDRIVE_FILES_URL = 'https://www.googleapis.com/drive/v3/files';
const GDRIVE_UPLOAD_URL = 'https://www.googleapis.com/upload/drive/v3/files';
const DEFAULT_GDRIVE_FOLDER_NAME = 'job-hunting-storage';

let gdriveTokenCache: { accessToken: string; expiresAt: number } | null = null;
let gdriveFolderIdCache: string | null = null;
const gdriveFileIdCache = new Map<string, string>();

export function __resetGdriveCachesForTest(): void {
  gdriveTokenCache = null;
  gdriveFolderIdCache = null;
  gdriveFileIdCache.clear();
}

function getGdriveConfig() {
  const clientId = process.env.GOOGLE_DRIVE_CLIENT_ID?.trim() ?? '';
  const clientSecret = process.env.GOOGLE_DRIVE_CLIENT_SECRET?.trim() ?? '';
  const refreshToken = process.env.GOOGLE_DRIVE_REFRESH_TOKEN?.trim() ?? '';
  const missing: string[] = [];
  if (!clientId) missing.push('GOOGLE_DRIVE_CLIENT_ID');
  if (!clientSecret) missing.push('GOOGLE_DRIVE_CLIENT_SECRET');
  if (!refreshToken) missing.push('GOOGLE_DRIVE_REFRESH_TOKEN');
  if (missing.length > 0) {
    throw new Error(`Google Drive storage missing env var(s): ${missing.join(', ')}`);
  }
  return {
    clientId,
    clientSecret,
    refreshToken,
    folderId: process.env.GOOGLE_DRIVE_FOLDER_ID?.trim() || null,
    folderName: process.env.GOOGLE_DRIVE_FOLDER_NAME?.trim() || DEFAULT_GDRIVE_FOLDER_NAME,
  };
}

function escapeDriveQueryString(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

async function getGdriveAccessToken(): Promise<string> {
  const now = Date.now();
  if (gdriveTokenCache && now < gdriveTokenCache.expiresAt) {
    return gdriveTokenCache.accessToken;
  }

  const cfg = getGdriveConfig();
  const body = new URLSearchParams({
    client_id: cfg.clientId,
    client_secret: cfg.clientSecret,
    refresh_token: cfg.refreshToken,
    grant_type: 'refresh_token',
  });

  const res = await fetch(GDRIVE_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Google Drive OAuth token refresh failed (${res.status}): ${errText.slice(0, 300)}`);
  }
  const data = (await res.json()) as { access_token?: string; expires_in?: number };
  if (!data.access_token) {
    throw new Error('Google Drive OAuth response did not include access_token');
  }
  const expiresInMs = Math.max(60, Number(data.expires_in ?? 3600)) * 1000;
  gdriveTokenCache = {
    accessToken: data.access_token,
    expiresAt: now + expiresInMs - 60_000,
  };
  return data.access_token;
}

async function ensureGdriveFolderId(accessToken: string): Promise<string> {
  const cfg = getGdriveConfig();
  if (cfg.folderId) return cfg.folderId;
  if (gdriveFolderIdCache) return gdriveFolderIdCache;

  const q = `name = '${escapeDriveQueryString(cfg.folderName)}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`;
  const searchUrl = `${GDRIVE_FILES_URL}?q=${encodeURIComponent(q)}&fields=files(id,name)&pageSize=1&spaces=drive`;
  const searchRes = await fetch(searchUrl, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!searchRes.ok) {
    const errText = await searchRes.text().catch(() => '');
    throw new Error(`Google Drive folder lookup failed (${searchRes.status}): ${errText.slice(0, 300)}`);
  }
  const searchData = (await searchRes.json()) as { files?: Array<{ id?: string }> };
  const existingId = searchData.files?.[0]?.id;
  if (existingId) {
    gdriveFolderIdCache = existingId;
    return existingId;
  }

  const createRes = await fetch(`${GDRIVE_FILES_URL}?fields=id`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json; charset=utf-8',
    },
    body: JSON.stringify({
      name: cfg.folderName,
      mimeType: 'application/vnd.google-apps.folder',
    }),
  });
  if (!createRes.ok) {
    const errText = await createRes.text().catch(() => '');
    throw new Error(`Google Drive folder create failed (${createRes.status}): ${errText.slice(0, 300)}`);
  }
  const created = (await createRes.json()) as { id?: string };
  if (!created.id) {
    throw new Error('Google Drive folder create response did not include id');
  }
  gdriveFolderIdCache = created.id;
  return created.id;
}

async function findGdriveFileByKey(
  accessToken: string,
  safeKey: string,
  skipCache = false
): Promise<{ id: string; name?: string; mimeType?: string } | null> {
  if (!skipCache) {
    const cachedId = gdriveFileIdCache.get(safeKey);
    if (cachedId) {
      return { id: cachedId };
    }
  }

  const keyHash = sha256Hex(safeKey);
  const q = `appProperties has { key='jh_key_hash' and value='${keyHash}' } and trashed = false`;
  const url = `${GDRIVE_FILES_URL}?q=${encodeURIComponent(q)}&fields=files(id,name,mimeType)&pageSize=1&spaces=drive`;
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Google Drive file lookup failed (${res.status}): ${errText.slice(0, 300)}`);
  }
  const data = (await res.json()) as {
    files?: Array<{ id?: string; name?: string; mimeType?: string }>;
  };
  const file = data.files?.[0];
  if (!file?.id) {
    gdriveFileIdCache.delete(safeKey);
    return null;
  }
  gdriveFileIdCache.set(safeKey, file.id);
  return { id: file.id, name: file.name, mimeType: file.mimeType };
}

function buildMultipartRelatedBody(
  metadata: Record<string, unknown>,
  content: Buffer,
  mimeType: string
): { body: Buffer; contentType: string } {
  const boundary = `jh_${crypto.randomBytes(12).toString('hex')}`;
  const preamble = Buffer.from(
    `--${boundary}\r\n` +
      'Content-Type: application/json; charset=UTF-8\r\n\r\n' +
      `${JSON.stringify(metadata)}\r\n` +
      `--${boundary}\r\n` +
      `Content-Type: ${mimeType}\r\n\r\n`,
    'utf-8'
  );
  const epilogue = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf-8');
  return {
    body: Buffer.concat([preamble, content, epilogue]),
    contentType: `multipart/related; boundary=${boundary}`,
  };
}

async function putGdriveBlob(params: {
  safeKey: string;
  buffer: Buffer;
  mimeType: string;
  filename: string;
  sha256: string;
}): Promise<void> {
  const accessToken = await getGdriveAccessToken();
  const folderId = await ensureGdriveFolderId(accessToken);
  const existing = await findGdriveFileByKey(accessToken, params.safeKey);
  const keyHash = sha256Hex(params.safeKey);

  const safeDisplayName = path.basename(params.filename || params.safeKey).replace(/[/\\]/g, '_');
  const metadata: Record<string, unknown> = {
    name: safeDisplayName,
    description: params.safeKey,
    mimeType: params.mimeType,
    appProperties: {
      jh_key_hash: keyHash,
      jh_sha256: params.sha256,
    },
    ...(existing ? {} : { parents: [folderId] }),
  };

  const { body, contentType } = buildMultipartRelatedBody(metadata, params.buffer, params.mimeType);
  const uploadUrl = existing
    ? `${GDRIVE_UPLOAD_URL}/${encodeURIComponent(existing.id)}?uploadType=multipart&fields=id`
    : `${GDRIVE_UPLOAD_URL}?uploadType=multipart&fields=id`;

  let res = await fetch(uploadUrl, {
    method: existing ? 'PATCH' : 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': contentType,
    },
    body: new Uint8Array(body),
  });

  // If cached file ID was deleted externally in Drive, recreate cleanly once
  if (existing && res.status === 404) {
    gdriveFileIdCache.delete(params.safeKey);
    const createMeta = { ...metadata, parents: [folderId] };
    const createMultipart = buildMultipartRelatedBody(createMeta, params.buffer, params.mimeType);
    res = await fetch(`${GDRIVE_UPLOAD_URL}?uploadType=multipart&fields=id`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': createMultipart.contentType,
      },
      body: new Uint8Array(createMultipart.body),
    });
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Google Drive upload failed (${res.status}): ${errText.slice(0, 300)}`);
  }
  const uploaded = (await res.json()) as { id?: string };
  if (uploaded.id) {
    gdriveFileIdCache.set(params.safeKey, uploaded.id);
  }
}

async function getGdriveBlobWithMeta(safeKey: string): Promise<BlobWithMeta | null> {
  const accessToken = await getGdriveAccessToken();
  let file = await findGdriveFileByKey(accessToken, safeKey);
  if (!file) return null;

  let metaName = file.name;
  let metaMime = file.mimeType;

  // Fetch metadata when we only had a cached ID
  if (!metaMime || !metaName) {
    const metaRes = await fetch(
      `${GDRIVE_FILES_URL}/${encodeURIComponent(file.id)}?fields=id,name,mimeType,trashed`,
      { headers: { Authorization: `Bearer ${accessToken}` } }
    );
    if (metaRes.status === 404) {
      gdriveFileIdCache.delete(safeKey);
      file = await findGdriveFileByKey(accessToken, safeKey, true);
      if (!file) return null;
      metaName = file.name;
      metaMime = file.mimeType;
    } else if (metaRes.ok) {
      const meta = (await metaRes.json()) as { name?: string; mimeType?: string; trashed?: boolean };
      if (meta.trashed) {
        gdriveFileIdCache.delete(safeKey);
        return null;
      }
      metaName = meta.name;
      metaMime = meta.mimeType;
    }
  }

  const dlRes = await fetch(`${GDRIVE_FILES_URL}/${encodeURIComponent(file.id)}?alt=media`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (dlRes.status === 404) {
    gdriveFileIdCache.delete(safeKey);
    return null;
  }
  if (!dlRes.ok) {
    const errText = await dlRes.text().catch(() => '');
    throw new Error(`Google Drive download failed (${dlRes.status}): ${errText.slice(0, 300)}`);
  }
  const buffer = Buffer.from(await dlRes.arrayBuffer());
  const filename = metaName || path.basename(safeKey);
  const mimeType = metaMime || dlRes.headers.get('content-type') || inferMimeType(filename);
  return { buffer, mimeType, filename };
}

async function deleteGdriveBlob(safeKey: string): Promise<void> {
  const accessToken = await getGdriveAccessToken();
  const file = await findGdriveFileByKey(accessToken, safeKey);
  if (!file) return;
  const res = await fetch(`${GDRIVE_FILES_URL}/${encodeURIComponent(file.id)}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok && res.status !== 404) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Google Drive delete failed (${res.status}): ${errText.slice(0, 300)}`);
  }
  gdriveFileIdCache.delete(safeKey);
}

/* --------------------------------------------------------------------------
 * Firestore Chunked Blob Storage (600 KB raw -> ~800 KB base64 per doc)
 * -------------------------------------------------------------------------- */

interface FirestoreBlobMetaDoc {
  id: string;
  storage_key: string;
  filename: string;
  mime_type: string;
  sha256: string;
  size_bytes: number;
  chunk_count: number;
  updated_at: string;
}

interface FirestoreBlobChunkDoc {
  id: string;
  blob_id: string;
  chunk_index: number;
  data_b64: string;
}

function chunkDocId(blobId: string, index: number): string {
  return `${blobId}_${index}`;
}

async function putFirestoreBlob(params: {
  safeKey: string;
  buffer: Buffer;
  mimeType: string;
  filename: string;
  sha256: string;
}): Promise<void> {
  const store = getBlobDocumentStore();
  const blobId = sha256Hex(params.safeKey);
  const existing = await store.getDoc<FirestoreBlobMetaDoc>(COLLECTIONS.blobMeta, blobId);
  const chunkCount = Math.ceil(params.buffer.length / FIRESTORE_CHUNK_BYTES);

  const writes: Array<Promise<void>> = [];
  for (let i = 0; i < chunkCount; i++) {
    const start = i * FIRESTORE_CHUNK_BYTES;
    const end = Math.min(start + FIRESTORE_CHUNK_BYTES, params.buffer.length);
    const slice = params.buffer.subarray(start, end);
    const id = chunkDocId(blobId, i);
    writes.push(
      store.setDoc<FirestoreBlobChunkDoc>(COLLECTIONS.blobChunks, id, {
        id,
        blob_id: blobId,
        chunk_index: i,
        data_b64: slice.toString('base64'),
      })
    );
  }
  await Promise.all(writes);

  const metaDoc: FirestoreBlobMetaDoc = {
    id: blobId,
    storage_key: params.safeKey,
    filename: path.basename(params.filename || params.safeKey),
    mime_type: params.mimeType,
    sha256: params.sha256,
    size_bytes: params.buffer.length,
    chunk_count: chunkCount,
    updated_at: new Date().toISOString(),
  };
  await store.setDoc<FirestoreBlobMetaDoc>(COLLECTIONS.blobMeta, blobId, metaDoc);

  // Clean up any trailing stale chunks if overwriting with a smaller file
  if (existing && existing.chunk_count > chunkCount) {
    const deletes: Array<Promise<boolean>> = [];
    for (let i = chunkCount; i < existing.chunk_count; i++) {
      deletes.push(store.deleteDoc(COLLECTIONS.blobChunks, chunkDocId(blobId, i)));
    }
    await Promise.all(deletes);
  }
}

async function getFirestoreBlobWithMeta(safeKey: string): Promise<BlobWithMeta | null> {
  const store = getBlobDocumentStore();
  const blobId = sha256Hex(safeKey);
  const meta = await store.getDoc<FirestoreBlobMetaDoc>(COLLECTIONS.blobMeta, blobId);
  if (!meta || meta.chunk_count <= 0) return null;

  const chunks = await Promise.all(
    Array.from({ length: meta.chunk_count }, (_, i) =>
      store.getDoc<FirestoreBlobChunkDoc>(COLLECTIONS.blobChunks, chunkDocId(blobId, i))
    )
  );
  if (chunks.some((c) => !c || typeof c.data_b64 !== 'string')) {
    return null;
  }
  const buffers = chunks.map((c) => Buffer.from(c!.data_b64, 'base64'));
  return {
    buffer: Buffer.concat(buffers),
    mimeType: meta.mime_type || inferMimeType(meta.filename),
    filename: meta.filename || path.basename(safeKey),
  };
}

async function deleteFirestoreBlob(safeKey: string): Promise<void> {
  const store = getBlobDocumentStore();
  const blobId = sha256Hex(safeKey);
  const meta = await store.getDoc<FirestoreBlobMetaDoc>(COLLECTIONS.blobMeta, blobId);
  if (meta && meta.chunk_count > 0) {
    await Promise.all(
      Array.from({ length: meta.chunk_count }, (_, i) =>
        store.deleteDoc(COLLECTIONS.blobChunks, chunkDocId(blobId, i))
      )
    );
  }
  await store.deleteDoc(COLLECTIONS.blobMeta, blobId);
}

/* --------------------------------------------------------------------------
 * Public Driver-Agnostic Blob API
 * -------------------------------------------------------------------------- */

export function sha256Hex(buffer: Buffer | string): string {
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
  const driver = resolveBlobDriver();

  if (driver === 'firestore') {
    await putFirestoreBlob({
      safeKey,
      buffer: params.buffer,
      mimeType: params.mimeType,
      filename: params.filename,
      sha256: hash,
    });
  } else if (driver === 'gdrive') {
    await putGdriveBlob({
      safeKey,
      buffer: params.buffer,
      mimeType: params.mimeType,
      filename: params.filename,
      sha256: hash,
    });
  } else if (driver === 'firebase') {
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
  const driver = resolveBlobDriver();
  if (driver === 'firebase') {
    const bucket = await getFirebaseBucket();
    const [url] = await bucket.file(safeKey).getSignedUrl({
      version: 'v4',
      action: 'read',
      expires: Date.now() + ttlMs,
    });
    return url;
  }
  if (driver === 'firestore') {
    // Go bridge downloads Firestore chunked assets via the authenticated backend proxy route.
    return `firestore-blob://${safeKey}`;
  }
  if (driver === 'gdrive') {
    // Go bridge downloads Google Drive assets via the authenticated backend proxy route.
    return `gdrive-blob://${safeKey}`;
  }
  // Local fallback: Go bridge or tests can fetch via authenticated local route if needed
  return `local-blob://${safeKey}`;
}

export async function getBlobWithMeta(storageKey: string): Promise<BlobWithMeta | null> {
  const safeKey = sanitizeKey(storageKey);
  const driver = resolveBlobDriver();
  if (driver === 'firestore') {
    return getFirestoreBlobWithMeta(safeKey);
  }
  if (driver === 'gdrive') {
    return getGdriveBlobWithMeta(safeKey);
  }
  if (driver === 'firebase') {
    const bucket = await getFirebaseBucket();
    const file = bucket.file(safeKey);
    const [exists] = await file.exists();
    if (!exists) return null;
    const [[buf], [meta]] = await Promise.all([file.download(), file.getMetadata()]);
    const filename =
      (meta?.metadata && typeof meta.metadata.filename === 'string' && meta.metadata.filename) ||
      path.basename(safeKey);
    const mimeType = (typeof meta?.contentType === 'string' && meta.contentType) || inferMimeType(filename);
    return { buffer: buf, mimeType, filename };
  }
  const fullPath = resolveLocalBlobPath(safeKey);
  try {
    const buffer = await fs.promises.readFile(fullPath);
    const filename = path.basename(safeKey);
    return { buffer, mimeType: inferMimeType(filename), filename };
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return null;
    throw err;
  }
}

export async function getBlobBuffer(storageKey: string): Promise<Buffer | null> {
  const res = await getBlobWithMeta(storageKey);
  return res?.buffer ?? null;
}

export async function deleteBlob(storageKey: string | null | undefined): Promise<void> {
  if (!storageKey) return;
  try {
    const safeKey = isBlobPath(storageKey) ? decodeBlobPath(storageKey) : sanitizeKey(storageKey);
    const driver = resolveBlobDriver();
    if (driver === 'firestore') {
      await deleteFirestoreBlob(safeKey);
    } else if (driver === 'gdrive') {
      await deleteGdriveBlob(safeKey);
    } else if (driver === 'firebase') {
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
