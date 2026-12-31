import { Hono } from 'hono';
import {
  AgentJobLogRequestSchema,
  AgentJobResultRequestSchema,
  AgentJobsNextRequestSchema,
  AgentPairApproveRequestSchema,
  AgentPairInitRequestSchema,
  AgentPairPollRequestSchema,
} from '../../shared/schemas.js';
import type { AgentDeviceDoc, AuthUser } from '../../shared/types.js';
import { AgentQueueError, DEVICE_TOKEN_PREFIX, type AgentQueueService } from '../agent/queue.js';

interface RateBucket {
  count: number;
  resetAt: number;
}

function createMemoryRateLimiter(limit: number, windowMs: number) {
  const buckets = new Map<string, RateBucket>();
  return (key: string, now = Date.now()): boolean => {
    const existing = buckets.get(key);
    if (!existing || existing.resetAt <= now) {
      buckets.set(key, { count: 1, resetAt: now + windowMs });
      return true;
    }
    if (existing.count >= limit) {
      return false;
    }
    existing.count += 1;
    return true;
  };
}

function getTrustedClientIp(header: (name: string) => string | undefined): string {
  return (
    header('x-vercel-forwarded-for')?.split(',')[0]?.trim() ||
    header('x-real-ip')?.trim() ||
    header('x-forwarded-for')?.split(',')[0]?.trim() ||
    'unknown'
  );
}

function extractBearerDeviceToken(authHeader: string | undefined): string | null {
  if (!authHeader || !authHeader.toLowerCase().startsWith('bearer ')) return null;
  const token = authHeader.slice(7).trim();
  if (!token.startsWith(DEVICE_TOKEN_PREFIX)) return null;
  return token;
}

export interface AgentRouterDeps {
  agentQueue: AgentQueueService;
  resolveSessionUser: (c: { req: { header: (name: string) => string | undefined } }) => Promise<AuthUser | null>;
}

