/**
 * Multi-provider LLM router for QA Form Assistant.
 * Supports Google Gemini REST API, Gemini Web (Browser Session), Anthropic Messages API,
 * and OpenAI-compatible Chat Completions APIs (Mistral, OpenRouter, Groq, NVIDIA NIM,
 * GitHub Models, DeepSeek, or custom endpoints).
 *
 * Pure ES module imported by both `background.js` and `popup.js`.
 */

const MODEL_FETCH_TIMEOUT_MS = 20000;
const COMPLETION_FETCH_TIMEOUT_MS = 120000;
const GEMINI_WEB_SESSION_TTL_MS = 10 * 60 * 1000;
const GEMINI_WEB_SESSION_TIMEOUT_MS = 25000;
const GEMINI_WEB_UPLOAD_TIMEOUT_MS = 30000;
const GEMINI_WEB_DELETE_TIMEOUT_MS = 3000;
const GEMINI_WEB_PUSH_ID = 'feeds/mcudyrk2a4khkz';
const GEMINI_WEB_CLIENT_PCTX = 'CgcSBWjK7pYx';
const GEMINI_WEB_UPLOAD_ENDPOINTS = [
  'https://push.clients6.google.com/upload/',
  'https://content-push.googleapis.com/upload/',
];
const GEMINI_WEB_TEMP_CHAT_JSPB = '[null,null,null,null,null,null,null,null,[4]]';

const OPENROUTER_REFERER = 'https://local.extension';
const OPENROUTER_TITLE = 'QA Form Assistant';

/**
 * Provider configuration presets.
 *
 * @type {Record<string, {
 *   name: string,
 *   protocol: 'gemini' | 'gemini_web' | 'openai' | 'anthropic',
 *   requiresApiKey?: boolean,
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
  gemini_web: {
    name: 'Gemini Web (Browser Session)',
    protocol: 'gemini_web',
    requiresApiKey: false,
    baseUrl: 'https://gemini.google.com',
    defaultModel: 'auto',
    supportsVisionDefault: true,
    supportsReasoning: false,
    presetModels: ['auto', 'fast', 'thinking', 'pro'],
    apiKeyUrl: 'https://gemini.google.com/app',
    apiKeyHint:
      'API-ключ не нужен — используется текущий вход в Google в этом браузере. В поле Account Index можно указать 0, 1, 2 (как /u/0).',
  },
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
 * @param {'gemini' | 'gemini_web' | 'openai' | 'anthropic'} protocol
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
export async function fetchModelsForProvider(providerType, apiKey, customBaseUrl = '', options = {}) {
  const preset = PROVIDER_PRESETS[providerType];
  if (!preset) {
    return { ok: false, error: `Unknown provider type: "${String(providerType || '')}".` };
  }

  if (preset.protocol === 'gemini_web' || preset.requiresApiKey === false) {
    const accountIndex = normalizeGeminiWebAccountIndex(
      options && typeof options === 'object' ? options.accountIndex : undefined,
      customBaseUrl
    );
    return fetchGeminiWebModels(accountIndex, true);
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

// ---------------------------------------------------------------------------
// Gemini Web (Browser Session) Engine
// ---------------------------------------------------------------------------

/**
 * In-memory session token cache keyed by normalized Google account index (0..9).
 * @type {Map<number, {
 *   accountIndex: number,
 *   snlm0e: string,
 *   bl: string,
 *   fSid: string,
 *   email: string,
 *   planTier: 'Free' | 'Plus' | 'Pro' | 'Ultra' | 'Unknown',
 *   models: Array<{ id: string, name: string, subtitle?: string, label: string, isThinking?: boolean }>,
 *   rawProFlag?: boolean,
 *   debugInfo: { source?: string, matchedCount: number },
 *   finalUrl: string,
 *   fetchedAt: number
 * }>}
 */
const geminiWebSessionCache = new Map();

const GEMINI_WEB_HEX_MODEL_RE = /^[0-9a-f]{16}$/;
const GEMINI_WEB_THINKING_RE = /think|reason|pro|carbon|neon|думающ|рассужд|размышл/i;
const GEMINI_WEB_MODEL_KEYWORD_RE =
  /(?:^|[\s\-_/.,(])(?:fast|thinking|think|pro|ultra|flash|deep|helium|neon|carbon|hydrogen|gemini|nano|exp|experimental|reasoning|research|advanced|plus|lite|mini|preview|2\.\d|3\.\d)(?:$|[\s\-_/.,):!])|(?:быстр|думающ|рассужд|размышл|ультра|флеш|глубок|(?:^|[\s\-_/.,(])про(?:$|[\s\-_/.,):!]))/i;
const GEMINI_WEB_UPSELL_CONTEXT_RE =
  /(?:upgrade|upsell|promo|try\b|get\s+(?:google|gemini)|subscribe|subscription\s+offer|start\s+(?:a\s+)?(?:free\s+)?trial|free\s+trial|unlock|switch\s+to|learn\s+more|pricing|per\s+month|\/mo\b|one\.google\.com|обновит|попроб|перейти\s+на|подключ|оформ|бесплатн\S*\s+пробн|узнать\s+больше|тариф|доступно\s+в)/i;
const GEMINI_WEB_AUTO_MODEL = Object.freeze({
  id: 'auto',
  name: 'Auto',
  subtitle: '',
  label: 'Auto (модель по умолчанию)',
  isThinking: false,
});

/**
 * Scan from `openIdx` (must point to `{` or `[`) and return the inclusive closing index
 * while respecting JS/JSON string literals and backslash escapes.
 *
 * @param {string} source
 * @param {number} openIdx
 * @param {boolean} [allowSingleQuotes=false]
 * @returns {number}
 */
function findBalancedBlockEnd(source, openIdx, allowSingleQuotes = false) {
  const openCh = source[openIdx];
  const closeCh = openCh === '{' ? '}' : openCh === '[' ? ']' : '';
  if (!closeCh) {
    return -1;
  }

  let depth = 0;
  let quote = '';
  let escaped = false;

  for (let i = openIdx; i < source.length; i++) {
    const ch = source[i];
    if (quote) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === quote) {
        quote = '';
      }
      continue;
    }

    if (ch === '"' || (allowSingleQuotes && ch === "'")) {
      quote = ch;
      continue;
    }

    if (ch === openCh) {
      depth++;
    } else if (ch === closeCh) {
      depth--;
      if (depth === 0) {
        return i;
      }
    }
  }

  return -1;
}

/**
 * Locate the top-level `data:` property inside an `AF_initDataCallback({ ... })` object string
 * and extract its balanced JSON array/object payload.
 *
 * @param {string} callbackObjText
 * @returns {string}
 */
function extractAfCallbackDataJson(callbackObjText) {
  if (typeof callbackObjText !== 'string' || callbackObjText.length < 4) {
    return '';
  }

  let depth = 0;
  let quote = '';
  let escaped = false;

  for (let i = 0; i < callbackObjText.length; i++) {
    const ch = callbackObjText[i];

    if (quote) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === quote) {
        quote = '';
      }
      continue;
    }

    if (ch === '"' || ch === "'") {
      // Check for quoted top-level key `"data":` or `'data':`
      if (depth === 1) {
        const quotedMatch = callbackObjText.slice(i).match(/^(?:"data"|'data')\s*:/);
        if (quotedMatch) {
          return sliceAfDataValue(callbackObjText, i + quotedMatch[0].length);
        }
      }
      quote = ch;
      continue;
    }

    if (ch === '{' || ch === '[') {
      depth++;
      continue;
    }
    if (ch === '}' || ch === ']') {
      depth--;
      continue;
    }

    // Check for unquoted top-level key `data:`
    if (depth === 1 && ch === 'd') {
      const prevCh = i > 0 ? callbackObjText[i - 1] : '';
      if (!/[A-Za-z0-9_$]/.test(prevCh)) {
        const unquotedMatch = callbackObjText.slice(i).match(/^data\s*:/);
        if (unquotedMatch) {
          return sliceAfDataValue(callbackObjText, i + unquotedMatch[0].length);
        }
      }
    }
  }

  return '';
}

