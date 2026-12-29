import { existsSync } from 'node:fs';
import { decodeBlobPath, getBlobWithMeta, isBlobPath } from '../storage/blob-store.js';
import {
  ApplyRevisionResultSchema,
  CompanyResearchSchema,
  ContactsResultSchema,
  ExtractedJobSchema,
  FollowUpDraftsSchema,
  IterateFeedbackSchema,
  MotivationLetterSchema,
  TailoredDocsResultSchema,
} from '../../shared/schemas.js';
import type {
  AiPipelineContext,
  AiStage,
  AiStageConfig,
  CompanyResearch,
  ContactRecord,
  DocumentVersionRecord,
  ErrorCode,
  ExtractedJob,
  FollowUpDraftRecord,
  IterateRunRecord,
  MotivationLetter,
  PortfolioOverrides,
  TailoredCv,
} from '../../shared/types.js';
import { ModelUnavailableError } from './discovery.js';
import {
  buildApplyRevisionPrompt,
  buildCompanyResearchPrompt,
  buildContactResearchPrompt,
  buildExtractJobFromImagePrompt,
  buildExtractJobFromTextPrompt,
  buildFollowUpDraftsPrompt,
  buildIteratePrompt,
  buildMotivationLetterPrompt,
  buildWriteDocsPrompt,
} from './prompts.js';
import { runStructuredAi } from './runner.js';

function getStageConfig(
  ctx: AiPipelineContext,
  stage: AiStage,
  aiOverride?: AiStageConfig
): AiStageConfig {
  if (aiOverride && aiOverride.cli && aiOverride.model) {
    return aiOverride;
  }
  return ctx.settings.ai_stages[stage] ?? ctx.settings.ai_stages.write_docs;
}

function classifyError(err: unknown): { code: ErrorCode; message: string } {
  if (err instanceof ModelUnavailableError) {
    return { code: 'model_unavailable', message: err.message };
  }
  if (err && typeof err === 'object' && 'code' in err && (err as { code?: string }).code === 'model_unavailable') {
    return { code: 'model_unavailable', message: err instanceof Error ? err.message : String(err) };
  }
  const message = err instanceof Error ? err.message : String(err);
  if (/login[_\s-]?wall|sign\s+in|auth\s+wall|captcha/i.test(message)) {
    return { code: 'login_wall', message };
  }
  if (/unreadable|could not read|empty content|invalid url/i.test(message)) {
    return { code: 'unreadable', message };
  }
  return { code: 'generic', message };
}

