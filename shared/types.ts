import type { z } from 'zod';
import type {
  AddOnboardingTextSourceSchema,
  AgentCliCapabilitySchema,
  AgentDeviceCapabilitiesSchema,
  AgentJobAssetSchema,
  AgentJobLogRequestSchema,
  AgentJobResultRequestSchema,
  AgentJobsNextRequestSchema,
  AgentJobStageSchema,
  AgentJobStatusSchema,
  AgentModelInfoSchema,
  AgentOsSchema,
  AgentPairApproveRequestSchema,
  AgentPairInitRequestSchema,
  AgentPairPollRequestSchema,
  AiApiKeysSchema,
  AiCliSchema,
  AiStageConfigMapSchema,
  AiStageConfigSchema,
  AiStageSchema,
  ApplicationOutcomeSchema,
  ApplicationStageSchema,
  ApplicationSubstatusSchema,
  AppSettingsSchema,
  ApplyRevisionResultSchema,
  CompanyResearchSchema,
  ContactCandidateSchema,
  ContactsResultSchema,
  DocCreatedBySchema,
  DocTypeSchema,
  ErrorCodeSchema,
  ExtractedJobSchema,
  FeedbackSuggestionSchema,
  FollowUpDraftsSchema,
  FullPortfolioDataSchema,
  ImportOnboardingRequestSchema,
  IterateFeedbackSchema,
  MasterBundleSchema,
  MasterConflictSchema,
  MasterOnboardingStateSchema,
  MasterSynthesisResultSchema,
  MotivationLetterSchema,
  OnboardingInputKindSchema,
  OnboardingSourceSchema,
  OnboardingSourceTypeSchema,
  OnboardingStatusSchema,
  PortfolioOverridesSchema,
  ScheduledEmailStatusSchema,
  SlideKeySchema,
  SmtpSettingsSchema,
  SourceTypeSchema,
  TailoredCvSchema,
  TailoredDocsResultSchema,
  UpdateOnboardingDraftSchema,
} from './schemas.js';

/* --------------------------------------------------------------------------
 * Inferred Schema Types
 * -------------------------------------------------------------------------- */

export type ApplicationStage = z.infer<typeof ApplicationStageSchema>;
export type ApplicationOutcome = z.infer<typeof ApplicationOutcomeSchema>;
export type ApplicationSubstatus = z.infer<typeof ApplicationSubstatusSchema>;
export type ErrorCode = z.infer<typeof ErrorCodeSchema>;
export type SourceType = z.infer<typeof SourceTypeSchema>;
export type DocType = z.infer<typeof DocTypeSchema>;
export type DocCreatedBy = z.infer<typeof DocCreatedBySchema>;
export type AiCli = z.infer<typeof AiCliSchema>;
export type AiApiKeys = z.infer<typeof AiApiKeysSchema>;
export type AiStage = z.infer<typeof AiStageSchema>;
export type ScheduledEmailStatus = z.infer<typeof ScheduledEmailStatusSchema>;

export type ExtractedJob = z.infer<typeof ExtractedJobSchema>;
export type CompanyResearch = z.infer<typeof CompanyResearchSchema>;
export type TailoredCv = z.infer<typeof TailoredCvSchema>;
export type SlideKey = z.infer<typeof SlideKeySchema>;
export type PortfolioOverrides = z.infer<typeof PortfolioOverridesSchema>;
export type FullPortfolioData = z.infer<typeof FullPortfolioDataSchema>;
export type TailoredDocsResult = z.infer<typeof TailoredDocsResultSchema>;
export type MotivationLetter = z.infer<typeof MotivationLetterSchema>;
export type FeedbackSuggestion = z.infer<typeof FeedbackSuggestionSchema>;
export type IterateFeedback = z.infer<typeof IterateFeedbackSchema>;
export type ApplyRevisionResult = z.infer<typeof ApplyRevisionResultSchema>;
export type ContactCandidate = z.infer<typeof ContactCandidateSchema>;
export type ContactsResult = z.infer<typeof ContactsResultSchema>;
export type FollowUpDrafts = z.infer<typeof FollowUpDraftsSchema>;

