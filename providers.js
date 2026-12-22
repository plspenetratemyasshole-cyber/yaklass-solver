/**
 * Multi-provider LLM router for QA Form Assistant.
 * Supports Google Gemini REST API, Anthropic Messages API, and OpenAI-compatible
 * Chat Completions APIs (Mistral, OpenRouter, Groq, NVIDIA NIM, GitHub Models,
 * DeepSeek, or custom endpoints).
 *
 * Pure ES module imported by both `background.js` and `popup.js`.
 */

const MODEL_FETCH_TIMEOUT_MS = 20000;
const COMPLETION_FETCH_TIMEOUT_MS = 120000;

const OPENROUTER_REFERER = 'https://local.extension';
const OPENROUTER_TITLE = 'QA Form Assistant';

/**
 * Provider configuration presets.
 *
 * @type {Record<string, {
 *   name: string,
 *   protocol: 'gemini' | 'openai' | 'anthropic',
 *   baseUrl: string,
 *   defaultModel: string,
 *   apiKeyUrl: string,
 *   apiKeyHint: string,
 *   supportsVisionDefault: boolean,
 *   supportsReasoning: boolean,
 *   presetModels: string[],
 * }>}
 */
export const PROVIDER_PRESETS = {
  gemini: {
    name: 'Google Gemini',
    protocol: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    defaultModel: 'gemini-helium',
    apiKeyUrl: 'https://aistudio.google.com/apikey',
    apiKeyHint: 'Free tier (no card)',
    supportsVisionDefault: true,
    supportsReasoning: true,
    presetModels: [
      'gemini-helium',
      'gemini-4-hydrogen',
      'gemini-4-neon',
      'gemini-4-carbon',
      'gemini-3.8-flash',
      'gemini-3.5-flash-lite',
    ],
  },
  mistral: {
    name: 'Mistral AI',
    protocol: 'openai',
    baseUrl: 'https://api.mistral.ai/v1',
    defaultModel: 'mistral-large-latest',
    apiKeyUrl: 'https://console.mistral.ai/api-keys',
    apiKeyHint: 'Free tier available',
    supportsVisionDefault: true,
    supportsReasoning: false,
    presetModels: [
      'mistral-large-latest',
      'mistral-small-latest',
      'pixtral-large-latest',
    ],
  },
  openrouter: {
    name: 'OpenRouter',
    protocol: 'openai',
    baseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'openrouter/free',
    apiKeyUrl: 'https://openrouter.ai/settings/keys',
    apiKeyHint: 'Free :free models',
    supportsVisionDefault: true,
    supportsReasoning: true,
    presetModels: [
      'openrouter/free',
      'google/gemma-4-31b-it:free',
      'z-ai/glm-5.3:free',
      'nvidia/nemotron-3.5-super-vl:free',
    ],
  },
  groq: {
    name: 'Groq',
    protocol: 'openai',
    baseUrl: 'https://api.groq.com/openai/v1',
    defaultModel: 'openai/gpt-oss-120b',
    apiKeyUrl: 'https://console.groq.com/keys',
    apiKeyHint: 'Free tier (fast text)',
    supportsVisionDefault: false,
    supportsReasoning: true,
    presetModels: [
      'openai/gpt-oss-120b',
      'qwen/qwen3.8-27b',
      'llama-3.3-70b-versatile',
    ],
  },
  nvidia: {
    name: 'NVIDIA NIM',
    protocol: 'openai',
    baseUrl: 'https://integrate.api.nvidia.com/v1',
    defaultModel: 'deepseek-ai/deepseek-v4.1-flash',
    apiKeyUrl: 'https://build.nvidia.com/settings/api-keys',
    apiKeyHint: 'Free dev NIM access',
    supportsVisionDefault: false,
    supportsReasoning: true,
    presetModels: [
      'deepseek-ai/deepseek-v4.1-flash',
      'deepseek-ai/deepseek-v4-pro',
    ],
  },
  github: {
    name: 'GitHub Models',
    protocol: 'openai',
    baseUrl: 'https://models.github.ai/inference',
    defaultModel: 'gpt-4o-mini',
    apiKeyUrl: 'https://github.com/settings/tokens',
    apiKeyHint: 'PAT with models:read',
    supportsVisionDefault: true,
    supportsReasoning: false,
    presetModels: [
      'gpt-4o-mini',
      'gpt-4o',
      'Meta-Llama-3.3-70B-Instruct',
    ],
  },
  deepseek: {
    name: 'DeepSeek Official',
    protocol: 'openai',
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-flash',
    apiKeyUrl: 'https://platform.deepseek.com/api_keys',
    apiKeyHint: 'Paid balance required',
    supportsVisionDefault: true,
    supportsReasoning: true,
    presetModels: [
      'deepseek-flash',
      'deepseek-v4-pro',
      'deepseek-chat',
      'deepseek-reasoner',
    ],
  },
  anthropic: {
    name: 'Custom Claude / Anthropic',
    protocol: 'anthropic',
    baseUrl: 'https://api.anthropic.com/v1',
    defaultModel: 'claude-sonnet-4-5',
    apiKeyUrl: 'https://console.anthropic.com/settings/keys',
    apiKeyHint: 'Для сторонних шлюзов (например, Shugg) укажите их Base URL (https://api.shugg.ru/v1) и Model ID (shugg).',
    supportsVisionDefault: true,
    supportsReasoning: false,
    presetModels: [
      'shugg',
      'claude-opus-4-8',
      'claude-sonnet-5-5',
      'claude-haiku-5-5',
      'claude-sonnet-4-5',
    ],
  },
  custom: {
    name: 'Custom OpenAI-Compatible',
    protocol: 'openai',
    baseUrl: '',
    defaultModel: '',
    apiKeyUrl: '',
    apiKeyHint: 'OpenAI-compatible key',
    supportsVisionDefault: false,
    supportsReasoning: false,
    presetModels: [],
  },
};

// ---------------------------------------------------------------------------
// Internal Utilities
// ---------------------------------------------------------------------------

/**
 * Fetch a URL with an abort timeout and optional external AbortSignal.
 *
 * @param {string} url
 * @param {RequestInit} init
 * @param {number} timeoutMs
 * @param {AbortSignal | null} [externalSignal]
 * @returns {Promise<Response>}
 */
