export const AUDIT_SCHEMA_VERSION = '3.0.0';
export const PROMPT_VERSION = '2026-03-02-v1';

export const PROVIDER_CONFIG = {
  openai: {
    model: process.env.OPENAI_MODEL || 'gpt-4o',
    enabled: Boolean(process.env.OPENAI_API_KEY),
  },
  gemini: {
    model: process.env.GEMINI_MODEL || 'gemini-2.5-flash',
    enabled: Boolean(process.env.GOOGLE_API_KEY),
  },
  claude: {
    model: process.env.CLAUDE_MODEL || 'claude-opus-4-1',
    enabled: Boolean(process.env.ANTHROPIC_API_KEY),
  },
};

export const PIPELINE_LIMITS = {
  maxAttemptsPerPass: Number(process.env.MAX_ATTEMPTS_PER_PASS || 2),
  backoffBaseMs: Number(process.env.RETRY_BACKOFF_MS || 350),
  requestTimeoutMs: Number(process.env.MODEL_TIMEOUT_MS || 120000),
};

export const GEMINI_FALLBACK_MODELS = (
  process.env.GEMINI_FALLBACK_MODELS || 'gemini-2.5-flash,gemini-2.0-flash-lite'
)
  .split(',')
  .map((x) => x.trim())
  .filter(Boolean);

export const CACHE_CONFIG = {
  enabled: process.env.CACHE_ENABLED !== 'false',
  dir: process.env.CACHE_DIR || '.cache/audit',
  ttlHours: Number(process.env.CACHE_TTL_HOURS || 336),
};