function htmlToPlainText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/tr)\b[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export interface FetchedJobPage {
  status: 'ok' | 'login_wall' | 'unreadable';
  text?: string;
  finalUrl?: string;
  reason?: string;
}

const LOGIN_URL_PATTERNS = [
  /linkedin\.com\/(authwall|login|uas\/login|checkpoint)/i,
  /accounts\.google\.com/i,
  /\/login(\?|$|\/)/i,
  /\/signin(\?|$|\/)/i,
  /\/auth(\?|$|\/)/i,
];

const LOGIN_BODY_PATTERNS = [
  /join linkedin/i,
  /sign in to (view|apply|continue)/i,
  /please sign in/i,
  /verify you are human/i,
  /cf-challenge|cloudflare/i,
  /captcha/i,
  /create an account to view/i,
  /log in to your account to continue/i,
];

/**
 * Fetch a job posting URL and detect auth/login walls or unreadable pages.
 */
export async function fetchJobUrl(url: string): Promise<FetchedJobPage> {
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { status: 'unreadable', reason: 'URL must start with http:// or https://.' };
    }
  } catch {
    return { status: 'unreadable', reason: `Invalid job posting URL: ${url}` };
  }

  // Deterministic shortcut for automated mock tests
  if (process.env.AI_RUNNER_MODE === 'mock') {
    if (/login[-_]?wall|authwall/i.test(url)) {
      return {
        status: 'login_wall',
        finalUrl: url,
        reason: 'Job page requires sign-in (login wall detected). Upload a screenshot instead.',
      };
    }
    if (/unreadable/i.test(url)) {
      return {
        status: 'unreadable',
        finalUrl: url,
        reason: 'Could not read job posting content from URL.',
      };
    }
    return {
      status: 'ok',
      finalUrl: url,
      text: `Role: Business Analyst\nCompany: Sample Corp\nURL: ${url}\nMock job posting content.`,
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);

  try {
    const res = await fetch(parsed.toString(), {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9,id;q=0.8',
      },
    });

    const finalUrl = res.url || parsed.toString();

    if (res.status === 401 || res.status === 403 || res.status === 999) {
      return {
        status: 'login_wall',
        finalUrl,
        reason: `Site blocked automated access (HTTP ${res.status}). Upload a screenshot of the job posting instead.`,
      };
    }

    if (!res.ok) {
      return {
        status: 'unreadable',
        finalUrl,
        reason: `Failed to fetch job URL (HTTP ${res.status}).`,
      };
    }

    const html = await res.text();
    const plainText = htmlToPlainText(html);

    if (LOGIN_URL_PATTERNS.some((re) => re.test(finalUrl))) {
      return {
        status: 'login_wall',
        finalUrl,
        reason: 'Redirected to a login/auth wall. Please upload a screenshot on this row.',
      };
    }

    if (plainText.length < 180) {
      if (LOGIN_BODY_PATTERNS.some((re) => re.test(html))) {
        return {
          status: 'login_wall',
          finalUrl,
          reason: 'Login or verification gate detected. Please upload a screenshot on this row.',
        };
      }
      return {
        status: 'unreadable',
        finalUrl,
        reason: 'Page returned insufficient readable text. It may require JavaScript or login.',
      };
    }

    // Even longer pages can be pure auth walls if they match multiple markers and lack JD keywords
    const loginHits = LOGIN_BODY_PATTERNS.filter((re) => re.test(plainText)).length;
    const hasJdKeywords =
      /(responsibilit|requirement|qualification|persyaratan|tanggung jawab|about the role|apply now|job description|kualifikasi)/i.test(
        plainText
      );
    if (loginHits >= 2 && !hasJdKeywords) {
      return {
        status: 'login_wall',
        finalUrl,
        reason: 'This posting appears to be behind a login or CAPTCHA wall. Upload a screenshot instead.',
      };
    }

    return {
      status: 'ok',
      finalUrl,
      text: plainText,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      status: 'unreadable',
      reason: `Could not fetch job URL: ${msg}`,
    };
  } finally {
    clearTimeout(timer);
  }
}

