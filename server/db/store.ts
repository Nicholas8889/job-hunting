import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const COLLECTIONS = {
  users: 'users',
  sessions: 'sessions',
  loginRateLimits: 'login_rate_limits',
  settings: 'settings',
  masterDocuments: 'master_documents',
  applications: 'applications',
  documentVersions: 'document_versions',
  iterateRuns: 'iterate_runs',
  feedbackItems: 'feedback_items',
  contacts: 'contacts',
  followUpDrafts: 'follow_up_drafts',
  scheduledEmails: 'scheduled_emails',
  activityLogs: 'activity_logs',
  agentPairCodes: 'agent_pair_codes',
  agentDevices: 'agent_devices',
  agentJobs: 'agent_jobs',
  blobMeta: 'blob_meta',
  blobChunks: 'blob_chunks',
} as const;

export type CollectionName = (typeof COLLECTIONS)[keyof typeof COLLECTIONS] | string;

export interface StoreDocument<T = Record<string, unknown>> {
  id: string;
  data: T;
}

export type QueryOp = '==' | '!=' | '<' | '<=' | '>' | '>=' | 'in';

export interface QueryFilter {
  field: string;
  op: QueryOp;
  value: unknown;
}

export interface QueryOptions {
  filters?: QueryFilter[];
  orderBy?: { field: string; direction?: 'asc' | 'desc' };
  limit?: number;
}

export interface TransactionContext {
  getDoc<T = Record<string, unknown>>(collection: CollectionName, id: string): Promise<T | null>;
  setDoc<T = Record<string, unknown>>(collection: CollectionName, id: string, data: T): Promise<void>;
  updateDoc<T = Record<string, unknown>>(
    collection: CollectionName,
    id: string,
    patch: Partial<T>
  ): Promise<void>;
  deleteDoc(collection: CollectionName, id: string): Promise<void>;
}

/**
 * Firestore-compatible async NoSQL document store interface.
 * Implemented by LocalNoSqlStore (JSON files on disk) and FirestoreStore (firebase-admin).
 */
export interface DocumentStore {
  readonly driver: 'local' | 'firestore';
  getDoc<T = Record<string, unknown>>(collection: CollectionName, id: string): Promise<T | null>;
  setDoc<T = Record<string, unknown>>(collection: CollectionName, id: string, data: T): Promise<void>;
  updateDoc<T = Record<string, unknown>>(
    collection: CollectionName,
    id: string,
    patch: Partial<T>
  ): Promise<void>;
  deleteDoc(collection: CollectionName, id: string): Promise<boolean>;
  listCollection<T = Record<string, unknown>>(collection: CollectionName): Promise<StoreDocument<T>[]>;
  queryCollection?<T = Record<string, unknown>>(
    collection: CollectionName,
    options: QueryOptions
  ): Promise<StoreDocument<T>[]>;
  runTransaction?<T>(fn: (tx: TransactionContext) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

function sanitizeKey(input: string): string {
  const cleaned = input.replace(/[^a-zA-Z0-9._-]/g, '_');
  if (!cleaned || cleaned === '.' || cleaned === '..' || cleaned.includes('..')) {
    throw new Error(`Invalid NoSQL key segment: ${input}`);
  }
  return cleaned;
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

async function renameWithRetry(tmpPath: string, targetPath: string): Promise<void> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      await fs.promises.rename(tmpPath, targetPath);
      return;
    } catch (err) {
      lastErr = err;
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES') {
        throw err;
      }
      await new Promise((resolve) => setTimeout(resolve, 15 * (attempt + 1)));
    }
  }
  // Fallback copy + unlink if antivirus/indexer holds rename lock on Windows
  try {
    await fs.promises.copyFile(tmpPath, targetPath);
    await fs.promises.unlink(tmpPath).catch(() => undefined);
  } catch {
    throw lastErr;
  }
}

/**
 * Local Firestore-shaped JSON document store (zero SQLite / zero native addons).
 * Layout: <rootDir>/<collection>/<docId>.json
 * Uses atomic temp-file + rename writes and per-key serialization for safety.
 */
export class LocalNoSqlStore implements DocumentStore {
  readonly driver = 'local' as const;
  private readonly writeLocks = new Map<string, Promise<void>>();

  constructor(public readonly rootDir: string) {
    fs.mkdirSync(this.rootDir, { recursive: true });
  }

  private collectionDir(collection: CollectionName): string {
    const safeCol = sanitizeKey(collection);
    const dir = path.resolve(this.rootDir, safeCol);
    if (!dir.startsWith(path.resolve(this.rootDir) + path.sep)) {
      throw new Error(`Collection path escapes store root: ${collection}`);
    }
    return dir;
  }

  private docPath(collection: CollectionName, id: string): string {
    const colDir = this.collectionDir(collection);
    const safeId = sanitizeKey(id);
    const filePath = path.resolve(colDir, `${safeId}.json`);
    if (!filePath.startsWith(colDir + path.sep)) {
      throw new Error(`Document path escapes collection root: ${collection}/${id}`);
    }
    return filePath;
  }

  private async withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.writeLocks.get(key) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chain = prev.catch(() => undefined).then(() => gate);
    this.writeLocks.set(key, chain);

