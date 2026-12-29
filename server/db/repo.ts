import crypto from 'node:crypto';
import type {
  ActivityLogRecord,
  ApplicationDetailResponse,
  ApplicationOutcome,
  ApplicationRecord,
  ApplicationStage,
  ApplicationSubstatus,
  AppSettings,
  CompanyResearch,
  ContactCandidate,
  ContactRecord,
  DocCreatedBy,
  DocType,
  DocumentVersionRecord,
  ErrorCode,
  ExtractedJob,
  FeedbackItemRecord,
  FollowUpDraftRecord,
  FollowUpDrafts,
  FullPortfolioData,
  IterateFeedback,
  IterateRunRecord,
  MasterBundle,
  MasterDocuments,
  MasterOnboardingState,
  MasterSnapshot,
  MasterSynthesisResult,
  MotivationLetter,
  OnboardingSource,
  OnboardingStatus,
  PortfolioOverrides,
  ScheduledEmailRecord,
  ScheduledEmailStatus,
  TailoredCv,
} from '../../shared/types.js';
import {
  DEFAULT_CONTACT_PREFERENCES,
  DEFAULT_WRITING_STYLE,
  FullPortfolioDataSchema,
  MasterBundleSchema,
  MasterOnboardingStateSchema,
  MasterSynthesisResultSchema,
  OnboardingSourceSchema,
  TailoredCvSchema,
} from '../../shared/schemas.js';
import {
  buildApplicationSlug,
  saveDocumentVersionSnapshot,
} from '../storage/files.js';
import {
  buildDefaultOnboardingState,
  getDefaultSettings,
  isPopulatedMasterCv,
  MASTER_ONBOARDING_DOC_ID,
} from './seed-master.js';
import { COLLECTIONS, type DocumentStore } from './store.js';

