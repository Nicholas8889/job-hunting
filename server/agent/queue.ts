import crypto from 'node:crypto';
import type { z } from 'zod';
import {
  ApplyRevisionResultSchema,
  CompanyResearchSchema,
  ContactsResultSchema,
  ExtractedJobSchema,
  FollowUpDraftsSchema,
  IterateFeedbackSchema,
  MasterSynthesisResultSchema,
  MotivationLetterSchema,
  TailoredDocsResultSchema,
} from '../../shared/schemas.js';
import type {
  AgentDeviceCapabilities,
  AgentDeviceDoc,
  AgentDevicePublic,
  AgentJobAsset,
  AgentJobDispatch,
  AgentJobDoc,
  AgentJobLogRequest,
  AgentJobResultRequest,
  AgentJobsNextRequest,
  AgentJobStage,
  AgentOs,
  AgentPairCodeDoc,
  AgentPairInspectResponse,
  AiCli,
  DiscoveredCliInfo,
  ErrorCode,
} from '../../shared/types.js';
import { createStrictCliSchema, hydrateRecordStrings } from '../ai/runner.js';
import { COLLECTIONS, type DocumentStore, type StoreDocument } from '../db/store.js';
import {
  getBlobSignedReadUrl,
  getBlobWithMeta,
  resolveBlobDriver,
  type BlobWithMeta,
} from '../storage/blob-store.js';

export const PAIR_CODE_TTL_MS = 10 * 60_000;
export const PAIR_POLL_INTERVAL_SEC = 3;
export const DEVICE_LAST_SEEN_THROTTLE_MS = 60_000;
export const DEVICE_ONLINE_MS = 150_000;
export const DEVICE_STALE_MS = 240_000;
export const JOB_LEASE_MS = 90_000;
export const MAX_JOB_PROMPT_BYTES = 512 * 1024;
export const MAX_INLINE_RESULT_BYTES = 500 * 1024;
export const DEVICE_TOKEN_PREFIX = 'jhb_';

const USER_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export class AgentQueueError extends Error {
  constructor(
    public readonly status: 400 | 401 | 403 | 404 | 409 | 410 | 429,
    message: string
  ) {
    super(message);
    this.name = 'AgentQueueError';
  }
}

export function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

export function timingSafeHexEqual(a: string, b: string): boolean {
  try {
    const ba = Buffer.from(a, 'hex');
    const bb = Buffer.from(b, 'hex');
    if (ba.length !== bb.length || ba.length === 0) return false;
    return crypto.timingSafeEqual(ba, bb);
  } catch {
    return false;
  }
}

export function normalizeUserCode(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export function formatUserCode(normalized: string): string {
  const clean = normalizeUserCode(normalized);
  if (clean.length === 8) {
    return `${clean.slice(0, 4)}-${clean.slice(4)}`;
  }
  return clean;
}

export function maskIpAddress(rawIp: string | undefined | null): string | null {
  if (!rawIp) return null;
  const first = rawIp.split(',')[0]?.trim();
  if (!first) return null;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(first)) {
    const parts = first.split('.');
    return `${parts[0]}.x.x.${parts[3]}`;
  }
  if (first.includes(':')) {
    const parts = first.split(':').filter(Boolean);
    return `${parts.slice(0, 2).join(':')}::*`;
  }
  return null;
}

function generateUserCode(): string {
  const bytes = crypto.randomBytes(8);
  let out = '';
  for (let i = 0; i < 8; i++) {
    out += USER_CODE_ALPHABET[bytes[i]! % USER_CODE_ALPHABET.length];
  }
  return out;
}

export function generateDeviceToken(): string {
  return `${DEVICE_TOKEN_PREFIX}${crypto.randomBytes(32).toString('base64url')}`;
}

export function isLocalBridgeCli(cli: AiCli): cli is 'codex' | 'agy' {
  return cli === 'codex' || cli === 'agy';
}

export interface StageSchemaSpec {
  schema_name: string;
  zodSchema: z.ZodTypeAny;
  schema_json: Record<string, unknown>;
  record_string_paths: string[][];
}

export function getStageSchemaSpec(stage: AgentJobStage): StageSchemaSpec {
  const table: Record<AgentJobStage, { name: string; schema: z.ZodTypeAny }> = {
    extract: { name: 'ExtractedJob', schema: ExtractedJobSchema },
    research: { name: 'CompanyResearch', schema: CompanyResearchSchema },
    write_docs: { name: 'TailoredDocsResult', schema: TailoredDocsResultSchema },
    motivation_letter: { name: 'MotivationLetter', schema: MotivationLetterSchema },
    iterate: { name: 'IterateFeedback', schema: IterateFeedbackSchema },
    apply_revision: { name: 'ApplyRevisionResult', schema: ApplyRevisionResultSchema },
    contact_research: { name: 'ContactsResult', schema: ContactsResultSchema },
    followup_drafts: { name: 'FollowUpDrafts', schema: FollowUpDraftsSchema },
    master_synthesis: { name: 'MasterSynthesisResult', schema: MasterSynthesisResultSchema },
  };
  const entry = table[stage];
  const strict = createStrictCliSchema(entry.schema, entry.name);
  return {
    schema_name: entry.name,
    zodSchema: entry.schema,
    schema_json: strict.schema,
    record_string_paths: strict.recordStringPaths,
  };
}

