import { z } from 'zod';

/* --------------------------------------------------------------------------
 * Core Enums
 * -------------------------------------------------------------------------- */

export const ApplicationStageSchema = z.enum([
  'prepare',
  'review',
  'ready',
  'applied',
  'interview',
  'outcome',
]);

export const ApplicationOutcomeSchema = z.enum(['accepted', 'rejected']);

export const ApplicationSubstatusSchema = z.enum([
  'idle',
  'running',
  'waiting',
  'waiting_agent',
  'error',
]);

export const ErrorCodeSchema = z.enum([
  'login_wall',
  'unreadable',
  'model_unavailable',
  'agent_offline',
  'agent_timeout',
  'generic',
]);

export const SourceTypeSchema = z.enum(['link', 'screenshot']);

export const DocTypeSchema = z.enum(['cv', 'portfolio', 'motivation_letter']);

export const DocCreatedBySchema = z.enum([
  'ai_initial',
  'manual_edit',
  'ai_revision',
]);

export const AiCliSchema = z.enum(['codex', 'agy', 'vercel-gateway', 'gemini', 'openai']);

export const AiApiKeysSchema = z.object({
  vercel_gateway_key: z.string().default(''),
  gemini_api_key: z.string().default(''),
  openai_api_key: z.string().default(''),
});

export const AiStageSchema = z.enum([
  'extract_research',
  'write_docs',
  'iterate',
  'apply_revision',
  'contact_research',
  'followup_drafts',
  'master_synthesis',
]);

export const ScheduledEmailStatusSchema = z.enum([
  'scheduled',
  'sent',
  'cancelled',
  'missed',
  'failed',
]);

/* --------------------------------------------------------------------------
 * Stage A — Extracted Job Posting
 * -------------------------------------------------------------------------- */

export const ExtractedJobSchema = z.object({
  status: z.enum(['ok', 'login_wall', 'unreadable']).describe(
    'ok if readable job posting, login_wall if blocked by auth/login/captcha, unreadable if content is missing or illegible'
  ),
  role_title: z.string().describe('Job title / role name'),
  company_name: z.string().describe('Hiring company name'),
  location: z.string().default('').describe('Location or work arrangement (remote/hybrid/onsite)'),
  employment_type: z.string().default('').describe('Full-time, intern, contract, etc.'),
  description: z.string().describe('Concise summary of the role and context'),
  responsibilities: z.array(z.string()).default([]).describe('Key responsibilities listed in the job posting'),
  requirements: z.array(z.string()).default([]).describe('Required and preferred qualifications'),
  skills: z.array(z.string()).default([]).describe('Specific tools, methods, or technical/soft skills mentioned'),
  language: z.enum(['en', 'id']).default('en').describe('Primary language of the job posting'),
  source_url: z.string().nullable().default(null).describe('Original job URL if provided'),
  named_contacts: z
    .array(z.string())
    .default([])
    .describe('Any recruiter or hiring manager names explicitly written in the posting'),
  error_reason: z.string().nullable().default(null).describe('Short explanation if status is not ok'),
});

/* --------------------------------------------------------------------------
 * Stage B — Company Research
 * -------------------------------------------------------------------------- */

export const CompanySourceSchema = z.object({
  title: z.string(),
  url: z.string(),
});

export const CompanyResearchSchema = z.object({
  company_name: z.string(),
  industry: z.string().default(''),
  summary: z.string().default('').describe('Brief overview of what the company does'),
  products_services: z.array(z.string()).default([]),
  target_customers: z.array(z.string()).default([]),
  sources: z.array(CompanySourceSchema).default([]),
  partial: z
    .boolean()
    .default(false)
    .describe('True if web research failed or returned incomplete info'),
  notes: z.string().nullable().default(null).describe('Any missing info note if partial is true'),
});

/* --------------------------------------------------------------------------
 * Stage C — Tailored CV (aligned with 00_master/master_cv.yaml)
 * -------------------------------------------------------------------------- */

export const SocialNetworkSchema = z.object({
  network: z.string(),
  username: z.string(),
});

export const CvEducationEntrySchema = z.object({
  institution: z.string(),
  area: z.string(),
  date: z.string(),
  highlights: z.array(z.string()).default([]),
});

export const CvExperienceEntrySchema = z.object({
  company: z.string(),
  position: z.string(),
  start_date: z.string(),
  end_date: z.string(),
  highlights: z.array(z.string()).default([]),
});

