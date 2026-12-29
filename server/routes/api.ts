import fs from 'node:fs';
import path from 'node:path';
import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import { cors } from 'hono/cors';
import { waitUntil } from '@vercel/functions';
import type {
  AiEngineModule,
  AiPipelineCallbacks,
  AiPipelineContext,
  AiStageConfig,
  DocumentVersionRecord,
  ErrorCode,
  MasterBundle,
  MasterSnapshot,
  PdfEngineModule,
  PortfolioOverrides,
  TailoredCv,
} from '../../shared/types.js';
import {
  AddOnboardingTextSourceSchema,
  AiStageConfigSchema,
  ApplySelectedRequestSchema,
  AuthLoginRequestSchema,
  AuthSetupRequestSchema,
  CreateApplicationRequestSchema,
  DocTypeSchema,
  ImportOnboardingRequestSchema,
  MarkAppliedSchema,
  MasterBundleSchema,
  OnboardingSourceTypeSchema,
  PartialAppSettingsSchema,
  ProcessQueuedApplicationsRequestSchema,
  RetryStageRequestSchema,
  RunIterateRequestSchema,
  SaveDocumentSchema,
  SaveFollowUpDraftSchema,
  UpdateApplicationStatusSchema,
  UpdateMasterDocumentsSchema,
  UpdateOnboardingDraftSchema,
} from '../../shared/schemas.js';
import {
  AUTH_COOKIE_NAME,
  AuthError,
  buildClearSessionCookie,
  buildSessionCookie,
  parseCookieHeader,
  type AuthService,
} from '../auth/auth.js';
import type { JobHuntingRepo } from '../db/repo.js';
import { sseHub } from '../sse.js';
import {
  buildChatGptEditPrompt,
  buildMasterSynthesisPrompt,
  parseAndValidateChatGptImport,
  parseOnboardingFileSource,
  parseOnboardingTextOrUrlSource,
  runMasterSynthesis,
} from '../ai/index.js';
import {
  AgentQueueService,
  DEVICE_TOKEN_PREFIX,
  isLocalBridgeCli,
} from '../agent/queue.js';
import { chainNextApplicationStage } from '../agent/chaining.js';
import { createAgentRouter } from './agent.js';
import {
  getMasterPdfOutputPath,
  getPdfOutputPath,
  parseDataUrl,
  saveJsonArtifact,
  saveSourceScreenshot,
} from '../storage/files.js';
import { deleteOnboardingFile } from '../storage/onboarding-files.js';
import {
  decodeBlobPath,
  deleteBlob,
  encodeBlobPath,
  getBlobWithMeta,
  inferMimeType,
  isBlobPath,
  putBlob,
  shouldUseRemoteBlobStore,
} from '../storage/blob-store.js';

async function persistSourceScreenshot(
  slug: string,
  filename: string,
  buffer: Buffer
): Promise<string> {
  if (shouldUseRemoteBlobStore()) {
    const safeExt = path.extname(filename || '.png').toLowerCase() || '.png';
    const allowedExt = ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp'];
    const ext = allowedExt.includes(safeExt) ? safeExt : '.png';
    const baseName =
      path
        .basename(filename || 'screenshot', safeExt)
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 32) || 'screenshot';
    const storedName = `${baseName}_${Date.now()}${ext}`;
    const ref = await putBlob({
      storageKey: `applications/${slug}/source/${storedName}`,
      buffer,
      mimeType: inferMimeType(storedName, 'image/png'),
      filename: storedName,
    });
    return encodeBlobPath(ref.storage_key);
  }
  return saveSourceScreenshot(slug, filename, buffer);
}

export interface ApiDependencies {
  localWorkspace?: boolean;
  repo: JobHuntingRepo;
  auth: AuthService;
  aiEngine: AiEngineModule;
  pdfEngine: PdfEngineModule;
}

function getErrorCodeFromError(err: unknown): ErrorCode {
  if (err && typeof err === 'object') {
    const rec = err as { error_code?: string; code?: string; name?: string };
    const code = rec.error_code ?? rec.code;
    if (
      code === 'login_wall' ||
      code === 'unreadable' ||
      code === 'model_unavailable' ||
      code === 'generic'
    ) {
      return code;
    }
    if (rec.name === 'ModelUnavailableError') return 'model_unavailable';
  }
  return 'generic';
}

function getSafeFilenamePart(value: string): string {
  return value
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40) || 'application';
}

function isValidLocalPath(p: string): boolean {
  return Boolean(p && fs.existsSync(p));
}

const API_KEY_MASK = '********';

function maskApiKeys(keys: { vercel_gateway_key: string; gemini_api_key: string; openai_api_key: string }) {
  return {
    vercel_gateway_key: keys.vercel_gateway_key ? API_KEY_MASK : '',
    gemini_api_key: keys.gemini_api_key ? API_KEY_MASK : '',
    openai_api_key: keys.openai_api_key ? API_KEY_MASK : '',
  };
}

function mergeMaskedApiKeys(
  existing: { vercel_gateway_key: string; gemini_api_key: string; openai_api_key: string },
  incoming?: { vercel_gateway_key?: string; gemini_api_key?: string; openai_api_key?: string }
) {
  if (!incoming) return existing;
  return {
    vercel_gateway_key:
      incoming.vercel_gateway_key !== undefined && incoming.vercel_gateway_key !== API_KEY_MASK
        ? incoming.vercel_gateway_key
        : existing.vercel_gateway_key,
    gemini_api_key:
      incoming.gemini_api_key !== undefined && incoming.gemini_api_key !== API_KEY_MASK
        ? incoming.gemini_api_key
        : existing.gemini_api_key,
    openai_api_key:
      incoming.openai_api_key !== undefined && incoming.openai_api_key !== API_KEY_MASK
        ? incoming.openai_api_key
        : existing.openai_api_key,
  };
}

function isRemoteHost(): boolean {
  return Boolean(process.env.VERCEL || process.env.K_SERVICE);
}

function buildAllowedOrigins(): Set<string> {
  const allowed = new Set<string>();
  const envList = process.env.ALLOWED_ORIGINS ?? '';
  for (const part of envList.split(',')) {
    const trimmed = part.trim().replace(/\/+$/, '');
    if (trimmed) allowed.add(trimmed);
  }
  const pub = process.env.PUBLIC_APP_URL?.trim().replace(/\/+$/, '');
  if (pub) allowed.add(pub);
  const vercelUrl = process.env.VERCEL_URL?.trim();
  if (vercelUrl) {
    allowed.add(vercelUrl.startsWith('http') ? vercelUrl.replace(/\/+$/, '') : `https://${vercelUrl}`);
  }
  if (!isRemoteHost()) {
    allowed.add('http://localhost:5173');
    allowed.add('http://127.0.0.1:5173');
    allowed.add('http://localhost:3456');
    allowed.add('http://127.0.0.1:3456');
  }
  return allowed;
}

function extractSessionToken(cookieHeader: string | undefined, authHeader: string | undefined): string | null {
  const cookies = parseCookieHeader(cookieHeader);
  if (cookies[AUTH_COOKIE_NAME] && !cookies[AUTH_COOKIE_NAME]!.startsWith(DEVICE_TOKEN_PREFIX)) {
    return cookies[AUTH_COOKIE_NAME]!;
  }
  if (authHeader && authHeader.toLowerCase().startsWith('bearer ')) {
    const bearer = authHeader.slice(7).trim();
    if (bearer && !bearer.startsWith(DEVICE_TOKEN_PREFIX)) {
      return bearer;
    }
  }
  return null;
}

function isHttpsRequest(protoHeader: string | undefined, url: string): boolean {
  if (protoHeader && protoHeader.split(',')[0].trim().toLowerCase() === 'https') {
    return true;
  }
  return url.startsWith('https://');
}