function sliceAfDataValue(callbackObjText, startPos) {
  let pos = startPos;
  while (pos < callbackObjText.length && /\s/.test(callbackObjText[pos])) {
    pos++;
  }

  // Handle `data: function(){return [...]}` form occasionally emitted by Google
  const fnMatch = callbackObjText.slice(pos).match(/^function\s*\(\s*\)\s*\{\s*return\s*/);
  if (fnMatch) {
    pos += fnMatch[0].length;
    while (pos < callbackObjText.length && /\s/.test(callbackObjText[pos])) {
      pos++;
    }
  }

  if (callbackObjText[pos] !== '[' && callbackObjText[pos] !== '{') {
    return '';
  }

  const endIdx = findBalancedBlockEnd(callbackObjText, pos, false);
  if (endIdx === -1) {
    return '';
  }
  return callbackObjText.slice(pos, endIdx + 1);
}

/**
 * Check if a string looks like a clean human-readable model name or short description (2..80 chars).
 *
 * @param {unknown} value
 * @returns {boolean}
 */
function isReadableGeminiModelText(value) {
  if (typeof value !== 'string') {
    return false;
  }
  const s = value.trim();
  if (s.length < 2 || s.length > 80) {
    return false;
  }
  if (/[\r\n{}[\]\\=]/.test(s)) {
    return false;
  }
  if (/(?:https?:\/\/|^\/\/|\bwww\.|\/_\/|\/u\/\d|data:image|@[A-Za-z0-9.-]+)/i.test(s)) {
    return false;
  }
  if (/<[^>]+>/.test(s)) {
    return false;
  }
  if (/^[0-9a-f]{8,}$/i.test(s)) {
    return false;
  }
  if (/^[A-Za-z0-9_.:/-]{24,}$/.test(s)) {
    return false;
  }
  if (/^[a-z]{2}(?:-[A-Z]{2})?$/.test(s)) {
    return false;
  }
  if (/^(?:boq_|ds:\d|AF_|WIZ_|BardChatUi|SNlM0e|FdrFJe|cfb2h|c_[0-9a-f]|r_[0-9a-f]|rc_[0-9a-f])/i.test(s)) {
    return false;
  }
  return /\p{L}/u.test(s);
}

/**
 * Collect distinct readable strings directly inside an array or plain object (and optionally
 * 1 level down inside small string-only wrapper arrays).
 *
 * @param {unknown} container
 * @param {string} excludeHexId
 * @returns {string[]}
 */
function collectNearbyReadableStrings(container, excludeHexId) {
  const out = [];
  const seen = new Set();

  const pushIfValid = (val) => {
    if (typeof val !== 'string') return;
    const trimmed = val.trim();
    if (!trimmed || trimmed === excludeHexId || GEMINI_WEB_HEX_MODEL_RE.test(trimmed)) return;
    if (!isReadableGeminiModelText(trimmed)) return;
    const key = trimmed.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(trimmed);
    }
  };

  if (Array.isArray(container)) {
    for (const item of container) {
      if (typeof item === 'string') {
        pushIfValid(item);
      } else if (Array.isArray(item) && item.length <= 6) {
        for (const sub of item) {
          if (typeof sub === 'string') {
            pushIfValid(sub);
          }
        }
      }
    }
  } else if (container && typeof container === 'object') {
    for (const val of Object.values(container)) {
      if (typeof val === 'string') {
        pushIfValid(val);
      }
    }
  }

  return out;
}

/**
 * Parse all `AF_initDataCallback({...})` blocks in Gemini Web HTML and discover live available
 * models with their internal 16-character lowercase hex IDs.
 *
 * @param {string} html
 * @returns {{
 *   models: Array<{ id: string, name: string, subtitle: string, label: string, isThinking: boolean }>,
 *   debugInfo: { callbackCount: number, matchedCount: number }
 * }}
 */
export function extractGeminiWebModelsFromHtml(html) {
  if (typeof html !== 'string' || !html) {
    return {
      models: [{ ...GEMINI_WEB_AUTO_MODEL }],
      debugInfo: { callbackCount: 0, matchedCount: 0 },
    };
  }

  const parsedTrees = [];
  let callbackCount = 0;
  const marker = 'AF_initDataCallback(';
  let searchPos = 0;

  while (searchPos < html.length) {
    const markerIdx = html.indexOf(marker, searchPos);
    if (markerIdx === -1) {
      break;
    }

    let objStart = markerIdx + marker.length;
    while (objStart < html.length && /\s/.test(html[objStart])) {
      objStart++;
    }

    if (html[objStart] !== '{') {
      searchPos = objStart + 1;
      continue;
    }

    const objEnd = findBalancedBlockEnd(html, objStart, true);
    if (objEnd === -1) {
      searchPos = objStart + 1;
      continue;
    }

    callbackCount++;
    searchPos = objEnd + 1;

    const callbackObjText = html.slice(objStart, objEnd + 1);
    const dataJsonStr = extractAfCallbackDataJson(callbackObjText);
    if (!dataJsonStr) {
      continue;
    }

    try {
      const parsed = JSON.parse(dataJsonStr);
      if (parsed !== null && typeof parsed === 'object') {
        parsedTrees.push(parsed);
      }
    } catch {
      // Ignore malformed AF_initDataCallback data blocks
    }
  }

  /**
   * Raw discovered candidates before deduplication and confidence filtering.
   * @type {Array<{
   *   hexId: string,
   *   title: string,
   *   subtitle: string,
   *   hasKeyword: boolean,
   *   score: number,
   *   groupRef: unknown
   * }>}
   */
  const rawCandidates = [];

  const registerCandidate = (hexId, strings, groupRef) => {
    if (!strings || strings.length === 0) {
      return;
    }

    let titleIdx = strings.findIndex(
      (s) => s.length <= 45 && GEMINI_WEB_MODEL_KEYWORD_RE.test(s)
    );
    if (titleIdx === -1) {
      titleIdx = strings.findIndex((s) => s.length <= 45);
    }
    if (titleIdx === -1) {
      titleIdx = 0;
    }

    const cleanTitle = strings[titleIdx].trim();
    const rest = strings.filter((_, i) => i !== titleIdx);
    const cleanSubtitle = rest.length > 0 ? rest[0].trim() : '';

    const combinedText = `${cleanTitle} ${cleanSubtitle}`.trim();
    const hasKeyword = GEMINI_WEB_MODEL_KEYWORD_RE.test(combinedText);
    const looksLikeUpsellOnly =
      GEMINI_WEB_UPSELL_CONTEXT_RE.test(cleanTitle) && !GEMINI_WEB_MODEL_KEYWORD_RE.test(cleanTitle);
    if (looksLikeUpsellOnly) {
      return;
    }

    let score = 0;
    if (GEMINI_WEB_MODEL_KEYWORD_RE.test(cleanTitle)) score += 12;
    else if (hasKeyword) score += 8;
    if (cleanSubtitle) score += 4;
    if (cleanTitle.length >= 2 && cleanTitle.length <= 36) score += 2;

    rawCandidates.push({
      hexId,
      title: cleanTitle,
      subtitle: cleanSubtitle,
      hasKeyword,
      score,
      groupRef,
    });
  };

  const walkNode = (node, parent, indexInParent, grandParent, depth) => {
    if (!node || typeof node !== 'object' || depth > 28) {
      return;
    }

    if (Array.isArray(node)) {
      const directHexIds = [];
      for (let i = 0; i < node.length; i++) {
        const el = node[i];
        if (typeof el === 'string' && GEMINI_WEB_HEX_MODEL_RE.test(el)) {
          directHexIds.push({ hexId: el, idx: i });
        }
      }

      if (directHexIds.length > 0) {
        let localStrings = collectNearbyReadableStrings(node, '');
        let groupRef = parent || node;

        // If the hex ID sits in a tiny wrapper array like `["<hex>", 1]` with no readable strings,
        // inspect the immediate parent array (provided the parent is reasonably compact) or adjacent siblings.
        if (localStrings.length === 0 && Array.isArray(parent)) {
          if (parent.length <= 24) {
            localStrings = collectNearbyReadableStrings(parent, '');
            groupRef = grandParent || parent;
          } else if (typeof indexInParent === 'number') {
            const neighborSlice = parent.slice(
              Math.max(0, indexInParent - 2),
              Math.min(parent.length, indexInParent + 4)
            );
            localStrings = collectNearbyReadableStrings(neighborSlice, '');
            groupRef = parent;
          }
        }

        if (localStrings.length > 0) {
          for (const { hexId } of directHexIds) {
            const filteredStrings = localStrings.filter((s) => s !== hexId);
            registerCandidate(hexId, filteredStrings, groupRef);
          }
        }
      }

      for (let i = 0; i < node.length; i++) {
        const child = node[i];
        if (child && typeof child === 'object') {
          walkNode(child, node, i, parent, depth + 1);
        }
      }
      return;
    }

    // Plain object descriptor
    const objValues = Object.values(node);
    const directHexIds = objValues.filter(
      (v) => typeof v === 'string' && GEMINI_WEB_HEX_MODEL_RE.test(v)
    );
    if (directHexIds.length > 0) {
      const localStrings = collectNearbyReadableStrings(node, '');
      if (localStrings.length > 0) {
        for (const hexId of directHexIds) {
          registerCandidate(hexId, localStrings, parent || node);
        }
      }
    }

    for (const val of objValues) {
      if (val && typeof val === 'object') {
        walkNode(val, node, -1, parent, depth + 1);
      }
    }
  };

  for (const tree of parsedTrees) {
    walkNode(tree, null, -1, null, 0);
  }

  // Keep high-confidence model groups (any candidate with a model keyword or sharing the same
  // list container as a keyword-matched model); fall back to clean title+subtitle pairs if none match.
  const keywordGroups = new Set(
    rawCandidates.filter((c) => c.hasKeyword && c.groupRef).map((c) => c.groupRef)
  );
  const anyKeywordMatched = rawCandidates.some((c) => c.hasKeyword);

  const selectedCandidates = anyKeywordMatched
    ? rawCandidates.filter((c) => c.hasKeyword || (c.groupRef && keywordGroups.has(c.groupRef)))
    : rawCandidates.filter(
        (c) => c.title.length >= 2 && c.title.length <= 40 && c.subtitle.length >= 4
      );

  // Deduplicate by hexId, keeping the highest-scored descriptor per hexId
  const bestByHex = new Map();
  for (const cand of selectedCandidates) {
    const existing = bestByHex.get(cand.hexId);
    if (
      !existing ||
      cand.score > existing.score ||
      (cand.score === existing.score && cand.subtitle.length > existing.subtitle.length)
    ) {
      bestByHex.set(cand.hexId, cand);
    }
  }

  const discoveredModels = [];
  for (const cand of bestByHex.values()) {
    const cleanTitle = cand.title;
    const cleanSubtitle = cand.subtitle;
    discoveredModels.push({
      id: cand.hexId,
      name: cleanTitle,
      subtitle: cleanSubtitle,
      label: cleanSubtitle ? `${cleanTitle} — ${cleanSubtitle}` : cleanTitle,
      isThinking: GEMINI_WEB_THINKING_RE.test(`${cleanTitle} ${cleanSubtitle}`),
    });
  }

  return {
    models: [{ ...GEMINI_WEB_AUTO_MODEL }, ...discoveredModels],
    debugInfo: {
      callbackCount,
      matchedCount: discoveredModels.length,
    },
  };
}

