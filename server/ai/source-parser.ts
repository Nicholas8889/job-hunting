import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { extractText } from 'unpdf';
import mammoth from 'mammoth';
import type { OnboardingSource, OnboardingSourceType } from '../../shared/types.js';
import {
  isOnboardingImageExt,
  MAX_ONBOARDING_FILE_BYTES,
  saveOnboardingFile,
} from '../storage/onboarding-files.js';
import {
  encodeBlobPath,
  inferMimeType,
  putBlob,
  shouldUseRemoteBlobStore,
} from '../storage/blob-store.js';
import { fetchJobUrl } from './pipeline.js';

export const MAX_SOURCE_TEXT_CHARS = 28_000;

const TEXT_EXTENSIONS = new Set(['.txt', '.md', '.json', '.yaml', '.yml']);
const SUPPORTED_EXTENSIONS_LABEL = '.txt, .md, .json, .yaml, .yml, .pdf, .docx, .png, .jpg, .jpeg, .webp, .gif';

const MIME_TO_EXT: Record<string, string> = {
  'text/plain': '.txt',
  'text/markdown': '.md',
  'application/json': '.json',
  'application/yaml': '.yaml',
  'text/yaml': '.yaml',
  'application/pdf': '.pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
};

function truncateText(text: string): { text: string; truncated: boolean } {
  const normalized = text.replace(/\r\n/g, '\n').trim();
  if (normalized.length <= MAX_SOURCE_TEXT_CHARS) {
    return { text: normalized, truncated: false };
  }
  return {
    text: normalized.slice(0, MAX_SOURCE_TEXT_CHARS),
    truncated: true,
  };
}

function appendWarning(existing: string | null, next: string): string {
  return existing ? `${existing} ${next}` : next;
}

function resolveExtension(originalName: string, mimeType?: string): string {
  const rawExt = path.extname(path.basename(originalName || '')).toLowerCase();
  if (rawExt) return rawExt;
  if (mimeType) {
    const normalizedMime = mimeType.split(';')[0]?.trim().toLowerCase() ?? '';
    return MIME_TO_EXT[normalizedMime] ?? '';
  }
  return '';
}

function isLinkedInHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return lower === 'linkedin.com' || lower.endsWith('.linkedin.com');
}

export async function parseOnboardingFileSource(params: {
  sourceType: OnboardingSourceType;
  originalName: string;
  mimeType?: string;
  buffer: Buffer;
  label?: string;
}): Promise<OnboardingSource> {
  const now = new Date().toISOString();
  const baseName = path.basename(params.originalName || 'file');
  const label = params.label?.trim() || baseName;

  if (!Buffer.isBuffer(params.buffer) || params.buffer.length === 0) {
    throw new Error('File yang diunggah kosong.');
  }
  if (params.buffer.length > MAX_ONBOARDING_FILE_BYTES) {
    throw new Error('Ukuran file melebihi batas maksimum 10 MB.');
  }

  const ext = resolveExtension(baseName, params.mimeType);
  const isImage = isOnboardingImageExt(ext);
  const isText = TEXT_EXTENSIONS.has(ext);
  const isPdf = ext === '.pdf';
  const isDocx = ext === '.docx';

  if (!isImage && !isText && !isPdf && !isDocx) {
    throw new Error(
      `Format file "${ext || 'tanpa ekstensi'}" tidak didukung. Format yang didukung: ${SUPPORTED_EXTENSIONS_LABEL}.`
    );
  }

  const sourceId = randomUUID();
  const safeOriginalName = path.extname(baseName) ? baseName : `${baseName}${ext}`;
  let filePath: string;
  if (shouldUseRemoteBlobStore()) {
    const mimeType = params.mimeType || inferMimeType(safeOriginalName);
    const ref = await putBlob({
      storageKey: `onboarding/${sourceId}${ext}`,
      buffer: params.buffer,
      mimeType,
      filename: safeOriginalName,
    });
    filePath = encodeBlobPath(ref.storage_key);
  } else {
    const saved = saveOnboardingFile({
      originalName: safeOriginalName,
      buffer: params.buffer,
    });
    filePath = saved.filePath;
  }

  if (isImage) {
    return {
      id: sourceId,
      source_type: params.sourceType,
      input_kind: 'image',
      label,
      raw_text: '',
      image_path: filePath,
      file_path: filePath,
      source_url: null,
      parsed_ok: true,
      warning: null,
      created_at: now,
    };
  }

  let extracted = '';
  let warning: string | null = null;
  let parsedOk = true;

  if (isText) {
    extracted = params.buffer.toString('utf-8');
    if (!extracted.trim()) {
      parsedOk = false;
      warning = 'File teks kosong atau tidak memiliki konten terbaca.';
    }
  } else if (isPdf) {
    try {
      const pdfResult = await extractText(new Uint8Array(params.buffer), { mergePages: true });
      extracted = typeof pdfResult.text === 'string' ? pdfResult.text : '';
      if (extracted.trim().length < 50) {
        parsedOk = false;
        warning =
          'PDF tidak memiliki teks terbaca (kemungkinan hasil scan). Unggah screenshot atau paste teksnya.';
      }
    } catch (err) {
      parsedOk = false;
      const reason = err instanceof Error ? err.message : String(err);
      warning = `Gagal mengekstrak teks dari PDF (${reason}). Unggah screenshot atau paste teksnya.`;
    }
  } else if (isDocx) {
    try {
      const docxResult = await mammoth.extractRawText({ buffer: params.buffer });
      extracted = docxResult.value ?? '';
      if (!extracted.trim()) {
        parsedOk = false;
        warning = 'File DOCX tidak memiliki teks terbaca. Unggah screenshot atau paste teksnya.';
      }
    } catch (err) {
      parsedOk = false;
      const reason = err instanceof Error ? err.message : String(err);
      warning = `Gagal mengekstrak teks dari DOCX (${reason}). Unggah screenshot atau paste teksnya.`;
    }
  }

  const { text: finalText, truncated } = truncateText(extracted);
  if (truncated) {
    warning = appendWarning(
      warning,
      `Teks dipotong menjadi ${MAX_SOURCE_TEXT_CHARS.toLocaleString('en-US')} karakter agar sesuai batas pemrosesan AI.`
    );
  }

  return {
    id: sourceId,
    source_type: params.sourceType,
    input_kind: 'file',
    label,
    raw_text: finalText,
    image_path: null,
    file_path: filePath,
    source_url: null,
    parsed_ok: parsedOk,
    warning,
    created_at: now,
  };
}

