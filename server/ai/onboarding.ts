import { MasterBundleSchema, MasterSynthesisResultSchema } from '../../shared/schemas.js';
import type {
  AiStageConfig,
  AppSettings,
  ChatGptImportResult,
  MasterBundle,
  MasterBundleDiff,
  MasterConflict,
  MasterSynthesisResult,
  OnboardingSource,
} from '../../shared/types.js';
import { buildMasterSynthesisPrompt } from './prompts.js';
import { runStructuredAi } from './runner.js';
import { decodeBlobPath, getBlobWithMeta, isBlobPath } from '../storage/blob-store.js';

const MAX_FIX_PROMPT_INPUT_CHARS = 16_000;

export async function runMasterSynthesis(params: {
  sources: OnboardingSource[];
  settings: AppSettings;
  aiOverride?: AiStageConfig;
  oidcToken?: string;
  onLog?: (msg: string) => Promise<void> | void;
}): Promise<MasterSynthesisResult> {
  const usableTextSources = params.sources.filter((s) => s.raw_text.trim().length > 0);
  const rawImagePaths = params.sources
    .map((s) => s.image_path)
    .filter((p): p is string => typeof p === 'string' && p.trim().length > 0);

  if (usableTextSources.length === 0 && rawImagePaths.length === 0) {
    throw new Error(
      'Minimal satu sumber harus berisi teks terbaca atau gambar yang valid sebelum menyusun Master CV & Portfolio.'
    );
  }

  const imagePaths: string[] = [];
  for (const imgPath of rawImagePaths) {
    if (isBlobPath(imgPath)) {
      const blob = await getBlobWithMeta(decodeBlobPath(imgPath));
      if (!blob) {
        throw new Error(`Gambar onboarding tidak ditemukan di storage: ${imgPath}`);
      }
      imagePaths.push(`data:${blob.mimeType};base64,${blob.buffer.toString('base64')}`);
    } else {
      imagePaths.push(imgPath);
    }
  }

  const stageConfig: AiStageConfig =
    params.aiOverride && params.aiOverride.cli && params.aiOverride.model
      ? params.aiOverride
      : (params.settings.ai_stages.master_synthesis ?? params.settings.ai_stages.write_docs);

  await params.onLog?.(
    `Menyusun Master CV, Fact Bank, dan Portfolio dari ${params.sources.length} sumber menggunakan ${stageConfig.cli} (${stageConfig.model})...`
  );

  const prompt = buildMasterSynthesisPrompt(params.sources);
  const result = await runStructuredAi({
    stage: 'master_synthesis',
    cli: stageConfig.cli,
    model: stageConfig.model,
    prompt,
    schema: MasterSynthesisResultSchema,
    schemaName: 'MasterSynthesisResult',
    imagePaths,
    apiKeys: params.settings.ai_api_keys,
    oidcToken: params.oidcToken,
    timeoutMs: 240_000,
  });

  await params.onLog?.(
    `Sintesis selesai: ${result.data.master_cv.experience.length} pengalaman, ${result.data.master_cv.projects.length} proyek, ${result.data.master_portfolio.slideOrder.length} slide, ${result.data.conflicts.length} konflik terdeteksi.`
  );

  return result.data;
}