/**
 * Check whether `phraseRe` appears in HTML outside upsell/promo/marketing contexts.
 *
 * @param {string} html
 * @param {RegExp} phraseRe - Must have the `g` flag.
 * @returns {boolean}
 */
function hasNonPromoTierPhrase(html, phraseRe) {
  if (typeof html !== 'string' || !html) {
    return false;
  }
  phraseRe.lastIndex = 0;
  let match;
  while ((match = phraseRe.exec(html)) !== null) {
    const idx = match.index;
    const before = html.slice(Math.max(0, idx - 75), idx);
    const after = html.slice(idx + match[0].length, Math.min(html.length, idx + match[0].length + 75));
    if (GEMINI_WEB_UPSELL_CONTEXT_RE.test(before) || GEMINI_WEB_UPSELL_CONTEXT_RE.test(after)) {
      continue;
    }
    if (/(?:href=|https?:\/\/|with\s+$|includes?\s+$)/i.test(before)) {
      continue;
    }
    return true;
  }
  return false;
}

/**
 * Detect the signed-in Google account's Gemini subscription tier (`"Ultra"`, `"Pro"`, `"Plus"`, `"Free"`)
 * from `/u/${accountIndex}/app` HTML and discovered live models, prioritizing structured WIZ/AF flags
 * and unlocked models while avoiding false positives from upgrade promo buttons.
 *
 * @param {string} html
 * @param {Array<{ id: string, name: string, subtitle?: string, label?: string, isThinking?: boolean }>} [discoveredModels=[]]
 * @returns {'Free' | 'Plus' | 'Pro' | 'Ultra'}
 */
export function detectGeminiWebPlanTier(html, discoveredModels = []) {
  const src = typeof html === 'string' ? html : '';
  const liveModels = Array.isArray(discoveredModels)
    ? discoveredModels.filter((m) => m && m.id && m.id !== 'auto')
    : [];

  // 1. Structured WIZ_global_data / AF_initDataCallback subscription flags (avoiding upsell strings)
  const structuredUltra =
    /"(?:subscription_?tier|plan_?tier|user_?tier|g1_?tier|tier)"\s*:\s*"(?:ultra|google_ai_ultra|ai_ultra|gemini_ultra)"/i.test(
      src
    ) ||
    /"(?:is_?ultra|has_?ultra|is_?ai_?ultra|isUltraSubscriber)"\s*:\s*true/i.test(src) ||
    hasNonPromoTierPhrase(src, /"(?:GOOGLE_AI_ULTRA|AI_ULTRA|GEMINI_ULTRA|G1_AI_ULTRA)"/g);
  if (structuredUltra) {
    return 'Ultra';
  }

  const structuredPro =
    /"(?:subscription_?tier|plan_?tier|user_?tier|g1_?tier|tier)"\s*:\s*"(?:pro|advanced|ai_premium|google_ai_pro|gemini_advanced)"/i.test(
      src
    ) ||
    /"(?:is_?pro|is_?advanced|has_?advanced|is_?ai_?pro|has_?g1_?ai_?premium|isAdvancedUser)"\s*:\s*true/i.test(
      src
    ) ||
    hasNonPromoTierPhrase(
      src,
      /"(?:GOOGLE_AI_PRO|GOOGLE_ONE_AI_PREMIUM|AI_PREMIUM|GEMINI_ADVANCED_SUBSCRIBER)"/g
    );
  if (structuredPro) {
    return 'Pro';
  }

  const structuredPlus =
    /"(?:subscription_?tier|plan_?tier|user_?tier|g1_?tier|tier)"\s*:\s*"(?:plus|google_ai_plus|ai_plus|gemini_plus)"/i.test(
      src
    ) ||
    /"(?:is_?plus|has_?plus|is_?ai_?plus)"\s*:\s*true/i.test(src) ||
    hasNonPromoTierPhrase(src, /"(?:GOOGLE_AI_PLUS|AI_PLUS|GEMINI_PLUS)"/g);
  if (structuredPlus) {
    return 'Plus';
  }

  // 2. Rendered active tier badge elements (excluding upsell/promo/CTA classes)
  const badgeRe =
    /<[^>]+class="([^"]*(?:pill|badge|tier|plan-label|g1-badge|pro-badge|ultra-badge|plus-badge)[^"]*)"[^>]*>\s*(ULTRA|PRO|PLUS)\s*</gi;
  let badgeMatch;
  while ((badgeMatch = badgeRe.exec(src)) !== null) {
    const cls = badgeMatch[1] || '';
    const text = (badgeMatch[2] || '').toUpperCase();
    if (/upsell|promo|upgrade|cta|banner/i.test(cls)) {
      continue;
    }
    if (text === 'ULTRA') return 'Ultra';
    if (text === 'PRO') return 'Pro';
    if (text === 'PLUS') return 'Plus';
  }

  // 3. Unlocked live models discovered in the account's AF_initDataCallback
  const unlockedModels = liveModels.filter((m) => {
    const combined = `${m.name || ''} ${m.subtitle || ''}`;
    return !GEMINI_WEB_UPSELL_CONTEXT_RE.test(combined);
  });

  if (
    unlockedModels.some((m) =>
      /(?:\bultra\b|\bdeep\s*think\b|ультра)/i.test(`${m.name || ''} ${m.subtitle || ''}`)
    )
  ) {
    return 'Ultra';
  }

  if (
    unlockedModels.some((m) =>
      /(?:(?:^|[\s\-_/])pro(?:$|[\s\-_/])|\badvanced\b|\bcarbon\b|\bneon\b|(?:^|[\s\-_/])про(?:$|[\s\-_/]))/i.test(
        `${m.name || ''}`
      )
    )
  ) {
    return 'Pro';
  }

  // 4. Non-promo rendered tier strings fallback
  if (hasNonPromoTierPhrase(src, /\b(?:Google\s+AI\s+Ultra|Gemini\s+Ultra)\b/gi)) {
    return 'Ultra';
  }
  if (hasNonPromoTierPhrase(src, /\b(?:Google\s+AI\s+Pro|Gemini\s+Advanced)\b/gi)) {
    return 'Pro';
  }
  if (hasNonPromoTierPhrase(src, /\b(?:Google\s+AI\s+Plus|Gemini\s+Plus)\b/gi)) {
    return 'Plus';
  }

  return 'Free';
}

/**
 * Extract the signed-in Google account email from Gemini Web HTML (`WIZ_global_data` or DOM attributes).
 *
 * @param {string} html
 * @returns {string}
 */
function extractGeminiWebEmailFromHtml(html) {
  if (typeof html !== 'string' || !html) {
    return '';
  }

  // Primary: Google WIZ_global_data oPEP7c field
  const primaryMatch = html.match(/"oPEP7c"\s*:\s*"([^"\\]+@[^"\\]+)"/);
  if (primaryMatch && primaryMatch[1]) {
    return primaryMatch[1].trim();
  }

  // Fallback 1: any email literal inside WIZ_global_data block
  const wizBlockMatch = html.match(/WIZ_global_data\s*=\s*\{[\s\S]*?\};/);
  if (wizBlockMatch && wizBlockMatch[0]) {
    const wizEmailMatch = wizBlockMatch[0].match(
      /"([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})"/
    );
    if (wizEmailMatch && wizEmailMatch[1]) {
      return wizEmailMatch[1].trim();
    }
  }

  // Fallback 2: data-email attribute
  const dataEmailMatch = html.match(/data-email="([^"]+@[^"]+)"/i);
  if (dataEmailMatch && dataEmailMatch[1]) {
    return dataEmailMatch[1].trim();
  }

  // Fallback 3: aria-label containing an email address
  const ariaEmailMatch = html.match(
    /aria-label="[^"]*?([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})"/i
  );
  if (ariaEmailMatch && ariaEmailMatch[1]) {
    return ariaEmailMatch[1].trim();
  }

  return '';
}

/**
 * Normalize a Google account index into integer range `0..9` (default `0`),
 * with optional fallback parsing of `/u/N` from `baseUrl`.
 *
 * @param {unknown} rawAccountIndex
 * @param {string} [baseUrl]
 * @returns {number}
 */
