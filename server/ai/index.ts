import type { AiEngineModule } from '../../shared/types.js';
import {
  clearDiscoveryCache,
  CURATED_GATEWAY_MODELS,
  CURATED_GEMINI_MODELS,
  CURATED_OPENAI_MODELS,
  discoverAiClis,
  findExecutable,
  isHttpProvider,
  isModelUnavailableText,
  MODEL_ALIASES,
  ModelUnavailableError,
  parseAgyModelsOutput,
  resolveHttpProviderCredentials,
  resolveStageModel,
} from './discovery.js';
import type { HttpAiCli, HttpProviderCredentials, LocalAiCli } from './discovery.js';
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
  buildHttpChatRequest,
  buildSanitizedEnv,
  createJsonSchemaForCli,
  parseJsonOutput,
  redactSecrets,
  runHttpStructuredAi,
  runStructuredAi,
  setMockAiRunner,
} from './runner.js';
import type { AiRunnerFn, AiStageRequest, AiStageResult, HttpChatRequestSpec } from './runner.js';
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
  CURATED_GATEWAY_MODELS,
  CURATED_GEMINI_MODELS,
  CURATED_OPENAI_MODELS,
  clearDiscoveryCache,
  findExecutable,
  isHttpProvider,
  isModelUnavailableText,
  parseAgyModelsOutput,
  resolveHttpProviderCredentials,
  resolveStageModel,
  // Runner helpers
  buildCodexArgs,
  buildAgyArgs,
  buildHttpChatRequest,
  buildSanitizedEnv,
  createJsonSchemaForCli,
  parseJsonOutput,
  redactSecrets,
  runHttpStructuredAi,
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

export type { AiRunnerFn, AiStageRequest, AiStageResult, HttpAiCli, HttpChatRequestSpec, HttpProviderCredentials, LocalAiCli };
