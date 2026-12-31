import type {
  AgentJobDoc,
  AgentJobStage,
  AiStageConfig,
  ApplicationRecord,
  CompanyResearch,
  ExtractedJob,
  MasterSnapshot,
  PortfolioOverrides,
  TailoredCv,
} from '../../shared/types.js';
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
} from '../ai/prompts.js';
import type { JobHuntingRepo } from '../db/repo.js';
import { sseHub } from '../sse.js';
import type { AgentQueueService } from './queue.js';

export function stageTimeoutMs(stage: AgentJobStage): number {
  switch (stage) {
    case 'extract':
    case 'research':
    case 'contact_research':
      return 120_000;
    case 'followup_drafts':
    case 'motivation_letter':
      return 150_000;
    case 'iterate':
      return 180_000;
    case 'write_docs':
    case 'apply_revision':
    case 'master_synthesis':
    default:
      return 240_000;
  }
}

export function stageActivityLabel(stage: AgentJobStage): string {
  switch (stage) {
    case 'extract':
      return 'Menunggu laptop mengekstrak lowongan…';
    case 'research':
      return 'Menunggu laptop meriset perusahaan…';
    case 'write_docs':
      return 'Menunggu laptop menyusun CV & Portfolio…';
    case 'motivation_letter':
      return 'Menunggu laptop menulis motivation letter…';
    case 'iterate':
      return 'Menunggu laptop menjalankan Iterate review…';
    case 'apply_revision':
      return 'Menunggu laptop menerapkan revisi terpilih…';
    case 'contact_research':
      return 'Menunggu laptop mencari kontak publik…';
    case 'followup_drafts':
      return 'Menunggu laptop menyiapkan draft follow-up…';
    case 'master_synthesis':
      return 'Menunggu laptop menyusun draft Master…';
  }
}

export async function resolveMasterSnapshot(repo: JobHuntingRepo, appId: string): Promise<MasterSnapshot> {
  const snapshot = await repo.getApplicationMasterSnapshot(appId);
  if (snapshot) return snapshot;
  const masterDocs = await repo.getMasterDocuments();
  return {
    master_cv: masterDocs.master_cv,
    master_fact_bank: masterDocs.master_fact_bank,
    master_portfolio: masterDocs.master_portfolio,
  };
}