export async function parseOnboardingTextOrUrlSource(params: {
  sourceType: OnboardingSourceType;
  inputKind: 'url' | 'text';
  text?: string;
  url?: string;
  label?: string;
}): Promise<OnboardingSource> {
  const now = new Date().toISOString();

  if (params.inputKind === 'text') {
    const raw = (params.text ?? '').trim();
    if (!raw) {
      throw new Error('Teks sumber tidak boleh kosong.');
    }
    const { text, truncated } = truncateText(raw);
    const warning = truncated
      ? `Teks dipotong menjadi ${MAX_SOURCE_TEXT_CHARS.toLocaleString('en-US')} karakter agar sesuai batas pemrosesan AI.`
      : null;

    return {
      id: randomUUID(),
      source_type: params.sourceType,
      input_kind: 'text',
      label: params.label?.trim() || `Teks ${params.sourceType.toUpperCase()}`,
      raw_text: text,
      image_path: null,
      file_path: null,
      source_url: null,
      parsed_ok: true,
      warning,
      created_at: now,
    };
  }

  const rawUrl = (params.url ?? '').trim();
  if (!rawUrl) {
    throw new Error('URL sumber tidak boleh kosong.');
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(rawUrl);
  } catch {
    throw new Error('Format URL tidak valid. Gunakan URL lengkap dengan http:// atau https://.');
  }
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    throw new Error('URL harus menggunakan protokol http:// atau https://.');
  }

  const isLinkedIn = isLinkedInHost(parsedUrl.hostname);
  const label = params.label?.trim() || parsedUrl.href;
  const linkedInAdvice =
    'LinkedIn sering memblokir pembacaan otomatis (login wall). Gunakan Profile → More → Save to PDF lalu unggah PDF, paste teks profilnya, atau unggah screenshot.';

  let fetched;
  try {
    fetched = await fetchJobUrl(parsedUrl.href);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    return {
      id: randomUUID(),
      source_type: params.sourceType,
      input_kind: 'url',
      label,
      raw_text: '',
      image_path: null,
      file_path: null,
      source_url: parsedUrl.href,
      parsed_ok: false,
      warning: isLinkedIn
        ? `${linkedInAdvice} (Error: ${reason})`
        : `Gagal membaca URL (${reason}). Paste teks halaman secara manual atau unggah screenshot.`,
      created_at: now,
    };
  }

  if (fetched.status === 'login_wall') {
    return {
      id: randomUUID(),
      source_type: params.sourceType,
      input_kind: 'url',
      label,
      raw_text: '',
      image_path: null,
      file_path: null,
      source_url: fetched.finalUrl ?? parsedUrl.href,
      parsed_ok: false,
      warning: isLinkedIn
        ? linkedInAdvice
        : `URL memerlukan login atau verifikasi anti-bot (${fetched.reason ?? 'login wall'}). Paste teks secara manual atau unggah screenshot.`,
      created_at: now,
    };
  }

  if (fetched.status !== 'ok' || !(fetched.text ?? '').trim()) {
    return {
      id: randomUUID(),
      source_type: params.sourceType,
      input_kind: 'url',
      label,
      raw_text: '',
      image_path: null,
      file_path: null,
      source_url: fetched.finalUrl ?? parsedUrl.href,
      parsed_ok: false,
      warning: isLinkedIn
        ? `${linkedInAdvice} (${fetched.reason ?? 'teks kosong'})`
        : `Halaman tidak memiliki teks yang dapat dibaca (${fetched.reason ?? 'kosong'}). Paste teks secara manual atau unggah screenshot.`,
      created_at: now,
    };
  }

  const { text, truncated } = truncateText(fetched.text ?? '');
  let warning: string | null = null;
  if (isLinkedIn) {
    warning = 'URL berasal dari LinkedIn — mohon periksa hasil ekstraksi karena beberapa bagian mungkin tersembunyi oleh login wall.';
  }
  if (truncated) {
    warning = appendWarning(
      warning,
      `Teks dipotong menjadi ${MAX_SOURCE_TEXT_CHARS.toLocaleString('en-US')} karakter agar sesuai batas pemrosesan AI.`
    );
  }

  return {
    id: randomUUID(),
    source_type: params.sourceType,
    input_kind: 'url',
    label,
    raw_text: text,
    image_path: null,
    file_path: null,
    source_url: fetched.finalUrl ?? parsedUrl.href,
    parsed_ok: true,
    warning,
    created_at: now,
  };
}