export function createAgentRouter(deps: AgentRouterDeps): Hono {
  const router = new Hono();
  const { agentQueue, resolveSessionUser } = deps;

  const pairInitLimiter = createMemoryRateLimiter(10, 60_000);
  const pairUserLimiter = createMemoryRateLimiter(10, 60_000);
  const lastPollAt = new Map<string, number>();

  async function requireUser(c: { req: { header: (name: string) => string | undefined }; json: (d: unknown, s?: number) => Response }) {
    const user = await resolveSessionUser(c);
    if (!user) {
      return { user: null, error: c.json({ error: 'Unauthorized — silakan login terlebih dahulu.' }, 401) };
    }
    return { user, error: null };
  }

  async function requireDevice(c: { req: { header: (name: string) => string | undefined }; json: (d: unknown, s?: number) => Response }): Promise<{ device: AgentDeviceDoc | null; error: Response | null }> {
    const token = extractBearerDeviceToken(c.req.header('authorization'));
    if (!token) {
      return { device: null, error: c.json({ error: 'Device token diperlukan (prefix jhb_).' }, 401) };
    }
    const device = await agentQueue.authenticateDevice(token);
    if (!device) {
      return { device: null, error: c.json({ error: 'Device token tidak valid atau sudah dicabut.' }, 401) };
    }
    return { device, error: null };
  }

  /* ------------------------------------------------------------------------
   * Public Device Code Flow endpoints
   * ------------------------------------------------------------------------ */

  router.post('/pair/init', async (c) => {
    const ip = getTrustedClientIp((name) => c.req.header(name));
    if (!pairInitLimiter(ip)) {
      return c.json({ error: 'Terlalu banyak permintaan pairing. Coba lagi sebentar.' }, 429);
    }
    const body = await c.req.json().catch(() => null);
    const parsed = AgentPairInitRequestSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid pairing request' }, 400);
    }
    const result = await agentQueue.createPairInit({
      ...parsed.data,
      request_ip: ip === 'unknown' ? null : ip,
    });
    return c.json(result, 201);
  });

  router.post('/pair/poll', async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = AgentPairPollRequestSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid poll request' }, 400);
    }
    const now = Date.now();
    const key = parsed.data.device_code.slice(0, 24);
    const prev = lastPollAt.get(key) ?? 0;
    if (now - prev < 2_500) {
      return c.json({ error: 'Terlalu cepat. Tunggu interval polling.' }, 429);
    }
    lastPollAt.set(key, now);

    try {
      const result = await agentQueue.pollPairCode(parsed.data.device_code);
      if (result.status !== 'pending') {
        lastPollAt.delete(key);
      }
      return c.json(result, result.status === 'pending' ? 202 : 200);
    } catch (err) {
      if (err instanceof AgentQueueError) {
        return c.json({ error: err.message }, err.status);
      }
      return c.json({ error: err instanceof Error ? err.message : 'Poll failed' }, 500);
    }
  });

  /* ------------------------------------------------------------------------
   * User-authenticated pairing approval & device management
   * ------------------------------------------------------------------------ */

  router.get('/pair/inspect', async (c) => {
    const authRes = await requireUser(c);
    if (authRes.error || !authRes.user) return authRes.error!;
    if (!pairUserLimiter(authRes.user.id)) {
      return c.json({ error: 'Terlalu banyak permintaan. Coba sebentar lagi.' }, 429);
    }
    const code = c.req.query('code') ?? '';
    if (!code.trim()) {
      return c.json({ error: 'Kode pairing wajib diisi.' }, 400);
    }
    try {
      const info = await agentQueue.inspectPairCode(code);
      return c.json(info);
    } catch (err) {
      if (err instanceof AgentQueueError) {
        return c.json({ error: err.message }, err.status);
      }
      return c.json({ error: 'Gagal memeriksa kode pairing.' }, 500);
    }
  });

  router.post('/pair/approve', async (c) => {
    const authRes = await requireUser(c);
    if (authRes.error || !authRes.user) return authRes.error!;
    if (!pairUserLimiter(authRes.user.id)) {
      return c.json({ error: 'Terlalu banyak permintaan. Coba sebentar lagi.' }, 429);
    }
    const body = await c.req.json().catch(() => null);
    const parsed = AgentPairApproveRequestSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid approval payload' }, 400);
    }
    try {
      const res = await agentQueue.approvePairCode({
        userId: authRes.user.id,
        userCode: parsed.data.user_code,
        decision: parsed.data.decision,
      });
      return c.json(res);
    } catch (err) {
      if (err instanceof AgentQueueError) {
        return c.json({ error: err.message }, err.status);
      }
      return c.json({ error: 'Gagal memproses persetujuan pairing.' }, 500);
    }
  });

  router.get('/devices', async (c) => {
    const authRes = await requireUser(c);
    if (authRes.error || !authRes.user) return authRes.error!;
    const devices = await agentQueue.listDevices(authRes.user.id);
    return c.json({ devices });
  });

  router.post('/devices/:id/revoke', async (c) => {
    const authRes = await requireUser(c);
    if (authRes.error || !authRes.user) return authRes.error!;
    const deviceId = c.req.param('id');
    try {
      const device = await agentQueue.revokeDevice(authRes.user.id, deviceId);
      return c.json({ ok: true, device });
    } catch (err) {
      if (err instanceof AgentQueueError) {
        return c.json({ error: err.message }, err.status);
      }
      return c.json({ error: 'Gagal mencabut akses perangkat.' }, 500);
    }
  });

  /* ------------------------------------------------------------------------
   * Device-authenticated outbound job queue endpoints (Bearer jhb_*)
   * ------------------------------------------------------------------------ */

  router.post('/jobs/next', async (c) => {
    const devRes = await requireDevice(c);
    if (devRes.error || !devRes.device) return devRes.error!;
    const body = await c.req.json().catch(() => ({}));
    const parsed = AgentJobsNextRequestSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid poll payload' }, 400);
    }
    try {
      const out = await agentQueue.claimNextJob({ device: devRes.device, body: parsed.data });
      if (!out.job) {
        c.header('X-Next-Poll-Ms', String(out.next_poll_ms));
        if (out.cancel_job_ids.length > 0) {
          return c.json({
            job: null,
            cancel_job_ids: out.cancel_job_ids,
            next_poll_ms: out.next_poll_ms,
          });
        }
        return c.body(null, 204);
      }
      return c.json(out);
    } catch (err) {
      if (err instanceof AgentQueueError) {
        return c.json({ error: err.message }, err.status);
      }
      return c.json({ error: err instanceof Error ? err.message : 'Claim failed' }, 500);
    }
  });

  router.post('/jobs/:id/log', async (c) => {
    const devRes = await requireDevice(c);
    if (devRes.error || !devRes.device) return devRes.error!;
    const body = await c.req.json().catch(() => null);
    const parsed = AgentJobLogRequestSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid log payload' }, 400);
    }
    try {
      const res = await agentQueue.appendJobLog({
        device: devRes.device,
        jobId: c.req.param('id'),
        req: parsed.data,
      });
      return c.json(res);
    } catch (err) {
      if (err instanceof AgentQueueError) {
        return c.json({ error: err.message }, err.status);
      }
      return c.json({ error: err instanceof Error ? err.message : 'Log update failed' }, 500);
    }
  });

  router.post('/jobs/:id/result', async (c) => {
    const devRes = await requireDevice(c);
    if (devRes.error || !devRes.device) return devRes.error!;
    const body = await c.req.json().catch(() => null);
    const parsed = AgentJobResultRequestSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid result payload' }, 400);
    }
    try {
      const res = await agentQueue.completeJob({
        device: devRes.device,
        jobId: c.req.param('id'),
        req: parsed.data,
      });
      return c.json(res);
    } catch (err) {
      if (err instanceof AgentQueueError) {
        return c.json({ error: err.message }, err.status);
      }
      return c.json({ error: err instanceof Error ? err.message : 'Result commit failed' }, 500);
    }
  });

  router.get('/jobs/:id/asset', async (c) => {
    const devRes = await requireDevice(c);
    if (devRes.error || !devRes.device) return devRes.error!;
    const claimToken = c.req.header('x-claim-token')?.trim() ?? '';
    const storageKey = c.req.query('key')?.trim() ?? '';
    if (!claimToken || !storageKey) {
      return c.json({ error: 'Header X-Claim-Token dan parameter key wajib diisi.' }, 400);
    }
    try {
      const asset = await agentQueue.getJobAsset({
        device: devRes.device,
        jobId: c.req.param('id'),
        claimToken,
        storageKey,
      });
      if (!asset) {
        return c.json({ error: 'Asset tidak ditemukan.' }, 404);
      }
      return new Response(new Uint8Array(asset.buffer), {
        status: 200,
        headers: {
          'Content-Type': asset.mimeType,
          'Content-Length': String(asset.buffer.length),
          'Cache-Control': 'private, no-store',
        },
      });
    } catch (err) {
      if (err instanceof AgentQueueError) {
        return c.json({ error: err.message }, err.status);
      }
      return c.json({ error: err instanceof Error ? err.message : 'Asset download failed' }, 500);
    }
  });

  return router;
}
