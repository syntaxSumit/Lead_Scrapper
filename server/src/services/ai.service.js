const axios = require('axios');
const path = require('path');
const fs = require('fs');
const { GoogleAuth } = require('google-auth-library');
const { GoogleGenerativeAI } = require('@google/generative-ai');

// Check for Google Cloud Service Account
const keyPath = path.resolve(__dirname, '../../google-key.json');
let googleAuth = null;
let googleProjectId = null;

if (fs.existsSync(keyPath)) {
  try {
    const keyData = JSON.parse(fs.readFileSync(keyPath, 'utf8'));
    googleProjectId = keyData.project_id || process.env.GCP_PROJECT_ID;
    if (googleProjectId) {
      googleAuth = new GoogleAuth({
        keyFilename: keyPath,
        scopes: ['https://www.googleapis.com/auth/cloud-platform'],
      });
      console.log(`[AI] Google Cloud Vertex AI initialized from file for project ${googleProjectId}`);
    } else {
      console.warn('[AI] google-key.json missing project_id; Vertex AI disabled');
    }
  } catch (err) {
    console.error('[AI] Google Cloud Service Account warning:', err.message);
  }
} else if (process.env.GCP_SERVICE_ACCOUNT_KEY) {
  try {
    const keyData = JSON.parse(process.env.GCP_SERVICE_ACCOUNT_KEY);
    googleProjectId = keyData.project_id || process.env.GCP_PROJECT_ID;
    if (googleProjectId) {
      googleAuth = new GoogleAuth({
        credentials: keyData,
        scopes: ['https://www.googleapis.com/auth/cloud-platform'],
      });
      console.log(`[AI] Google Cloud Vertex AI initialized from env variable for project ${googleProjectId}`);
    } else {
      console.warn('[AI] GCP_SERVICE_ACCOUNT_KEY missing project_id; Vertex AI disabled');
    }
  } catch (err) {
    console.error('[AI] GCP_SERVICE_ACCOUNT_KEY parse error:', err.message);
  }
}

const DEFAULT_VERTEX_MODEL = 'gemini-3.5-flash';
const DEFAULT_GEMINI_MODEL = 'gemini-2.5-flash';
const FALLBACK_GEMINI_MODEL = 'gemini-2.0-flash';
const VERTEX_COOLDOWN_MS = 5 * 60 * 1000;
const RETRY_BASE_DELAY_MS = 400;
const RETRY_JITTER_MS = 200;

let vertexCooldownUntil = 0;

/**
 * Universal AI Caller
 * Supports:
 * 1. Google Cloud Vertex AI (with fallback to Gateway/Gemini on auth or quota failure)
 * 2. AI Gateways (OpenRouter, Cloudflare, etc.)
 * 3. Direct Google Gemini API
 */