async function runStageExtract(
  ctx: AiPipelineContext,
  aiOverride?: AiStageConfig
): Promise<ExtractedJob> {
  const cfg = getStageConfig(ctx, 'extract_research', aiOverride);
  await ctx.callbacks.onStatus({
    stage: 'prepare',
    substatus: 'running',
    activity_text: 'Membaca lowongan...',
    waiting_action: null,
    error_stage: null,
    error_message: null,
    error_code: null,
  });

  let prompt: string;
  let imagePaths: string[] = [];

  if (ctx.application.source_type === 'screenshot' || ctx.application.screenshot_path) {
    const imgPath = ctx.application.screenshot_path ?? ctx.application.source_value;
    if (imgPath && isBlobPath(imgPath)) {
      const blob = await getBlobWithMeta(decodeBlobPath(imgPath));
      if (!blob) {
        const err = new Error(`Screenshot file not found in storage: ${imgPath}`);
        (err as { code?: string }).code = 'unreadable';
        throw err;
      }
      imagePaths = [`data:${blob.mimeType};base64,${blob.buffer.toString('base64')}`];
    } else {
      const isDataOrHttp = /^(data:image\/|https?:\/\/)/i.test(imgPath ?? '');
      if (!imgPath || (!isDataOrHttp && process.env.AI_RUNNER_MODE !== 'mock' && !existsSync(imgPath))) {
        const err = new Error(`Screenshot file not found or unreadable: ${imgPath}`);
        (err as { code?: string }).code = 'unreadable';
        throw err;
      }
      imagePaths = [imgPath];
    }
    prompt = buildExtractJobFromImagePrompt({
      imagePath: imgPath,
      sourceLabel: ctx.application.source_value,
    });
  } else {
    const fetched = await fetchJobUrl(ctx.application.source_value);
    if (fetched.status === 'login_wall') {
      const err = new Error(fetched.reason ?? 'Job posting requires login.');
      (err as { code?: string }).code = 'login_wall';
      throw err;
    }
    if (fetched.status === 'unreadable' || !fetched.text) {
      const err = new Error(fetched.reason ?? 'Job posting URL could not be read.');
      (err as { code?: string }).code = 'unreadable';
      throw err;
    }
    prompt = buildExtractJobFromTextPrompt({
      sourceUrl: fetched.finalUrl ?? ctx.application.source_value,
      pageText: fetched.text,
    });
  }

  const res = await runStructuredAi({
    stage: 'extract_research',
    cli: cfg.cli,
    model: cfg.model,
    prompt,
    schema: ExtractedJobSchema,
    schemaName: 'ExtractedJob',
    imagePaths,
    webSearch: false,
    apiKeys: ctx.settings.ai_api_keys,
    oidcToken: ctx.oidcToken,
  });

  if (res.data.status === 'login_wall') {
    const err = new Error(res.data.error_reason ?? 'Job posting is behind a login wall.');
    (err as { code?: string }).code = 'login_wall';
    throw err;
  }
  if (res.data.status === 'unreadable') {
    const err = new Error(res.data.error_reason ?? 'Job posting content could not be read.');
    (err as { code?: string }).code = 'unreadable';
    throw err;
  }

  ctx.saveArtifact?.('job_extracted.json', res.data);
  await ctx.callbacks.onStatus({
    role_title: res.data.role_title || ctx.application.role_title,
    company_name: res.data.company_name || ctx.application.company_name,
    job_data: res.data,
  });
  await ctx.callbacks.onLog('Data lowongan diekstrak');
  return res.data;
}

async function runStageResearch(
  ctx: AiPipelineContext,
  jobData: ExtractedJob,
  aiOverride?: AiStageConfig
): Promise<CompanyResearch> {
  const cfg = getStageConfig(ctx, 'extract_research', aiOverride);
  await ctx.callbacks.onStatus({
    stage: 'prepare',
    substatus: 'running',
    activity_text: `Meriset ${jobData.company_name || 'perusahaan'}...`,
    waiting_action: null,
    error_stage: null,
    error_message: null,
    error_code: null,
  });

  try {
    const res = await runStructuredAi({
      stage: 'extract_research',
      cli: cfg.cli,
      model: cfg.model,
      prompt: buildCompanyResearchPrompt({ jobData }),
      schema: CompanyResearchSchema,
      schemaName: 'CompanyResearch',
      webSearch: true,
      timeoutMs: 120_000,
      apiKeys: ctx.settings.ai_api_keys,
      oidcToken: ctx.oidcToken,
    });

    ctx.saveArtifact?.('company_research.json', res.data);
    await ctx.callbacks.onStatus({ company_data: res.data });
    if (res.data.partial) {
      await ctx.callbacks.onLog('Riset perusahaan sebagian (lanjut dengan data lowongan)');
    } else {
      await ctx.callbacks.onLog('Profil perusahaan ditemukan');
    }
    return res.data;
  } catch (err) {
    // Do NOT swallow model_unavailable errors during explicit model selection!
    if (err instanceof ModelUnavailableError) {
      throw err;
    }
    // Per REQUIREMENTS.md Section 2: if company research fails and JD data is sufficient,
    // mark company info as unavailable/partial and CONTINUE.
    const msg = err instanceof Error ? err.message : String(err);
    const partialFallback: CompanyResearch = {
      company_name: jobData.company_name || ctx.application.company_name,
      industry: '',
      summary: '',
      products_services: [],
      target_customers: [],
      sources: [],
      partial: true,
      notes: `Riset perusahaan gagal sementara (${msg.slice(0, 180)}). Melanjutkan pembuatan dokumen dengan data lowongan yang tersedia.`,
    };
    ctx.saveArtifact?.('company_research.json', partialFallback);
    await ctx.callbacks.onStatus({ company_data: partialFallback });
    await ctx.callbacks.onLog('Riset perusahaan tidak tersedia — lanjut ke dokumen');
    return partialFallback;
  }
}

