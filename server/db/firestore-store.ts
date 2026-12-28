import type { CollectionName, DocumentStore, StoreDocument } from './store.js';

type FirestoreDb = import('firebase-admin/firestore').Firestore;

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/**
 * Cloud Firestore driver backed by `firebase-admin`.
 * Activated lazily ONLY when STORAGE_DRIVER=firestore.
 *
 * Supported env vars:
 * - FIREBASE_SERVICE_ACCOUNT_JSON: raw JSON or base64-encoded service account key
 * - GOOGLE_APPLICATION_CREDENTIALS: path to service account JSON file (standard ADC)
 * - FIREBASE_PROJECT_ID: optional explicit project ID
 * - FIRESTORE_EMULATOR_HOST: optional emulator host:port for local Firestore testing
 */
export class FirestoreStore implements DocumentStore {
  readonly driver = 'firestore' as const;
  private dbPromise: Promise<FirestoreDb> | null = null;

  constructor(private readonly options?: { appName?: string; projectId?: string }) {}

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
        const jsonStr = rawSa.startsWith('{')
          ? rawSa
          : Buffer.from(rawSa, 'base64').toString('utf-8');
        const serviceAccount = JSON.parse(jsonStr) as import('firebase-admin/app').ServiceAccount;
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

    const db = fsMod.getFirestore(app);
    try {
      db.settings({ ignoreUndefinedProperties: true });
    } catch {
      // settings() may throw if Firestore was already initialized in this process
    }
    return db;
  }

  async getDoc<T = Record<string, unknown>>(collection: CollectionName, id: string): Promise<T | null> {
    const db = await this.getDb();
    const snap = await db.collection(collection).doc(id).get();
    if (!snap.exists) return null;
    return snap.data() as T;
  }

  async setDoc<T = Record<string, unknown>>(collection: CollectionName, id: string, data: T): Promise<void> {
    const db = await this.getDb();
    await db.collection(collection).doc(id).set(cloneJson(data) as Record<string, unknown>);
  }

  async updateDoc<T = Record<string, unknown>>(
    collection: CollectionName,
    id: string,
    patch: Partial<T>
  ): Promise<void> {
    const db = await this.getDb();
    await db.collection(collection).doc(id).update(cloneJson(patch) as Record<string, unknown>);
  }

  async deleteDoc(collection: CollectionName, id: string): Promise<boolean> {
    const db = await this.getDb();
    const ref = db.collection(collection).doc(id);
    const snap = await ref.get();
    if (!snap.exists) return false;
    await ref.delete();
    return true;
  }

  async listCollection<T = Record<string, unknown>>(collection: CollectionName): Promise<StoreDocument<T>[]> {
    const db = await this.getDb();
    const snap = await db.collection(collection).get();
    return snap.docs.map((doc) => ({
      id: doc.id,
      data: doc.data() as T,
    }));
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