function cleanJSONResponse(rawText) {
  if (typeof rawText !== 'string' || !rawText.trim()) {
    throw new Error('AI returned an empty JSON response');
  }

  const cleaned = rawText
    .trim()
    .replace(/^```json?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  try {
    return JSON.parse(cleaned);
  } catch (err) {
    // If there is surrounding text, try extracting between first { and last }
    const firstBrace = cleaned.indexOf('{');
    const lastBrace = cleaned.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace !== -1 && lastBrace > firstBrace) {
      const extracted = cleaned.substring(firstBrace, lastBrace + 1);
      try {
        return JSON.parse(extracted);
      } catch (innerErr) {
        throw new Error(`Failed to parse AI JSON response: ${innerErr.message}. Raw: ${rawText.slice(0, 200)}`);
      }
    }
    throw new Error(`Failed to parse AI JSON response: ${err.message}. Raw: ${rawText.slice(0, 200)}`);
  }
}

function isRetryableAIError(err) {
  const status = err?.response?.status ?? err?.status ?? err?.statusCode;
  if (status === 408 || status === 429 || status === 502 || status === 503 || status === 504) {
    return true;
  }
  const code = err?.code;
  if (['ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN', 'ECONNABORTED'].includes(code)) {
    return true;
  }
  const msg = String(err?.message || '');
  return /\b(429|502|503|504)\b|rate.?limit|too many requests|temporarily unavailable|overloaded|timeout/i.test(msg);
}

function isVertexFallbackEligible(err) {
  const status = err?.response?.status ?? err?.status ?? err?.statusCode;
  if ([401, 403, 404, 429, 500, 502, 503, 504].includes(status)) {
    return true;
  }
  const msg = String(err?.message || '');
  return /\b(401|403|404|429|500|502|503|504)\b|auth|token|credential|permission|quota|rate.?limit|billing|resource.?exhausted|invalid_grant|unauthorized|forbidden|not found|does not have access|not enabled|publisher model/i.test(msg);
}

function isPermanentVertexError(err) {
  const status = err?.response?.status ?? err?.status ?? err?.statusCode;
  if (status === 401 || status === 403 || status === 404) {
    return true;
  }
  if (status != null) {
    return false;
  }
  return /\b(401|403|404)\b|not found|does not have access|not enabled|publisher model|unauthorized|forbidden|invalid_grant/i.test(
    String(err?.message || '')
  );
}

async function withRetry(fn, { maxAttempts = 3, baseDelayMs = RETRY_BASE_DELAY_MS, jitterMs = RETRY_JITTER_MS, label = 'AI' } = {}) {
  let lastErr;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (attempt >= maxAttempts || !isRetryableAIError(err)) {
        throw err;
      }
      const delay = Math.round(baseDelayMs * (2 ** (attempt - 1)) + Math.random() * jitterMs);
      console.warn(`[${label}] Transient error (attempt ${attempt}/${maxAttempts}), retrying in ${delay}ms: ${err.message}`);
      await new Promise(resolve => setTimeout(resolve, delay));
    }
  }
  throw lastErr;
}

async function callAIGateway({ prompt, systemPrompt, modelName, temperature = 0.3, retryOptions } = {}) {
  const trimmedUrl = (process.env.AI_GATEWAY_URL || '').trim().replace(/\/+$/, '');
  if (!trimmedUrl) {
    throw new Error('AI_GATEWAY_URL is not configured.');
  }
  const baseUrl = trimmedUrl.endsWith('/chat/completions')
    ? trimmedUrl
    : `${trimmedUrl}/chat/completions`;

  const apiKey = (process.env.AI_API_KEY || '').trim();
  if (!apiKey) {
    throw new Error('AI_API_KEY is not configured for AI Gateway.');
  }
  const model = modelName || process.env.AI_MODEL || 'google/gemini-2.5-flash';

  const messages = [];
  if (systemPrompt) {
    messages.push({ role: 'system', content: systemPrompt });
  }
  messages.push({ role: 'user', content: prompt });

  const headers = {
    'Content-Type': 'application/json',
    'Authorization': `Bearer ${apiKey}`,
    'HTTP-Referer': 'https://leadscout.local',
    'X-Title': 'LeadScout',
  };

  const response = await withRetry(
    () =>
      axios.post(
        baseUrl,
        {
          model,
          messages,
          temperature,
          response_format: { type: 'json_object' },
        },
        {
          headers,
          timeout: 45000,
        }
      ),
    { label: 'AI Gateway', ...retryOptions }
  );

  const content = response.data?.choices?.[0]?.message?.content;
  if (!content) {
    throw new Error('AI Gateway returned empty response');
  }

  return cleanJSONResponse(content);
}

async function callDirectGemini({ prompt, systemPrompt, modelName, temperature = 0.3, retryOptions } = {}) {
  const apiKey = (process.env.GEMINI_API_KEY || process.env.AI_API_KEY || '').trim();
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured in .env file.');
  }

  const genAI = new GoogleGenerativeAI(apiKey);
  const explicitModel = typeof modelName === 'string' ? modelName.trim() : '';
  const selectedModel = explicitModel || (process.env.GEMINI_MODEL || '').trim() || DEFAULT_GEMINI_MODEL;

  const fetchText = (targetModel) => {
    const modelOptions = {
      model: targetModel,
      generationConfig: {
        responseMimeType: 'application/json',
        temperature,
      },
    };
    if (systemPrompt) {
      modelOptions.systemInstruction = systemPrompt;
    }
    const model = genAI.getGenerativeModel(modelOptions);

    return withRetry(async () => {
      let timeoutHandle;
      try {
        const result = await Promise.race([
          model.generateContent(prompt),
          new Promise((_, reject) => {
            timeoutHandle = setTimeout(() => reject(new Error('Gemini API timeout after 30s')), 30000);
          }),
        ]);
        return result.response.text();
      } finally {
        clearTimeout(timeoutHandle);
      }
    }, { label: 'Gemini API', ...retryOptions });
  };

  try {
    let text;
    try {
      text = await fetchText(selectedModel);
    } catch (err) {
      const status = err?.response?.status ?? err?.status ?? err?.statusCode;
      const isNotFound = status === 404 || /\b404\b|not found/i.test(String(err?.message || ''));
      if (isNotFound && !explicitModel && selectedModel !== FALLBACK_GEMINI_MODEL) {
        console.warn(`[Gemini API] Model ${selectedModel} not found, retrying with ${FALLBACK_GEMINI_MODEL}`);
        text = await fetchText(FALLBACK_GEMINI_MODEL);
      } else {
        throw err;
      }
    }
    return cleanJSONResponse(text);
  } catch (err) {
    console.error('[Gemini API Error]:', err.message);
    throw err;
  }
}

function buildVertexUrl(projectId, location, model) {
  const host = location === 'global' ? 'aiplatform.googleapis.com' : `${location}-aiplatform.googleapis.com`;
  return `https://${host}/v1/projects/${projectId}/locations/${location}/publishers/google/models/${model}:generateContent`;
}

async function callGoogleCloudVertex({ prompt, systemPrompt, modelName, temperature = 0.3, retryOptions } = {}) {
  let accessToken;
  try {
    const client = await googleAuth.getClient();
    const token = await client.getAccessToken();
    accessToken = typeof token === 'string' ? token : token?.token;
  } catch (authErr) {
    authErr.status = authErr.status || 401;
    throw authErr;
  }
  if (!accessToken) {
    const err = new Error('Vertex AI failed to obtain access token');
    err.status = 401;
    throw err;
  }

  const explicitModel = typeof modelName === 'string' ? modelName.trim() : '';
  const primary = explicitModel || (process.env.VERTEX_MODEL || '').trim() || (process.env.GEMINI_MODEL || '').trim() || DEFAULT_VERTEX_MODEL;
  const candidates = explicitModel
    ? [explicitModel]
    : [...new Set([primary, 'gemini-3.5-flash', 'gemini-3-flash-preview', 'gemini-2.5-flash'])];
  const explicitLocation = (process.env.VERTEX_LOCATION || '').trim();
  const locations = explicitLocation ? [explicitLocation] : ['global', 'us-central1'];

  const body = {
    contents: [
      {
        role: 'user',
        parts: [{ text: prompt }],
      },
    ],
    generationConfig: {
      responseMimeType: 'application/json',
      temperature,
    },
  };

  if (systemPrompt) {
    body.systemInstruction = {
      parts: [{ text: systemPrompt }],
    };
  }

  let lastErr;
  for (let m = 0; m < candidates.length; m++) {
    const selectedModel = candidates[m];
    for (let l = 0; l < locations.length; l++) {
      const location = locations[l];
      const url = buildVertexUrl(googleProjectId, location, selectedModel);
      try {
        const response = await withRetry(
          () =>
            axios.post(url, body, {
              headers: {
                Authorization: `Bearer ${accessToken}`,
                'Content-Type': 'application/json',
              },
              timeout: 60000,
            }),
          { label: `Vertex AI (${selectedModel})`, ...retryOptions }
        );

        const content = response.data?.candidates?.[0]?.content?.parts?.[0]?.text;
        if (!content) {
          throw new Error('Google Cloud Vertex AI returned empty response');
        }
        return cleanJSONResponse(content);
      } catch (err) {
        lastErr = err;
        const status = err.response?.status ?? err.status ?? err.statusCode;
        const upstreamMsg = err.response?.data?.error?.message || err.message;
        console.error(`[Vertex AI Error] (${selectedModel}@${location}):`, upstreamMsg);
        const hasMoreAttempts = m < candidates.length - 1 || l < locations.length - 1;
        if (status === 404 && hasMoreAttempts) continue;
        const wrapped = new Error(`Vertex AI (${selectedModel}): ${upstreamMsg}`);
        wrapped.status = status;
        wrapped.code = err.code;
        wrapped.response = err.response;
        throw wrapped;
      }
    }
  }
  throw lastErr;
}

/**
 * Main export: generateJSON
 * Automatically chooses:
 * 1. Google Cloud Vertex AI (with fallback to Gateway/Direct Gemini on auth/quota/not-found error)
 * 2. Gateway or Direct Gemini
 */
async function generateJSON({ prompt, systemPrompt, modelName, temperature = 0.3, retryOptions } = {}) {
  const gatewayUrl = (process.env.AI_GATEWAY_URL || '').trim();
  const hasGateway = Boolean(gatewayUrl && (process.env.AI_API_KEY || '').trim());
  const hasDirectGemini = Boolean((process.env.GEMINI_API_KEY || '').trim());
  const hasFallback = hasGateway || hasDirectGemini;
  const vertexDisabled = (process.env.VERTEX_DISABLED || '').trim() === 'true';

  if (googleAuth && !vertexDisabled) {
    if (hasFallback && Date.now() < vertexCooldownUntil) {
      return hasGateway
        ? callAIGateway({ prompt, systemPrompt, modelName, temperature, retryOptions })
        : callDirectGemini({ prompt, systemPrompt, modelName, temperature, retryOptions });
    }
    try {
      return await callGoogleCloudVertex({ prompt, systemPrompt, modelName, temperature, retryOptions });
    } catch (err) {
      if (isVertexFallbackEligible(err) && hasFallback) {
        if (isPermanentVertexError(err)) {
          vertexCooldownUntil = Date.now() + VERTEX_COOLDOWN_MS;
        }
        const target = hasGateway ? 'AI Gateway' : 'Direct Gemini';
        console.warn(`[AI] Vertex AI failed (${err.message}), falling back to ${target}`);
        if (hasGateway) {
          return callAIGateway({ prompt, systemPrompt, modelName, temperature, retryOptions });
        }
        return callDirectGemini({ prompt, systemPrompt, modelName, temperature, retryOptions });
      }
      throw err;
    }
  }

  if (gatewayUrl) {
    return callAIGateway({ prompt, systemPrompt, modelName, temperature, retryOptions });
  }

  return callDirectGemini({ prompt, systemPrompt, modelName, temperature, retryOptions });
}

function _setVertexForTest({ auth, projectId } = {}) {
  googleAuth = auth ?? null;
  googleProjectId = projectId ?? null;
  vertexCooldownUntil = 0;
}

module.exports = {
  generateJSON,
  buildVertexUrl,
  cleanJSONResponse,
  isRetryableAIError,
  isVertexFallbackEligible,
  _setVertexForTest,
};