async function runStageWriteDocs(
  ctx: AiPipelineContext,
  jobData: ExtractedJob,
  companyData: CompanyResearch | null,
  aiOverride?: AiStageConfig
): Promise<void> {
  const cfg = getStageConfig(ctx, 'write_docs', aiOverride);
  await ctx.callbacks.onStatus({
    stage: 'prepare',
    substatus: 'running',
    activity_text: 'Menyusun CV & Portfolio...',
    waiting_action: null,
    error_stage: null,
    error_message: null,
    error_code: null,
  });

  const res = await runStructuredAi({
    stage: 'write_docs',
    cli: cfg.cli,
    model: cfg.model,
    prompt: buildWriteDocsPrompt({
      jobData,
      companyData,
      masterSnapshot: ctx.masterSnapshot,
      writingStyle: ctx.settings.writing_style,
    }),
    schema: TailoredDocsResultSchema,
    schemaName: 'TailoredDocsResult',
    timeoutMs: 240_000,
    apiKeys: ctx.settings.ai_api_keys,
    oidcToken: ctx.oidcToken,
  });

  const cvVersion = await ctx.callbacks.onSaveDoc({
    doc_type: 'cv',
    content: res.data.cv as unknown as Record<string, unknown>,
    created_by: 'ai_initial',
  });
  const portfolioVersion = await ctx.callbacks.onSaveDoc({
    doc_type: 'portfolio',
    content: res.data.portfolio_overrides as unknown as Record<string, unknown>,
    created_by: 'ai_initial',
  });

  ctx.saveArtifact?.('cv_v1.json', res.data.cv);
  ctx.saveArtifact?.('portfolio_v1.json', res.data.portfolio_overrides);

  ctx.callbacks.onEmit('documents:updated', {
    cvVersion: cvVersion.version_num,
    portfolioVersion: portfolioVersion.version_num,
  });
  await ctx.callbacks.onLog('Dokumen dibuat');
  await ctx.callbacks.onStatus({
    stage: 'review',
    substatus: 'waiting',
    activity_text: null,
    waiting_action: 'Review dokumen',
    error_stage: null,
    error_message: null,
    error_code: null,
  });
}

async function handleStageError(
  ctx: AiPipelineContext,
  errorStage: string,
  err: unknown
): Promise<void> {
  const { code, message } = classifyError(err);
  await ctx.callbacks.onStatus({
    substatus: 'error',
    activity_text: null,
    waiting_action: null,
    error_stage: errorStage,
    error_message: message,
    error_code: code,
  });
  await ctx.callbacks.onLog(`Gagal pada tahap ${errorStage}: ${message.slice(0, 140)}`);
}

/**
 * Full intake pipeline:
 * A) Extract job details (URL fetch or screenshot vision)
 * B) Brief company research (partial failure continues cleanly)
 * C) Generate BOTH tailored CV and Portfolio overrides -> Review stage
 */
export async function runIntakeAndGenerate(
  ctx: AiPipelineContext,
  aiOverride?: AiStageConfig
): Promise<void> {
  let currentStage = 'extract';
  try {
    const jobData = await runStageExtract(ctx, aiOverride);
    currentStage = 'research';
    const companyData = await runStageResearch(ctx, jobData, aiOverride);
    currentStage = 'generate';
    await runStageWriteDocs(ctx, jobData, companyData, aiOverride);
  } catch (err) {
    await handleStageError(ctx, currentStage, err);
  }
}

/**
 * Resume from the exact failed stage without creating a new application row.
 */