async function fetchWithTimeout(url, init, timeoutMs, externalSignal = null) {
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  let timedOut = false;
  const timer = controller
    ? setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, timeoutMs)
    : null;

  let onExternalAbort = null;
  if (controller && externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason);
    } else if (typeof externalSignal.addEventListener === 'function') {
      onExternalAbort = () => controller.abort(externalSignal.reason);
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  try {
    return await fetch(url, {
      ...init,
      ...(controller ? { signal: controller.signal } : {}),
    });
  } catch (err) {
    if (err && err.name === 'AbortError' && timedOut) {
      err.isTimeout = true;
    }
    throw err;
  } finally {
    if (timer !== null) {
      clearTimeout(timer);
    }
    if (onExternalAbort && externalSignal && typeof externalSignal.removeEventListener === 'function') {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}

/**
 * Normalize a provider base URL by trimming whitespace and trailing slashes
 * (and accidental endpoint suffixes like `/chat/completions`, `/messages`, or `/models`).
 *
 * @param {string} rawUrl
 * @param {'gemini' | 'openai' | 'anthropic'} protocol
 * @returns {string}
 */
function normalizeBaseUrl(rawUrl, protocol) {
  let cleaned = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  if (!cleaned) {
    return '';
  }
  cleaned = cleaned.replace(/\/+$/, '');
  if (protocol === 'openai') {
    cleaned = cleaned
      .replace(/\/chat\/completions$/i, '')
      .replace(/\/models$/i, '')
      .replace(/\/+$/, '');
  } else if (protocol === 'anthropic') {
    cleaned = cleaned
      .replace(/\/messages$/i, '')
      .replace(/\/models$/i, '')
      .replace(/\/+$/, '');
  } else if (protocol === 'gemini') {
    cleaned = cleaned.replace(/\/models$/i, '').replace(/\/+$/, '');
  }
  return cleaned;
}

/**
 * Return true for strict OpenAI-compatible gateways that require a minimal request body.
 *
 * @param {string} baseUrl
 * @returns {boolean}
 */
export function isStrictMinimalOpenAIGateway(baseUrl) {
  return typeof baseUrl === 'string' && /shugg\.ru/i.test(baseUrl);
}

/**
 * Build headers for Anthropic Messages API and custom Anthropic-compatible gateways.
 *
 * @param {string} apiKey
 * @param {string} baseUrl
 * @returns {Record<string, string>}
 */
function buildAnthropicHeaders(apiKey, baseUrl) {
  const headers = {
    'Content-Type': 'application/json',
    'anthropic-version': '2023-06-01',
  };
  if (typeof baseUrl === 'string' && /anthropic\.com/i.test(baseUrl)) {
    headers['x-api-key'] = apiKey;
    headers['anthropic-dangerous-direct-browser-access'] = 'true';
  } else {
    headers['Authorization'] = `Bearer ${apiKey}`;
    headers['x-api-key'] = apiKey;
  }
  return headers;
}

/**
 * Check whether a provider type or base URL targets OpenRouter.
 *
 * @param {string} providerType
 * @param {string} baseUrl
 * @returns {boolean}
 */
function isOpenRouterTarget(providerType, baseUrl) {
  if (providerType === 'openrouter') {
    return true;
  }
  return typeof baseUrl === 'string' && /openrouter\.ai/i.test(baseUrl);
}

/**
 * Convert an unknown value into a non-negative integer token count.
 *
 * @param {unknown} value
 * @returns {number}
 */
function toNonNegativeInt(value) {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') {
    return 0;
  }
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? Math.floor(num) : 0;
}

/**
 * Safely parse JSON text without throwing.
 *
 * @param {string} rawText
 * @returns {any}
 */
function safeJsonParse(rawText) {
  if (typeof rawText !== 'string' || !rawText.trim()) {
    return null;
  }
  try {
    return JSON.parse(rawText);
  } catch {
    return null;
  }
}

/**
 * Extract a concise API error message from a parsed JSON body or raw response text.
 *
 * @param {any} bodyJson
 * @param {string} rawText
 * @returns {string}
 */
function extractApiErrorMessage(bodyJson, rawText) {
  if (bodyJson && typeof bodyJson === 'object') {
    const err = bodyJson.error;
    if (typeof err === 'string' && err.trim()) {
      return err.trim();
    }
    if (err && typeof err === 'object') {
      if (typeof err.message === 'string' && err.message.trim()) {
        // Include OpenRouter metadata.raw when available for actionable diagnostics
        const metaRaw =
          err.metadata && typeof err.metadata.raw === 'string' && err.metadata.raw.trim()
            ? ` (${err.metadata.raw.trim()})`
            : '';
        return `${err.message.trim()}${metaRaw}`;
      }
      if (typeof err.detail === 'string' && err.detail.trim()) {
        return err.detail.trim();
      }
    }
    if (typeof bodyJson.message === 'string' && bodyJson.message.trim()) {
      return bodyJson.message.trim();
    }
    if (typeof bodyJson.detail === 'string' && bodyJson.detail.trim()) {
      return bodyJson.detail.trim();
    }
    if (Array.isArray(bodyJson.detail) && bodyJson.detail.length > 0) {
      const first = bodyJson.detail[0];
      if (first && typeof first.msg === 'string' && first.msg.trim()) {
        return first.msg.trim();
      }
    }
  }
  const compact = String(rawText || '').trim();
  return compact.length > 350 ? `${compact.slice(0, 350)}...` : compact;
}

/**
 * Parse retry delay in seconds from HTTP `Retry-After` header, Gemini `RetryInfo` details,
 * or error message text (particularly on HTTP 429 rate-limit responses).
 *
 * @param {Headers | null | undefined} headers
 * @param {string} errorMessage
 * @param {any} bodyJson
 * @param {number} httpStatus
 * @returns {number | null}
 */
function parseRetryAfterSeconds(headers, errorMessage, bodyJson, httpStatus) {
  // 1. Standard Retry-After header (seconds or HTTP-date)
  if (headers && typeof headers.get === 'function') {
    const retryAfterHeader = headers.get('retry-after');
    if (retryAfterHeader && retryAfterHeader.trim()) {
      const trimmed = retryAfterHeader.trim();
      const numeric = Number(trimmed);
      if (Number.isFinite(numeric) && numeric > 0) {
        return Math.max(1, Math.ceil(numeric));
      }
      const dateMs = Date.parse(trimmed);
      if (Number.isFinite(dateMs)) {
        const diffSec = Math.ceil((dateMs - Date.now()) / 1000);
        if (diffSec > 0) {
          return diffSec;
        }
      }
    }

    // Common rate-limit reset headers (e.g. Groq / OpenAI style: "12s", "1m20s", "500ms")
    if (httpStatus === 429) {
      const resetHeader =
        headers.get('x-ratelimit-reset-requests') || headers.get('x-ratelimit-reset-tokens');
      if (resetHeader) {
        const fromHeader = parseDurationFromText(resetHeader);
        if (fromHeader !== null) {
          return fromHeader;
        }
      }
    }
  }

  // 2. Gemini google.rpc.RetryInfo in error.details
  const details = bodyJson?.error?.details;
  if (Array.isArray(details)) {
    for (const detail of details) {
      if (detail && typeof detail.retryDelay === 'string') {
        const parsed = parseDurationFromText(detail.retryDelay);
        if (parsed !== null) {
          return parsed;
        }
      }
    }
  }

  // 3. Parse retry delay mentioned inside error message text on 429
  if (httpStatus === 429 && typeof errorMessage === 'string' && errorMessage) {
    const fromMsg = parseRetryDelayFromErrorMessage(errorMessage);
    if (fromMsg !== null) {
      return fromMsg;
    }
  }

  return null;
}

/**
 * Parse a compact duration string like `"42s"`, `"34.5s"`, `"500ms"`, `"1m20s"`.
 *
 * @param {string} text
 * @returns {number | null}
 */
function parseDurationFromText(text) {
  const s = String(text || '').trim();
  if (!s) return null;

  const minSecMatch = s.match(/^(\d+)\s*m(?:in(?:ute)?s?)?\s*(\d+(?:\.\d+)?)\s*s(?:ec(?:ond)?s?)?$/i);
  if (minSecMatch) {
    const total = Number(minSecMatch[1]) * 60 + Number(minSecMatch[2]);
    return Number.isFinite(total) && total > 0 ? Math.max(1, Math.ceil(total)) : null;
  }

  const singleMatch = s.match(/^(\d+(?:\.\d+)?)\s*(ms|milliseconds?|s|sec(?:ond)?s?|m|min(?:ute)?s?)$/i);
  if (singleMatch) {
    return convertUnitToSeconds(Number(singleMatch[1]), singleMatch[2]);
  }

  return null;
}

/**
 * Extract a retry delay duration from a free-form HTTP 429 error message.
 *
 * @param {string} message
 * @returns {number | null}
 */
function parseRetryDelayFromErrorMessage(message) {
  const minSec = message.match(
    /(?:retry|try\s+again|wait|reset)[^\d]{0,30}(\d+)\s*m(?:in(?:ute)?s?)?\s*(\d+(?:\.\d+)?)\s*s(?:ec(?:ond)?s?)?/i
  );
  if (minSec) {
    const total = Number(minSec[1]) * 60 + Number(minSec[2]);
    if (Number.isFinite(total) && total > 0) {
      return Math.max(1, Math.ceil(total));
    }
  }

  const contextual = message.match(
    /(?:retry|try\s+again|wait|reset|delay)[^\d]{0,30}(\d+(?:\.\d+)?)\s*(ms|milliseconds?|s|sec(?:ond)?s?|m|min(?:ute)?s?)\b/i
  );
  if (contextual) {
    const sec = convertUnitToSeconds(Number(contextual[1]), contextual[2]);
    if (sec !== null) {
      return sec;
    }
  }

  const genericSeconds = message.match(/\b(\d+(?:\.\d+)?)\s*(?:seconds?|secs?)\b/i);
  if (genericSeconds) {
    const sec = convertUnitToSeconds(Number(genericSeconds[1]), 's');
    if (sec !== null) {
      return sec;
    }
  }

  return null;
}

/**
 * Convert a numeric value + unit token to a positive integer number of seconds.
 *
 * @param {number} value
 * @param {string} unit
 * @returns {number | null}
 */
function convertUnitToSeconds(value, unit) {
  if (!Number.isFinite(value) || value <= 0) {
    return null;
  }
  const u = String(unit || '').toLowerCase();
  if (u.startsWith('ms') || u.startsWith('milli')) {
    return Math.max(1, Math.ceil(value / 1000));
  }
  if (u === 'm' || u.startsWith('min')) {
    return Math.max(1, Math.ceil(value * 60));
  }
  return Math.max(1, Math.ceil(value));
}

/**
 * Sort model IDs cleanly and deterministically (deduplicated).
 *
 * @param {string[]} ids
 * @returns {string[]}
 */
function sortModelIds(ids) {
  const unique = Array.from(new Set(ids.filter((id) => typeof id === 'string' && id.trim()).map((id) => id.trim())));
  unique.sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));
  return unique;
}

