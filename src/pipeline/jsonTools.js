export function extractJsonObject(text) {
  const cleaned = String(text || '')
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  if (!cleaned) {
    throw new Error('Model returned empty response');
  }
  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start === -1 || end === -1 || end <= start) {
      throw new Error('Unable to locate JSON object in response');
    }
    return JSON.parse(cleaned.slice(start, end + 1));
  }
}

export async function withRetry(workFn, { maxAttempts, backoffBaseMs }) {
  let lastError;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const value = await workFn(attempt);
      return { value, attempts: attempt };
    } catch (err) {
      lastError = err;
      if (attempt < maxAttempts) {
        const sleepMs = backoffBaseMs * attempt;
        await new Promise((resolve) => setTimeout(resolve, sleepMs));
      }
    }
  }
  throw lastError;
}