export function toPublicDevice(doc: AgentDeviceDoc, nowMs = Date.now()): AgentDevicePublic {
  const lastSeenMs = new Date(doc.last_seen_at).getTime();
  const ageMs = Number.isNaN(lastSeenMs) ? Infinity : Math.max(0, nowMs - lastSeenMs);
  const online = doc.status === 'active' && ageMs <= DEVICE_ONLINE_MS;
  const stale = doc.status === 'active' && ageMs > DEVICE_ONLINE_MS && ageMs <= DEVICE_STALE_MS;
  return {
    id: doc.id,
    device_name: doc.device_name,
    os: doc.os,
    arch: doc.arch,
    bridge_version: doc.bridge_version,
    capabilities: doc.capabilities,
    status: doc.status,
    online,
    stale,
    last_seen_at: doc.last_seen_at,
    paired_at: doc.paired_at,
    revoked_at: doc.revoked_at,
  };
}

export interface AgentQueueCallbacks {
  onJobSucceeded?: (job: AgentJobDoc, parsedResult: Record<string, unknown>) => Promise<AgentJobDoc | null | void>;
  onJobFailed?: (job: AgentJobDoc, errorCode: ErrorCode, errorMessage: string) => Promise<void>;
  onJobCancelled?: (job: AgentJobDoc) => Promise<void>;
  onDeviceUpdated?: (device: AgentDevicePublic) => void;
}

export interface AgentQueueServiceOptions {
  now?: () => number;
  getPublicAppUrl?: () => string;
  callbacks?: AgentQueueCallbacks;
}

export class AgentQueueService {
  private readonly nowFn: () => number;
  private readonly getPublicAppUrl: () => string;
  private readonly callbacks?: AgentQueueCallbacks;

  constructor(
    private readonly store: DocumentStore,
    options?: AgentQueueServiceOptions
  ) {
    this.nowFn = options?.now ?? (() => Date.now());
    this.getPublicAppUrl =
      options?.getPublicAppUrl ??
      (() => {
        const explicit = process.env.PUBLIC_APP_URL?.trim();
        if (explicit) return explicit.replace(/\/+$/, '');
        const vercelUrl = process.env.VERCEL_URL?.trim();
        if (vercelUrl) {
          return vercelUrl.startsWith('http') ? vercelUrl.replace(/\/+$/, '') : `https://${vercelUrl}`;
        }
        return 'http://127.0.0.1:3456';
      });
    this.callbacks = options?.callbacks;
  }

  private async runTx<T>(fn: (tx: import('../db/store.js').TransactionContext) => Promise<T>): Promise<T> {
    if (this.store.runTransaction) {
      return this.store.runTransaction(fn);
    }
    const self = this;
    return fn({
      getDoc: (c, id) => self.store.getDoc(c, id),
      setDoc: (c, id, data) => self.store.setDoc(c, id, data),
      updateDoc: (c, id, patch) => self.store.updateDoc(c, id, patch),
      deleteDoc: async (c, id) => {
        await self.store.deleteDoc(c, id);
      },
    });
  }

  private async query<T>(
    collection: string,
    options: import('../db/store.js').QueryOptions
  ): Promise<StoreDocument<T>[]> {
    if (this.store.queryCollection) {
      return this.store.queryCollection<T>(collection, options);
    }
    const all = await this.store.listCollection<T>(collection);
    let out = all;
    for (const f of options.filters ?? []) {
      out = out.filter((d) => {
        const v = (d.data as Record<string, unknown>)[f.field];
        if (f.op === '==') return v === f.value;
        if (f.op === 'in') return Array.isArray(f.value) && f.value.includes(v);
        if (f.op === '<=') return String(v) <= String(f.value);
        if (f.op === '<') return String(v) < String(f.value);
        return true;
      });
    }
    if (options.orderBy) {
      const { field, direction = 'asc' } = options.orderBy;
      const mult = direction === 'desc' ? -1 : 1;
      out.sort((a, b) => {
        const av = String((a.data as Record<string, unknown>)[field] ?? '');
        const bv = String((b.data as Record<string, unknown>)[field] ?? '');
        return av.localeCompare(bv) * mult;
      });
    }
    if (options.limit && options.limit > 0) {
      out = out.slice(0, options.limit);
    }
    return out;
  }

  /* ------------------------------------------------------------------------
   * Device Code Pairing Flow
   * ------------------------------------------------------------------------ */

