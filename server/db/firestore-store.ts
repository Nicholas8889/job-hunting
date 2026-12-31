import type { CollectionName, DocumentStore, StoreDocument } from './store.js';

type FirestoreDb = import('firebase-admin/firestore').Firestore;

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export function sanitizeCollectionPrefix(prefix?: string): string {
  const trimmed = (prefix ?? '').trim();
  if (!trimmed) return '';
  if (trimmed.includes('/') || trimmed.includes('\\') || trimmed.includes('..')) {
    throw new Error(`Invalid FIRESTORE_COLLECTION_PREFIX (must not contain slashes or '..'): ${trimmed}`);
  }
  if (!/^[a-zA-Z0-9_-]+$/.test(trimmed)) {
    throw new Error(
      `Invalid FIRESTORE_COLLECTION_PREFIX (allowed chars: letters, digits, '_', '-'): ${trimmed}`
    );
  }
  return trimmed;
}

/**
 * Pure helper resolving the actual Cloud Firestore collection name with an optional prefix
 * (e.g., `resolveFirestoreCollectionName('applications', 'jh_') === 'jh_applications'`).
 */
export function resolveFirestoreCollectionName(collection: string, prefix?: string): string {
  const col = collection.trim();
  if (!col || col.includes('/') || col.includes('\\') || col.includes('..')) {
    throw new Error(`Invalid Firestore collection name: ${collection}`);
  }
  const safePrefix = sanitizeCollectionPrefix(prefix);
  return `${safePrefix}${col}`;
}

export function parseServiceAccountJson(raw: string): import('firebase-admin/app').ServiceAccount {
  const trimmed = raw.trim();
  const jsonStr = trimmed.startsWith('{')
    ? trimmed
    : Buffer.from(trimmed.replace(/\s+/g, ''), 'base64').toString('utf-8').trim();
  return JSON.parse(jsonStr) as import('firebase-admin/app').ServiceAccount;
}

/**
 * Cloud Firestore driver backed by `firebase-admin`.
 * Activated lazily ONLY when STORAGE_DRIVER=firestore.
 *
 * Supported env vars:
 * - FIREBASE_SERVICE_ACCOUNT_JSON: raw JSON or base64-encoded service account key
 * - GOOGLE_APPLICATION_CREDENTIALS: path to service account JSON file (standard ADC)
 * - FIREBASE_PROJECT_ID: optional explicit project ID (e.g., kane-d003c)
 * - FIRESTORE_COLLECTION_PREFIX: optional collection prefix for multi-app isolation (e.g., jh_)
 * - FIRESTORE_EMULATOR_HOST: optional emulator host:port for local Firestore testing
 */
export class FirestoreStore implements DocumentStore {
  readonly driver = 'firestore' as const;
  readonly collectionPrefix: string;
  private dbPromise: Promise<FirestoreDb> | null = null;

  constructor(
    private readonly options?: {
      appName?: string;
      projectId?: string;
      databaseId?: string;
      collectionPrefix?: string;
    }
  ) {
    const rawPrefix =
      options?.collectionPrefix !== undefined
        ? options.collectionPrefix
        : process.env.FIRESTORE_COLLECTION_PREFIX ?? '';
    this.collectionPrefix = sanitizeCollectionPrefix(rawPrefix);
  }

  private colName(collection: CollectionName): string {
    return resolveFirestoreCollectionName(collection, this.collectionPrefix);
  }

  private async getDb(): Promise<FirestoreDb> {
    if (!this.dbPromise) {
      this.dbPromise = this.initFirestore();
    }
    return this.dbPromise;
  }

  private async initFirestore(): Promise<FirestoreDb> {
    const appMod = await import('firebase-admin/app');
    const fsMod = await import('firebase-admin/firestore');

    const appName = this.options?.appName ?? 'job-hunting-mvp';
    const existing = appMod.getApps().find((a) => a.name === appName);
    let app = existing;

    if (!app) {
      const projectId =
        this.options?.projectId ||
        process.env.FIREBASE_PROJECT_ID ||
        process.env.GCLOUD_PROJECT ||
        undefined;

      const rawSa = process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim();
      if (rawSa) {
        const serviceAccount = parseServiceAccountJson(rawSa);
        app = appMod.initializeApp(
          {
            credential: appMod.cert(serviceAccount),
            ...(projectId ? { projectId } : {}),
          },
          appName
        );
      } else if (process.env.FIRESTORE_EMULATOR_HOST) {
        app = appMod.initializeApp(
          {
            projectId: projectId || 'demo-job-hunting',
          },
          appName
        );
      } else {
        app = appMod.initializeApp(
          {
            credential: appMod.applicationDefault(),
            ...(projectId ? { projectId } : {}),
          },
          appName
        );
      }
    }

    const databaseId = (
      this.options?.databaseId ??
      process.env.FIRESTORE_DATABASE_ID ??
      ''
    ).trim();
    const db =
      databaseId && databaseId !== '(default)'
        ? fsMod.getFirestore(app, databaseId)
        : fsMod.getFirestore(app);
    try {
      db.settings({ ignoreUndefinedProperties: true });
    } catch {
      // settings() may throw if Firestore was already initialized in this process
    }
    return db;
  }

