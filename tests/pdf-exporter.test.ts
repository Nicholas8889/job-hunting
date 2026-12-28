import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  loadMasterCvFromDisk,
  loadMasterPortfolioFromDisk,
} from '../server/db/seed-master.js';
import {
  exportCvPdf,
  exportPortfolioPdf,
  findBrowserExecutable,
  renderCvHtml,
} from '../server/render/index.js';

function assertValidPdf(filePath: string): Buffer {
  expect(fs.existsSync(filePath)).toBe(true);
  const buf = fs.readFileSync(filePath);
  expect(buf.length).toBeGreaterThan(1000);
  expect(buf.subarray(0, 5).toString('ascii')).toBe('%PDF-');
  return buf;
}

describe('PDF exporter integration (Headless Chrome/Edge CDP)', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jh-pdf-test-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('finds a local Chrome or Edge browser executable', () => {
    const exe = findBrowserExecutable();
    expect(exe).toBeTruthy();
    expect(fs.existsSync(exe)).toBe(true);
  });

  it('escapes HTML/script injection and javascript: links in CV template', () => {
    const cv = loadMasterCvFromDisk();
    const html = renderCvHtml({
      ...cv,
      summary: ['<script>alert(1)</script> [click](javascript:alert(2)) **bold**'],
    });
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).not.toContain('href="javascript:');
    expect(html).toContain('<strong>bold</strong>');
  });

  it('exports Master CV to a valid non-empty A4 PDF', async () => {
    const cv = loadMasterCvFromDisk();
    const outPath = path.join(tmpDir, 'master-cv.pdf');
    const result = await exportCvPdf(cv, outPath);

    expect(result.path).toBe(path.resolve(outPath));
    expect(result.bytes).toBeGreaterThan(1000);
    const buf = assertValidPdf(outPath);
    const raw = buf.toString('latin1');
    // Verify PDF has A4 MediaBox dimensions (~595 x 842 pt)
    expect(raw).toMatch(/\/MediaBox\s*\[\s*0\s+0\s+59[456]/);
    expect(raw).toMatch(/84[12]/);
  }, 60_000);

  it('exports Master Portfolio (16:9) with overrides to a valid non-empty PDF', async () => {
    const outPath = path.join(tmpDir, 'portfolio-overrides.pdf');
    const result = await exportPortfolioPdf(
      {
        slideOrder: ['cover', 'profile', 'bcaOverview', 'closing'],
      },
      outPath
    );

    expect(result.path).toBe(path.resolve(outPath));
    expect(result.bytes).toBeGreaterThan(10_000);
    const buf = assertValidPdf(outPath);
    const raw = buf.toString('latin1');
    // Verify 16:9 landscape MediaBox (16in x 9in = 1152 x 648 pt)
    expect(raw).toMatch(/\/MediaBox\s*\[\s*0\s+0\s+115[123]/);
    expect(raw).toMatch(/64[789]/);
  }, 60_000);

  it('exports full edited Master Portfolio data with isFullMasterOverride=true', async () => {
    const masterPortfolio = loadMasterPortfolioFromDisk();
    const subset = {
      ...masterPortfolio,
      slideOrder: ['cover', 'closing'],
    };
    const outPath = path.join(tmpDir, 'master-portfolio.pdf');
    const result = await exportPortfolioPdf(subset, outPath, true);

    expect(result.path).toBe(path.resolve(outPath));
    expect(result.bytes).toBeGreaterThan(5_000);
    assertValidPdf(outPath);
  }, 60_000);
});