export async function retryFailedStage(
  ctx: AiPipelineContext,
  aiOverride?: AiStageConfig
): Promise<void> {
  const failedStage = ctx.application.error_stage || 'extract';
  let currentStage = failedStage;

  try {
    if (failedStage === 'motivation_letter') {
      await runMotivationLetter(ctx, aiOverride);
      return;
    }
    if (failedStage === 'iterate') {
      await runIterate(ctx, aiOverride);
      return;
    }
    if (failedStage === 'contact_research') {
      await runContactResearch(ctx, aiOverride);
      return;
    }
    if (failedStage === 'followup_drafts') {
      await runFollowUpDrafts(ctx, null, aiOverride);
      return;
    }

    let jobData = ctx.application.job_data;
    if (failedStage === 'extract' || !jobData) {
      currentStage = 'extract';
      jobData = await runStageExtract(ctx, aiOverride);
    }

    let companyData = ctx.application.company_data;
    if (failedStage === 'extract' || failedStage === 'research' || !companyData) {
      currentStage = 'research';
      companyData = await runStageResearch(ctx, jobData, aiOverride);
    }

    currentStage = 'generate';
    await runStageWriteDocs(ctx, jobData, companyData, aiOverride);
  } catch (err) {
    await handleStageError(ctx, currentStage, err);
  }
}

/**
 * Optional on-demand Motivation Letter generator (never auto-generated).
 */
export async function runMotivationLetter(
  ctx: AiPipelineContext,
  aiOverride?: AiStageConfig
): Promise<DocumentVersionRecord<MotivationLetter>> {
  const jobData = ctx.application.job_data;
  if (!jobData) {
    throw new Error('Job data is not available yet. Complete extraction first.');
  }

  const cfg = getStageConfig(ctx, 'write_docs', aiOverride);
  await ctx.callbacks.onStatus({
    substatus: 'running',
    activity_text: 'Membuat Motivation Letter...',
    waiting_action: null,
    error_stage: null,
    error_message: null,
    error_code: null,
  });

  try {
    const res = await runStructuredAi({
      stage: 'write_docs',
      cli: cfg.cli,
      model: cfg.model,
      prompt: buildMotivationLetterPrompt({
        jobData,
        companyData: ctx.application.company_data,
        masterSnapshot: ctx.masterSnapshot,
        writingStyle: ctx.settings.writing_style,
      }),
      schema: MotivationLetterSchema,
      schemaName: 'MotivationLetter',
      apiKeys: ctx.settings.ai_api_keys,
      oidcToken: ctx.oidcToken,
    });

    const saved = (await ctx.callbacks.onSaveDoc({
      doc_type: 'motivation_letter',
      content: res.data as unknown as Record<string, unknown>,
      created_by: 'ai_initial',
    })) as DocumentVersionRecord<MotivationLetter>;

    ctx.callbacks.onEmit('documents:updated', { motivationLetterVersion: saved.version_num });
    await ctx.callbacks.onLog('Motivation Letter dibuat');
    await ctx.callbacks.onStatus({
      substatus: 'waiting',
      activity_text: null,
      waiting_action: 'Review dokumen',
      error_stage: null,
      error_message: null,
      error_code: null,
    });
    return saved;
  } catch (err) {
    await handleStageError(ctx, 'motivation_letter', err);
    throw err;
  }
}

/**
 * Fresh-session Iterate reviewer (ZERO writer conversation history).
 */
export async function runIterate(
  ctx: AiPipelineContext,
  aiOverride?: AiStageConfig
): Promise<IterateRunRecord> {
  const jobData = ctx.application.job_data;
  if (!jobData || !ctx.latestCv || !ctx.latestPortfolio) {
    throw new Error('Documents must exist before running Iterate.');
  }

  const cfg = getStageConfig(ctx, 'iterate', aiOverride);
  await ctx.callbacks.onStatus({
    stage: 'review',
    substatus: 'running',
    activity_text: 'Meninjau dokumen (Iterate)...',
    waiting_action: null,
    error_stage: null,
    error_message: null,
    error_code: null,
  });

  try {
    const res = await runStructuredAi({
      stage: 'iterate',
      cli: cfg.cli,
      model: cfg.model,
      prompt: buildIteratePrompt({
        jobData,
        companyData: ctx.application.company_data,
        masterSnapshot: ctx.masterSnapshot,
        currentCv: ctx.latestCv.content,
        currentPortfolio: ctx.latestPortfolio.content,
        writingStyle: ctx.settings.writing_style,
      }),
      schema: IterateFeedbackSchema,
      schemaName: 'IterateFeedback',
      apiKeys: ctx.settings.ai_api_keys,
      oidcToken: ctx.oidcToken,
    });

    const run = await ctx.callbacks.onSaveIterateRun({
      cli: res.cli,
      model: res.modelLabel,
      feedback: res.data,
    });

    ctx.callbacks.onEmit('iterate:completed', { runId: run.id, count: run.items.length });
    await ctx.callbacks.onLog(`Iterate selesai (${run.items.length} saran)`);
    await ctx.callbacks.onStatus({
      stage: 'review',
      substatus: 'waiting',
      activity_text: null,
      waiting_action: 'Pilih feedback',
      error_stage: null,
      error_message: null,
      error_code: null,
    });
    return run;
  } catch (err) {
    await handleStageError(ctx, 'iterate', err);
    throw err;
  }
}