export const CvProjectEntrySchema = z.object({
  name: z.string().describe('Project name, may include markdown link like [Title](url) - Subtitle *(tags)*'),
  date: z.string(),
  highlights: z.array(z.string()).default([]),
});

export const CvSkillGroupSchema = z.object({
  label: z.string(),
  details: z.string(),
});

export const TailoredCvSchema = z.object({
  name: z.string(),
  location: z.string(),
  email: z.string(),
  phone: z.string(),
  website: z.string().default(''),
  social_networks: z.array(SocialNetworkSchema).default([]),
  language: z.enum(['en', 'id']).default('en'),
  summary: z.array(z.string()).min(1).describe('1-2 concise summary paragraphs'),
  education: z.array(CvEducationEntrySchema).default([]),
  experience: z.array(CvExperienceEntrySchema).default([]),
  projects: z.array(CvProjectEntrySchema).default([]),
  leadership: z.array(CvExperienceEntrySchema).default([]),
  skills: z.array(CvSkillGroupSchema).default([]),
  pdf_title: z.string().default('Nicholas Yuwito - CV'),
});

/* --------------------------------------------------------------------------
 * Stage C — Portfolio Overrides (compatible with window.PORTFOLIO_OVERRIDES)
 * -------------------------------------------------------------------------- */

export const SlideKeySchema = z.enum([
  'cover',
  'profile',
  'bcaOverview',
  'bcaWork',
  'bcaSupport',
  'tajuk1',
  'tajuk2',
  'pilo1',
  'pilo2',
  'sayit',
  'supporting',
  'background',
  'closing',
]);

// Uses record(unknown) for flexible nested slide overrides while guaranteeing top-level contract
export const PortfolioOverridesSchema = z.object({
  meta: z.record(z.unknown()).optional(),
  slideOrder: z.array(z.string()).min(1).optional(),
  slides: z.record(z.record(z.unknown())).optional(),
});

export const FullPortfolioDataSchema = z.object({
  meta: z.record(z.unknown()),
  slideOrder: z.array(z.string()).min(1),
  slides: z.record(z.record(z.unknown())),
});

export const TailoredDocsResultSchema = z.object({
  cv: TailoredCvSchema,
  portfolio_overrides: PortfolioOverridesSchema,
  tailoring_notes: z.string().default('').describe('Short factual note explaining what was emphasized/reordered'),
});

/* --------------------------------------------------------------------------
 * Optional Motivation Letter (never auto-generated)
 * -------------------------------------------------------------------------- */

export const MotivationLetterSchema = z.object({
  subject: z.string().default(''),
  greeting: z.string().default(''),
  paragraphs: z.array(z.string()).min(1),
  closing: z.string().default(''),
  signature: z.string().default('Nicholas Yuwito'),
  language: z.enum(['en', 'id']).default('en'),
});

/* --------------------------------------------------------------------------
 * Iterate & Apply Selected
 * -------------------------------------------------------------------------- */

export const FeedbackSuggestionSchema = z.object({
  id: z.string().describe('Unique short id e.g. s1, s2, s3'),
  document: z.enum(['cv', 'portfolio']),
  section: z.string().describe('Specific section or slide key'),
  reason: z.string().describe('Why this change improves job fit or clarity'),
  proposal: z.string().describe('Concrete proposed text or ordering change, strictly fact-anchored'),
});

export const IterateFeedbackSchema = z.object({
  strengths: z.array(z.string()).default([]).describe('Concise list of existing strengths'),
  suggestions: z.array(FeedbackSuggestionSchema).default([]).describe('Actionable improvement suggestions'),
});

export const ApplyRevisionResultSchema = z.object({
  cv: TailoredCvSchema,
  portfolio_overrides: PortfolioOverridesSchema,
  summary: z.string().default('').describe('Concise summary of applied revisions'),
});

/* --------------------------------------------------------------------------
 * Contacts & Follow-up Drafts
 * -------------------------------------------------------------------------- */

export const ContactCandidateSchema = z.object({
  name: z.string(),
  title: z.string(),
  relevance_reason: z.string(),
  source_url: z.string(),
  linkedin_url: z.string().nullable().default(null),
  work_email: z.string().nullable().default(null),
});

export const ContactsResultSchema = z.object({
  contacts: z.array(ContactCandidateSchema).default([]),
  notes: z.string().nullable().default(null),
});

export const FollowUpDraftsSchema = z.object({
  email_subject: z.string(),
  email_body: z.string().describe('2-3 concise sentences'),
  linkedin_message: z.string().describe('2-3 concise sentences'),
});

