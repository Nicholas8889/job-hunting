/**
 * Zero-dependency Headless Chrome / Edge CDP PDF exporter.
 * Uses Node 24 built-in fetch, WebSocket, http, fs, and child_process.
 * Adopts patterns from 00_master/master_portofolio/pdf/export-pdf.cjs with
 * strict timeout handling and zombie-process cleanup.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, type ChildProcess } from 'node:child_process';
import type {
  FullPortfolioData,
  PdfExportResult,
  PortfolioOverrides,
  TailoredCv,
} from '../../shared/types.js';
import { renderCvHtml } from './cv-template.js';
import { startPortfolioBridge } from './portfolio-bridge.js';

export type { PdfExportResult };

interface PendingCdpRequest {
  method: string;
  resolve: (value: Record<string, unknown>) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface LaunchedBrowser {
  child: ChildProcess;
  debugPort: number;
  browserWsUrl: string;
}

const DEFAULT_TIMEOUT_MS = 45_000;
const PORTFOLIO_WIDTH_PX = 1536; // 16in @ 96dpi
const PORTFOLIO_HEIGHT_PX = 864; // 9in @ 96dpi
const A4_WIDTH_IN = 8.27;
const A4_HEIGHT_IN = 11.69;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function findBrowserExecutable(): string {
  const candidates = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ].filter((c): c is string => Boolean(c));

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  throw new Error(
    `Could not find Chrome or Edge executable. Checked:\n${candidates.map((c) => `  - ${c}`).join('\n')}`,
  );
}

function launchHeadlessBrowser(
  chromePath: string,
  userDataDir: string,
  width: number,
  height: number,
): Promise<LaunchedBrowser> {
  return new Promise((resolve, reject) => {
    const args = [
      '--headless=new',
      '--remote-debugging-port=0',
      `--user-data-dir=${userDataDir}`,
      '--disable-gpu',
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--disable-extensions',
      '--disable-background-networking',
      '--disable-sync',
      '--metrics-recording-only',
      '--mute-audio',
      '--no-first-run',
      '--no-default-browser-check',
      '--font-render-hinting=none',
      `--window-size=${width},${height}`,
      'about:blank',
    ];

    const child = spawn(chromePath, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });

    let stderrBuf = '';
    let resolved = false;

    const timer = setTimeout(() => {
      if (!resolved) {
        resolved = true;
        void killBrowserProcess(child);
        reject(new Error(`Timed out waiting for Chrome DevTools endpoint.\nStderr:\n${stderrBuf}`));
      }
    }, 20_000);

    const checkPort = () => {
      const match = stderrBuf.match(/DevTools listening on (ws:\/\/127\.0\.0\.1:(\d+)\/[^\s]+)/);
      if (match && !resolved) {
        resolved = true;
        clearTimeout(timer);
        resolve({ child, debugPort: Number(match[2]), browserWsUrl: match[1] });
      }
    };

    child.stderr?.on('data', (chunk: Buffer) => {
      stderrBuf += chunk.toString('utf8');
      checkPort();
    });

    child.on('error', (err) => {
      if (!resolved) {
        resolved = true;
        clearTimeout(timer);
        reject(err);
      }
    });

    child.on('exit', (code) => {
      if (!resolved) {
        resolved = true;
        clearTimeout(timer);
        reject(new Error(`Browser exited early with code ${code}.\nStderr:\n${stderrBuf}`));
      }
    });
  });
}

async function killBrowserProcess(child: ChildProcess | null | undefined): Promise<void> {
  if (!child || child.exitCode !== null || child.killed) {
    return;
  }
  const pid = child.pid;
  try {
    child.kill('SIGTERM');
  } catch {
    // Ignore kill errors
  }

  await new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(t);
      resolve();
    };
    const t = setTimeout(done, 400);
    child.once('exit', done);
  });

  if (child.exitCode === null) {
    try {
      child.kill('SIGKILL');
    } catch {
      // Ignore
    }
    // On Windows, force-kill process tree to guarantee zero zombie child processes
    if (process.platform === 'win32' && pid) {
      await new Promise<void>((resolve) => {
        const killer = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], {
          stdio: 'ignore',
          windowsHide: true,
        });
        const t = setTimeout(resolve, 2_000);
        killer.once('close', () => {
          clearTimeout(t);
          resolve();
        });
        killer.once('error', () => {
          clearTimeout(t);
          resolve();
        });
      });
    }
  }
}

class CdpClient {
  private readonly wsUrl: string;
  private ws: WebSocket | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, PendingCdpRequest>();
  private readonly listeners = new Map<string, Set<(params: Record<string, unknown>) => void>>();

  constructor(wsUrl: string) {
    this.wsUrl = wsUrl;
  }

  connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.wsUrl);
      this.ws = ws;

      const onOpen = () => {
        ws.removeEventListener('error', onError);
        resolve();
      };
      const onError = () => {
        ws.removeEventListener('open', onOpen);
        reject(new Error('CDP WebSocket connection failed.'));
      };

      ws.addEventListener('open', onOpen, { once: true });
      ws.addEventListener('error', onError, { once: true });

      ws.addEventListener('message', (event) => {
        let msg: {
          id?: number;
          method?: string;
          params?: Record<string, unknown>;
          result?: Record<string, unknown>;
          error?: { message: string; code: number };
        };
        try {
          const raw = typeof event.data === 'string' ? event.data : String(event.data);
          msg = JSON.parse(raw);
        } catch {
          return;
        }
        if (msg.id !== undefined) {
          const entry = this.pending.get(msg.id);
          if (entry) {
            this.pending.delete(msg.id);
            clearTimeout(entry.timer);
            if (msg.error) {
              entry.reject(
                new Error(`CDP ${entry.method} error: ${msg.error.message} (${msg.error.code})`),
              );
            } else {
              entry.resolve(msg.result ?? {});
            }
          }
        } else if (msg.method) {
          const handlers = this.listeners.get(msg.method);
          if (handlers) {
            for (const fn of handlers) {
              try {
                fn(msg.params ?? {});
              } catch {
                // Ignore listener error
              }
            }
          }
        }
      });

      ws.addEventListener('close', () => {
        for (const [, entry] of this.pending) {
          clearTimeout(entry.timer);
          entry.reject(new Error('CDP WebSocket closed before response'));
        }
        this.pending.clear();
      });
    });
  }

  on(eventName: string, handler: (params: Record<string, unknown>) => void): void {
    if (!this.listeners.has(eventName)) {
      this.listeners.set(eventName, new Set());
    }
    this.listeners.get(eventName)!.add(handler);
  }

  off(eventName: string, handler: (params: Record<string, unknown>) => void): void {
    this.listeners.get(eventName)?.delete(handler);
  }

  waitForEvent(eventName: string, timeoutMs = 20_000): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.off(eventName, handler);
        reject(new Error(`Timed out waiting for CDP event ${eventName}`));
      }, timeoutMs);
      const handler = (params: Record<string, unknown>) => {
        clearTimeout(timer);
        this.off(eventName, handler);
        resolve(params);
      };
      this.on(eventName, handler);
    });
  }

  send(
    method: string,
    params: Record<string, unknown> = {},
    timeoutMs = 30_000,
  ): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
        reject(new Error(`Cannot send CDP ${method}: WebSocket is not open`));
        return;
      }
      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP ${method} timed out after ${timeoutMs}ms`));
      }, timeoutMs);

      this.pending.set(id, { method, resolve, reject, timer });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate<T = unknown>(expression: string): Promise<T> {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    const ex = res.exceptionDetails as
      | { text?: string; exception?: { description?: string } }
      | undefined;
    if (ex) {
      throw new Error(
        `Page evaluation exception: ${ex.exception?.description || ex.text || 'unknown'}`,
      );
    }
    const resultObj = res.result as { value?: T } | undefined;
    return resultObj?.value as T;
  }

  close(): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      try {
        this.ws.close();
      } catch {
        // Ignore close errors
      }
    }
  }
}

async function getPageWebSocketUrl(debugPort: number): Promise<string> {
  const listRes = await fetch(`http://127.0.0.1:${debugPort}/json/list`);
  if (!listRes.ok) {
    throw new Error(`Failed to query CDP /json/list: HTTP ${listRes.status}`);
  }
  const targets = (await listRes.json()) as Array<{
    type?: string;
    webSocketDebuggerUrl?: string;
  }>;
  let pageTarget = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
  if (!pageTarget) {
    const newRes = await fetch(`http://127.0.0.1:${debugPort}/json/new?about:blank`, {
      method: 'PUT',
    });
    if (newRes.ok) {
      pageTarget = (await newRes.json()) as { webSocketDebuggerUrl?: string };
    }
  }
  if (!pageTarget?.webSocketDebuggerUrl) {
    throw new Error('Could not find or create a Chrome page target for CDP.');
  }
  return pageTarget.webSocketDebuggerUrl;
}

async function readPdfStreamOrData(
  cdp: CdpClient,
  pdfRes: Record<string, unknown>,
): Promise<Buffer> {
  const streamHandle = pdfRes.stream as string | undefined;
  if (streamHandle) {
    const chunks: Buffer[] = [];
    try {
      while (true) {
        const chunkRes = await cdp.send(
          'IO.read',
          { handle: streamHandle, size: 1024 * 1024 },
          30_000,
        );
        const data = chunkRes.data as string | undefined;
        if (data) {
          chunks.push(
            chunkRes.base64Encoded ? Buffer.from(data, 'base64') : Buffer.from(data, 'utf8'),
          );
        }
        if (chunkRes.eof) {
          break;
        }
      }
    } finally {
      await cdp.send('IO.close', { handle: streamHandle }).catch(() => {});
    }
    return Buffer.concat(chunks);
  }

  const base64Data = pdfRes.data as string | undefined;
  if (base64Data) {
    return Buffer.from(base64Data, 'base64');
  }
  throw new Error('Page.printToPDF returned neither stream handle nor base64 data.');
}

function writeAndValidatePdf(pdfBuf: Buffer, outputPath: string): PdfExportResult {
  if (!pdfBuf || pdfBuf.length === 0) {
    throw new Error('Exported PDF buffer is empty.');
  }
  const header = pdfBuf.subarray(0, 5).toString('ascii');
  if (header !== '%PDF-') {
    throw new Error(`Exported file does not start with %PDF- signature (got "${header}").`);
  }
  const resolved = path.resolve(outputPath);
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  fs.writeFileSync(resolved, pdfBuf);
  return { path: resolved, bytes: pdfBuf.length };
}

function startEphemeralHtmlServer(html: string): Promise<{ url: string; close: () => Promise<void> }> {
  return new Promise((resolve, reject) => {
    const server = http.createServer((_req, res) => {
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(html, 'utf8');
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        reject(new Error('Failed to bind ephemeral CV HTML server port.'));
        return;
      }
      resolve({
        url: `http://127.0.0.1:${addr.port}/cv.html`,
        close: () =>
          new Promise<void>((resClose) => {
            server.close(() => resClose());
            if (typeof server.closeAllConnections === 'function') {
              server.closeAllConnections();
            }
          }),
      });
    });
  });
}

async function withHeadlessPage<T>(
  viewport: { width: number; height: number },
  fn: (cdp: CdpClient) => Promise<T>,
): Promise<T> {
  const chromePath = findBrowserExecutable();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jh-pdf-chrome-'));
  let browser: LaunchedBrowser | null = null;
  let cdp: CdpClient | null = null;

  try {
    browser = await launchHeadlessBrowser(chromePath, userDataDir, viewport.width, viewport.height);
    const pageWsUrl = await getPageWebSocketUrl(browser.debugPort);
    cdp = new CdpClient(pageWsUrl);
    await cdp.connect();

    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: viewport.width,
      height: viewport.height,
      deviceScaleFactor: 1,
      mobile: false,
    });

    return await fn(cdp);
  } finally {
    cdp?.close();
    await killBrowserProcess(browser?.child);
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true });
    } catch {
      // Windows may briefly hold a lock on temp profile files; ignore cleanup errors
    }
  }
}

/**
 * Exports structured CV data to an A4 portrait PDF (8.27in x 11.69in).
 * CSS @page margins handle the 02_templates/cv_design.yaml margins precisely.
 */