export function normalizeGeminiWebAccountIndex(rawAccountIndex, baseUrl = '') {
  if (
    rawAccountIndex !== undefined &&
    rawAccountIndex !== null &&
    rawAccountIndex !== '' &&
    typeof rawAccountIndex !== 'boolean'
  ) {
    const parsed = Number(rawAccountIndex);
    if (Number.isFinite(parsed)) {
      return Math.min(9, Math.max(0, Math.floor(parsed)));
    }
  }
  if (typeof baseUrl === 'string' && baseUrl.trim()) {
    const match = baseUrl.match(/\/u\/(\d)(?:\/|$|\?|#)/i);
    if (match) {
      return Math.min(9, Math.max(0, Number(match[1])));
    }
  }
  return 0;
}

/**
 * Clear cached Gemini Web session tokens for one account index (or all accounts if omitted).
 *
 * @param {number | string | null} [accountIndex]
 */
export function clearGeminiWebSessionCache(accountIndex = null) {
  if (accountIndex === null || accountIndex === undefined) {
    geminiWebSessionCache.clear();
    return;
  }
  const idx = normalizeGeminiWebAccountIndex(accountIndex);
  geminiWebSessionCache.delete(idx);
}

function buildGeminiWebNoSessionError(accountIndex) {
  const err = new Error(
    `Нет активной сессии gemini.google.com (/u/${accountIndex}). Откройте gemini.google.com в браузере, войдите в Google-аккаунт (при необходимости включите VPN) и повторите — либо добавьте свой API-ключ в настройках ⚙.`
  );
  err.httpStatus = 401;
  err.isSessionError = true;
  return err;
}

/**
 * Fetch real Gemini Web account configuration (subscription tier and available models)
 * directly from Google's `otAQ7b` batchexecute RPC.
 *
 * @param {number | string} accountIndex
 * @param {{ snlm0e: string, bl?: string, fSid?: string }} session
 * @param {AbortSignal | null} [signal=null]
 * @returns {Promise<{
 *   planTier: 'Free' | 'Pro' | 'Ultra',
 *   models: Array<{ id: string, name: string, subtitle: string, label: string, isThinking: boolean }>,
 *   rawProFlag: boolean,
 * }>}
 */
export async function fetchGeminiWebAccountConfig(accountIndex, session, signal = null) {
  const idx = normalizeGeminiWebAccountIndex(accountIndex);
  if (!session || typeof session.snlm0e !== 'string' || !session.snlm0e.trim()) {
    throw new Error('Missing Gemini Web session token (SNlM0e).');
  }

  const bl = typeof session.bl === 'string' ? session.bl : '';
  const fSid = typeof session.fSid === 'string' ? session.fSid : '';
  const url = `https://gemini.google.com/u/${idx}/_/BardChatUi/data/batchexecute?rpcids=otAQ7b&bl=${encodeURIComponent(bl)}&f.sid=${encodeURIComponent(fSid)}&hl=ru&rt=c`;
  const body = `f.req=${encodeURIComponent(
    JSON.stringify([[['otAQ7b', '[]', null, 'generic']]])
  )}&at=${encodeURIComponent(session.snlm0e)}`;

  const resp = await fetchWithTimeout(
    url,
    {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
        'X-Same-Domain': '1',
      },
      body,
    },
    GEMINI_WEB_SESSION_TIMEOUT_MS,
    signal
  );

  if (!resp.ok) {
    throw new Error(`otAQ7b RPC failed (HTTP ${resp.status})`);
  }

  const rawText = await resp.text();
  const stripped = String(rawText || '').replace(/^\)\]\}'\s*/, '');
  const lines = stripped.split(/\r?\n/);

  let data = null;
  let fallbackData = null;

  const inspectChunk = (chunk) => {
    if (!Array.isArray(chunk)) {
      return;
    }
    for (const envelope of chunk) {
      if (!Array.isArray(envelope) || envelope[0] !== 'wrb.fr') {
        continue;
      }
      if (typeof envelope[2] !== 'string' || !envelope[2].trim()) {
        continue;
      }
      const parsedPayload = safeJsonParse(envelope[2]);
      if (!Array.isArray(parsedPayload)) {
        continue;
      }
      if (envelope[1] === 'otAQ7b') {
        data = parsedPayload;
        return;
      }
      if (!fallbackData) {
        fallbackData = parsedPayload;
      }
    }
  };

  let pendingBuffer = '';
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || /^\d+$/.test(line)) {
      continue;
    }

    if (pendingBuffer) {
      pendingBuffer += `\n${line}`;
      const parsedPending = safeJsonParse(pendingBuffer);
      if (parsedPending !== null) {
        inspectChunk(parsedPending);
        pendingBuffer = '';
      }
      continue;
    }

    if (line.startsWith('[')) {
      const parsedLine = safeJsonParse(line);
      if (parsedLine !== null) {
        inspectChunk(parsedLine);
      } else {
        pendingBuffer = line;
      }
    }
  }

  if (pendingBuffer) {
    const parsedFinal = safeJsonParse(pendingBuffer);
    if (parsedFinal !== null) {
      inspectChunk(parsedFinal);
    }
  }

  if (!data && fallbackData) {
    data = fallbackData;
  }

  if (!Array.isArray(data)) {
    throw new Error('otAQ7b RPC response did not contain a valid wrb.fr payload.');
  }

  const rawModels = Array.isArray(data[15]) ? data[15] : [];
  const models = [];
  const seenIds = new Set();

  for (const m of rawModels) {
    if (!Array.isArray(m) || typeof m[0] !== 'string' || !GEMINI_WEB_HEX_MODEL_RE.test(m[0])) {
      continue;
    }
    const id = m[0];
    if (seenIds.has(id)) {
      continue;
    }
    seenIds.add(id);

    const name = String(m[1] || m[0]).trim();
    const subtitle = String(m[2] || '').trim();
    const label =
      subtitle && subtitle.toLowerCase() !== name.toLowerCase()
        ? `${name} — ${subtitle}`
        : name;
    const isThinking = /neon|carbon|pro|think|reason|думающ|рассужд/i.test(
      `${name} ${subtitle}`
    );

    models.push({
      id,
      name,
      subtitle,
      label,
      isThinking,
    });
  }

  const rawProFlag = data[6] === true;
  let planTier = 'Free';
  if (models.some((m) => /ultra|carbon/i.test(m.name))) {
    planTier = 'Ultra';
  } else if (rawProFlag) {
    planTier = 'Pro';
  } else if (models.length > 1) {
    planTier = 'Pro';
  } else {
    planTier = 'Free';
  }

  return {
    planTier,
    models,
    rawProFlag: Boolean(data[6]),
  };
}

/**
 * Bootstrap and cache Gemini Web session tokens (`snlm0e`, `bl`, `fSid`, `email`, `finalUrl`)
 * and live `otAQ7b` account metadata (`planTier`, `models`) for `/u/${accountIndex}`
 * using the user's already logged-in browser cookies (`credentials: 'include'`).
 *
 * @param {number | string} [accountIndex=0]
 * @param {boolean} [forceRefresh=false]
 * @param {AbortSignal | null} [signal=null]
 * @returns {Promise<{ accountIndex: number, snlm0e: string, bl: string, fSid: string, email: string, planTier: string, models: Array<any>, rawProFlag: boolean, finalUrl: string, fetchedAt: number }>}
 */
export async function getGeminiWebSession(accountIndex = 0, forceRefresh = false, signal = null) {
  const idx = normalizeGeminiWebAccountIndex(accountIndex);
  const now = Date.now();

  if (!forceRefresh) {
    const cached = geminiWebSessionCache.get(idx);
    if (cached && cached.snlm0e && now - cached.fetchedAt < GEMINI_WEB_SESSION_TTL_MS) {
      return cached;
    }
  }

  const appUrl = `https://gemini.google.com/u/${idx}/app`;
  let response;
  try {
    response = await fetchWithTimeout(
      appUrl,
      {
        method: 'GET',
        credentials: 'include',
        redirect: 'follow',
      },
      GEMINI_WEB_SESSION_TIMEOUT_MS,
      signal
    );
  } catch (err) {
    const isTimeout = Boolean(err && err.name === 'AbortError' && err.isTimeout);
    const reason = isTimeout
      ? 'Request timed out while loading gemini.google.com'
      : err && err.message
        ? err.message
        : 'Unable to reach gemini.google.com';
    const netErr = new Error(
      `Не удалось подключиться к gemini.google.com (аккаунт /u/${idx}): ${reason}`
    );
    netErr.httpStatus = 0;
    throw netErr;
  }

  const html = await response.text();
  const snlm0eMatch = html.match(/"SNlM0e"\s*:\s*"([^"]+)"/);
  const blMatch = html.match(/"cfb2h"\s*:\s*"([^"]+)"/);
  const fSidMatch = html.match(/"FdrFJe"\s*:\s*"([^"]+)"/);

  const snlm0e = snlm0eMatch && snlm0eMatch[1] ? snlm0eMatch[1].trim() : '';
  const bl = blMatch && blMatch[1] ? blMatch[1].trim() : '';
  const fSid = fSidMatch && fSidMatch[1] ? fSidMatch[1].trim() : '';
  const email = extractGeminiWebEmailFromHtml(html);
  const finalUrl = typeof response.url === 'string' && response.url ? response.url : appUrl;

  if (!snlm0e) {
    geminiWebSessionCache.delete(idx);
    throw buildGeminiWebNoSessionError(idx);
  }

  const baseSession = {
    accountIndex: idx,
    snlm0e,
    bl,
    fSid,
    email,
    finalUrl,
  };

  let planTier = 'Unknown';
  let models = [{ ...GEMINI_WEB_AUTO_MODEL }];
  let rawProFlag = false;
  let configSource = 'fallback';

  try {
    const config = await fetchGeminiWebAccountConfig(idx, baseSession, signal);
    planTier = config.planTier || 'Free';
    models =
      Array.isArray(config.models) && config.models.length > 0
        ? config.models
        : [{ ...GEMINI_WEB_AUTO_MODEL }];
    rawProFlag = Boolean(config.rawProFlag);
    configSource = 'otAQ7b';
  } catch (err) {
    console.warn(
      `[YaKlass QA] Gemini Web otAQ7b config fetch failed for /u/${idx} (using fallback):`,
      err && err.message ? err.message : err
    );
  }

  const matchedCount = models.filter((m) => m && GEMINI_WEB_HEX_MODEL_RE.test(String(m.id || ''))).length;
  const session = {
    ...baseSession,
    planTier,
    models,
    rawProFlag,
    debugInfo: { source: configSource, matchedCount },
    fetchedAt: Date.now(),
  };
  geminiWebSessionCache.set(idx, session);
  return session;
}

