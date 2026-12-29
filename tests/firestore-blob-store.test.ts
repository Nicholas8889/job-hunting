import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../server/app.js';
import { COLLECTIONS, LocalNoSqlStore } from '../server/db/store.js';
import {
  deleteBlob,
  encodeBlobPath,
  FIRESTORE_CHUNK_BYTES,
  getBlobWithMeta,
  MAX_FIRESTORE_BLOB_BYTES,
  putBlob,
  resolveBlobDriver,
  setBlobDocumentStore,
  sha256Hex,
  shouldUseRemoteBlobStore,
} from '../server/storage/blob-store.js';
import type { AgentQueueService } from '../server/agent/queue.js';

describe('Firestore chunked blob storage driver', () => {
  const savedEnv = { ...process.env };
  let tempDir = '';
  let store: LocalNoSqlStore;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jh-fsblob-test-'));
    store = new LocalNoSqlStore(tempDir);
    setBlobDocumentStore(store);
    process.env.BLOB_DRIVER = 'firestore';
    process.env.JOB_HUNTING_DATA_DIR = tempDir;
  });

  afterEach(() => {
    setBlobDocumentStore(null);
    process.env = { ...savedEnv };
    if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('splits multi-chunk uploads, cleans stale chunks on shrink overwrite, and deletes cleanly', async () => {
    expect(resolveBlobDriver()).toBe('firestore');
    expect(shouldUseRemoteBlobStore()).toBe(true);

    const key = 'onboarding/large-cv.pdf';
    const blobId = sha256Hex(key);

    // 1.5 MB -> 3 chunks of 600 KB each
    const bigBuf = crypto.randomBytes(FIRESTORE_CHUNK_BYTES * 2 + 123_456);
    const ref = await putBlob({
      storageKey: key,
      buffer: bigBuf,
      mimeType: 'application/pdf',
      filename: 'large-cv.pdf',
    });
    expect(ref.sha256).toBe(sha256Hex(bigBuf));

    const meta1 = await store.getDoc<{ chunk_count: number }>(COLLECTIONS.blobMeta, blobId);
    expect(meta1?.chunk_count).toBe(3);

    const fetched1 = await getBlobWithMeta(key);
    expect(fetched1).not.toBeNull();
    expect(fetched1!.mimeType).toBe('application/pdf');
    expect(fetched1!.buffer.equals(bigBuf)).toBe(true);

    // Overwrite with small buffer (1 chunk) -> chunks 1 and 2 must be deleted
    const smallBuf = Buffer.from('small replacement pdf');
    await putBlob({
      storageKey: key,
      buffer: smallBuf,
      mimeType: 'application/pdf',
      filename: 'small-cv.pdf',
    });
    const meta2 = await store.getDoc<{ chunk_count: number }>(COLLECTIONS.blobMeta, blobId);
    expect(meta2?.chunk_count).toBe(1);
    expect(await store.getDoc(COLLECTIONS.blobChunks, `${blobId}_1`)).toBeNull();
    expect(await store.getDoc(COLLECTIONS.blobChunks, `${blobId}_2`)).toBeNull();

    const fetched2 = await getBlobWithMeta(key);
    expect(fetched2?.buffer.equals(smallBuf)).toBe(true);

    // Delete removes metadata and remaining chunk
    await deleteBlob(encodeBlobPath(key));
    expect(await getBlobWithMeta(key)).toBeNull();
    expect(await store.getDoc(COLLECTIONS.blobMeta, blobId)).toBeNull();
    expect(await store.getDoc(COLLECTIONS.blobChunks, `${blobId}_0`)).toBeNull();
  });

  it('rejects files larger than MAX_FIRESTORE_BLOB_BYTES (5 MB)', async () => {
    const oversized = Buffer.alloc(MAX_FIRESTORE_BLOB_BYTES + 1, 0x41);
    await expect(
      putBlob({
        storageKey: 'onboarding/too-big.pdf',
        buffer: oversized,
        mimeType: 'application/pdf',
        filename: 'too-big.pdf',
      })
    ).rejects.toThrow(/5 MB/);
  });

  it('serves Firestore chunked assets to paired bridge via authenticated proxy', async () => {
    process.env.PUBLIC_APP_URL = 'https://job-hunting.example.run.app';
    const { app } = await createApp({ store, localWorkspace: false, serveStaticFiles: false });
    const queue = (app as unknown as { __agentQueue: AgentQueueService }).__agentQueue;

    const payloadBytes = Buffer.from('FIRESTORE_IMAGE_BYTES');
    const storageKey = 'applications/fs-test/source/jd.png';
    const ref = await putBlob({
      storageKey,
      buffer: payloadBytes,
      mimeType: 'image/png',
      filename: 'jd.png',
    });

    const init = await queue.createPairInit({
      device_name: 'Laptop',
      os: 'linux',
      arch: 'amd64',
      bridge_version: '0.1.0',
      request_ip: '127.0.0.1',
    });
    await queue.approvePairCode({ userCode: init.user_code, userId: 'user_1', decision: 'approve' });
    const poll = await queue.pollPairCode(init.device_code);
    const deviceToken = poll.status === 'approved' ? poll.device_token : '';

    const job = await queue.enqueueJob({
      user_id: 'user_1',
      target_kind: 'application',
      application_id: 'app_fs',
      stage: 'extract',
      ai_config: { cli: 'codex', model: 'gpt-5' },
      prompt: 'extract',
      assets: [
        {
          asset_id: 'a1',
          kind: 'image',
          filename: 'jd.png',
          mime_type: 'image/png',
          storage_key: storageKey,
          sha256: ref.sha256,
          size_bytes: ref.size_bytes,
        },
      ],
    });

    const nextRes = await app.request('/api/agent/jobs/next', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${deviceToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        capabilities: { clis: [{ id: 'codex', installed: true, version: '1.0', models: [] }] },
      }),
    });
    expect(nextRes.status).toBe(200);
    const nextBody = (await nextRes.json()) as {
      job: { id: string; claim_token: string; payload: { assets: Array<{ download_url: string }> } };
    };
    expect(nextBody.job.payload.assets[0]!.download_url).toContain(
      `/api/agent/jobs/${job.id}/asset?key=`
    );

    const dlRes = await app.request(
      `/api/agent/jobs/${job.id}/asset?key=${encodeURIComponent(storageKey)}`,
      {
        headers: {
          Authorization: `Bearer ${deviceToken}`,
          'X-Claim-Token': nextBody.job.claim_token,
        },
      }
    );
    expect(dlRes.status).toBe(200);
    expect(dlRes.headers.get('content-type')).toBe('image/png');
    expect(Buffer.from(await dlRes.arrayBuffer()).equals(payloadBytes)).toBe(true);
  });
});
