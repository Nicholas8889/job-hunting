import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LocalNoSqlStore, type DocumentStore } from './store.js';
import { FirestoreStore } from './firestore-store.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
function resolveAppRoot(): string {
  const candidate = path.resolve(__dirname, '..', '..');
  if (path.basename(candidate) === 'dist-server') {
    return path.resolve(candidate, '..');
  }
  return candidate;
}

export const APP_ROOT = resolveAppRoot();
export const WORKSPACE_ROOT = path.resolve(APP_ROOT, '..');
export const DEFAULT_NOSQL_DIR = path.join(APP_ROOT, 'data', 'nosql');

export function resolveStorageDriver(explicit?: string): 'local' | 'firestore' {
  const driver = (explicit ?? process.env.STORAGE_DRIVER ?? 'local').trim().toLowerCase();
  return driver === 'firestore' ? 'firestore' : 'local';
}

/**
 * Creates the configured Firestore-compatible async NoSQL DocumentStore.
 * - Default locally: LocalNoSqlStore (`data/nosql/<collection>/<docId>.json`)
 * - Cloud / Firebase: FirestoreStore (`STORAGE_DRIVER=firestore`)
 */
export function openStore(options?: {
  driver?: 'local' | 'firestore';
  rootDir?: string;
  projectId?: string;
  appName?: string;
  collectionPrefix?: string;
}): DocumentStore {
  const driver = resolveStorageDriver(options?.driver);
  if (driver === 'firestore') {
    return new FirestoreStore({
      projectId: options?.projectId,
      appName: options?.appName,
      collectionPrefix: options?.collectionPrefix,
    });
  }
  const defaultLocalDir = process.env.VERCEL
    ? path.join(os.tmpdir(), 'job-hunting-nosql')
    : DEFAULT_NOSQL_DIR;
  const rootDir = options?.rootDir || process.env.JOB_HUNTING_DATA_DIR || defaultLocalDir;
  return new LocalNoSqlStore(rootDir);
}