  async createPairInit(params: {
    device_name: string;
    os: AgentOs;
    arch: string;
    bridge_version: string;
    clis_preview?: Array<'codex' | 'agy' | 'chrome'>;
    request_ip?: string | null;
  }): Promise<{
    device_code: string;
    user_code: string;
    verification_url: string;
    interval_sec: number;
    expires_in: number;
  }> {
    const nowMs = this.nowFn();
    const nowIso = new Date(nowMs).toISOString();
    const expiresIso = new Date(nowMs + PAIR_CODE_TTL_MS).toISOString();
    const deviceCode = crypto.randomBytes(32).toString('base64url');
    const deviceCodeHash = sha256Hex(deviceCode);
    const rawUserCode = generateUserCode();
    const formattedUserCode = formatUserCode(rawUserCode);

    const doc: AgentPairCodeDoc = {
      id: deviceCodeHash,
      user_id: null,
      user_code_hash: sha256Hex(rawUserCode),
      device_name: params.device_name,
      os: params.os,
      arch: params.arch,
      bridge_version: params.bridge_version,
      clis_preview: params.clis_preview ?? [],
      origin_ip_hash: params.request_ip ? sha256Hex(params.request_ip) : '',
      masked_ip: maskIpAddress(params.request_ip),
      status: 'pending',
      device_id: null,
      attempts: 0,
      created_at: nowIso,
      expires_at: expiresIso,
      approved_at: null,
      consumed_at: null,
    };

    await this.store.setDoc<AgentPairCodeDoc>(COLLECTIONS.agentPairCodes, doc.id, doc);
    const base = this.getPublicAppUrl();
    return {
      device_code: deviceCode,
      user_code: formattedUserCode,
      verification_url: `${base}/pair?code=${encodeURIComponent(formattedUserCode)}`,
      interval_sec: PAIR_POLL_INTERVAL_SEC,
      expires_in: Math.floor(PAIR_CODE_TTL_MS / 1000),
    };
  }

  private async findPairDocByUserCode(userCode: string): Promise<AgentPairCodeDoc | null> {
    const normalized = normalizeUserCode(userCode);
    if (normalized.length !== 8) return null;
    const hash = sha256Hex(normalized);
    const matches = await this.query<AgentPairCodeDoc>(COLLECTIONS.agentPairCodes, {
      filters: [{ field: 'user_code_hash', op: '==', value: hash }],
      limit: 5,
    });
    if (matches.length === 0) return null;
    // Prefer newest pending/approved doc
    matches.sort((a, b) => b.data.created_at.localeCompare(a.data.created_at));
    return matches[0]!.data;
  }

  async inspectPairCode(userCode: string): Promise<AgentPairInspectResponse> {
    const doc = await this.findPairDocByUserCode(userCode);
    if (!doc) {
      throw new AgentQueueError(404, 'Kode pairing tidak ditemukan.');
    }
    const nowMs = this.nowFn();
    const expired = new Date(doc.expires_at).getTime() <= nowMs;
    const effectiveStatus = doc.status === 'pending' && expired ? 'expired' : doc.status;
    return {
      device_name: doc.device_name,
      os: doc.os,
      arch: doc.arch,
      bridge_version: doc.bridge_version,
      clis_preview: doc.clis_preview,
      masked_ip: effectiveStatus === 'pending' ? doc.masked_ip : null,
      status: effectiveStatus,
      created_at: doc.created_at,
      expires_at: doc.expires_at,
    };
  }

  async approvePairCode(params: {
    userId: string;
    userCode: string;
    decision: 'approve' | 'deny';
  }): Promise<{ ok: true; status: 'approved' | 'denied'; device_name: string; os: AgentOs }> {
    const candidate = await this.findPairDocByUserCode(params.userCode);
    if (!candidate) {
      throw new AgentQueueError(404, 'Kode pairing tidak ditemukan.');
    }

    return this.runTx(async (tx) => {
      const fresh = await tx.getDoc<AgentPairCodeDoc>(COLLECTIONS.agentPairCodes, candidate.id);
      if (!fresh) {
        throw new AgentQueueError(404, 'Kode pairing tidak ditemukan.');
      }
      if (fresh.status === 'consumed') {
        throw new AgentQueueError(409, 'Kode pairing sudah digunakan.');
      }
      if (fresh.status === 'approved' || fresh.status === 'denied') {
        throw new AgentQueueError(409, 'Kode pairing sudah diproses.');
      }
      if (new Date(fresh.expires_at).getTime() <= this.nowFn()) {
        await tx.updateDoc<AgentPairCodeDoc>(COLLECTIONS.agentPairCodes, fresh.id, {
          status: 'expired',
          masked_ip: null,
        });
        throw new AgentQueueError(410, 'Kode pairing sudah kedaluwarsa. Jalankan pairing ulang di laptop.');
      }

      const nowIso = new Date(this.nowFn()).toISOString();
      const nextStatus = params.decision === 'approve' ? 'approved' : 'denied';
      await tx.updateDoc<AgentPairCodeDoc>(COLLECTIONS.agentPairCodes, fresh.id, {
        user_id: params.userId,
        status: nextStatus,
        approved_at: nowIso,
        ...(nextStatus === 'denied' ? { masked_ip: null } : {}),
      });
      return {
        ok: true as const,
        status: nextStatus,
        device_name: fresh.device_name,
        os: fresh.os,
      };
    });
  }