/**
 * Apply ONLY the user-checked feedback items while preserving all manual edits
 * in unrelated sections. Saves new document versions (vN+1) without overwriting.
 */
export async function runApplySelected(
  ctx: AiPipelineContext,
  selectedIds: string[],
  aiOverride?: AiStageConfig
): Promise<{
  cvVersion: DocumentVersionRecord<TailoredCv>;
  portfolioVersion: DocumentVersionRecord<PortfolioOverrides>;
  appliedCount: number;
}> {
  if (!ctx.application.job_data || !ctx.latestCv || !ctx.latestPortfolio) {
    throw new Error('Job data and current documents are required before applying feedback.');
  }
  if (!ctx.latestIterateRun) {
    throw new Error('No Iterate feedback run found.');
  }

  const selectedSet = new Set(selectedIds);
  const selectedItems = ctx.latestIterateRun.items.filter(
    (item) => selectedSet.has(item.id) || selectedSet.has(item.suggestion_id)
  );
  if (selectedItems.length === 0) {
    throw new Error('Select at least one suggestion to apply.');
  }

  const cfg = getStageConfig(ctx, 'apply_revision', aiOverride);
  await ctx.callbacks.onStatus({
    stage: 'review',
    substatus: 'running',
    activity_text: `Menerapkan ${selectedItems.length} saran...`,
    waiting_action: null,
    error_stage: null,
    error_message: null,
    error_code: null,
  });

  try {
    const res = await runStructuredAi({
      stage: 'apply_revision',
      cli: cfg.cli,
      model: cfg.model,
      prompt: buildApplyRevisionPrompt({
        jobData: ctx.application.job_data,
        masterSnapshot: ctx.masterSnapshot,
        currentCv: ctx.latestCv.content,
        currentPortfolio: ctx.latestPortfolio.content,
        selectedSuggestions: selectedItems.map((item) => ({
          suggestion_id: item.suggestion_id,
          document: item.document,
          section: item.section,
          reason: item.reason,
          proposal: item.proposal,
        })),
        writingStyle: ctx.settings.writing_style,
      }),
      schema: ApplyRevisionResultSchema,
      schemaName: 'ApplyRevisionResult',
      timeoutMs: 240_000,
      apiKeys: ctx.settings.ai_api_keys,
      oidcToken: ctx.oidcToken,
    });

    const cvVersion = (await ctx.callbacks.onSaveDoc({
      doc_type: 'cv',
      content: res.data.cv as unknown as Record<string, unknown>,
      created_by: 'ai_revision',
    })) as DocumentVersionRecord<TailoredCv>;

    const portfolioVersion = (await ctx.callbacks.onSaveDoc({
      doc_type: 'portfolio',
      content: res.data.portfolio_overrides as unknown as Record<string, unknown>,
      created_by: 'ai_revision',
    })) as DocumentVersionRecord<PortfolioOverrides>;

    await ctx.callbacks.onMarkFeedbackApplied(selectedItems.map((i) => i.id));
    ctx.callbacks.onEmit('documents:updated', {
      cvVersion: cvVersion.version_num,
      portfolioVersion: portfolioVersion.version_num,
    });
    await ctx.callbacks.onLog(`${selectedItems.length} saran diterapkan`);
    await ctx.callbacks.onStatus({
      stage: 'review',
      substatus: 'waiting',
      activity_text: null,
      waiting_action: 'Review hasil revisi',
      error_stage: null,
      error_message: null,
      error_code: null,
    });

    return {
      cvVersion,
      portfolioVersion,
      appliedCount: selectedItems.length,
    };
  } catch (err) {
    await handleStageError(ctx, 'apply_revision', err);
    throw err;
  }
}