export type AiStageConfig = z.infer<typeof AiStageConfigSchema>;
export type AiStageConfigMap = z.infer<typeof AiStageConfigMapSchema>;
export type SmtpSettings = z.infer<typeof SmtpSettingsSchema>;
export type AppSettings = z.infer<typeof AppSettingsSchema>;

export type OnboardingStatus = z.infer<typeof OnboardingStatusSchema>;
export type OnboardingSourceType = z.infer<typeof OnboardingSourceTypeSchema>;
export type OnboardingInputKind = z.infer<typeof OnboardingInputKindSchema>;
export type OnboardingSource = z.infer<typeof OnboardingSourceSchema>;
export type MasterConflict = z.infer<typeof MasterConflictSchema>;
export type MasterSynthesisResult = z.infer<typeof MasterSynthesisResultSchema>;
export type MasterBundle = z.infer<typeof MasterBundleSchema>;
export type MasterOnboardingState = z.infer<typeof MasterOnboardingStateSchema>;
export type ImportOnboardingRequest = z.infer<typeof ImportOnboardingRequestSchema>;
export type UpdateOnboardingDraft = z.infer<typeof UpdateOnboardingDraftSchema>;
export type AddOnboardingTextSource = z.infer<typeof AddOnboardingTextSourceSchema>;

/* --------------------------------------------------------------------------
 * Domain Entities (DB / API responses)
 * -------------------------------------------------------------------------- */

export interface ApplicationRecord {
  id: string;
  slug: string;
  role_title: string;
  company_name: string;
  source_type: SourceType;
  source_value: string;
  screenshot_path: string | null;
  stage: ApplicationStage;
  outcome: ApplicationOutcome | null;
  interview_skipped: boolean;
  substatus: ApplicationSubstatus;
  activity_text: string | null;
  waiting_action: string | null;
  error_stage: string | null;
  error_message: string | null;
  error_code: ErrorCode | null;
  job_data: ExtractedJob | null;
  company_data: CompanyResearch | null;
  applied_at: string | null;
  applied_cv_version: number | null;
  applied_portfolio_version: number | null;
  active_job_id?: string | null;
  active_device_id?: string | null;
  active_device_name?: string | null;
  queued_at?: string | null;
  screenshot_storage_key?: string | null;
  created_at: string;
  updated_at: string;
}

export interface DocumentVersionRecord<T = Record<string, unknown>> {
  id: string;
  application_id: string;
  doc_type: DocType;
  version_num: number;
  content: T;
  is_final: boolean;
  pdf_path: string | null;
  created_by: DocCreatedBy;
  created_at: string;
}

export interface FeedbackItemRecord {
  id: string;
  run_id: string;
  suggestion_id: string;
  document: 'cv' | 'portfolio';
  section: string;
  reason: string;
  proposal: string;
  selected: boolean;
  applied: boolean;
}

export interface IterateRunRecord {
  id: string;
  application_id: string;
  cli: string;
  model: string;
  strengths: string[];
  items: FeedbackItemRecord[];
  created_at: string;
}

export interface ContactRecord {
  id: string;
  application_id: string;
  name: string;
  title: string;
  relevance_reason: string;
  source_url: string;
  linkedin_url: string | null;
  work_email: string | null;
  created_at: string;
}

export interface FollowUpDraftRecord {
  id: string;
  application_id: string;
  contact_id: string | null;
  to_email?: string | null;
  email_subject: string;
  email_body: string;
  linkedin_message: string;
  updated_at: string;
}