/**
 * Format an HTTP error into a clear, actionable message.
 *
 * @param {string} providerName
 * @param {number} status
 * @param {string} apiMessage
 * @param {string} model
 * @param {number | null} retryAfterSec
 * @returns {string}
 */
function formatProviderHttpError(providerName, status, apiMessage, model, retryAfterSec) {
  const detail = apiMessage ? ` Details: ${apiMessage}` : '';

  if (status === 401 || status === 403) {
    return `${providerName} authentication failed (HTTP ${status}). Verify your API key and model permissions.${detail}`;
  }
  if (status === 429) {
    const retryNote = retryAfterSec ? ` Retry after ~${retryAfterSec}s.` : '';
    return `${providerName} rate limit or quota exceeded (HTTP 429).${retryNote}${detail}`;
  }
  if (status === 404) {
    return `${providerName} model "${model}" or endpoint was not found (HTTP 404). Verify the model ID and base URL.${detail}`;
  }
  if (status === 400) {
    return `${providerName} rejected the request (HTTP 400).${detail}`;
  }
  if (status >= 500) {
    return `${providerName} encountered a temporary server error (HTTP ${status}). Please try again.${detail}`;
  }
  return `${providerName} request failed (HTTP ${status}).${detail}`;
}

/**
 * Convert a Gemini-style uppercase schema (`OBJECT`, `ARRAY`, `STRING`, `nullable: true`)
 * into standard lowercase JSON Schema for clear inclusion in OpenAI-compatible prompts.
 *
 * @param {any} node
 * @returns {any}
 */
function toStandardJsonSchema(node) {
  if (!node || typeof node !== 'object') {
    return node;
  }
  if (Array.isArray(node)) {
    return node.map((item) => toStandardJsonSchema(item));
  }

  const out = {};
  const isNullable = node.nullable === true;

  for (const [key, value] of Object.entries(node)) {
    if (key === 'nullable') {
      continue;
    }
    if (key === 'type' && typeof value === 'string') {
      const lower = value.toLowerCase();
      out.type = isNullable ? [lower, 'null'] : lower;
    } else if (key === 'properties' && value && typeof value === 'object') {
      const convertedProps = {};
      for (const [propName, propSchema] of Object.entries(value)) {
        convertedProps[propName] = toStandardJsonSchema(propSchema);
      }
      out.properties = convertedProps;
    } else if (key === 'items' && value && typeof value === 'object') {
      out.items = toStandardJsonSchema(value);
    } else {
      out[key] = value;
    }
  }

  return out;
}

/**
 * Build the system prompt for OpenAI-compatible providers by embedding the exact JSON schema
 * contract so every provider returns `{ answers, dragActions, reorderActions, explanation }`.
 *
 * @param {string} systemInstruction
 * @param {Record<string, unknown> | null | undefined} responseSchema
 * @returns {string}
 */
function buildOpenAiSystemPrompt(systemInstruction, responseSchema) {
  const baseInstruction = typeof systemInstruction === 'string' ? systemInstruction.trim() : '';

  const schemaObject = responseSchema && typeof responseSchema === 'object'
    ? toStandardJsonSchema(responseSchema)
    : {
        type: 'object',
        properties: {
          answers: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                fieldId: { type: 'string' },
                action: { type: 'string', enum: ['fill', 'check', 'select', 'click'] },
                value: { type: ['string', 'null'] },
                checked: { type: ['boolean', 'null'] },
                optionText: { type: ['string', 'null'] },
              },
              required: ['fieldId', 'action'],
            },
          },
          dragActions: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                sourceId: { type: 'string' },
                targetId: { type: 'string' },
              },
              required: ['sourceId', 'targetId'],
            },
          },
          reorderActions: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                containerFieldId: { type: 'string' },
                orderedItemIds: { type: 'array', items: { type: 'string' } },
              },
              required: ['containerFieldId', 'orderedItemIds'],
            },
          },
          explanation: { type: 'string' },
        },
        required: ['answers', 'dragActions', 'reorderActions', 'explanation'],
      };

  const contractBlock = [
    'STRICT JSON OUTPUT CONTRACT:',
    'You MUST respond with ONLY a single valid JSON object (no markdown fences, no commentary before or after the JSON).',
    'The top-level JSON object MUST include ALL four required keys: "answers", "dragActions", "reorderActions", and "explanation" (use empty arrays [] when a list has no actions).',
    'Exact JSON Schema:',
    JSON.stringify(schemaObject, null, 2),
  ].join('\n');

  return baseInstruction ? `${baseInstruction}\n\n${contractBlock}` : contractBlock;
}

/**
 * Scan a string for balanced `{ ... }` JSON object substrings while respecting string literals.
 *
 * @param {string} text
 * @returns {string[]}
 */
function findBalancedJsonObjects(text) {
  const candidates = [];
  let depth = 0;
  let startIdx = -1;
  let inString = false;
  let escaped = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];

    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      continue;
    }

    if (ch === '{') {
      if (depth === 0) {
        startIdx = i;
      }
      depth++;
    } else if (ch === '}') {
      if (depth > 0) {
        depth--;
        if (depth === 0 && startIdx !== -1) {
          candidates.push(text.slice(startIdx, i + 1));
          startIdx = -1;
        }
      }
    }
  }

  return candidates;
}

// ---------------------------------------------------------------------------
// Exported Public API
// ---------------------------------------------------------------------------