export async function exportCvPdf(
  cvData: TailoredCv,
  outputPath: string,
): Promise<PdfExportResult> {
  const html = renderCvHtml(cvData);
  const server = await startEphemeralHtmlServer(html);

  try {
    const pdfBuf = await withHeadlessPage({ width: 794, height: 1123 }, async (cdp) => {
      const loadPromise = cdp.waitForEvent('Page.loadEventFired', DEFAULT_TIMEOUT_MS);
      await cdp.send('Page.navigate', { url: server.url });
      await loadPromise;

      await cdp.send('Emulation.setEmulatedMedia', { media: 'print' });
      await cdp.evaluate(
        'document.fonts && document.fonts.ready ? document.fonts.ready.then(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))) : new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))',
      );

      const pdfRes = await cdp.send(
        'Page.printToPDF',
        {
          printBackground: true,
          preferCSSPageSize: true,
          paperWidth: A4_WIDTH_IN,
          paperHeight: A4_HEIGHT_IN,
          marginTop: 0,
          marginBottom: 0,
          marginLeft: 0,
          marginRight: 0,
          scale: 1,
          transferMode: 'ReturnAsStream',
        },
        60_000,
      );

      return readPdfStreamOrData(cdp, pdfRes);
    });

    return writeAndValidatePdf(pdfBuf, outputPath);
  } finally {
    await server.close();
  }
}

