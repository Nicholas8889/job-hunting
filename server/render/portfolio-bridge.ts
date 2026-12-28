/**
 * Ephemeral local HTTP bridge serving 00_master/master_portofolio/ (pdf/* and assets/*)
 * to Headless Chrome/Edge while dynamically injecting window.PORTFOLIO_OVERRIDES
 * (or replacing window.PORTFOLIO_MASTER when exporting edited Master Portfolio data)
 * into pdf/index.html right before app.js executes.
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { WORKSPACE_ROOT } from '../db/database.js';

/** Default root: D:\Job Hunting\00_master\master_portofolio (works under both tsx and compiled dist-server). */
export const DEFAULT_PORTFOLIO_ROOT = path.join(
  WORKSPACE_ROOT,
  '00_master',
  'master_portofolio',
);

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.cjs': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.pdf': 'application/pdf',
  '.md': 'text/markdown; charset=utf-8',
};

/**
 * Safely serializes a value for inline <script> injection so `</script>`,
 * HTML comment markers, and JS line separators can never break out of the script block.
 */
export function safeJsonForScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

export interface PortfolioBridgeOptions {
  /** Override object (PORTFOLIO_OVERRIDES) or full master object (PORTFOLIO_MASTER). */
  portfolioData?: Record<string, unknown> | null;
  /** When true, replaces window.PORTFOLIO_MASTER instead of merging as window.PORTFOLIO_OVERRIDES. */
  isFullMasterOverride?: boolean;
  /** Custom path to 00_master/master_portofolio (defaults to workspace path). */
  portfolioRoot?: string;
}

export interface PortfolioBridgeServer {
  server: http.Server;
  port: number;
  url: string;
  httpErrors: Array<{ status: number; url: string; error?: string }>;
  close: () => Promise<void>;
}

function injectPortfolioScript(
  html: string,
  portfolioData: Record<string, unknown> | null | undefined,
  isFullMasterOverride: boolean,
): string {
  if (!portfolioData || Object.keys(portfolioData).length === 0) {
    return html;
  }

  const safeJson = safeJsonForScript(portfolioData);
  const injectedScript = isFullMasterOverride
    ? `<script>window.PORTFOLIO_MASTER = ${safeJson}; window.PORTFOLIO_OVERRIDES = null;</script>`
    : `<script>window.PORTFOLIO_OVERRIDES = ${safeJson};</script>`;

  const appScriptTag = /<script\s+src=["']app\.js["']\s*><\/script>/i;
  if (appScriptTag.test(html)) {
    return html.replace(appScriptTag, (match) => `${injectedScript}\n  ${match}`);
  }
  const bodyCloseTag = /<\/body>/i;
  if (bodyCloseTag.test(html)) {
    return html.replace(bodyCloseTag, `${injectedScript}\n</body>`);
  }
  return `${html}\n${injectedScript}`;
}

/**
 * Starts an ephemeral 127.0.0.1 HTTP server (port 0) serving the portfolio template
 * and assets with dynamic JSON injection into /pdf/index.html.
 */
export function startPortfolioBridge(
  options: PortfolioBridgeOptions = {},
): Promise<PortfolioBridgeServer> {
  const rootDir = path.resolve(options.portfolioRoot || DEFAULT_PORTFOLIO_ROOT);
  const isFullMasterOverride = Boolean(options.isFullMasterOverride);
  const httpErrors: Array<{ status: number; url: string; error?: string }> = [];

  if (!fs.existsSync(path.join(rootDir, 'pdf', 'index.html'))) {
    return Promise.reject(
      new Error(`Portfolio template not found at ${path.join(rootDir, 'pdf', 'index.html')}`),
    );
  }

  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      try {
        const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
        let pathname = decodeURIComponent(reqUrl.pathname);
        if (pathname === '/' || pathname === '/pdf' || pathname === '/pdf/') {
          pathname = '/pdf/index.html';
        } else if (pathname.endsWith('/')) {
          pathname += 'index.html';
        }

        const safeRel = pathname.replace(/^\/+/, '');
        const fullPath = path.resolve(rootDir, safeRel);

        if (!fullPath.startsWith(rootDir + path.sep) && fullPath !== rootDir) {
          res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Forbidden');
          return;
        }

        if (!fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
          httpErrors.push({ status: 404, url: reqUrl.pathname });
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Not Found');
          return;
        }

        // Dynamically inject overrides/master into pdf/index.html before app.js executes
        if (safeRel.replace(/\\/g, '/').toLowerCase() === 'pdf/index.html') {
          const rawHtml = fs.readFileSync(fullPath, 'utf8');
          const injectedHtml = injectPortfolioScript(
            rawHtml,
            options.portfolioData,
            isFullMasterOverride,
          );
          res.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-store',
          });
          res.end(injectedHtml, 'utf8');
          return;
        }

        const ext = path.extname(fullPath).toLowerCase();
        const contentType = MIME_TYPES[ext] || 'application/octet-stream';
        res.writeHead(200, {
          'Content-Type': contentType,
          'Cache-Control': 'no-store',
        });
        fs.createReadStream(fullPath).pipe(res);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        httpErrors.push({ status: 500, url: req.url || '/', error: message });
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Internal Server Error');
      }
    });

    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        reject(new Error('Failed to bind ephemeral portfolio bridge port.'));
        return;
      }
      resolve({
        server,
        port: addr.port,
        url: `http://127.0.0.1:${addr.port}/pdf/index.html`,
        httpErrors,
        close: () =>
          new Promise<void>((resClose) => {
            server.close(() => resClose());
            // Force close keep-alive sockets so shutdown never hangs
            if (typeof server.closeAllConnections === 'function') {
              server.closeAllConnections();
            }
          }),
      });
    });
  });
}