export function computeMasterBundleDiff(
  before: MasterBundle | null,
  after: MasterBundle
): MasterBundleDiff {
  const oldName = before?.master_cv.name ?? '';
  const newName = after.master_cv.name ?? '';
  const nameChanged = before !== null && oldName !== newName;

  const oldSummary = JSON.stringify(before?.master_cv.summary ?? []);
  const newSummary = JSON.stringify(after.master_cv.summary ?? []);
  const summaryChanged = before === null ? newSummary.length > 2 : oldSummary !== newSummary;

  const experienceBefore = before?.master_cv.experience.length ?? 0;
  const experienceAfter = after.master_cv.experience.length;
  const projectsBefore = before?.master_cv.projects.length ?? 0;
  const projectsAfter = after.master_cv.projects.length;
  const educationBefore = before?.master_cv.education.length ?? 0;
  const educationAfter = after.master_cv.education.length;
  const skillsBefore = before?.master_cv.skills.length ?? 0;
  const skillsAfter = after.master_cv.skills.length;
  const slidesBefore = before?.master_portfolio.slideOrder.length ?? 0;
  const slidesAfter = after.master_portfolio.slideOrder.length;
  const factBankBefore = before?.master_fact_bank.length ?? 0;
  const factBankAfter = after.master_fact_bank.length;

  const notes: string[] = [];
  if (!before) {
    notes.push('Draft Master baru akan dibuat dari JSON impor.');
  }
  if (nameChanged) {
    notes.push(`Nama berubah dari "${oldName}" ke "${newName}".`);
  }
  if (before && summaryChanged) {
    notes.push('Ringkasan (summary) CV diperbarui.');
  }
  if (experienceBefore !== experienceAfter) {
    notes.push(`Jumlah pengalaman kerja: ${experienceBefore} → ${experienceAfter}.`);
  }
  if (projectsBefore !== projectsAfter) {
    notes.push(`Jumlah proyek: ${projectsBefore} → ${projectsAfter}.`);
  }
  if (educationBefore !== educationAfter) {
    notes.push(`Jumlah riwayat pendidikan: ${educationBefore} → ${educationAfter}.`);
  }
  if (skillsBefore !== skillsAfter) {
    notes.push(`Jumlah grup skill: ${skillsBefore} → ${skillsAfter}.`);
  }
  if (slidesBefore !== slidesAfter) {
    notes.push(`Jumlah slide portfolio: ${slidesBefore} → ${slidesAfter}.`);
  }
  if (factBankBefore !== factBankAfter) {
    const delta = factBankAfter - factBankBefore;
    const sign = delta > 0 ? '+' : '';
    notes.push(`Panjang Fact Bank: ${factBankBefore} → ${factBankAfter} karakter (${sign}${delta}).`);
  }
  if (notes.length === 0) {
    notes.push('Struktur dan jumlah entri sama; isi detail teks mungkin diperbarui.');
  }

  return {
    name_changed: nameChanged,
    old_name: oldName,
    new_name: newName,
    summary_changed: summaryChanged,
    experience_before: experienceBefore,
    experience_after: experienceAfter,
    projects_before: projectsBefore,
    projects_after: projectsAfter,
    education_before: educationBefore,
    education_after: educationAfter,
    skills_before: skillsBefore,
    skills_after: skillsAfter,
    slides_before: slidesBefore,
    slides_after: slidesAfter,
    fact_bank_chars_before: factBankBefore,
    fact_bank_chars_after: factBankAfter,
    notes,
  };
}

export function buildChatGptEditPrompt(params: {
  bundle: MasterBundle;
  conflicts?: MasterConflict[];
  missingInfo?: string[];
}): string {
  const conflicts = params.conflicts ?? [];
  const missingInfo = params.missingInfo ?? [];

  const sections: string[] = [
    'Anda adalah asisten editor CV, Fact Bank, dan Portfolio profesional.',
    'Saya ingin meninjau, merapikan, dan memperbarui Master Bundle JSON saya di bawah ini melalui percakapan.',
    '',
    'ATURAN KETAT (WAJIB DIPATUHI):',
    '1. Pertahankan struktur dan nama key JSON persis seperti skema MasterBundle:',
    '   - `schema_version`: harus angka `1`',
    '   - `master_cv`: { name, location, email, phone, website, social_networks[], language ("en"|"id"), summary[], education[], experience[], projects[], leadership[], skills[], pdf_title }',
    '   - `master_fact_bank`: string markdown berisi fakta terverifikasi',
    '   - `master_portfolio`: { meta: object, slideOrder: string[] (minimal 1, gunakan key bersih seperti "cover", "profile", "experience_1", "project_1", "skills", "closing"), slides: Record<string, object> }',
    '2. JANGAN mengarang fakta, angka, metrik, tanggal, nama perusahaan, jabatan, gelar, atau skill yang tidak saya konfirmasi.',
    '3. Bantu saya menyelesaikan semua konflik data dan melengkapi informasi yang kurang sebelum mengeluarkan hasil akhir.',
    '4. Saat saya sudah selesai mengonfirmasi perubahan, keluarkan jawaban FINAL sebagai SATU blok ```json``` yang valid sesuai MasterBundleSchema tanpa komentar di dalam JSON.',
  ];

  if (conflicts.length > 0) {
    sections.push('', 'KONFLIK DATA YANG PERLU DIKONFIRMASI:');
    for (const c of conflicts) {
      const srcLabel = c.sources.length > 0 ? ` [sumber: ${c.sources.join(', ')}]` : '';
      sections.push(`- ${c.field}${srcLabel}: ${c.detail}`);
    }
  }

  if (missingInfo.length > 0) {
    sections.push('', 'INFORMASI YANG MASIH KURANG:');
    for (const item of missingInfo) {
      sections.push(`- ${item}`);
    }
  }

  sections.push(
    '',
    'MASTER BUNDLE JSON SAAT INI:',
    '```json',
    JSON.stringify(params.bundle, null, 2),
    '```',
    '',
    'Langkah pertama: ajukan pertanyaan klarifikasi singkat untuk konflik/info yang kurang (jika ada), lalu tunggu konfirmasi saya sebelum menulis JSON final.'
  );

  return sections.join('\n');
}