  async pollPairCode(deviceCode: string): Promise<
    | { status: 'pending' | 'denied' | 'expired' }
    | { status: 'approved'; device_id: string; device_token: string; device_name: string }
  > {
    const id = sha256Hex(deviceCode);
    let createdDevice: AgentDevicePublic | null = null;

    const result = await this.runTx(async (tx) => {
      const doc = await tx.getDoc<AgentPairCodeDoc>(COLLECTIONS.agentPairCodes, id);
      if (!doc) {
        throw new AgentQueueError(404, 'Sesi pairing tidak ditemukan.');
      }
      const nowMs = this.nowFn();
      const nowIso = new Date(nowMs).toISOString();

      if (doc.status === 'consumed') {
        throw new AgentQueueError(409, 'Kode pairing sudah ditukar sebelumnya.');
      }
      if (doc.status === 'denied') {
        return { status: 'denied' as const };
      }
      if (doc.status === 'expired' || new Date(doc.expires_at).getTime() <= nowMs) {
        await tx.updateDoc<AgentPairCodeDoc>(COLLECTIONS.agentPairCodes, id, {
          status: 'expired',
          masked_ip: null,
        });
        return { status: 'expired' as const };
      }
      if (doc.status === 'pending') {
        return { status: 'pending' as const };
      }

      // status === 'approved': mint scoped jhb_* device token ONCE inside this transaction
      if (!doc.user_id) {
        throw new AgentQueueError(409, 'Sesi pairing belum terikat ke pengguna.');
      }
      const deviceToken = generateDeviceToken();
      const deviceId = `dev_${crypto.randomBytes(8).toString('hex')}`;
      const deviceDoc: AgentDeviceDoc = {
        id: deviceId,
        user_id: doc.user_id,
        device_name: doc.device_name,
        os: doc.os,
        arch: doc.arch,
        bridge_version: doc.bridge_version,
        token_hash: sha256Hex(deviceToken),
        capabilities: {
          clis: doc.clis_preview
            .filter((c): c is 'codex' | 'agy' => c === 'codex' || c === 'agy')
            .map((c) => ({ id: c, installed: true, version: null, models: [], error: null })),
          chrome_available: doc.clis_preview.includes('chrome'),
        },
        capabilities_hash: null,
        status: 'active',
        last_seen_at: nowIso,
        paired_at: nowIso,
        revoked_at: null,
      };
      await tx.setDoc<AgentDeviceDoc>(COLLECTIONS.agentDevices, deviceId, deviceDoc);
      await tx.updateDoc<AgentPairCodeDoc>(COLLECTIONS.agentPairCodes, id, {
        status: 'consumed',
        device_id: deviceId,
        consumed_at: nowIso,
        masked_ip: null,
      });
      createdDevice = toPublicDevice(deviceDoc, nowMs);
      return {
        status: 'approved' as const,
        device_id: deviceId,
        device_token: deviceToken,
        device_name: deviceDoc.device_name,
      };
    });

    if (createdDevice) {
      this.callbacks?.onDeviceUpdated?.(createdDevice);
    }
    return result;
  }

  /* ------------------------------------------------------------------------
   * Device Auth & Lifecycle
   * ------------------------------------------------------------------------ */

  async authenticateDevice(rawToken: string | null | undefined): Promise<AgentDeviceDoc | null> {
    if (!rawToken || !rawToken.startsWith(DEVICE_TOKEN_PREFIX)) {
      return null;
    }
    const tokenHash = sha256Hex(rawToken);
    const matches = await this.query<AgentDeviceDoc>(COLLECTIONS.agentDevices, {
      filters: [
        { field: 'token_hash', op: '==', value: tokenHash },
        { field: 'status', op: '==', value: 'active' },
      ],
      limit: 2,
    });
    const matched = matches.find((d) => timingSafeHexEqual(d.data.token_hash, tokenHash));
    return matched?.data ?? null;
  }

  async listDevices(userId: string): Promise<AgentDevicePublic[]> {
    const docs = await this.query<AgentDeviceDoc>(COLLECTIONS.agentDevices, {
      filters: [{ field: 'user_id', op: '==', value: userId }],
      orderBy: { field: 'paired_at', direction: 'desc' },
    });
    const nowMs = this.nowFn();
    return docs.map((d) => toPublicDevice(d.data, nowMs));
  }

  async getMergedDiscoveryClis(userId: string): Promise<DiscoveredCliInfo[]> {
    const devices = (await this.listDevices(userId)).filter((d) => d.status === 'active');
    const online = devices.filter((d) => d.online);
    const activePool = online.length > 0 ? online : devices;

    const results: DiscoveredCliInfo[] = [];
    for (const cliId of ['codex', 'agy'] as const) {
      const withCli = activePool.find((d) => d.capabilities.clis.some((c) => c.id === cliId && c.installed));
      const onlineMatch = online.find((d) => d.capabilities.clis.some((c) => c.id === cliId && c.installed));
      const picked = onlineMatch ?? withCli;
      const cap = picked?.capabilities.clis.find((c) => c.id === cliId);

      results.push({
        cli: cliId,
        installed: Boolean(cap?.installed),
        executable: onlineMatch && cap?.installed ? `companion:${onlineMatch.device_name}` : null,
        version: cap?.version ?? null,
        models: (cap?.models ?? []).map((m) => ({
          id: m.id,
          label: m.label,
          cli: cliId,
          available: Boolean(onlineMatch && cap?.installed),
          is_default: m.is_default,
        })),
        error: onlineMatch
          ? cap?.error ?? null
          : devices.length === 0
            ? 'Hubungkan Laptop Companion untuk menjalankan CLI lokal.'
            : `Laptop companion sedang offline (${picked?.device_name ?? devices[0]!.device_name}).`,
      });
    }
    return results;
  }

