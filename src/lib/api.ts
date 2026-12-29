import type {
  AgentDevicePublic,
  AgentPairInspectResponse,
  AiDiscoveryResult,
  AiStageConfig,
  AppSettings,
  ApplicationDetailResponse,
  ApplicationOutcome,
  ApplicationRecord,
  AuthResponse,
  AuthStatusResponse,
  ChatGptImportResult,
  DocType,
  DocumentVersionRecord,
  FeedbackItemRecord,
  FollowUpDraftRecord,
  FullPortfolioData,
  MasterBundle,
  MasterDocuments,
  MasterOnboardingState,
  OnboardingSource,
  OnboardingSourceType,
  TailoredCv,
  UpdateOnboardingDraft,
} from '@shared/types';

export class ApiError extends Error {
  status: number;
  data: unknown;
  constructor(message: string, status: number, data: unknown = null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.data = data;
  }
}

let unauthorizedHandler: (() => void) | null = null;

export function setUnauthorizedHandler(fn: (() => void) | null) {
  unauthorizedHandler = fn;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (init?.body && !(init.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const res = await fetch(path, {
    credentials: 'same-origin',
    ...init,
    headers,
  });
  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    let data: unknown = null;
    try {
      const json = (await res.json()) as { error?: string; message?: string };
      data = json;
      message = json.error || json.message || message;
    } catch {
      try {
        const text = await res.text();
        if (text) message = text.slice(0, 240);
      } catch {
        // ignore
      }
    }
    if (res.status === 401 && !path.startsWith('/api/auth/') && unauthorizedHandler) {
      unauthorizedHandler();
    }
    throw new ApiError(message, res.status, data);
  }
  return (await res.json()) as T;
}

export const api = {
  // Auth
  async authStatus() {
    return request<AuthStatusResponse | { localWorkspace: true }>('/api/auth/status');
  },

  async authSetup(payload: { username: string; password: string }): Promise<AuthResponse> {
    return request<AuthResponse>('/api/auth/setup', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async authLogin(payload: { username: string; password: string }): Promise<AuthResponse> {
    return request<AuthResponse>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async authLogout(): Promise<void> {
    await request<{ ok: true }>('/api/auth/logout', {
      method: 'POST',
    });
  },

  // Applications
  async listApplications(): Promise<ApplicationRecord[]> {
    const res = await request<{ applications: ApplicationRecord[] }>('/api/applications');
    return res.applications;
  },

  async getApplicationDetail(id: string): Promise<ApplicationDetailResponse> {
    return request<ApplicationDetailResponse>(`/api/applications/${encodeURIComponent(id)}`);
  },

  async createApplication(input: {
    source_type: 'link' | 'screenshot';
    source_url?: string;
    screenshot_file?: File;
    ai_override?: AiStageConfig;
    defer_processing?: boolean;
  }): Promise<ApplicationRecord> {
    if (input.source_type === 'screenshot' && input.screenshot_file) {
      const form = new FormData();
      form.append('source_type', 'screenshot');
      form.append('screenshot', input.screenshot_file);
      if (input.ai_override) {
        form.append('ai_override', JSON.stringify(input.ai_override));
      }
      if (input.defer_processing !== undefined) {
        form.append('defer_processing', String(input.defer_processing));
      }
      const res = await request<{ application: ApplicationRecord }>('/api/applications', {
        method: 'POST',
        body: form,
      });
      return res.application;
    }
    const res = await request<{ application: ApplicationRecord }>('/api/applications', {
      method: 'POST',
      body: JSON.stringify({
        source_type: input.source_type,
        source_url: input.source_url,
        ai_override: input.ai_override,
        defer_processing: input.defer_processing,
      }),
    });
    return res.application;
  },

  async processQueuedApplications(params?: {
    ids?: string[];
    ai_override?: AiStageConfig;
  }): Promise<{ started_count: number; applications: ApplicationRecord[] }> {
    return request<{ started_count: number; applications: ApplicationRecord[] }>(
      '/api/applications/process-queued',
      {
        method: 'POST',
        body: JSON.stringify(params ?? {}),
      }
    );
  },

  async deleteApplication(id: string): Promise<void> {
    await request<{ ok: true }>(`/api/applications/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  async uploadRecoveryScreenshot(id: string, file: File): Promise<ApplicationRecord> {
    const form = new FormData();
    form.append('screenshot', file);
    const res = await request<{ application: ApplicationRecord }>(
      `/api/applications/${encodeURIComponent(id)}/screenshot`,
      {
        method: 'POST',
        body: form,
      }
    );
    return res.application;
  },

  async retryStage(id: string, ai_override?: AiStageConfig): Promise<void> {
    await request<{ ok: true }>(`/api/applications/${encodeURIComponent(id)}/retry`, {
      method: 'POST',
      body: JSON.stringify(ai_override ? { ai_override } : {}),
    });
  },

  async updateStatus(
    id: string,
    stage: 'interview' | 'outcome' | 'ongoing',
    outcome?: ApplicationOutcome | null
  ): Promise<ApplicationRecord> {
    const res = await request<{ application: ApplicationRecord }>(
      `/api/applications/${encodeURIComponent(id)}/status`,
      {
        method: 'PATCH',
        body: JSON.stringify({ stage, outcome }),
      }
    );
    return res.application;
  },

  // Documents
  async saveDocument<T = Record<string, unknown>>(
    id: string,
    docType: DocType,
    content: T
  ): Promise<DocumentVersionRecord<T>> {
    const res = await request<{ version: DocumentVersionRecord<T> }>(
      `/api/applications/${encodeURIComponent(id)}/documents/${docType}`,
      {
        method: 'PUT',
        body: JSON.stringify({ content }),
      }
    );
    return res.version;
  },

  async generateMotivationLetter(id: string, ai_override?: AiStageConfig): Promise<void> {
    await request<{ ok: true }>(`/api/applications/${encodeURIComponent(id)}/motivation-letter`, {
      method: 'POST',
      body: JSON.stringify(ai_override ? { ai_override } : {}),
    });
  },

  async runIterate(id: string, ai_override?: AiStageConfig): Promise<void> {
    await request<{ ok: true }>(`/api/applications/${encodeURIComponent(id)}/iterate`, {
      method: 'POST',
      body: JSON.stringify(ai_override ? { ai_override } : {}),
    });
  },

  async toggleFeedbackItem(
    id: string,
    itemId: string,
    selected: boolean
  ): Promise<FeedbackItemRecord> {
    const res = await request<{ item: FeedbackItemRecord }>(
      `/api/applications/${encodeURIComponent(id)}/feedback/${encodeURIComponent(itemId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ selected }),
      }
    );
    return res.item;
  },

  async applySelectedFeedback(
    id: string,
    selected_ids: string[],
    ai_override?: AiStageConfig
  ): Promise<void> {
    await request<{ ok: true }>(`/api/applications/${encodeURIComponent(id)}/apply-selected`, {
      method: 'POST',
      body: JSON.stringify(ai_override ? { selected_ids, ai_override } : { selected_ids }),
    });
  },

  async finalizeApplication(id: string): Promise<ApplicationRecord> {
    const res = await request<{ application: ApplicationRecord }>(
      `/api/applications/${encodeURIComponent(id)}/finalize`,
      {
        method: 'POST',
      }
    );
    return res.application;
  },

  async markApplied(id: string, applied_at?: string): Promise<ApplicationRecord> {
    const res = await request<{ application: ApplicationRecord }>(
      `/api/applications/${encodeURIComponent(id)}/mark-applied`,
      {
        method: 'POST',
        body: JSON.stringify(applied_at ? { applied_at } : {}),
      }
    );
    return res.application;
  },

  // Contacts & Follow-up
  async refreshContacts(id: string, ai_override?: AiStageConfig): Promise<void> {
    await request<{ ok: true }>(`/api/applications/${encodeURIComponent(id)}/contacts/refresh`, {
      method: 'POST',
      body: JSON.stringify(ai_override ? { ai_override } : {}),
    });
  },

  async generateFollowUpDrafts(
    id: string,
    contact_id?: string | null,
    ai_override?: AiStageConfig
  ): Promise<void> {
    await request<{ ok: true }>(`/api/applications/${encodeURIComponent(id)}/followup/generate`, {
      method: 'POST',
      body: JSON.stringify({
        contact_id: contact_id ?? null,
        ...(ai_override ? { ai_override } : {}),
      }),
    });
  },

  async saveFollowUpDraft(
    id: string,
    payload: {
      contact_id?: string | null;
      to_email?: string | null;
      email_subject: string;
      email_body: string;
      linkedin_message: string;
    }
  ): Promise<FollowUpDraftRecord> {
    const res = await request<{ draft: FollowUpDraftRecord }>(
      `/api/applications/${encodeURIComponent(id)}/followup`,
      {
        method: 'PUT',
        body: JSON.stringify(payload),
      }
    );
    return res.draft;
  },

  // PDF URLs
  cvPdfUrl(id: string, version?: number): string {
    const q = version != null ? `?version=${encodeURIComponent(String(version))}` : '';
    return `/api/applications/${encodeURIComponent(id)}/pdf/cv${q}`;
  },

  portfolioPdfUrl(id: string, version?: number): string {
    const q = version != null ? `?version=${encodeURIComponent(String(version))}` : '';
    return `/api/applications/${encodeURIComponent(id)}/pdf/portfolio${q}`;
  },

  masterCvPdfUrl(): string {
    return '/api/master/pdf/cv';
  },

  masterPortfolioPdfUrl(): string {
    return '/api/master/pdf/portfolio';
  },

  // Master Documents
  async getMaster(): Promise<MasterDocuments> {
    return request<MasterDocuments>('/api/master');
  },

  async updateMaster(payload: {
    master_cv?: TailoredCv;
    master_fact_bank?: string;
    master_portfolio?: FullPortfolioData;
  }): Promise<MasterDocuments> {
    return request<MasterDocuments>('/api/master', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  // Settings & AI Discovery
  async getSettings(): Promise<AppSettings> {
    return request<AppSettings>('/api/settings');
  },

  async updateSettings(payload: {
    writing_style?: string;
    contact_preferences?: string;
    ai_stages?: Partial<AppSettings['ai_stages']>;
    ai_api_keys?: Partial<AppSettings['ai_api_keys']>;
  }): Promise<AppSettings> {
    return request<AppSettings>('/api/settings', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  async discoverAi(refresh = false): Promise<AiDiscoveryResult> {
    return request<AiDiscoveryResult>(`/api/ai/discovery${refresh ? '?refresh=1' : ''}`);
  },

  // Master Onboarding
  async getOnboarding(): Promise<MasterOnboardingState> {
    return request<MasterOnboardingState>('/api/onboarding');
  },

  async addOnboardingFileSource(input: {
    source_type: OnboardingSourceType;
    file: File;
    label?: string;
  }): Promise<{ source: OnboardingSource; state: MasterOnboardingState }> {
    const form = new FormData();
    form.append('source_type', input.source_type);
    if (input.label) form.append('label', input.label);
    form.append('file', input.file);
    return request<{ source: OnboardingSource; state: MasterOnboardingState }>(
      '/api/onboarding/sources',
      {
        method: 'POST',
        body: form,
      }
    );
  },

  async addOnboardingTextSource(input: {
    source_type: OnboardingSourceType;
    input_kind: 'url' | 'text';
    label?: string;
    text?: string;
    url?: string;
  }): Promise<{ source: OnboardingSource; state: MasterOnboardingState }> {
    return request<{ source: OnboardingSource; state: MasterOnboardingState }>(
      '/api/onboarding/sources',
      {
        method: 'POST',
        body: JSON.stringify(input),
      }
    );
  },

  async deleteOnboardingSource(sourceId: string): Promise<{ state: MasterOnboardingState }> {
    return request<{ state: MasterOnboardingState }>(
      `/api/onboarding/sources/${encodeURIComponent(sourceId)}`,
      {
        method: 'DELETE',
      }
    );
  },

  async generateOnboardingDraft(
    ai_override?: AiStageConfig
  ): Promise<{ state: MasterOnboardingState }> {
    return request<{ state: MasterOnboardingState }>('/api/onboarding/generate', {
      method: 'POST',
      body: JSON.stringify(ai_override ? { ai_override } : {}),
    });
  },

  async getOnboardingChatGptPrompt(
    source: 'draft' | 'master'
  ): Promise<{ prompt: string; filename: string }> {
    return request<{ prompt: string; filename: string }>(
      `/api/onboarding/export?format=prompt&source=${encodeURIComponent(source)}`
    );
  },

  getOnboardingExportJsonUrl(source: 'draft' | 'master'): string {
    return `/api/onboarding/export?format=json&source=${encodeURIComponent(source)}`;
  },

  async importOnboardingBundle(payload: {
    raw_text: string;
    apply?: boolean;
    target?: 'draft' | 'master';
  }): Promise<ChatGptImportResult> {
    try {
      return await request<ChatGptImportResult>('/api/onboarding/import', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
    } catch (err) {
      if (
        err instanceof ApiError &&
        err.data &&
        typeof err.data === 'object' &&
        'valid' in err.data &&
        'errors' in err.data
      ) {
        return err.data as ChatGptImportResult;
      }
      throw err;
    }
  },

  async saveOnboardingDraft(
    payload: UpdateOnboardingDraft
  ): Promise<{ state: MasterOnboardingState }> {
    return request<{ state: MasterOnboardingState }>('/api/onboarding/draft', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  async finalizeOnboarding(bundle?: MasterBundle): Promise<{ state: MasterOnboardingState }> {
    return request<{ state: MasterOnboardingState }>('/api/onboarding/finalize', {
      method: 'POST',
      body: JSON.stringify(bundle ? { bundle } : {}),
    });
  },

  async reopenOnboarding(): Promise<{ state: MasterOnboardingState }> {
    return request<{ state: MasterOnboardingState }>('/api/onboarding/reopen', {
      method: 'POST',
    });
  },

  async skipOnboarding(): Promise<{ state: MasterOnboardingState }> {
    return request<{ state: MasterOnboardingState }>('/api/onboarding/skip', {
      method: 'POST',
    });
  },

  async cancelOnboardingJob(): Promise<{ state: MasterOnboardingState }> {
    return request<{ state: MasterOnboardingState }>('/api/onboarding/cancel', {
      method: 'POST',
    });
  },

  async cancelApplicationJob(id: string): Promise<{ application: ApplicationRecord | null }> {
    return request<{ application: ApplicationRecord | null }>(
      `/api/applications/${encodeURIComponent(id)}/cancel`,
      { method: 'POST' }
    );
  },

  // Go Companion Bridge (/api/agent/*)
  async listAgentDevices(): Promise<AgentDevicePublic[]> {
    const res = await request<{ devices: AgentDevicePublic[] }>('/api/agent/devices');
    return res.devices;
  },

  async inspectPairCode(code: string): Promise<AgentPairInspectResponse> {
    return request<AgentPairInspectResponse>(
      `/api/agent/pair/inspect?code=${encodeURIComponent(code)}`
    );
  },

  async approvePairCode(
    user_code: string,
    decision: 'approve' | 'deny'
  ): Promise<{ ok: true; status: 'approved' | 'denied'; device_name: string; os: string }> {
    return request('/api/agent/pair/approve', {
      method: 'POST',
      body: JSON.stringify({ user_code, decision }),
    });
  },

  async revokeAgentDevice(deviceId: string): Promise<{ ok: true; device: AgentDevicePublic }> {
    return request(`/api/agent/devices/${encodeURIComponent(deviceId)}/revoke`, {
      method: 'POST',
    });
  },
};