/**
 * Fetch live available models and subscription tier from the logged-in Gemini Web account via `otAQ7b`.
 *
 * @param {number | string} [accountIndex=0]
 * @param {boolean} [forceRefresh=true]
 * @returns {Promise<
 *   | {
 *       ok: true,
 *       accountIndex: number,
 *       models: Array<{ id: string, name: string, subtitle: string, label: string, isThinking: boolean }>,
 *       planTier: 'Free' | 'Plus' | 'Pro' | 'Ultra' | 'Unknown',
 *       email: string,
 *       rawProFlag: boolean,
 *       debugInfo: { source?: string, matchedCount: number },
 *     }
 *   | { ok: false, error: string }
 * >}
 */
export async function fetchGeminiWebModels(accountIndex = 0, forceRefresh = true) {
  const idx = normalizeGeminiWebAccountIndex(accountIndex);
  try {
    const session = await getGeminiWebSession(idx, forceRefresh);
    const models =
      Array.isArray(session.models) && session.models.length > 0
        ? session.models
        : [{ ...GEMINI_WEB_AUTO_MODEL }];
    const matchedCount = models.filter((m) => m && GEMINI_WEB_HEX_MODEL_RE.test(String(m.id || ''))).length;
    return {
      ok: true,
      accountIndex: session.accountIndex,
      models,
      planTier: session.planTier || 'Unknown',
      email: session.email || '',
      rawProFlag: Boolean(session.rawProFlag),
      debugInfo: session.debugInfo || { source: 'otAQ7b', matchedCount },
    };
  } catch (err) {
    return {
      ok: false,
      error:
        err && err.message
          ? err.message
          : buildGeminiWebNoSessionError(idx).message,
    };
  }
}

/**
 * Scan logged-in Google/Gemini account slots (`/u/0` .. `/u/${maxSlots - 1}`) using browser cookies
 * and warm the in-memory session cache for every valid account found.
 *
 * @param {number} [maxSlots=8]
 * @returns {Promise<{ ok: true, accounts: Array<{ accountIndex: number, email: string, ready: boolean }> } | { ok: false, error: string, accounts: Array<never> }>}
 */
export async function listGeminiWebAccounts(maxSlots = 8) {
  const parsedSlots = Number(maxSlots);
  const slots = Number.isFinite(parsedSlots) ? Math.min(10, Math.max(1, Math.floor(parsedSlots))) : 8;

  const accounts = [];
  const seenEmails = new Set();

  for (let index = 0; index < slots; index++) {
    const appUrl = `https://gemini.google.com/u/${index}/app`;
    let response;
    try {
      response = await fetchWithTimeout(
        appUrl,
        {
          method: 'GET',
          credentials: 'include',
          redirect: 'follow',
        },
        GEMINI_WEB_SESSION_TIMEOUT_MS
      );
    } catch (err) {
      if (index === 0) {
        const isTimeout = Boolean(err && err.name === 'AbortError' && err.isTimeout);
        const reason = isTimeout
          ? 'Превышено время ожидания ответа от gemini.google.com'
          : err && err.message
            ? err.message
            : 'Не удалось подключиться к gemini.google.com';
        return {
          ok: false,
          error: `Не удалось просканировать аккаунты Google: ${reason}`,
          accounts: [],
        };
      }
      break;
    }

    const html = await response.text();
    const snlm0eMatch = html.match(/"SNlM0e"\s*:\s*"([^"]+)"/);
    const blMatch = html.match(/"cfb2h"\s*:\s*"([^"]+)"/);
    const fSidMatch = html.match(/"FdrFJe"\s*:\s*"([^"]+)"/);

    const snlm0e = snlm0eMatch && snlm0eMatch[1] ? snlm0eMatch[1].trim() : '';
    const bl = blMatch && blMatch[1] ? blMatch[1].trim() : '';
    const fSid = fSidMatch && fSidMatch[1] ? fSidMatch[1].trim() : '';
    const email = extractGeminiWebEmailFromHtml(html);
    const finalUrl = typeof response.url === 'string' && response.url ? response.url : appUrl;
    const finalIdxMatch = finalUrl.match(/\/u\/(\d+)\//);
    const finalIndex = finalIdxMatch ? Number(finalIdxMatch[1]) : null;

    if (!snlm0e) {
      if (index === 0) {
        return {
          ok: false,
          error:
            'Нет активной сессии gemini.google.com. Откройте gemini.google.com в браузере, войдите в Google-аккаунт и повторите.',
          accounts: [],
        };
      }
      break;
    }

    if (finalIndex !== null && Number(finalIndex) !== index) {
      break;
    }

    const normalizedEmail = email.toLowerCase();
    if (normalizedEmail && seenEmails.has(normalizedEmail)) {
      break;
    }
    if (normalizedEmail) {
      seenEmails.add(normalizedEmail);
    }

    const baseSession = {
      accountIndex: index,
      snlm0e,
      bl,
      fSid,
      email,
      finalUrl,
    };

    let planTier = 'Unknown';
    let models = [{ ...GEMINI_WEB_AUTO_MODEL }];
    let rawProFlag = false;
    let configSource = 'fallback';

    try {
      const config = await fetchGeminiWebAccountConfig(index, baseSession);
      planTier = config.planTier || 'Free';
      models =
        Array.isArray(config.models) && config.models.length > 0
          ? config.models
          : [{ ...GEMINI_WEB_AUTO_MODEL }];
      rawProFlag = Boolean(config.rawProFlag);
      configSource = 'otAQ7b';
    } catch (err) {
      console.warn(
        `[YaKlass QA] Gemini Web otAQ7b config fetch failed during scan for /u/${index}:`,
        err && err.message ? err.message : err
      );
    }

    const matchedCount = models.filter((m) => m && GEMINI_WEB_HEX_MODEL_RE.test(String(m.id || ''))).length;
    const debugInfo = { source: configSource, matchedCount };

    geminiWebSessionCache.set(index, {
      ...baseSession,
      planTier,
      models,
      rawProFlag,
      debugInfo,
      fetchedAt: Date.now(),
    });

    accounts.push({
      accountIndex: index,
      email: email || `Account /u/${index}`,
      planTier,
      modelsCount: matchedCount,
      models,
      rawProFlag,
      debugInfo,
      ready: true,
    });
  }

  return { ok: true, accounts };
}

/**
 * Decode a base64 payload (raw or data URL) into a Uint8Array for binary upload.
 *
 * @param {string} base64
 * @returns {Uint8Array}
 */