/**
 * Fetch the available model IDs for a configured provider.
 *
 * @param {string} providerType - Key from `PROVIDER_PRESETS` (e.g. `'gemini'`, `'openrouter'`, `'custom'`).
 * @param {string} apiKey - Provider API key / bearer token.
 * @param {string} [customBaseUrl] - Optional custom base URL overriding the preset default.
 * @returns {Promise<{ ok: true, models: string[] } | { ok: false, error: string }>}
 */
export async function fetchModelsForProvider(providerType, apiKey, customBaseUrl = '') {
  const preset = PROVIDER_PRESETS[providerType];
  if (!preset) {
    return { ok: false, error: `Unknown provider type: "${String(providerType || '')}".` };
  }

  const cleanApiKey = typeof apiKey === 'string' ? apiKey.trim() : '';
  if (!cleanApiKey) {
    return { ok: false, error: `API key is required to fetch models for ${preset.name}.` };
  }

  const rawBaseUrl =
    typeof customBaseUrl === 'string' && customBaseUrl.trim() ? customBaseUrl.trim() : preset.baseUrl;
  const cleanBaseUrl = normalizeBaseUrl(rawBaseUrl, preset.protocol);
  if (!cleanBaseUrl || !/^https?:\/\//i.test(cleanBaseUrl)) {
    return {
      ok: false,
      error: `A valid HTTP(S) base URL is required for ${preset.name}.`,
    };
  }

  const endpoint = `${cleanBaseUrl}/models`;
  let headers = {};

  if (preset.protocol === 'gemini') {
    headers['x-goog-api-key'] = cleanApiKey;
  } else if (preset.protocol === 'anthropic') {
    headers = buildAnthropicHeaders(cleanApiKey, cleanBaseUrl);
  } else {
    headers['Authorization'] = `Bearer ${cleanApiKey}`;
    if (isOpenRouterTarget(providerType, cleanBaseUrl)) {
      headers['X-Title'] = OPENROUTER_TITLE;
      headers['HTTP-Referer'] = OPENROUTER_REFERER;
    }
  }

  let response;
  try {
    response = await fetchWithTimeout(
      endpoint,
      {
        method: 'GET',
        headers,
      },
      MODEL_FETCH_TIMEOUT_MS
    );
  } catch (err) {
    if (err && err.name === 'AbortError') {
      return { ok: false, error: `Request timed out while fetching models from ${preset.name}.` };
    }
    return {
      ok: false,
      error: `Network error while fetching models from ${preset.name}: ${
        err && err.message ? err.message : 'Unable to reach endpoint'
      }`,
    };
  }

  const rawText = await response.text();
  const bodyJson = safeJsonParse(rawText);

  if (!response.ok) {
    const apiMessage = extractApiErrorMessage(bodyJson, rawText);
    return {
      ok: false,
      error: `HTTP ${response.status}${apiMessage ? `: ${apiMessage}` : ''}`,
    };
  }

  if (!bodyJson || typeof bodyJson !== 'object') {
    return {
      ok: false,
      error: `HTTP ${response.status}: Provider returned an invalid non-JSON model list.`,
    };
  }

  let models = [];
  if (preset.protocol === 'gemini') {
    const rawModels = Array.isArray(bodyJson.models) ? bodyJson.models : [];
    models = sortModelIds(
      rawModels
        .filter(
          (item) =>
            item &&
            typeof item.name === 'string' &&
            Array.isArray(item.supportedGenerationMethods) &&
            item.supportedGenerationMethods.includes('generateContent')
        )
        .map((item) => item.name.replace(/^models\//i, '').trim())
    );
  } else if (preset.protocol === 'anthropic') {
    const candidates = [];
    const pushModel = (item) => {
      if (typeof item === 'string' && item.trim()) {
        candidates.push(item.trim());
      } else if (item && typeof item === 'object') {
        if (typeof item.id === 'string' && item.id.trim()) candidates.push(item.id.trim());
        else if (typeof item.name === 'string' && item.name.trim()) candidates.push(item.name.trim());
        else if (typeof item.model === 'string' && item.model.trim()) candidates.push(item.model.trim());
      }
    };

    if (Array.isArray(bodyJson.data)) {
      bodyJson.data.forEach(pushModel);
    } else if (bodyJson.data && typeof bodyJson.data === 'object') {
      pushModel(bodyJson.data);
    }
    if (Array.isArray(bodyJson.models)) {
      bodyJson.models.forEach(pushModel);
    }
    if (Array.isArray(bodyJson)) {
      bodyJson.forEach(pushModel);
    }
    for (const field of ['model', 'selected_model', 'selectedModel', 'default_model', 'defaultModel']) {
      if (typeof bodyJson[field] === 'string' && bodyJson[field].trim()) {
        candidates.push(bodyJson[field].trim());
      }
    }
    if (candidates.length === 0 && typeof bodyJson.id === 'string' && bodyJson.id.trim()) {
      candidates.push(bodyJson.id.trim());
    }
    models = sortModelIds(candidates);
  } else {
    const rawList = Array.isArray(bodyJson.data)
      ? bodyJson.data
      : Array.isArray(bodyJson)
        ? bodyJson
        : Array.isArray(bodyJson.models)
          ? bodyJson.models
          : [];
    models = sortModelIds(
      rawList
        .map((item) => {
          if (typeof item === 'string') return item;
          if (item && typeof item.id === 'string') return item.id;
          if (item && typeof item.name === 'string') return item.name;
          return '';
        })
        .filter(Boolean)
    );
  }

  return { ok: true, models };
}

/**
 * Extract and parse a JSON payload from raw LLM text output.
 * - Strips `<think>...</think>` reasoning blocks (DeepSeek, Qwen, OpenRouter, etc.).
 * - Strips markdown code fences (` ```json ... ``` `).
 * - Falls back to locating the outermost `{ ... }` JSON object.
 * - Throws a descriptive Error if no valid JSON can be parsed.
 *
 * @param {string} rawText
 * @returns {any}
 */
export function extractJsonFromText(rawText) {
  if (typeof rawText !== 'string' || !rawText.trim()) {
    throw new Error('Model returned empty text; expected a JSON response.');
  }

  const trimmed = rawText.trim();

  // Fast path: already valid JSON with no wrapper or reasoning tags
  try {
    return JSON.parse(trimmed);
  } catch {
    // Continue to sanitization and fallback extraction
  }

  // 1. Strip <think>...</think> reasoning blocks (including unclosed leading </think>)
  let cleaned = trimmed.replace(/<think\b[^>]*>[\s\S]*?<\/think>/gi, '').trim();
  if (/<\/think>/i.test(cleaned)) {
    cleaned = cleaned.replace(/^[\s\S]*?<\/think>/i, '').trim();
  }

  if (!cleaned) {
    throw new Error('Model returned only <think> reasoning content with no JSON output.');
  }

  try {
    return JSON.parse(cleaned);
  } catch {
    // Continue to code-fence stripping
  }

  // 2. Strip wrapping markdown code fences (```json ... ```)
  const unfenced = cleaned
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  let lastParseError = '';
  try {
    return JSON.parse(unfenced);
  } catch (err) {
    lastParseError = err && err.message ? err.message : 'Invalid JSON';
  }

  // 2b. Check for embedded fenced code blocks inside prose
  const fenceRegex = /```(?:json)?\s*([\s\S]*?)```/gi;
  let fenceMatch;
  while ((fenceMatch = fenceRegex.exec(cleaned)) !== null) {
    const block = fenceMatch[1].trim();
    if (!block) continue;
    try {
      return JSON.parse(block);
    } catch (err) {
      lastParseError = err && err.message ? err.message : lastParseError;
    }
  }

  // 3. Fallback: locate outermost `{ ... }` object
  const firstBrace = unfenced.indexOf('{');
  const lastBrace = unfenced.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    const outermost = unfenced.slice(firstBrace, lastBrace + 1);
    try {
      return JSON.parse(outermost);
    } catch (err) {
      lastParseError = err && err.message ? err.message : lastParseError;
    }
  }

  // 3b. Balanced `{ ... }` object scan (handles extra braces in leading/trailing prose)
  const balancedObjects = findBalancedJsonObjects(unfenced);
  for (let i = balancedObjects.length - 1; i >= 0; i--) {
    try {
      return JSON.parse(balancedObjects[i]);
    } catch (err) {
      lastParseError = err && err.message ? err.message : lastParseError;
    }
  }

  const preview = cleaned.replace(/\s+/g, ' ').slice(0, 160);
  throw new Error(
    `Failed to extract valid JSON from model output (${lastParseError || 'no valid JSON object found'}). Snippet: "${preview}"`
  );
}

// ---------------------------------------------------------------------------
// Protocol Adapters
// ---------------------------------------------------------------------------

/**
 * Execute a single POST request to an LLM provider endpoint and parse its response metadata.
 *
 * @param {string} endpoint
 * @param {Record<string, string>} headers
 * @param {Record<string, unknown>} requestBody
 * @param {string} providerName
 * @returns {Promise<
 *   | { ok: true, status: number, headers: Headers, json: any, rawText: string }
 *   | { ok: false, httpStatus: number, headers: Headers | null, json: any, rawText: string, apiMessage: string, retryAfterSec: number | null, networkError?: boolean }
 * >}
 */
async function postJsonRequest(endpoint, headers, requestBody, providerName, signal = null) {
  let response;
  try {
    response = await fetchWithTimeout(
      endpoint,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...headers,
        },
        body: JSON.stringify(requestBody),
      },
      COMPLETION_FETCH_TIMEOUT_MS,
      signal
    );
  } catch (err) {
    const isTimeout = Boolean(err && err.name === 'AbortError' && err.isTimeout);
    const isAborted = Boolean(err && err.name === 'AbortError' && !err.isTimeout);
    const rawErr = err && err.message ? err.message : 'Unable to reach server.';
    return {
      ok: false,
      httpStatus: 0,
      headers: null,
      json: null,
      rawText: rawErr,
      apiMessage: isTimeout
        ? `${providerName} API request timed out. Please try again or lower the reasoning level.`
        : isAborted
          ? `${providerName} API request was aborted.`
          : `Network error while contacting ${providerName}: ${rawErr}`,
      retryAfterSec: null,
      networkError: true,
    };
  }

  const rawText = await response.text();
  const json = safeJsonParse(rawText);

  if (!response.ok) {
    const apiMessage = extractApiErrorMessage(json, rawText);
    const retryAfterSec = parseRetryAfterSeconds(response.headers, apiMessage, json, response.status);
    return {
      ok: false,
      httpStatus: response.status,
      headers: response.headers,
      json,
      rawText,
      apiMessage,
      retryAfterSec,
    };
  }

  return {
    ok: true,
    status: response.status,
    headers: response.headers,
    json,
    rawText,
  };
}