export function createApiApp(deps: ApiDependencies): Hono {
  const { repo, auth, aiEngine, pdfEngine } = deps;
  const app = new Hono();

  // Track per-application background job queues to avoid race conditions
  const appQueues = new Map<string, Promise<void>>();

  function enqueueAppJob(
    appId: string,
    stageName: string,
    task: () => Promise<void>
  ): void {
    const prev = appQueues.get(appId) ?? Promise.resolve();
    const next = prev
      .catch(() => {
        // Keep queue alive even after a prior failed job
      })
      .then(async () => {
        try {
          await task();
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          const errorCode = getErrorCodeFromError(err);
          const existing = await repo.getApplication(appId);
          if (existing) {
            const updated = await repo.updateApplication(appId, {
              substatus: 'error',
              error_stage: existing.error_stage || stageName,
              error_code: errorCode,
              error_message: message,
              activity_text: null,
            });
            const log = await repo.addActivityLog(appId, `Kendala (${stageName}): ${message}`);
            sseHub.emit('application:updated', updated, appId);
            sseHub.emit('activity:added', log, appId);
          }
        }
      });
    appQueues.set(appId, next);
    if (process.env.VERCEL) {
      try {
        waitUntil(next);
      } catch {
        // Fallback safely when running outside Vercel request lifecycle (e.g. unit tests)
      }
    }
  }

  let onboardingQueue: Promise<void> = Promise.resolve();

  function enqueueOnboardingJob(
    restoreStatus: 'not_started' | 'reviewing' | 'ready',
    task: () => Promise<void>
  ): void {
    const next = onboardingQueue
      .catch(() => {
        // Keep queue alive even after a prior failed job
      })
      .then(async () => {
        try {
          await task();
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          const failed = await repo.updateOnboardingState({
            status: restoreStatus,
            activity_text: null,
            error_message: message,
          });
          sseHub.emit('onboarding:updated', failed);
        }
      });
    onboardingQueue = next;
    if (process.env.VERCEL) {
      try {
        waitUntil(next);
      } catch {
        // Fallback safely when running outside Vercel request lifecycle (e.g. unit tests)
      }
    }
  }

  async function buildAiContext(appId: string, oidcToken?: string): Promise<AiPipelineContext> {
    const application = await repo.getApplication(appId);
    if (!application) throw new Error('Application not found');

    const [snapshot, masterDocs, settings, latestCv, latestPortfolio, runs, contacts] =
      await Promise.all([
        repo.getApplicationMasterSnapshot(appId),
        repo.getMasterDocuments(),
        repo.getSettings(),
        repo.getLatestDocument<TailoredCv>(appId, 'cv'),
        repo.getLatestDocument<PortfolioOverrides>(appId, 'portfolio'),
        repo.listIterateRuns(appId),
        repo.listContacts(appId),
      ]);

    const masterSnapshot: MasterSnapshot = snapshot ?? {
      master_cv: masterDocs.master_cv,
      master_fact_bank: masterDocs.master_fact_bank,
      master_portfolio: masterDocs.master_portfolio,
    };

    const callbacks: AiPipelineCallbacks = {
      async onStatus(patch) {
        const updated = await repo.updateApplication(appId, patch);
        sseHub.emit('application:updated', updated, appId);
      },
      async onLog(message) {
        const log = await repo.addActivityLog(appId, message);
        sseHub.emit('activity:added', log, appId);
      },
      async onSaveDoc({ doc_type, content, created_by }) {
        const saved = await repo.saveDocumentVersion({
          application_id: appId,
          doc_type,
          content,
          created_by,
        });
        sseHub.emit('documents:updated', { doc_type, version: saved }, appId);
        return saved;
      },
      async onSaveIterateRun({ cli, model, feedback }) {
        const run = await repo.saveIterateRun({
          application_id: appId,
          cli,
          model,
          feedback,
        });
        sseHub.emit('iterate:completed', run, appId);
        return run;
      },
      async onMarkFeedbackApplied(itemIds) {
        const latestRun = (await repo.listIterateRuns(appId))[0];
        await repo.markFeedbackItemsApplied(itemIds, latestRun?.id);
      },
      async onSaveContacts(nextContacts) {
        const saved = await repo.replaceContacts(appId, nextContacts);
        sseHub.emit('contacts:updated', saved, appId);
        return saved;
      },
      async onSaveFollowUpDraft({ contact_id, drafts }) {
        const saved = await repo.saveFollowUpDraft({
          application_id: appId,
          contact_id,
          drafts,
        });
        sseHub.emit('followup:updated', saved, appId);
        return saved;
      },
      onEmit(type, payload) {
        sseHub.emit(type, payload, appId);
      },
    };

    return {
      application,
      masterSnapshot,
      settings,
      oidcToken: oidcToken || undefined,
      latestCv,
      latestPortfolio,
      latestIterateRun: runs[0] ?? null,
      contacts,
      callbacks,
      saveArtifact(filename, data) {
        return saveJsonArtifact(application.slug, filename, data);
      },
    };
  }

  if (deps.localWorkspace) {
    // A local workspace has no session cookie. Only serve its own browser origin.
    app.use('*', async (c, next) => {
      const host = c.req.header('host') ?? '';
      const origin = c.req.header('origin');
      const site = c.req.header('sec-fetch-site');
      if (!/^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(host) ||
          (origin && origin !== 'http://' + host) ||
          (site && site !== 'same-origin' && site !== 'none')) {
        return c.text('Local workspace only', 403);
      }
      c.header('X-Frame-Options', 'DENY');
      if (c.req.path === '/api/auth/status') return c.json({ localWorkspace: true });
      if (c.req.path.startsWith('/api/auth/')) return c.notFound();
      return next();
    });
  } else {
    const allowedOrigins = buildAllowedOrigins();
    app.use('/api/agent/*', cors({ credentials: false, origin: (origin) => (origin && allowedOrigins.has(origin) ? origin : null) }));
    app.use('/api/*', async (c, next) => {
      if (c.req.path.startsWith('/api/agent/')) return next();
      return cors({
        credentials: true,
        origin: (origin) => (origin && allowedOrigins.has(origin) ? origin : null),
      })(c, next);
    });
  }

  /* ------------------------------------------------------------------------
   * Outbound Go Companion Bridge Queue & Router (/api/agent/*)
   * ------------------------------------------------------------------------ */

  const agentQueue: AgentQueueService = new AgentQueueService(repo.getStore(), {
    callbacks: {
      onDeviceUpdated(device) {
        sseHub.emit('companion:updated', device);
      },
      async onJobFailed(job, errorCode, errorMessage) {
        if (job.target_kind === 'onboarding') {
          const current = await repo.getOnboardingState();
          const failed = await repo.updateOnboardingState({
            status: current.draft ? 'reviewing' : 'not_started',
            activity_text: null,
            error_message: errorMessage,
            active_job_id: null,
            active_device_id: null,
            active_device_name: null,
            queued_at: null,
          });
          sseHub.emit('onboarding:updated', failed);
          return;
        }
        if (job.application_id) {
          // Soft-fail rule: if company research fails with non-model_unavailable error and write_docs is chained,
          // save partial fallback and continue tailoring CV/Portfolio automatically.
          if (
            job.stage === 'research' &&
            errorCode !== 'model_unavailable' &&
            job.pipeline_chain.includes('write_docs')
          ) {
            const appRow = await repo.getApplication(job.application_id);
            if (appRow?.job_data) {
              const partialCompany = {
                company_name: appRow.job_data.company_name || appRow.company_name,
                industry: '',
                summary: '',
                products_services: [],
                target_customers: [],
                sources: [],
                partial: true,
                notes: errorMessage,
              };
              await repo.updateApplication(job.application_id, { company_data: partialCompany });
              await repo.addActivityLog(
                job.application_id,
                `Riset perusahaan sebagian (${errorMessage}) — lanjut menyusun dokumen.`
              );
              await chainNextApplicationStage({
                repo,
                agentQueue,
                completedJob: job,
                overrideCompanyData: partialCompany,
              });
              return;
            }
          }
          const updated = await repo.updateApplication(job.application_id, {
            substatus: 'error',
            error_stage: job.stage,
            error_code: errorCode,
            error_message: errorMessage,
            activity_text: null,
            active_job_id: null,
            active_device_id: null,
            active_device_name: null,
            queued_at: null,
          });
          const log = await repo.addActivityLog(job.application_id, `Kendala (${job.stage}): ${errorMessage}`);
          sseHub.emit('application:updated', updated, job.application_id);
          sseHub.emit('activity:added', log, job.application_id);
        }
      },
      async onJobCancelled(job) {
        if (job.target_kind === 'onboarding') {
          const current = await repo.getOnboardingState();
          const next = await repo.updateOnboardingState({
            status: current.draft ? 'reviewing' : 'not_started',
            activity_text: null,
            active_job_id: null,
            active_device_id: null,
            active_device_name: null,
            queued_at: null,
          });
          sseHub.emit('onboarding:updated', next);
          return;
        }
        if (job.application_id) {
          const existing = await repo.getApplication(job.application_id);
          if (existing) {
            const updated = await repo.updateApplication(job.application_id, {
              substatus: existing.stage === 'review' ? 'waiting' : 'idle',
              activity_text: null,
              active_job_id: null,
              active_device_id: null,
              active_device_name: null,
              queued_at: null,
            });
            const log = await repo.addActivityLog(job.application_id, `Tugas ${job.stage} dibatalkan.`);
            sseHub.emit('application:updated', updated, job.application_id);
            sseHub.emit('activity:added', log, job.application_id);
          }
        }
      },
      async onJobSucceeded(job, parsed): Promise<import('../../shared/types.js').AgentJobDoc | null> {
        if (job.target_kind === 'onboarding' && job.stage === 'master_synthesis') {
          const { MasterSynthesisResultSchema } = await import('../../shared/schemas.js');
          const result = MasterSynthesisResultSchema.parse(parsed);
          const saved = await repo.saveOnboardingDraft(result, 'reviewing');
          const cleared = await repo.updateOnboardingState({
            active_job_id: null,
            active_device_id: null,
            active_device_name: null,
            queued_at: null,
          });
          sseHub.emit('onboarding:updated', cleared ?? saved);
          return null;
        }
        if (!job.application_id) return null;

        const appId = job.application_id;
        if (job.stage === 'extract') {
          const extracted = parsed as import('../../shared/types.js').ExtractedJob;
          if (extracted.status !== 'ok') {
            const errCode: ErrorCode = extracted.status === 'login_wall' ? 'login_wall' : 'unreadable';
            const updated = await repo.updateApplication(appId, {
              substatus: 'error',
              error_stage: 'extract_research',
              error_code: errCode,
              error_message: extracted.error_reason || 'Lowongan tidak dapat dibaca.',
              activity_text: null,
              active_job_id: null,
              active_device_id: null,
              active_device_name: null,
              queued_at: null,
            });
            sseHub.emit('application:updated', updated, appId);
            return null;
          }
          await repo.updateApplication(appId, {
            role_title: extracted.role_title || 'Role',
            company_name: extracted.company_name || 'Company',
            job_data: extracted,
            activity_text: 'Meriset perusahaan di laptop companion…',
          });
          if (job.pipeline_chain.length > 0) {
            return chainNextApplicationStage({
              repo,
              agentQueue,
              completedJob: job,
              overrideJobData: extracted,
            });
          }
        } else if (job.stage === 'research') {
          const companyData = parsed as import('../../shared/types.js').CompanyResearch;
          await repo.updateApplication(appId, {
            company_data: companyData,
            activity_text: 'Menyusun CV & Portfolio di laptop companion…',
          });
          if (job.pipeline_chain.length > 0) {
            return chainNextApplicationStage({
              repo,
              agentQueue,
              completedJob: job,
              overrideCompanyData: companyData,
            });
          }
        } else if (job.stage === 'write_docs') {
          const docs = parsed as import('../../shared/types.js').TailoredDocsResult;
          await repo.saveDocumentVersion({ application_id: appId, doc_type: 'cv', content: docs.cv as unknown as Record<string, unknown>, created_by: 'ai_initial' });
          await repo.saveDocumentVersion({ application_id: appId, doc_type: 'portfolio', content: docs.portfolio_overrides as unknown as Record<string, unknown>, created_by: 'ai_initial' });
          const updated = await repo.updateApplication(appId, {
            stage: 'review',
            substatus: 'waiting',
            waiting_action: 'Review dokumen',
            activity_text: null,
            error_stage: null,
            error_message: null,
            error_code: null,
            active_job_id: null,
            active_device_id: null,
            active_device_name: null,
            queued_at: null,
          });
          sseHub.emit('application:updated', updated, appId);
          return null;
        } else if (job.stage === 'motivation_letter') {
          const saved = await repo.saveDocumentVersion({ application_id: appId, doc_type: 'motivation_letter', content: parsed, created_by: 'ai_initial' });
          sseHub.emit('documents:updated', { doc_type: 'motivation_letter', version: saved }, appId);
        } else if (job.stage === 'iterate') {
          const run = await repo.saveIterateRun({
            application_id: appId,
            cli: job.ai_config.cli,
            model: job.ai_config.model,
            feedback: parsed as import('../../shared/types.js').IterateFeedback,
          });
          sseHub.emit('iterate:completed', run, appId);
        } else if (job.stage === 'apply_revision') {
          const rev = parsed as import('../../shared/types.js').ApplyRevisionResult;
          await repo.saveDocumentVersion({ application_id: appId, doc_type: 'cv', content: rev.cv as unknown as Record<string, unknown>, created_by: 'ai_revision' });
          await repo.saveDocumentVersion({ application_id: appId, doc_type: 'portfolio', content: rev.portfolio_overrides as unknown as Record<string, unknown>, created_by: 'ai_revision' });
        } else if (job.stage === 'contact_research') {
          const res = parsed as import('../../shared/types.js').ContactsResult;
          const safe = (res.contacts ?? []).filter((ct) => /^https?:\/\//i.test(ct.source_url));
          const saved = await repo.replaceContacts(appId, safe);
          sseHub.emit('contacts:updated', saved, appId);
        } else if (job.stage === 'followup_drafts') {
          const saved = await repo.saveFollowUpDraft({
            application_id: appId,
            contact_id: (job.payload.context_meta?.contact_id as string | null) ?? null,
            drafts: parsed as import('../../shared/types.js').FollowUpDrafts,
          });
          sseHub.emit('followup:updated', saved, appId);
        }

        // Clear active remote state if no chained next stage
        const appRow = await repo.getApplication(appId);
        if (appRow && job.pipeline_chain.length === 0) {
          const updated = await repo.updateApplication(appId, {
            substatus: appRow.stage === 'review' ? 'waiting' : 'idle',
            activity_text: null,
            active_job_id: null,
            active_device_id: null,
            active_device_name: null,
            queued_at: null,
          });
          sseHub.emit('application:updated', updated, appId);
        }
        return null;
      },
    },
  });

  const agentRouter = createAgentRouter({
    agentQueue,
    resolveSessionUser: async (c) => {
      const token = extractSessionToken(c.req.header('cookie'), c.req.header('authorization'));
      return auth.verifySession(token);
    },
  });

  /* ------------------------------------------------------------------------
   * Public Health & Auth Endpoints
   * ------------------------------------------------------------------------ */

  app.get('/api/health', (c) => {
    return c.json({ ok: true, timestamp: new Date().toISOString() });
  });

  app.route('/api/agent', agentRouter);

  app.get('/api/auth/status', async (c) => {
    const token = extractSessionToken(c.req.header('cookie'), c.req.header('authorization'));
    const [initialized, user, rateLimit] = await Promise.all([
      auth.isInitialized(),
      auth.verifySession(token),
      auth.getRateLimitState(),
    ]);
    return c.json({
      initialized,
      authenticated: Boolean(user),
      user,
      rate_limit: rateLimit,
    });
  });

  app.post('/api/auth/setup', async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = AuthSetupRequestSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid setup input' }, 400);
    }

    try {
      const result = await auth.setup(parsed.data.username, parsed.data.password);
      const secure = isHttpsRequest(c.req.header('x-forwarded-proto'), c.req.url);
      c.header('Set-Cookie', buildSessionCookie(result.sessionToken, secure));
      return c.json({ user: result.user, rate_limit: result.rateLimit }, 201);
    } catch (err) {
      if (err instanceof AuthError) {
        return c.json({ error: err.message, rate_limit: err.rateLimit }, err.status);
      }
      return c.json({ error: err instanceof Error ? err.message : 'Setup failed' }, 500);
    }
  });

  app.post('/api/auth/login', async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = AuthLoginRequestSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid login input' }, 400);
    }

    try {
      const result = await auth.login(parsed.data.username, parsed.data.password);
      const secure = isHttpsRequest(c.req.header('x-forwarded-proto'), c.req.url);
      c.header('Set-Cookie', buildSessionCookie(result.sessionToken, secure));
      return c.json({ user: result.user, rate_limit: result.rateLimit });
    } catch (err) {
      if (err instanceof AuthError) {
        const payload: Record<string, unknown> = {
          error: err.message,
          rate_limit: err.rateLimit,
        };
        if (err.rateLimit?.locked_until) {
          payload.locked_until = err.rateLimit.locked_until;
          payload.retry_after_seconds = err.rateLimit.retry_after_seconds;
        }
        return c.json(payload, err.status);
      }
      return c.json({ error: err instanceof Error ? err.message : 'Login failed' }, 500);
    }
  });

  app.post('/api/auth/logout', async (c) => {
    const token = extractSessionToken(c.req.header('cookie'), c.req.header('authorization'));
    await auth.logout(token);
    const secure = isHttpsRequest(c.req.header('x-forwarded-proto'), c.req.url);
    c.header('Set-Cookie', buildClearSessionCookie(secure));
    return c.json({ ok: true });
  });

  /* ------------------------------------------------------------------------
   * Auth Guard Middleware — protects ALL remaining /api/* routes (incl. SSE & PDFs)
   * ------------------------------------------------------------------------ */

  app.use('/api/*', async (c, next) => {
    const p = c.req.path;
    if (
      deps.localWorkspace ||
      p === '/api/health' ||
      p.startsWith('/api/auth/') ||
      p.startsWith('/api/agent/')
    ) {
      return next();
    }
    const token = extractSessionToken(c.req.header('cookie'), c.req.header('authorization'));
    const user = await auth.verifySession(token);
    if (!user) {
      return c.json({ error: 'Unauthorized — silakan login terlebih dahulu.' }, 401);
    }
    return next();
  });

  /* ------------------------------------------------------------------------
   * SSE Real-Time Events
   * ------------------------------------------------------------------------ */

  app.get('/api/events', (c) => {
    // Vercel serverless functions time out on long-lived SSE streams; signal polling mode immediately
    if (process.env.VERCEL) {
      return new Response('event: mode\ndata: {"mode":"poll"}\n\n', {
        status: 200,
        headers: {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'close',
        },
      });
    }

    return streamSSE(c, async (stream) => {
      await stream.writeSSE({
        event: 'connected',
        data: JSON.stringify({
          type: 'connected',
          payload: { ok: true },
          timestamp: new Date().toISOString(),
        }),
      });

      const unsubscribe = sseHub.subscribe((event) => {
        void stream
          .writeSSE({
            event: event.type,
            data: JSON.stringify(event),
          })
          .catch(() => {
            unsubscribe();
          });
      });

      let closed = false;
      stream.onAbort(() => {
        closed = true;
        unsubscribe();
      });

      // Keepalive heartbeat every 20s
      while (!closed) {
        await stream.sleep(20000);
        if (closed) break;
        try {
          await stream.writeSSE({
            event: 'ping',
            data: JSON.stringify({ t: Date.now() }),
          });
        } catch {
          break;
        }
      }
      unsubscribe();
    });
  });

  /* ------------------------------------------------------------------------
   * Applications CRUD & Lifecycle
   * ------------------------------------------------------------------------ */

  app.get('/api/applications', async (c) => {
    return c.json({ applications: await repo.listApplications() });
  });

  function queuedRolePlaceholder(sourceType: 'link' | 'screenshot', sourceValue: string): string {
    if (sourceType === 'screenshot') return 'Screenshot (belum diproses)';
    try {
      const u = new URL(sourceValue);
      const lastSeg = u.pathname.replace(/\/+$/, '').split('/').filter(Boolean).pop();
      if (lastSeg && lastSeg.length >= 3 && !/^\d+$/.test(lastSeg)) {
        const cleaned = decodeURIComponent(lastSeg).replace(/[-_]+/g, ' ').trim();
        return cleaned.length > 52 ? `${cleaned.slice(0, 49)}…` : cleaned;
      }
      return 'Lowongan (belum diproses)';
    } catch {
      return 'Lowongan (belum diproses)';
    }
  }

  function isQueuedApp(appRec: { stage: string; substatus: string; job_data: unknown }): boolean {
    return appRec.stage === 'prepare' && appRec.substatus === 'idle' && !appRec.job_data;
  }

  async function checkIntakeReadiness(params: {
    aiOverride?: AiStageConfig;
    oidcToken?: string;
    userId?: string | null;
  }): Promise<{ onboardingReady: boolean; aiReady: boolean; deferReason: string | null }> {
    const onboardingState = await repo.getOnboardingState();
    const onboardingReady = onboardingState.status === 'ready';

    if (process.env.AI_RUNNER_MODE === 'mock') {
      return {
        onboardingReady,
        aiReady: true,
        deferReason: onboardingReady ? null : 'Disimpan di antrian · menunggu setup Master',
      };
    }

    const settings = await repo.getSettings();
    const effectiveConfig = params.aiOverride ?? settings.ai_stages.extract_research;
    let aiReady = false;
    try {
      const discovery = await aiEngine.discoverAiClis(false, {
        apiKeys: settings.ai_api_keys,
        oidcToken: params.oidcToken,
      });
      if (isLocalBridgeCli(effectiveConfig.cli)) {
        const localInfo = discovery.clis.find((cli) => cli.cli === effectiveConfig.cli);
        if (localInfo?.installed) {
          aiReady = true;
        } else if (params.userId) {
          const devices = await agentQueue.listDevices(params.userId);
          aiReady = devices.some(
            (d) =>
              d.status === 'active' &&
              d.online &&
              d.capabilities.clis.some((cli) => cli.id === effectiveConfig.cli && cli.installed)
          );
        }
      } else {
        aiReady = Boolean(discovery.clis.find((cli) => cli.cli === effectiveConfig.cli)?.installed);
      }
    } catch {
      aiReady = false;
    }

    let deferReason: string | null = null;
    if (!onboardingReady && !aiReady) {
      deferReason = 'Disimpan di antrian · menunggu setup Master & akses CLI';
    } else if (!aiReady) {
      deferReason = 'Disimpan di antrian · menunggu akses CLI / API Key';
    } else if (!onboardingReady) {
      deferReason = 'Disimpan di antrian · menunggu setup Master';
    }
    return { onboardingReady, aiReady, deferReason };
  }

  app.post('/api/applications', async (c) => {
    const oidcToken = c.req.header('x-vercel-oidc-token') || undefined;
    const contentType = c.req.header('content-type') ?? '';
    let sourceType: 'link' | 'screenshot' = 'link';
    let sourceUrl = '';
    let screenshotBuffer: Buffer | null = null;
    let screenshotFilename = 'screenshot.png';
    let aiOverride: AiStageConfig | undefined;
    let deferProcessing: boolean | undefined;

    if (contentType.includes('multipart/form-data')) {
      const formData = await c.req.formData();
      const rawType = String(formData.get('source_type') ?? '');
      const rawUrl = String(formData.get('source_url') ?? '').trim();
      const rawOverride = formData.get('ai_override');
      const rawDefer = formData.get('defer_processing');
      const fileEntry = formData.get('screenshot') ?? formData.get('file');

      if (typeof rawDefer === 'string') {
        if (rawDefer === 'true' || rawDefer === '1') deferProcessing = true;
        else if (rawDefer === 'false' || rawDefer === '0') deferProcessing = false;
      }

      if (fileEntry && typeof fileEntry !== 'string') {
        sourceType = 'screenshot';
        screenshotFilename = fileEntry.name || 'screenshot.png';
        const ab = await fileEntry.arrayBuffer();
        screenshotBuffer = Buffer.from(ab);
      } else if (rawType === 'screenshot') {
        return c.json({ error: 'File screenshot wajib diunggah.' }, 400);
      } else {
        sourceType = 'link';
        sourceUrl = rawUrl;
      }

      if (typeof rawOverride === 'string' && rawOverride.trim()) {
        try {
          const parsed = AiStageConfigSchema.safeParse(JSON.parse(rawOverride));
          if (parsed.success) {
            aiOverride = parsed.data;
          }
        } catch {
          return c.json({ error: 'Invalid ai_override JSON' }, 400);
        }
      }
    } else {
      const body = await c.req.json().catch(() => null);
      const parsed = CreateApplicationRequestSchema.safeParse(body);
      if (!parsed.success) {
        return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid request' }, 400);
      }
      sourceType = parsed.data.source_type;
      sourceUrl = parsed.data.source_url?.trim() ?? '';
      aiOverride = parsed.data.ai_override;
      deferProcessing = parsed.data.defer_processing;

      if (sourceType === 'screenshot' && parsed.data.screenshot_data_url) {
        try {
          const img = parseDataUrl(parsed.data.screenshot_data_url);
          screenshotBuffer = img.buffer;
          screenshotFilename = parsed.data.screenshot_filename || `screenshot${img.ext}`;
        } catch (err) {
          return c.json({ error: err instanceof Error ? err.message : 'Invalid image' }, 400);
        }
      }
    }

    if (sourceType === 'link' && !sourceUrl) {
      return c.json({ error: 'Link lowongan wajib diisi.' }, 400);
    }
    if (sourceType === 'screenshot' && !screenshotBuffer) {
      return c.json({ error: 'File screenshot wajib diunggah.' }, 400);
    }

    const token = extractSessionToken(c.req.header('cookie'), c.req.header('authorization'));
    const sessionUser = deps.localWorkspace ? { id: 'local' } : await auth.verifySession(token);
    const shouldCheckReadiness = deferProcessing === undefined;
    const readiness = shouldCheckReadiness
      ? await checkIntakeReadiness({ aiOverride, oidcToken, userId: sessionUser?.id ?? null })
      : null;

    const shouldQueueOnly =
      deferProcessing === true ||
      (deferProcessing === undefined && Boolean(readiness?.deferReason));

    const sourceValue = sourceType === 'link' ? sourceUrl : screenshotFilename;
    const application = await repo.createApplication({
      source_type: sourceType,
      source_value: sourceValue,
      role_title: shouldQueueOnly ? queuedRolePlaceholder(sourceType, sourceValue) : undefined,
    });

    let finalApp = application;
    if (screenshotBuffer) {
      const savedPath = await persistSourceScreenshot(application.slug, screenshotFilename, screenshotBuffer);
      finalApp = await repo.updateApplication(application.id, {
        screenshot_path: savedPath,
        source_value: screenshotFilename,
      });
    }

    if (shouldQueueOnly) {
      const queuedReason =
        readiness?.deferReason || 'Disimpan di antrian · siap diproses';
      const queuedApp = await repo.updateApplication(finalApp.id, {
        substatus: 'idle',
        waiting_action: 'Belum diproses',
        activity_text: queuedReason,
        error_code: null,
        error_message: null,
        error_stage: null,
      });
      await repo.addActivityLog(queuedApp.id, queuedReason);
      sseHub.emit('application:created', queuedApp, queuedApp.id);
      return c.json({ application: queuedApp, queued: true }, 201);
    }

    const initialRunning = await repo.updateApplication(finalApp.id, {
      substatus: 'running',
      waiting_action: null,
      activity_text: 'Memulai pemrosesan lowongan…',
      error_code: null,
      error_message: null,
      error_stage: null,
    });

    sseHub.emit('application:created', initialRunning, initialRunning.id);

    enqueueAppJob(initialRunning.id, 'extract_research', async () => {
      const ctx = await buildAiContext(initialRunning.id, oidcToken);
      await aiEngine.runIntakeAndGenerate(ctx, aiOverride);
    });

    return c.json({ application: initialRunning, queued: false }, 201);
  });

  app.post('/api/applications/process-queued', async (c) => {
    const oidcToken = c.req.header('x-vercel-oidc-token') || undefined;
    const body = await c.req.json().catch(() => ({}));
    const parsed = ProcessQueuedApplicationsRequestSchema.safeParse(body);
    const aiOverride = parsed.success ? parsed.data.ai_override : undefined;
    const idFilter = parsed.success && parsed.data.ids?.length ? new Set(parsed.data.ids) : null;

    const allApps = await repo.listApplications();
    const targets = allApps.filter((a) => isQueuedApp(a) && (!idFilter || idFilter.has(a.id)));
    if (targets.length === 0) {
      return c.json({ started_count: 0, applications: [] });
    }

    const started: typeof targets = [];
    for (const target of targets) {
      await repo.refreshMasterSnapshot(target.id);
      const updated = await repo.updateApplication(target.id, {
        substatus: 'running',
        waiting_action: null,
        activity_text: 'Memulai pemrosesan dari antrian…',
        error_code: null,
        error_message: null,
        error_stage: null,
      });
      const log = await repo.addActivityLog(target.id, 'Pemrosesan dimulai dari antrian');
      sseHub.emit('application:updated', updated, target.id);
      sseHub.emit('activity:added', log, target.id);
      started.push(updated);

      enqueueAppJob(target.id, 'extract_research', async () => {
        const ctx = await buildAiContext(target.id, oidcToken);
        await aiEngine.runIntakeAndGenerate(ctx, aiOverride);
      });
    }

    return c.json({ started_count: started.length, applications: started }, 202);
  });

  app.get('/api/applications/:id', async (c) => {
    const detail = await repo.getApplicationDetail(c.req.param('id'));
    if (!detail) return c.json({ error: 'Application not found' }, 404);
    return c.json(detail);
  });

  app.delete('/api/applications/:id', async (c) => {
    const appId = c.req.param('id');
    const existing = await repo.getApplication(appId);
    const ok = await repo.deleteApplication(appId);
    if (!ok) return c.json({ error: 'Application not found' }, 404);
    if (existing?.screenshot_path && isBlobPath(existing.screenshot_path)) {
      await deleteBlob(existing.screenshot_path);
    }
    return c.json({ ok: true });
  });

  // Upload replacement screenshot (e.g. login_wall recovery on the same row)
  app.post('/api/applications/:id/screenshot', async (c) => {
    const appId = c.req.param('id');
    const oidcToken = c.req.header('x-vercel-oidc-token') || undefined;
    const existing = await repo.getApplication(appId);
    if (!existing) return c.json({ error: 'Application not found' }, 404);

    const contentType = c.req.header('content-type') ?? '';
    let buffer: Buffer | null = null;
    let filename = 'screenshot.png';
    let aiOverride: AiStageConfig | undefined;

    if (contentType.includes('multipart/form-data')) {
      const formData = await c.req.formData();
      const fileEntry = formData.get('screenshot') ?? formData.get('file');
      if (fileEntry && typeof fileEntry !== 'string') {
        filename = fileEntry.name || 'screenshot.png';
        buffer = Buffer.from(await fileEntry.arrayBuffer());
      }
      const rawOverride = formData.get('ai_override');
      if (typeof rawOverride === 'string' && rawOverride.trim()) {
        try {
          const parsed = AiStageConfigSchema.safeParse(JSON.parse(rawOverride));
          if (parsed.success) {
            aiOverride = parsed.data;
          }
        } catch {
          // ignore
        }
      }
    } else {
      const body = (await c.req.json().catch(() => null)) as {
        screenshot_data_url?: string;
        screenshot_filename?: string;
        ai_override?: AiStageConfig;
      } | null;
      if (body?.screenshot_data_url) {
        const img = parseDataUrl(body.screenshot_data_url);
        buffer = img.buffer;
        filename = body.screenshot_filename || `screenshot${img.ext}`;
      }
      aiOverride = body?.ai_override;
    }

    if (!buffer) {
      return c.json({ error: 'File screenshot wajib diunggah.' }, 400);
    }

    const savedPath = await persistSourceScreenshot(existing.slug, filename, buffer);
    const updated = await repo.updateApplication(appId, {
      screenshot_path: savedPath,
      substatus: 'running',
      activity_text: 'Membaca screenshot pengganti…',
      error_code: null,
      error_message: null,
      error_stage: null,
    });
    const log = await repo.addActivityLog(appId, 'Screenshot pengganti diunggah');
    sseHub.emit('application:updated', updated, appId);
    sseHub.emit('activity:added', log, appId);

    enqueueAppJob(appId, 'extract_research', async () => {
      const ctx = await buildAiContext(appId, oidcToken);
      await aiEngine.runIntakeAndGenerate(ctx, aiOverride);
    });

    return c.json({ application: updated });
  });

  app.post('/api/applications/:id/retry', async (c) => {
    const appId = c.req.param('id');
    const oidcToken = c.req.header('x-vercel-oidc-token') || undefined;
    const existing = await repo.getApplication(appId);
    if (!existing) return c.json({ error: 'Application not found' }, 404);

    const body = await c.req.json().catch(() => ({}));
    const parsed = RetryStageRequestSchema.safeParse(body);
    const aiOverride = parsed.success ? parsed.data.ai_override : undefined;

    const wasQueued = isQueuedApp(existing) && !existing.error_stage;
    if (wasQueued) {
      await repo.refreshMasterSnapshot(appId);
    }

    const updated = await repo.updateApplication(appId, {
      substatus: 'running',
      waiting_action: null,
      activity_text: wasQueued ? 'Memulai pemrosesan dari antrian…' : 'Mengulang tahap yang gagal…',
      error_code: null,
      error_message: null,
    });
    const log = await repo.addActivityLog(
      appId,
      wasQueued
        ? 'Pemrosesan dimulai dari antrian'
        : `Retry dijalankan (${existing.error_stage || existing.stage})`
    );
    sseHub.emit('application:updated', updated, appId);
    sseHub.emit('activity:added', log, appId);

    enqueueAppJob(appId, existing.error_stage || 'extract_research', async () => {
      const ctx = await buildAiContext(appId, oidcToken);
      if (wasQueued) {
        await aiEngine.runIntakeAndGenerate(ctx, aiOverride);
      } else {
        await aiEngine.retryFailedStage(ctx, aiOverride);
      }
    });

    return c.json({ ok: true, application: updated });
  });

  app.patch('/api/applications/:id/status', async (c) => {
    const appId = c.req.param('id');
    const body = await c.req.json().catch(() => null);
    const parsed = UpdateApplicationStatusSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid status' }, 400);
    }

    try {
      const updated = await repo.updateManualStatus(
        appId,
        parsed.data.stage,
        parsed.data.outcome ?? null
      );
      sseHub.emit('application:updated', updated, appId);
      const logs = await repo.listActivityLogs(appId);
      if (logs[0]) sseHub.emit('activity:added', logs[0], appId);
      return c.json({ application: updated });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'Failed to update status' }, 400);
    }
  });

  /* ------------------------------------------------------------------------
   * Documents, Motivation Letter, Iterate & Apply Selected
   * ------------------------------------------------------------------------ */

  app.put('/api/applications/:id/documents/:docType', async (c) => {
    const appId = c.req.param('id');
    const docTypeParsed = DocTypeSchema.safeParse(c.req.param('docType'));
    if (!docTypeParsed.success) {
      return c.json({ error: 'Invalid docType' }, 400);
    }
    const existing = await repo.getApplication(appId);
    if (!existing) return c.json({ error: 'Application not found' }, 404);

    const body = await c.req.json().catch(() => null);
    const parsed = SaveDocumentSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid document payload' }, 400);
    }

    const version = await repo.saveDocumentVersion({
      application_id: appId,
      doc_type: docTypeParsed.data,
      content: parsed.data.content,
      created_by: 'manual_edit',
    });

    const labelMap = {
      cv: 'CV',
      portfolio: 'Portfolio',
      motivation_letter: 'Motivation Letter',
    };
    const log = await repo.addActivityLog(
      appId,
      `${labelMap[docTypeParsed.data]} diedit manual (v${version.version_num})`
    );
    sseHub.emit('documents:updated', { doc_type: docTypeParsed.data, version }, appId);
    sseHub.emit('activity:added', log, appId);

    return c.json({ version });
  });

  app.post('/api/applications/:id/motivation-letter', async (c) => {
    const appId = c.req.param('id');
    const oidcToken = c.req.header('x-vercel-oidc-token') || undefined;
    const existing = await repo.getApplication(appId);
    if (!existing) return c.json({ error: 'Application not found' }, 404);

    const body = await c.req.json().catch(() => ({}));
    const parsed = RunIterateRequestSchema.safeParse(body);
    const aiOverride = parsed.success ? parsed.data.ai_override : undefined;

    const updated = await repo.updateApplication(appId, {
      substatus: 'running',
      activity_text: 'Membuat Motivation Letter…',
      error_code: null,
      error_message: null,
    });
    sseHub.emit('application:updated', updated, appId);

    enqueueAppJob(appId, 'motivation_letter', async () => {
      const ctx = await buildAiContext(appId, oidcToken);
      await aiEngine.runMotivationLetter(ctx, aiOverride);
      const after = await repo.updateApplication(appId, {
        substatus: existing.stage === 'review' ? 'waiting' : 'idle',
        waiting_action: existing.stage === 'review' ? 'Review dokumen' : existing.waiting_action,
        activity_text: null,
      });
      sseHub.emit('application:updated', after, appId);
    });

    return c.json({ ok: true });
  });

  app.post('/api/applications/:id/iterate', async (c) => {
    const appId = c.req.param('id');
    const oidcToken = c.req.header('x-vercel-oidc-token') || undefined;
    const existing = await repo.getApplication(appId);
    if (!existing) return c.json({ error: 'Application not found' }, 404);

    const body = await c.req.json().catch(() => ({}));
    const parsed = RunIterateRequestSchema.safeParse(body);
    const aiOverride = parsed.success ? parsed.data.ai_override : undefined;

    const updated = await repo.updateApplication(appId, {
      substatus: 'running',
      activity_text: 'Meninjau dokumen (Iterate)…',
      error_code: null,
      error_message: null,
      error_stage: null,
    });
    sseHub.emit('application:updated', updated, appId);

    enqueueAppJob(appId, 'iterate', async () => {
      const ctx = await buildAiContext(appId, oidcToken);
      await aiEngine.runIterate(ctx, aiOverride);
    });

    return c.json({ ok: true });
  });

  app.patch('/api/applications/:id/feedback/:itemId', async (c) => {
    const itemId = c.req.param('itemId');
    const body = (await c.req.json().catch(() => null)) as { selected?: boolean } | null;
    if (typeof body?.selected !== 'boolean') {
      return c.json({ error: 'Field selected (boolean) is required' }, 400);
    }
    const item = await repo.setFeedbackItemSelected(itemId, body.selected);
    if (!item) return c.json({ error: 'Feedback item not found' }, 404);
    return c.json({ item });
  });

  app.post('/api/applications/:id/apply-selected', async (c) => {
    const appId = c.req.param('id');
    const oidcToken = c.req.header('x-vercel-oidc-token') || undefined;
    const existing = await repo.getApplication(appId);
    if (!existing) return c.json({ error: 'Application not found' }, 404);

    const body = await c.req.json().catch(() => null);
    const parsed = ApplySelectedRequestSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid selection' }, 400);
    }

    const updated = await repo.updateApplication(appId, {
      substatus: 'running',
      activity_text: `Menerapkan ${parsed.data.selected_ids.length} saran terpilih…`,
      error_code: null,
      error_message: null,
      error_stage: null,
    });
    sseHub.emit('application:updated', updated, appId);

    enqueueAppJob(appId, 'apply_revision', async () => {
      const ctx = await buildAiContext(appId, oidcToken);
      await aiEngine.runApplySelected(ctx, parsed.data.selected_ids, parsed.data.ai_override);
    });

    return c.json({ ok: true });
  });

  app.post('/api/applications/:id/finalize', async (c) => {
    const appId = c.req.param('id');
    const oidcToken = c.req.header('x-vercel-oidc-token') || undefined;
    try {
      const result = await repo.finalizeApplication(appId);
      sseHub.emit('application:updated', result.application, appId);
      sseHub.emit(
        'documents:updated',
        { finalized: true, cv: result.cvVersion, portfolio: result.portfolioVersion },
        appId
      );
      const logs = await repo.listActivityLogs(appId);
      if (logs[0]) sseHub.emit('activity:added', logs[0], appId);

      // Automatically start public contact research in background
      enqueueAppJob(appId, 'contact_research', async () => {
        const ctx = await buildAiContext(appId, oidcToken);
        await aiEngine.runContactResearch(ctx);
      });

      return c.json({ application: result.application });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'Finalize failed' }, 400);
    }
  });

  app.post('/api/applications/:id/mark-applied', async (c) => {
    const appId = c.req.param('id');
    const oidcToken = c.req.header('x-vercel-oidc-token') || undefined;
    const body = await c.req.json().catch(() => ({}));
    const parsed = MarkAppliedSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid date format' }, 400);
    }

    try {
      const updated = await repo.markApplied(appId, parsed.data.applied_at);
      sseHub.emit('application:updated', updated, appId);
      const logs = await repo.listActivityLogs(appId);
      if (logs[0]) sseHub.emit('activity:added', logs[0], appId);

      // Prepare follow-up drafts automatically after Mark as Applied (non-blocking)
      const contacts = await repo.listContacts(appId);
      if (contacts.length > 0) {
        enqueueAppJob(appId, 'followup_drafts', async () => {
          const ctx = await buildAiContext(appId, oidcToken);
          await aiEngine.runFollowUpDrafts(ctx, contacts[0].id);
        });
      }

      return c.json({ application: updated });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'Mark applied failed' }, 400);
    }
  });

  /* ------------------------------------------------------------------------
   * Contacts, Follow-up Drafts
   * ------------------------------------------------------------------------ */

  app.post('/api/applications/:id/contacts/refresh', async (c) => {
    const appId = c.req.param('id');
    const oidcToken = c.req.header('x-vercel-oidc-token') || undefined;
    const existing = await repo.getApplication(appId);
    if (!existing) return c.json({ error: 'Application not found' }, 404);

    const body = await c.req.json().catch(() => ({}));
    const parsed = RunIterateRequestSchema.safeParse(body);
    const aiOverride = parsed.success ? parsed.data.ai_override : undefined;

    enqueueAppJob(appId, 'contact_research', async () => {
      const ctx = await buildAiContext(appId, oidcToken);
      await aiEngine.runContactResearch(ctx, aiOverride);
    });

    return c.json({ ok: true });
  });

  app.post('/api/applications/:id/followup/generate', async (c) => {
    const appId = c.req.param('id');
    const oidcToken = c.req.header('x-vercel-oidc-token') || undefined;
    const existing = await repo.getApplication(appId);
    if (!existing) return c.json({ error: 'Application not found' }, 404);

    const body = (await c.req.json().catch(() => ({}))) as {
      contact_id?: string | null;
      ai_override?: AiStageConfig;
    };

    enqueueAppJob(appId, 'followup_drafts', async () => {
      const ctx = await buildAiContext(appId, oidcToken);
      await aiEngine.runFollowUpDrafts(ctx, body.contact_id ?? null, body.ai_override);
    });

    return c.json({ ok: true });
  });

  app.put('/api/applications/:id/followup', async (c) => {
    const appId = c.req.param('id');
    const existing = await repo.getApplication(appId);
    if (!existing) return c.json({ error: 'Application not found' }, 404);

    const body = await c.req.json().catch(() => null);
    const parsed = SaveFollowUpDraftSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid draft' }, 400);
    }

    const draft = await repo.saveFollowUpDraft({
      application_id: appId,
      contact_id: parsed.data.contact_id ?? null,
      to_email: parsed.data.to_email,
      drafts: {
        email_subject: parsed.data.email_subject,
        email_body: parsed.data.email_body,
        linkedin_message: parsed.data.linkedin_message,
      },
    });
    sseHub.emit('followup:updated', draft, appId);
    return c.json({ draft });
  });

  // Stale clients must not report success for a job that will never run.
  for (const path of ['/api/applications/:id/emails/schedule', '/api/emails/:emailId/reschedule', '/api/settings/test-smtp']) {
    app.post(path, (c) => c.json({ error: 'Penjadwalan dinonaktifkan. Buka draft di Gmail.' }, 410));
  }

  /* ------------------------------------------------------------------------
   * PDF Export & Download Endpoints (No in-app iframe preview)
   * ------------------------------------------------------------------------ */

  app.get('/api/applications/:id/pdf/cv', async (c) => {
    const appId = c.req.param('id');
    const existing = await repo.getApplication(appId);
    if (!existing) return c.json({ error: 'Application not found' }, 404);

    const versionParam = c.req.query('version');
    const allCv = await repo.listDocuments<TailoredCv>(appId, 'cv');
    const version = versionParam
      ? allCv.find((d) => d.version_num === Number(versionParam)) ?? null
      : allCv.find((d) => d.is_final) ?? allCv.at(-1) ?? null;

    if (!version) {
      return c.json({ error: 'CV belum tersedia untuk lamaran ini.' }, 404);
    }

    const outPath = getPdfOutputPath(existing.slug, 'cv', version.version_num, version.is_final);
    try {
      const exported = await pdfEngine.exportCvPdf(version.content, outPath);
      await repo.setDocumentPdfPath(version.id, exported.path);
      const pdfBytes = fs.readFileSync(exported.path);
      const fileName = `CV_${getSafeFilenamePart(existing.company_name)}_${getSafeFilenamePart(existing.role_title)}_v${version.version_num}.pdf`;
      return new Response(pdfBytes, {
        headers: {
          'Content-Type': 'application/pdf',
          'Content-Disposition': `attachment; filename="${fileName}"`,
          'Content-Length': String(pdfBytes.byteLength),
        },
      });
    } catch (err) {
      return c.json(
        { error: `Gagal mengekspor PDF CV: ${err instanceof Error ? err.message : String(err)}` },
        500
      );
    }
  });

  app.get('/api/applications/:id/pdf/portfolio', async (c) => {
    const appId = c.req.param('id');
    const existing = await repo.getApplication(appId);
    if (!existing) return c.json({ error: 'Application not found' }, 404);

    const versionParam = c.req.query('version');
    const allPortfolio = await repo.listDocuments<PortfolioOverrides>(appId, 'portfolio');
    const version: DocumentVersionRecord<PortfolioOverrides> | null = versionParam
      ? allPortfolio.find((d) => d.version_num === Number(versionParam)) ?? null
      : allPortfolio.find((d) => d.is_final) ?? allPortfolio.at(-1) ?? null;

    if (!version) {
      return c.json({ error: 'Portfolio belum tersedia untuk lamaran ini.' }, 404);
    }

    const outPath = getPdfOutputPath(
      existing.slug,
      'portfolio',
      version.version_num,
      version.is_final
    );
    try {
      const exported = await pdfEngine.exportPortfolioPdf(version.content, outPath, false);
      await repo.setDocumentPdfPath(version.id, exported.path);
      const pdfBytes = fs.readFileSync(exported.path);
      const fileName = `Portfolio_${getSafeFilenamePart(existing.company_name)}_${getSafeFilenamePart(existing.role_title)}_v${version.version_num}.pdf`;
      return new Response(pdfBytes, {
        headers: {
          'Content-Type': 'application/pdf',
          'Content-Disposition': `attachment; filename="${fileName}"`,
          'Content-Length': String(pdfBytes.byteLength),
        },
      });
    } catch (err) {
      return c.json(
        { error: `Gagal mengekspor PDF Portfolio: ${err instanceof Error ? err.message : String(err)}` },
        500
      );
    }
  });

  app.get('/api/master/pdf/cv', async (c) => {
    const master = await repo.getMasterDocuments();
    const outPath = getMasterPdfOutputPath('cv');
    try {
      const exported = await pdfEngine.exportCvPdf(master.master_cv, outPath);
      const pdfBytes = fs.readFileSync(exported.path);
      return new Response(pdfBytes, {
        headers: {
          'Content-Type': 'application/pdf',
          'Content-Disposition': 'attachment; filename="Master_CV_Nicholas_Yuwito.pdf"',
          'Content-Length': String(pdfBytes.byteLength),
        },
      });
    } catch (err) {
      return c.json(
        { error: `Gagal mengekspor Master CV PDF: ${err instanceof Error ? err.message : String(err)}` },
        500
      );
    }
  });

  app.get('/api/master/pdf/portfolio', async (c) => {
    const master = await repo.getMasterDocuments();
    const outPath = getMasterPdfOutputPath('portfolio');
    try {
      const exported = await pdfEngine.exportPortfolioPdf(master.master_portfolio, outPath, true);
      const pdfBytes = fs.readFileSync(exported.path);
      return new Response(pdfBytes, {
        headers: {
          'Content-Type': 'application/pdf',
          'Content-Disposition': 'attachment; filename="Master_Portfolio_Nicholas_Yuwito.pdf"',
          'Content-Length': String(pdfBytes.byteLength),
        },
      });
    } catch (err) {
      return c.json(
        { error: `Gagal mengekspor Master Portfolio PDF: ${err instanceof Error ? err.message : String(err)}` },
        500
      );
    }
  });

  /* ------------------------------------------------------------------------
   * Master Documents
   * ------------------------------------------------------------------------ */

  app.get('/api/master', async (c) => {
    return c.json(await repo.getMasterDocuments());
  });

  app.put('/api/master', async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = UpdateMasterDocumentsSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid master data' }, 400);
    }
    const updated = await repo.updateMasterDocuments(parsed.data);
    return c.json(updated);
  });

  /* ------------------------------------------------------------------------
   * Master Onboarding & ChatGPT Option A Sync
   * ------------------------------------------------------------------------ */

  app.get('/api/onboarding', async (c) => {
    return c.json(await repo.getOnboardingState());
  });

  app.post('/api/onboarding/sources', async (c) => {
    const contentType = c.req.header('content-type') ?? '';
    try {
      let source;
      if (contentType.includes('multipart/form-data')) {
        const formData = await c.req.formData();
        const rawType = String(formData.get('source_type') ?? '');
        const parsedType = OnboardingSourceTypeSchema.safeParse(rawType);
        if (!parsedType.success) {
          return c.json({ error: 'source_type tidak valid (gunakan cv, portfolio, linkedin, atau other).' }, 400);
        }
        const rawLabel = formData.get('label');
        const label = typeof rawLabel === 'string' && rawLabel.trim() ? rawLabel.trim() : undefined;
        const fileEntry = formData.get('file');
        if (!fileEntry || typeof fileEntry === 'string' || typeof fileEntry.arrayBuffer !== 'function') {
          return c.json({ error: 'File wajib diunggah.' }, 400);
        }
        const originalName = 'name' in fileEntry && typeof fileEntry.name === 'string' && fileEntry.name.trim()
          ? fileEntry.name
          : 'source';
        const buffer = Buffer.from(await fileEntry.arrayBuffer());
        source = await parseOnboardingFileSource({
          sourceType: parsedType.data,
          originalName,
          mimeType: fileEntry.type || undefined,
          buffer,
          label,
        });
      } else {
        const body = await c.req.json().catch(() => null);
        const parsed = AddOnboardingTextSourceSchema.safeParse(body);
        if (!parsed.success) {
          return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid source input' }, 400);
        }
        source = await parseOnboardingTextOrUrlSource({
          sourceType: parsed.data.source_type,
          inputKind: parsed.data.input_kind,
          text: parsed.data.text,
          url: parsed.data.url,
          label: parsed.data.label,
        });
      }

      const state = await repo.addOnboardingSource(source);
      sseHub.emit('onboarding:updated', state);
      return c.json({ source, state }, 201);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'Gagal memproses sumber onboarding.' }, 400);
    }
  });

  app.delete('/api/onboarding/sources/:sourceId', async (c) => {
    const sourceId = c.req.param('sourceId');
    const { removed, state } = await repo.removeOnboardingSource(sourceId);
    if (!removed) {
      return c.json({ error: 'Sumber tidak ditemukan.' }, 404);
    }
    if (isBlobPath(removed.file_path)) {
      await deleteBlob(removed.file_path);
    } else {
      deleteOnboardingFile(removed.file_path);
    }
    if (removed.image_path && removed.image_path !== removed.file_path) {
      if (isBlobPath(removed.image_path)) {
        await deleteBlob(removed.image_path);
      } else {
        deleteOnboardingFile(removed.image_path);
      }
    }
    sseHub.emit('onboarding:updated', state);
    return c.json({ state });
  });

  app.post('/api/onboarding/generate', async (c) => {
    const oidcToken = c.req.header('x-vercel-oidc-token') || undefined;
    const rawBody = await c.req.text();
    let aiOverride: AiStageConfig | undefined;
    if (rawBody.trim()) {
      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(rawBody);
      } catch {
        return c.json({ error: 'Body JSON tidak valid.' }, 400);
      }
      const parsed = RetryStageRequestSchema.safeParse(parsedJson);
      if (!parsed.success) {
        return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid ai_override' }, 400);
      }
      aiOverride = parsed.data.ai_override;
    }

    const state = await repo.getOnboardingState();
    if (state.status === 'drafting' || state.status === 'waiting_agent') {
      return c.json({ error: 'Sintesis master sedang berjalan atau menunggu laptop companion.' }, 409);
    }
    const hasReadableSource = state.sources.some(
      (s) => s.raw_text.trim().length > 0 || Boolean(s.image_path)
    );
    if (!hasReadableSource) {
      return c.json(
        { error: 'Belum ada sumber terbaca (teks atau gambar). Tambahkan minimal satu sumber dulu.' },
        400
      );
    }

    const settings = await repo.getSettings();
    const effectiveConfig = aiOverride ?? settings.ai_stages.master_synthesis ?? settings.ai_stages.write_docs;

    // On Vercel / Cloud Run remote mode, delegate local CLI (`codex` / `agy`) execution to the Go Companion Bridge queue
    if (!deps.localWorkspace && isRemoteHost() && isLocalBridgeCli(effectiveConfig.cli)) {
      const token = extractSessionToken(c.req.header('cookie'), c.req.header('authorization'));
      const sessionUser = await auth.verifySession(token);
      if (!sessionUser) {
        return c.json({ error: 'Unauthorized' }, 401);
      }
      const prompt = buildMasterSynthesisPrompt(state.sources);
      const job = await agentQueue.enqueueJob({
        user_id: sessionUser.id,
        target_kind: 'onboarding',
        application_id: null,
        stage: 'master_synthesis',
        ai_config: { cli: effectiveConfig.cli, model: effectiveConfig.model },
        prompt,
        timeout_ms: 240_000,
      });
      const queuedState = await repo.updateOnboardingState({
        status: 'waiting_agent',
        activity_text: 'Menunggu laptop companion terhubung…',
        error_message: null,
        active_job_id: job.id,
        active_device_id: null,
        active_device_name: null,
        queued_at: job.created_at,
      });
      sseHub.emit('onboarding:updated', queuedState);
      return c.json({ state: queuedState }, 202);
    }

    const draftingState = await repo.updateOnboardingState({
      status: 'drafting',
      activity_text: 'Menyiapkan sintesis Master dari sumber awal…',
      error_message: null,
      active_job_id: null,
      active_device_id: null,
      active_device_name: null,
      queued_at: null,
    });
    sseHub.emit('onboarding:updated', draftingState);

    const restoreStatus = draftingState.draft ? 'reviewing' : 'not_started';
    enqueueOnboardingJob(restoreStatus, async () => {
      const result = await runMasterSynthesis({
        sources: draftingState.sources,
        settings,
        aiOverride,
        oidcToken,
        onLog: async (msg) => {
          const s = await repo.updateOnboardingState({ activity_text: msg });
          sseHub.emit('onboarding:updated', s);
        },
      });
      const saved = await repo.saveOnboardingDraft(result, 'reviewing');
      sseHub.emit('onboarding:updated', saved);
    });

    return c.json({ state: draftingState }, 202);
  });

  app.get('/api/onboarding/export', async (c) => {
    const rawFormat = c.req.query('format') ?? 'prompt';
    if (rawFormat !== 'prompt' && rawFormat !== 'json') {
      return c.json({ error: 'Parameter format tidak valid (gunakan prompt atau json).' }, 400);
    }
    const rawSource = c.req.query('source') ?? 'draft';
    if (rawSource !== 'draft' && rawSource !== 'master') {
      return c.json({ error: 'Parameter source tidak valid (gunakan draft atau master).' }, 400);
    }

    const state = await repo.getOnboardingState();
    const useDraft = rawSource === 'draft' && state.draft !== null;
    const bundle: MasterBundle = useDraft && state.draft
      ? {
          schema_version: 1,
          master_cv: state.draft.master_cv,
          master_fact_bank: state.draft.master_fact_bank,
          master_portfolio: state.draft.master_portfolio,
        }
      : await repo.getMasterBundle();

    if (rawFormat === 'json') {
      return new Response(JSON.stringify(bundle, null, 2), {
        status: 200,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Disposition': 'attachment; filename="master-bundle.json"',
        },
      });
    }

    const prompt = buildChatGptEditPrompt({
      bundle,
      conflicts: rawSource === 'draft' ? state.draft?.conflicts : undefined,
      missingInfo: rawSource === 'draft' ? state.draft?.missing_info : undefined,
    });
    return c.json({ prompt, filename: 'chatgpt-master-prompt.txt' });
  });

  app.post('/api/onboarding/import', async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = ImportOnboardingRequestSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid import payload' }, 400);
    }

    const rawTarget =
      body && typeof body === 'object' && 'target' in body
        ? (body as { target?: unknown }).target
        : undefined;
    if (rawTarget !== undefined && rawTarget !== 'draft' && rawTarget !== 'master') {
      return c.json({ error: 'Parameter target tidak valid (gunakan draft atau master).' }, 400);
    }
    const target: 'draft' | 'master' = rawTarget === 'master' ? 'master' : 'draft';

    const state = await repo.getOnboardingState();
    const currentBundle: MasterBundle =
      target === 'draft' && state.draft
        ? {
            schema_version: 1,
            master_cv: state.draft.master_cv,
            master_fact_bank: state.draft.master_fact_bank,
            master_portfolio: state.draft.master_portfolio,
          }
        : await repo.getMasterBundle();

    const result = parseAndValidateChatGptImport({
      rawText: parsed.data.raw_text,
      currentBundle,
    });

    if (result.valid && result.bundle && parsed.data.apply) {
      if (target === 'master') {
        await repo.updateMasterDocuments({
          master_cv: result.bundle.master_cv,
          master_fact_bank: result.bundle.master_fact_bank,
          master_portfolio: result.bundle.master_portfolio,
        });
      } else {
        const savedState = await repo.saveOnboardingDraft(
          {
            master_cv: result.bundle.master_cv,
            master_fact_bank: result.bundle.master_fact_bank,
            master_portfolio: result.bundle.master_portfolio,
            conflicts: state.draft?.conflicts ?? [],
            missing_info: state.draft?.missing_info ?? [],
          },
          'reviewing'
        );
        sseHub.emit('onboarding:updated', savedState);
      }
      return c.json({ ...result, applied: true });
    }

    return c.json(result);
  });

  app.put('/api/onboarding/draft', async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = UpdateOnboardingDraftSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid draft payload' }, 400);
    }
    const existing = await repo.getOnboardingState();
    const state = await repo.saveOnboardingDraft(
      {
        master_cv: parsed.data.master_cv,
        master_fact_bank: parsed.data.master_fact_bank,
        master_portfolio: parsed.data.master_portfolio,
        conflicts: parsed.data.conflicts ?? existing.draft?.conflicts ?? [],
        missing_info: parsed.data.missing_info ?? existing.draft?.missing_info ?? [],
      },
      'reviewing'
    );
    sseHub.emit('onboarding:updated', state);
    return c.json({ state });
  });

  app.post('/api/onboarding/finalize', async (c) => {
    const rawBody = await c.req.text();
    let bundle: MasterBundle | undefined;
    if (rawBody.trim()) {
      let body: unknown;
      try {
        body = JSON.parse(rawBody);
      } catch {
        return c.json({ error: 'Body JSON tidak valid.' }, 400);
      }
      if (body && typeof body === 'object' && 'bundle' in body && (body as { bundle?: unknown }).bundle !== undefined) {
        const parsed = MasterBundleSchema.safeParse((body as { bundle: unknown }).bundle);
        if (!parsed.success) {
          return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid master bundle' }, 400);
        }
        bundle = parsed.data;
      }
    }

    const current = await repo.getOnboardingState();
    if (!bundle && !current.draft) {
      return c.json(
        { error: 'Belum ada draft Master untuk difinalisasi. Buat draft atau impor bundle terlebih dahulu.' },
        400
      );
    }

    try {
      const state = await repo.finalizeOnboarding(bundle);
      sseHub.emit('onboarding:updated', state);
      return c.json({ state });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'Finalisasi onboarding gagal.' }, 400);
    }
  });

  app.post('/api/onboarding/reopen', async (c) => {
    const state = await repo.reopenOnboarding();
    sseHub.emit('onboarding:updated', state);
    return c.json({ state });
  });

  app.post('/api/onboarding/skip', async (c) => {
    const state = await repo.skipOnboarding();
    sseHub.emit('onboarding:updated', state);
    return c.json({ state });
  });

  app.post('/api/onboarding/cancel', async (c) => {
    const token = extractSessionToken(c.req.header('cookie'), c.req.header('authorization'));
    const sessionUser = deps.localWorkspace ? { id: 'local' } : await auth.verifySession(token);
    if (!sessionUser) return c.json({ error: 'Unauthorized' }, 401);
    await agentQueue.cancelJobs({ userId: sessionUser.id, targetKind: 'onboarding' });
    const state = await repo.getOnboardingState();
    return c.json({ state });
  });

  app.post('/api/applications/:id/cancel', async (c) => {
    const appId = c.req.param('id');
    const token = extractSessionToken(c.req.header('cookie'), c.req.header('authorization'));
    const sessionUser = deps.localWorkspace ? { id: 'local' } : await auth.verifySession(token);
    if (!sessionUser) return c.json({ error: 'Unauthorized' }, 401);
    await agentQueue.cancelJobs({ userId: sessionUser.id, targetKind: 'application', applicationId: appId });
    const application = await repo.getApplication(appId);
    return c.json({ application });
  });

  /* ------------------------------------------------------------------------
   * Settings & AI Discovery
   * ------------------------------------------------------------------------ */

  app.get('/api/settings', async (c) => {
    const { smtp, ...settings } = await repo.getSettings();
    return c.json({
      ...settings,
      ai_api_keys: maskApiKeys(settings.ai_api_keys),
    });
  });

  app.put('/api/settings', async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = PartialAppSettingsSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid settings' }, 400);
    }
    const existing = await repo.getSettings();
    const { smtp, ai_api_keys, ...patch } = parsed.data;
    const mergedKeys = mergeMaskedApiKeys(existing.ai_api_keys, ai_api_keys);
    const { smtp: _legacy, ...updated } = await repo.updateSettings({
      ...patch,
      ai_api_keys: mergedKeys,
    });
    return c.json({
      ...updated,
      ai_api_keys: maskApiKeys(updated.ai_api_keys),
    });
  });

  app.get('/api/ai/discovery', async (c) => {
    const refresh = c.req.query('refresh') === '1';
    const oidcToken = c.req.header('x-vercel-oidc-token') || undefined;
    try {
      const settings = await repo.getSettings();
      const result = await aiEngine.discoverAiClis(refresh, {
        apiKeys: settings.ai_api_keys,
        oidcToken,
      });
      if (!deps.localWorkspace && isRemoteHost()) {
        const token = extractSessionToken(c.req.header('cookie'), c.req.header('authorization'));
        const sessionUser = await auth.verifySession(token);
        if (sessionUser) {
          const bridgeClis = await agentQueue.getMergedDiscoveryClis(sessionUser.id);
          const merged = [
            ...result.clis.filter((cli) => cli.cli !== 'codex' && cli.cli !== 'agy'),
            ...bridgeClis,
          ];
          return c.json({ ...result, clis: merged });
        }
      }
      return c.json(result);
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : 'AI discovery failed' },
        500
      );
    }
  });

  // Serve screenshot thumbnail preview if requested
  app.get('/api/applications/:id/source-image', async (c) => {
    const appId = c.req.param('id');
    const application = await repo.getApplication(appId);
    if (!application || !application.screenshot_path) {
      return c.json({ error: 'Screenshot not found' }, 404);
    }
    if (isBlobPath(application.screenshot_path)) {
      const blob = await getBlobWithMeta(decodeBlobPath(application.screenshot_path));
      if (!blob) {
        return c.json({ error: 'Screenshot not found' }, 404);
      }
      return new Response(new Uint8Array(blob.buffer), {
        headers: {
          'Content-Type': blob.mimeType,
          'Cache-Control': 'private, max-age=3600',
        },
      });
    }
    if (!isValidLocalPath(application.screenshot_path)) {
      return c.json({ error: 'Screenshot not found' }, 404);
    }
    const ext = path.extname(application.screenshot_path).toLowerCase();
    const mimeMap: Record<string, string> = {
      '.png': 'image/png',
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.webp': 'image/webp',
      '.gif': 'image/gif',
      '.bmp': 'image/bmp',
    };
    const data = fs.readFileSync(application.screenshot_path);
    return new Response(data, {
      headers: {
        'Content-Type': mimeMap[ext] ?? 'application/octet-stream',
        'Cache-Control': 'private, max-age=3600',
      },
    });
  });

  // Expose helpers for testing
  (app as unknown as { __auth?: AuthService; __agentQueue?: AgentQueueService }).__auth = auth;
  (app as unknown as { __auth?: AuthService; __agentQueue?: AgentQueueService }).__agentQueue = agentQueue;

  return app;
}