/* --------------------------------------------------------------------------
 * Settings & API Request Schemas
 * -------------------------------------------------------------------------- */

export const AiStageConfigSchema = z.object({
  cli: AiCliSchema,
  model: z.string().min(1),
});

export const AiStageConfigMapSchema = z.object({
  extract_research: AiStageConfigSchema,
  write_docs: AiStageConfigSchema,
  master_synthesis: AiStageConfigSchema.optional(),
  iterate: AiStageConfigSchema,
  apply_revision: AiStageConfigSchema,
  contact_research: AiStageConfigSchema,
  followup_drafts: AiStageConfigSchema,
});

export const SmtpSettingsSchema = z.object({
  host: z.string().default('smtp.gmail.com'),
  port: z.number().int().min(1).max(65535).default(465),
  secure: z.boolean().default(true),
  user: z.string().default(''),
  app_password: z.string().default(''),
  from_name: z.string().default('Nicholas Yuwito'),
});

export const AppSettingsSchema = z.object({
  writing_style: z.string().default(''),
  contact_preferences: z.string().default(''),
  smtp: SmtpSettingsSchema,
  ai_stages: AiStageConfigMapSchema,
  ai_api_keys: AiApiKeysSchema.default({
    vercel_gateway_key: '',
    gemini_api_key: '',
    openai_api_key: '',
  }),
});

export const PartialAppSettingsSchema = z.object({
  writing_style: z.string().optional(),
  contact_preferences: z.string().optional(),
  smtp: SmtpSettingsSchema.partial().optional(),
  ai_stages: AiStageConfigMapSchema.partial().optional(),
  ai_api_keys: AiApiKeysSchema.partial().optional(),
});

export const CreateApplicationRequestSchema = z.object({
  source_type: SourceTypeSchema,
  source_url: z.string().optional(),
  // Screenshot upload uses multipart/form-data on the same endpoint or base64 fallback
  screenshot_data_url: z.string().optional(),
  screenshot_filename: z.string().optional(),
  ai_override: AiStageConfigSchema.optional(),
  defer_processing: z.boolean().optional(),
});

export const ProcessQueuedApplicationsRequestSchema = z.object({
  ids: z.array(z.string().min(1)).optional(),
  ai_override: AiStageConfigSchema.optional(),
});

export const UpdateApplicationStatusSchema = z.object({
  stage: z.enum(['interview', 'outcome', 'ongoing']),
  outcome: ApplicationOutcomeSchema.nullable().optional(),
}).refine(data => (data.stage === 'outcome') === Boolean(data.outcome), 'Status dan hasil tidak sesuai.');

export const MarkAppliedSchema = z.object({
  applied_at: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Format must be YYYY-MM-DD').optional(),
});

export const SaveDocumentSchema = z.object({
  content: z.record(z.unknown()),
});

export const RunIterateRequestSchema = z.object({
  ai_override: AiStageConfigSchema.optional(),
});

export const ApplySelectedRequestSchema = z.object({
  selected_ids: z.array(z.string()).min(1, 'Select at least one suggestion to apply'),
  ai_override: AiStageConfigSchema.optional(),
});

export const RetryStageRequestSchema = z.object({
  ai_override: AiStageConfigSchema.optional(),
});

export const SaveFollowUpDraftSchema = z.object({
  to_email: z.string().trim().email().nullable().optional(),
  contact_id: z.string().nullable().optional(),
  email_subject: z.string(),
  email_body: z.string(),
  linkedin_message: z.string(),
});

export const ScheduleEmailRequestSchema = z.object({
  contact_id: z.string().nullable().optional(),
  to_email: z.string().email(),
  subject: z.string().min(1),
  body: z.string().min(1),
  scheduled_at: z.string().min(1),
});

export const RescheduleEmailRequestSchema = z.object({
  scheduled_at: z.string().min(1),
  to_email: z.string().email().optional(),
  subject: z.string().min(1).optional(),
  body: z.string().min(1).optional(),
});

export const UpdateMasterDocumentsSchema = z.object({
  master_cv: TailoredCvSchema.optional(),
  master_fact_bank: z.string().optional(),
  master_portfolio: FullPortfolioDataSchema.optional(),
});

export const TestSmtpRequestSchema = SmtpSettingsSchema.partial().optional();

/* --------------------------------------------------------------------------
 * Master Onboarding Schemas
 * -------------------------------------------------------------------------- */