function decodeBase64ToUint8Array(base64) {
  const clean = String(base64 || '')
    .replace(/^data:[^;]+;base64,/i, '')
    .replace(/\s+/g, '');
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function inferImageFilename(img, index, mimeType) {
  const extMap = {
    'image/jpeg': 'jpg',
    'image/jpg': 'jpg',
    'image/png': 'png',
    'image/webp': 'webp',
    'image/gif': 'gif',
    'image/heic': 'heic',
    'image/heif': 'heif',
  };
  const ext = extMap[String(mimeType || '').toLowerCase()] || 'png';
  const rawLabel =
    img && typeof img.label === 'string' && img.label.trim()
      ? img.label.trim()
      : `image_${index}`;
  const safeBase = rawLabel.replace(/[^0-9A-Za-z._-]+/g, '_').replace(/^_+|_+$/g, '') || `image_${index}`;
  return /\.[a-z0-9]{2,5}$/i.test(safeBase) ? safeBase : `${safeBase}.${ext}`;
}

/**
 * Upload a single base64 image to Google's resumable upload endpoint for Gemini Web vision.
 *
 * @param {{ label?: string, mimeType?: string, base64: string }} img
 * @param {number} [accountIndex=0]
 * @param {AbortSignal | null} [signal=null]
 * @param {number} [index=0]
 * @returns {Promise<{ fileId: string, filename: string, mimeType: string }>}
 */
export async function uploadGeminiWebImage(img, accountIndex = 0, signal = null, index = 0) {
  if (!img || typeof img.base64 !== 'string' || !img.base64.trim()) {
    throw new Error('Image base64 data is missing.');
  }

  const idx = Number.isInteger(accountIndex) ? accountIndex : 0;
  const mimeType =
    typeof img.mimeType === 'string' && img.mimeType.trim() ? img.mimeType.trim() : 'image/png';
  const filename = inferImageFilename(img, index, mimeType);
  const bytes = decodeBase64ToUint8Array(img.base64);
  if (bytes.byteLength === 0) {
    throw new Error(`Decoded image "${filename}" is empty.`);
  }

  let lastError = 'Image upload failed.';
  let uploadHostUsed = '';
  let uploadUrl = '';

  // Step 1: Start Google resumable upload session (scoped to authuser=${idx}).
  // Fallback to content-push.googleapis.com only if push.clients6.google.com fails at Step 1.
  for (const uploadHost of GEMINI_WEB_UPLOAD_ENDPOINTS) {
    const startUrl = `${uploadHost}?authuser=${idx}`;
    try {
      const startResp = await fetchWithTimeout(
        startUrl,
        {
          method: 'POST',
          credentials: 'include',
          headers: {
            'Push-ID': GEMINI_WEB_PUSH_ID,
            'X-Tenant-Id': 'bard-storage',
            'X-Client-Pctx': GEMINI_WEB_CLIENT_PCTX,
            'X-Goog-Upload-Protocol': 'resumable',
            'X-Goog-Upload-Command': 'start',
            'X-Goog-Upload-Header-Content-Length': String(bytes.byteLength),
            'X-Goog-Upload-Header-Content-Type': mimeType,
            'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
          },
          body: `File name: ${filename}`,
        },
        GEMINI_WEB_UPLOAD_TIMEOUT_MS,
        signal
      );

      const candidateUrl =
        startResp.headers && typeof startResp.headers.get === 'function'
          ? startResp.headers.get('x-goog-upload-url') || startResp.headers.get('X-Goog-Upload-URL')
          : '';

      if (!startResp.ok || !candidateUrl) {
        lastError = `Upload start failed at ${startUrl} (HTTP ${startResp.status}${
          candidateUrl ? '' : ', missing X-Goog-Upload-URL'
        })`;
        continue;
      }

      uploadHostUsed = startUrl;
      uploadUrl = candidateUrl;
      break;
    } catch (err) {
      if (err && err.name === 'AbortError' && !err.isTimeout) {
        throw err;
      }
      lastError = err && err.message ? err.message : `Upload start error at ${startUrl}`;
    }
  }

  if (!uploadUrl) {
    throw new Error(lastError);
  }

  // Step 2: Upload binary Blob and finalize at the returned X-Goog-Upload-URL
  const finalizeResp = await fetchWithTimeout(
    uploadUrl,
    {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Push-ID': GEMINI_WEB_PUSH_ID,
        'X-Tenant-Id': 'bard-storage',
        'X-Client-Pctx': GEMINI_WEB_CLIENT_PCTX,
        'X-Goog-Upload-Command': 'upload, finalize',
        'X-Goog-Upload-Offset': '0',
      },
      body: new Blob([bytes], { type: mimeType }),
    },
    GEMINI_WEB_UPLOAD_TIMEOUT_MS,
    signal
  );

  const finalizeText = (await finalizeResp.text()).trim();
  if (!finalizeResp.ok) {
    throw new Error(
      `Upload finalize failed at ${uploadHostUsed} (HTTP ${finalizeResp.status}): ${finalizeText.slice(0, 160)}`
    );
  }

  const contribMatch = finalizeText.match(/\/contrib_service\/[^\s"'\\<>]+/);
  const fileId = contribMatch ? contribMatch[0] : '';

  if (!fileId) {
    throw new Error(
      `Upload finalize returned unexpected path from ${uploadHostUsed}: ${finalizeText.slice(0, 160)}`
    );
  }

  return { fileId, filename, mimeType };
}

function buildGeminiWebEndpointUrl(accountIndex, endpointPath, session, reqId, extraParams = {}) {
  const params = [];
  for (const [key, val] of Object.entries(extraParams)) {
    if (val !== undefined && val !== null && String(val) !== '') {
      params.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(val))}`);
    }
  }
  if (session && session.bl) {
    params.push(`bl=${encodeURIComponent(session.bl)}`);
  }
  if (session && session.fSid) {
    params.push(`f.sid=${encodeURIComponent(session.fSid)}`);
  }
  params.push('hl=ru');
  params.push(`_reqid=${encodeURIComponent(String(reqId))}`);
  params.push('rt=c');
  return `https://gemini.google.com/u/${accountIndex}/_/BardChatUi/data/${endpointPath}?${params.join('&')}`;
}

function extractFirstNumericErrorCode(node) {
  if (typeof node === 'number' && Number.isFinite(node)) {
    return node;
  }
  if (Array.isArray(node)) {
    for (const item of node) {
      const found = extractFirstNumericErrorCode(item);
      if (found !== null) {
        return found;
      }
    }
  }
  return null;
}

/**
 * Parse Google Gemini Web `StreamGenerate` `rt=c` response text into the most complete
 * candidate response text, extracted `chatId` (`c_...`), and any `wrb.fr` error code.
 *
 * @param {string} rawText
 * @returns {{ text: string, chatId: string, wrbErrorCode: number | null, hadWrbEnvelope: boolean, looksLikeHtml: boolean }}
 */
export function parseGeminiWebStreamResponse(rawText) {
  const source = String(rawText || '');
  const looksLikeHtml = /^\s*(?:<!doctype\s+html|<html\b)/i.test(source);
  const stripped = source.replace(/^\)\]\}'\s*/, '');
  const lines = stripped.split(/\r?\n/);

  let bestText = '';
  let chatId = '';
  let wrbErrorCode = null;
  let hadWrbEnvelope = false;

  const processChunk = (chunk) => {
    if (!Array.isArray(chunk)) {
      return;
    }
    for (const envelope of chunk) {
      if (!Array.isArray(envelope) || envelope[0] !== 'wrb.fr') {
        continue;
      }
      hadWrbEnvelope = true;

      if (envelope[2] === null && envelope[5] !== undefined && envelope[5] !== null) {
        const code = extractFirstNumericErrorCode(envelope[5]);
        if (code !== null) {
          wrbErrorCode = code;
        }
      }

      if (typeof envelope[2] !== 'string' || !envelope[2].trim()) {
        continue;
      }

      const innerParsed = safeJsonParse(envelope[2]);
      if (!Array.isArray(innerParsed)) {
        continue;
      }

      const cidCandidate = Array.isArray(innerParsed[1]) ? innerParsed[1][0] : null;
      if (typeof cidCandidate === 'string' && cidCandidate.startsWith('c_')) {
        chatId = cidCandidate;
      }

      const candidates = Array.isArray(innerParsed[4]) ? innerParsed[4] : null;
      if (!candidates || candidates.length === 0) {
        continue;
      }

      for (const cand of candidates) {
        if (!Array.isArray(cand)) {
          continue;
        }
        let candText = '';
        if (Array.isArray(cand[1])) {
          candText = cand[1].filter((part) => typeof part === 'string').join('');
        } else if (typeof cand[1] === 'string') {
          candText = cand[1];
        }
        if (candText && candText.trim()) {
          // StreamGenerate sends progressively complete snapshots; keep the LAST non-empty snapshot.
          bestText = candText;
          break;
        }
      }
    }
  };

  let pendingBuffer = '';
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || /^\d+$/.test(line)) {
      continue;
    }

    if (pendingBuffer) {
      pendingBuffer += `\n${line}`;
      const parsedPending = safeJsonParse(pendingBuffer);
      if (parsedPending !== null) {
        processChunk(parsedPending);
        pendingBuffer = '';
      }
      continue;
    }

    if (line.startsWith('[')) {
      const parsedLine = safeJsonParse(line);
      if (parsedLine !== null) {
        processChunk(parsedLine);
      } else {
        pendingBuffer = line;
      }
    }
  }

  if (pendingBuffer) {
    const parsedFinal = safeJsonParse(pendingBuffer);
    if (parsedFinal !== null) {
      processChunk(parsedFinal);
    }
  }

  return {
    text: bestText,
    chatId,
    wrbErrorCode,
    hadWrbEnvelope,
    looksLikeHtml,
  };
}

/**
 * Belt-and-suspenders deletion of a Gemini Web chat via `batchexecute` (`rpcids=GzXR5e`).
 * Always wrapped in try/catch with a short 3s timeout so it NEVER breaks a solved task.
 *
 * @param {number | string} accountIndex
 * @param {{ snlm0e: string, bl?: string, fSid?: string }} session
 * @param {string} chatId
 * @returns {Promise<{ ok: boolean, status?: number, error?: string }>}
 */
export async function deleteGeminiWebChat(accountIndex, session, chatId) {
  if (
    typeof chatId !== 'string' ||
    !chatId.startsWith('c_') ||
    !session ||
    typeof session.snlm0e !== 'string' ||
    !session.snlm0e
  ) {
    return { ok: false, error: 'Missing valid chatId or session token' };
  }

  const idx = normalizeGeminiWebAccountIndex(accountIndex);
  const reqId2 = 200000 + Math.floor(Math.random() * 799999);
  const url = buildGeminiWebEndpointUrl(idx, 'batchexecute', session, reqId2, {
    rpcids: 'GzXR5e',
    'source-path': '/app',
  });
  const body = `f.req=${encodeURIComponent(
    JSON.stringify([[['GzXR5e', JSON.stringify([chatId]), null, 'generic']]])
  )}&at=${encodeURIComponent(session.snlm0e)}`;

  try {
    const resp = await fetchWithTimeout(
      url,
      {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
          'X-Same-Domain': '1',
        },
        body,
      },
      GEMINI_WEB_DELETE_TIMEOUT_MS
    );
    return { ok: Boolean(resp && resp.ok), status: resp ? resp.status : 0 };
  } catch (err) {
    return {
      ok: false,
      error: err && err.message ? err.message : 'Chat cleanup request failed',
    };
  }
}

