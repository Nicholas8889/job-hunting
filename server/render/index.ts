/**
 * Public entry point for the PDF Renderer Engine implementing PdfEngineModule.
 */

import type { PdfEngineModule } from '../../shared/types.js';
import { exportCvPdf, exportPortfolioPdf, findBrowserExecutable } from './pdf-exporter.js';
import { renderCvHtml, renderInlineMarkdown, formatCvDate, formatDateRange } from './cv-template.js';
import {
  DEFAULT_PORTFOLIO_ROOT,
  safeJsonForScript,
  startPortfolioBridge,
} from './portfolio-bridge.js';

export type { PdfExportResult } from '../../shared/types.js';
export type {
  CvEducationEntry,
  CvExperienceEntry,
  CvHeaderInput,
  CvOneLineEntry,
  CvProjectEntry,
  CvRenderInput,
} from './cv-template.js';
export type { PortfolioBridgeOptions, PortfolioBridgeServer } from './portfolio-bridge.js';

export {
  exportCvPdf,
  exportPortfolioPdf,
  findBrowserExecutable,
  renderCvHtml,
  renderInlineMarkdown,
  formatCvDate,
  formatDateRange,
  DEFAULT_PORTFOLIO_ROOT,
  safeJsonForScript,
  startPortfolioBridge,
};

export const pdfEngine = {
  exportCvPdf,
  exportPortfolioPdf,
} satisfies PdfEngineModule;