/**
 * Optimize embedded raster images for crisp, lean portfolio PDF output (< 5 MB target),
 * adopting the exact strategy from 00_master/master_portofolio/pdf/export-pdf.cjs.
 */
const PORTFOLIO_IMAGE_OPT_SCRIPT = `(async () => {
  const imgs = Array.from(document.querySelectorAll('#deck img'));
  const DPI_SCALE = 2.2;
  const JPEG_QUALITY = 0.88;

  for (const img of imgs) {
    const rawSrc = (img.getAttribute('src') || '').trim();
    if (!rawSrc || rawSrc.startsWith('data:') || /\\.svg(\\?.*)?$/i.test(rawSrc)) {
      continue;
    }
    if (img.naturalWidth === 0 || img.naturalHeight === 0) {
      continue;
    }
    const rect = img.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      continue;
    }
    const natW = img.naturalWidth;
    const natH = img.naturalHeight;
    const targetScale = Math.min(
      1,
      Math.max((rect.width * DPI_SCALE) / natW, (rect.height * DPI_SCALE) / natH)
    );
    const outW = Math.max(1, Math.round(natW * targetScale));
    const outH = Math.max(1, Math.round(natH * targetScale));

    const isAlreadyJpeg = /\\.jpe?g(\\?.*)?$/i.test(rawSrc);
    const computedFilter = (getComputedStyle(img).filter || 'none').trim();
    const hasFilter = computedFilter !== '' && computedFilter !== 'none';
    if (isAlreadyJpeg && !hasFilter && outW >= natW * 0.92) {
      continue;
    }

    const canvas = document.createElement('canvas');
    canvas.width = outW;
    canvas.height = outH;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    if (hasFilter) ctx.filter = computedFilter;
    ctx.drawImage(img, 0, 0, outW, outH);
    if (hasFilter) ctx.filter = 'none';

    let hasAlpha = false;
    if (!isAlreadyJpeg) {
      const data = ctx.getImageData(0, 0, outW, outH).data;
      for (let i = 3; i < data.length; i += 16) {
        if (data[i] < 250) {
          hasAlpha = true;
          break;
        }
      }
    }

    let newSrc = null;
    if (hasAlpha) {
      if (outW < natW * 0.92) {
        newSrc = canvas.toDataURL('image/png');
      }
    } else {
      newSrc = canvas.toDataURL('image/jpeg', JPEG_QUALITY);
    }

    if (newSrc) {
      await new Promise((resolve) => {
        img.onload = () => resolve();
        img.onerror = () => resolve();
        img.src = newSrc;
      });
      if (hasFilter) img.style.filter = 'none';
      if (typeof img.decode === 'function') {
        await img.decode().catch(() => {});
      }
    }
  }
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
})()`;

