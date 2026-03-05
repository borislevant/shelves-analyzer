import OpenAI from 'openai';
import { GoogleGenerativeAI } from '@google/generative-ai';
import Anthropic from '@anthropic-ai/sdk';
import { GEMINI_FALLBACK_MODELS, PROVIDER_CONFIG, PIPELINE_LIMITS } from '../config/auditConfig.js';

function requireProviderEnabled(provider) {
  const cfg = PROVIDER_CONFIG[provider];
  if (!cfg) {
    throw new Error(`Unsupported provider: ${provider}`);
  }
  if (!cfg.enabled) {
    throw new Error(`Provider ${provider} is not configured in environment variables`);
  }
  return cfg;
}

export async function callModel({ provider, prompt, imageBase64 }) {
  switch (provider) {
    case 'openai':
      return callOpenAI(prompt, imageBase64);
    case 'gemini':
      return callGemini(prompt, imageBase64);
    case 'claude':
      return callClaude(prompt, imageBase64);
    default:
      throw new Error(`Unsupported provider: ${provider}`);
  }
}

async function callOpenAI(prompt, imageBase64) {
  const cfg = requireProviderEnabled('openai');
  const client = new OpenAI({
    apiKey: process.env.OPENAI_API_KEY,
    timeout: PIPELINE_LIMITS.requestTimeoutMs,
  });
  const response = await client.chat.completions.create({
    model: cfg.model,
    max_tokens: 4096,
    temperature: 0,
    response_format: { type: 'json_object' },
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: prompt },
          { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${imageBase64}` } },
        ],
      },
    ],
  });
  return response.choices?.[0]?.message?.content || '';
}

async function callGemini(prompt, imageBase64) {
  const cfg = requireProviderEnabled('gemini');
  const client = new GoogleGenerativeAI(process.env.GOOGLE_API_KEY);
  const models = [cfg.model, ...GEMINI_FALLBACK_MODELS.filter((m) => m !== cfg.model)];
  let lastError;
  for (const modelName of models) {
    try {
      const model = client.getGenerativeModel({ model: modelName });
      const result = await model.generateContent([
        prompt,
        {
          inlineData: {
            mimeType: 'image/jpeg',
            data: imageBase64,
          },
        },
      ]);
      return result.response.text();
    } catch (err) {
      lastError = err;
      const msg = String(err?.message || '');
      const isUnavailable = msg.includes('404') || msg.includes('no longer available');
      if (!isUnavailable) {
        throw err;
      }
    }
  }
  throw lastError || new Error('Gemini request failed');
}

async function callClaude(prompt, imageBase64) {
  const cfg = requireProviderEnabled('claude');
  const client = new Anthropic({
    apiKey: process.env.ANTHROPIC_API_KEY,
    timeout: PIPELINE_LIMITS.requestTimeoutMs,
  });
  const result = await client.messages.create({
    model: cfg.model,
    max_tokens: 4096,
    temperature: 0,
    messages: [
      {
        role: 'user',
        content: [
          {
            type: 'image',
            source: { type: 'base64', media_type: 'image/jpeg', data: imageBase64 },
          },
          { type: 'text', text: prompt },
        ],
      },
    ],
  });
  const firstBlock = result.content?.[0];
  return firstBlock?.type === 'text' ? firstBlock.text : '';
}