export const OnboardingStatusSchema = z.enum([
  'not_started',
  'drafting',
  'reviewing',
  'waiting_agent',
  'ready',
]);

export const OnboardingSourceTypeSchema = z.enum([
  'cv',
  'portfolio',
  'linkedin',
  'other',
]);

export const OnboardingInputKindSchema = z.enum([
  'file',
  'url',
  'text',
  'image',
]);

export const OnboardingSourceSchema = z.object({
  id: z.string(),
  source_type: OnboardingSourceTypeSchema,
  input_kind: OnboardingInputKindSchema,
  label: z.string(),
  raw_text: z.string().default(''),
  image_path: z.string().nullable().optional(),
  file_path: z.string().nullable().optional(),
  source_url: z.string().nullable().optional(),
  parsed_ok: z.boolean(),
  warning: z.string().nullable().optional(),
  created_at: z.string(),
});

export const MasterConflictSchema = z.object({
  field: z.string(),
  sources: z.array(z.string()).default([]),
  detail: z.string(),
});

export const MasterSynthesisResultSchema = z.object({
  master_cv: TailoredCvSchema,
  master_fact_bank: z.string(),
  master_portfolio: FullPortfolioDataSchema,
  conflicts: z.array(MasterConflictSchema).default([]),
  missing_info: z.array(z.string()).default([]),
});

export const MasterBundleSchema = z.object({
  schema_version: z.literal(1).default(1),
  master_cv: TailoredCvSchema,
  master_fact_bank: z.string().default(''),
  master_portfolio: FullPortfolioDataSchema,
});

export const MasterOnboardingStateSchema = z.object({
  status: OnboardingStatusSchema,
  sources: z.array(OnboardingSourceSchema).default([]),
  draft: MasterSynthesisResultSchema.nullable().default(null),
  error_message: z.string().nullable().default(null),
  activity_text: z.string().nullable().default(null),
  active_job_id: z.string().nullable().optional(),
  active_device_id: z.string().nullable().optional(),
  active_device_name: z.string().nullable().optional(),
  queued_at: z.string().nullable().optional(),
  updated_at: z.string(),
  finalized_at: z.string().nullable().default(null),
});

export const ImportOnboardingRequestSchema = z.object({
  raw_text: z.string().min(1),
  apply: z.boolean().optional().default(false),
});

export const UpdateOnboardingDraftSchema = z.object({
  master_cv: TailoredCvSchema,
  master_fact_bank: z.string().default(''),
  master_portfolio: FullPortfolioDataSchema,
  conflicts: z.array(MasterConflictSchema).optional(),
  missing_info: z.array(z.string()).optional(),
});

export const AddOnboardingTextSourceSchema = z.object({
  source_type: OnboardingSourceTypeSchema,
  input_kind: z.enum(['url', 'text']),
  label: z.string().optional(),
  text: z.string().optional(),
  url: z.string().optional(),
});

/* --------------------------------------------------------------------------
 * Local Go Companion Bridge (/api/agent/*) Schemas
 * -------------------------------------------------------------------------- */

export const AgentOsSchema = z.enum(['windows', 'macos', 'linux']);

export const AgentModelInfoSchema = z.object({
  id: z.string().min(1).max(120),
  label: z.string().min(1).max(160),
  is_default: z.boolean().optional().default(false),
});

export const AgentCliCapabilitySchema = z.object({
  id: z.enum(['codex', 'agy']),
  installed: z.boolean(),
  version: z.string().nullable().optional().default(null),
  models: z.array(AgentModelInfoSchema).default([]),
  error: z.string().nullable().optional().default(null),
});

export const AgentDeviceCapabilitiesSchema = z.object({
  clis: z.array(AgentCliCapabilitySchema).default([]),
  chrome_available: z.boolean().optional().default(false),
});

export const AgentPairInitRequestSchema = z.object({
  device_name: z.string().trim().min(1).max(80),
  os: AgentOsSchema,
  arch: z.string().trim().min(1).max(32),
  bridge_version: z.string().trim().min(1).max(40),
  clis_preview: z.array(z.enum(['codex', 'agy', 'chrome'])).max(5).optional().default([]),
});

export const AgentPairApproveRequestSchema = z.object({
  user_code: z.string().trim().min(4).max(16),
  decision: z.enum(['approve', 'deny']),
});

export const AgentPairPollRequestSchema = z.object({
  device_code: z.string().trim().min(16).max(200),
});