/**
 * Invoke Gemini Web via `StreamGenerate` using the user's logged-in browser session,
 * with native Temporary Chat mode (`inner[45] = 1`) and belt-and-suspenders `GzXR5e` cleanup.
 *
 * @param {{
 *   name?: string,
 *   providerType?: string,
 *   baseUrl?: string,
 *   model?: string,
 *   accountIndex?: number | string,
 *   autoDeleteChat?: boolean,
 *   supportsVision?: boolean,
 * }} profile
 * @param {{
 *   systemInstruction?: string,
 *   userPromptText?: string,
 *   images?: Array<{ label?: string, nearbyContext?: string, alt?: string, mimeType?: string, base64: string }>,
 *   responseSchema?: Record<string, unknown> | null,
 * }} payload
 * @param {AbortSignal | null} [signal=null]
 */
export async function callGeminiWeb(profile = {}, payload = {}, signal = null) {
  const preset = PROVIDER_PRESETS.gemini_web;
  const providerName = (profile && profile.name) || preset.name;
  const accountIndex = normalizeGeminiWebAccountIndex(
    profile ? profile.accountIndex : undefined,
    profile ? profile.baseUrl : ''
  );
  const temporaryMode = !profile || profile.autoDeleteChat !== false;
  const allowVision = !profile || profile.supportsVision !== false;

  const systemInstruction =
    payload && typeof payload.systemInstruction === 'string' ? payload.systemInstruction : '';
  const userPromptText =
    payload && typeof payload.userPromptText === 'string' ? payload.userPromptText : '';
  const responseSchema = payload ? payload.responseSchema : null;
  const rawImages = payload && Array.isArray(payload.images) ? payload.images : [];
  const validImages = allowVision ? rawImages.filter((img) => img && img.base64) : [];

  // 1. Bootstrap or reuse cached browser session
  let session;
  try {
    session = await getGeminiWebSession(accountIndex, false, signal);
  } catch (err) {
    return {
      ok: false,
      httpStatus: Number(err && err.httpStatus) || 0,
      retryAfterSec: null,
      errorMessage:
        err && err.message
          ? err.message
          : buildGeminiWebNoSessionError(accountIndex).message,
      rawError: err instanceof Error ? err.message : String(err),
    };
  }

  // 2. Upload vision images (if any); log warning and continue if any individual upload fails
  const uploadedItems = [];
  const uploadedImageNotes = [];
  for (let i = 0; i < validImages.length; i++) {
    const img = validImages[i];
    try {
      const uploaded = await uploadGeminiWebImage(img, accountIndex, signal, i);
      uploadedItems.push(uploaded);
      uploadedImageNotes.push(`${formatImageMarkerText(img, i)} file "${uploaded.filename}"`);
    } catch (err) {
      if (err && err.name === 'AbortError' && !err.isTimeout) {
        return {
          ok: false,
          httpStatus: 0,
          retryAfterSec: null,
          errorMessage: `${providerName} request was aborted during image upload.`,
          rawError: err.message || 'Aborted',
        };
      }
      console.warn(
        `[YaKlass QA] Gemini Web image upload failed for ${img.label || `image_${i}`} (continuing):`,
        err && err.message ? err.message : err
      );
    }
  }

  const uploadedFileEntries = uploadedItems.map((f) => [[f.fileId, 1], f.filename]);

  // 3. Build single combined prompt enforcing strict raw JSON output
  const systemBlock = buildOpenAiSystemPrompt(systemInstruction, responseSchema);
  const promptParts = [systemBlock];
  if (uploadedImageNotes.length > 0) {
    promptParts.push(`ATTACHED IMAGES (uploaded in order):\n${uploadedImageNotes.join('\n')}`);
  }
  promptParts.push(String(userPromptText || ''));
  promptParts.push(
    'FINAL REMINDER: Return ONLY a single raw valid JSON object matching the exact schema above. Do NOT wrap it in markdown fences (no ```json).'
  );
  const promptText = promptParts.filter(Boolean).join('\n\n');

  const filesArg = uploadedFileEntries.length > 0 ? uploadedFileEntries : null;
  const inner = new Array(temporaryMode ? 46 : 3).fill(null);
  inner[0] = [promptText, 0, null, filesArg, null, null, 0];
  inner[1] = ['ru'];
  inner[2] = ['', '', '', null, null, null, null, null, null, ''];
  if (temporaryMode) {
    inner[45] = 1;
  }

  const requestedModel =
    profile && typeof profile.model === 'string' ? profile.model.trim() : '';

  const resolveTargetHexId = (modelSpec, activeSessionObj) => {
    const clean = typeof modelSpec === 'string' ? modelSpec.trim() : '';
    const sessionModels = Array.isArray(activeSessionObj && activeSessionObj.models)
      ? activeSessionObj.models
      : [];
    if (!clean || clean.toLowerCase() === 'auto') {
      const firstHexModel = sessionModels.find(
        (m) => m && GEMINI_WEB_HEX_MODEL_RE.test(String(m.id || ''))
      );
      return firstHexModel ? String(firstHexModel.id) : '';
    }
    if (GEMINI_WEB_HEX_MODEL_RE.test(clean)) {
      return clean;
    }
    const lower = clean.toLowerCase();
    // Exact case-insensitive match on id, name, or label
    for (const m of sessionModels) {
      if (!m || !GEMINI_WEB_HEX_MODEL_RE.test(String(m.id || ''))) continue;
      if (
        String(m.id).toLowerCase() === lower ||
        String(m.name || '').trim().toLowerCase() === lower ||
        String(m.label || '').trim().toLowerCase() === lower
      ) {
        return String(m.id);
      }
    }
    // Partial case-insensitive match on name or label (e.g. "Helium", "Neon", "Авто")
    for (const m of sessionModels) {
      if (!m || !GEMINI_WEB_HEX_MODEL_RE.test(String(m.id || ''))) continue;
      if (
        String(m.name || '').toLowerCase().includes(lower) ||
        String(m.label || '').toLowerCase().includes(lower)
      ) {
        return String(m.id);
      }
    }
    return '';
  };

  const executeStreamPost = async (activeSession, jspbHeaderValue) => {
    const reqId = 100000 + Math.floor(Math.random() * 899999);
    const url = buildGeminiWebEndpointUrl(
      accountIndex,
      'assistant.lamda.BardFrontendService/StreamGenerate',
      activeSession,
      reqId
    );
    const headers = {
      'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
      'X-Same-Domain': '1',
    };
    if (typeof jspbHeaderValue === 'string' && jspbHeaderValue) {
      headers['x-goog-ext-525001261-jspb'] = jspbHeaderValue;
    }
    const body = `f.req=${encodeURIComponent(
      JSON.stringify([null, JSON.stringify(inner)])
    )}&at=${encodeURIComponent(activeSession.snlm0e)}`;

    let resp;
    try {
      resp = await fetchWithTimeout(
        url,
        {
          method: 'POST',
          credentials: 'include',
          headers,
          body,
        },
        COMPLETION_FETCH_TIMEOUT_MS,
        signal
      );
    } catch (err) {
      const isTimeout = Boolean(err && err.name === 'AbortError' && err.isTimeout);
      const isAborted = Boolean(err && err.name === 'AbortError' && !err.isTimeout);
      const rawErr = err && err.message ? err.message : 'Unable to reach gemini.google.com.';
      return {
        ok: false,
        networkError: true,
        httpStatus: 0,
        rawText: rawErr,
        headers: null,
        errorMessage: isTimeout
          ? `${providerName} request timed out.`
          : isAborted
            ? `${providerName} request was aborted.`
            : `Network error while contacting ${providerName}: ${rawErr}`,
      };
    }

    const rawText = await resp.text();
    return {
      ok: resp.ok,
      networkError: false,
      httpStatus: resp.status,
      rawText,
      headers: resp.headers,
      errorMessage: '',
    };
  };

  // 4. Execute StreamGenerate with real model header switching, HTTP 400 fallbacks,
  //    BardErrorInfo [1100] image attachment retry, and 1x expired-session refresh retry
  let finalPostResult = null;
  let parsedStream = null;
  let activeSession = session;
  let modelSwitchWarning = '';

  for (let sessionAttempt = 0; sessionAttempt < 2; sessionAttempt++) {
    const targetHexId = resolveTargetHexId(requestedModel, activeSession);
    const fullModelHeader = targetHexId
      ? JSON.stringify([1, null, null, null, targetHexId, null, null, 0, [4], null, null, 1])
      : '';
    const shortModelHeader = targetHexId
      ? JSON.stringify([1, null, null, null, targetHexId])
      : '';
    let sentJspbHeader = '';
    let postResult;

    if (targetHexId) {
      sentJspbHeader = fullModelHeader;
      postResult = await executeStreamPost(activeSession, sentJspbHeader);

      if (!postResult.networkError && postResult.httpStatus === 400) {
        sentJspbHeader = shortModelHeader;
        postResult = await executeStreamPost(activeSession, sentJspbHeader);

        if (!postResult.networkError && postResult.httpStatus === 400) {
          sentJspbHeader = '';
          postResult = await executeStreamPost(activeSession, sentJspbHeader);
          const displayModelName =
            (profile && typeof profile.modelLabel === 'string' && profile.modelLabel.trim()) ||
            requestedModel ||
            targetHexId;
          modelSwitchWarning = `Gemini Web rejected model switch header (HTTP 400) for "${displayModelName}" (${targetHexId}); fell back to account default model.`;
        }
      }
    } else {
      sentJspbHeader = temporaryMode ? GEMINI_WEB_TEMP_CHAT_JSPB : '';
      postResult = await executeStreamPost(activeSession, sentJspbHeader);

      // If Google rejects the custom jspb header with HTTP 400, retry once without it while keeping inner[45] = 1
      if (!postResult.networkError && postResult.httpStatus === 400 && temporaryMode) {
        sentJspbHeader = '';
        postResult = await executeStreamPost(activeSession, sentJspbHeader);
      }
    }

    finalPostResult = postResult;
    if (postResult.networkError) {
      break;
    }

    const isHttpAuthFailure = postResult.httpStatus === 401 || postResult.httpStatus === 403;
    if (postResult.ok) {
      parsedStream = parseGeminiWebStreamResponse(postResult.rawText);
    } else {
      parsedStream = null;
    }

    // If StreamGenerate returns BardErrorInfo [1100] with attached images, retry with the extended
    // attachment tuple [[fileId, 1, null, mimeType], filename], and if x-goog-ext-525001261-jspb was
    // sent, also check shortening/omitting the model header.
    if (
      uploadedItems.length > 0 &&
      parsedStream &&
      !parsedStream.text &&
      parsedStream.wrbErrorCode === 1100
    ) {
      inner[0][3] = uploadedItems.map((f) => [[f.fileId, 1, null, f.mimeType], f.filename]);

      const retryHeaders = [sentJspbHeader];
      if (sentJspbHeader) {
        if (shortModelHeader && sentJspbHeader !== shortModelHeader) {
          retryHeaders.push(shortModelHeader);
        }
        retryHeaders.push('');
      }

      for (const candidateHeader of retryHeaders) {
        const retryResult = await executeStreamPost(activeSession, candidateHeader);
        if (retryResult.networkError) {
          finalPostResult = retryResult;
          parsedStream = null;
          break;
        }
        finalPostResult = retryResult;
        parsedStream = retryResult.ok ? parseGeminiWebStreamResponse(retryResult.rawText) : null;
        if (
          !parsedStream ||
          (parsedStream.text && parsedStream.text.trim()) ||
          parsedStream.wrbErrorCode !== 1100
        ) {
          break;
        }
      }

      if (finalPostResult.networkError) {
        break;
      }
    }

    const isWrbAuthError = Boolean(
      parsedStream &&
        !parsedStream.text &&
        (parsedStream.looksLikeHtml ||
          !parsedStream.hadWrbEnvelope ||
          parsedStream.wrbErrorCode === 9 ||
          parsedStream.wrbErrorCode === 16 ||
          parsedStream.wrbErrorCode === 1013 ||
          parsedStream.wrbErrorCode === 1060)
    );

    if ((isHttpAuthFailure || isWrbAuthError) && sessionAttempt === 0) {
      clearGeminiWebSessionCache(accountIndex);
      try {
        activeSession = await getGeminiWebSession(accountIndex, true, signal);
        continue;
      } catch (refreshErr) {
        return {
          ok: false,
          httpStatus: Number(refreshErr && refreshErr.httpStatus) || 401,
          retryAfterSec: null,
          errorMessage:
            refreshErr && refreshErr.message
              ? refreshErr.message
              : buildGeminiWebNoSessionError(accountIndex).message,
          rawError: refreshErr instanceof Error ? refreshErr.message : String(refreshErr),
        };
      }
    }

    break;
  }

  // 5. Belt-and-suspenders auto-delete fallback whenever a chatId was created in temporary mode
  let chatCleanup = { attempted: false, ok: false, chatId: '' };
  if (
    temporaryMode &&
    parsedStream &&
    typeof parsedStream.chatId === 'string' &&
    parsedStream.chatId.startsWith('c_')
  ) {
    const cleanupOutcome = await deleteGeminiWebChat(
      accountIndex,
      activeSession,
      parsedStream.chatId
    );
    chatCleanup = {
      attempted: true,
      ok: Boolean(cleanupOutcome && cleanupOutcome.ok),
      chatId: parsedStream.chatId,
      ...(cleanupOutcome && cleanupOutcome.error ? { error: cleanupOutcome.error } : {}),
    };
  }

  if (!finalPostResult || finalPostResult.networkError) {
    return {
      ok: false,
      httpStatus: 0,
      retryAfterSec: null,
      errorMessage:
        (finalPostResult && finalPostResult.errorMessage) ||
        `Network error while contacting ${providerName}.`,
      rawError: finalPostResult ? finalPostResult.rawText : null,
      chatCleanup,
    };
  }

  if (!finalPostResult.ok) {
    const status = finalPostResult.httpStatus;
    if (status === 401 || status === 403) {
      return {
        ok: false,
        httpStatus: status,
        retryAfterSec: null,
        errorMessage: buildGeminiWebNoSessionError(accountIndex).message,
        rawError: finalPostResult.rawText.slice(0, 500),
        chatCleanup,
      };
    }
    const retryAfterSec = parseRetryAfterSeconds(
      finalPostResult.headers,
      finalPostResult.rawText.slice(0, 350),
      null,
      status
    );
    return {
      ok: false,
      httpStatus: status,
      retryAfterSec,
      errorMessage: formatProviderHttpError(
        providerName,
        status,
        finalPostResult.rawText.slice(0, 240),
        (profile && profile.model) || preset.defaultModel,
        retryAfterSec
      ),
      rawError: finalPostResult.rawText.slice(0, 1000),
      chatCleanup,
    };
  }

  if (!parsedStream || !parsedStream.text || !parsedStream.text.trim()) {
    const code = parsedStream ? parsedStream.wrbErrorCode : null;
    if (code === 8 || code === 1037 || code === 1052) {
      return {
        ok: false,
        httpStatus: 429,
        retryAfterSec: 65,
        errorMessage: `${providerName} rate limit or quota exceeded (wrb.fr code ${code}).`,
        rawError: finalPostResult.rawText.slice(0, 1000),
        chatCleanup,
      };
    }
    if (
      parsedStream &&
      (parsedStream.looksLikeHtml ||
        !parsedStream.hadWrbEnvelope ||
        code === 9 ||
        code === 16 ||
        code === 1013 ||
        code === 1060)
    ) {
      return {
        ok: false,
        httpStatus: 401,
        retryAfterSec: null,
        errorMessage: buildGeminiWebNoSessionError(accountIndex).message,
        rawError: finalPostResult.rawText.slice(0, 1000),
        chatCleanup,
      };
    }
    return {
      ok: false,
      httpStatus: 200,
      retryAfterSec: null,
      errorMessage: `${providerName} returned an empty response${code !== null ? ` (code ${code})` : ''}.`,
      rawError: finalPostResult.rawText.slice(0, 1000),
      chatCleanup,
    };
  }

  let parsedJson;
  try {
    parsedJson = extractJsonFromText(parsedStream.text);
  } catch (err) {
    return {
      ok: false,
      httpStatus: 200,
      retryAfterSec: null,
      errorMessage:
        err && err.message
          ? err.message
          : `Failed to parse JSON from ${providerName} response.`,
      rawError: parsedStream.text,
      chatCleanup,
    };
  }

  if (!parsedJson || typeof parsedJson !== 'object' || Array.isArray(parsedJson)) {
    return {
      ok: false,
      httpStatus: 200,
      retryAfterSec: null,
      errorMessage: `${providerName} JSON output did not match the expected object structure.`,
      rawError: parsedJson,
      chatCleanup,
    };
  }

  return {
    ok: true,
    parsedJson,
    usageMetadata: {
      promptTokenCount: 0,
      candidatesTokenCount: 0,
      thoughtsTokenCount: 0,
      totalTokenCount: 0,
    },
    chatId: parsedStream.chatId || '',
    chatCleanup,
    accountEmail: activeSession && typeof activeSession.email === 'string' ? activeSession.email : '',
    accountTier: activeSession && typeof activeSession.planTier === 'string' ? activeSession.planTier : '',
    ...(modelSwitchWarning ? { warning: modelSwitchWarning } : {}),
  };
}