  async revokeDevice(userId: string, deviceId: string): Promise<AgentDevicePublic> {
    const nowIso = new Date(this.nowFn()).toISOString();
    const updatedDoc = await this.runTx(async (tx) => {
      const doc = await tx.getDoc<AgentDeviceDoc>(COLLECTIONS.agentDevices, deviceId);
      if (!doc || doc.user_id !== userId) {
        throw new AgentQueueError(404, 'Perangkat tidak ditemukan.');
      }
      const next: Partial<AgentDeviceDoc> = {
        status: 'revoked',
        revoked_at: nowIso,
      };
      await tx.updateDoc<AgentDeviceDoc>(COLLECTIONS.agentDevices, deviceId, next);
      return { ...doc, ...next };
    });

    // Requeue any jobs currently claimed/running on this revoked device
    const claimedJobs = await this.query<AgentJobDoc>(COLLECTIONS.agentJobs, {
      filters: [
        { field: 'user_id', op: '==', value: userId },
        { field: 'status', op: 'in', value: ['claimed', 'running'] },
      ],
    });
    for (const entry of claimedJobs) {
      if (entry.data.claimed_by_device_id !== deviceId) continue;
      await this.store.updateDoc<AgentJobDoc>(COLLECTIONS.agentJobs, entry.id, {
        status: 'queued',
        claimed_by_device_id: null,
        claimed_by_device_name: null,
        claim_token_hash: null,
        lease_expires_at: null,
        progress_text: 'Menunggu perangkat companion lain…',
        updated_at: nowIso,
      });
    }

    const pub = toPublicDevice(updatedDoc, this.nowFn());
    this.callbacks?.onDeviceUpdated?.(pub);
    return pub;
  }

  /* ------------------------------------------------------------------------
   * Outbound Job Queue
   * ------------------------------------------------------------------------ */

  async enqueueJob(params: {
    user_id: string;
    target_kind: 'application' | 'onboarding';
    application_id: string | null;
    stage: AgentJobStage;
    pipeline_chain?: AgentJobStage[];
    ai_config: { cli: 'codex' | 'agy'; model: string };
    prompt: string;
    web_search?: boolean;
    timeout_ms?: number;
    assets?: AgentJobAsset[];
    context_meta?: Record<string, unknown>;
    target_device_id?: string | null;
    max_attempts?: number;
  }): Promise<AgentJobDoc> {
    if (Buffer.byteLength(params.prompt, 'utf-8') > MAX_JOB_PROMPT_BYTES) {
      throw new AgentQueueError(400, 'Ukuran prompt melebihi batas 512 KB.');
    }
    const spec = getStageSchemaSpec(params.stage);
    const nowIso = new Date(this.nowFn()).toISOString();
    const id = `job_${crypto.randomBytes(8).toString('hex')}`;
    const job: AgentJobDoc = {
      id,
      user_id: params.user_id,
      target_kind: params.target_kind,
      application_id: params.application_id,
      stage: params.stage,
      pipeline_chain: params.pipeline_chain ?? [],
      ai_config: params.ai_config,
      status: 'queued',
      target_device_id: params.target_device_id ?? null,
      claimed_by_device_id: null,
      claimed_by_device_name: null,
      claim_token_hash: null,
      lease_expires_at: null,
      attempt: 0,
      max_attempts: params.max_attempts ?? 2,
      payload: {
        prompt: params.prompt,
        schema_name: spec.schema_name,
        schema_json: spec.schema_json,
        record_string_paths: spec.record_string_paths,
        web_search: Boolean(params.web_search),
        timeout_ms: Math.min(300_000, Math.max(30_000, params.timeout_ms ?? 180_000)),
        assets: params.assets ?? [],
        ...(params.context_meta ? { context_meta: params.context_meta } : {}),
      },
      progress_text: 'Menunggu laptop companion terhubung…',
      last_log_seq: 0,
      result_inline: null,
      result_storage_key: null,
      error_code: null,
      error_message: null,
      created_at: nowIso,
      updated_at: nowIso,
      claimed_at: null,
      completed_at: null,
      cancel_requested_at: null,
    };

    await this.store.setDoc<AgentJobDoc>(COLLECTIONS.agentJobs, id, job);
    return job;
  }