/**
 * Build a concise text marker placed immediately before each attached image part
 * so multimodal models map every graph/diagram accurately to its label and option context.
 * E.g. `Image image_0 (Inside radio option #1 (field_0)):`
 *
 * @param {{ label?: string, nearbyContext?: string, alt?: string }} img
 * @param {number} index
 * @returns {string}
 */
function formatImageMarkerText(img, index) {
  const rawLabel =
    img && typeof img.label === 'string' && img.label.trim()
      ? img.label.trim()
      : `image_${index}`;
  const nearbyContext =
    img && typeof img.nearbyContext === 'string' ? img.nearbyContext.trim() : '';
  const alt = img && typeof img.alt === 'string' ? img.alt.trim() : '';

  const isSimpleLabel = !/^(?:image|media)\b/i.test(rawLabel) && !rawLabel.endsWith(':');
  const base = isSimpleLabel ? `Image ${rawLabel}` : rawLabel.replace(/:+$/, '');

  const meta = [];
  if (nearbyContext) {
    meta.push(nearbyContext);
  }
  if (alt && !nearbyContext.includes(alt)) {
    meta.push(`alt: "${alt}"`);
  }

  return meta.length > 0 ? `${base} (${meta.join('; ')}):` : `${base}:`;
}

/**
 * Invoke a Google Gemini model via `generateContent`.
 */