/**
 * Search public professional contacts (triggered automatically on Finalize).
 * Never guesses emails; returns empty array if none found.
 */
export async function runContactResearch(
  ctx: AiPipelineContext,
  aiOverride?: AiStageConfig
): Promise<ContactRecord[]> {
  const jobData = ctx.application.job_data;
  if (!jobData) {
    return [];
  }

  const cfg = getStageConfig(ctx, 'contact_research', aiOverride);
  await ctx.callbacks.onStatus({
    activity_text: 'Mencari kontak publik...',
    error_stage: null,
    error_message: null,
    error_code: null,
  });

  try {
    const res = await runStructuredAi({
      stage: 'contact_research',
      cli: cfg.cli,
      model: cfg.model,
      prompt: buildContactResearchPrompt({
        jobData,
        companyData: ctx.application.company_data,
        contactPreferences: ctx.settings.contact_preferences,
      }),
      schema: ContactsResultSchema,
      schemaName: 'ContactsResult',
      webSearch: true,
      timeoutMs: 120_000,
      apiKeys: ctx.settings.ai_api_keys,
      oidcToken: ctx.oidcToken,
    });

    // Extra guardrail: drop entries missing source_url
    const verified = res.data.contacts.filter((c) => c.source_url && /^https?:\/\//i.test(c.source_url));
    const saved = await ctx.callbacks.onSaveContacts(verified);
    ctx.callbacks.onEmit('contacts:updated', { count: saved.length });
    await ctx.callbacks.onLog(
      saved.length > 0 ? `${saved.length} kontak publik ditemukan` : 'Tidak ada kontak publik ditemukan'
    );
    await ctx.callbacks.onStatus({
      activity_text: null,
    });
    return saved;
  } catch (err) {
    await handleStageError(ctx, 'contact_research', err);
    throw err;
  }
}

/**
 * Generate concise 2–3 sentence email + LinkedIn follow-up drafts.
 * Triggered after Mark as Applied (or manually from Follow-up tab).
 */
export async function runFollowUpDrafts(
  ctx: AiPipelineContext,
  contactId?: string | null,
  aiOverride?: AiStageConfig
): Promise<FollowUpDraftRecord> {
  const jobData = ctx.application.job_data;
  if (!jobData) {
    throw new Error('Job data is required to generate follow-up drafts.');
  }

  const contact =
    (contactId ? ctx.contacts.find((c) => c.id === contactId) : ctx.contacts[0]) ?? null;
  const cvSummary = ctx.latestCv?.content.summary.join(' ') ?? '';

  const cfg = getStageConfig(ctx, 'followup_drafts', aiOverride);
  await ctx.callbacks.onStatus({
    activity_text: 'Menyiapkan draft follow-up...',
    error_stage: null,
    error_message: null,
    error_code: null,
  });

  try {
    const res = await runStructuredAi({
      stage: 'followup_drafts',
      cli: cfg.cli,
      model: cfg.model,
      prompt: buildFollowUpDraftsPrompt({
        jobData,
        companyData: ctx.application.company_data,
        contact,
        cvSummary,
        writingStyle: ctx.settings.writing_style,
      }),
      schema: FollowUpDraftsSchema,
      schemaName: 'FollowUpDrafts',
      apiKeys: ctx.settings.ai_api_keys,
      oidcToken: ctx.oidcToken,
    });

    const saved = await ctx.callbacks.onSaveFollowUpDraft({
      contact_id: contact?.id ?? null,
      drafts: res.data,
    });
    ctx.callbacks.onEmit('followup:updated', { draftId: saved.id });
    await ctx.callbacks.onLog('Draft follow-up dibuat');
    await ctx.callbacks.onStatus({
      activity_text: null,
    });
    return saved;
  } catch (err) {
    await handleStageError(ctx, 'followup_drafts', err);
    throw err;
  }
}