export const AgentJobStageSchema = z.enum([
  'extract',
  'research',
  'write_docs',
  'motivation_letter',
  'iterate',
  'apply_revision',
  'contact_research',
  'followup_drafts',
  'master_synthesis',
]);

export const AgentJobStatusSchema = z.enum([
  'queued',
  'claimed',
  'running',
  'succeeded',
  'failed',
  'cancelled',
]);

export const AgentJobAssetSchema = z.object({
  asset_id: z.string(),
  kind: z.enum(['image', 'file']),
  filename: z.string(),
  mime_type: z.string(),
  storage_key: z.string(),
  sha256: z.string(),
  size_bytes: z.number().int().nonnegative(),
});

export const AgentJobsNextRequestSchema = z.object({
  capabilities: AgentDeviceCapabilitiesSchema.optional(),
  capabilities_hash: z.string().max(128).optional(),
  active_job: z
    .object({
      id: z.string().min(1),
      claim_token: z.string().min(1),
    })
    .optional(),
  bridge_version: z.string().max(40).optional(),
});

export const AgentJobLogRequestSchema = z.object({
  claim_token: z.string().min(1),
  seq: z.number().int().nonnegative(),
  progress_text: z.string().max(240),
  message: z.string().max(1000).optional(),
});

export const AgentJobResultRequestSchema = z.object({
  claim_token: z.string().min(1),
  status: z.enum(['succeeded', 'failed', 'cancelled']),
  result_inline: z.record(z.unknown()).nullable().optional(),
  result_storage_key: z.string().max(500).nullable().optional(),
  error_code: ErrorCodeSchema.nullable().optional(),
  error_message: z.string().max(2000).nullable().optional(),
});

/* --------------------------------------------------------------------------
 * Auth Request Schemas
 * -------------------------------------------------------------------------- */

export const AuthSetupRequestSchema = z.object({
  username: z.string().trim().min(1, 'Username atau email wajib diisi').max(120),
  password: z.string().min(6, 'Password minimal 6 karakter').max(200),
});

export const AuthLoginRequestSchema = z.object({
  username: z.string().trim().min(1, 'Username atau email wajib diisi').max(120),
  password: z.string().min(1, 'Password wajib diisi').max(200),
});

/* --------------------------------------------------------------------------
 * Default AI Stage Configuration (per REQUIREMENTS.md Section 6)
 * -------------------------------------------------------------------------- */

export const DEFAULT_AI_STAGES: z.infer<typeof AiStageConfigMapSchema> = {
  extract_research: { cli: 'codex', model: 'GPT-6.3 Astra' },
  write_docs: { cli: 'codex', model: 'GPT-6.3 Astra' },
  master_synthesis: { cli: 'codex', model: 'GPT-6.3 Astra' },
  iterate: { cli: 'agy', model: 'Gemini Neon' },
  apply_revision: { cli: 'codex', model: 'GPT-6.3 Astra' },
  contact_research: { cli: 'agy', model: 'Gemini Helium' },
  followup_drafts: { cli: 'agy', model: 'Gemini Helium' },
};

export const DEFAULT_VERCEL_AI_STAGES: z.infer<typeof AiStageConfigMapSchema> = {
  extract_research: { cli: 'vercel-gateway', model: 'google/gemini-2.5-flash' },
  write_docs: { cli: 'vercel-gateway', model: 'openai/gpt-4.1' },
  master_synthesis: { cli: 'vercel-gateway', model: 'openai/gpt-4.1' },
  iterate: { cli: 'vercel-gateway', model: 'google/gemini-2.5-flash' },
  apply_revision: { cli: 'vercel-gateway', model: 'openai/gpt-4.1' },
  contact_research: { cli: 'vercel-gateway', model: 'google/gemini-2.5-flash' },
  followup_drafts: { cli: 'vercel-gateway', model: 'google/gemini-2.5-flash' },
};

export const DEFAULT_WRITING_STYLE =
  'Ringkas, faktual, langsung ke inti. Gunakan bahasa yang sama dengan lowongan (Inggris jika lowongan berbahasa Inggris, Indonesia jika berbahasa Indonesia). Jangan mengarang angka, jabatan, skill, atau hasil yang tidak ada di Master CV dan Fact Bank.';

export const DEFAULT_CONTACT_PREFERENCES =
  'Prioritaskan nama yang tercantum di lowongan, lalu recruiter atau talent acquisition atau hiring manager terkait di perusahaan tersebut. Hanya tampilkan kontak publik dengan tautan sumber yang dapat diverifikasi.';