  async reclaimExpiredJobs(userId: string): Promise<number> {
    const nowIso = new Date(this.nowFn()).toISOString();
    const active = await this.query<AgentJobDoc>(COLLECTIONS.agentJobs, {
      filters: [
        { field: 'user_id', op: '==', value: userId },
        { field: 'status', op: 'in', value: ['claimed', 'running'] },
      ],
      limit: 20,
    });
    let changed = 0;
    for (const entry of active) {
      const job = entry.data;
      if (!job.lease_expires_at || job.lease_expires_at > nowIso) continue;
      if (job.cancel_requested_at) {
        await this.store.updateDoc<AgentJobDoc>(COLLECTIONS.agentJobs, job.id, {
          status: 'cancelled',
          claim_token_hash: null,
          lease_expires_at: null,
          completed_at: nowIso,
          updated_at: nowIso,
        });
        await this.callbacks?.onJobCancelled?.(job);
        changed++;
        continue;
      }
      if (job.attempt < job.max_attempts) {
        await this.store.updateDoc<AgentJobDoc>(COLLECTIONS.agentJobs, job.id, {
          status: 'queued',
          claimed_by_device_id: null,
          claimed_by_device_name: null,
          claim_token_hash: null,
          lease_expires_at: null,
          progress_text: 'Koneksi laptop terputus — mengantre ulang…',
          updated_at: nowIso,
        });
      } else {
        const msg = 'Laptop companion tidak merespons hingga batas waktu. Coba lagi atau alihkan ke Cloud AI.';
        await this.store.updateDoc<AgentJobDoc>(COLLECTIONS.agentJobs, job.id, {
          status: 'failed',
          claim_token_hash: null,
          lease_expires_at: null,
          error_code: 'agent_timeout',
          error_message: msg,
          completed_at: nowIso,
          updated_at: nowIso,
        });
        await this.callbacks?.onJobFailed?.(job, 'agent_timeout', msg);
      }
      changed++;
    }
    return changed;
  }

  async claimNextJob(params: {
    device: AgentDeviceDoc;
    body: AgentJobsNextRequest;
  }): Promise<{
    job: AgentJobDispatch | null;
    cancel_job_ids: string[];
    next_poll_ms: number;
  }> {
    const nowMs = this.nowFn();
    const nowIso = new Date(nowMs).toISOString();
    const { device, body } = params;

    // 1. Merged heartbeat: throttle last_seen_at writes to 60s unless capabilities changed
    const lastSeenMs = new Date(device.last_seen_at).getTime();
    const capsChanged = Boolean(
      body.capabilities &&
        body.capabilities_hash &&
        body.capabilities_hash !== device.capabilities_hash
    );
    const shouldWriteDevice =
      capsChanged ||
      Number.isNaN(lastSeenMs) ||
      nowMs - lastSeenMs >= DEVICE_LAST_SEEN_THROTTLE_MS;

    if (shouldWriteDevice) {
      const patch: Partial<AgentDeviceDoc> = {
        last_seen_at: nowIso,
        ...(body.bridge_version ? { bridge_version: body.bridge_version } : {}),
        ...(body.capabilities ? { capabilities: body.capabilities } : {}),
        ...(body.capabilities_hash ? { capabilities_hash: body.capabilities_hash } : {}),
      };
      await this.store.updateDoc<AgentDeviceDoc>(COLLECTIONS.agentDevices, device.id, patch);
      this.callbacks?.onDeviceUpdated?.(toPublicDevice({ ...device, ...patch }, nowMs));
    }

    // 2. Extend active job lease if provided & report cancellation
    const cancelJobIds: string[] = [];
    if (body.active_job) {
      const active = await this.store.getDoc<AgentJobDoc>(COLLECTIONS.agentJobs, body.active_job.id);
      if (
        active &&
        active.claimed_by_device_id === device.id &&
        active.claim_token_hash &&
        timingSafeHexEqual(active.claim_token_hash, sha256Hex(body.active_job.claim_token))
      ) {
        if (active.cancel_requested_at) {
          cancelJobIds.push(active.id);
        } else if (active.status === 'claimed' || active.status === 'running') {
          await this.store.updateDoc<AgentJobDoc>(COLLECTIONS.agentJobs, active.id, {
            lease_expires_at: new Date(nowMs + JOB_LEASE_MS).toISOString(),
            updated_at: nowIso,
          });
        }
      }
      return { job: null, cancel_job_ids: cancelJobIds, next_poll_ms: 5_000 };
    }

    // 3. Reclaim expired leases lazily
    await this.reclaimExpiredJobs(device.user_id);

    // 4. Find oldest queued job matching this user (and optional device pin)
    const candidates = await this.query<AgentJobDoc>(COLLECTIONS.agentJobs, {
      filters: [
        { field: 'user_id', op: '==', value: device.user_id },
        { field: 'status', op: '==', value: 'queued' },
      ],
      orderBy: { field: 'created_at', direction: 'asc' },
      limit: 5,
    });

    for (const candidate of candidates) {
      const rawClaimToken = crypto.randomBytes(24).toString('base64url');
      const leaseIso = new Date(nowMs + JOB_LEASE_MS).toISOString();

      const claimed = await this.runTx(async (tx) => {
        const freshDevice = await tx.getDoc<AgentDeviceDoc>(COLLECTIONS.agentDevices, device.id);
        if (!freshDevice || freshDevice.status !== 'active') {
          throw new AgentQueueError(401, 'Perangkat sudah dicabut.');
        }
        const freshJob = await tx.getDoc<AgentJobDoc>(COLLECTIONS.agentJobs, candidate.id);
        if (!freshJob || freshJob.status !== 'queued' || freshJob.cancel_requested_at) {
          return null;
        }
        if (freshJob.target_device_id && freshJob.target_device_id !== device.id) {
          return null;
        }
        const updated: AgentJobDoc = {
          ...freshJob,
          status: 'claimed',
          claimed_by_device_id: device.id,
          claimed_by_device_name: device.device_name,
          claim_token_hash: sha256Hex(rawClaimToken),
          claimed_at: nowIso,
          lease_expires_at: leaseIso,
          attempt: freshJob.attempt + 1,
          progress_text: `Dijalankan di ${device.device_name}…`,
          updated_at: nowIso,
        };
        await tx.setDoc<AgentJobDoc>(COLLECTIONS.agentJobs, freshJob.id, updated);
        return updated;
      });

      if (!claimed) continue;

      const blobDriver = resolveBlobDriver();
      const signedAssets = await Promise.all(
        claimed.payload.assets.map(async (asset) => ({
          ...asset,
          download_url:
            blobDriver === 'gdrive' || blobDriver === 'firestore'
              ? `${this.getPublicAppUrl()}/api/agent/jobs/${encodeURIComponent(claimed.id)}/asset?key=${encodeURIComponent(asset.storage_key)}`
              : await getBlobSignedReadUrl(asset.storage_key, 5 * 60_000),
        }))
      );

      return {
        job: {
          id: claimed.id,
          claim_token: rawClaimToken,
          target_kind: claimed.target_kind,
          stage: claimed.stage,
          ai_config: claimed.ai_config,
          payload: {
            ...claimed.payload,
            assets: signedAssets,
          },
          lease_expires_at: leaseIso,
        },
        cancel_job_ids: cancelJobIds,
        next_poll_ms: 5_000,
      };
    }

    return { job: null, cancel_job_ids: cancelJobIds, next_poll_ms: 30_000 };
  }