function genId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(8).toString('hex')}`;
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

type ResumeState = Pick<ApplicationRecord,
  'stage' | 'substatus' | 'activity_text' | 'waiting_action' | 'error_stage' | 'error_message' | 'error_code'
>;

interface StoredApplicationDoc extends ApplicationRecord {
  before_outcome?: ResumeState | null;
  master_snapshot?: MasterSnapshot | null;
}

interface StoredIterateRunDoc {
  id: string;
  application_id: string;
  cli: string;
  model: string;
  strengths: string[];
  created_at: string;
}

interface StoredValueDoc<T> {
  value: T;
  updated_at: string;
}

function stripMasterSnapshot(doc: StoredApplicationDoc): ApplicationRecord {
  const { master_snapshot: _unused, before_outcome: _previous, ...app } = doc;
  return app;
}

function safeHostname(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return 'Link';
  }
}

export class JobHuntingRepo {
  constructor(private readonly store: DocumentStore) {}

  /* ------------------------------------------------------------------------
   * Settings
   * ------------------------------------------------------------------------ */

  async getSettings(): Promise<AppSettings> {
    const doc = await this.store.getDoc<StoredValueDoc<Partial<AppSettings>>>(
      COLLECTIONS.settings,
      'app_settings'
    );
    const defaults = getDefaultSettings();
    const saved = doc?.value ?? {};
    const mergedStages = {
      ...defaults.ai_stages,
      ...(saved.ai_stages ?? {}),
    };
    const masterSynthesis = saved.ai_stages?.master_synthesis ?? mergedStages.write_docs;
    return {
      writing_style: saved.writing_style ?? DEFAULT_WRITING_STYLE,
      contact_preferences: saved.contact_preferences ?? DEFAULT_CONTACT_PREFERENCES,
      smtp: {
        ...defaults.smtp,
        ...(saved.smtp ?? {}),
      },
      ai_stages: {
        ...mergedStages,
        master_synthesis: masterSynthesis,
      },
      ai_api_keys: {
        ...defaults.ai_api_keys,
        ...(saved.ai_api_keys ?? {}),
      },
    };
  }

  async updateSettings(patch: {
    writing_style?: string;
    contact_preferences?: string;
    smtp?: Partial<AppSettings['smtp']>;
    ai_stages?: Partial<AppSettings['ai_stages']>;
    ai_api_keys?: Partial<AppSettings['ai_api_keys']>;
  }): Promise<AppSettings> {
    const current = await this.getSettings();
    const nextAiStages = {
      ...current.ai_stages,
      ...(patch.ai_stages ?? {}),
    };
    if (!nextAiStages.master_synthesis) {
      nextAiStages.master_synthesis = nextAiStages.write_docs;
    }
    const merged: AppSettings = {
      writing_style: patch.writing_style ?? current.writing_style,
      contact_preferences: patch.contact_preferences ?? current.contact_preferences,
      smtp: {
        ...current.smtp,
        ...(patch.smtp ?? {}),
      },
      ai_stages: nextAiStages,
      ai_api_keys: {
        ...current.ai_api_keys,
        ...(patch.ai_api_keys ?? {}),
      },
    };
    const now = new Date().toISOString();
    await this.store.setDoc<StoredValueDoc<AppSettings>>(COLLECTIONS.settings, 'app_settings', {
      value: merged,
      updated_at: now,
    });
    return merged;
  }

  /* ------------------------------------------------------------------------
   * Master Documents (isolated from existing applications)
   * ------------------------------------------------------------------------ */

  async getMasterDocuments(): Promise<MasterDocuments> {
    const docs = await this.store.listCollection<StoredValueDoc<unknown>>(
      COLLECTIONS.masterDocuments
    );
    const map = new Map(docs.map((d) => [d.id, d.data]));

    const cvDoc = map.get('master_cv');
    const mdDoc = map.get('master_fact_bank');
    const portfolioDoc = map.get('master_portfolio');

    const latestUpdated =
      [cvDoc, mdDoc, portfolioDoc]
        .map((d) => d?.updated_at)
        .filter((ts): ts is string => Boolean(ts))
        .sort()
        .at(-1) ?? new Date().toISOString();

    return {
      master_cv: (cvDoc?.value as TailoredCv | undefined) ?? {
        name: 'Nicholas Yuwito',
        location: '',
        email: '',
        phone: '',
        website: '',
        social_networks: [],
        language: 'en',
        summary: [''],
        education: [],
        experience: [],
        projects: [],
        leadership: [],
        skills: [],
        pdf_title: 'Nicholas Yuwito - CV',
      },
      master_fact_bank: typeof mdDoc?.value === 'string' ? mdDoc.value : '',
      master_portfolio: (portfolioDoc?.value as FullPortfolioData | undefined) ?? {
        meta: {},
        slideOrder: ['cover'],
        slides: { cover: {} },
      },
      updated_at: latestUpdated,
    };
  }

  async updateMasterDocuments(patch: {
    master_cv?: TailoredCv;
    master_fact_bank?: string;
    master_portfolio?: FullPortfolioData;
  }): Promise<MasterDocuments> {
    const now = new Date().toISOString();

    if (patch.master_cv !== undefined) {
      const validated = TailoredCvSchema.parse(patch.master_cv);
      await this.store.setDoc<StoredValueDoc<TailoredCv>>(COLLECTIONS.masterDocuments, 'master_cv', {
        value: validated,
        updated_at: now,
      });
    }
    if (patch.master_fact_bank !== undefined) {
      await this.store.setDoc<StoredValueDoc<string>>(
        COLLECTIONS.masterDocuments,
        'master_fact_bank',
        {
          value: patch.master_fact_bank,
          updated_at: now,
        }
      );
    }
    if (patch.master_portfolio !== undefined) {
      const validated = FullPortfolioDataSchema.parse(patch.master_portfolio);
      await this.store.setDoc<StoredValueDoc<FullPortfolioData>>(
        COLLECTIONS.masterDocuments,
        'master_portfolio',
        {
          value: validated,
          updated_at: now,
        }
      );
    }

    return this.getMasterDocuments();
  }

  /* ------------------------------------------------------------------------
   * Master Onboarding (stored in master_documents / 'master_onboarding')
   * ------------------------------------------------------------------------ */

  async getMasterBundle(): Promise<MasterBundle> {
    const master = await this.getMasterDocuments();
    return MasterBundleSchema.parse({
      schema_version: 1,
      master_cv: cloneJson(master.master_cv),
      master_fact_bank: master.master_fact_bank,
      master_portfolio: cloneJson(master.master_portfolio),
    });
  }

  async getOnboardingState(): Promise<MasterOnboardingState> {
    const doc = await this.store.getDoc<StoredValueDoc<unknown>>(
      COLLECTIONS.masterDocuments,
      MASTER_ONBOARDING_DOC_ID
    );
    if (!doc) {
      return buildDefaultOnboardingState(this.store);
    }
    return MasterOnboardingStateSchema.parse(doc.value);
  }

  async saveOnboardingState(state: MasterOnboardingState): Promise<MasterOnboardingState> {
    const validated = MasterOnboardingStateSchema.parse({
      ...state,
      updated_at: state.updated_at || new Date().toISOString(),
    });
    await this.store.setDoc<StoredValueDoc<MasterOnboardingState>>(
      COLLECTIONS.masterDocuments,
      MASTER_ONBOARDING_DOC_ID,
      {
        value: validated,
        updated_at: validated.updated_at,
      }
    );
    return validated;
  }

  async updateOnboardingState(
    patch: Partial<MasterOnboardingState>
  ): Promise<MasterOnboardingState> {
    const current = await this.getOnboardingState();
    const next: MasterOnboardingState = {
      status: patch.status ?? current.status,
      sources: patch.sources ?? current.sources,
      draft: patch.draft !== undefined ? patch.draft : current.draft,
      error_message: patch.error_message !== undefined ? patch.error_message : current.error_message,
      activity_text: patch.activity_text !== undefined ? patch.activity_text : current.activity_text,
      active_job_id: patch.active_job_id !== undefined ? patch.active_job_id : current.active_job_id,
      active_device_id: patch.active_device_id !== undefined ? patch.active_device_id : current.active_device_id,
      active_device_name: patch.active_device_name !== undefined ? patch.active_device_name : current.active_device_name,
      queued_at: patch.queued_at !== undefined ? patch.queued_at : current.queued_at,
      finalized_at: patch.finalized_at !== undefined ? patch.finalized_at : current.finalized_at,
      updated_at: new Date().toISOString(),
    };
    return this.saveOnboardingState(next);
  }

  async addOnboardingSource(source: OnboardingSource): Promise<MasterOnboardingState> {
    const validated = OnboardingSourceSchema.parse(source);
    const current = await this.getOnboardingState();
    const sources = [...current.sources.filter((s) => s.id !== validated.id), validated];
    return this.updateOnboardingState({
      sources,
      error_message: null,
    });
  }

  async removeOnboardingSource(
    sourceId: string
  ): Promise<{ removed: OnboardingSource | null; state: MasterOnboardingState }> {
    const current = await this.getOnboardingState();
    const removed = current.sources.find((s) => s.id === sourceId) ?? null;
    if (!removed) {
      return { removed: null, state: current };
    }
    const sources = current.sources.filter((s) => s.id !== sourceId);
    const state = await this.updateOnboardingState({ sources });
    return { removed, state };
  }

  async saveOnboardingDraft(
    draft: MasterSynthesisResult,
    status?: OnboardingStatus
  ): Promise<MasterOnboardingState> {
    const validated = MasterSynthesisResultSchema.parse(draft);
    return this.updateOnboardingState({
      draft: validated,
      status: status ?? 'reviewing',
      error_message: null,
      activity_text: null,
    });
  }

  async finalizeOnboarding(bundle?: MasterBundle): Promise<MasterOnboardingState> {
    const current = await this.getOnboardingState();
    const now = new Date().toISOString();

    let targetBundle: MasterBundle;
    let nextDraft: MasterSynthesisResult | null = current.draft;
    if (bundle) {
      targetBundle = MasterBundleSchema.parse(bundle);
      nextDraft = MasterSynthesisResultSchema.parse({
        master_cv: cloneJson(targetBundle.master_cv),
        master_fact_bank: targetBundle.master_fact_bank,
        master_portfolio: cloneJson(targetBundle.master_portfolio),
        conflicts: [],
        missing_info: [],
      });
    } else if (current.draft) {
      targetBundle = MasterBundleSchema.parse({
        schema_version: 1,
        master_cv: cloneJson(current.draft.master_cv),
        master_fact_bank: current.draft.master_fact_bank,
        master_portfolio: cloneJson(current.draft.master_portfolio),
      });
    } else {
      throw new Error('No onboarding draft or master bundle available to finalize');
    }

    await this.updateMasterDocuments({
      master_cv: targetBundle.master_cv,
      master_fact_bank: targetBundle.master_fact_bank,
      master_portfolio: targetBundle.master_portfolio,
    });

    return this.updateOnboardingState({
      status: 'ready',
      draft: nextDraft,
      finalized_at: now,
      error_message: null,
      activity_text: null,
    });
  }

  async reopenOnboarding(): Promise<MasterOnboardingState> {
    const current = await this.getOnboardingState();
    let draft = current.draft;
    if (!draft) {
      const master = await this.getMasterDocuments();
      const hasMasterContent =
        isPopulatedMasterCv(master.master_cv) ||
        master.master_fact_bank.trim().length > 0 ||
        Object.keys(master.master_portfolio.slides ?? {}).length > 1;
      if (hasMasterContent) {
        draft = MasterSynthesisResultSchema.parse({
          master_cv: cloneJson(master.master_cv),
          master_fact_bank: master.master_fact_bank,
          master_portfolio: cloneJson(master.master_portfolio),
          conflicts: [],
          missing_info: [],
        });
      }
    }
    const status: OnboardingStatus =
      current.sources.length > 0 || draft ? 'reviewing' : 'not_started';
    return this.updateOnboardingState({
      draft,
      status,
      error_message: null,
      activity_text: null,
    });
  }

  async skipOnboarding(): Promise<MasterOnboardingState> {
    const current = await this.getOnboardingState();
    const now = new Date().toISOString();
    return this.updateOnboardingState({
      status: 'ready',
      finalized_at: current.finalized_at ?? now,
      error_message: null,
      activity_text: null,
    });
  }

  /* ------------------------------------------------------------------------
   * Applications
   * ------------------------------------------------------------------------ */

  async listApplications(): Promise<ApplicationRecord[]> {
    const docs = await this.store.listCollection<StoredApplicationDoc>(COLLECTIONS.applications);
    return docs
      .map((d) => stripMasterSnapshot(d.data))
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
  }

  async getApplication(id: string): Promise<ApplicationRecord | null> {
    const doc = await this.store.getDoc<StoredApplicationDoc>(COLLECTIONS.applications, id);
    return doc ? stripMasterSnapshot(doc) : null;
  }

  async getApplicationMasterSnapshot(id: string): Promise<MasterSnapshot | null> {
    const doc = await this.store.getDoc<StoredApplicationDoc>(COLLECTIONS.applications, id);
    return doc?.master_snapshot ?? null;
  }

  async createApplication(params: {
    source_type: 'link' | 'screenshot';
    source_value: string;
    role_title?: string;
    company_name?: string;
    screenshot_path?: string | null;
  }): Promise<ApplicationRecord> {
    const id = genId('app');
    const now = new Date().toISOString();
    const roleTitle = params.role_title?.trim() || 'Memproses lowongan…';
    const companyName =
      params.company_name?.trim() ||
      (params.source_type === 'link' ? safeHostname(params.source_value) : 'Screenshot');
    const slug = buildApplicationSlug(companyName, roleTitle, id.slice(-6));

    // Take an immutable snapshot of Master documents at creation time
    const master = await this.getMasterDocuments();
    const snapshot: MasterSnapshot = {
      master_cv: cloneJson(master.master_cv),
      master_fact_bank: master.master_fact_bank,
      master_portfolio: cloneJson(master.master_portfolio),
    };

    const doc: StoredApplicationDoc = {
      id,
      slug,
      role_title: roleTitle,
      company_name: companyName,
      source_type: params.source_type,
      source_value: params.source_value,
      screenshot_path: params.screenshot_path ?? null,
      stage: 'prepare',
      outcome: null,
      interview_skipped: false,
      substatus: 'idle',
      activity_text: null,
      waiting_action: null,
      error_stage: null,
      error_message: null,
      error_code: null,
      job_data: null,
      company_data: null,
      applied_at: null,
      applied_cv_version: null,
      applied_portfolio_version: null,
      created_at: now,
      updated_at: now,
      master_snapshot: snapshot,
    };

    await this.store.setDoc<StoredApplicationDoc>(COLLECTIONS.applications, id, doc);
    await this.addActivityLog(
      id,
      params.source_type === 'link'
        ? 'Lowongan ditambahkan dari link'
        : 'Lowongan ditambahkan dari screenshot'
    );

    return stripMasterSnapshot(doc);
  }

  async refreshMasterSnapshot(appId: string): Promise<void> {
    const existing = await this.store.getDoc<StoredApplicationDoc>(COLLECTIONS.applications, appId);
    if (!existing) return;
    const master = await this.getMasterDocuments();
    await this.store.updateDoc<StoredApplicationDoc>(COLLECTIONS.applications, appId, {
      master_snapshot: {
        master_cv: cloneJson(master.master_cv),
        master_fact_bank: master.master_fact_bank,
        master_portfolio: cloneJson(master.master_portfolio),
      },
      updated_at: new Date().toISOString(),
    });
  }

  async updateApplication(
    id: string,
    patch: {
      role_title?: string;
      company_name?: string;
      source_value?: string;
      screenshot_path?: string | null;
      stage?: ApplicationStage;
      outcome?: ApplicationOutcome | null;
      before_outcome?: ResumeState | null;
      interview_skipped?: boolean;
      substatus?: ApplicationSubstatus;
      activity_text?: string | null;
      waiting_action?: string | null;
      error_stage?: string | null;
      error_message?: string | null;
      error_code?: ErrorCode | null;
      job_data?: ExtractedJob | null;
      company_data?: CompanyResearch | null;
      applied_at?: string | null;
      applied_cv_version?: number | null;
      applied_portfolio_version?: number | null;
      active_job_id?: string | null;
      active_device_id?: string | null;
      active_device_name?: string | null;
      queued_at?: string | null;
      screenshot_storage_key?: string | null;
    }
  ): Promise<ApplicationRecord> {
    const cleanPatch: Partial<StoredApplicationDoc> = {
      updated_at: new Date().toISOString(),
    };
    if (patch.role_title !== undefined) cleanPatch.role_title = patch.role_title;
    if (patch.company_name !== undefined) cleanPatch.company_name = patch.company_name;
    if (patch.source_value !== undefined) cleanPatch.source_value = patch.source_value;
    if (patch.screenshot_path !== undefined) cleanPatch.screenshot_path = patch.screenshot_path;
    if (patch.stage !== undefined) cleanPatch.stage = patch.stage;
    if (patch.outcome !== undefined) cleanPatch.outcome = patch.outcome;
    if (patch.before_outcome !== undefined) cleanPatch.before_outcome = patch.before_outcome;
    if (patch.interview_skipped !== undefined) cleanPatch.interview_skipped = patch.interview_skipped;
    if (patch.substatus !== undefined) cleanPatch.substatus = patch.substatus;
    if (patch.activity_text !== undefined) cleanPatch.activity_text = patch.activity_text;
    if (patch.waiting_action !== undefined) cleanPatch.waiting_action = patch.waiting_action;
    if (patch.error_stage !== undefined) cleanPatch.error_stage = patch.error_stage;
    if (patch.error_message !== undefined) cleanPatch.error_message = patch.error_message;
    if (patch.error_code !== undefined) cleanPatch.error_code = patch.error_code;
    if (patch.job_data !== undefined) cleanPatch.job_data = patch.job_data;
    if (patch.company_data !== undefined) cleanPatch.company_data = patch.company_data;
    if (patch.applied_at !== undefined) cleanPatch.applied_at = patch.applied_at;
    if (patch.applied_cv_version !== undefined) cleanPatch.applied_cv_version = patch.applied_cv_version;
    if (patch.applied_portfolio_version !== undefined) {
      cleanPatch.applied_portfolio_version = patch.applied_portfolio_version;
    }
    if (patch.active_job_id !== undefined) cleanPatch.active_job_id = patch.active_job_id;
    if (patch.active_device_id !== undefined) cleanPatch.active_device_id = patch.active_device_id;
    if (patch.active_device_name !== undefined) cleanPatch.active_device_name = patch.active_device_name;
    if (patch.queued_at !== undefined) cleanPatch.queued_at = patch.queued_at;
    if (patch.screenshot_storage_key !== undefined) {
      cleanPatch.screenshot_storage_key = patch.screenshot_storage_key;
    }

    await this.store.updateDoc<StoredApplicationDoc>(COLLECTIONS.applications, id, cleanPatch);
    const updated = await this.getApplication(id);
    if (!updated) throw new Error('Application not found');
    return updated;
  }

  getStore(): DocumentStore {
    return this.store;
  }

  async deleteApplication(id: string): Promise<boolean> {
    const deleted = await this.store.deleteDoc(COLLECTIONS.applications, id);
    if (!deleted) return false;

    // Cascade delete related documents across NoSQL collections
    const [docs, runs, items, contacts, emails, logs] = await Promise.all([
      this.store.listCollection<DocumentVersionRecord>(COLLECTIONS.documentVersions),
      this.store.listCollection<StoredIterateRunDoc>(COLLECTIONS.iterateRuns),
      this.store.listCollection<FeedbackItemRecord>(COLLECTIONS.feedbackItems),
      this.store.listCollection<ContactRecord>(COLLECTIONS.contacts),
      this.store.listCollection<ScheduledEmailRecord>(COLLECTIONS.scheduledEmails),
      this.store.listCollection<ActivityLogRecord>(COLLECTIONS.activityLogs),
    ]);

    const runIds = new Set(runs.filter((r) => r.data.application_id === id).map((r) => r.id));

    await Promise.all([
      ...docs
        .filter((d) => d.data.application_id === id)
        .map((d) => this.store.deleteDoc(COLLECTIONS.documentVersions, d.id)),
      ...runs
        .filter((r) => r.data.application_id === id)
        .map((r) => this.store.deleteDoc(COLLECTIONS.iterateRuns, r.id)),
      ...items
        .filter((i) => runIds.has(i.data.run_id))
        .map((i) => this.store.deleteDoc(COLLECTIONS.feedbackItems, i.id)),
      ...contacts
        .filter((c) => c.data.application_id === id)
        .map((c) => this.store.deleteDoc(COLLECTIONS.contacts, c.id)),
      this.store.deleteDoc(COLLECTIONS.followUpDrafts, id),
      ...emails
        .filter((e) => e.data.application_id === id)
        .map((e) => this.store.deleteDoc(COLLECTIONS.scheduledEmails, e.id)),
      ...logs
        .filter((l) => l.data.application_id === id)
        .map((l) => this.store.deleteDoc(COLLECTIONS.activityLogs, l.id)),
    ]);

    return true;
  }

  async markInterruptedJobsOnStartup(): Promise<ApplicationRecord[]> {
    const allApps = await this.listApplications();
    const running = allApps.filter((a) => a.substatus === 'running');
    const updated: ApplicationRecord[] = [];
    for (const row of running) {
      const stageGuess =
        row.error_stage ||
        (row.stage === 'prepare'
          ? 'extract_research'
          : row.stage === 'ready'
            ? 'contact_research'
            : row.stage);
      const app = await this.updateApplication(row.id, {
        substatus: 'error',
        error_stage: stageGuess,
        error_code: 'generic',
        error_message: 'Proses terhenti karena aplikasi ditutup. Klik Retry untuk mengulang.',
        activity_text: null,
      });
      await this.addActivityLog(row.id, 'Proses terhenti saat aplikasi ditutup — siap di-retry');
      updated.push(app);
    }
    return updated;
  }

  async updateManualStatus(
    id: string,
    stage: 'interview' | 'outcome' | 'ongoing',
    outcome?: ApplicationOutcome | null
  ): Promise<ApplicationRecord> {
    const existing = await this.store.getDoc<StoredApplicationDoc>(COLLECTIONS.applications, id);
    if (!existing) throw new Error('Application not found');
    if (existing.substatus === 'running') throw new Error('Tunggu proses AI selesai.');

    const idle = {
      substatus: 'idle' as const, activity_text: null, waiting_action: null,
      error_stage: null, error_message: null, error_code: null,
    };
    if (stage !== 'outcome') {
      if (stage === 'ongoing' && !existing.outcome) return stripMasterSnapshot(existing);
      let resume: ResumeState = { ...idle, stage: 'interview' };
      if (stage === 'ongoing') {
        if (existing.before_outcome) {
          resume = existing.before_outcome;
        } else {
          // Old records predate the snapshot. Only infer interviews from explicit history.
          const logs = await this.listActivityLogs(id);
          if (!logs.some(log => log.message === 'Status diubah ke Interview')) {
            resume.stage = existing.applied_at ? 'applied' : existing.job_data ? 'review' : 'prepare';
          }
        }
        if (existing.applied_at && resume.stage !== 'interview') resume = { ...idle, stage: 'applied' };
      }
      const app = await this.updateApplication(id, {
        ...resume, outcome: null, before_outcome: null, interview_skipped: false,
      });
      await this.addActivityLog(id, stage === 'interview' ? 'Status diubah ke Interview' : 'Lamaran dibuka kembali');
      return app;
    }

    if (!outcome) {
      throw new Error('Outcome (accepted or rejected) is required when stage is outcome');
    }

    const { substatus, activity_text, waiting_action, error_stage, error_message, error_code } = existing;
    const previous = existing.stage === 'outcome' ? existing.before_outcome ?? null : {
      stage: existing.stage, substatus, activity_text, waiting_action, error_stage, error_message, error_code,
    };
    const app = await this.updateApplication(id, {
      ...idle,
      stage: 'outcome',
      outcome,
      before_outcome: previous,
      interview_skipped: outcome === 'rejected' &&
        (previous ? previous.stage !== 'interview' : existing.interview_skipped),
    });
    await this.addActivityLog(
      id,
      outcome === 'accepted' ? 'Hasil dicatat: Diterima' : 'Hasil dicatat: Ditolak'
    );
    return app;
  }

  /* ------------------------------------------------------------------------
   * Documents & Versions
   * ------------------------------------------------------------------------ */

  async listDocuments<T = Record<string, unknown>>(
    applicationId: string,
    docType?: DocType
  ): Promise<DocumentVersionRecord<T>[]> {
    const all = await this.store.listCollection<DocumentVersionRecord<T>>(
      COLLECTIONS.documentVersions
    );
    return all
      .map((d) => d.data)
      .filter(
        (d) =>
          d.application_id === applicationId && (docType === undefined || d.doc_type === docType)
      )
      .sort((a, b) => {
        if (a.doc_type !== b.doc_type) return a.doc_type.localeCompare(b.doc_type);
        return a.version_num - b.version_num;
      });
  }

  async getLatestDocument<T = Record<string, unknown>>(
    applicationId: string,
    docType: DocType
  ): Promise<DocumentVersionRecord<T> | null> {
    const docs = await this.listDocuments<T>(applicationId, docType);
    return docs.length > 0 ? docs[docs.length - 1] : null;
  }

  async getDocumentByVersion<T = Record<string, unknown>>(
    applicationId: string,
    docType: DocType,
    versionNum: number
  ): Promise<DocumentVersionRecord<T> | null> {
    const docs = await this.listDocuments<T>(applicationId, docType);
    return docs.find((d) => d.version_num === versionNum) ?? null;
  }

  async saveDocumentVersion<T = Record<string, unknown>>(params: {
    application_id: string;
    doc_type: DocType;
    content: Record<string, unknown>;
    created_by: DocCreatedBy;
    persistToDisk?: boolean;
  }): Promise<DocumentVersionRecord<T>> {
    const app = await this.getApplication(params.application_id);
    if (!app) throw new Error('Application not found');

    const existing = await this.listDocuments<T>(params.application_id, params.doc_type);
    const maxVersion = existing.reduce((max, d) => Math.max(max, d.version_num), 0);
    const versionNum = maxVersion + 1;
    const id = genId('doc');
    const now = new Date().toISOString();

    const doc: DocumentVersionRecord<T> = {
      id,
      application_id: params.application_id,
      doc_type: params.doc_type,
      version_num: versionNum,
      content: cloneJson(params.content) as T,
      is_final: false,
      pdf_path: null,
      created_by: params.created_by,
      created_at: now,
    };

    await this.store.setDoc<DocumentVersionRecord<T>>(COLLECTIONS.documentVersions, id, doc);

    if (params.persistToDisk !== false && !process.env.VERCEL && !process.env.K_SERVICE) {
      try {
        saveDocumentVersionSnapshot(app.slug, params.doc_type, versionNum, params.content);
      } catch {
        // Non-fatal in read-only or isolated environments
      }
    }

    return doc;
  }

  async setDocumentPdfPath(docId: string, pdfPath: string): Promise<void> {
    await this.store.updateDoc<DocumentVersionRecord>(COLLECTIONS.documentVersions, docId, {
      pdf_path: pdfPath,
    });
  }

  async finalizeApplication(id: string): Promise<{
    application: ApplicationRecord;
    cvVersion: DocumentVersionRecord<TailoredCv> | null;
    portfolioVersion: DocumentVersionRecord<PortfolioOverrides> | null;
  }> {
    const existing = await this.getApplication(id);
    if (!existing) throw new Error('Application not found');

    const cvDocs = await this.listDocuments<TailoredCv>(id, 'cv');
    const portfolioDocs = await this.listDocuments<PortfolioOverrides>(id, 'portfolio');
    const latestCv = cvDocs.at(-1) ?? null;
    const latestPortfolio = portfolioDocs.at(-1) ?? null;

    if (latestCv) {
      await Promise.all(
        cvDocs.map((d) =>
          this.store.updateDoc<DocumentVersionRecord>(COLLECTIONS.documentVersions, d.id, {
            is_final: d.id === latestCv.id,
          })
        )
      );
    }
    if (latestPortfolio) {
      await Promise.all(
        portfolioDocs.map((d) =>
          this.store.updateDoc<DocumentVersionRecord>(COLLECTIONS.documentVersions, d.id, {
            is_final: d.id === latestPortfolio.id,
          })
        )
      );
    }

    const app = await this.updateApplication(id, {
      stage: existing.stage === 'prepare' || existing.stage === 'review' ? 'ready' : existing.stage,
      substatus: 'waiting',
      waiting_action: existing.applied_at ? null : 'Kirim lamaran',
      activity_text: null,
      error_code: null,
      error_message: null,
      error_stage: null,
    });

    await this.addActivityLog(
      id,
      `Dokumen difinalkan (CV v${latestCv?.version_num ?? '—'}, Portfolio v${latestPortfolio?.version_num ?? '—'})`
    );

    return {
      application: app,
      cvVersion: latestCv ? { ...latestCv, is_final: true } : null,
      portfolioVersion: latestPortfolio ? { ...latestPortfolio, is_final: true } : null,
    };
  }

  async markApplied(id: string, appliedAt?: string): Promise<ApplicationRecord> {
    const existing = await this.getApplication(id);
    if (!existing) throw new Error('Application not found');

    const cv = await this.getLatestDocument<TailoredCv>(id, 'cv');
    const portfolio = await this.getLatestDocument<PortfolioOverrides>(id, 'portfolio');
    const dateStr = appliedAt || new Date().toISOString().slice(0, 10);

    const app = await this.updateApplication(id, {
      stage:
        existing.stage === 'interview' || existing.stage === 'outcome' ? existing.stage : 'applied',
      substatus: 'idle',
      waiting_action: null,
      activity_text: null,
      applied_at: dateStr,
      applied_cv_version: cv?.version_num ?? null,
      applied_portfolio_version: portfolio?.version_num ?? null,
    });

    await this.addActivityLog(
      id,
      `Lamaran dikirim (${dateStr}) · CV v${cv?.version_num ?? '—'}, Portfolio v${portfolio?.version_num ?? '—'}`
    );

    return app;
  }

  /* ------------------------------------------------------------------------
   * Iterate Runs & Feedback Items
   * ------------------------------------------------------------------------ */

  async saveIterateRun(params: {
    application_id: string;
    cli: string;
    model: string;
    feedback: IterateFeedback;
  }): Promise<IterateRunRecord> {
    const runId = genId('itr');
    const now = new Date().toISOString();

    const runDoc: StoredIterateRunDoc = {
      id: runId,
      application_id: params.application_id,
      cli: params.cli,
      model: params.model,
      strengths: params.feedback.strengths ?? [],
      created_at: now,
    };
    await this.store.setDoc<StoredIterateRunDoc>(COLLECTIONS.iterateRuns, runId, runDoc);

    const items: FeedbackItemRecord[] = [];
    for (const s of params.feedback.suggestions ?? []) {
      const item: FeedbackItemRecord = {
        id: genId('fb'),
        run_id: runId,
        suggestion_id: s.id,
        document: s.document,
        section: s.section,
        reason: s.reason,
        proposal: s.proposal,
        selected: false,
        applied: false,
      };
      await this.store.setDoc<FeedbackItemRecord>(COLLECTIONS.feedbackItems, item.id, item);
      items.push(item);
    }

    return {
      ...runDoc,
      items,
    };
  }

  async getIterateRun(runId: string): Promise<IterateRunRecord | null> {
    const runDoc = await this.store.getDoc<StoredIterateRunDoc>(COLLECTIONS.iterateRuns, runId);
    if (!runDoc) return null;
    const allItems = await this.store.listCollection<FeedbackItemRecord>(COLLECTIONS.feedbackItems);
    const items = allItems.map((i) => i.data).filter((i) => i.run_id === runId);
    return {
      ...runDoc,
      items,
    };
  }

  async listIterateRuns(applicationId: string): Promise<IterateRunRecord[]> {
    const [allRuns, allItems] = await Promise.all([
      this.store.listCollection<StoredIterateRunDoc>(COLLECTIONS.iterateRuns),
      this.store.listCollection<FeedbackItemRecord>(COLLECTIONS.feedbackItems),
    ]);

    const itemsByRun = new Map<string, FeedbackItemRecord[]>();
    for (const { data: item } of allItems) {
      const arr = itemsByRun.get(item.run_id) ?? [];
      arr.push(item);
      itemsByRun.set(item.run_id, arr);
    }

    return allRuns
      .map((r) => r.data)
      .filter((r) => r.application_id === applicationId)
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
      .map((r) => ({
        ...r,
        items: itemsByRun.get(r.id) ?? [],
      }));
  }

  async setFeedbackItemSelected(
    itemId: string,
    selected: boolean
  ): Promise<FeedbackItemRecord | null> {
    const existing = await this.store.getDoc<FeedbackItemRecord>(COLLECTIONS.feedbackItems, itemId);
    if (!existing) return null;
    await this.store.updateDoc<FeedbackItemRecord>(COLLECTIONS.feedbackItems, itemId, { selected });
    return { ...existing, selected };
  }

  async markFeedbackItemsApplied(itemIds: string[], runId?: string): Promise<void> {
    const idSet = new Set(itemIds);
    const allItems = await this.store.listCollection<FeedbackItemRecord>(COLLECTIONS.feedbackItems);

    const targets = runId
      ? allItems.filter(
          ({ data }) =>
            data.run_id === runId && (idSet.has(data.id) || idSet.has(data.suggestion_id))
        )
      : allItems.filter(({ data }) => idSet.has(data.id) || idSet.has(data.suggestion_id));

    await Promise.all(
      targets.map(({ id }) =>
        this.store.updateDoc<FeedbackItemRecord>(COLLECTIONS.feedbackItems, id, { applied: true })
      )
    );
  }

  /* ------------------------------------------------------------------------
   * Contacts & Follow-up Drafts
   * ------------------------------------------------------------------------ */

  async replaceContacts(
    applicationId: string,
    candidates: ContactCandidate[]
  ): Promise<ContactRecord[]> {
    const existing = await this.store.listCollection<ContactRecord>(COLLECTIONS.contacts);
    await Promise.all(
      existing
        .filter((c) => c.data.application_id === applicationId)
        .map((c) => this.store.deleteDoc(COLLECTIONS.contacts, c.id))
    );

    const now = new Date().toISOString();
    const created: ContactRecord[] = [];
    for (const c of candidates) {
      const record: ContactRecord = {
        id: genId('cnt'),
        application_id: applicationId,
        name: c.name,
        title: c.title,
        relevance_reason: c.relevance_reason,
        source_url: c.source_url,
        linkedin_url: c.linkedin_url ?? null,
        work_email: c.work_email ?? null,
        created_at: now,
      };
      await this.store.setDoc<ContactRecord>(COLLECTIONS.contacts, record.id, record);
      created.push(record);
    }
    return created;
  }

  async listContacts(applicationId: string): Promise<ContactRecord[]> {
    const all = await this.store.listCollection<ContactRecord>(COLLECTIONS.contacts);
    return all
      .map((c) => c.data)
      .filter((c) => c.application_id === applicationId)
      .sort((a, b) => a.created_at.localeCompare(b.created_at));
  }

  async getFollowUpDraft(applicationId: string): Promise<FollowUpDraftRecord | null> {
    return this.store.getDoc<FollowUpDraftRecord>(COLLECTIONS.followUpDrafts, applicationId);
  }

  async saveFollowUpDraft(params: {
    application_id: string;
    contact_id: string | null;
    to_email?: string | null;
    drafts: FollowUpDrafts;
  }): Promise<FollowUpDraftRecord> {
    const now = new Date().toISOString();
    const existing = await this.getFollowUpDraft(params.application_id);
    const doc: FollowUpDraftRecord = {
      id: existing?.id ?? genId('drf'),
      application_id: params.application_id,
      contact_id: params.contact_id,
      ...(params.to_email !== undefined
        ? { to_email: params.to_email }
        : existing?.contact_id === params.contact_id && existing.to_email !== undefined
          ? { to_email: existing.to_email }
          : {}),
      email_subject: params.drafts.email_subject,
      email_body: params.drafts.email_body,
      linkedin_message: params.drafts.linkedin_message,
      updated_at: now,
    };
    await this.store.setDoc<FollowUpDraftRecord>(
      COLLECTIONS.followUpDrafts,
      params.application_id,
      doc
    );
    return doc;
  }

  /* ------------------------------------------------------------------------
   * Scheduled Emails
   * ------------------------------------------------------------------------ */

  async createScheduledEmail(params: {
    application_id: string;
    contact_id: string | null;
    to_email: string;
    subject: string;
    body: string;
    scheduled_at: string;
  }): Promise<ScheduledEmailRecord> {
    const id = genId('eml');
    const now = new Date().toISOString();
    const doc: ScheduledEmailRecord = {
      id,
      application_id: params.application_id,
      contact_id: params.contact_id,
      to_email: params.to_email,
      subject: params.subject,
      body: params.body,
      scheduled_at: params.scheduled_at,
      status: 'scheduled',
      error_message: null,
      sent_at: null,
      created_at: now,
      updated_at: now,
    };
    await this.store.setDoc<ScheduledEmailRecord>(COLLECTIONS.scheduledEmails, id, doc);
    await this.addActivityLog(params.application_id, `Email dijadwalkan ke ${params.to_email}`);
    return doc;
  }

  async getScheduledEmail(id: string): Promise<ScheduledEmailRecord | null> {
    return this.store.getDoc<ScheduledEmailRecord>(COLLECTIONS.scheduledEmails, id);
  }

  async listScheduledEmails(applicationId: string): Promise<ScheduledEmailRecord[]> {
    const all = await this.store.listCollection<ScheduledEmailRecord>(COLLECTIONS.scheduledEmails);
    return all
      .map((e) => e.data)
      .filter((e) => e.application_id === applicationId)
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
  }

  async listPendingScheduledEmails(): Promise<ScheduledEmailRecord[]> {
    const all = await this.store.listCollection<ScheduledEmailRecord>(COLLECTIONS.scheduledEmails);
    return all
      .map((e) => e.data)
      .filter((e) => e.status === 'scheduled')
      .sort((a, b) => a.scheduled_at.localeCompare(b.scheduled_at));
  }

  async updateScheduledEmailStatus(
    id: string,
    status: ScheduledEmailStatus,
    extra?: { error_message?: string | null; sent_at?: string | null }
  ): Promise<ScheduledEmailRecord | null> {
    const existing = await this.getScheduledEmail(id);
    if (!existing) return null;
    const patch: Partial<ScheduledEmailRecord> = {
      status,
      error_message: extra?.error_message ?? null,
      sent_at: extra?.sent_at ?? null,
      updated_at: new Date().toISOString(),
    };
    await this.store.updateDoc<ScheduledEmailRecord>(COLLECTIONS.scheduledEmails, id, patch);
    return { ...existing, ...patch };
  }

  async cancelScheduledEmail(id: string): Promise<ScheduledEmailRecord> {
    const existing = await this.getScheduledEmail(id);
    if (!existing) throw new Error('Scheduled email not found');
    if (existing.status === 'sent') {
      throw new Error('Cannot cancel an email that has already been sent');
    }
    const updated = (await this.updateScheduledEmailStatus(id, 'cancelled', {
      error_message: null,
      sent_at: null,
    }))!;
    await this.addActivityLog(
      existing.application_id,
      `Jadwal email ke ${existing.to_email} dibatalkan`
    );
    return updated;
  }

  async rescheduleEmail(
    id: string,
    patch: { scheduled_at: string; to_email?: string; subject?: string; body?: string }
  ): Promise<ScheduledEmailRecord> {
    const existing = await this.getScheduledEmail(id);
    if (!existing) throw new Error('Scheduled email not found');
    if (existing.status === 'sent') {
      throw new Error('Cannot reschedule an email that has already been sent');
    }
    const nextTo = patch.to_email ?? existing.to_email;
    const updatePatch: Partial<ScheduledEmailRecord> = {
      to_email: nextTo,
      subject: patch.subject ?? existing.subject,
      body: patch.body ?? existing.body,
      scheduled_at: patch.scheduled_at,
      status: 'scheduled',
      error_message: null,
      sent_at: null,
      updated_at: new Date().toISOString(),
    };
    await this.store.updateDoc<ScheduledEmailRecord>(COLLECTIONS.scheduledEmails, id, updatePatch);
    await this.addActivityLog(existing.application_id, `Email dijadwalkan ulang ke ${nextTo}`);
    return (await this.getScheduledEmail(id))!;
  }

  /* ------------------------------------------------------------------------
   * Activity Logs
   * ------------------------------------------------------------------------ */

  async addActivityLog(applicationId: string, message: string): Promise<ActivityLogRecord> {
    const id = genId('log');
    const doc: ActivityLogRecord = {
      id,
      application_id: applicationId,
      timestamp: new Date().toISOString(),
      message,
    };
    await this.store.setDoc<ActivityLogRecord>(COLLECTIONS.activityLogs, id, doc);
    return doc;
  }

  async listActivityLogs(applicationId: string): Promise<ActivityLogRecord[]> {
    const all = await this.store.listCollection<ActivityLogRecord>(COLLECTIONS.activityLogs);
    return all
      .map((l) => l.data)
      .filter((l) => l.application_id === applicationId)
      .sort((a, b) => b.timestamp.localeCompare(a.timestamp));
  }

  /* ------------------------------------------------------------------------
   * Full Detail Response
   * ------------------------------------------------------------------------ */

  async getApplicationDetail(id: string): Promise<ApplicationDetailResponse | null> {
    const app = await this.getApplication(id);
    if (!app) return null;

    const [
      cvDocs,
      portfolioDocs,
      motivationDocs,
      masterSnapshot,
      iterateRuns,
      contacts,
      followUpDraft,
      scheduledEmails,
      activityLogs,
    ] = await Promise.all([
      this.listDocuments<TailoredCv>(id, 'cv'),
      this.listDocuments<PortfolioOverrides>(id, 'portfolio'),
      this.listDocuments<MotivationLetter>(id, 'motivation_letter'),
      this.getApplicationMasterSnapshot(id),
      this.listIterateRuns(id),
      this.listContacts(id),
      this.getFollowUpDraft(id),
      this.listScheduledEmails(id),
      this.listActivityLogs(id),
    ]);

    return {
      application: app,
      documents: {
        cv: cvDocs,
        portfolio: portfolioDocs,
        motivation_letter: motivationDocs,
      },
      master_snapshot: masterSnapshot,
      iterate_runs: iterateRuns,
      contacts,
      follow_up_draft: followUpDraft,
      scheduled_emails: scheduledEmails,
      activity_logs: activityLogs,
    };
  }
}