    await prev.catch(() => undefined);
    try {
      return await fn();
    } finally {
      release();
      if (this.writeLocks.get(key) === chain) {
        this.writeLocks.delete(key);
      }
    }
  }

  async getDoc<T = Record<string, unknown>>(collection: CollectionName, id: string): Promise<T | null> {
    const filePath = this.docPath(collection, id);
    try {
      const raw = await fs.promises.readFile(filePath, 'utf-8');
      return JSON.parse(raw) as T;
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
        return null;
      }
      throw err;
    }
  }

  async setDoc<T = Record<string, unknown>>(collection: CollectionName, id: string, data: T): Promise<void> {
    const lockKey = `${collection}/${id}`;
    await this.withLock(lockKey, async () => {
      const colDir = this.collectionDir(collection);
      await fs.promises.mkdir(colDir, { recursive: true });
      const filePath = this.docPath(collection, id);
      const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
      const payload = JSON.stringify(cloneJson(data), null, 2);
      await fs.promises.writeFile(tmpPath, payload, 'utf-8');
      await renameWithRetry(tmpPath, filePath);
    });
  }

  async updateDoc<T = Record<string, unknown>>(
    collection: CollectionName,
    id: string,
    patch: Partial<T>
  ): Promise<void> {
    const lockKey = `${collection}/${id}`;
    await this.withLock(lockKey, async () => {
      const filePath = this.docPath(collection, id);
      let current: Record<string, unknown> | null = null;
      try {
        const raw = await fs.promises.readFile(filePath, 'utf-8');
        current = JSON.parse(raw) as Record<string, unknown>;
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
          throw err;
        }
      }
      if (!current) {
        throw new Error(`Document not found: ${collection}/${id}`);
      }
      const next = {
        ...current,
        ...cloneJson(patch),
      };
      const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
      await fs.promises.writeFile(tmpPath, JSON.stringify(next, null, 2), 'utf-8');
      await renameWithRetry(tmpPath, filePath);
    });
  }

  async deleteDoc(collection: CollectionName, id: string): Promise<boolean> {
    const lockKey = `${collection}/${id}`;
    return this.withLock(lockKey, async () => {
      const filePath = this.docPath(collection, id);
      try {
        await fs.promises.unlink(filePath);
        return true;
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
          return false;
        }
        throw err;
      }
    });
  }

  async listCollection<T = Record<string, unknown>>(collection: CollectionName): Promise<StoreDocument<T>[]> {
    const colDir = this.collectionDir(collection);
    let entries: string[];
    try {
      entries = await fs.promises.readdir(colDir);
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
        return [];
      }
      throw err;
    }

    const docs: StoreDocument<T>[] = [];
    for (const entry of entries) {
      if (!entry.endsWith('.json')) continue;
      const id = entry.slice(0, -5);
      const filePath = path.join(colDir, entry);
      try {
        const raw = await fs.promises.readFile(filePath, 'utf-8');
        docs.push({ id, data: JSON.parse(raw) as T });
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
          throw err;
        }
      }
    }
    return docs;
  }

  async close(): Promise<void> {
    // Wait for any in-flight atomic writes to drain cleanly
    await Promise.allSettled(Array.from(this.writeLocks.values()));
  }

  private matchFilter(data: Record<string, unknown>, filter: QueryFilter): boolean {
    const val = data[filter.field];
    switch (filter.op) {
      case '==':
        return val === filter.value;
      case '!=':
        return val !== filter.value;
      case '<':
        return typeof val === 'string' && typeof filter.value === 'string'
          ? val < filter.value
          : Number(val) < Number(filter.value);
      case '<=':
        return typeof val === 'string' && typeof filter.value === 'string'
          ? val <= filter.value
          : Number(val) <= Number(filter.value);
      case '>':
        return typeof val === 'string' && typeof filter.value === 'string'
          ? val > filter.value
          : Number(val) > Number(filter.value);
      case '>=':
        return typeof val === 'string' && typeof filter.value === 'string'
          ? val >= filter.value
          : Number(val) >= Number(filter.value);
      case 'in':
        return Array.isArray(filter.value) && filter.value.includes(val);
      default:
        return false;
    }
  }

  async queryCollection<T = Record<string, unknown>>(
    collection: CollectionName,
    options: QueryOptions
  ): Promise<StoreDocument<T>[]> {
    let docs = await this.listCollection<T>(collection);
    if (options.filters && options.filters.length > 0) {
      docs = docs.filter((doc) =>
        options.filters!.every((f) => this.matchFilter(doc.data as Record<string, unknown>, f))
      );
    }
    if (options.orderBy) {
      const { field, direction = 'asc' } = options.orderBy;
      const mult = direction === 'desc' ? -1 : 1;
      docs.sort((a, b) => {
        const av = (a.data as Record<string, unknown>)[field];
        const bv = (b.data as Record<string, unknown>)[field];
        if (av === bv) return 0;
        if (av === undefined || av === null) return 1;
        if (bv === undefined || bv === null) return -1;
        if (typeof av === 'string' && typeof bv === 'string') return av.localeCompare(bv) * mult;
        return (Number(av) - Number(bv)) * mult;
      });
    }
    if (options.limit && options.limit > 0) {
      docs = docs.slice(0, options.limit);
    }
    return docs;
  }

  async runTransaction<T>(fn: (tx: TransactionContext) => Promise<T>): Promise<T> {
    return this.withLock('__tx__', async () => {
      const self = this;
      const tx: TransactionContext = {
        getDoc: (col, id) => self.getDoc(col, id),
        setDoc: (col, id, data) => self.setDoc(col, id, data),
        updateDoc: (col, id, patch) => self.updateDoc(col, id, patch),
        deleteDoc: async (col, id) => {
          await self.deleteDoc(col, id);
        },
      };
      return fn(tx);
    });
  }
}
