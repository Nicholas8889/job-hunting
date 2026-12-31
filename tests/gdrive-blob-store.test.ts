import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../server/app.js';
import { LocalNoSqlStore } from '../server/db/store.js';
import {
  __resetGdriveCachesForTest,
  decodeBlobPath,
  deleteBlob,
  encodeBlobPath,
  getBlobWithMeta,
  isBlobPath,
  putBlob,
  resolveBlobDriver,
  sha256Hex,
  shouldUseRemoteBlobStore,
} from '../server/storage/blob-store.js';
import type { AgentQueueService } from '../server/agent/queue.js';

interface FakeDriveFile {
  id: string;
  name: string;
  mimeType: string;
  parents?: string[];
  appProperties?: Record<string, string>;
  content: Buffer;
}

function createFakeDriveFetch() {
  const files = new Map<string, FakeDriveFile>();
  let seq = 1;
  let tokenCalls = 0;

  const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method ?? 'GET').toUpperCase();

    if (url === 'https://oauth2.googleapis.com/token' && method === 'POST') {
      tokenCalls += 1;
      return new Response(JSON.stringify({ access_token: `tok_${tokenCalls}`, expires_in: 3600 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (url.startsWith('https://www.googleapis.com/drive/v3/files?')) {
      const parsed = new URL(url);
      const q = parsed.searchParams.get('q') ?? '';
      if (method === 'GET' && q.includes('mimeType')) {
        const found = [...files.values()].filter(
          (f) => f.mimeType === 'application/vnd.google-apps.folder'
        );
        return new Response(JSON.stringify({ files: found.map((f) => ({ id: f.id, name: f.name })) }), {
          status: 200,
        });
      }
      if (method === 'GET' && q.includes("key='jh_key_hash'")) {
        const m = q.match(/value='([0-9a-f]+)'/);
        const hash = m?.[1];
        const found = [...files.values()].filter((f) => f.appProperties?.jh_key_hash === hash);
        return new Response(
          JSON.stringify({ files: found.map((f) => ({ id: f.id, name: f.name, mimeType: f.mimeType })) }),
          { status: 200 }
        );
      }
      if (method === 'POST') {
        const meta = JSON.parse(String(init?.body ?? '{}')) as { name: string; mimeType: string };
        const id = `folder_${seq++}`;
        files.set(id, { id, name: meta.name, mimeType: meta.mimeType, content: Buffer.alloc(0) });
        return new Response(JSON.stringify({ id }), { status: 200 });
      }
    }

    if (url.startsWith('https://www.googleapis.com/upload/drive/v3/files')) {
      const ct = new Headers(init?.headers).get('content-type') ?? '';
      const bMatch = ct.match(/boundary=([^\s;]+)/);
      const boundary = `--${bMatch?.[1] ?? ''}`;
      const raw = Buffer.from(init?.body as Uint8Array);
      const parts = raw
        .toString('latin1')
        .split(boundary)
        .filter((p) => p.includes('\r\n\r\n'));
      const metaRaw = parts[0]!.split('\r\n\r\n')[1]!.replace(/\r\n$/, '');
      const meta = JSON.parse(metaRaw) as {
        name: string;
        mimeType: string;
        parents?: string[];
        appProperties?: Record<string, string>;
      };
      const filePartBody = parts[1]!.split('\r\n\r\n').slice(1).join('\r\n\r\n').replace(/\r\n$/, '');
      const content = Buffer.from(filePartBody, 'latin1');

      if (method === 'PATCH') {
        const idMatch = url.match(/\/files\/([^?]+)/);
        const existingId = decodeURIComponent(idMatch?.[1] ?? '');
        const existing = files.get(existingId);
        if (!existing) return new Response('not found', { status: 404 });
        existing.name = meta.name;
        existing.mimeType = meta.mimeType;
        existing.appProperties = meta.appProperties;
        existing.content = content;
        return new Response(JSON.stringify({ id: existingId }), { status: 200 });
      }

      const id = `file_${seq++}`;
      files.set(id, {
        id,
        name: meta.name,
        mimeType: meta.mimeType,
        parents: meta.parents,
        appProperties: meta.appProperties,
        content,
      });
      return new Response(JSON.stringify({ id }), { status: 200 });
    }

    const singleMatch = url.match(/^https:\/\/www\.googleapis\.com\/drive\/v3\/files\/([^?]+)(\?.*)?$/);
    if (singleMatch) {
      const id = decodeURIComponent(singleMatch[1]!);
      const query = singleMatch[2] ?? '';
      const f = files.get(id);
      if (method === 'DELETE') {
        if (!f) return new Response('not found', { status: 404 });
        files.delete(id);
        return new Response(null, { status: 204 });
      }
      if (!f) return new Response('not found', { status: 404 });
      if (query.includes('alt=media')) {
        return new Response(new Uint8Array(f.content), {
          status: 200,
          headers: { 'Content-Type': f.mimeType },
        });
      }
      return new Response(JSON.stringify({ id: f.id, name: f.name, mimeType: f.mimeType, trashed: false }), {
        status: 200,
      });
    }

    return new Response(`Unhandled fake Drive request: ${method} ${url}`, { status: 500 });
  });

  return { fetchMock, files, getTokenCalls: () => tokenCalls };
}

describe('Google Drive blob storage driver & agent proxy', () => {
  const savedEnv = { ...process.env };
  let tempDir = '';

  beforeEach(() => {
    __resetGdriveCachesForTest();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jh-gdrive-test-'));
    process.env.BLOB_DRIVER = 'gdrive';
    process.env.GOOGLE_DRIVE_CLIENT_ID = 'test-client-id';
    process.env.GOOGLE_DRIVE_CLIENT_SECRET = 'test-client-secret';
    process.env.GOOGLE_DRIVE_REFRESH_TOKEN = 'test-refresh-token';
    delete process.env.GOOGLE_DRIVE_FOLDER_ID;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    __resetGdriveCachesForTest();
    process.env = { ...savedEnv };
    if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('uploads, caches OAuth token, overwrites, reads, and deletes blobs via Drive API v3', async () => {
    const fake = createFakeDriveFetch();
    vi.stubGlobal('fetch', fake.fetchMock);

    expect(resolveBlobDriver()).toBe('gdrive');
    expect(shouldUseRemoteBlobStore()).toBe(true);
    expect(isBlobPath(encodeBlobPath('onboarding/a.png'))).toBe(true);
    expect(decodeBlobPath(encodeBlobPath('onboarding/a.png'))).toBe('onboarding/a.png');

    const first = Buffer.from([137, 80, 78, 71, 1, 2, 3]);
    const ref1 = await putBlob({
      storageKey: 'applications/test-slug/source/shot.png',
      buffer: first,
      mimeType: 'image/png',
      filename: 'shot.png',
    });
    expect(ref1.sha256).toBe(sha256Hex(first));
    expect(fake.getTokenCalls()).toBe(1);

    // Overwrite same key (PATCH, reusing cached token and folder)
    const second = Buffer.from([137, 80, 78, 71, 9, 8, 7, 6]);
    await putBlob({
      storageKey: 'applications/test-slug/source/shot.png',
      buffer: second,
      mimeType: 'image/png',
      filename: 'shot.png',
    });
    expect(fake.getTokenCalls()).toBe(1);

    // Verify only 1 folder + 1 file exist
    expect(fake.files.size).toBe(2);

    const downloaded = await getBlobWithMeta('applications/test-slug/source/shot.png');
    expect(downloaded).not.toBeNull();
    expect(downloaded!.mimeType).toBe('image/png');
    expect(downloaded!.buffer.equals(second)).toBe(true);

    await deleteBlob(encodeBlobPath('applications/test-slug/source/shot.png'));
    expect(await getBlobWithMeta('applications/test-slug/source/shot.png')).toBeNull();
  });

  it('reports missing Google Drive env vars explicitly', async () => {
    delete process.env.GOOGLE_DRIVE_REFRESH_TOKEN;
    await expect(
      putBlob({
        storageKey: 'onboarding/x.txt',
        buffer: Buffer.from('hello'),
        mimeType: 'text/plain',
        filename: 'x.txt',
      })
    ).rejects.toThrow(/GOOGLE_DRIVE_REFRESH_TOKEN/);
  });

  it('serves Drive assets to paired bridge via authenticated proxy with claim token and allowlist', async () => {
    const fake = createFakeDriveFetch();
    vi.stubGlobal('fetch', fake.fetchMock);
    process.env.PUBLIC_APP_URL = 'https://job-hunting.example.run.app';
    process.env.JOB_HUNTING_DATA_DIR = tempDir;

    const payloadBytes = Buffer.from('PNG_FAKE_BYTES_12345');
    const storageKey = 'applications/acme/source/jd.png';
    const ref = await putBlob({
      storageKey,
      buffer: payloadBytes,
      mimeType: 'image/png',
      filename: 'jd.png',
    });

    const store = new LocalNoSqlStore(tempDir);
    const { app } = await createApp({ store, localWorkspace: false, serveStaticFiles: false });
    const queue = (app as unknown as { __agentQueue: AgentQueueService }).__agentQueue;

    // Pair a device
    const init = await queue.createPairInit({
      device_name: 'Laptop',
      os: 'linux',
      arch: 'amd64',
      bridge_version: '0.1.0',
      request_ip: '127.0.0.1',
    });
    await queue.approvePairCode({
      userCode: init.user_code,
      userId: 'user_1',
      decision: 'approve',
    });
    const poll = await queue.pollPairCode(init.device_code);
    expect(poll.status).toBe('approved');
    const deviceToken = poll.status === 'approved' ? poll.device_token : '';

    // Enqueue job referencing Drive asset
    const job = await queue.enqueueJob({
      user_id: 'user_1',
      target_kind: 'application',
      application_id: 'app_1',
      stage: 'extract',
      ai_config: { cli: 'codex', model: 'gpt-5' },
      prompt: 'extract',
      assets: [
        {
          asset_id: 'asset_1',
          kind: 'image',
          filename: 'jd.png',
          mime_type: 'image/png',
          storage_key: storageKey,
          sha256: ref.sha256,
          size_bytes: ref.size_bytes,
        },
      ],
    });

    // Claim job -> download_url points to authenticated proxy route
    const nextRes = await app.request('/api/agent/jobs/next', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${deviceToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        capabilities: {
          clis: [{ id: 'codex', installed: true, version: '1.0', models: [] }],
        },
      }),
    });
    expect(nextRes.status).toBe(200);
    const nextBody = (await nextRes.json()) as {
      job: {
        id: string;
        claim_token: string;
        payload: { assets: Array<{ download_url: string }> };
      };
    };
    expect(nextBody.job.id).toBe(job.id);
    const dispatchUrl = nextBody.job.payload.assets[0]!.download_url;
    expect(dispatchUrl).toContain(`/api/agent/jobs/${job.id}/asset?key=`);

    // Wrong claim token rejected
    const badTokenRes = await app.request(
      `/api/agent/jobs/${job.id}/asset?key=${encodeURIComponent(storageKey)}`,
      {
        headers: {
          Authorization: `Bearer ${deviceToken}`,
          'X-Claim-Token': 'wrong-token',
        },
      }
    );
    expect(badTokenRes.status).toBe(403);

    // Unregistered storage key rejected
    const badKeyRes = await app.request(
      `/api/agent/jobs/${job.id}/asset?key=${encodeURIComponent('onboarding/secret.pdf')}`,
      {
        headers: {
          Authorization: `Bearer ${deviceToken}`,
          'X-Claim-Token': nextBody.job.claim_token,
        },
      }
    );
    expect(badKeyRes.status).toBe(403);

    // Valid request streams exact bytes
    const okRes = await app.request(
      `/api/agent/jobs/${job.id}/asset?key=${encodeURIComponent(storageKey)}`,
      {
        headers: {
          Authorization: `Bearer ${deviceToken}`,
          'X-Claim-Token': nextBody.job.claim_token,
        },
      }
    );
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get('content-type')).toBe('image/png');
    const outBuf = Buffer.from(await okRes.arrayBuffer());
    expect(outBuf.equals(payloadBytes)).toBe(true);
  });
});
