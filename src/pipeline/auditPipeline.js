import { performance } from 'perf_hooks';
import { buildDraftPrompt, buildReviewPrompt } from '../prompts/auditPrompts.js';
import { callModel } from './providers.js';
import { extractJsonObject, withRetry } from './jsonTools.js';
import { normalizeAuditJson, validateAuditJson } from '../schema/auditSchema.js';
import { enrichAudit } from '../postprocess/enrichAudit.js';
import { PIPELINE_LIMITS, PROMPT_VERSION } from '../config/auditConfig.js';
import { buildCacheKey, loadCachedResult, saveCachedResult } from '../cache/resultCache.js';

async function runPass({ provider, imageBase64, prompt }) {
  const retried = await withRetry(
    async () => {
      const raw = await callModel({
        provider,
        prompt,
        imageBase64,
      });
      return extractJsonObject(raw);
    },
    {
      maxAttempts: PIPELINE_LIMITS.maxAttemptsPerPass,
      backoffBaseMs: PIPELINE_LIMITS.backoffBaseMs,
    }
  );
  return retried;
}

export async function runAuditPipeline({ provider, filename, imageBundle }) {
  const started = performance.now();
  const imageId = filename;

  const cacheKey = buildCacheKey({
    provider,
    imageHash: imageBundle.imageHash,
    promptVersion: PROMPT_VERSION,
  });
  const cached = loadCachedResult(cacheKey);
  if (cached) {
    return { ...cached, cacheHit: true };
  }

  const draftPrompt = buildDraftPrompt({ imageId });
  const draft = await runPass({
    provider,
    imageBase64: imageBundle.base64,
    prompt: draftPrompt,
  });

  const reviewPrompt = buildReviewPrompt({ imageId, draftJson: draft.value });
  const reviewed = await runPass({
    provider,
    imageBase64: imageBundle.base64,
    prompt: reviewPrompt,
  });

  const normalized = normalizeAuditJson(reviewed.value, imageId);
  const enriched = enrichAudit(normalized);
  const validation = validateAuditJson(enriched);

  const result = {
    audit: enriched,
    attempts: draft.attempts + reviewed.attempts,
    schemaValid: validation.ok,
    schemaErrors: validation.errors,
    elapsedMs: Math.round(performance.now() - started),
    cacheHit: false,
  };

  saveCachedResult(cacheKey, result);
  return result;
}