export interface ScheduledEmailRecord {
  id: string;
  application_id: string;
  contact_id: string | null;
  to_email: string;
  subject: string;
  body: string;
  scheduled_at: string;
  status: ScheduledEmailStatus;
  error_message: string | null;
  sent_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface ActivityLogRecord {
  id: string;
  application_id: string;
  timestamp: string;
  message: string;
}

export interface MasterDocuments {
  master_cv: TailoredCv;
  master_fact_bank: string;
  master_portfolio: FullPortfolioData;
  updated_at: string;
}

export interface MasterSnapshot {
  master_cv: TailoredCv;
  master_fact_bank: string;
  master_portfolio: FullPortfolioData;
}

export interface MasterBundleDiff {
  name_changed: boolean;
  old_name: string;
  new_name: string;
  summary_changed: boolean;
  experience_before: number;
  experience_after: number;
  projects_before: number;
  projects_after: number;
  education_before: number;
  education_after: number;
  skills_before: number;
  skills_after: number;
  slides_before: number;
  slides_after: number;
  fact_bank_chars_before: number;
  fact_bank_chars_after: number;
  notes: string[];
}

export interface ChatGptImportResult {
  valid: boolean;
  applied: boolean;
  errors: Array<{ path: string; message: string }>;
  bundle: MasterBundle | null;
  diff: MasterBundleDiff | null;
  fix_prompt: string | null;
}

export interface ApplicationDetailResponse {
  application: ApplicationRecord;
  documents: {
    cv: DocumentVersionRecord<TailoredCv>[];
    portfolio: DocumentVersionRecord<PortfolioOverrides>[];
    motivation_letter: DocumentVersionRecord<MotivationLetter>[];
  };
  master_snapshot: MasterSnapshot | null;
  iterate_runs: IterateRunRecord[];
  contacts: ContactRecord[];
  follow_up_draft: FollowUpDraftRecord | null;
  scheduled_emails: ScheduledEmailRecord[];
  activity_logs: ActivityLogRecord[];
}

/* --------------------------------------------------------------------------
 * AI Discovery Types
 * -------------------------------------------------------------------------- */

export interface DiscoveredModel {
  id: string;
  label: string;
  cli: AiCli;
  available: boolean;
  is_default?: boolean;
}

export interface DiscoveredCliInfo {
  cli: AiCli;
  installed: boolean;
  executable: string | null;
  version: string | null;
  models: DiscoveredModel[];
  error: string | null;
}

export interface AiDiscoveryOptions {
  apiKeys?: AiApiKeys;
  oidcToken?: string;
}

export interface AiDiscoveryResult {
  clis: DiscoveredCliInfo[];
  defaults: AiStageConfigMap;
  checked_at: string;
}

/* --------------------------------------------------------------------------
 * SSE Event Payloads
 * -------------------------------------------------------------------------- */

export type SseEventType =
  | 'application:created'
  | 'application:updated'
  | 'documents:updated'
  | 'iterate:completed'
  | 'contacts:updated'
  | 'followup:updated'
  | 'email:updated'
  | 'activity:added'
  | 'onboarding:updated'
  | 'companion:updated'
  | 'connected';

/* --------------------------------------------------------------------------
 * Local Go Companion Bridge Types (/api/agent/*)
 * -------------------------------------------------------------------------- */

export type AgentOs = z.infer<typeof AgentOsSchema>;
export type AgentModelInfo = z.infer<typeof AgentModelInfoSchema>;
export type AgentCliCapability = z.infer<typeof AgentCliCapabilitySchema>;
export type AgentDeviceCapabilities = z.infer<typeof AgentDeviceCapabilitiesSchema>;
export type AgentPairInitRequest = z.infer<typeof AgentPairInitRequestSchema>;
export type AgentPairApproveRequest = z.infer<typeof AgentPairApproveRequestSchema>;
export type AgentPairPollRequest = z.infer<typeof AgentPairPollRequestSchema>;
export type AgentJobStage = z.infer<typeof AgentJobStageSchema>;
export type AgentJobStatus = z.infer<typeof AgentJobStatusSchema>;
export type AgentJobAsset = z.infer<typeof AgentJobAssetSchema>;
export type AgentJobsNextRequest = z.infer<typeof AgentJobsNextRequestSchema>;
export type AgentJobLogRequest = z.infer<typeof AgentJobLogRequestSchema>;
export type AgentJobResultRequest = z.infer<typeof AgentJobResultRequestSchema>;

export interface AgentPairCodeDoc {
  id: string;
  user_id: string | null;
  user_code_hash: string;
  device_name: string;
  os: AgentOs;
  arch: string;
  bridge_version: string;
  clis_preview: Array<'codex' | 'agy' | 'chrome'>;
  origin_ip_hash: string;
  masked_ip: string | null;
  status: 'pending' | 'approved' | 'denied' | 'consumed' | 'expired';
  device_id: string | null;
  attempts: number;
  created_at: string;
  expires_at: string;
  approved_at: string | null;
  consumed_at: string | null;
}

export interface AgentDeviceDoc {
  id: string;
  user_id: string;
  device_name: string;
  os: AgentOs;
  arch: string;
  bridge_version: string;
  token_hash: string;
  capabilities: AgentDeviceCapabilities;
  capabilities_hash?: string | null;
  status: 'active' | 'revoked';
  last_seen_at: string;
  paired_at: string;
  revoked_at: string | null;
}

export interface AgentDevicePublic {
  id: string;
  device_name: string;
  os: AgentOs;
  arch: string;
  bridge_version: string;
  capabilities: AgentDeviceCapabilities;
  status: 'active' | 'revoked';
  online: boolean;
  stale: boolean;
  last_seen_at: string;
  paired_at: string;
  revoked_at: string | null;
}

export interface AgentPairInspectResponse {
  device_name: string;
  os: AgentOs;
  arch: string;
  bridge_version: string;
  clis_preview: Array<'codex' | 'agy' | 'chrome'>;
  masked_ip: string | null;
  status: 'pending' | 'approved' | 'denied' | 'consumed' | 'expired';
  created_at: string;
  expires_at: string;
}

export interface AgentJobPayload {
  prompt: string;
  schema_name: string;
  schema_json: Record<string, unknown>;
  record_string_paths?: string[][];
  web_search: boolean;
  timeout_ms: number;
  assets: AgentJobAsset[];
  context_meta?: Record<string, unknown>;
}

export interface AgentJobDoc {
  id: string;
  user_id: string;
  target_kind: 'application' | 'onboarding';
  application_id: string | null;
  stage: AgentJobStage;
  pipeline_chain: AgentJobStage[];
  ai_config: { cli: 'codex' | 'agy'; model: string };
  status: AgentJobStatus;
  target_device_id: string | null;
  claimed_by_device_id: string | null;
  claimed_by_device_name: string | null;
  claim_token_hash: string | null;
  lease_expires_at: string | null;
  attempt: number;
  max_attempts: number;
  payload: AgentJobPayload;
  progress_text: string | null;
  last_log_seq: number;
  result_inline: Record<string, unknown> | null;
  result_storage_key: string | null;
  error_code: ErrorCode | null;
  error_message: string | null;
  created_at: string;
  updated_at: string;
  claimed_at: string | null;
  completed_at: string | null;
  cancel_requested_at: string | null;
}

export interface AgentJobDispatch {
  id: string;
  claim_token: string;
  target_kind: 'application' | 'onboarding';
  stage: AgentJobStage;
  ai_config: { cli: 'codex' | 'agy'; model: string };
  payload: Omit<AgentJobPayload, 'assets'> & {
    assets: Array<AgentJobAsset & { download_url: string }>;
  };
  lease_expires_at: string;
}

export interface SseEventMessage<T = unknown> {
  type: SseEventType;
  applicationId?: string;
  payload: T;
  timestamp: string;
}

/* --------------------------------------------------------------------------
 * Auth Types
 * -------------------------------------------------------------------------- */

export interface AuthUser {
  id: string;
  username: string;
  created_at: string;
}

export interface AuthRateLimitState {
  failed_attempts: number;
  max_attempts: number;
  remaining_attempts: number;
  locked_until: string | null;
  retry_after_seconds: number;
}

export interface AuthStatusResponse {
  initialized: boolean;
  authenticated: boolean;
  user: AuthUser | null;
  rate_limit: AuthRateLimitState;
}

export interface AuthResponse {
  user: AuthUser;
  rate_limit: AuthRateLimitState;
}

/* --------------------------------------------------------------------------
 * Cross-Module Contracts (implemented by @ai-engine and @pdf-engine)
 * -------------------------------------------------------------------------- */

export interface AiPipelineCallbacks {
  onStatus(patch: {
    stage?: ApplicationStage;
    substatus?: ApplicationSubstatus;
    activity_text?: string | null;
    waiting_action?: string | null;
    error_stage?: string | null;
    error_message?: string | null;
    error_code?: ErrorCode | null;
    role_title?: string;
    company_name?: string;
    job_data?: ExtractedJob | null;
    company_data?: CompanyResearch | null;
  }): Promise<void>;
  onLog(message: string): Promise<void>;
  onSaveDoc(params: {
    doc_type: DocType;
    content: Record<string, unknown>;
    created_by: DocCreatedBy;
  }): Promise<DocumentVersionRecord>;
  onSaveIterateRun(params: {
    cli: string;
    model: string;
    feedback: IterateFeedback;
  }): Promise<IterateRunRecord>;
  onMarkFeedbackApplied(itemIds: string[]): Promise<void>;
  onSaveContacts(contacts: ContactCandidate[]): Promise<ContactRecord[]>;
  onSaveFollowUpDraft(params: {
    contact_id: string | null;
    drafts: FollowUpDrafts;
  }): Promise<FollowUpDraftRecord>;
  onEmit(type: SseEventType, payload?: unknown): void;
}

export interface AiPipelineContext {
  application: ApplicationRecord;
  masterSnapshot: MasterSnapshot;
  settings: AppSettings;
  oidcToken?: string;
  latestCv: DocumentVersionRecord<TailoredCv> | null;
  latestPortfolio: DocumentVersionRecord<PortfolioOverrides> | null;
  latestIterateRun: IterateRunRecord | null;
  contacts: ContactRecord[];
  callbacks: AiPipelineCallbacks;
  saveArtifact?(filename: string, data: unknown): string;
}

/**
 * Contract for server/ai/index.ts (@ai-engine)
 */
export interface AiEngineModule {
  discoverAiClis(
    forceRefresh?: boolean,
    options?: AiDiscoveryOptions
  ): Promise<AiDiscoveryResult>;
  runIntakeAndGenerate(
    ctx: AiPipelineContext,
    aiOverride?: AiStageConfig
  ): Promise<void>;
  retryFailedStage(
    ctx: AiPipelineContext,
    aiOverride?: AiStageConfig
  ): Promise<void>;
  runMotivationLetter(
    ctx: AiPipelineContext,
    aiOverride?: AiStageConfig
  ): Promise<DocumentVersionRecord<MotivationLetter>>;
  runIterate(
    ctx: AiPipelineContext,
    aiOverride?: AiStageConfig
  ): Promise<IterateRunRecord>;
  runApplySelected(
    ctx: AiPipelineContext,
    selectedIds: string[],
    aiOverride?: AiStageConfig
  ): Promise<{ cvVersion: DocumentVersionRecord<TailoredCv>; portfolioVersion: DocumentVersionRecord<PortfolioOverrides>; appliedCount: number }>;
  runContactResearch(
    ctx: AiPipelineContext,
    aiOverride?: AiStageConfig
  ): Promise<ContactRecord[]>;
  runFollowUpDrafts(
    ctx: AiPipelineContext,
    contactId?: string | null,
    aiOverride?: AiStageConfig
  ): Promise<FollowUpDraftRecord>;
}

/**
 * Contract for server/render/index.ts (@pdf-engine)
 */
export interface PdfExportResult {
  path: string;
  bytes: number;
}

export interface PdfEngineModule {
  exportCvPdf(cvData: TailoredCv, outputPath: string): Promise<PdfExportResult>;
  exportPortfolioPdf(
    portfolioDataOrOverrides: PortfolioOverrides | FullPortfolioData,
    outputPath: string,
    isFullMasterOverride?: boolean
  ): Promise<PdfExportResult>;
}