/**
 * Call the configured LLM provider (Google Gemini, Gemini Web, Anthropic, or OpenAI-compatible)
 * with structured text + optional multimodal image inputs, returning normalized JSON and token usage.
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

  const providerType = String(
    profile.providerType ||
      profile.provider ||
      (profile.protocol === 'gemini_web' ? 'gemini_web' : 'gemini')
  ).trim();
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

  const isGeminiWeb = preset.protocol === 'gemini_web' || profile.protocol === 'gemini_web';
  const apiKey = typeof profile.apiKey === 'string' ? profile.apiKey.trim() : '';
  if (!apiKey && preset.requiresApiKey !== false && !isGeminiWeb) {
    return {
      ok: false,
      httpStatus: 0,
      retryAfterSec: null,
      errorMessage: `${preset.name} API key is missing.`,
      rawError: null,
    };
  }

  const rawModel = typeof profile.model === 'string' ? profile.model.trim() : '';
  const model = rawModel || (isGeminiWeb ? preset.defaultModel : '');
  if (!model) {
    return {
      ok: false,
      httpStatus: 0,
      retryAfterSec: null,
      errorMessage: `No model ID configured for ${preset.name}.`,
      rawError: null,
    };
  }

  const safeImages = Array.isArray(images) ? images : [];

  if (isGeminiWeb) {
    return callGeminiWeb(
      {
        ...profile,
        providerType,
        name: profile.name || preset.name,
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
