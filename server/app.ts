import fs from 'node:fs';
import path from 'node:path';
import type { Hono } from 'hono';
import type { AiEngineModule, PdfEngineModule } from '../shared/types.js';
import { APP_ROOT, openStore } from './db/database.js';
import type { DocumentStore } from './db/store.js';
import { seedDefaultsIfNeeded } from './db/seed-master.js';
import { JobHuntingRepo } from './db/repo.js';
import { AuthService } from './auth/auth.js';
import { createApiApp } from './routes/api.js';
import { setBlobDocumentStore } from './storage/blob-store.js';
import * as defaultAiEngine from './ai/index.js';
import * as defaultPdfEngine from './render/index.js';

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
};

export interface CreateAppOptions {
  store?: DocumentStore;
  aiEngine?: AiEngineModule;
  pdfEngine?: PdfEngineModule;
  localWorkspace?: boolean;
  authNow?: () => number;
  serveStaticFiles?: boolean;
}

export interface CreatedAppBundle {
  app: Hono;
  store: DocumentStore;
  repo: JobHuntingRepo;
  auth: AuthService;
}

/**
 * Shared Hono app factory usable by both:
 * - Local Node server (`server/index.ts`)
 * - Vercel serverless function (`api/index.ts`)
 * - Automated tests
 */
export async function createApp(options?: CreateAppOptions): Promise<CreatedAppBundle> {
  const store = options?.store ?? openStore();
  setBlobDocumentStore(store);
  await seedDefaultsIfNeeded(store);

  const isRemoteHost = Boolean(process.env.VERCEL || process.env.K_SERVICE);
  const auth = new AuthService(store, { now: options?.authNow });
  const localWorkspace = !!options?.localWorkspace && store.driver === 'local' && !isRemoteHost;
  if (!localWorkspace) await auth.seedFromEnvIfConfigured();

  const repo = new JobHuntingRepo(store);

  // Recover cleanly from any interrupted `running` jobs on local server restart only.
  // On Vercel/Cloud Run, container starts run concurrently with active cloud/agent jobs and must not reset them.
  if (!isRemoteHost) {
    const interrupted = await repo.markInterruptedJobsOnStartup();
    if (interrupted.length > 0 && !process.env.VITEST) {
      console.log(`[startup] Marked ${interrupted.length} interrupted job(s) as error (Retry available).`);
    }
  }

  const app = createApiApp({
    repo,
    localWorkspace,
    auth,
    aiEngine: options?.aiEngine ?? defaultAiEngine,
    pdfEngine: options?.pdfEngine ?? defaultPdfEngine,
  });

  const shouldServeStatic = options?.serveStaticFiles ?? !process.env.VERCEL;
  if (shouldServeStatic) {
    const distDir = path.resolve(APP_ROOT, 'dist');
    app.get('*', (c) => {
      if (c.req.path.startsWith('/api/')) {
        return c.json({ error: 'Not found' }, 404);
      }
      if (!fs.existsSync(distDir)) {
        return c.text('Job Hunting MVP server running. Build frontend with npm run build.', 200);
      }

      const reqPath = decodeURIComponent(c.req.path === '/' ? '/index.html' : c.req.path);
      const candidate = path.resolve(distDir, `.${reqPath}`);
      if (
        candidate.startsWith(distDir + path.sep) &&
        fs.existsSync(candidate) &&
        fs.statSync(candidate).isFile()
      ) {
        const ext = path.extname(candidate).toLowerCase();
        const body = fs.readFileSync(candidate);
        return new Response(body, {
          headers: {
            'Content-Type': MIME_TYPES[ext] ?? 'application/octet-stream',
            'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=31536000, immutable',
          },
        });
      }

      const indexHtml = path.join(distDir, 'index.html');
      if (fs.existsSync(indexHtml)) {
        return c.html(fs.readFileSync(indexHtml, 'utf-8'));
      }
      return c.json({ error: 'Not found' }, 404);
    });
  }

  return { app, store, repo, auth };
}