async function callGeminiAdapter({
  preset,
  baseUrl,
  apiKey,
  model,
  reasoningLevel,
  systemInstruction,
  userPromptText,
  images,
  responseSchema,
}) {
  const cleanModel = model.replace(/^models\//i, '').trim();
  const endpoint = `${baseUrl}/models/${encodeURIComponent(cleanModel)}:generateContent`;
  const headers = {
    'x-goog-api-key': apiKey,
  };

  const buildRequestBody = (includeThinking) => {
    const userParts = [{ text: String(userPromptText || '') }];
    let imgIdx = 0;
    for (const img of images) {
      if (!img || !img.base64 || !img.mimeType) continue;
      userParts.push({ text: formatImageMarkerText(img, imgIdx) });
      userParts.push({
        inlineData: {
          mimeType: img.mimeType,
          data: img.base64,
        },
      });
      imgIdx++;
    }

    const generationConfig = {
      responseMimeType: 'application/json',
    };
    if (responseSchema && typeof responseSchema === 'object') {
      generationConfig.responseSchema = responseSchema;
    }
    if (includeThinking && reasoningLevel) {
      generationConfig.thinkingConfig = {
        thinkingLevel: reasoningLevel,
      };
    }

    const body = {
      contents: [
        {
          role: 'user',
          parts: userParts,
        },
      ],
      generationConfig,
    };

    if (typeof systemInstruction === 'string' && systemInstruction.trim()) {
      body.systemInstruction = {
        parts: [{ text: systemInstruction }],
      };
    }

    return body;
  };

  const shouldUseThinking = Boolean(reasoningLevel && reasoningLevel.toLowerCase() !== 'default');
  let result = await postJsonRequest(endpoint, headers, buildRequestBody(shouldUseThinking), preset.name);

  // Automatic one-time retry without thinkingConfig on HTTP 400 complaining about thinkingConfig/thinkingLevel
  if (
    !result.ok &&
    shouldUseThinking &&
    result.httpStatus === 400 &&
    /thinking(?:_?config|_?level|_?budget)?|\bxhigh\b/i.test(result.apiMessage || '')
  ) {
    result = await postJsonRequest(endpoint, headers, buildRequestBody(false), preset.name);
  }

  if (!result.ok) {
    return {
      ok: false,
      httpStatus: result.httpStatus,
      retryAfterSec: result.retryAfterSec,
      errorMessage: result.networkError
        ? result.apiMessage
        : formatProviderHttpError(preset.name, result.httpStatus, result.apiMessage, cleanModel, result.retryAfterSec),
      rawError: result.json || result.rawText,
    };
  }

  const responseJson = result.json;
  if (!responseJson || typeof responseJson !== 'object') {
    return {
      ok: false,
      httpStatus: result.status,
      retryAfterSec: null,
      errorMessage: `${preset.name} returned an empty or non-JSON HTTP response.`,
      rawError: result.rawText,
    };
  }

  const promptBlockReason = responseJson.promptFeedback && responseJson.promptFeedback.blockReason;
  const candidates = Array.isArray(responseJson.candidates) ? responseJson.candidates : [];

  if (candidates.length === 0) {
    const errorMessage = promptBlockReason
      ? `${preset.name} blocked the prompt (reason: ${promptBlockReason}).`
      : `${preset.name} returned no response candidates.`;
    return {
      ok: false,
      httpStatus: result.status,
      retryAfterSec: null,
      errorMessage,
      rawError: responseJson,
    };
  }

  const firstCandidate = candidates[0];
  const parts =
    firstCandidate && firstCandidate.content && Array.isArray(firstCandidate.content.parts)
      ? firstCandidate.content.parts
      : [];

  // Prefer non-thought text parts (Gemini thinking models mark reasoning parts with `thought: true`)
  const nonThoughtParts = parts
    .filter((p) => p && typeof p.text === 'string' && !p.thought)
    .map((p) => p.text);
  const effectiveParts =
    nonThoughtParts.length > 0
      ? nonThoughtParts
      : parts.filter((p) => p && typeof p.text === 'string').map((p) => p.text);

  const combinedText = effectiveParts.join('').trim();
  if (!combinedText) {
    const finishReason = firstCandidate && firstCandidate.finishReason ? firstCandidate.finishReason : 'UNKNOWN';
    return {
      ok: false,
      httpStatus: result.status,
      retryAfterSec: null,
      errorMessage: `${preset.name} returned no text output (finishReason: ${finishReason}).`,
      rawError: responseJson,
    };
  }

  let parsedJson;
  try {
    parsedJson = extractJsonFromText(combinedText);
  } catch (err) {
    return {
      ok: false,
      httpStatus: result.status,
      retryAfterSec: null,
      errorMessage: err && err.message ? err.message : 'Failed to parse JSON from Gemini response.',
      rawError: combinedText,
    };
  }

  if (!parsedJson || typeof parsedJson !== 'object' || Array.isArray(parsedJson)) {
    return {
      ok: false,
      httpStatus: result.status,
      retryAfterSec: null,
      errorMessage: `${preset.name} JSON output did not match the expected object structure.`,
      rawError: parsedJson,
    };
  }

  const rawUsage = responseJson.usageMetadata || {};
  const promptTokenCount = toNonNegativeInt(rawUsage.promptTokenCount);
  const candidatesTokenCount = toNonNegativeInt(rawUsage.candidatesTokenCount);
  const thoughtsTokenCount = toNonNegativeInt(rawUsage.thoughtsTokenCount);
  const reportedTotal = toNonNegativeInt(rawUsage.totalTokenCount);
  const totalTokenCount =
    reportedTotal > 0 ? reportedTotal : promptTokenCount + candidatesTokenCount + thoughtsTokenCount;

  return {
    ok: true,
    parsedJson,
    usageMetadata: {
      promptTokenCount,
      candidatesTokenCount,
      thoughtsTokenCount,
      totalTokenCount,
    },
  };
}

/**
 * Map a profile's reasoning level to an OpenAI-compatible `reasoning_effort` value.
 *
 * @param {string} reasoningLevel
 * @returns {string | null}
 */
function mapReasoningEffortForOpenAi(reasoningLevel) {
  const level = typeof reasoningLevel === 'string' ? reasoningLevel.trim().toLowerCase() : '';
  if (!level || level === 'default' || level === 'none' || level === 'off') {
    return null;
  }
  if (level === 'xhigh') {
    return 'high';
  }
  if (level === 'low' || level === 'medium' || level === 'high') {
    return level;
  }
  return level;
}

/**
 * Invoke an Anthropic Messages API or Anthropic-compatible gateway (`POST /v1/messages`).
 *
 * @param {{
 *   providerType?: string,
 *   provider?: string,
 *   name?: string,
 *   apiKey: string,
 *   baseUrl?: string,
 *   model: string,
 *   supportsVision?: boolean,
 * }} profile
 * @param {{
 *   systemInstruction?: string,
 *   userPromptText?: string,
 *   images?: Array<{ label?: string, nearbyContext?: string, alt?: string, mimeType?: string, base64: string }>,
 *   responseSchema?: Record<string, unknown> | null,
 * }} payload
 * @param {AbortSignal | null} [signal]
 */
export async function callAnthropicCompatible(profile, payload = {}, signal = null) {
  const providerType = String((profile && (profile.providerType || profile.provider)) || 'anthropic').trim();
  const preset = PROVIDER_PRESETS[providerType] || PROVIDER_PRESETS.anthropic;
  const providerName = (profile && profile.name) || preset.name;

  const apiKey = profile && typeof profile.apiKey === 'string' ? profile.apiKey.trim() : '';
  if (!apiKey) {
    return {
      ok: false,
      httpStatus: 0,
      retryAfterSec: null,
      errorMessage: `${providerName} API key is missing.`,
      rawError: null,
    };
  }

  const model = profile && typeof profile.model === 'string' ? profile.model.trim() : '';
  if (!model) {
    return {
      ok: false,
      httpStatus: 0,
      retryAfterSec: null,
      errorMessage: `No model ID configured for ${providerName}.`,
      rawError: null,
    };
  }

  const rawBaseUrl =
    profile && typeof profile.baseUrl === 'string' && profile.baseUrl.trim()
      ? profile.baseUrl.trim()
      : preset.baseUrl;
  const trimmedBaseUrl = rawBaseUrl.replace(/\/+$/, '');
  if (!trimmedBaseUrl || !/^https?:\/\//i.test(trimmedBaseUrl)) {
    return {
      ok: false,
      httpStatus: 0,
      retryAfterSec: null,
      errorMessage: `A valid HTTP(S) base URL is required for ${providerName}.`,
      rawError: null,
    };
  }

  const endpoint = /\/messages$/i.test(trimmedBaseUrl)
    ? trimmedBaseUrl
    : `${trimmedBaseUrl}/messages`;
  const headers = buildAnthropicHeaders(apiKey, trimmedBaseUrl);

  const systemInstruction = payload && typeof payload.systemInstruction === 'string' ? payload.systemInstruction : '';
  const userPromptText = payload && typeof payload.userPromptText === 'string' ? payload.userPromptText : '';
  const responseSchema = payload ? payload.responseSchema : null;
  const rawImages = payload && Array.isArray(payload.images) ? payload.images : [];
  const allowVision = !profile || profile.supportsVision !== false;
  const validImages = allowVision ? rawImages.filter((img) => img && img.base64) : [];

  const systemPrompt = buildOpenAiSystemPrompt(systemInstruction, responseSchema);

  let userContent;
  if (validImages.length > 0) {
    userContent = [];
    for (let imgIdx = 0; imgIdx < validImages.length; imgIdx++) {
      const img = validImages[imgIdx];
      userContent.push({ type: 'text', text: formatImageMarkerText(img, imgIdx) });
      userContent.push({
        type: 'image',
        source: {
          type: 'base64',
          media_type: img.mimeType || 'image/png',
          data: img.base64,
        },
      });
    }
    userContent.push({ type: 'text', text: String(userPromptText || '') });
  } else {
    userContent = String(userPromptText || '');
  }

  // Strictly minimal Anthropic body: omit temperature, top_p, stop_sequences, tools, tool_choice
  const requestBody = {
    model,
    max_tokens: 4096,
    system: systemPrompt,
    messages: [
      {
        role: 'user',
        content: userContent,
      },
    ],
  };

  const result = await postJsonRequest(endpoint, headers, requestBody, providerName, signal);

  if (!result.ok) {
    return {
      ok: false,
      httpStatus: result.httpStatus,
      retryAfterSec: result.retryAfterSec,
      errorMessage: result.networkError
        ? result.apiMessage
        : formatProviderHttpError(providerName, result.httpStatus, result.apiMessage, model, result.retryAfterSec),
      rawError: result.json || result.rawText,
    };
  }

  const responseJson = result.json;
  if (!responseJson || typeof responseJson !== 'object') {
    return {
      ok: false,
      httpStatus: result.status,
      retryAfterSec: null,
      errorMessage: `${providerName} returned an empty or non-JSON HTTP response.`,
      rawError: result.rawText,
    };
  }

  // Handle gateways that occasionally return HTTP 200 with an embedded `error` object
  if (responseJson.error && !Array.isArray(responseJson.content)) {
    const embeddedStatus = Number.isInteger(Number(responseJson.error.code))
      ? Number(responseJson.error.code)
      : result.status;
    const apiMessage = extractApiErrorMessage(responseJson, result.rawText);
    const retryAfterSec = parseRetryAfterSeconds(result.headers, apiMessage, responseJson, embeddedStatus);
    return {
      ok: false,
      httpStatus: embeddedStatus,
      retryAfterSec,
      errorMessage: formatProviderHttpError(providerName, embeddedStatus, apiMessage, model, retryAfterSec),
      rawError: responseJson,
    };
  }

  const blocks = Array.isArray(responseJson.content) ? responseJson.content : [];
  const rawContent = blocks
    .filter((block) => block && block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('')
    .trim();

  if (!rawContent) {
    const stopReason = responseJson.stop_reason ? responseJson.stop_reason : 'unknown';
    return {
      ok: false,
      httpStatus: result.status,
      retryAfterSec: null,
      errorMessage: `${providerName} returned empty message content (stop_reason: ${stopReason}).`,
      rawError: responseJson,
    };
  }

  let parsedJson;
  try {
    parsedJson = extractJsonFromText(rawContent);
  } catch (err) {
    return {
      ok: false,
      httpStatus: result.status,
      retryAfterSec: null,
      errorMessage: err && err.message ? err.message : `Failed to parse JSON from ${providerName} response.`,
      rawError: rawContent,
    };
  }

  if (!parsedJson || typeof parsedJson !== 'object' || Array.isArray(parsedJson)) {
    return {
      ok: false,
      httpStatus: result.status,
      retryAfterSec: null,
      errorMessage: `${providerName} JSON output did not match the expected object structure.`,
      rawError: parsedJson,
    };
  }

  const rawUsage = responseJson.usage || {};
  const promptTokenCount = toNonNegativeInt(rawUsage.input_tokens);
  const candidatesTokenCount = toNonNegativeInt(rawUsage.output_tokens);
  const thoughtsTokenCount = 0;
  const costTokens = toNonNegativeInt(rawUsage.cost_tokens);
  const reportedTotal = toNonNegativeInt(rawUsage.total_tokens);
  const totalTokenCount =
    reportedTotal > 0 ? reportedTotal : promptTokenCount + candidatesTokenCount;

  return {
    ok: true,
    parsedJson,
    usageMetadata: {
      promptTokenCount,
      candidatesTokenCount,
      thoughtsTokenCount,
      totalTokenCount,
      input_tokens: promptTokenCount,
      output_tokens: candidatesTokenCount,
      ...(costTokens > 0 ? { cost_tokens: costTokens } : {}),
    },
  };
}

/**
 * Invoke an OpenAI-compatible model via `/chat/completions`.
 */
export async function callOpenAICompatible({
  providerType,
  preset,
  baseUrl,
  apiKey,
  model,
  reasoningLevel,
  supportsReasoning,
  systemInstruction,
  userPromptText,
  images,
  responseSchema,
  signal = null,
}) {
  const endpoint = `${baseUrl}/chat/completions`;
  const headers = {
    Authorization: `Bearer ${apiKey}`,
  };

  if (isOpenRouterTarget(providerType, baseUrl)) {
    headers['HTTP-Referer'] = OPENROUTER_REFERER;
    headers['X-Title'] = OPENROUTER_TITLE;
  }

  const systemContent = buildOpenAiSystemPrompt(systemInstruction, responseSchema);

  let userContent;
  const validImages = images.filter((img) => img && img.base64 && img.mimeType);
  if (validImages.length > 0) {
    userContent = [{ type: 'text', text: String(userPromptText || '') }];
    for (let imgIdx = 0; imgIdx < validImages.length; imgIdx++) {
      const img = validImages[imgIdx];
      userContent.push({ type: 'text', text: formatImageMarkerText(img, imgIdx) });
      userContent.push({
        type: 'image_url',
        image_url: {
          url: `data:${img.mimeType};base64,${img.base64}`,
        },
      });
    }
  } else {
    userContent = String(userPromptText || '');
  }

  const messages = [
    { role: 'system', content: systemContent },
    { role: 'user', content: userContent },
  ];

  const mappedEffort = supportsReasoning ? mapReasoningEffortForOpenAi(reasoningLevel) : null;
  const strictMinimal = isStrictMinimalOpenAIGateway(baseUrl);

  const buildMinimalBody = () => ({
    model,
    messages,
    max_tokens: 4096,
  });

  const buildRequestBody = ({ includeResponseFormat, includeReasoningEffort }) => {
    if (strictMinimal) {
      return buildMinimalBody();
    }
    const body = {
      model,
      messages,
    };
    if (includeResponseFormat) {
      body.response_format = { type: 'json_object' };
    }
    if (includeReasoningEffort && mappedEffort) {
      body.reasoning_effort = mappedEffort;
    }
    return body;
  };

  let result = await postJsonRequest(
    endpoint,
    headers,
    strictMinimal
      ? buildMinimalBody()
      : buildRequestBody({
          includeResponseFormat: true,
          includeReasoningEffort: Boolean(mappedEffort),
        }),
    preset.name,
    signal
  );

  // Universal HTTP 400 compatibility fallback: retry ONCE with strictly minimal body
  if (!result.ok && result.httpStatus === 400 && !strictMinimal) {
    const errText = `${result.apiMessage || ''} ${result.rawText || ''}`;
    if (
      /invalid_tool_schema|response_format|json_schema|json_object|json[\s_-]?mode|structured[\s_-]?output|temperature|top_p|stop_sequences|reasoning_effort|\beffort\b|tool|unsupported|not supported|unknown/i.test(
        errText
      )
    ) {
      result = await postJsonRequest(endpoint, headers, buildMinimalBody(), preset.name, signal);
    }
  }

  if (!result.ok) {
    return {
      ok: false,
      httpStatus: result.httpStatus,
      retryAfterSec: result.retryAfterSec,
      errorMessage: result.networkError
        ? result.apiMessage
        : formatProviderHttpError(preset.name, result.httpStatus, result.apiMessage, model, result.retryAfterSec),
      rawError: result.json || result.rawText,
    };
  }

  const responseJson = result.json;
  if (!responseJson || typeof responseJson !== 'object') {
    return {
      ok: false,
      httpStatus: result.status,
      retryAfterSec: null,
      errorMessage: `${preset.name} returned an empty or non-JSON HTTP response.`,
      rawError: result.rawText,
    };
  }

  // Handle providers (e.g. OpenRouter) that occasionally return HTTP 200 with an embedded `error` object
  if (responseJson.error && !Array.isArray(responseJson.choices)) {
    const embeddedStatus = Number.isInteger(Number(responseJson.error.code))
      ? Number(responseJson.error.code)
      : result.status;
    const apiMessage = extractApiErrorMessage(responseJson, result.rawText);
    const retryAfterSec = parseRetryAfterSeconds(result.headers, apiMessage, responseJson, embeddedStatus);
    return {
      ok: false,
      httpStatus: embeddedStatus,
      retryAfterSec,
      errorMessage: formatProviderHttpError(preset.name, embeddedStatus, apiMessage, model, retryAfterSec),
      rawError: responseJson,
    };
  }

  const choices = Array.isArray(responseJson.choices) ? responseJson.choices : [];
  if (choices.length === 0) {
    return {
      ok: false,
      httpStatus: result.status,
      retryAfterSec: null,
      errorMessage: `${preset.name} returned no completion choices.`,
      rawError: responseJson,
    };
  }

  const firstChoice = choices[0];
  const message = firstChoice && firstChoice.message ? firstChoice.message : null;
  let rawContent = '';

  if (message && typeof message.content === 'string') {
    rawContent = message.content;
  } else if (message && Array.isArray(message.content)) {
    rawContent = message.content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part.text === 'string') return part.text;
        return '';
      })
      .join('');
  }

  rawContent = rawContent.trim();
  if (!rawContent) {
    if (message && typeof message.refusal === 'string' && message.refusal.trim()) {
      return {
        ok: false,
        httpStatus: result.status,
        retryAfterSec: null,
        errorMessage: `${preset.name} refused the request: ${message.refusal.trim()}`,
        rawError: responseJson,
      };
    }
    const finishReason = firstChoice && firstChoice.finish_reason ? firstChoice.finish_reason : 'unknown';
    return {
      ok: false,
      httpStatus: result.status,
      retryAfterSec: null,
      errorMessage: `${preset.name} returned empty message content (finish_reason: ${finishReason}).`,
      rawError: responseJson,
    };
  }

  let parsedJson;
  try {
    parsedJson = extractJsonFromText(rawContent);
  } catch (err) {
    return {
      ok: false,
      httpStatus: result.status,
      retryAfterSec: null,
      errorMessage: err && err.message ? err.message : `Failed to parse JSON from ${preset.name} response.`,
      rawError: rawContent,
    };
  }

  if (!parsedJson || typeof parsedJson !== 'object' || Array.isArray(parsedJson)) {
    return {
      ok: false,
      httpStatus: result.status,
      retryAfterSec: null,
      errorMessage: `${preset.name} JSON output did not match the expected object structure.`,
      rawError: parsedJson,
    };
  }

  // Normalize OpenAI usage into Gemini-compatible usageMetadata shape.
  // Supports both prompt_tokens/completion_tokens and input_tokens/output_tokens.
  // `thoughtsTokenCount` is intentionally 0 because OpenAI `completion_tokens` already
  // includes reasoning tokens, avoiding double billing in `pricing.js`.
  const rawUsage = responseJson.usage || {};
  const promptTokenCount =
    toNonNegativeInt(rawUsage.prompt_tokens) || toNonNegativeInt(rawUsage.input_tokens);
  const candidatesTokenCount =
    toNonNegativeInt(rawUsage.completion_tokens) || toNonNegativeInt(rawUsage.output_tokens);
  const thoughtsTokenCount = 0;
  const costTokens = toNonNegativeInt(rawUsage.cost_tokens);
  const reportedTotal = toNonNegativeInt(rawUsage.total_tokens);
  const totalTokenCount = reportedTotal > 0 ? reportedTotal : promptTokenCount + candidatesTokenCount;

  return {
    ok: true,
    parsedJson,
    usageMetadata: {
      promptTokenCount,
      candidatesTokenCount,
      thoughtsTokenCount,
      totalTokenCount,
      input_tokens: promptTokenCount,
      output_tokens: candidatesTokenCount,
      ...(costTokens > 0 ? { cost_tokens: costTokens } : {}),
    },
  };
}