export function buildChatGptFixPrompt(params: {
  rawInput: string;
  errors: Array<{ path: string; message: string }>;
}): string {
  const trimmedInput =
    params.rawInput.length > MAX_FIX_PROMPT_INPUT_CHARS
      ? `${params.rawInput.slice(0, MAX_FIX_PROMPT_INPUT_CHARS)}\n... [DIPOTONG]`
      : params.rawInput;

  const errorLines = params.errors.map((e) => `- \`${e.path || '(root)'}\`: ${e.message}`);

  return [
    'JSON Master Bundle yang Anda berikan sebelumnya gagal validasi skema.',
    'Tolong perbaiki error berikut TANPA mengubah fakta, angka, atau data yang sudah benar, lalu kembalikan SATU blok ```json``` lengkap yang valid sesuai MasterBundleSchema (`schema_version: 1`, `master_cv`, `master_fact_bank`, `master_portfolio`).',
    '',
    'DAFTAR ERROR VALIDASI:',
    ...errorLines,
    '',
    'JSON SEBELUMNYA:',
    '```json',
    trimmedInput,
    '```',
    '',
    'Balas hanya dengan blok ```json``` yang sudah diperbaiki agar bisa langsung saya paste kembali.',
  ].join('\n');
}

function stripJsonCodeFence(rawText: string): string {
  const trimmed = rawText.trim();
  const fencedJson = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  if (fencedJson && fencedJson[1]) {
    return fencedJson[1].trim();
  }
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    return trimmed.slice(firstBrace, lastBrace + 1).trim();
  }
  return trimmed;
}

export function parseAndValidateChatGptImport(params: {
  rawText: string;
  currentBundle: MasterBundle | null;
}): ChatGptImportResult {
  const cleaned = stripJsonCodeFence(params.rawText);

  let jsonValue: unknown;
  try {
    jsonValue = JSON.parse(cleaned);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const errors = [
      {
        path: '(json)',
        message: `Format JSON tidak valid: ${message}`,
      },
    ];
    return {
      valid: false,
      applied: false,
      errors,
      bundle: null,
      diff: null,
      fix_prompt: buildChatGptFixPrompt({ rawInput: params.rawText, errors }),
    };
  }

  const parsed = MasterBundleSchema.safeParse(jsonValue);
  if (!parsed.success) {
    const errors = parsed.error.issues.map((issue) => ({
      path: issue.path.length > 0 ? issue.path.join('.') : '(root)',
      message: issue.message,
    }));
    return {
      valid: false,
      applied: false,
      errors,
      bundle: null,
      diff: null,
      fix_prompt: buildChatGptFixPrompt({ rawInput: params.rawText, errors }),
    };
  }

  return {
    valid: true,
    applied: false,
    errors: [],
    bundle: parsed.data,
    diff: computeMasterBundleDiff(params.currentBundle, parsed.data),
    fix_prompt: null,
  };
}