export async function enqueueApplicationStageJob(params: {
  repo: JobHuntingRepo;
  agentQueue: AgentQueueService;
  userId: string;
  application: ApplicationRecord;
  stage: AgentJobStage;
  pipelineChain?: AgentJobStage[];
  aiConfig: AiStageConfig & { cli: 'codex' | 'agy' };
  pageText?: string;
  selectedFeedbackIds?: string[];
  contactId?: string | null;
}): Promise<AgentJobDoc> {
  const { repo, agentQueue, userId, application, stage, aiConfig } = params;
  const settings = await repo.getSettings();
  let prompt = '';
  let webSearch = false;
  const contextMeta: Record<string, unknown> = {};

  if (stage === 'extract') {
    if (application.source_type === 'screenshot' && application.screenshot_path) {
      prompt = buildExtractJobFromImagePrompt({ imagePath: application.screenshot_path });
    } else {
      prompt = buildExtractJobFromTextPrompt({
        sourceUrl: application.source_value,
        pageText: params.pageText || application.source_value,
      });
    }
  } else if (stage === 'research') {
    if (!application.job_data) throw new Error('job_data belum tersedia untuk tahap research');
    prompt = buildCompanyResearchPrompt({ jobData: application.job_data });
    webSearch = true;
  } else if (stage === 'write_docs') {
    if (!application.job_data) throw new Error('job_data belum tersedia untuk tahap write_docs');
    const masterSnapshot = await resolveMasterSnapshot(repo, application.id);
    prompt = buildWriteDocsPrompt({
      jobData: application.job_data,
      companyData: application.company_data,
      masterSnapshot,
      writingStyle: settings.writing_style,
    });
  } else if (stage === 'motivation_letter') {
    if (!application.job_data) throw new Error('job_data belum tersedia untuk motivation letter');
    const masterSnapshot = await resolveMasterSnapshot(repo, application.id);
    prompt = buildMotivationLetterPrompt({
      jobData: application.job_data,
      companyData: application.company_data,
      masterSnapshot,
      writingStyle: settings.writing_style,
    });
  } else if (stage === 'iterate') {
    if (!application.job_data) throw new Error('job_data belum tersedia untuk iterate');
    const [masterSnapshot, latestCv, latestPortfolio] = await Promise.all([
      resolveMasterSnapshot(repo, application.id),
      repo.getLatestDocument<TailoredCv>(application.id, 'cv'),
      repo.getLatestDocument<PortfolioOverrides>(application.id, 'portfolio'),
    ]);
    if (!latestCv) throw new Error('CV belum tersedia untuk iterate');
    prompt = buildIteratePrompt({
      jobData: application.job_data,
      companyData: application.company_data,
      masterSnapshot,
      currentCv: latestCv.content,
      currentPortfolio: latestPortfolio?.content ?? {},
      writingStyle: settings.writing_style,
    });
  } else if (stage === 'apply_revision') {
    if (!application.job_data) throw new Error('job_data belum tersedia untuk apply_revision');
    const [masterSnapshot, latestCv, latestPortfolio, runs] = await Promise.all([
      resolveMasterSnapshot(repo, application.id),
      repo.getLatestDocument<TailoredCv>(application.id, 'cv'),
      repo.getLatestDocument<PortfolioOverrides>(application.id, 'portfolio'),
      repo.listIterateRuns(application.id),
    ]);
    const latestRun = runs[0];
    if (!latestCv || !latestRun) throw new Error('CV atau hasil iterate belum tersedia');
    const idSet = new Set(params.selectedFeedbackIds ?? []);
    const selectedSuggestions = latestRun.items
      .filter((item) => idSet.has(item.id) || idSet.has(item.suggestion_id))
      .map((item) => ({
        suggestion_id: item.suggestion_id,
        document: item.document,
        section: item.section,
        reason: item.reason,
        proposal: item.proposal,
      }));
    contextMeta.selected_item_ids = params.selectedFeedbackIds ?? [];
    prompt = buildApplyRevisionPrompt({
      jobData: application.job_data,
      masterSnapshot,
      currentCv: latestCv.content,
      currentPortfolio: latestPortfolio?.content ?? {},
      selectedSuggestions,
      writingStyle: settings.writing_style,
    });
  } else if (stage === 'contact_research') {
    if (!application.job_data) throw new Error('job_data belum tersedia untuk contact_research');
    prompt = buildContactResearchPrompt({
      jobData: application.job_data,
      companyData: application.company_data,
      contactPreferences: settings.contact_preferences,
    });
    webSearch = true;
  } else if (stage === 'followup_drafts') {
    if (!application.job_data) throw new Error('job_data belum tersedia untuk followup_drafts');
    const [contacts, latestCv] = await Promise.all([
      repo.listContacts(application.id),
      repo.getLatestDocument<TailoredCv>(application.id, 'cv'),
    ]);
    const contact = params.contactId
      ? contacts.find((c) => c.id === params.contactId) ?? null
      : contacts[0] ?? null;
    contextMeta.contact_id = contact?.id ?? null;
    prompt = buildFollowUpDraftsPrompt({
      jobData: application.job_data,
      companyData: application.company_data,
      contact,
      cvSummary: latestCv?.content.summary.join('\n') ?? '',
      writingStyle: settings.writing_style,
    });
  }

  const job = await agentQueue.enqueueJob({
    user_id: userId,
    target_kind: 'application',
    application_id: application.id,
    stage,
    pipeline_chain: params.pipelineChain ?? [],
    ai_config: { cli: aiConfig.cli, model: aiConfig.model },
    prompt,
    web_search: webSearch,
    timeout_ms: stageTimeoutMs(stage),
    context_meta: Object.keys(contextMeta).length > 0 ? contextMeta : undefined,
  });

  const updated = await repo.updateApplication(application.id, {
    substatus: 'waiting_agent',
    activity_text: stageActivityLabel(stage),
    error_stage: null,
    error_message: null,
    error_code: null,
    active_job_id: job.id,
    active_device_id: null,
    active_device_name: null,
    queued_at: job.created_at,
  });
  sseHub.emit('application:updated', updated, application.id);
  return job;
}

export async function chainNextApplicationStage(params: {
  repo: JobHuntingRepo;
  agentQueue: AgentQueueService;
  completedJob: AgentJobDoc;
  overrideCompanyData?: CompanyResearch;
  overrideJobData?: ExtractedJob;
}): Promise<AgentJobDoc | null> {
  const { completedJob, repo, agentQueue } = params;
  if (!completedJob.application_id || completedJob.pipeline_chain.length === 0) {
    return null;
  }

  const nextStage = completedJob.pipeline_chain[0]!;
  const restChain = completedJob.pipeline_chain.slice(1);
  const app = await repo.getApplication(completedJob.application_id);
  if (!app) return null;

  const settings = await repo.getSettings();
  const stageCfgKey =
    nextStage === 'extract' || nextStage === 'research'
      ? 'extract_research'
      : nextStage === 'motivation_letter'
        ? 'write_docs'
        : nextStage;
  const targetCfg = settings.ai_stages[stageCfgKey] ?? settings.ai_stages.write_docs;
  const cli: 'codex' | 'agy' =
    targetCfg.cli === 'codex' || targetCfg.cli === 'agy' ? targetCfg.cli : completedJob.ai_config.cli;
  const model =
    targetCfg.cli === 'codex' || targetCfg.cli === 'agy' ? targetCfg.model : completedJob.ai_config.model;

  const hydratedApp: ApplicationRecord = {
    ...app,
    ...(params.overrideJobData ? { job_data: params.overrideJobData } : {}),
    ...(params.overrideCompanyData ? { company_data: params.overrideCompanyData } : {}),
  };

  return enqueueApplicationStageJob({
    repo,
    agentQueue,
    userId: completedJob.user_id,
    application: hydratedApp,
    stage: nextStage,
    pipelineChain: restChain,
    aiConfig: { cli, model },
  });
}
