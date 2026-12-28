import type { AiEngineModule } from '../../shared/types.js';
import {
  clearDiscoveryCache,
  discoverAiClis,
  findExecutable,
  isModelUnavailableText,
  MODEL_ALIASES,
  ModelUnavailableError,
  parseAgyModelsOutput,
  resolveStageModel,
} from './discovery.js';
import {
  buildApplyRevisionPrompt,
  buildCompanyResearchPrompt,
  buildContactResearchPrompt,
  buildExtractJobFromImagePrompt,
  buildExtractJobFromTextPrompt,
  buildFollowUpDraftsPrompt,
  buildIteratePrompt,
  buildMotivationLetterPrompt,
  buildWriteDocsPrompt,
  FACT_ANCHORING_GUARD,
  UNTRUSTED_CLOSE_TAG,
  UNTRUSTED_DATA_GUARD,
  UNTRUSTED_OPEN_TAG,
  wrapUntrustedData,
} from './prompts.js';
import {
  buildAgyArgs,
  buildCodexArgs,
  buildSanitizedEnv,
  createJsonSchemaForCli,
  parseJsonOutput,
  runStructuredAi,
  setMockAiRunner,
} from './runner.js';
import type { AiRunnerFn, AiStageRequest, AiStageResult } from './runner.js';
import {
  fetchJobUrl,
  runApplySelected,
  runContactResearch,
  runFollowUpDrafts,
  runIntakeAndGenerate,
  runIterate,
  runMotivationLetter,
  retryFailedStage,
} from './pipeline.js';

// Compile-time guarantee that server/ai/index.ts implements AiEngineModule exactly
export const aiEngine: AiEngineModule = {
  discoverAiClis,
  runIntakeAndGenerate,
  retryFailedStage,
  runMotivationLetter,
  runIterate,
  runApplySelected,
  runContactResearch,
  runFollowUpDrafts,
};

export {
  // AiEngineModule contract exports
  discoverAiClis,
  runIntakeAndGenerate,
  retryFailedStage,
  runMotivationLetter,
  runIterate,
  runApplySelected,
  runContactResearch,
  runFollowUpDrafts,
  // Discovery helpers
  ModelUnavailableError,
  MODEL_ALIASES,
  clearDiscoveryCache,
  findExecutable,
  isModelUnavailableText,
  parseAgyModelsOutput,
  resolveStageModel,
  // Runner helpers
  buildCodexArgs,
  buildAgyArgs,
  buildSanitizedEnv,
  createJsonSchemaForCli,
  parseJsonOutput,
  runStructuredAi,
  setMockAiRunner,
  // Prompt helpers
  UNTRUSTED_OPEN_TAG,
  UNTRUSTED_CLOSE_TAG,
  UNTRUSTED_DATA_GUARD,
  FACT_ANCHORING_GUARD,
  wrapUntrustedData,
  buildExtractJobFromTextPrompt,
  buildExtractJobFromImagePrompt,
  buildCompanyResearchPrompt,
  buildWriteDocsPrompt,
  buildMotivationLetterPrompt,
  buildIteratePrompt,
  buildApplyRevisionPrompt,
  buildContactResearchPrompt,
  buildFollowUpDraftsPrompt,
  // Intake helper
  fetchJobUrl,
};

export type { AiRunnerFn, AiStageRequest, AiStageResult };