  async getDoc<T = Record<string, unknown>>(collection: CollectionName, id: string): Promise<T | null> {
    const db = await this.getDb();
    const snap = await db.collection(this.colName(collection)).doc(id).get();
    if (!snap.exists) return null;
    return snap.data() as T;
  }

  async setDoc<T = Record<string, unknown>>(collection: CollectionName, id: string, data: T): Promise<void> {
    const db = await this.getDb();
    await db
      .collection(this.colName(collection))
      .doc(id)
      .set(cloneJson(data) as Record<string, unknown>);
  }

  async updateDoc<T = Record<string, unknown>>(
    collection: CollectionName,
    id: string,
    patch: Partial<T>
  ): Promise<void> {
    const db = await this.getDb();
    await db
      .collection(this.colName(collection))
      .doc(id)
      .update(cloneJson(patch) as Record<string, unknown>);
  }

  async deleteDoc(collection: CollectionName, id: string): Promise<boolean> {
    const db = await this.getDb();
    const ref = db.collection(this.colName(collection)).doc(id);
    const snap = await ref.get();
    if (!snap.exists) return false;
    await ref.delete();
    return true;
  }

  async listCollection<T = Record<string, unknown>>(collection: CollectionName): Promise<StoreDocument<T>[]> {
    const db = await this.getDb();
    const snap = await db.collection(this.colName(collection)).get();
    return snap.docs.map((doc) => ({
      id: doc.id,
      data: doc.data() as T,
    }));
  }

  async queryCollection<T = Record<string, unknown>>(
    collection: CollectionName,
    options: import('./store.js').QueryOptions
  ): Promise<StoreDocument<T>[]> {
    const db = await this.getDb();
    let query: import('firebase-admin/firestore').Query = db.collection(this.colName(collection));
    for (const f of options.filters ?? []) {
      query = query.where(f.field, f.op as import('firebase-admin/firestore').WhereFilterOp, f.value);
    }
    if (options.orderBy) {
      query = query.orderBy(options.orderBy.field, options.orderBy.direction ?? 'asc');
    }
    if (options.limit && options.limit > 0) {
      query = query.limit(options.limit);
    }
    const snap = await query.get();
    return snap.docs.map((doc) => ({
      id: doc.id,
      data: doc.data() as T,
    }));
  }

  async runTransaction<T>(fn: (tx: import('./store.js').TransactionContext) => Promise<T>): Promise<T> {
    const db = await this.getDb();
    return db.runTransaction(async (fsTx) => {
      const tx: import('./store.js').TransactionContext = {
        getDoc: async <D = Record<string, unknown>>(col: CollectionName, id: string) => {
          const ref = db.collection(this.colName(col)).doc(id);
          const snap = await fsTx.get(ref);
          return snap.exists ? (snap.data() as D) : null;
        },
        setDoc: async <D = Record<string, unknown>>(col: CollectionName, id: string, data: D) => {
          const ref = db.collection(this.colName(col)).doc(id);
          fsTx.set(ref, cloneJson(data) as Record<string, unknown>);
        },
        updateDoc: async <D = Record<string, unknown>>(
          col: CollectionName,
          id: string,
          patch: Partial<D>
        ) => {
          const ref = db.collection(this.colName(col)).doc(id);
          fsTx.update(ref, cloneJson(patch) as Record<string, unknown>);
        },
        deleteDoc: async (col: CollectionName, id: string) => {
          const ref = db.collection(this.colName(col)).doc(id);
          fsTx.delete(ref);
        },
      };
      return fn(tx);
    });
  }

  async close(): Promise<void> {
    if (!this.dbPromise) return;
    try {
      const db = await this.dbPromise;
      await db.terminate();
    } catch {
      // ignore termination errors on shutdown
    }
  }
}