/**
 * Call the configured LLM provider (Google Gemini or OpenAI-compatible) with structured
 * text + optional multimodal image inputs, returning normalized JSON and token usage.
 *
 * @param {{
 *   profile: {
 *     providerType?: string,
 *     provider?: string,
 *     apiKey: string,
 *     baseUrl?: string,
 *     model: string,
 *     reasoningLevel?: string,
 *     supportsReasoning?: boolean,
 *   },
 *   systemInstruction?: string,
 *   userPromptText: string,
 *   images?: Array<{ label?: string, nearbyContext?: string, alt?: string, mimeType: string, base64: string }>,
 *   responseSchema?: Record<string, unknown>,
 * }} params
 * @returns {Promise<
 *   | {
 *       ok: true,
 *       parsedJson: Record<string, any>,
 *       usageMetadata: {
 *         promptTokenCount: number,
 *         candidatesTokenCount: number,
 *         thoughtsTokenCount: number,
 *         totalTokenCount: number,
 *       },
 *     }
 *   | {
 *       ok: false,
 *       httpStatus: number,
 *       retryAfterSec: number | null,
 *       errorMessage: string,
 *       rawError: unknown,
 *     }
 * >}
 */
export async function callProviderModel({
  profile,
  systemInstruction = '',
  userPromptText = '',
  images = [],
  responseSchema = null,
  signal = null,
}) {
  if (!profile || typeof profile !== 'object') {
    return {
      ok: false,
      httpStatus: 0,
      retryAfterSec: null,
      errorMessage: 'Provider profile configuration is missing.',
      rawError: null,
    };
  }

  const providerType = String(profile.providerType || profile.provider || 'gemini').trim();
  const preset = PROVIDER_PRESETS[providerType];
  if (!preset) {
    return {
      ok: false,
      httpStatus: 0,
      retryAfterSec: null,
      errorMessage: `Unsupported provider type: "${providerType}".`,
      rawError: null,
    };
  }

  const apiKey = typeof profile.apiKey === 'string' ? profile.apiKey.trim() : '';
  if (!apiKey) {
    return {
      ok: false,
      httpStatus: 0,
      retryAfterSec: null,
      errorMessage: `${preset.name} API key is missing.`,
      rawError: null,
    };
  }

  const model = typeof profile.model === 'string' ? profile.model.trim() : '';
  if (!model) {
    return {
      ok: false,
      httpStatus: 0,
      retryAfterSec: null,
      errorMessage: `No model ID configured for ${preset.name}.`,
      rawError: null,
    };
  }

  const rawBaseUrl =
    typeof profile.baseUrl === 'string' && profile.baseUrl.trim() ? profile.baseUrl.trim() : preset.baseUrl;
  const baseUrl = normalizeBaseUrl(rawBaseUrl, preset.protocol);
  if (!baseUrl || !/^https?:\/\//i.test(baseUrl)) {
    return {
      ok: false,
      httpStatus: 0,
      retryAfterSec: null,
      errorMessage: `A valid HTTP(S) base URL is required for ${preset.name}.`,
      rawError: null,
    };
  }

  const safeImages = Array.isArray(images) ? images : [];
  const reasoningLevel = typeof profile.reasoningLevel === 'string' ? profile.reasoningLevel.trim() : '';
  const supportsReasoning =
    typeof profile.supportsReasoning === 'boolean' ? profile.supportsReasoning : preset.supportsReasoning;

  if (preset.protocol === 'gemini') {
    return callGeminiAdapter({
      preset,
      baseUrl,
      apiKey,
      model,
      reasoningLevel,
      systemInstruction,
      userPromptText,
      images: safeImages,
      responseSchema,
    });
  }

  if (preset.protocol === 'anthropic') {
    return callAnthropicCompatible(
      {
        ...profile,
        providerType,
        name: profile.name || preset.name,
        apiKey,
        baseUrl: rawBaseUrl,
        model,
      },
      {
        systemInstruction,
        userPromptText,
        images: safeImages,
        responseSchema,
      },
      signal
    );
  }

  return callOpenAICompatible({
    providerType,
    preset,
    baseUrl,
    apiKey,
    model,
    reasoningLevel,
    supportsReasoning,
    systemInstruction,
    userPromptText,
    images: safeImages,
    responseSchema,
    signal,
  });
}