/**
 * Exports Portfolio overrides (or a full Master Portfolio object when isFullMasterOverride is true)
 * into a 16in x 9in landscape PDF using the existing master_portofolio HTML/CSS templates.
 */
export async function exportPortfolioPdf(
  portfolioDataOrOverrides: PortfolioOverrides | FullPortfolioData,
  outputPath: string,
  isFullMasterOverride = false,
): Promise<PdfExportResult> {
  const bridge = await startPortfolioBridge({
    portfolioData: (portfolioDataOrOverrides ?? null) as Record<string, unknown> | null,
    isFullMasterOverride,
  });

  try {
    const pdfBuf = await withHeadlessPage(
      { width: PORTFOLIO_WIDTH_PX, height: PORTFOLIO_HEIGHT_PX },
      async (cdp) => {
        const loadPromise = cdp.waitForEvent('Page.loadEventFired', DEFAULT_TIMEOUT_MS);
        await cdp.send('Page.navigate', { url: bridge.url });
        await loadPromise;

        // Wait for app.js readiness flag (window.__PDF_READY__ === true)
        const deadline = Date.now() + DEFAULT_TIMEOUT_MS;
        let ready = false;
        while (Date.now() < deadline) {
          ready = await cdp.evaluate<boolean>('Boolean(window.__PDF_READY__)');
          if (ready) break;
          await sleep(100);
        }
        if (!ready) {
          throw new Error(
            `Timed out waiting for portfolio window.__PDF_READY__ === true after ${DEFAULT_TIMEOUT_MS}ms`,
          );
        }

        await cdp.send('Emulation.setEmulatedMedia', { media: 'print' });
        await cdp.evaluate('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');
        await cdp.evaluate(PORTFOLIO_IMAGE_OPT_SCRIPT);

        const pdfRes = await cdp.send(
          'Page.printToPDF',
          {
            printBackground: true,
            preferCSSPageSize: true,
            paperWidth: 16,
            paperHeight: 9,
            marginTop: 0,
            marginBottom: 0,
            marginLeft: 0,
            marginRight: 0,
            scale: 1,
            transferMode: 'ReturnAsStream',
          },
          60_000,
        );

        return readPdfStreamOrData(cdp, pdfRes);
      },
    );

    return writeAndValidatePdf(pdfBuf, outputPath);
  } finally {
    await bridge.close();
  }
}