  async appendJobLog(params: {
    device: AgentDeviceDoc;
    jobId: string;
    req: AgentJobLogRequest;
  }): Promise<{ ok: true; cancel: boolean; lease_expires_at: string }> {
    const nowMs = this.nowFn();
    const nowIso = new Date(nowMs).toISOString();
    const leaseIso = new Date(nowMs + JOB_LEASE_MS).toISOString();

    return this.runTx(async (tx) => {
      const freshDevice = await tx.getDoc<AgentDeviceDoc>(COLLECTIONS.agentDevices, params.device.id);
      if (!freshDevice || freshDevice.status !== 'active') {
        throw new AgentQueueError(401, 'Perangkat sudah dicabut.');
      }
      const job = await tx.getDoc<AgentJobDoc>(COLLECTIONS.agentJobs, params.jobId);
      if (!job || job.user_id !== params.device.user_id) {
        throw new AgentQueueError(404, 'Job tidak ditemukan.');
      }
      if (
        job.claimed_by_device_id !== params.device.id ||
        !job.claim_token_hash ||
        !timingSafeHexEqual(job.claim_token_hash, sha256Hex(params.req.claim_token)) ||
        (job.status !== 'claimed' && job.status !== 'running')
      ) {
        throw new AgentQueueError(409, 'Claim token tidak valid atau job sudah diambil ulang.');
      }

      await tx.updateDoc<AgentJobDoc>(COLLECTIONS.agentJobs, job.id, {
        status: 'running',
        progress_text: params.req.progress_text,
        last_log_seq: Math.max(job.last_log_seq, params.req.seq),
        lease_expires_at: leaseIso,
        updated_at: nowIso,
      });

      return {
        ok: true as const,
        cancel: Boolean(job.cancel_requested_at),
        lease_expires_at: leaseIso,
      };
    });
  }

  async completeJob(params: {
    device: AgentDeviceDoc;
    jobId: string;
    req: AgentJobResultRequest;
  }): Promise<{ ok: true; next_job_id?: string }> {
    const nowMs = this.nowFn();
    const nowIso = new Date(nowMs).toISOString();

    if (params.req.result_inline) {
      const bytes = Buffer.byteLength(JSON.stringify(params.req.result_inline), 'utf-8');
      if (bytes > MAX_INLINE_RESULT_BYTES) {
        throw new AgentQueueError(400, 'Ukuran result_inline melebihi batas 500 KB.');
      }
    }

    const committed = await this.runTx(async (tx) => {
      const freshDevice = await tx.getDoc<AgentDeviceDoc>(COLLECTIONS.agentDevices, params.device.id);
      if (!freshDevice || freshDevice.status !== 'active') {
        throw new AgentQueueError(401, 'Perangkat sudah dicabut.');
      }
      const job = await tx.getDoc<AgentJobDoc>(COLLECTIONS.agentJobs, params.jobId);
      if (!job || job.user_id !== params.device.user_id) {
        throw new AgentQueueError(404, 'Job tidak ditemukan.');
      }
      if (
        job.claimed_by_device_id !== params.device.id ||
        !job.claim_token_hash ||
        !timingSafeHexEqual(job.claim_token_hash, sha256Hex(params.req.claim_token)) ||
        (job.status !== 'claimed' && job.status !== 'running')
      ) {
        throw new AgentQueueError(409, 'Claim token tidak valid atau job sudah diambil ulang.');
      }

      if (params.req.status === 'cancelled' || job.cancel_requested_at) {
        await tx.updateDoc<AgentJobDoc>(COLLECTIONS.agentJobs, job.id, {
          status: 'cancelled',
          claim_token_hash: null,
          lease_expires_at: null,
          completed_at: nowIso,
          updated_at: nowIso,
        });
        return { kind: 'cancelled' as const, job };
      }

      if (params.req.status === 'failed') {
        const errCode: ErrorCode = params.req.error_code ?? 'generic';
        const errMsg = params.req.error_message || 'Eksekusi CLI lokal gagal.';
        await tx.updateDoc<AgentJobDoc>(COLLECTIONS.agentJobs, job.id, {
          status: 'failed',
          claim_token_hash: null,
          lease_expires_at: null,
          error_code: errCode,
          error_message: errMsg,
          completed_at: nowIso,
          updated_at: nowIso,
        });
        return { kind: 'failed' as const, job, errCode, errMsg };
      }

      // Validate succeeded payload server-side with canonical Zod schema
      const spec = getStageSchemaSpec(job.stage);
      const hydrated = hydrateRecordStrings(
        params.req.result_inline ?? {},
        job.payload.record_string_paths ?? spec.record_string_paths
      );
      const validated = spec.zodSchema.safeParse(hydrated);
      if (!validated.success) {
        const errMsg = `Output AI tidak sesuai schema ${spec.schema_name}: ${validated.error.issues[0]?.message ?? 'invalid'}`;
        await tx.updateDoc<AgentJobDoc>(COLLECTIONS.agentJobs, job.id, {
          status: 'failed',
          claim_token_hash: null,
          lease_expires_at: null,
          error_code: 'generic',
          error_message: errMsg,
          completed_at: nowIso,
          updated_at: nowIso,
        });
        return { kind: 'failed' as const, job, errCode: 'generic' as const, errMsg };
      }

      await tx.updateDoc<AgentJobDoc>(COLLECTIONS.agentJobs, job.id, {
        status: 'succeeded',
        result_inline: validated.data as Record<string, unknown>,
        claim_token_hash: null,
        lease_expires_at: null,
        progress_text: 'Selesai',
        completed_at: nowIso,
        updated_at: nowIso,
      });
      return {
        kind: 'succeeded' as const,
        job,
        parsed: validated.data as Record<string, unknown>,
      };
    });

    if (committed.kind === 'cancelled') {
      await this.callbacks?.onJobCancelled?.(committed.job);
      return { ok: true };
    }
    if (committed.kind === 'failed') {
      await this.callbacks?.onJobFailed?.(committed.job, committed.errCode, committed.errMsg);
      return { ok: true };
    }
    const nextJob = await this.callbacks?.onJobSucceeded?.(committed.job, committed.parsed);
    return {
      ok: true,
      ...(nextJob && typeof nextJob === 'object' && 'id' in nextJob ? { next_job_id: nextJob.id } : {}),
    };
  }

  async cancelJobs(params: {
    userId: string;
    targetKind: 'application' | 'onboarding';
    applicationId?: string;
  }): Promise<number> {
    const nowIso = new Date(this.nowFn()).toISOString();
    const active = await this.query<AgentJobDoc>(COLLECTIONS.agentJobs, {
      filters: [
        { field: 'user_id', op: '==', value: params.userId },
        { field: 'status', op: 'in', value: ['queued', 'claimed', 'running'] },
      ],
    });
    let cancelled = 0;
    for (const entry of active) {
      const j = entry.data;
      if (j.target_kind !== params.targetKind) continue;
      if (params.applicationId && j.application_id !== params.applicationId) continue;

      if (j.status === 'queued') {
        await this.store.updateDoc<AgentJobDoc>(COLLECTIONS.agentJobs, j.id, {
          status: 'cancelled',
          cancel_requested_at: nowIso,
          completed_at: nowIso,
          updated_at: nowIso,
        });
        await this.callbacks?.onJobCancelled?.(j);
      } else {
        await this.store.updateDoc<AgentJobDoc>(COLLECTIONS.agentJobs, j.id, {
          cancel_requested_at: nowIso,
          updated_at: nowIso,
        });
      }
      cancelled++;
    }
    return cancelled;
  }

  async getJobAsset(params: {
    device: AgentDeviceDoc;
    jobId: string;
    claimToken: string;
    storageKey: string;
  }): Promise<BlobWithMeta | null> {
    if (params.device.status !== 'active') {
      throw new AgentQueueError(403, 'Perangkat telah dicabut atau tidak aktif.');
    }
    const job = await this.store.getDoc<AgentJobDoc>(COLLECTIONS.agentJobs, params.jobId);
    if (!job) {
      throw new AgentQueueError(404, 'Job tidak ditemukan.');
    }
    if (job.claimed_by_device_id !== params.device.id) {
      throw new AgentQueueError(403, 'Job bukan milik perangkat ini.');
    }
    if (job.status !== 'claimed' && job.status !== 'running') {
      throw new AgentQueueError(409, `Job tidak dalam status aktif (${job.status}).`);
    }
    if (
      !job.claim_token_hash ||
      !timingSafeHexEqual(job.claim_token_hash, sha256Hex(params.claimToken))
    ) {
      throw new AgentQueueError(403, 'Claim token tidak valid.');
    }
    const allowed = job.payload.assets.some((a) => a.storage_key === params.storageKey);
    if (!allowed) {
      throw new AgentQueueError(403, 'Asset tidak terdaftar pada job ini.');
    }
    return getBlobWithMeta(params.storageKey);
  }
}
