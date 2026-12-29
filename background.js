/**
 * YaKlass QA Assistant — Background Service Worker (Manifest V3 ES Module)
 *
 * Responsibilities:
 * 1. Manage multi-provider profiles (`qaProfiles`) with automatic one-time migration
 *    from legacy `qaSettings` + `qaCustomPricing`.
 * 2. Persist masked diagnostic logs (`qaLogs`, up to 120 newest-first entries).
 * 3. Handle `RUN_ANALYSIS` messages from `content.js` with CORS-safe image resolution
 *    and smart vision-aware multi-provider failover via `providers.js`.
 * 4. Calculate real-time token costs (`profile.pricing` -> `pricing.js` fallback) and
 *    atomically update `qaBudget` in `chrome.storage.local`.
 * 5. Handle control messages: `SET_ACTIVE_PROFILE`, `NEXT_ACTIVE_PROFILE`,
 *    `FETCH_PROVIDER_MODELS`, `RESET_PROFILE_STATUSES`, and `CLEAR_LOGS`.
 */

import {
  DEFAULT_BUDGET,
  DEFAULT_SETTINGS,
  MODEL_PRICING,
  REASONING_LEVELS,
  STORAGE_KEYS,
  calculateProfileRequestCost,
  calculateRequestCost,
  getActiveModelId,
  getEffectiveModelPricing,
  getEffectiveProfilePricing,
  normalizeBudget,
  normalizeSettings,
  parseDecimalInput,
} from './pricing.js';

import {
  PROVIDER_PRESETS,
  callAnthropicCompatible,
  callGeminiWeb,
  callProviderModel,
  fetchGeminiWebModels,
  fetchModelsForProvider,
  getGeminiWebSession,
  listGeminiWebAccounts,
  normalizeGeminiWebAccountIndex,
} from './providers.js';

const MAX_IMAGE_PARTS = 15;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MB safety cap per image
const MAX_INLINE_SVG_TEXT_CHARS = 12000;
const IMAGE_FETCH_TIMEOUT_MS = 15000;
const IMAGE_FETCH_RETRY_DELAY_MS = 300;
const LAST_ANSWER_NOTE_STORAGE_KEY = 'qaLastAnswerNote';
const AUTORUN_SETTINGS_STORAGE_KEY = 'qaAutoRunSettings';
const AUTORUN_STATE_STORAGE_KEY = 'qaAutoRun';
const SOLVED_TASKS_STORAGE_KEY = 'qaSolvedTasksByTest';
const SOLVED_TASKS_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const AUTORUN_EXPIRE_MS = 2 * 60 * 60 * 1000; // 2 hours
const AUTORUN_RPM_WINDOW_MS = 60000;
const AUTORUN_RPM_KEEP_MS = 65000;

const VOLATILE_TASK_QUERY_PARAMS = new Set([
  'previousitemid',
  'fromexerciseposition',
  'fromdirection',
  'edueventtype',
  'c',
]);

export const DEFAULT_AUTORUN_SETTINGS = Object.freeze({
  minSec: 15,
  maxSec: 35,
  maxPerMin: 4,
  stopOnFillError: true,
  autoFinishTest: false,
  maxApiRetryRounds: 7,
  baseRetryDelaySec: 30,
  maxRetryDelaySec: 420,
  retryBackoffMultiplier: 1.8,
  skipUnsolvableTasks: true,
});

export const DEFAULT_AUTORUN_STATE = Object.freeze({
  active: false,
  startedAt: 0,
  updatedAt: 0,
  solvedCount: 0,
  phase: 'idle',
  statusText: '',
  nextActionAt: 0,
  requestTimestamps: [],
  visitedTaskUrls: [],
  lastSubmittedUrl: '',
  sameUrlRetries: 0,
  apiRetryRound: 0,
  lastAllApiError: '',
  failedTaskList: [],
});

const VALID_AUTORUN_PHASES = new Set([
  'idle',
  'rpm_wait',
  'solving',
  'delay_wait',
  'submitting',
  'navigating',
  'api_retry_wait',
  'finished',
  'finished_with_errors',
  'stopped',
]);
const BASE64_CHUNK_SIZE = 0x2000; // 8 KB chunks avoid call-stack overflow across engines

const MAX_LOG_ENTRIES = 120;
const MAX_LOG_DETAILS_CHARS = 4000;
const DEFAULT_COOLDOWN_SEC = 65;

const VALID_LOG_LEVELS = new Set(['info', 'success', 'warn', 'error']);
const VALID_PROFILE_STATUSES = new Set(['idle', 'ok', 'cooldown', 'invalid']);

const SUPPORTED_INLINE_IMAGE_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/heic',
  'image/heif',
]);

const SYSTEM_INSTRUCTION = [
  'You are a meticulous STEM, humanities, and QA form-analysis assistant solving interactive exercises (primarily from yaklass.ru).',
  '',
  'Core directives:',
  '1. Examine the pageTitle, promptText, LaTeX/math expressions, Markdown tables, field constraints (type, numericLocale, maxLength, units, context, tableContext, options), dragItems, dropZones, and EVERY attached image/diagram ([IMAGE: image_N]) carefully.',
  '2. Verify every calculation, sign, unit conversion, formula transformation, and logical deduction internally before producing the final JSON.',
  '3. Follow ALL formatting rules stated in the prompt and field metadata strictly:',
  '   - Decimal separator: respect explicit prompt instructions and Russian numeric fields (`numericLocale: "ru"` or prompts requesting comma decimals vs dot decimals).',
  '   - Rounding & precision: obey exact rounding rules (integers, tenths, hundredths, significant digits, irreducible fractions).',
  '   - Units: do NOT repeat units inside the input value when the unit is already printed immediately outside the field (`units.after` / `context.after`) unless the prompt explicitly asks to include units.',
  '   - Case sensitivity, spelling, punctuation, and exact option strings must match the task requirements.',
  '4. Map answers precisely to the extracted interactive controls:',
  '   - Text / number / textarea / contenteditable / math_editor fields -> `answers` entry with `fieldId`, `action: "fill"`, and `value` set to the exact string to enter.',
  '   - Radio groups -> `answers` entry using the chosen option\'s exact `fieldId` (from `group.options[].fieldId`) with `action: "check"` and `checked: true`.',
  '   - Checkboxes -> `answers` entry for every checkbox that must be checked (`action: "check"`, `checked: true`), and also for any currently-checked checkbox (`checked: true`) that should be unchecked (`action: "check"`, `checked: false`).',
  '   - Select dropdowns -> `answers` entry with `fieldId`, `action: "select"`, setting `value` to the exact matching `option.value` and `optionText` to the exact matching `option.text`.',
  '   - Clickable option buttons/cards -> `answers` entry with `fieldId`, `action: "click"`, and `checked: true` (or `checked: false` if currently selected and should be deselected).',
  '   - Drag-and-drop matching (`dropZones` with `kind: "dropzone"`) -> `dragActions` entries `{ sourceId, targetId }` using exact `dragId` and `dropId` values, respecting `boxId`/`groupId` and `reusable` flags.',
  '   - Sortable lists (`dropZones` with `kind: "sortable_list"`) -> `reorderActions` entries `{ containerFieldId, orderedItemIds }` using the container\'s `dropId` and listing ALL its `dragId` items in the exact target order.',
  '5. Write `explanation` as a concise summary of the solution in the SAME language as the task.',
  '6. Return ONLY valid JSON strictly conforming to the provided response schema. Do not wrap in markdown fences or add extra commentary.',
].join('\n');

const RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    answers: {
      type: 'ARRAY',
      description: 'Answers for input, textarea, select, radio, checkbox, math/rich editor, and clickable fields.',
      items: {
        type: 'OBJECT',
        properties: {
          fieldId: {
            type: 'STRING',
            description: 'Exact fieldId from the extracted fields list (for radio choices, use the specific option fieldId).',
          },
          action: {
            type: 'STRING',
            enum: ['fill', 'check', 'select', 'click'],
            description: 'Interaction type to apply to the field.',
          },
          value: {
            type: 'STRING',
            nullable: true,
            description: 'Exact string value for fill/select actions (null if not applicable).',
          },
          checked: {
            type: 'BOOLEAN',
            nullable: true,
            description: 'Desired checked/selected boolean state for check/click actions (null if not applicable).',
          },
          optionText: {
            type: 'STRING',
            nullable: true,
            description: 'Exact visible option text for select/radio actions (null if not applicable).',
          },
        },
        required: ['fieldId', 'action'],
      },
    },
    dragActions: {
      type: 'ARRAY',
      description: 'Drag-and-drop assignments from draggable source items to dropzone targets.',
      items: {
        type: 'OBJECT',
        properties: {
          sourceId: {
            type: 'STRING',
            description: 'Exact dragId of the draggable item.',
          },
          targetId: {
            type: 'STRING',
            description: 'Exact dropId of the destination dropzone.',
          },
        },
        required: ['sourceId', 'targetId'],
      },
    },
    reorderActions: {
      type: 'ARRAY',
      description: 'Target ordering for sortable list containers.',
      items: {
        type: 'OBJECT',
        properties: {
          containerFieldId: {
            type: 'STRING',
            description: 'Exact dropId of the sortable_list container.',
          },
          orderedItemIds: {
            type: 'ARRAY',
            items: { type: 'STRING' },
            description: 'Complete list of item dragIds in the desired final order.',
          },
        },
        required: ['containerFieldId', 'orderedItemIds'],
      },
    },
    explanation: {
      type: 'STRING',
      description: 'Concise summary of the solution written in the same language as the task.',
    },
  },
  required: ['answers', 'dragActions', 'reorderActions', 'explanation'],
};

/**
 * Serialized promise queues to guarantee atomic read-modify-write updates
 * to `qaBudget`, `qaProfiles`, and `qaLogs` even under concurrent activity.
 */
let budgetUpdateChain = Promise.resolve();
let profilesUpdateChain = Promise.resolve();
let logUpdateChain = Promise.resolve();
let autoRunUpdateChain = Promise.resolve();
let solvedMemoryUpdateChain = Promise.resolve();

/**
 * In-memory registry of known profile API keys so log redaction always masks them
 * even if an upstream provider echoes a key inside an error response.
 */
const knownApiKeysCache = new Set();

function rememberApiKey(apiKey) {
  if (typeof apiKey === 'string') {
    const trimmed = apiKey.trim();
    if (trimmed.length >= 6) {
      knownApiKeysCache.add(trimmed);
    }
  }
}

// ---------------------------------------------------------------------------
// API Key Masking & Persistent Diagnostic Logging (`qaLogs`)
// ---------------------------------------------------------------------------

/**
 * Mask an API key for safe display in logs (e.g. `sk-...9fA`, `AIza...7xQ`).
 *
 * @param {string} apiKey
 * @returns {string}
 */
export function maskApiKey(apiKey) {
  const trimmed = typeof apiKey === 'string' ? apiKey.trim() : '';
  if (!trimmed) {
    return '';
  }
  if (trimmed.length <= 6) {
    return '***';
  }
  if (trimmed.length <= 8) {
    return `${trimmed.slice(0, 2)}...${trimmed.slice(-2)}`;
  }
  const prefixLen = trimmed.startsWith('sk-') ? 3 : 4;
  return `${trimmed.slice(0, prefixLen)}...${trimmed.slice(-3)}`;
}

/**
 * Redact known profile API keys and common bearer/API key patterns from arbitrary text.
 *
 * @param {unknown} input
 * @param {string[]} [extraKeys]
 * @returns {string}
 */
export function redactSecrets(input, extraKeys = []) {
  let text = typeof input === 'string' ? input : String(input ?? '');
  if (!text) {
    return '';
  }

  const allKeys = new Set(knownApiKeysCache);
  if (Array.isArray(extraKeys)) {
    for (const key of extraKeys) {
      if (typeof key === 'string' && key.trim().length >= 6) {
        allKeys.add(key.trim());
      }
    }
  }

  // Replace longest keys first to avoid partial-match artifacts
  const sortedKeys = Array.from(allKeys).sort((a, b) => b.length - a.length);
  for (const key of sortedKeys) {
    if (text.includes(key)) {
      text = text.split(key).join(maskApiKey(key));
    }
  }

  // Scrub common provider key formats that may appear in raw error responses
  text = text.replace(
    /\b(AIza[0-9A-Za-z\-_]{16,}|sk-(?:or-v1-|proj-)?[0-9A-Za-z\-_]{10,}|gsk_[0-9A-Za-z\-_]{10,}|nvapi-[0-9A-Za-z\-_]{10,}|ghp_[0-9A-Za-z\-_]{10,}|github_pat_[0-9A-Za-z\-_]{10,})\b/g,
    (match) => maskApiKey(match)
  );
  text = text.replace(
    /\b(Bearer\s+)([0-9A-Za-z\-._~+/]{10,}=*)/gi,
    (_full, prefix, token) => `${prefix}${maskApiKey(token)}`
  );

  return text;
}

const GEMINI_WEB_DNR_RULE_IDS = [91001, 91002, 91003];

/**
 * Check whether a profile uses the browser-session `gemini_web` protocol (which needs no API key).
 *
 * @param {Record<string, any> | null | undefined} profile
 * @returns {boolean}
 */
function isGeminiWebProfile(profile) {
  if (!profile || typeof profile !== 'object') {
    return false;
  }
  if (profile.providerType === 'gemini_web' || profile.protocol === 'gemini_web') {
    return true;
  }
  const preset = PROVIDER_PRESETS[profile.providerType];
  return Boolean(preset && (preset.protocol === 'gemini_web' || preset.requiresApiKey === false));
}

/**
 * Return true if a profile is enabled and ready to be called (either `gemini_web` or has a non-empty API key).
 *
 * @param {Record<string, any> | null | undefined} profile
 * @returns {boolean}
 */
function isProfileConfigured(profile) {
  if (!profile || typeof profile !== 'object' || profile.enabled === false) {
    return false;
  }
  if (isGeminiWebProfile(profile)) {
    return true;
  }
  return typeof profile.apiKey === 'string' && profile.apiKey.trim().length > 0;
}

/**
 * Register lightweight declarativeNetRequest session rules scoped strictly to this extension
 * so `gemini.google.com` and Google resumable image upload endpoints receive valid
 * `Origin` / `Referer` headers instead of `chrome-extension://...`.
 *
 * Safe to call repeatedly; fails gracefully with a warning if `declarativeNetRequest`
 * permission is not present.
 *
 * @returns {Promise<{ ok: boolean, reason?: string, error?: string }>}
 */
export async function ensureGeminiWebDnrRules() {
  if (
    typeof chrome === 'undefined' ||
    !chrome.declarativeNetRequest ||
    typeof chrome.declarativeNetRequest.updateSessionRules !== 'function'
  ) {
    console.warn(
      '[YaKlass QA] chrome.declarativeNetRequest.updateSessionRules is unavailable. ' +
        'Add "declarativeNetRequest" permission in manifest.json to enable Gemini Web (Browser Session) Origin/Referer headers.'
    );
    return { ok: false, reason: 'declarativeNetRequest_unavailable' };
  }

  const extId =
    chrome.runtime && typeof chrome.runtime.id === 'string' ? chrome.runtime.id.trim() : '';
  if (!extId) {
    console.warn(
      '[YaKlass QA] chrome.runtime.id is unavailable; skipping Gemini Web DNR session rules.'
    );
    return { ok: false, reason: 'runtime_id_unavailable' };
  }

  const requestHeaders = [
    { header: 'Origin', operation: 'set', value: 'https://gemini.google.com' },
    { header: 'Referer', operation: 'set', value: 'https://gemini.google.com/' },
  ];

  const rules = [
    {
      id: 91001,
      priority: 1,
      action: {
        type: 'modifyHeaders',
        requestHeaders,
      },
      condition: {
        urlFilter: '||gemini.google.com/',
        initiatorDomains: [extId],
        resourceTypes: ['xmlhttprequest', 'other'],
      },
    },
    {
      id: 91002,
      priority: 1,
      action: {
        type: 'modifyHeaders',
        requestHeaders,
      },
      condition: {
        urlFilter: '||push.clients6.google.com/',
        initiatorDomains: [extId],
        resourceTypes: ['xmlhttprequest', 'other'],
      },
    },
    {
      id: 91003,
      priority: 1,
      action: {
        type: 'modifyHeaders',
        requestHeaders,
      },
      condition: {
        urlFilter: '||content-push.googleapis.com/',
        initiatorDomains: [extId],
        resourceTypes: ['xmlhttprequest', 'other'],
      },
    },
  ];

  try {
    await chrome.declarativeNetRequest.updateSessionRules({
      removeRuleIds: GEMINI_WEB_DNR_RULE_IDS,
      addRules: rules,
    });
    return { ok: true };
  } catch (err) {
    const msg = err && err.message ? err.message : String(err);
    console.warn('[YaKlass QA] Failed to update Gemini Web DNR session rules:', msg);
    return { ok: false, error: msg };
  }
}

/**
 * Format a concise, masked profile tag for diagnostic logs:
 * e.g. `Mistral [mistral-large-latest] (sk-...9fA)`.
 *
 * @param {{ name?: string, model?: string, apiKey?: string, providerType?: string, protocol?: string, accountIndex?: number }} profile
 * @returns {string}
 */
function formatProfileLogTag(profile) {
  const name = profile && profile.name ? String(profile.name) : 'Provider';
  const model = profile && profile.model ? String(profile.model) : 'unknown';
  if (isGeminiWebProfile(profile)) {
    const idx = normalizeGeminiWebAccountIndex(profile.accountIndex, profile.baseUrl);
    const email = typeof profile.accountEmail === 'string' ? profile.accountEmail.trim() : '';
    const tier = typeof profile.accountTier === 'string' ? profile.accountTier.trim() : '';
    const modelDisplay =
      typeof profile.modelLabel === 'string' && profile.modelLabel.trim()
        ? profile.modelLabel.trim()
        : model;
    const tierSuffix = tier ? `, ${tier}` : '';
    return email
      ? `${name} [${modelDisplay}] (${email} /u/${idx}${tierSuffix})`
      : `${name} [${modelDisplay}] (/u/${idx}${tierSuffix})`;
  }
  const masked = profile && profile.apiKey ? maskApiKey(profile.apiKey) : '';
  return masked ? `${name} [${model}] (${masked})` : `${name} [${model}]`;
}

/**
 * Truncate a string to a maximum character length.
 *
 * @param {unknown} text
 * @param {number} maxLen
 * @returns {string}
 */
function truncateText(text, maxLen) {
  const str = String(text ?? '').trim();
  if (str.length <= maxLen) {
    return str;
  }
  return `${str.slice(0, maxLen)}...`;
}

/**
 * Convert an arbitrary raw error value into a compact string for `qaLogs.details`.
 *
 * @param {unknown} rawError
 * @param {string} [fallback]
 * @returns {string}
 */
function stringifyErrorDetails(rawError, fallback = '') {
  if (rawError === null || rawError === undefined || rawError === '') {
    return truncateText(fallback, MAX_LOG_DETAILS_CHARS);
  }
  if (typeof rawError === 'string') {
    return truncateText(rawError, MAX_LOG_DETAILS_CHARS);
  }
  if (rawError instanceof Error) {
    return truncateText(rawError.stack || rawError.message, MAX_LOG_DETAILS_CHARS);
  }
  try {
    return truncateText(JSON.stringify(rawError), MAX_LOG_DETAILS_CHARS);
  } catch {
    return truncateText(String(rawError) || fallback, MAX_LOG_DETAILS_CHARS);
  }
}

/**
 * Append a persistent diagnostic log entry to `chrome.storage.local.qaLogs`
 * (newest first, capped at 120 entries, with API keys automatically masked).
 *
 * @param {'info' | 'success' | 'warn' | 'error'} level
 * @param {string} message
 * @param {unknown} [details]
 * @returns {Promise<{ id: string, ts: number, level: string, message: string, details: string } | null>}
 */
export function appendLog(level, message, details = '') {
  const normalizedLevel = VALID_LOG_LEVELS.has(level) ? level : 'info';
  const safeMessage = redactSecrets(truncateText(message, 600));
  const safeDetails = redactSecrets(stringifyErrorDetails(details, ''));
  const entry = {
    id: `log_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    ts: Date.now(),
    level: normalizedLevel,
    message: safeMessage,
    details: safeDetails,
  };

  const runAppend = async () => {
    if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) {
      return entry;
    }
    try {
      const stored = (await chrome.storage.local.get([STORAGE_KEYS.LOGS])) || {};
      const existing = Array.isArray(stored[STORAGE_KEYS.LOGS]) ? stored[STORAGE_KEYS.LOGS] : [];
      const nextLogs = [entry, ...existing].slice(0, MAX_LOG_ENTRIES);
      await chrome.storage.local.set({ [STORAGE_KEYS.LOGS]: nextLogs });
      return entry;
    } catch (err) {
      console.error('[YaKlass QA] Failed to persist log entry:', err);
      return null;
    }
  };

  const next = logUpdateChain.then(runAppend, runAppend);
  logUpdateChain = next.catch(() => {});
  return next;
}

/**
 * Clear all persistent diagnostic logs in `chrome.storage.local.qaLogs`.
 *
 * @returns {Promise<{ ok: true }>}
 */
export function clearLogs() {
  const runClear = async () => {
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
      await chrome.storage.local.set({ [STORAGE_KEYS.LOGS]: [] });
    }
    return { ok: true };
  };

  const next = logUpdateChain.then(runClear, runClear);
  logUpdateChain = next.catch(() => {});
  return next;
}

// ---------------------------------------------------------------------------
// Multi-Provider Profiles Storage & One-Time Migration (`qaProfiles`)
// ---------------------------------------------------------------------------

/**
 * Normalize a single provider profile to guarantee the strict `qaProfiles` contract.
 *
 * @param {Record<string, unknown> | null | undefined} raw
 * @param {number} [index]
 * @param {number} [now]
 * @returns {Record<string, any>}
 */
export function normalizeProfile(raw, index = 0, now = Date.now()) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const rawType =
    typeof src.providerType === 'string' && src.providerType.trim()
      ? src.providerType.trim()
      : src.protocol === 'gemini_web'
        ? 'gemini_web'
        : 'gemini';
  const providerType = Object.prototype.hasOwnProperty.call(PROVIDER_PRESETS, rawType) ? rawType : 'gemini';
  const preset = PROVIDER_PRESETS[providerType];
  const isGeminiWeb = providerType === 'gemini_web' || preset.protocol === 'gemini_web';

  const id =
    typeof src.id === 'string' && src.id.trim() ? src.id.trim() : `prof_${index + 1}`;
  const name =
    typeof src.name === 'string' && src.name.trim() ? src.name.trim() : preset.name;
  const baseUrl =
    typeof src.baseUrl === 'string' && src.baseUrl.trim() ? src.baseUrl.trim() : preset.baseUrl;
  const apiKey = typeof src.apiKey === 'string' ? src.apiKey.trim() : '';
  const model =
    typeof src.model === 'string' && src.model.trim() ? src.model.trim() : preset.defaultModel;

  const accountIndex = normalizeGeminiWebAccountIndex(src.accountIndex, baseUrl);
  const accountEmail = typeof src.accountEmail === 'string' ? src.accountEmail.trim() : '';
  const accountTier = typeof src.accountTier === 'string' ? src.accountTier.trim() : '';
  const modelLabel = typeof src.modelLabel === 'string' ? src.modelLabel.trim() : '';
  const autoDeleteChat = src.autoDeleteChat !== false;

  const rawReasoning =
    typeof src.reasoningLevel === 'string' ? src.reasoningLevel.trim().toLowerCase() : '';
  const reasoningLevel =
    rawReasoning === 'default' || REASONING_LEVELS.includes(rawReasoning)
      ? rawReasoning
      : DEFAULT_SETTINGS.reasoningLevel;

  const supportsVision =
    typeof src.supportsVision === 'boolean' ? src.supportsVision : preset.supportsVisionDefault;
  const enabled = src.enabled !== false;

  let status =
    typeof src.status === 'string' && VALID_PROFILE_STATUSES.has(src.status) ? src.status : 'idle';
  const rawCooldown = Number(src.cooldownUntil);
  let cooldownUntil = Number.isFinite(rawCooldown) && rawCooldown > 0 ? Math.floor(rawCooldown) : 0;

  if (status === 'cooldown' && cooldownUntil <= now) {
    status = 'idle';
    cooldownUntil = 0;
  }

  const lastError = typeof src.lastError === 'string' ? src.lastError : '';
  const rawSuccess = Number(src.successCount);
  const successCount = Number.isFinite(rawSuccess) && rawSuccess >= 0 ? Math.floor(rawSuccess) : 0;
  const rawError = Number(src.errorCount);
  const errorCount = Number.isFinite(rawError) && rawError >= 0 ? Math.floor(rawError) : 0;

  const rawPricing = src.pricing && typeof src.pricing === 'object' ? src.pricing : {};
  const inputRate = parseDecimalInput(rawPricing.input);
  const outputRate = parseDecimalInput(rawPricing.output);

  rememberApiKey(apiKey);

  return {
    id,
    name,
    providerType,
    baseUrl,
    apiKey,
    model,
    reasoningLevel,
    supportsVision,
    enabled,
    status,
    cooldownUntil,
    lastError,
    successCount,
    errorCount,
    pricing: {
      input: inputRate !== null ? inputRate : 0,
      output: outputRate !== null ? outputRate : 0,
    },
    ...(isGeminiWeb || src.accountIndex !== undefined ? { accountIndex } : {}),
    ...(isGeminiWeb || src.accountEmail !== undefined ? { accountEmail } : {}),
    ...(isGeminiWeb || src.accountTier !== undefined ? { accountTier } : {}),
    ...(isGeminiWeb || src.modelLabel !== undefined ? { modelLabel } : {}),
    ...(isGeminiWeb || src.autoDeleteChat !== undefined ? { autoDeleteChat } : {}),
  };
}

/**
 * Normalize a `qaProfiles` store object and ensure `activeProfileId` is valid
 * (pointing ONLY to an enabled profile, or `""` when all profiles are disabled).
 *
 * @param {Record<string, unknown> | null | undefined} rawStore
 * @param {number} [now]
 * @returns {{ profiles: Array<Record<string, any>>, activeProfileId: string, disableAutoSwitch: boolean, expiredAnyCooldown: boolean }}
 */
function normalizeProfilesStore(rawStore, now = Date.now()) {
  const src = rawStore && typeof rawStore === 'object' ? rawStore : {};
  const rawList = Array.isArray(src.profiles) ? src.profiles : [];
  let expiredAnyCooldown = false;

  const seenIds = new Set();
  const profiles = rawList.map((item, idx) => {
    const hadActiveCooldown =
      item &&
      typeof item === 'object' &&
      item.status === 'cooldown' &&
      Number(item.cooldownUntil) > 0 &&
      Number(item.cooldownUntil) <= now;
    if (hadActiveCooldown) {
      expiredAnyCooldown = true;
    }

    const normalized = normalizeProfile(item, idx, now);
    if (seenIds.has(normalized.id)) {
      let suffix = idx + 1;
      while (seenIds.has(`${normalized.id}_${suffix}`)) {
        suffix++;
      }
      normalized.id = `${normalized.id}_${suffix}`;
    }
    seenIds.add(normalized.id);
    return normalized;
  });

  const disableAutoSwitch = src.disableAutoSwitch === true;
  const defaultSeeded = src.defaultSeeded === true;
  const rawActiveId = typeof src.activeProfileId === 'string' ? src.activeProfileId.trim() : '';
  let activeProfileId = '';
  if (rawActiveId && profiles.some((p) => p.id === rawActiveId && p.enabled !== false)) {
    activeProfileId = rawActiveId;
  } else {
    const firstUsable =
      profiles.find((p) => isProfileConfigured(p)) ||
      profiles.find((p) => p.enabled !== false);
    activeProfileId = firstUsable ? firstUsable.id : '';
  }

  return { profiles, activeProfileId, disableAutoSwitch, defaultSeeded, expiredAnyCooldown };
}

const DEFAULT_GEMINI_WEB_PROFILE_ID = 'default_gemini_web_u0';

/**
 * Build the zero-config default Gemini Web (/u/0) profile seeded on first install.
 *
 * @returns {Record<string, any>}
 */
function buildDefaultGeminiWebProfile() {
  return {
    id: DEFAULT_GEMINI_WEB_PROFILE_ID,
    name: 'Gemini Web',
    providerType: 'gemini_web',
    protocol: 'gemini_web',
    baseUrl: 'https://gemini.google.com',
    apiKey: '',
    accountIndex: 0,
    accountEmail: '',
    accountTier: '',
    model: 'auto',
    modelLabel: 'Авто',
    reasoningLevel: 'default',
    supportsVision: true,
    autoDeleteChat: true,
    enabled: true,
    pricing: { input: 0, output: 0 },
    status: 'idle',
    cooldownUntil: 0,
    lastError: '',
    successCount: 0,
    errorCount: 0,
  };
}

/**
 * Build an initial `qaProfiles` store by migrating existing `qaSettings` (when it contains an API key)
 * or seeding the zero-config default Gemini Web (/u/0) profile on fresh installs.
 *
 * @param {Record<string, unknown>} stored
 * @returns {{ store: { profiles: Array<Record<string, any>>, activeProfileId: string, disableAutoSwitch: boolean, defaultSeeded: boolean }, migratedLegacy: boolean, seededDefault: boolean }}
 */
function buildMigratedProfilesStore(stored) {
  const hasLegacySettings = Boolean(
    stored && stored[STORAGE_KEYS.SETTINGS] && typeof stored[STORAGE_KEYS.SETTINGS] === 'object'
  );
  const customPricing =
    stored && stored[STORAGE_KEYS.CUSTOM_PRICING] && typeof stored[STORAGE_KEYS.CUSTOM_PRICING] === 'object'
      ? stored[STORAGE_KEYS.CUSTOM_PRICING]
      : null;

  if (hasLegacySettings) {
    const legacy = normalizeSettings(stored[STORAGE_KEYS.SETTINGS]);
    if (legacy.apiKey) {
      const geminiPreset = PROVIDER_PRESETS.gemini;
      const model = getActiveModelId(legacy) || geminiPreset.defaultModel;
      let pricing = { input: 0, output: 0 };
      const effectivePricing = getEffectiveModelPricing(model, customPricing);
      if (effectivePricing) {
        pricing = {
          input: effectivePricing.input,
          output: effectivePricing.output,
        };
      }
      const firstProfile = normalizeProfile(
        {
          id: 'prof_1',
          name: geminiPreset.name,
          providerType: 'gemini',
          baseUrl: geminiPreset.baseUrl,
          apiKey: legacy.apiKey,
          model,
          reasoningLevel: legacy.reasoningLevel,
          supportsVision: geminiPreset.supportsVisionDefault,
          enabled: true,
          status: 'idle',
          cooldownUntil: 0,
          lastError: '',
          successCount: 0,
          errorCount: 0,
          pricing,
        },
        0
      );
      return {
        store: {
          profiles: [firstProfile],
          activeProfileId: firstProfile.id,
          disableAutoSwitch: false,
          defaultSeeded: true,
        },
        migratedLegacy: true,
        seededDefault: false,
      };
    }
  }

  const defaultProfile = buildDefaultGeminiWebProfile();
  return {
    store: {
      profiles: [defaultProfile],
      activeProfileId: DEFAULT_GEMINI_WEB_PROFILE_ID,
      disableAutoSwitch: false,
      defaultSeeded: true,
    },
    migratedLegacy: false,
    seededDefault: true,
  };
}

/**
 * Ensure the zero-config default Gemini Web (/u/0) profile is seeded on first install.
 * - Never overwrites existing user profiles.
 * - Never re-creates the default profile if `defaultSeeded === true` and the user deleted all profiles.
 * - Marks `defaultSeeded = true` on upgrade when existing profiles are already present.
 *
 * @returns {Promise<{ profiles: Array<Record<string, any>>, activeProfileId: string, disableAutoSwitch: boolean, defaultSeeded: boolean }>}
 */
export function ensureDefaultProfilesInitialized() {
  return ensureProfilesLoaded();
}

/**
 * Silently populate empty `accountEmail` / `accountTier` fields on matching Gemini Web profile(s)
 * after a live session fetch, test, or successful generation.
 *
 * @param {number} accountIndex
 * @param {string} email
 * @param {string} planTier
 * @param {string} [targetProfileId]
 * @returns {Promise<void>}
 */
async function hydrateGeminiWebProfileMetadata(accountIndex, email, planTier, targetProfileId = '') {
  const cleanEmail = typeof email === 'string' ? email.trim() : '';
  const cleanTier =
    typeof planTier === 'string' && planTier.trim() && planTier.trim().toLowerCase() !== 'unknown'
      ? planTier.trim()
      : '';
  if (!cleanEmail && !cleanTier) {
    return;
  }

  const idx = normalizeGeminiWebAccountIndex(accountIndex);
  await mutateProfilesStore((store) => {
    let changed = false;
    for (const item of store.profiles) {
      if (!isGeminiWebProfile(item)) continue;
      const matchesTarget = targetProfileId
        ? item.id === targetProfileId
        : normalizeGeminiWebAccountIndex(item.accountIndex, item.baseUrl) === idx;
      if (!matchesTarget) continue;

      if (cleanEmail && !item.accountEmail) {
        item.accountEmail = cleanEmail;
        changed = true;
      }
      if (cleanTier && !item.accountTier) {
        item.accountTier = cleanTier;
        changed = true;
      }
      if (changed && item.model === 'auto' && !item.modelLabel) {
        item.modelLabel = 'Авто';
      }
    }
    return { changed };
  });
}

/**
 * Atomically load `qaProfiles` from `chrome.storage.local`, seeding the default Gemini Web (/u/0)
 * profile on first install or migrating legacy `qaSettings` when it contains an API key.
 *
 * @returns {Promise<{ profiles: Array<Record<string, any>>, activeProfileId: string, disableAutoSwitch: boolean, defaultSeeded: boolean }>}
 */
export function ensureProfilesLoaded() {
  const runLoad = async () => {
    const stored =
      (await chrome.storage.local.get([
        STORAGE_KEYS.PROFILES,
        STORAGE_KEYS.SETTINGS,
        STORAGE_KEYS.CUSTOM_PRICING,
      ])) || {};

    const rawProfiles = stored[STORAGE_KEYS.PROFILES];
    const hasProfilesStore =
      rawProfiles && typeof rawProfiles === 'object' && Array.isArray(rawProfiles.profiles);
    const shouldSeedInitial =
      !hasProfilesStore ||
      (!rawProfiles.defaultSeeded && rawProfiles.profiles.length === 0);

    if (shouldSeedInitial) {
      const { store, migratedLegacy, seededDefault } = buildMigratedProfilesStore(stored);
      await chrome.storage.local.set({ [STORAGE_KEYS.PROFILES]: store });
      if (migratedLegacy) {
        const first = store.profiles[0];
        void appendLog(
          'info',
          `Migrated legacy Gemini settings into ${formatProfileLogTag(first)}.`
        );
      } else if (seededDefault) {
        void appendLog(
          'info',
          'Создан профиль по умолчанию: Gemini Web (/u/0, Авто)'
        );
      }
      return store;
    }

    const { profiles, activeProfileId, disableAutoSwitch, expiredAnyCooldown } =
      normalizeProfilesStore(rawProfiles);
    const defaultSeeded = true;
    const normalizedStore = { profiles, activeProfileId, disableAutoSwitch, defaultSeeded };
    if (
      expiredAnyCooldown ||
      rawProfiles.activeProfileId !== activeProfileId ||
      rawProfiles.disableAutoSwitch !== disableAutoSwitch ||
      rawProfiles.defaultSeeded !== true
    ) {
      await chrome.storage.local.set({ [STORAGE_KEYS.PROFILES]: normalizedStore });
    }
    return normalizedStore;
  };

  const next = profilesUpdateChain.then(runLoad, runLoad);
  profilesUpdateChain = next.catch(() => {});
  return next;
}

/**
 * Atomically read-modify-write `qaProfiles` in `chrome.storage.local`.
 * Ensures one-time initialization/migration has occurred before applying `mutator(store)`.
 *
 * @template T
 * @param {(store: { profiles: Array<Record<string, any>>, activeProfileId: string, disableAutoSwitch: boolean, defaultSeeded: boolean }) => { changed?: boolean, value?: T } | void} mutator
 * @returns {Promise<{ store: { profiles: Array<Record<string, any>>, activeProfileId: string, disableAutoSwitch: boolean, defaultSeeded: boolean }, value: T | undefined }>}
 */
function mutateProfilesStore(mutator) {
  const runMutate = async () => {
    const stored =
      (await chrome.storage.local.get([
        STORAGE_KEYS.PROFILES,
        STORAGE_KEYS.SETTINGS,
        STORAGE_KEYS.CUSTOM_PRICING,
      ])) || {};

    const rawProfiles = stored[STORAGE_KEYS.PROFILES];
    const hasProfilesStore =
      rawProfiles && typeof rawProfiles === 'object' && Array.isArray(rawProfiles.profiles);
    const shouldSeedInitial =
      !hasProfilesStore ||
      (!rawProfiles.defaultSeeded && rawProfiles.profiles.length === 0);

    let store;
    let mustPersist = false;
    if (shouldSeedInitial) {
      const migrated = buildMigratedProfilesStore(stored);
      store = migrated.store;
      mustPersist = true;
      if (migrated.seededDefault) {
        void appendLog(
          'info',
          'Создан профиль по умолчанию: Gemini Web (/u/0, Авто)'
        );
      }
    } else {
      const normalized = normalizeProfilesStore(rawProfiles);
      store = {
        profiles: normalized.profiles,
        activeProfileId: normalized.activeProfileId,
        disableAutoSwitch: normalized.disableAutoSwitch,
        defaultSeeded: true,
      };
      if (
        normalized.expiredAnyCooldown ||
        rawProfiles.activeProfileId !== normalized.activeProfileId ||
        rawProfiles.disableAutoSwitch !== normalized.disableAutoSwitch ||
        rawProfiles.defaultSeeded !== true
      ) {
        mustPersist = true;
      }
    }

    const outcome = (typeof mutator === 'function' ? mutator(store) : null) || {};
    const changed = outcome.changed !== false;

    if (changed || mustPersist) {
      await chrome.storage.local.set({ [STORAGE_KEYS.PROFILES]: store });
    }

    return { store, value: outcome.value };
  };

  const next = profilesUpdateChain.then(runMutate, runMutate);
  profilesUpdateChain = next.catch(() => {});
  return next;
}

// ---------------------------------------------------------------------------
// Storage Initialization
// ---------------------------------------------------------------------------

if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onInstalled) {
  chrome.runtime.onInstalled.addListener(async () => {
    try {
      const stored =
        (await chrome.storage.local.get([
          STORAGE_KEYS.SETTINGS,
          STORAGE_KEYS.BUDGET,
          STORAGE_KEYS.LOGS,
          AUTORUN_SETTINGS_STORAGE_KEY,
          AUTORUN_STATE_STORAGE_KEY,
        ])) || {};
      const initialWrite = {};

      if (!stored[STORAGE_KEYS.SETTINGS] || typeof stored[STORAGE_KEYS.SETTINGS] !== 'object') {
        initialWrite[STORAGE_KEYS.SETTINGS] = { ...DEFAULT_SETTINGS };
      } else {
        initialWrite[STORAGE_KEYS.SETTINGS] = normalizeSettings(stored[STORAGE_KEYS.SETTINGS]);
      }

      if (!stored[STORAGE_KEYS.BUDGET] || typeof stored[STORAGE_KEYS.BUDGET] !== 'object') {
        initialWrite[STORAGE_KEYS.BUDGET] = { ...DEFAULT_BUDGET };
      } else {
        initialWrite[STORAGE_KEYS.BUDGET] = normalizeBudget(stored[STORAGE_KEYS.BUDGET]);
      }

      if (!Array.isArray(stored[STORAGE_KEYS.LOGS])) {
        initialWrite[STORAGE_KEYS.LOGS] = [];
      }

      initialWrite[AUTORUN_SETTINGS_STORAGE_KEY] = normalizeAutoRunSettings(
        stored[AUTORUN_SETTINGS_STORAGE_KEY]
      );

      if (!stored[AUTORUN_STATE_STORAGE_KEY] || typeof stored[AUTORUN_STATE_STORAGE_KEY] !== 'object') {
        initialWrite[AUTORUN_STATE_STORAGE_KEY] = normalizeAutoRunState(null);
      }

      await chrome.storage.local.set(initialWrite);
      await ensureDefaultProfilesInitialized();
      await ensureGeminiWebDnrRules();
    } catch (err) {
      console.error('[YaKlass QA] Failed to initialize default storage on install:', err);
    }
  });
}

if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onStartup) {
  chrome.runtime.onStartup.addListener(() => {
    ensureDefaultProfilesInitialized().catch((err) => {
      console.error('[YaKlass QA] Failed to load profiles on startup:', err);
    });
    ensureGeminiWebDnrRules().catch((err) => {
      console.warn('[YaKlass QA] Failed to register Gemini Web DNR rules on startup:', err);
    });
  });
}

if (
  typeof chrome !== 'undefined' &&
  chrome.declarativeNetRequest &&
  typeof chrome.declarativeNetRequest.updateSessionRules === 'function'
) {
  ensureGeminiWebDnrRules().catch(() => {});
}

// ---------------------------------------------------------------------------
// Binary, Base64 & MIME Utilities
// ---------------------------------------------------------------------------

/**
 * Convert an ArrayBuffer or TypedArray/ArrayBufferView to a base64 string using chunked conversion
 * to avoid call-stack overflow on large images.
 *
 * @param {ArrayBuffer | ArrayBufferView} input
 * @returns {string}
 */
export function arrayBufferToBase64(input) {
  if (!input) {
    return '';
  }
  const bytes =
    input instanceof Uint8Array
      ? input
      : ArrayBuffer.isView(input)
        ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
        : new Uint8Array(input);
  if (bytes.byteLength === 0) {
    return '';
  }

  const chunks = [];
  for (let offset = 0; offset < bytes.byteLength; offset += BASE64_CHUNK_SIZE) {
    const slice = bytes.subarray(offset, Math.min(offset + BASE64_CHUNK_SIZE, bytes.byteLength));
    chunks.push(String.fromCharCode.apply(null, slice));
  }
  return btoa(chunks.join(''));
}

/**
 * Decode a base64 string into a Uint8Array safely.
 *
 * @param {string} base64
 * @returns {Uint8Array}
 */
function base64ToUint8Array(base64) {
  const binary = atob(String(base64 || '').replace(/\s+/g, ''));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/**
 * Decode a base64-encoded UTF-8 string (preserving Cyrillic and non-ASCII characters).
 *
 * @param {string} base64
 * @returns {string}
 */
function base64ToUtf8(base64) {
  return new TextDecoder('utf-8', { fatal: false }).decode(base64ToUint8Array(base64));
}

/**
 * Parse a `data:` URL into `{ mimeType, isBase64, payload }`.
 * Handles arbitrary parameters (e.g. `;utf8,`, `;charset=utf-8;base64,`) without
 * catastrophic regex backtracking on large base64 strings.
 *
 * @param {string} dataUrl
 * @returns {{ mimeType: string, isBase64: boolean, payload: string } | null}
 */
function parseDataUrl(dataUrl) {
  if (typeof dataUrl !== 'string') return null;
  const trimmed = dataUrl.trim();
  if (!trimmed.toLowerCase().startsWith('data:')) return null;
  const commaIdx = trimmed.indexOf(',');
  if (commaIdx === -1) return null;

  const header = trimmed.slice(5, commaIdx);
  const payload = trimmed.slice(commaIdx + 1);
  const tokens = header
    .split(';')
    .map((t) => t.trim())
    .filter(Boolean);
  const isBase64 = tokens.some((t) => t.toLowerCase() === 'base64');
  const mimeToken = tokens.find((t) => t.includes('/')) || 'application/octet-stream';

  return {
    mimeType: normalizeMimeType(mimeToken),
    isBase64,
    payload,
  };
}

/**
 * Normalize a MIME type header value (strip parameters, lowercase, map image/jpg -> image/jpeg).
 *
 * @param {string} rawMime
 * @returns {string}
 */
function normalizeMimeType(rawMime) {
  const base = String(rawMime || '')
    .split(';')[0]
    .trim()
    .toLowerCase();
  if (base === 'image/jpg' || base === 'image/pjpeg') {
    return 'image/jpeg';
  }
  if (base === 'image/x-png') {
    return 'image/png';
  }
  return base;
}

/**
 * Sniff common image MIME types from magic bytes and/or URL extension when HTTP headers are generic.
 *
 * @param {Uint8Array} bytes
 * @param {string} [url]
 * @returns {string}
 */
function sniffImageMimeType(bytes, url = '') {
  if (bytes && bytes.length >= 12) {
    // PNG: 89 50 4E 47 0D 0A 1A 0A
    if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
      return 'image/png';
    }
    // JPEG: FF D8 FF
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
      return 'image/jpeg';
    }
    // WEBP: "RIFF"...."WEBP"
    if (
      bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
      bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
    ) {
      return 'image/webp';
    }
    // GIF: "GIF87a" / "GIF89a"
    if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) {
      return 'image/gif';
    }
    // BMP: "BM"
    if (bytes[0] === 0x42 && bytes[1] === 0x4d) {
      return 'image/bmp';
    }
  }

  // Check for text-based SVG signature
  if (bytes && bytes.length >= 4) {
    try {
      const head = new TextDecoder('utf-8', { fatal: false })
        .decode(bytes.subarray(0, Math.min(bytes.length, 512)))
        .trimStart();
      if (/^<svg[\s>]/i.test(head) || (/^<\?xml/i.test(head) && /<svg[\s>]/i.test(head))) {
        return 'image/svg+xml';
      }
    } catch {
      // Ignore decode failure
    }
  }

  // Extension fallback
  const cleanUrl = String(url || '').split(/[?#]/)[0].toLowerCase();
  if (cleanUrl.endsWith('.png')) return 'image/png';
  if (cleanUrl.endsWith('.jpg') || cleanUrl.endsWith('.jpeg')) return 'image/jpeg';
  if (cleanUrl.endsWith('.webp')) return 'image/webp';
  if (cleanUrl.endsWith('.heic')) return 'image/heic';
  if (cleanUrl.endsWith('.heif')) return 'image/heif';
  if (cleanUrl.endsWith('.svg')) return 'image/svg+xml';
  if (cleanUrl.endsWith('.gif')) return 'image/gif';

  return '';
}

/**
 * Attempt to transcode a non-Gemini raster format (e.g. GIF/BMP/AVIF) to PNG
 * using OffscreenCanvas in the Service Worker when available.
 *
 * @param {ArrayBuffer} buffer
 * @param {string} mimeType
 * @returns {Promise<{ mimeType: string, base64: string } | null>}
 */
async function tryTranscodeRasterToPng(buffer, mimeType) {
  if (typeof createImageBitmap !== 'function' || typeof OffscreenCanvas !== 'function') {
    return null;
  }
  try {
    const blob = new Blob([buffer], { type: mimeType });
    const bitmap = await createImageBitmap(blob);
    try {
      const maxDim = 1280;
      const scale = Math.min(1, maxDim / Math.max(1, bitmap.width), maxDim / Math.max(1, bitmap.height));
      const width = Math.max(1, Math.round(bitmap.width * scale));
      const height = Math.max(1, Math.round(bitmap.height * scale));
      const canvas = new OffscreenCanvas(width, height);
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, width, height);
      ctx.drawImage(bitmap, 0, 0, width, height);
      const pngBlob = await canvas.convertToBlob({ type: 'image/png' });
      const pngBuffer = await pngBlob.arrayBuffer();
      return {
        mimeType: 'image/png',
        base64: arrayBufferToBase64(pngBuffer),
      };
    } finally {
      if (typeof bitmap.close === 'function') {
        bitmap.close();
      }
    }
  } catch {
    return null;
  }
}

/**
 * Safely prepare an SVG string for text inclusion rather than crashing Gemini `inlineData`.
 * Returns a concise safe text snippet if within limits, or null if skipped.
 *
 * @param {string} svgText
 * @param {string} mediaId
 * @returns {string | null}
 */
function prepareSafeSvgText(svgText, mediaId) {
  const trimmed = String(svgText || '').trim();
  if (!trimmed || !/<svg[\s>]/i.test(trimmed)) {
    console.warn(`[YaKlass QA] Skipping invalid SVG content for ${mediaId}.`);
    return null;
  }

  // Strip embedded scripts or huge base64 href blobs to keep tokens clean and safe
  const cleaned = trimmed
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (cleaned.length <= MAX_INLINE_SVG_TEXT_CHARS) {
    return cleaned;
  }

  console.warn(
    `[YaKlass QA] SVG ${mediaId} is too large (${cleaned.length} chars) for inline text; skipping image rather than failing request.`
  );
  return null;
}

// ---------------------------------------------------------------------------
// CORS-Safe Media Resolver
// ---------------------------------------------------------------------------

/**
 * Fetch a URL with an abort timeout.
 *
 * @param {string} url
 * @param {RequestInit} init
 * @param {number} timeoutMs
 * @returns {Promise<Response>}
 */
async function fetchWithTimeout(url, init, timeoutMs) {
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    return await fetch(url, {
      ...init,
      ...(controller ? { signal: controller.signal } : {}),
    });
  } finally {
    if (timer !== null) {
      clearTimeout(timer);
    }
  }
}

function delayMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isSvgUrl(urlStr) {
  const cleanUrl = String(urlStr || '').split(/[?#]/)[0].toLowerCase();
  return cleanUrl.endsWith('.svg');
}

/**
 * Fetch a remote image URL with credentials, a 15s AbortController timeout,
 * and 1 automatic retry on timeout, network failure, or HTTP 5xx.
 *
 * @param {string} url
 * @returns {Promise<{ ok: true, response: Response } | { ok: false, reason: string }>}
 */
async function fetchImageWithRetry(url) {
  let lastReason = 'Image fetch failed';

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await fetchWithTimeout(
        url,
        {
          method: 'GET',
          credentials: 'include',
        },
        IMAGE_FETCH_TIMEOUT_MS
      );

      if (response.ok) {
        return { ok: true, response };
      }

      lastReason = `HTTP ${response.status}`;
      if (response.status >= 500 && response.status < 600 && attempt === 0) {
        await delayMs(IMAGE_FETCH_RETRY_DELAY_MS);
        continue;
      }
      return { ok: false, reason: lastReason };
    } catch (err) {
      const isTimeout = Boolean(err && err.name === 'AbortError');
      lastReason = isTimeout
        ? `Image fetch timed out (${IMAGE_FETCH_TIMEOUT_MS}ms)`
        : (err && err.message) || 'Image fetch failed';
      if (attempt === 0) {
        await delayMs(IMAGE_FETCH_RETRY_DELAY_MS);
        continue;
      }
      return {
        ok: false,
        reason: isTimeout ? `${lastReason} after retry` : lastReason,
      };
    }
  }

  return { ok: false, reason: lastReason };
}

/**
 * Resolve a single media item from `payload.mediaItems` into either:
 * - `{ kind: 'inlineData', id, label, marker, alt, nearbyContext, mimeType, base64 }`
 * - `{ kind: 'skipped', id, label, marker, alt, nearbyContext, reason }`
 *
 * Fast path: when `extractor.js` already captured `base64`, use it immediately with zero
 * network requests. Otherwise fetch `url` with `{ credentials: 'include' }`, 15s timeout,
 * and 1 automatic retry on timeout/5xx.
 *
 * @param {Record<string, unknown>} item
 * @param {number} index
 * @returns {Promise<Record<string, unknown>>}
 */
async function resolveSingleMediaItem(item, index) {
  const id = String((item && (item.id || item.label)) || `image_${index}`);
  const label = String((item && (item.label || item.id)) || id);
  const marker = String((item && item.marker) || `[IMAGE: ${label}]`);
  const alt = typeof item?.alt === 'string' ? item.alt.trim() : '';
  const nearbyContext = typeof item?.nearbyContext === 'string' ? item.nearbyContext.trim() : '';

  if (!item || typeof item !== 'object') {
    return { kind: 'skipped', id, label, marker, alt, nearbyContext, reason: 'Invalid media item' };
  }

  // Case 1 (Zero-timeout fast path): Item already provides base64 payload captured by extractor.js
  let existingBase64 =
    typeof item.base64 === 'string' && item.base64.trim()
      ? item.base64.trim()
      : typeof item.data === 'string' && item.data.trim()
        ? item.data.trim()
        : '';
  let existingMime = normalizeMimeType(item.mimeType || '');

  if (!existingBase64 && typeof item.dataUrl === 'string' && item.dataUrl.startsWith('data:')) {
    const parsed = parseDataUrl(item.dataUrl);
    if (parsed && parsed.isBase64 && parsed.payload) {
      existingBase64 = parsed.payload;
      existingMime = existingMime || parsed.mimeType;
    }
  }

  // Also handle data: URLs passed under `item.url`
  if (!existingBase64 && typeof item.url === 'string' && /^data:/i.test(item.url.trim())) {
    const parsed = parseDataUrl(item.url);
    if (parsed) {
      if (parsed.mimeType === 'image/svg+xml') {
        try {
          const svgBytes = parsed.isBase64
            ? base64ToUint8Array(parsed.payload)
            : new TextEncoder().encode(decodeURIComponent(parsed.payload));
          const transcoded = await tryTranscodeRasterToPng(svgBytes.buffer, 'image/svg+xml');
          if (transcoded && transcoded.base64) {
            return {
              kind: 'inlineData',
              id,
              label,
              marker,
              alt,
              nearbyContext,
              mimeType: transcoded.mimeType,
              base64: transcoded.base64,
            };
          }
        } catch {
          // Fall through to error skip below
        }
        return {
          kind: 'skipped',
          id,
          label,
          marker,
          alt,
          nearbyContext,
          reason: 'SVG data URL could not be rasterized to PNG',
        };
      }
      if (parsed.isBase64 && parsed.payload) {
        existingBase64 = parsed.payload;
        existingMime = parsed.mimeType;
      }
    }
  }

  if (existingBase64) {
    if (!existingMime) {
      try {
        existingMime = sniffImageMimeType(base64ToUint8Array(existingBase64)) || 'image/png';
      } catch {
        existingMime = 'image/png';
      }
    }

    if (existingMime === 'image/svg+xml') {
      try {
        const bytes = base64ToUint8Array(existingBase64);
        const transcoded = await tryTranscodeRasterToPng(bytes.buffer, 'image/svg+xml');
        if (transcoded && transcoded.base64) {
          return {
            kind: 'inlineData',
            id,
            label,
            marker,
            alt,
            nearbyContext,
            mimeType: transcoded.mimeType,
            base64: transcoded.base64,
          };
        }
      } catch {
        // Fall through to clear error
      }
      return {
        kind: 'skipped',
        id,
        label,
        marker,
        alt,
        nearbyContext,
        reason: 'Unsupported inline image/svg+xml could not be rasterized to PNG',
      };
    }

    if (SUPPORTED_INLINE_IMAGE_MIMES.has(existingMime)) {
      return {
        kind: 'inlineData',
        id,
        label,
        marker,
        alt,
        nearbyContext,
        mimeType: existingMime,
        base64: existingBase64,
      };
    }

    // Attempt PNG transcoding for other inline raster formats (e.g. GIF/BMP/AVIF)
    if (existingMime.startsWith('image/')) {
      try {
        const bytes = base64ToUint8Array(existingBase64);
        if (bytes.byteLength > 0 && bytes.byteLength <= MAX_IMAGE_BYTES) {
          const transcoded = await tryTranscodeRasterToPng(bytes.buffer, existingMime);
          if (transcoded && transcoded.base64) {
            return {
              kind: 'inlineData',
              id,
              label,
              marker,
              alt,
              nearbyContext,
              mimeType: transcoded.mimeType,
              base64: transcoded.base64,
            };
          }
        }
      } catch {
        // Fall through to skip
      }
    }

    console.warn(`[YaKlass QA] Skipping ${label} with unsupported inline MIME type "${existingMime}".`);
    return {
      kind: 'skipped',
      id,
      label,
      marker,
      alt,
      nearbyContext,
      reason: `Unsupported MIME type: ${existingMime}`,
    };
  }

  if (item.type === 'svg_error' || item.type === 'canvas_error') {
    const reason = String(item.error || item.type);
    console.warn(`[YaKlass QA] Skipping ${label} due to extraction error: ${reason}`);
    return { kind: 'skipped', id, label, marker, alt, nearbyContext, reason };
  }

  // Case 2: Remote URL fallback — fetch from Service Worker with credentials, 15s timeout & 1 retry
  if (item.type === 'url' || (typeof item.url === 'string' && item.url.trim())) {
    const rawUrl = String(item.url || '').trim();
    if (!/^https?:\/\//i.test(rawUrl)) {
      console.warn(`[YaKlass QA] Skipping ${label}: unsupported URL scheme "${rawUrl.slice(0, 32)}".`);
      return { kind: 'skipped', id, label, marker, alt, nearbyContext, reason: 'Unsupported URL scheme' };
    }

    const fetchOutcome = await fetchImageWithRetry(rawUrl);
    if (!fetchOutcome.ok) {
      console.warn(`[YaKlass QA] Image fetch failed for ${label} (${rawUrl}): ${fetchOutcome.reason}`);
      return {
        kind: 'skipped',
        id,
        label,
        marker,
        alt,
        nearbyContext,
        reason: `${fetchOutcome.reason} (${rawUrl})`,
      };
    }

    try {
      const response = fetchOutcome.response;
      const contentLength = Number(response.headers.get('content-length') || '0');
      if (Number.isFinite(contentLength) && contentLength > MAX_IMAGE_BYTES) {
        console.warn(`[YaKlass QA] Skipping ${label}: image exceeds ${MAX_IMAGE_BYTES} bytes (${contentLength}).`);
        return {
          kind: 'skipped',
          id,
          label,
          marker,
          alt,
          nearbyContext,
          reason: `Image exceeds maximum size limit (${contentLength} bytes)`,
        };
      }

      const buffer = await response.arrayBuffer();
      if (buffer.byteLength === 0) {
        console.warn(`[YaKlass QA] Skipping ${label}: empty response body.`);
        return { kind: 'skipped', id, label, marker, alt, nearbyContext, reason: `Empty image response (${rawUrl})` };
      }
      if (buffer.byteLength > MAX_IMAGE_BYTES) {
        console.warn(`[YaKlass QA] Skipping ${label}: downloaded image exceeds ${MAX_IMAGE_BYTES} bytes.`);
        return {
          kind: 'skipped',
          id,
          label,
          marker,
          alt,
          nearbyContext,
          reason: `Image exceeds maximum size limit (${buffer.byteLength} bytes)`,
        };
      }

      const bytes = new Uint8Array(buffer);
      let mimeType = normalizeMimeType(response.headers.get('content-type') || '');
      if (!mimeType || mimeType === 'application/octet-stream' || mimeType === 'binary/octet-stream') {
        mimeType = sniffImageMimeType(bytes, rawUrl);
      }

      // Handle fetched SVG safely: convert via OffscreenCanvas if possible, otherwise fail cleanly
      // without sending unsupported image/svg+xml bytes to the LLM.
      const detectedSvg =
        mimeType === 'image/svg+xml' ||
        isSvgUrl(rawUrl) ||
        sniffImageMimeType(bytes, rawUrl) === 'image/svg+xml';
      if (detectedSvg) {
        const transcoded = await tryTranscodeRasterToPng(buffer, 'image/svg+xml');
        if (transcoded && transcoded.base64) {
          return {
            kind: 'inlineData',
            id,
            label,
            marker,
            alt,
            nearbyContext,
            mimeType: transcoded.mimeType,
            base64: transcoded.base64,
          };
        }
        const svgErr = `SVG image could not be converted to PNG via OffscreenCanvas (${rawUrl})`;
        console.warn(`[YaKlass QA] ${label}: ${svgErr}`);
        return { kind: 'skipped', id, label, marker, alt, nearbyContext, reason: svgErr };
      }

      if (SUPPORTED_INLINE_IMAGE_MIMES.has(mimeType)) {
        return {
          kind: 'inlineData',
          id,
          label,
          marker,
          alt,
          nearbyContext,
          mimeType,
          base64: arrayBufferToBase64(bytes),
        };
      }

      // Attempt PNG transcoding for other raster image formats (e.g. GIF, BMP, AVIF)
      if (mimeType.startsWith('image/')) {
        const transcoded = await tryTranscodeRasterToPng(buffer, mimeType);
        if (transcoded && transcoded.base64) {
          return {
            kind: 'inlineData',
            id,
            label,
            marker,
            alt,
            nearbyContext,
            mimeType: transcoded.mimeType,
            base64: transcoded.base64,
          };
        }
      }

      console.warn(`[YaKlass QA] Skipping ${label}: unsupported fetched MIME type "${mimeType || 'unknown'}".`);
      return {
        kind: 'skipped',
        id,
        label,
        marker,
        alt,
        nearbyContext,
        reason: `Unsupported MIME type: ${mimeType || 'unknown'} (${rawUrl})`,
      };
    } catch (err) {
      const reason = (err && err.message) || 'Image body decode failed';
      console.warn(`[YaKlass QA] Skipping ${label} (${rawUrl}): ${reason}`);
      return { kind: 'skipped', id, label, marker, alt, nearbyContext, reason: `${reason} (${rawUrl})` };
    }
  }

  return { kind: 'skipped', id, label, marker, alt, nearbyContext, reason: 'No usable image data or URL' };
}

/**
 * Resolve `payload.mediaItems` concurrently while preserving DOM order, capping
 * total `inlineData` image parts at `MAX_IMAGE_PARTS`, and tracking `imageStats`.
 *
 * @param {Array<Record<string, unknown>>} mediaItems
 * @param {number} [maxImages]
 * @returns {Promise<{
 *   resolvedParts: Array<Record<string, unknown>>,
 *   summary: Array<Record<string, unknown>>,
 *   imageStats: { total: number, attached: number, failed: number, errors: string[] }
 * }>}
 */
export async function resolveMediaItems(mediaItems, maxImages = MAX_IMAGE_PARTS) {
  if (!Array.isArray(mediaItems) || mediaItems.length === 0) {
    return {
      resolvedParts: [],
      summary: [],
      imageStats: { total: 0, attached: 0, failed: 0, errors: [] },
    };
  }

  const cap = Number.isFinite(Number(maxImages))
    ? Math.max(0, Math.floor(Number(maxImages)))
    : MAX_IMAGE_PARTS;
  const settled = await Promise.all(
    mediaItems.map((item, idx) =>
      resolveSingleMediaItem(item, idx).catch((err) => {
        const label = String((item && (item.label || item.id)) || `image_${idx}`);
        return {
          kind: 'skipped',
          id: label,
          label,
          marker: String((item && item.marker) || `[IMAGE: ${label}]`),
          alt: typeof item?.alt === 'string' ? item.alt.trim() : '',
          nearbyContext: typeof item?.nearbyContext === 'string' ? item.nearbyContext.trim() : '',
          reason: err && err.message ? err.message : 'Unexpected image resolution error',
        };
      })
    )
  );

  const resolvedParts = [];
  const summary = [];
  const imageStats = {
    total: mediaItems.length,
    attached: 0,
    failed: 0,
    errors: [],
  };
  let inlineImageCount = 0;

  for (const result of settled) {
    const baseSummary = {
      id: result.id,
      label: result.label || result.id,
      marker: result.marker,
      alt: result.alt,
      ...(result.nearbyContext ? { nearbyContext: result.nearbyContext } : {}),
    };

    if (result.kind === 'inlineData') {
      if (inlineImageCount < cap) {
        inlineImageCount++;
        imageStats.attached++;
        resolvedParts.push(result);
        summary.push({
          ...baseSummary,
          status: 'attached',
          mimeType: result.mimeType,
        });
      } else {
        const capReason = `Image cap (${cap}) reached`;
        console.warn(`[YaKlass QA] ${capReason}; skipping ${result.label || result.id}.`);
        imageStats.failed++;
        imageStats.errors.push(`${result.label || result.id}: ${capReason}`);
        summary.push({
          ...baseSummary,
          status: 'skipped_cap',
        });
      }
    } else if (result.kind === 'svgText') {
      resolvedParts.push(result);
      imageStats.attached++;
      summary.push({
        ...baseSummary,
        status: 'attached_svg_text',
      });
    } else {
      const reason = result.reason || 'Failed to load image';
      imageStats.failed++;
      imageStats.errors.push(`${result.label || result.id}: ${reason}`);
      summary.push({
        ...baseSummary,
        status: 'unavailable',
        reason,
      });
    }
  }

  return { resolvedParts, summary, imageStats };
}

// ---------------------------------------------------------------------------
// Prompt Construction & Response Normalization
// ---------------------------------------------------------------------------

/**
 * Extract resolved raster images from `resolveMediaItems()` into the provider
 * contract `{ label, nearbyContext, alt, mimeType, base64 }[]`.
 *
 * @param {{ resolvedParts?: Array<Record<string, any>> } | null | undefined} mediaResult
 * @returns {Array<{ label: string, nearbyContext: string, alt: string, mimeType: string, base64: string }>}
 */
export function extractResolvedImages(mediaResult) {
  if (!mediaResult || !Array.isArray(mediaResult.resolvedParts)) {
    return [];
  }
  const images = [];
  for (const part of mediaResult.resolvedParts) {
    if (part && part.kind === 'inlineData' && part.mimeType && part.base64) {
      images.push({
        label: String(part.label || part.id || `image_${images.length}`),
        nearbyContext: typeof part.nearbyContext === 'string' ? part.nearbyContext.trim() : '',
        alt: typeof part.alt === 'string' ? part.alt.trim() : '',
        mimeType: part.mimeType,
        base64: part.base64,
      });
    }
  }
  return images;
}

/**
 * Build the structured user prompt text for any LLM provider, including
 * `attachedMedia` metadata and any safe inline SVG text fallbacks.
 *
 * @param {Record<string, unknown>} payload
 * @param {{ resolvedParts?: Array<Record<string, any>>, summary?: Array<Record<string, any>> } | null | undefined} mediaResult
 * @returns {string}
 */
export function buildUserPromptText(payload, mediaResult) {
  const structuredTask = {
    pageTitle: typeof payload.pageTitle === 'string' ? payload.pageTitle : '',
    promptText: typeof payload.promptText === 'string' ? payload.promptText : '',
    fields: Array.isArray(payload.fields) ? payload.fields : [],
    dragItems: Array.isArray(payload.dragItems) ? payload.dragItems : [],
    dropZones: Array.isArray(payload.dropZones) ? payload.dropZones : [],
  };

  if (mediaResult && Array.isArray(mediaResult.summary) && mediaResult.summary.length > 0) {
    structuredTask.attachedMedia = mediaResult.summary;
  }

  const sections = [
    'Analyze the following extracted interactive exercise and return ONLY JSON matching the schema.',
    'Any [IMAGE: image_N] markers in the text, fields, or dragItems correspond to the labeled media parts attached below.',
    '',
    JSON.stringify(structuredTask, null, 2),
  ];

  if (mediaResult && Array.isArray(mediaResult.resolvedParts)) {
    for (const part of mediaResult.resolvedParts) {
      if (part && part.kind === 'svgText' && part.svgText) {
        const labelPrefix = part.alt
          ? `Media ${part.marker} (id: ${part.id}, alt: "${part.alt}"):`
          : `Media ${part.marker} (id: ${part.id}):`;
        sections.push('', `${labelPrefix}\nSVG markup:\n${part.svgText}`);
      }
    }
  }

  return sections.join('\n');
}

/**
 * Normalize a parsed LLM JSON response into the canonical exercise answer contract.
 *
 * @param {Record<string, any>} parsed
 * @returns {{ answers: any[], dragActions: any[], reorderActions: any[], explanation: string }}
 */
function normalizeAnalysisPayload(parsed) {
  const src = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  return {
    answers: Array.isArray(src.answers) ? src.answers : [],
    dragActions: Array.isArray(src.dragActions) ? src.dragActions : [],
    reorderActions: Array.isArray(src.reorderActions) ? src.reorderActions : [],
    explanation: typeof src.explanation === 'string' ? src.explanation : '',
  };
}

// ---------------------------------------------------------------------------
// Real-Time Atomic Budget & Cost Tracking
// ---------------------------------------------------------------------------

function normalizeBudgetRecord(raw) {
  return normalizeBudget(raw);
}

function computeTotalTokens(usageMetadata) {
  if (!usageMetadata || typeof usageMetadata !== 'object') {
    return 0;
  }
  const reportedTotal = Number(usageMetadata.totalTokenCount);
  if (Number.isFinite(reportedTotal) && reportedTotal > 0) {
    return Math.floor(reportedTotal);
  }
  const prompt = Math.max(0, Number(usageMetadata.promptTokenCount) || 0);
  const candidates = Math.max(0, Number(usageMetadata.candidatesTokenCount) || 0);
  const thoughts = Math.max(0, Number(usageMetadata.thoughtsTokenCount) || 0);
  return Math.floor(prompt + candidates + thoughts);
}

function formatCostForLog(cost) {
  const num = Number(cost);
  if (!Number.isFinite(num) || num <= 0) {
    return '0.0000';
  }
  return num < 0.0001 ? num.toFixed(6) : num.toFixed(4);
}

/**
 * Atomically read, update, and persist `qaBudget` in `chrome.storage.local`.
 * Calculates cost using `profilePricing` first (falling back to `qaCustomPricing` / `MODEL_PRICING`
 * via `pricing.js`), subtracts `cost` from `remaining` (clamped >= 0), increments `totalSpent`
 * and `requestCount`, and updates `lastCost`.
 *
 * @param {string} model
 * @param {Record<string, number> | null | undefined} usageMetadata
 * @param {Record<string, { input?: number | null, output?: number | null }> | null | undefined} [customPricing]
 * @param {{ input?: number | null, output?: number | null } | null | undefined} [profilePricing]
 * @returns {Promise<{ cost: number, unknownPricing: boolean, remaining: number, totalBudget: number, totalSpent: number, totalTokens: number, requestCount: number }>}
 */
export function updateBudgetAfterRequest(
  model,
  usageMetadata,
  customPricing = undefined,
  profilePricing = null,
  options = {}
) {
  const isZeroCost = Boolean(options && options.isZeroCost);
  const totalTokens = isZeroCost ? 0 : computeTotalTokens(usageMetadata);

  const runUpdate = async () => {
    const keysToFetch =
      customPricing === undefined
        ? [STORAGE_KEYS.BUDGET, STORAGE_KEYS.CUSTOM_PRICING]
        : [STORAGE_KEYS.BUDGET];
    const stored = (await chrome.storage.local.get(keysToFetch)) || {};
    const effectiveCustomPricing =
      customPricing === undefined ? stored[STORAGE_KEYS.CUSTOM_PRICING] : customPricing;

    const rawCost = isZeroCost
      ? 0
      : calculateProfileRequestCost(
          model,
          usageMetadata,
          profilePricing,
          effectiveCustomPricing
        );
    const cost = Number.isFinite(rawCost) && rawCost >= 0 ? rawCost : 0;
    const unknownPricing = isZeroCost
      ? false
      : getEffectiveProfilePricing(model, profilePricing, effectiveCustomPricing) === null;
    const current = normalizeBudgetRecord(stored[STORAGE_KEYS.BUDGET]);

    const nextRemaining = Math.max(0, current.remaining - cost);
    const nextTotalSpent = current.totalSpent + cost;

    const updated = {
      remaining: nextRemaining,
      totalBudget: current.totalBudget,
      totalSpent: nextTotalSpent,
      totalBudgetUsd: current.totalBudget,
      totalSpentUsd: nextTotalSpent,
      requestCount: current.requestCount + 1,
      lastCost: cost,
      lastRequestCostUsd: cost,
      lastRequestUnknownPricing: unknownPricing,
    };

    await chrome.storage.local.set({ [STORAGE_KEYS.BUDGET]: updated });

    return {
      cost,
      unknownPricing,
      remaining: updated.remaining,
      totalBudget: updated.totalBudget,
      totalSpent: updated.totalSpent,
      totalTokens,
      requestCount: updated.requestCount,
    };
  };

  // Serialize updates through the promise chain to prevent concurrent read-modify-write races
  const next = budgetUpdateChain.then(runUpdate, runUpdate);
  budgetUpdateChain = next.catch(() => {});
  return next;
}

// ---------------------------------------------------------------------------
// Routing Metadata & Failover Helpers
// ---------------------------------------------------------------------------

/**
 * Return enabled profiles that are ready to run (either `gemini_web` browser session or a non-empty API key),
 * preserving `profiles` order.
 *
 * @param {Array<Record<string, any>>} profiles
 * @returns {Array<Record<string, any>>}
 */
function getEnabledConfiguredProfiles(profiles) {
  if (!Array.isArray(profiles)) {
    return [];
  }
  return profiles.filter((p) => isProfileConfigured(p));
}

/**
 * Build the wrapped candidate order starting at `activeProfileId` and wrapping around `profiles`,
 * filtered to enabled profiles with a non-empty API key.
 *
 * @param {Array<Record<string, any>>} profiles
 * @param {string} activeProfileId
 * @returns {Array<Record<string, any>>}
 */
function buildWrappedEnabledCandidates(profiles, activeProfileId) {
  if (!Array.isArray(profiles) || profiles.length === 0) {
    return [];
  }
  const startIdx = profiles.findIndex((p) => p && p.id === activeProfileId);
  const pivot = startIdx >= 0 ? startIdx : 0;
  const wrapped = [...profiles.slice(pivot), ...profiles.slice(0, pivot)];
  return getEnabledConfiguredProfiles(wrapped);
}

/**
 * Construct `routeMeta` describing the active provider and any failover switches.
 *
 * @param {Array<Record<string, any>>} profiles
 * @param {Record<string, any> | null | undefined} activeProfile
 * @param {Array<{ from: string, to: string, reason: string }>} [switches]
 * @returns {{
 *   activeProfileId: string,
 *   activeName: string,
 *   activeModel: string,
 *   providerType: string,
 *   activeIndex: number,
 *   totalEnabled: number,
 *   switches: Array<{ from: string, to: string, reason: string }>,
 * }}
 */
function buildRouteMeta(profiles, activeProfile, switches = []) {
  const enabledList = getEnabledConfiguredProfiles(profiles);
  const totalEnabled = enabledList.length;
  const activeId = activeProfile && activeProfile.id ? activeProfile.id : '';
  const activeIndex = activeId ? enabledList.findIndex((item) => item.id === activeId) : -1;

  return {
    activeProfileId: activeId,
    activeName: activeProfile && activeProfile.name ? activeProfile.name : '',
    activeModel: activeProfile && activeProfile.model ? activeProfile.model : '',
    providerType: activeProfile && activeProfile.providerType ? activeProfile.providerType : '',
    activeIndex,
    totalEnabled,
    switches,
  };
}

/**
 * Classify a non-429 / non-401 / non-403 provider failure into a short reason label.
 *
 * @param {number} httpStatus
 * @param {string} errorMessage
 * @returns {string}
 */
function classifyGeneralFailureReason(httpStatus, errorMessage) {
  if (httpStatus >= 400) {
    return `HTTP ${httpStatus}`;
  }
  if (httpStatus === 200) {
    return /json/i.test(errorMessage || '') ? 'JSON parse error' : 'Invalid response';
  }
  if (/timed?\s*out/i.test(errorMessage || '')) {
    return 'Timeout';
  }
  return 'Network error';
}

/**
 * Determine whether a provider failure is temporarily recoverable (429, 5xx, timeout,
 * network error, or parse error). HTTP 401/403 keys are NEVER marked recoverable.
 *
 * @param {number} httpStatus
 * @param {string} errorMessage
 * @returns {boolean}
 */
function isRecoverableProviderFailure(httpStatus, errorMessage) {
  if (httpStatus === 401 || httpStatus === 403) {
    return false;
  }
  if (httpStatus === 429) {
    return true;
  }
  if (httpStatus >= 500 && httpStatus < 600) {
    return true;
  }
  if (httpStatus === 0 || httpStatus === 200) {
    return true;
  }
  if (/timed?\s*out|network|fetch|parse|json|rate\s*limit|overloaded|unavailable/i.test(errorMessage || '')) {
    return true;
  }
  return false;
}

/**
 * Build structured `failureMeta` for `RUN_ANALYSIS` failure responses.
 *
 * @param {Array<Record<string, any>>} enabledProfiles
 * @param {Array<Record<string, any>>} eligibleProfiles
 * @param {Array<{ profileId: string, httpStatus: number, recoverable: boolean }>} attemptedOutcomes
 * @param {number} [now]
 * @returns {{
 *   allInvalid: boolean,
 *   allRateLimited: boolean,
 *   hasRecoverable: boolean,
 *   earliestCooldownMs: number,
 *   enabledCount: number,
 *   invalidCount: number,
 * }}
 */
function buildFailureMeta(enabledProfiles, eligibleProfiles, attemptedOutcomes = [], now = Date.now()) {
  const enabledList = Array.isArray(enabledProfiles) ? enabledProfiles : [];
  const eligibleList = Array.isArray(eligibleProfiles) && eligibleProfiles.length > 0
    ? eligibleProfiles
    : enabledList;

  const enabledCount = enabledList.length;
  const invalidCount = enabledList.filter((p) => p && p.status === 'invalid').length;

  if (enabledCount === 0) {
    return {
      allInvalid: false,
      allRateLimited: false,
      hasRecoverable: false,
      earliestCooldownMs: 0,
      enabledCount: 0,
      invalidCount: 0,
    };
  }

  const allInvalid =
    eligibleList.length > 0 && eligibleList.every((p) => p && p.status === 'invalid');

  let earliestCooldownMs = 0;
  for (const p of eligibleList) {
    if (p && p.status === 'cooldown' && Number(p.cooldownUntil) > now) {
      const rem = Math.max(0, Math.floor(Number(p.cooldownUntil) - now));
      if (earliestCooldownMs === 0 || rem < earliestCooldownMs) {
        earliestCooldownMs = rem;
      }
    }
  }

  const outcomes = Array.isArray(attemptedOutcomes) ? attemptedOutcomes : [];
  const allRateLimited =
    !allInvalid &&
    ((outcomes.length > 0 && outcomes.every((o) => o && o.httpStatus === 429)) ||
      (outcomes.length === 0 &&
        eligibleList.length > 0 &&
        eligibleList.every((p) => p && p.status === 'cooldown')));

  const hasRecoverable =
    !allInvalid &&
    (outcomes.some((o) => Boolean(o && o.recoverable)) ||
      eligibleList.some((p) => p && p.status === 'cooldown'));

  return {
    allInvalid,
    allRateLimited,
    hasRecoverable,
    earliestCooldownMs,
    enabledCount,
    invalidCount,
  };
}

// ---------------------------------------------------------------------------
// Persistent Answer Note (`qaLastAnswerNote`)
// ---------------------------------------------------------------------------

/**
 * Persist the latest analysis result / Answer Note to `chrome.storage.local.qaLastAnswerNote`
 * so the user can always open and read it from the Shadow DOM drawer at any time.
 *
 * @param {Record<string, unknown>} note
 * @returns {Promise<Record<string, any>>}
 */
export async function saveLastAnswerNote(note) {
  const rawStats = note && note.imageStats && typeof note.imageStats === 'object' ? note.imageStats : null;
  const record = {
    ts: Number(note && note.ts) || Date.now(),
    url: typeof note?.url === 'string' ? note.url : '',
    ok: Boolean(note && note.ok),
    providerName: typeof note?.providerName === 'string' ? note.providerName : '',
    model: typeof note?.model === 'string' ? note.model : '',
    explanation: typeof note?.explanation === 'string' ? note.explanation : '',
    answers: Array.isArray(note?.answers) ? note.answers : [],
    dragActions: Array.isArray(note?.dragActions) ? note.dragActions : [],
    reorderActions: Array.isArray(note?.reorderActions) ? note.reorderActions : [],
    failedFields: Array.isArray(note?.failedFields) ? note.failedFields : [],
    imageStats: rawStats
      ? {
          total: Number(rawStats.total) || 0,
          attached: Number(rawStats.attached) || 0,
          failed: Number(rawStats.failed) || 0,
          errors: Array.isArray(rawStats.errors) ? rawStats.errors.map((e) => redactSecrets(e)) : [],
        }
      : { total: 0, attached: 0, failed: 0, errors: [] },
    error: typeof note?.error === 'string' ? redactSecrets(note.error) : '',
  };

  if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
    try {
      await chrome.storage.local.set({ [LAST_ANSWER_NOTE_STORAGE_KEY]: record });
    } catch (err) {
      console.error('[YaKlass QA] Failed to persist qaLastAnswerNote:', err);
    }
  }
  return record;
}

// ---------------------------------------------------------------------------
// Main Vision-Aware Multi-Provider Analysis Orchestrator
// ---------------------------------------------------------------------------

/**
 * Execute the full multi-provider analysis pipeline for a `RUN_ANALYSIS` message payload.
 *
 * @param {Record<string, unknown>} payload
 * @param {{ tabUrl?: string }} [context]
 */
export async function handleRunAnalysis(payload, context = {}) {
  const switches = [];
  let storeSnapshot = { profiles: [], activeProfileId: '', disableAutoSwitch: false };
  let imageStats = { total: 0, attached: 0, failed: 0, errors: [] };
  const taskUrl =
    (payload && typeof payload.url === 'string' && payload.url.trim()) ||
    (context && typeof context.tabUrl === 'string' && context.tabUrl.trim()) ||
    '';

  try {
    if (!payload || typeof payload !== 'object') {
      const errMsg = 'Missing or invalid exercise payload for analysis.';
      await saveLastAnswerNote({
        ts: Date.now(),
        url: taskUrl,
        ok: false,
        providerName: '',
        model: '',
        explanation: '',
        answers: [],
        dragActions: [],
        reorderActions: [],
        failedFields: [],
        imageStats,
        error: errMsg,
      });
      return {
        ok: false,
        error: errMsg,
        details: '',
        imageStats,
        failureMeta: buildFailureMeta([], [], []),
        routeMeta: buildRouteMeta([], null, switches),
      };
    }

    // 1. Load & migrate multi-provider profiles from chrome.storage.local
    storeSnapshot = await ensureProfilesLoaded();
    const isAutoSwitchDisabled = storeSnapshot.disableAutoSwitch === true;
    const enabledAny = storeSnapshot.profiles.filter((p) => p && p.enabled !== false);
    const enabledWrapped = buildWrappedEnabledCandidates(
      storeSnapshot.profiles,
      storeSnapshot.activeProfileId
    );

    if (enabledAny.length === 0) {
      const noProviderMsg =
        'Все API-провайдеры отключены. Включите хотя бы один в настройках.';
      await appendLog('error', noProviderMsg);
      await saveLastAnswerNote({
        ts: Date.now(),
        url: taskUrl,
        ok: false,
        providerName: '',
        model: '',
        explanation: '',
        answers: [],
        dragActions: [],
        reorderActions: [],
        failedFields: [],
        imageStats,
        error: noProviderMsg,
      });
      return {
        ok: false,
        error: noProviderMsg,
        details: '',
        imageStats,
        failureMeta: {
          enabledCount: 0,
          allInvalid: false,
          allRateLimited: false,
          hasRecoverable: false,
          earliestCooldownMs: 0,
          invalidCount: 0,
        },
        routeMeta: buildRouteMeta(storeSnapshot.profiles, null, switches),
      };
    }

    let lockedProfile = null;
    if (isAutoSwitchDisabled) {
      lockedProfile =
        enabledAny.find((p) => p.id === storeSnapshot.activeProfileId) ||
        enabledWrapped[0] ||
        enabledAny[0] ||
        null;

      if (!lockedProfile || !isProfileConfigured(lockedProfile)) {
        const missingKeyMsg = lockedProfile
          ? `🔒 Auto-Switch отключён: у активного провайдера "${lockedProfile.name}" не указан API-ключ.`
          : 'Все API-провайдеры отключены. Включите хотя бы один в настройках.';
        await appendLog('error', missingKeyMsg);
        const savedNote = await saveLastAnswerNote({
          ts: Date.now(),
          url: taskUrl,
          ok: false,
          providerName: lockedProfile?.name || '',
          model: lockedProfile?.model || '',
          explanation: '',
          answers: [],
          dragActions: [],
          reorderActions: [],
          failedFields: [],
          imageStats,
          error: missingKeyMsg,
        });
        return {
          ok: false,
          error: missingKeyMsg,
          details: '',
          imageStats,
          note: savedNote,
          failureMeta: {
            enabledCount: enabledWrapped.length,
            allInvalid: false,
            allRateLimited: false,
            hasRecoverable: false,
            earliestCooldownMs: 0,
            invalidCount: 0,
          },
          routeMeta: buildRouteMeta(storeSnapshot.profiles, lockedProfile, switches),
        };
      }
    } else if (enabledWrapped.length === 0) {
      const noProviderMsg =
        'Все API-провайдеры отключены. Включите хотя бы один в настройках.';
      await appendLog('error', noProviderMsg);
      await saveLastAnswerNote({
        ts: Date.now(),
        url: taskUrl,
        ok: false,
        providerName: '',
        model: '',
        explanation: '',
        answers: [],
        dragActions: [],
        reorderActions: [],
        failedFields: [],
        imageStats,
        error: noProviderMsg,
      });
      return {
        ok: false,
        error: noProviderMsg,
        details: '',
        imageStats,
        failureMeta: {
          enabledCount: 0,
          allInvalid: false,
          allRateLimited: false,
          hasRecoverable: false,
          earliestCooldownMs: 0,
          invalidCount: 0,
        },
        routeMeta: buildRouteMeta(storeSnapshot.profiles, null, switches),
      };
    }

    // 2. Resolve media items safely (fast path for DOM-captured base64 + CORS-safe fallback fetch)
    const mediaResult = await resolveMediaItems(payload.mediaItems, MAX_IMAGE_PARTS);
    imageStats = mediaResult.imageStats || { total: 0, attached: 0, failed: 0, errors: [] };
    if (imageStats.total > 0) {
      if (imageStats.failed === 0) {
        await appendLog(
          'info',
          `Attached ${imageStats.attached}/${imageStats.total} task image(s)`
        );
      } else {
        await appendLog(
          'warn',
          `Attached ${imageStats.attached}/${imageStats.total} task image(s) (${imageStats.failed} failed)`,
          imageStats.errors.join('\n')
        );
      }
    }

    const resolvedImages = extractResolvedImages(mediaResult);
    const hasImages = resolvedImages.length > 0;
    const userPromptText = buildUserPromptText(payload, mediaResult);

    // 3. Vision-aware candidate filtering & Auto-Switch Lock handling
    const now = Date.now();
    let sendImages = false;
    let visionEligible = [];
    let attemptList = [];
    let hasHealthy = true;

    if (isAutoSwitchDisabled && lockedProfile) {
      // Strictly 1-item candidate list: NEVER switch to another provider (not for errors, Vision, cooldown, or invalid).
      if (hasImages && lockedProfile.supportsVision === false) {
        sendImages = false;
        await appendLog(
          'warn',
          `🔒 Auto-Switch LOCKED: ${lockedProfile.name} (${lockedProfile.model}) is text-only (supportsVision=false). Sending text-only without ${resolvedImages.length} image(s) instead of switching providers.`
        );
      } else {
        sendImages = hasImages;
      }
      visionEligible = [lockedProfile];
      attemptList = [lockedProfile];
      hasHealthy = lockedProfile.status !== 'invalid' && !(lockedProfile.cooldownUntil > now);
      await appendLog(
        'info',
        `🔒 Auto-Switch LOCKED: routing strictly to ${formatProfileLogTag(lockedProfile)} (no failover)`
      );
    } else {
      const hasAnyVisionProvider = enabledWrapped.some((p) => p.supportsVision !== false);
      sendImages = hasImages && hasAnyVisionProvider;

      if (hasImages && !hasAnyVisionProvider) {
        await appendLog(
          'warn',
          `No vision-capable provider is enabled; falling back to text-only mode (omitting ${resolvedImages.length} image(s)).`
        );
      }

      visionEligible = sendImages
        ? enabledWrapped.filter((p) => p.supportsVision !== false)
        : enabledWrapped;

      // 4. Health & cooldown filtering (never hammer invalid 401/403 keys when cooldown/healthy exist or all are invalid)
      const healthyCandidates = visionEligible.filter(
        (p) => p.status !== 'invalid' && !(p.cooldownUntil > now)
      );
      hasHealthy = healthyCandidates.length > 0;

      if (hasHealthy) {
        attemptList = healthyCandidates;
      } else {
        const cooldownCandidates = visionEligible.filter((p) => p.status !== 'invalid');
        if (cooldownCandidates.length > 0) {
          attemptList = cooldownCandidates;
          await appendLog(
            'warn',
            'All eligible providers are currently in cooldown; attempting cooldown fallback candidates (skipping invalid 401/403 keys).'
          );
        } else {
          // Every eligible provider is marked invalid (401/403): do not hammer rejected keys
          const allInvalidMsg =
            'All enabled API keys are marked invalid (401/403). Check your keys or reset statuses in the popup.';
          await appendLog('error', allInvalidMsg);
          const fallbackActive =
            enabledWrapped.find((p) => p.id === storeSnapshot.activeProfileId) ||
            visionEligible[0] ||
            null;
          const savedNote = await saveLastAnswerNote({
            ts: Date.now(),
            url: taskUrl,
            ok: false,
            providerName: fallbackActive?.name || '',
            model: fallbackActive?.model || '',
            explanation: '',
            answers: [],
            dragActions: [],
            reorderActions: [],
            failedFields: [],
            imageStats,
            error: allInvalidMsg,
          });
          return {
            ok: false,
            error: allInvalidMsg,
            details: '',
            imageStats,
            note: savedNote,
            failureMeta: buildFailureMeta(enabledWrapped, visionEligible, [], now),
            routeMeta: buildRouteMeta(storeSnapshot.profiles, fallbackActive, switches),
          };
        }
      }
    }

    // Track skipped profiles in `enabledWrapped` so skip logs appear in natural traversal order
    const loggedSkippedIds = new Set();
    const attemptIdSet = new Set(attemptList.map((p) => p.id));

    const logSkippedBefore = async (targetProfileId) => {
      if (isAutoSwitchDisabled) {
        return;
      }
      for (const cand of enabledWrapped) {
        if (targetProfileId && cand.id === targetProfileId) {
          break;
        }
        if (attemptIdSet.has(cand.id) || loggedSkippedIds.has(cand.id)) {
          continue;
        }
        loggedSkippedIds.add(cand.id);
        if (sendImages && cand.supportsVision === false) {
          await appendLog(
            'warn',
            `Skipped ${cand.name} (text-only) because task contains ${resolvedImages.length} image(s)`
          );
        } else if (hasHealthy && cand.status === 'invalid') {
          await appendLog(
            'info',
            `Skipped ${formatProfileLogTag(cand)} because key status is invalid`
          );
        } else if (hasHealthy && cand.cooldownUntil > now) {
          const secsLeft = Math.max(1, Math.ceil((cand.cooldownUntil - now) / 1000));
          await appendLog(
            'info',
            `Skipped ${formatProfileLogTag(cand)} (in cooldown for ${secsLeft}s)`
          );
        }
      }
    };

    // 5. Execute failover loop across ordered candidates
    let lastErrorMessage = '';
    let lastRawError = '';
    let lastAttemptedProfile = null;
    const attemptedOutcomes = [];

    for (let i = 0; i < attemptList.length; i++) {
      const p = attemptList[i];
      const nextCandidate = attemptList[i + 1] || null;
      const nextCandidateName = nextCandidate
        ? `${nextCandidate.name} (${nextCandidate.model})`
        : 'none';
      const profileTag = formatProfileLogTag(p);

      await logSkippedBefore(p.id);
      await appendLog('info', `Requesting ${profileTag}...`);

      lastAttemptedProfile = p;

      let callResult;
      try {
        const profilePreset = PROVIDER_PRESETS[p.providerType];
        if (isGeminiWebProfile(p) || (profilePreset && profilePreset.protocol === 'gemini_web')) {
          await ensureGeminiWebDnrRules();
          callResult = await callGeminiWeb(p, {
            systemInstruction: SYSTEM_INSTRUCTION,
            userPromptText,
            images: sendImages ? resolvedImages : [],
            responseSchema: RESPONSE_SCHEMA,
          });
        } else if (profilePreset && profilePreset.protocol === 'anthropic') {
          callResult = await callAnthropicCompatible(p, {
            systemInstruction: SYSTEM_INSTRUCTION,
            userPromptText,
            images: sendImages ? resolvedImages : [],
            responseSchema: RESPONSE_SCHEMA,
          });
        } else {
          callResult = await callProviderModel({
            profile: p,
            systemInstruction: SYSTEM_INSTRUCTION,
            userPromptText,
            images: sendImages ? resolvedImages : [],
            responseSchema: RESPONSE_SCHEMA,
          });
        }
      } catch (err) {
        const message =
          err && err.message ? err.message : `Unexpected error calling ${p.name} (${p.model}).`;
        callResult = {
          ok: false,
          httpStatus: 0,
          retryAfterSec: null,
          errorMessage: message,
          rawError: err instanceof Error ? err.stack || err.message : String(err),
        };
      }

      if (callResult && callResult.warning) {
        await appendLog('warn', String(callResult.warning), `Profile: ${profileTag}`);
      }

      if (callResult && callResult.chatCleanup && callResult.chatCleanup.attempted) {
        if (callResult.chatCleanup.ok) {
          await appendLog(
            'info',
            'Gemini Web: temporary chat cleaned up',
            callResult.chatCleanup.chatId ? `chatId: ${callResult.chatCleanup.chatId}` : ''
          );
        } else {
          await appendLog(
            'info',
            'Gemini Web: temporary chat cleanup did not complete (task unaffected)',
            callResult.chatCleanup.error || ''
          );
        }
      }

      if (callResult && callResult.ok) {
        const parsedData = normalizeAnalysisPayload(callResult.parsedJson);

        // Persist working provider state, hydrate Gemini Web metadata if empty, and promote to activeProfileId
        const { store: updatedStore } = await mutateProfilesStore((store) => {
          const target = store.profiles.find((item) => item.id === p.id);
          if (target) {
            target.status = 'ok';
            target.cooldownUntil = 0;
            target.lastError = '';
            target.successCount = (target.successCount || 0) + 1;
            if (isGeminiWebProfile(target)) {
              const resEmail =
                typeof callResult.accountEmail === 'string' ? callResult.accountEmail.trim() : '';
              const resTier =
                typeof callResult.accountTier === 'string' &&
                callResult.accountTier.trim().toLowerCase() !== 'unknown'
                  ? callResult.accountTier.trim()
                  : '';
              if (resEmail && !target.accountEmail) {
                target.accountEmail = resEmail;
              }
              if (resTier && !target.accountTier) {
                target.accountTier = resTier;
              }
              if (target.model === 'auto' && !target.modelLabel) {
                target.modelLabel = 'Авто';
              }
            }
          }
          store.activeProfileId = p.id;
          return { changed: true };
        });

        const zeroCostProvider = isGeminiWebProfile(p);
        const usage = await updateBudgetAfterRequest(
          p.model,
          zeroCostProvider
            ? { promptTokenCount: 0, candidatesTokenCount: 0, thoughtsTokenCount: 0, totalTokenCount: 0 }
            : callResult.usageMetadata,
          undefined,
          zeroCostProvider ? { input: 0, output: 0 } : p.pricing,
          { isZeroCost: zeroCostProvider }
        );

        const displayModel =
          zeroCostProvider && typeof p.modelLabel === 'string' && p.modelLabel.trim()
            ? p.modelLabel.trim()
            : p.model;

        await appendLog(
          'success',
          `Solved via ${p.name} (${displayModel}) • ${usage.totalTokens} tok • $${formatCostForLog(usage.cost)}`,
          `Profile: ${profileTag}`
        );

        const activeRecord =
          updatedStore.profiles.find((item) => item.id === p.id) || p;

        const savedNote = await saveLastAnswerNote({
          ts: Date.now(),
          url: taskUrl,
          ok: true,
          providerName: p.name,
          model: displayModel,
          explanation: parsedData.explanation,
          answers: parsedData.answers,
          dragActions: parsedData.dragActions,
          reorderActions: parsedData.reorderActions,
          failedFields: [],
          imageStats,
          error: '',
        });

        return {
          ok: true,
          data: parsedData,
          usage,
          imageStats,
          note: savedNote,
          routeMeta: buildRouteMeta(updatedStore.profiles, activeRecord, switches),
        };
      }

      // Failure handling & failover
      const httpStatus = Number(callResult && callResult.httpStatus) || 0;
      const retryAfterSec =
        callResult && Number.isFinite(Number(callResult.retryAfterSec)) && Number(callResult.retryAfterSec) > 0
          ? Math.ceil(Number(callResult.retryAfterSec))
          : null;
      const errorMessage =
        (callResult && callResult.errorMessage) ||
        `${p.name} (${p.model}) request failed${httpStatus ? ` (HTTP ${httpStatus})` : ''}.`;
      const shortMsg = truncateText(redactSecrets(errorMessage), 240);
      const rawErrorStr = redactSecrets(
        stringifyErrorDetails(callResult && callResult.rawError, errorMessage)
      );

      lastErrorMessage = redactSecrets(errorMessage);
      lastRawError = rawErrorStr;
      attemptedOutcomes.push({
        profileId: p.id,
        httpStatus,
        recoverable: isRecoverableProviderFailure(httpStatus, errorMessage),
      });

      if (isAutoSwitchDisabled) {
        const reason = classifyGeneralFailureReason(httpStatus, errorMessage);
        const rawBodyLog = rawErrorStr
          ? `HTTP ${httpStatus || 0}\n${rawErrorStr}`
          : `HTTP ${httpStatus || 0}: ${lastErrorMessage}`;

        await mutateProfilesStore((store) => {
          const target = store.profiles.find((item) => item.id === p.id);
          if (target) {
            target.errorCount = (target.errorCount || 0) + 1;
            target.lastError = shortMsg;
            if (httpStatus === 429) {
              const waitSec = retryAfterSec || DEFAULT_COOLDOWN_SEC;
              target.status = 'cooldown';
              target.cooldownUntil = Date.now() + waitSec * 1000;
            } else if (httpStatus === 401 || httpStatus === 403) {
              target.status = 'invalid';
              target.cooldownUntil = 0;
            }
          }
          return { changed: true };
        });

        await appendLog(
          'error',
          `🔒 [LOCKED] ${profileTag} failed (${reason}) — auto-switch disabled, returning exact error`,
          rawBodyLog
        );

        const latestLockedStore = await ensureProfilesLoaded();
        const lockedErrorSummary = `[LOCKED: ${p.name} / ${p.model}] (${reason}) ${lastErrorMessage}`;
        const savedNote = await saveLastAnswerNote({
          ts: Date.now(),
          url: taskUrl,
          ok: false,
          providerName: p.name,
          model: p.model,
          explanation: '',
          answers: [],
          dragActions: [],
          reorderActions: [],
          failedFields: [],
          imageStats,
          error: lockedErrorSummary,
        });
        const latestLockedEnabled = getEnabledConfiguredProfiles(latestLockedStore.profiles);
        const latestLockedProfile =
          latestLockedStore.profiles.find((item) => item.id === p.id) || p;

        return {
          ok: false,
          error: lockedErrorSummary,
          details: rawBodyLog,
          httpStatus,
          imageStats,
          note: savedNote,
          failureMeta: buildFailureMeta(
            latestLockedEnabled,
            [latestLockedProfile],
            attemptedOutcomes,
            Date.now()
          ),
          routeMeta: buildRouteMeta(latestLockedStore.profiles, latestLockedProfile, switches),
        };
      }

      if (httpStatus === 429) {
        const waitSec = retryAfterSec || DEFAULT_COOLDOWN_SEC;
        const cooldownUntil = Date.now() + waitSec * 1000;

        await mutateProfilesStore((store) => {
          const target = store.profiles.find((item) => item.id === p.id);
          if (target) {
            target.status = 'cooldown';
            target.cooldownUntil = cooldownUntil;
            target.errorCount = (target.errorCount || 0) + 1;
            target.lastError = shortMsg;
          }
          return { changed: true };
        });

        if (nextCandidate) {
          switches.push({
            from: `${p.name} (${p.model})`,
            to: nextCandidateName,
            reason: 'HTTP 429',
          });
          await appendLog(
            'warn',
            `${profileTag} hit HTTP 429 -> switching to ${nextCandidateName}`,
            rawErrorStr
          );
        } else {
          await appendLog(
            'warn',
            `${profileTag} hit HTTP 429 (cooldown ${waitSec}s; no remaining backup providers)`,
            rawErrorStr
          );
        }
        continue;
      }

      if (httpStatus === 401 || httpStatus === 403) {
        await mutateProfilesStore((store) => {
          const target = store.profiles.find((item) => item.id === p.id);
          if (target) {
            target.status = 'invalid';
            target.cooldownUntil = 0;
            target.errorCount = (target.errorCount || 0) + 1;
            target.lastError = shortMsg;
          }
          return { changed: true };
        });

        if (nextCandidate) {
          switches.push({
            from: `${p.name} (${p.model})`,
            to: nextCandidateName,
            reason: `HTTP ${httpStatus}`,
          });
          await appendLog(
            'error',
            `${profileTag} failed (HTTP ${httpStatus}) -> switching to ${nextCandidateName}`,
            rawErrorStr
          );
        } else {
          await appendLog(
            'error',
            `${profileTag} failed (HTTP ${httpStatus})`,
            rawErrorStr
          );
        }
        continue;
      }

      // HTTP 400 / 404 / 5xx / JSON parse error / network error:
      // Do NOT mark key permanently invalid; record lastError, log error, and try next candidate.
      await mutateProfilesStore((store) => {
        const target = store.profiles.find((item) => item.id === p.id);
        if (target) {
          target.errorCount = (target.errorCount || 0) + 1;
          target.lastError = shortMsg;
        }
        return { changed: true };
      });

      const reason = classifyGeneralFailureReason(httpStatus, errorMessage);
      if (nextCandidate) {
        switches.push({
          from: `${p.name} (${p.model})`,
          to: nextCandidateName,
          reason,
        });
        await appendLog(
          'error',
          `${profileTag} failed (${reason}) -> switching to ${nextCandidateName}`,
          rawErrorStr
        );
      } else {
        await appendLog('error', `${profileTag} failed (${reason})`, rawErrorStr);
      }
    }

    // Log any remaining skipped profiles (e.g. text-only profiles after the last vision candidate)
    await logSkippedBefore(null);

    const latestStore = await ensureProfilesLoaded();
    const latestEnabled = getEnabledConfiguredProfiles(latestStore.profiles);
    const eligibleIdSet = new Set(visionEligible.map((p) => p.id));
    const latestEligible = latestEnabled.filter((p) => eligibleIdSet.has(p.id));
    const failureMeta = buildFailureMeta(latestEnabled, latestEligible, attemptedOutcomes, Date.now());
    const activeProfile =
      latestStore.profiles.find((item) => item.id === latestStore.activeProfileId) ||
      lastAttemptedProfile;

    const readableSummary =
      attemptList.length <= 1
        ? lastErrorMessage || 'Provider request failed.'
        : `All ${attemptList.length} provider(s) failed. Last error (${lastAttemptedProfile ? `${lastAttemptedProfile.name} / ${lastAttemptedProfile.model}` : 'unknown'}): ${lastErrorMessage}`;

    const savedNote = await saveLastAnswerNote({
      ts: Date.now(),
      url: taskUrl,
      ok: false,
      providerName: (lastAttemptedProfile && lastAttemptedProfile.name) || (activeProfile && activeProfile.name) || '',
      model: (lastAttemptedProfile && lastAttemptedProfile.model) || (activeProfile && activeProfile.model) || '',
      explanation: '',
      answers: [],
      dragActions: [],
      reorderActions: [],
      failedFields: [],
      imageStats,
      error: readableSummary,
    });

    return {
      ok: false,
      error: readableSummary,
      details: lastRawError,
      imageStats,
      note: savedNote,
      failureMeta,
      routeMeta: buildRouteMeta(latestStore.profiles, activeProfile, switches),
    };
  } catch (err) {
    const errMsg = redactSecrets(
      err && err.message ? err.message : 'Unexpected error during analysis.'
    );
    const errDetails = redactSecrets(stringifyErrorDetails(err, errMsg));
    await appendLog('error', `Analysis pipeline error: ${errMsg}`, errDetails);
    const fallbackActive =
      storeSnapshot.profiles.find((p) => p.id === storeSnapshot.activeProfileId) || null;
    const savedNote = await saveLastAnswerNote({
      ts: Date.now(),
      url: taskUrl,
      ok: false,
      providerName: fallbackActive?.name || '',
      model: fallbackActive?.model || '',
      explanation: '',
      answers: [],
      dragActions: [],
      reorderActions: [],
      failedFields: [],
      imageStats,
      error: errMsg,
    });
    const enabledSnapshot = getEnabledConfiguredProfiles(storeSnapshot.profiles);
    return {
      ok: false,
      error: errMsg,
      details: errDetails,
      imageStats,
      note: savedNote,
      failureMeta: buildFailureMeta(
        enabledSnapshot,
        enabledSnapshot,
        [{ profileId: fallbackActive?.id || '', httpStatus: 0, recoverable: true }],
        Date.now()
      ),
      routeMeta: buildRouteMeta(storeSnapshot.profiles, fallbackActive, switches),
    };
  }
}

// ---------------------------------------------------------------------------
// Control Message Handlers
// ---------------------------------------------------------------------------

/**
 * Force-switch `activeProfileId` to the requested profile, clearing its cooldown
 * and resetting its status to `"idle"` so it can be used immediately.
 *
 * @param {string} profileId
 * @returns {Promise<{ ok: true, profile: Record<string, any>, activeProfileId: string, routeMeta: Record<string, any> } | { ok: false, error: string }>}
 */
export async function handleSetActiveProfile(profileId) {
  const targetId = typeof profileId === 'string' ? profileId.trim() : '';
  if (!targetId) {
    return { ok: false, error: 'Missing profileId for SET_ACTIVE_PROFILE.' };
  }

  let disabledRefusal = false;
  const { store, value } = await mutateProfilesStore((s) => {
    const target = s.profiles.find((p) => p.id === targetId);
    if (!target) {
      return { changed: false, value: null };
    }
    if (target.enabled === false) {
      disabledRefusal = true;
      return { changed: false, value: null };
    }
    s.activeProfileId = target.id;
    target.cooldownUntil = 0;
    target.status = 'idle';
    target.lastError = '';
    return { changed: true, value: { ...target } };
  });

  if (disabledRefusal) {
    return { ok: false, error: 'Провайдер отключён — сначала включите его.' };
  }

  if (!value) {
    return { ok: false, error: `Profile "${targetId}" was not found.` };
  }

  await appendLog(
    'info',
    `Manual switch -> ${value.name} (${value.model})${value.apiKey ? ` (${maskApiKey(value.apiKey)})` : ''}`
  );

  return {
    ok: true,
    profile: value,
    activeProfileId: value.id,
    routeMeta: buildRouteMeta(store.profiles, value),
  };
}

/**
 * Cycle `activeProfileId` to the next enabled profile (wrapping around).
 * Prefers enabled profiles with a configured API key; falls back to all enabled profiles.
 * Never selects a disabled profile. If 0 or 1 enabled profiles exist, refuses with a clear message.
 *
 * @returns {Promise<{ ok: true, profile: Record<string, any>, activeProfileId: string, routeMeta: Record<string, any> } | { ok: false, error: string }>}
 */
export async function handleNextActiveProfile() {
  let poolCount = 0;
  const { store, value } = await mutateProfilesStore((s) => {
    const enabledConfigured = getEnabledConfiguredProfiles(s.profiles);
    const pool =
      enabledConfigured.length > 0
        ? enabledConfigured
        : s.profiles.filter((p) => p && p.enabled !== false);

    poolCount = pool.length;
    if (pool.length <= 1) {
      return { changed: false, value: null };
    }

    const currentIdx = pool.findIndex((p) => p.id === s.activeProfileId);
    const nextIdx = currentIdx === -1 ? 0 : (currentIdx + 1) % pool.length;
    const nextProfile = pool[nextIdx];

    s.activeProfileId = nextProfile.id;
    if (nextProfile.status === 'cooldown' || nextProfile.status === 'invalid') {
      nextProfile.status = 'idle';
      nextProfile.cooldownUntil = 0;
      nextProfile.lastError = '';
    }

    return { changed: true, value: { ...nextProfile } };
  });

  if (poolCount === 0) {
    return { ok: false, error: 'Все API-провайдеры отключены. Включите хотя бы один в настройках.' };
  }
  if (poolCount === 1) {
    return { ok: false, error: 'Включён только один провайдер — некуда переключаться.' };
  }
  if (!value) {
    return { ok: false, error: 'No enabled provider profiles available.' };
  }

  await appendLog(
    'info',
    `Manual switch -> ${value.name} (${value.model})${value.apiKey ? ` (${maskApiKey(value.apiKey)})` : ''}`
  );

  return {
    ok: true,
    profile: value,
    activeProfileId: value.id,
    routeMeta: buildRouteMeta(store.profiles, value),
  };
}

/**
 * Fetch available model IDs for a provider via `fetchModelsForProvider(...)` and log errors if any.
 *
 * @param {string} providerType
 * @param {string} apiKey
 * @param {string} [baseUrl]
 * @returns {Promise<{ ok: true, models: string[] } | { ok: false, error: string }>}
 */
export async function handleFetchProviderModels(
  providerType,
  apiKey,
  baseUrl = '',
  accountIndex = 0,
  protocol = ''
) {
  const preset = PROVIDER_PRESETS[providerType];
  const isGeminiWeb =
    providerType === 'gemini_web' ||
    protocol === 'gemini_web' ||
    Boolean(preset && preset.protocol === 'gemini_web');

  if (isGeminiWeb) {
    const idx = normalizeGeminiWebAccountIndex(accountIndex, baseUrl);
    await ensureGeminiWebDnrRules();
    const res = await fetchGeminiWebModels(idx, true);
    if (!res.ok) {
      const safeError = redactSecrets(res.error);
      await appendLog(
        'error',
        `Gemini Web (/u/${idx}): failed to fetch models: ${safeError}`,
        safeError
      );
      return { ok: false, error: safeError };
    }

    const models = Array.isArray(res.models) ? res.models : [];
    const tier = res.planTier || 'Unknown';
    const matchedCount =
      res.debugInfo && Number.isFinite(Number(res.debugInfo.matchedCount))
        ? Number(res.debugInfo.matchedCount)
        : models.filter((m) => m && m.id && m.id !== 'auto').length;

    if (matchedCount === 0) {
      await appendLog(
        'warn',
        `Gemini Web (/u/${res.accountIndex}, ${tier}): only Auto fallback (0 otAQ7b models returned)`,
        `source: ${res.debugInfo && res.debugInfo.source ? res.debugInfo.source : 'fallback'}, matchedCount: 0`
      );
    } else {
      const modelSummary = models
        .filter((m) => m && m.id !== 'auto')
        .map((m) => `${m.label || m.name} [${m.id}]`)
        .join('\n');
      await appendLog(
        'info',
        `Gemini Web (/u/${res.accountIndex}, ${tier}): fetched ${matchedCount} models via otAQ7b`,
        modelSummary
      );
    }

    await hydrateGeminiWebProfileMetadata(res.accountIndex, res.email || '', tier);

    return {
      ok: true,
      models,
      planTier: tier,
      email: res.email || '',
      accountIndex: res.accountIndex,
      rawProFlag: Boolean(res.rawProFlag),
      debugInfo: res.debugInfo || { source: 'otAQ7b', matchedCount },
    };
  }

  rememberApiKey(apiKey);
  const providerName = preset ? preset.name : String(providerType || 'Provider');
  const keyTag = apiKey ? ` (${maskApiKey(apiKey)})` : '';

  const result = await fetchModelsForProvider(providerType, apiKey, baseUrl);
  if (!result.ok) {
    const safeError = redactSecrets(result.error, [apiKey]);
    await appendLog(
      'error',
      `Failed to fetch models for ${providerName}${keyTag}: ${safeError}`,
      safeError
    );
    return { ok: false, error: safeError };
  }

  await appendLog(
    'info',
    `Fetched ${result.models.length} model(s) for ${providerName}${keyTag}`
  );
  return result;
}

/**
 * Reset `status = "idle"`, `cooldownUntil = 0`, and `lastError = ""` on all profiles.
 *
 * @returns {Promise<{ ok: true, profiles: Array<Record<string, any>>, activeProfileId: string }>}
 */
export async function handleResetProfileStatuses() {
  const { store } = await mutateProfilesStore((s) => {
    for (const p of s.profiles) {
      p.status = 'idle';
      p.cooldownUntil = 0;
      p.lastError = '';
    }
    return { changed: true };
  });

  await appendLog(
    'info',
    `Reset statuses and cooldowns for ${store.profiles.length} provider profile(s).`
  );

  return {
    ok: true,
    profiles: store.profiles,
    activeProfileId: store.activeProfileId,
  };
}

/**
 * Clear `qaLogs` in `chrome.storage.local`.
 *
 * @returns {Promise<{ ok: true }>}
 */
export async function handleClearLogs() {
  return clearLogs();
}

/**
 * Return provider configuration presets directly from `providers.js`.
 *
 * @returns {Promise<{ ok: true, presets: typeof PROVIDER_PRESETS }>}
 */
export async function handleGetProviderPresets() {
  return {
    ok: true,
    presets: PROVIDER_PRESETS,
    fetchedModelsStorageKey: STORAGE_KEYS.FETCHED_MODELS,
  };
}

/**
 * Generate a unique profile ID not currently present in `profiles`.
 *
 * @param {Array<Record<string, any>>} profiles
 * @returns {string}
 */
function generateUniqueProfileId(profiles) {
  const existingIds = new Set(
    Array.isArray(profiles) ? profiles.map((p) => (p && typeof p.id === 'string' ? p.id : '')) : []
  );
  let candidate = '';
  do {
    candidate = `prof_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  } while (existingIds.has(candidate));
  return candidate;
}

/**
 * Verify that an active logged-in `gemini.google.com` session exists for `/u/${accountIndex}`.
 *
 * @param {number | string} [accountIndex=0]
 * @returns {Promise<{ ok: true, accountIndex: number, email: string, bl: string } | { ok: false, error: string }>}
 */
export async function handleTestGeminiWebSession(accountIndex = 0) {
  const idx = normalizeGeminiWebAccountIndex(accountIndex);
  await ensureGeminiWebDnrRules();
  try {
    const session = await getGeminiWebSession(idx, true);
    const email = typeof session.email === 'string' ? session.email.trim() : '';
    const planTier = session.planTier || 'Unknown';
    const models = Array.isArray(session.models) ? session.models : [];
    const debugInfo = session.debugInfo || { source: 'otAQ7b', matchedCount: 0 };
    const modelsCount = Number.isFinite(Number(debugInfo.matchedCount))
      ? Number(debugInfo.matchedCount)
      : models.filter((m) => m && m.id && m.id !== 'auto').length;
    await appendLog(
      'success',
      email
        ? `Gemini Web session verified: ${email} (/u/${session.accountIndex}, ${planTier}, ${modelsCount} models)`
        : `Gemini Web session verified (/u/${session.accountIndex}, ${planTier}, ${modelsCount} models)`,
      session.bl ? `bl: ${session.bl}` : ''
    );
    if (modelsCount === 0) {
      await appendLog(
        'warn',
        `Gemini Web (/u/${session.accountIndex}, ${planTier}): no otAQ7b model IDs returned during session check`,
        `source: ${debugInfo.source || 'fallback'}, matchedCount: 0`
      );
    }
    await hydrateGeminiWebProfileMetadata(session.accountIndex, email, planTier);
    return {
      ok: true,
      accountIndex: session.accountIndex,
      email,
      planTier,
      modelsCount,
      models,
      rawProFlag: Boolean(session.rawProFlag),
      debugInfo,
      bl: session.bl || '',
    };
  } catch (err) {
    const errorMsg = redactSecrets(
      err && err.message
        ? err.message
        : `Нет активной сессии gemini.google.com (/u/${idx}). Откройте gemini.google.com в браузере, войдите в Google-аккаунт (при необходимости включите VPN) и повторите — либо добавьте свой API-ключ в настройках ⚙.`
    );
    await appendLog('warn', `Gemini Web session test failed (/u/${idx}): ${errorMsg}`);
    return {
      ok: false,
      error: errorMsg,
    };
  }
}

/**
 * Scan logged-in Google/Gemini accounts in the current browser session.
 *
 * @param {number} [maxSlots=8]
 * @returns {Promise<{ ok: true, accounts: Array<{ accountIndex: number, email: string, planTier: string, modelsCount: number, models?: Array<any>, ready: boolean }> } | { ok: false, error: string, accounts: Array<never> }>}
 */
export async function handleListGeminiWebAccounts(maxSlots = 8) {
  await ensureGeminiWebDnrRules();
  try {
    const result = await listGeminiWebAccounts(maxSlots);
    if (result && result.ok) {
      const accounts = Array.isArray(result.accounts) ? result.accounts : [];
      await appendLog(
        'info',
        `Scanned Gemini Web accounts: found ${accounts.length} active slot(s)`,
        accounts
          .map(
            (a) =>
              `/u/${a.accountIndex}: ${a.email} [${a.planTier || 'Free'}] (${
                Number.isFinite(Number(a.modelsCount)) ? Number(a.modelsCount) : 0
              } models)`
          )
          .join('\n')
      );
      return {
        ok: true,
        accounts,
      };
    }
    const errorMsg = redactSecrets(
      (result && result.error) ||
        'Нет активной сессии gemini.google.com. Откройте gemini.google.com в браузере, войдите в Google-аккаунт и повторите.'
    );
    await appendLog('warn', `Gemini Web account scan failed: ${errorMsg}`);
    return {
      ok: false,
      error: errorMsg,
      accounts: [],
    };
  } catch (err) {
    const errorMsg = redactSecrets(
      err && err.message ? err.message : 'Не удалось просканировать аккаунты Google.'
    );
    await appendLog('warn', `Gemini Web account scan error: ${errorMsg}`);
    return {
      ok: false,
      error: errorMsg,
      accounts: [],
    };
  }
}

/**
 * Create or update a provider profile atomically in `qaProfiles`.
 * Preserves runtime stats (`status`, `cooldownUntil`, `lastError`, `successCount`, `errorCount`)
 * on updates unless `apiKey`, `model`, `baseUrl`, or `accountIndex` changed.
 *
 * @param {Record<string, unknown> | null | undefined} rawProfile
 * @returns {Promise<{ ok: true, qaProfiles: { profiles: Array<Record<string, any>>, activeProfileId: string } } | { ok: false, error: string }>}
 */
export async function handleUpsertProfile(rawProfile) {
  if (!rawProfile || typeof rawProfile !== 'object') {
    return { ok: false, error: 'Missing or invalid profile object.' };
  }

  const rawApiKey = typeof rawProfile.apiKey === 'string' ? rawProfile.apiKey.trim() : '';
  const rawModel = typeof rawProfile.model === 'string' ? rawProfile.model.trim() : '';
  const rawId = typeof rawProfile.id === 'string' ? rawProfile.id.trim() : '';
  const hasField = (key) => Object.prototype.hasOwnProperty.call(rawProfile, key);

  let action = 'added';
  let savedProfile = null;
  let validationError = '';

  const { store } = await mutateProfilesStore((s) => {
    const existingIdx = rawId ? s.profiles.findIndex((p) => p.id === rawId) : -1;
    const existing = existingIdx >= 0 ? s.profiles[existingIdx] : null;

    const effectiveProviderType = hasField('providerType')
      ? String(rawProfile.providerType || '').trim()
      : existing
        ? existing.providerType
        : rawProfile.protocol === 'gemini_web'
          ? 'gemini_web'
          : 'gemini';
    const isGeminiWeb =
      effectiveProviderType === 'gemini_web' ||
      rawProfile.protocol === 'gemini_web' ||
      Boolean(
        PROVIDER_PRESETS[effectiveProviderType] &&
          (PROVIDER_PRESETS[effectiveProviderType].protocol === 'gemini_web' ||
            PROVIDER_PRESETS[effectiveProviderType].requiresApiKey === false)
      );

    const effectiveModel =
      rawModel ||
      (isGeminiWeb ? PROVIDER_PRESETS.gemini_web.defaultModel : '');

    if (!rawApiKey && !isGeminiWeb) {
      validationError = 'API key is required.';
      return { changed: false };
    }
    if (!effectiveModel) {
      validationError = 'Model ID is required.';
      return { changed: false };
    }

    if (existingIdx >= 0 && existing) {
      action = 'updated';

      const normalized = normalizeProfile(
        {
          id: existing.id,
          name: hasField('name') ? rawProfile.name : existing.name,
          providerType: hasField('providerType') ? rawProfile.providerType : existing.providerType,
          baseUrl: hasField('baseUrl') ? rawProfile.baseUrl : existing.baseUrl,
          apiKey: rawApiKey,
          model: effectiveModel,
          accountIndex: hasField('accountIndex') ? rawProfile.accountIndex : existing.accountIndex,
          accountEmail: hasField('accountEmail') ? rawProfile.accountEmail : existing.accountEmail,
          accountTier: hasField('accountTier') ? rawProfile.accountTier : existing.accountTier,
          modelLabel: hasField('modelLabel') ? rawProfile.modelLabel : existing.modelLabel,
          autoDeleteChat: hasField('autoDeleteChat')
            ? rawProfile.autoDeleteChat
            : existing.autoDeleteChat,
          reasoningLevel: hasField('reasoningLevel')
            ? rawProfile.reasoningLevel
            : existing.reasoningLevel,
          supportsVision: hasField('supportsVision')
            ? rawProfile.supportsVision
            : existing.supportsVision,
          enabled: hasField('enabled') ? rawProfile.enabled : existing.enabled,
          pricing: hasField('pricing') ? rawProfile.pricing : existing.pricing,
          status: existing.status,
          cooldownUntil: existing.cooldownUntil,
          lastError: existing.lastError,
          successCount: existing.successCount,
          errorCount: existing.errorCount,
        },
        existingIdx
      );

      const credentialsOrTargetChanged =
        normalized.apiKey !== existing.apiKey ||
        normalized.model !== existing.model ||
        normalized.baseUrl !== existing.baseUrl ||
        normalized.accountIndex !== existing.accountIndex;

      if (credentialsOrTargetChanged) {
        normalized.status = 'idle';
        normalized.cooldownUntil = 0;
        normalized.lastError = '';
      }

      s.profiles[existingIdx] = normalized;
      savedProfile = normalized;
      return { changed: true };
    }

    action = 'added';
    const newId =
      rawId && !s.profiles.some((p) => p.id === rawId)
        ? rawId
        : generateUniqueProfileId(s.profiles);

    const newProfile = normalizeProfile(
      {
        ...rawProfile,
        providerType: effectiveProviderType || 'gemini',
        id: newId,
        apiKey: rawApiKey,
        model: effectiveModel,
        status: 'idle',
        cooldownUntil: 0,
        lastError: '',
        successCount: 0,
        errorCount: 0,
      },
      s.profiles.length
    );

    s.profiles.push(newProfile);

    const hasValidActive =
      Boolean(s.activeProfileId) &&
      s.profiles.some((p) => p.id === s.activeProfileId && p.enabled !== false);
    if (!hasValidActive && newProfile.enabled !== false) {
      s.activeProfileId = newProfile.id;
    }

    savedProfile = newProfile;
    return { changed: true };
  });

  if (validationError) {
    return { ok: false, error: validationError };
  }

  if (savedProfile) {
    const verb = action === 'updated' ? 'Updated' : 'Added';
    await appendLog('info', `${verb} profile ${formatProfileLogTag(savedProfile)}`);
  }

  return {
    ok: true,
    qaProfiles: store,
  };
}

/**
 * Delete a profile by ID and reassign `activeProfileId` if needed.
 *
 * @param {string} profileId
 * @returns {Promise<{ ok: true, qaProfiles: { profiles: Array<Record<string, any>>, activeProfileId: string } } | { ok: false, error: string }>}
 */
export async function handleDeleteProfile(profileId) {
  const targetId = typeof profileId === 'string' ? profileId.trim() : '';
  if (!targetId) {
    return { ok: false, error: 'Missing profileId for DELETE_PROFILE.' };
  }

  let removed = null;
  const { store } = await mutateProfilesStore((s) => {
    const idx = s.profiles.findIndex((p) => p.id === targetId);
    if (idx === -1) {
      return { changed: false };
    }

    removed = s.profiles[idx];
    s.profiles.splice(idx, 1);

    if (s.activeProfileId === targetId) {
      const nextActive =
        s.profiles.find((p) => isProfileConfigured(p)) ||
        s.profiles.find((p) => p.enabled !== false) ||
        null;
      s.activeProfileId = nextActive ? nextActive.id : '';
    }

    return { changed: true };
  });

  if (!removed) {
    return { ok: false, error: `Profile "${targetId}" was not found.` };
  }

  await appendLog('info', `Deleted profile ${formatProfileLogTag(removed)}`);

  return {
    ok: true,
    qaProfiles: store,
  };
}

/**
 * Swap a profile with its neighbor (`"up"` or `"down"`) to adjust failover priority order.
 *
 * @param {string} profileId
 * @param {'up' | 'down'} direction
 * @returns {Promise<{ ok: true, qaProfiles: { profiles: Array<Record<string, any>>, activeProfileId: string } } | { ok: false, error: string }>}
 */
export async function handleMoveProfile(profileId, direction) {
  const targetId = typeof profileId === 'string' ? profileId.trim() : '';
  if (!targetId) {
    return { ok: false, error: 'Missing profileId for MOVE_PROFILE.' };
  }
  if (direction !== 'up' && direction !== 'down') {
    return { ok: false, error: 'Invalid direction for MOVE_PROFILE; expected "up" or "down".' };
  }

  let found = false;
  const { store } = await mutateProfilesStore((s) => {
    const idx = s.profiles.findIndex((p) => p.id === targetId);
    if (idx === -1) {
      return { changed: false };
    }
    found = true;

    const swapIdx = direction === 'up' ? idx - 1 : idx + 1;
    if (swapIdx < 0 || swapIdx >= s.profiles.length) {
      return { changed: false };
    }

    const temp = s.profiles[idx];
    s.profiles[idx] = s.profiles[swapIdx];
    s.profiles[swapIdx] = temp;
    return { changed: true };
  });

  if (!found) {
    return { ok: false, error: `Profile "${targetId}" was not found.` };
  }

  return {
    ok: true,
    qaProfiles: store,
  };
}

/**
 * Enable or disable a profile. If disabling the active profile, switch `activeProfileId`
 * to the next enabled profile (or `""` if none remain enabled), and log clearly.
 *
 * @param {string} profileId
 * @param {boolean} enabled
 * @returns {Promise<{ ok: true, qaProfiles: { profiles: Array<Record<string, any>>, activeProfileId: string, disableAutoSwitch: boolean } } | { ok: false, error: string }>}
 */
export async function handleSetProfileEnabled(profileId, enabled) {
  const targetId = typeof profileId === 'string' ? profileId.trim() : '';
  if (!targetId) {
    return { ok: false, error: 'Missing profileId for SET_PROFILE_ENABLED.' };
  }

  const nextEnabled = Boolean(enabled);
  let found = false;
  let targetTag = '';
  let wasActive = false;
  let replacementTag = '';

  const { store } = await mutateProfilesStore((s) => {
    const target = s.profiles.find((p) => p.id === targetId);
    if (!target) {
      return { changed: false };
    }
    found = true;
    targetTag = formatProfileLogTag(target);
    target.enabled = nextEnabled;

    if (!nextEnabled && s.activeProfileId === target.id) {
      wasActive = true;
      const replacement =
        s.profiles.find((p) => p.id !== target.id && isProfileConfigured(p)) ||
        s.profiles.find((p) => p.enabled !== false && p.id !== target.id) ||
        null;
      if (replacement) {
        s.activeProfileId = replacement.id;
        replacementTag = formatProfileLogTag(replacement);
      } else {
        s.activeProfileId = '';
      }
    } else if (nextEnabled && !s.activeProfileId) {
      s.activeProfileId = target.id;
      replacementTag = targetTag;
    }

    return { changed: true };
  });

  if (!found) {
    return { ok: false, error: `Profile "${targetId}" was not found.` };
  }

  if (nextEnabled) {
    await appendLog(
      'info',
      `Enabled provider ${targetTag}${replacementTag === targetTag ? ' (set as active)' : ''}`
    );
  } else if (wasActive) {
    await appendLog(
      'info',
      replacementTag
        ? `Disabled active provider ${targetTag} -> switched active to ${replacementTag}`
        : `Disabled active provider ${targetTag} (no enabled providers remain)`
    );
  } else {
    await appendLog('info', `Disabled provider ${targetTag}`);
  }

  return {
    ok: true,
    qaProfiles: store,
  };
}

/**
 * Enable or disable auto-switch/failover lock (`qaProfiles.disableAutoSwitch`).
 *
 * @param {boolean} disabled
 * @returns {Promise<{ ok: true, qaProfiles: { profiles: Array<Record<string, any>>, activeProfileId: string, disableAutoSwitch: boolean } }>}
 */
export async function handleSetAutoSwitchDisabled(disabled) {
  const nextDisabled = Boolean(disabled);
  const { store } = await mutateProfilesStore((s) => {
    s.disableAutoSwitch = nextDisabled;
    return { changed: true };
  });

  const active = store.profiles.find((p) => p.id === store.activeProfileId) || null;
  await appendLog(
    'info',
    nextDisabled
      ? `🔒 Auto-Switch LOCKED${active ? ` on ${active.name} (${active.model})` : ''} — test mode enabled`
      : '🔓 Auto-Switch UNLOCKED — normal multi-provider failover enabled'
  );

  return {
    ok: true,
    qaProfiles: store,
  };
}

/**
 * Solo mode: enable ONLY the target `profileId`, disable ALL other profiles,
 * set `activeProfileId = profileId`, and clear cooldown/status/lastError on the target.
 *
 * @param {string} profileId
 * @returns {Promise<{ ok: true, qaProfiles: { profiles: Array<Record<string, any>>, activeProfileId: string, disableAutoSwitch: boolean } } | { ok: false, error: string }>}
 */
export async function handleSoloProfile(profileId) {
  const targetId = typeof profileId === 'string' ? profileId.trim() : '';
  if (!targetId) {
    return { ok: false, error: 'Missing profileId for SOLO_PROFILE.' };
  }

  let targetName = '';
  const { store } = await mutateProfilesStore((s) => {
    const target = s.profiles.find((p) => p.id === targetId);
    if (!target) {
      return { changed: false };
    }
    targetName = target.name || target.id;
    for (const p of s.profiles) {
      if (p.id === targetId) {
        p.enabled = true;
        p.cooldownUntil = 0;
        p.status = 'idle';
        p.lastError = '';
      } else {
        p.enabled = false;
      }
    }
    s.activeProfileId = targetId;
    return { changed: true };
  });

  if (!targetName) {
    return { ok: false, error: `Profile "${targetId}" was not found.` };
  }

  await appendLog('info', `Solo mode: only ${targetName} enabled`);

  return {
    ok: true,
    qaProfiles: store,
  };
}

/**
 * Enable ALL provider profiles and ensure `activeProfileId` points to a valid enabled profile.
 *
 * @returns {Promise<{ ok: true, qaProfiles: { profiles: Array<Record<string, any>>, activeProfileId: string, disableAutoSwitch: boolean } }>}
 */
export async function handleEnableAllProfiles() {
  const { store } = await mutateProfilesStore((s) => {
    for (const p of s.profiles) {
      p.enabled = true;
    }
    const hasValidActive =
      Boolean(s.activeProfileId) && s.profiles.some((p) => p.id === s.activeProfileId);
    if (!hasValidActive) {
      const firstUsable = s.profiles.find((p) => isProfileConfigured(p)) || s.profiles[0] || null;
      s.activeProfileId = firstUsable ? firstUsable.id : '';
    }
    return { changed: true };
  });

  await appendLog('info', `Enabled all ${store.profiles.length} provider profile(s).`);

  return {
    ok: true,
    qaProfiles: store,
  };
}

/**
 * Atomically update `qaBudget` in `chrome.storage.local`, preserving all existing field names.
 * If `resetSpent === true`, zeroes spent/request/lastCost counters cleanly.
 * Otherwise validates and updates any provided numeric `remaining` / `maxBudget` values.
 *
 * @param {{ remaining?: unknown, maxBudget?: unknown, resetSpent?: unknown }} [payload]
 * @returns {Promise<{ ok: true, qaBudget: Record<string, any> } | { ok: false, error: string }>}
 */
export function handleUpdateBudget(payload = {}) {
  const resetSpent = payload && payload.resetSpent === true;
  const hasRemaining =
    payload && payload.remaining !== undefined && payload.remaining !== null && payload.remaining !== '';
  const hasMaxBudget =
    payload && payload.maxBudget !== undefined && payload.maxBudget !== null && payload.maxBudget !== '';

  let nextRemainingVal;
  let nextMaxBudgetVal;

  if (!resetSpent) {
    if (hasRemaining) {
      if (typeof payload.remaining === 'boolean') {
        return Promise.resolve({ ok: false, error: 'Budget "remaining" must be a finite number >= 0.' });
      }
      const num = Number(payload.remaining);
      if (!Number.isFinite(num) || num < 0) {
        return Promise.resolve({ ok: false, error: 'Budget "remaining" must be a finite number >= 0.' });
      }
      nextRemainingVal = num;
    }
    if (hasMaxBudget) {
      if (typeof payload.maxBudget === 'boolean') {
        return Promise.resolve({ ok: false, error: 'Budget "maxBudget" must be a finite number >= 0.' });
      }
      const num = Number(payload.maxBudget);
      if (!Number.isFinite(num) || num < 0) {
        return Promise.resolve({ ok: false, error: 'Budget "maxBudget" must be a finite number >= 0.' });
      }
      nextMaxBudgetVal = num;
    }
  }

  const runUpdate = async () => {
    const stored = (await chrome.storage.local.get([STORAGE_KEYS.BUDGET])) || {};
    const current = normalizeBudgetRecord(stored[STORAGE_KEYS.BUDGET]);

    let updated;
    if (resetSpent) {
      updated = normalizeBudgetRecord({
        ...current,
        totalSpent: 0,
        totalSpentUsd: 0,
        requestCount: 0,
        lastCost: 0,
        lastRequestCostUsd: 0,
        lastRequestUnknownPricing: false,
      });
    } else {
      const nextRemaining =
        nextRemainingVal !== undefined ? nextRemainingVal : current.remaining;
      const nextTotalBudget =
        nextMaxBudgetVal !== undefined ? nextMaxBudgetVal : current.totalBudget;
      updated = normalizeBudgetRecord({
        ...current,
        remaining: nextRemaining,
        totalBudget: nextTotalBudget,
        totalBudgetUsd: nextTotalBudget,
      });
    }

    await chrome.storage.local.set({ [STORAGE_KEYS.BUDGET]: updated });
    return {
      ok: true,
      qaBudget: updated,
    };
  };

  const next = budgetUpdateChain.then(runUpdate, runUpdate);
  budgetUpdateChain = next.catch(() => {});
  return next;
}

/**
 * Reset `status = "idle"` and `cooldownUntil = 0` ONLY on profiles whose status is `"cooldown"`.
 * NEVER resets `"invalid"` (401/403) profiles automatically.
 *
 * @param {number} [round]
 * @param {number} [maxRounds]
 * @returns {Promise<{ ok: true, clearedCount: number, profiles: Array<Record<string, any>>, activeProfileId: string }>}
 */
export async function handlePrepareApiRetryRound(round, maxRounds) {
  let clearedCount = 0;
  const { store } = await mutateProfilesStore((s) => {
    for (const p of s.profiles) {
      if (p && p.enabled !== false && p.status === 'cooldown') {
        p.status = 'idle';
        p.cooldownUntil = 0;
        clearedCount++;
      }
    }
    return { changed: clearedCount > 0 };
  });

  const roundNum = Number.isFinite(Number(round)) && Number(round) > 0 ? Math.floor(Number(round)) : 0;
  const maxNum =
    Number.isFinite(Number(maxRounds)) && Number(maxRounds) > 0 ? Math.floor(Number(maxRounds)) : 0;
  const roundLabel = roundNum && maxNum ? `${roundNum}/${maxNum}` : roundNum ? `${roundNum}` : 'next';

  await appendLog(
    'warn',
    `Starting API retry round ${roundLabel} (cooldowns cleared for temporary errors)`
  );

  return {
    ok: true,
    clearedCount,
    profiles: store.profiles,
    activeProfileId: store.activeProfileId,
  };
}

// ---------------------------------------------------------------------------
// Canonical Task Keys & Persistent Per-Test Solved/Failed Memory (`qaSolvedTasksByTest`)
// ---------------------------------------------------------------------------

/**
 * Parse a YaKlass URL into canonical `{ testKey, taskKey, exercisePosition }`,
 * stripping volatile navigation query params.
 *
 * @param {string} urlStr
 * @param {string} [baseHref]
 * @returns {{ testKey: string, taskKey: string, exercisePosition: string }}
 */
export function getTestAndTaskKeys(urlStr, baseHref = 'https://www.yaklass.ru/') {
  let parsed;
  try {
    const fallbackBase =
      typeof location !== 'undefined' && location && location.href ? location.href : baseHref;
    parsed = new URL(String(urlStr || ''), fallbackBase);
  } catch {
    const safeRaw = String(urlStr || '').trim() || '/';
    return {
      testKey: `path:${safeRaw}`,
      taskKey: `path:${safeRaw}:url:${safeRaw}?`,
      exercisePosition: '',
    };
  }

  const sp = parsed.searchParams;
  const pathname = parsed.pathname || '/';

  // testKey priority
  const testResultId = (sp.get('testResultId') || '').trim();
  const tvMatch = pathname.match(/\/tv-([^/]+)/i);
  const workId = (sp.get('testWorkId') || sp.get('workId') || '').trim();

  let testKey;
  if (testResultId) {
    testKey = `test:${testResultId}`;
  } else if (tvMatch && tvMatch[1]) {
    testKey = `tv:${tvMatch[1]}`;
  } else if (workId) {
    testKey = `work:${workId}`;
  } else {
    testKey = `path:${pathname.replace(/\/te\/?$/i, '')}`;
  }

  // taskKey priority (strip volatile params)
  const exercisePosition = (sp.get('exercisePosition') || '').trim();
  const explicitTaskId = (
    sp.get('taskId') ||
    sp.get('itemId') ||
    sp.get('exerciseId') ||
    ''
  ).trim();

  let taskKey;
  if (exercisePosition) {
    taskKey = `${testKey}:pos:${exercisePosition}`;
  } else if (explicitTaskId) {
    taskKey = `${testKey}:id:${explicitTaskId}`;
  } else {
    const remainingEntries = [];
    for (const [k, v] of sp.entries()) {
      if (VOLATILE_TASK_QUERY_PARAMS.has(k.toLowerCase())) {
        continue;
      }
      remainingEntries.push([k, v]);
    }
    remainingEntries.sort((a, b) => (a[0] === b[0] ? a[1].localeCompare(b[1]) : a[0].localeCompare(b[0])));
    const sortedQuery = remainingEntries
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
      .join('&');
    taskKey = `${testKey}:url:${pathname}?${sortedQuery}`;
  }

  return { testKey, taskKey, exercisePosition };
}

function normalizeSolvedMemoryMap(rawMap, now = Date.now()) {
  const src = rawMap && typeof rawMap === 'object' && !Array.isArray(rawMap) ? rawMap : {};
  const cleaned = {};
  for (const [testKey, rawEntry] of Object.entries(src)) {
    if (!testKey || !rawEntry || typeof rawEntry !== 'object') continue;
    const updatedAt = Number(rawEntry.updatedAt) || 0;
    if (updatedAt > 0 && now - updatedAt > SOLVED_TASKS_TTL_MS) {
      continue;
    }
    const solved =
      rawEntry.solved && typeof rawEntry.solved === 'object' && !Array.isArray(rawEntry.solved)
        ? { ...rawEntry.solved }
        : {};
    const failed =
      rawEntry.failed && typeof rawEntry.failed === 'object' && !Array.isArray(rawEntry.failed)
        ? { ...rawEntry.failed }
        : {};
    cleaned[testKey] = {
      solved,
      failed,
      updatedAt: updatedAt || now,
    };
  }
  return cleaned;
}

function mutateSolvedMemory(mutator) {
  const runMutate = async () => {
    const now = Date.now();
    if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) {
      const mem = {};
      const out = typeof mutator === 'function' ? mutator(mem, now) : {};
      return { map: mem, value: out && out.value };
    }
    const stored = (await chrome.storage.local.get([SOLVED_TASKS_STORAGE_KEY])) || {};
    const map = normalizeSolvedMemoryMap(stored[SOLVED_TASKS_STORAGE_KEY], now);
    const outcome = (typeof mutator === 'function' ? mutator(map, now) : null) || {};
    if (outcome.changed !== false) {
      await chrome.storage.local.set({ [SOLVED_TASKS_STORAGE_KEY]: map });
    }
    return { map, value: outcome.value };
  };

  const next = solvedMemoryUpdateChain.then(runMutate, runMutate);
  solvedMemoryUpdateChain = next.catch(() => {});
  return next;
}

export async function handleClearSolvedMemory(testKey = '') {
  const key = typeof testKey === 'string' ? testKey.trim() : '';
  await mutateSolvedMemory((map) => {
    if (key) {
      delete map[key];
    } else {
      for (const k of Object.keys(map)) {
        delete map[k];
      }
    }
    return { changed: true };
  });

  await appendLog(
    'info',
    key ? `Cleared solved task memory for ${key}` : 'Cleared all solved task memory'
  );
  return { ok: true };
}

export async function handleGetSolvedMemory(testKey = '') {
  const key = typeof testKey === 'string' ? testKey.trim() : '';
  const { map } = await mutateSolvedMemory(() => ({ changed: false }));
  const testMemory = key && map[key] ? map[key] : { solved: {}, failed: {}, updatedAt: 0 };
  return { ok: true, testMemory, allMemory: map };
}

export async function handleRecordSolvedTask(payload = {}) {
  const testKey = typeof payload.testKey === 'string' ? payload.testKey.trim() : '';
  const taskKey = typeof payload.taskKey === 'string' ? payload.taskKey.trim() : '';
  if (!testKey || !taskKey) {
    return { ok: false, error: 'Missing testKey or taskKey' };
  }
  const { value } = await mutateSolvedMemory((map, now) => {
    if (!map[testKey]) {
      map[testKey] = { solved: {}, failed: {}, updatedAt: now };
    }
    const record = {
      pos: String(payload.pos ?? ''),
      title: String(payload.title ?? '').slice(0, 200),
      solvedAt: Number(payload.solvedAt) || now,
      via: String(payload.via || 'autorun_submit'),
    };
    map[testKey].solved[taskKey] = record;
    if (map[testKey].failed && map[testKey].failed[taskKey]) {
      delete map[testKey].failed[taskKey];
    }
    map[testKey].updatedAt = now;
    return { changed: true, value: map[testKey] };
  });
  return { ok: true, testMemory: value };
}

export async function handleRecordFailedTask(payload = {}) {
  const testKey = typeof payload.testKey === 'string' ? payload.testKey.trim() : '';
  const taskKey = typeof payload.taskKey === 'string' ? payload.taskKey.trim() : '';
  if (!testKey || !taskKey) {
    return { ok: false, error: 'Missing testKey or taskKey' };
  }
  const { value } = await mutateSolvedMemory((map, now) => {
    if (!map[testKey]) {
      map[testKey] = { solved: {}, failed: {}, updatedAt: now };
    }
    const record = {
      pos: String(payload.pos ?? ''),
      title: String(payload.title ?? '').slice(0, 200),
      reasonCode: String(payload.reasonCode || 'EXTRACTION_FAILED'),
      message: redactSecrets(String(payload.message || '')).slice(0, 500),
      failedAt: Number(payload.failedAt) || now,
    };
    map[testKey].failed[taskKey] = record;
    map[testKey].updatedAt = now;
    return { changed: true, value: map[testKey] };
  });
  return { ok: true, testMemory: value };
}

export async function handleSyncSolvedTasks(payload = {}) {
  const items = Array.isArray(payload.items) ? payload.items : [];
  if (items.length === 0) {
    return handleGetSolvedMemory(payload.testKey || '');
  }
  const primaryTestKey = typeof payload.testKey === 'string' ? payload.testKey.trim() : '';
  const { map } = await mutateSolvedMemory((mem, now) => {
    let changed = false;
    for (const item of items) {
      if (!item || typeof item !== 'object') continue;
      const tKey = typeof item.testKey === 'string' ? item.testKey.trim() : primaryTestKey;
      const kKey = typeof item.taskKey === 'string' ? item.taskKey.trim() : '';
      if (!tKey || !kKey) continue;
      if (!mem[tKey]) {
        mem[tKey] = { solved: {}, failed: {}, updatedAt: now };
      }
      if (!mem[tKey].solved[kKey]) {
        mem[tKey].solved[kKey] = {
          pos: String(item.pos ?? ''),
          title: String(item.title ?? '').slice(0, 200),
          solvedAt: now,
          via: String(item.via || 'dom_is_answered'),
        };
        if (mem[tKey].failed && mem[tKey].failed[kKey]) {
          delete mem[tKey].failed[kKey];
        }
        mem[tKey].updatedAt = now;
        changed = true;
      }
    }
    return { changed };
  });

  const testMemory =
    primaryTestKey && map[primaryTestKey]
      ? map[primaryTestKey]
      : { solved: {}, failed: {}, updatedAt: 0 };
  return { ok: true, testMemory };
}

// ---------------------------------------------------------------------------
// Auto-Run (Autopilot) Storage Normalization, RPM Rate Limiter & Controls
// ---------------------------------------------------------------------------

/**
 * Normalize `qaAutoRunSettings` to enforce the strict storage contract.
 *
 * @param {Record<string, unknown> | null | undefined} raw
 * @returns {{ minSec: number, maxSec: number, maxPerMin: number, stopOnFillError: boolean, autoFinishTest: boolean }}
 */
export function normalizeAutoRunSettings(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};

  const hasMin =
    src.minSec !== undefined && src.minSec !== null && src.minSec !== '' && typeof src.minSec !== 'boolean';
  const rawMin = hasMin ? Number(src.minSec) : NaN;
  const minSec = Number.isFinite(rawMin)
    ? Math.max(3, Math.round(rawMin))
    : DEFAULT_AUTORUN_SETTINGS.minSec;

  const hasMax =
    src.maxSec !== undefined && src.maxSec !== null && src.maxSec !== '' && typeof src.maxSec !== 'boolean';
  const rawMax = hasMax ? Number(src.maxSec) : NaN;
  const maxSec = Math.max(
    minSec,
    Number.isFinite(rawMax) ? Math.max(3, Math.round(rawMax)) : DEFAULT_AUTORUN_SETTINGS.maxSec
  );

  const hasRpm =
    src.maxPerMin !== undefined &&
    src.maxPerMin !== null &&
    src.maxPerMin !== '' &&
    typeof src.maxPerMin !== 'boolean';
  const rawRpm = hasRpm ? Number(src.maxPerMin) : NaN;
  const maxPerMin = Number.isFinite(rawRpm)
    ? Math.min(60, Math.max(1, Math.floor(rawRpm)))
    : DEFAULT_AUTORUN_SETTINGS.maxPerMin;

  const stopOnFillError =
    typeof src.stopOnFillError === 'boolean'
      ? src.stopOnFillError
      : DEFAULT_AUTORUN_SETTINGS.stopOnFillError;

  const autoFinishTest =
    typeof src.autoFinishTest === 'boolean'
      ? src.autoFinishTest
      : DEFAULT_AUTORUN_SETTINGS.autoFinishTest;

  const hasMaxRetries =
    src.maxApiRetryRounds !== undefined &&
    src.maxApiRetryRounds !== null &&
    src.maxApiRetryRounds !== '' &&
    typeof src.maxApiRetryRounds !== 'boolean';
  const rawMaxRetries = hasMaxRetries ? Number(src.maxApiRetryRounds) : NaN;
  const maxApiRetryRounds = Number.isFinite(rawMaxRetries)
    ? Math.min(15, Math.max(1, Math.floor(rawMaxRetries)))
    : DEFAULT_AUTORUN_SETTINGS.maxApiRetryRounds;

  const hasBaseDelay =
    src.baseRetryDelaySec !== undefined &&
    src.baseRetryDelaySec !== null &&
    src.baseRetryDelaySec !== '' &&
    typeof src.baseRetryDelaySec !== 'boolean';
  const rawBaseDelay = hasBaseDelay ? Number(src.baseRetryDelaySec) : NaN;
  const baseRetryDelaySec = Number.isFinite(rawBaseDelay)
    ? Math.min(300, Math.max(5, Math.round(rawBaseDelay)))
    : DEFAULT_AUTORUN_SETTINGS.baseRetryDelaySec;

  const hasMaxDelay =
    src.maxRetryDelaySec !== undefined &&
    src.maxRetryDelaySec !== null &&
    src.maxRetryDelaySec !== '' &&
    typeof src.maxRetryDelaySec !== 'boolean';
  const rawMaxDelay = hasMaxDelay ? Number(src.maxRetryDelaySec) : NaN;
  const maxRetryDelaySec = Math.max(
    baseRetryDelaySec,
    Number.isFinite(rawMaxDelay)
      ? Math.min(1800, Math.max(30, Math.round(rawMaxDelay)))
      : DEFAULT_AUTORUN_SETTINGS.maxRetryDelaySec
  );

  const hasMult =
    src.retryBackoffMultiplier !== undefined &&
    src.retryBackoffMultiplier !== null &&
    src.retryBackoffMultiplier !== '' &&
    typeof src.retryBackoffMultiplier !== 'boolean';
  const rawMult = hasMult ? Number(src.retryBackoffMultiplier) : NaN;
  const retryBackoffMultiplier = Number.isFinite(rawMult)
    ? Math.round(Math.min(5, Math.max(1, rawMult)) * 100) / 100
    : DEFAULT_AUTORUN_SETTINGS.retryBackoffMultiplier;

  const skipUnsolvableTasks =
    typeof src.skipUnsolvableTasks === 'boolean'
      ? src.skipUnsolvableTasks
      : DEFAULT_AUTORUN_SETTINGS.skipUnsolvableTasks;

  return {
    minSec,
    maxSec,
    maxPerMin,
    stopOnFillError,
    autoFinishTest,
    maxApiRetryRounds,
    baseRetryDelaySec,
    maxRetryDelaySec,
    retryBackoffMultiplier,
    skipUnsolvableTasks,
  };
}

/**
 * Filter and sort epoch-ms timestamps within `windowMs` of `now`.
 *
 * @param {unknown} rawList
 * @param {number} now
 * @param {number} windowMs
 * @returns {number[]}
 */
function pruneRequestTimestamps(rawList, now, windowMs) {
  if (!Array.isArray(rawList)) {
    return [];
  }
  return rawList
    .map((v) => Number(v))
    .filter((ts) => Number.isFinite(ts) && ts > 0 && now - ts <= windowMs && ts <= now + 5000)
    .sort((a, b) => a - b);
}

/**
 * Normalize `qaAutoRun` state, auto-expiring stale active runs older than 2 hours.
 *
 * @param {Record<string, unknown> | null | undefined} raw
 * @param {number} [now]
 * @returns {Record<string, any>}
 */
export function normalizeAutoRunState(raw, now = Date.now()) {
  const src = raw && typeof raw === 'object' ? raw : {};

  const rawStartedAt = Number(src.startedAt);
  const startedAt = Number.isFinite(rawStartedAt) && rawStartedAt > 0 ? Math.floor(rawStartedAt) : 0;

  const rawUpdatedAt = Number(src.updatedAt);
  const updatedAt = Number.isFinite(rawUpdatedAt) && rawUpdatedAt > 0 ? Math.floor(rawUpdatedAt) : 0;

  let active = Boolean(src.active);
  let phase =
    typeof src.phase === 'string' && VALID_AUTORUN_PHASES.has(src.phase) ? src.phase : 'idle';
  let statusText = typeof src.statusText === 'string' ? src.statusText : '';
  const rawNextActionAt = Number(src.nextActionAt);
  let nextActionAt =
    Number.isFinite(rawNextActionAt) && rawNextActionAt > 0 ? Math.floor(rawNextActionAt) : 0;

  const refTs = updatedAt || startedAt;
  if (active && refTs > 0 && now - refTs > AUTORUN_EXPIRE_MS) {
    active = false;
    phase = 'stopped';
    statusText = 'Expired';
    nextActionAt = 0;
  }

  const rawSolved = Number(src.solvedCount);
  const solvedCount = Number.isFinite(rawSolved) && rawSolved >= 0 ? Math.floor(rawSolved) : 0;

  const rawRetries = Number(src.sameUrlRetries);
  const sameUrlRetries = Number.isFinite(rawRetries) && rawRetries >= 0 ? Math.floor(rawRetries) : 0;

  const rawApiRetryRound = Number(src.apiRetryRound);
  const apiRetryRound =
    Number.isFinite(rawApiRetryRound) && rawApiRetryRound >= 0 ? Math.floor(rawApiRetryRound) : 0;

  const lastAllApiError = typeof src.lastAllApiError === 'string' ? src.lastAllApiError : '';

  const failedTaskList = Array.isArray(src.failedTaskList)
    ? src.failedTaskList
        .filter((item) => item && typeof item === 'object' && typeof item.taskKey === 'string')
        .map((item) => ({
          taskKey: String(item.taskKey),
          pos: String(item.pos ?? ''),
          title: String(item.title ?? ''),
          reasonCode: String(item.reasonCode ?? ''),
          message: String(item.message ?? ''),
        }))
    : [];

  const requestTimestamps = pruneRequestTimestamps(src.requestTimestamps, now, AUTORUN_RPM_KEEP_MS);
  const visitedTaskUrls = Array.isArray(src.visitedTaskUrls)
    ? src.visitedTaskUrls.filter((u) => typeof u === 'string' && u.trim().length > 0)
    : [];
  const lastSubmittedUrl = typeof src.lastSubmittedUrl === 'string' ? src.lastSubmittedUrl : '';

  return {
    active,
    startedAt,
    updatedAt,
    solvedCount,
    phase,
    statusText,
    nextActionAt,
    requestTimestamps,
    visitedTaskUrls,
    lastSubmittedUrl,
    sameUrlRetries,
    apiRetryRound,
    lastAllApiError,
    failedTaskList,
  };
}

/**
 * Forward `{ type: 'AUTORUN_TICK' }` to the sender tab or currently active tab.
 *
 * @param {chrome.runtime.MessageSender | undefined} sender
 */
async function notifyActiveTabAutoRunTick(sender) {
  if (typeof chrome === 'undefined' || !chrome.tabs || typeof chrome.tabs.sendMessage !== 'function') {
    return;
  }

  let targetTabId =
    sender && sender.tab && typeof sender.tab.id === 'number' ? sender.tab.id : null;

  if (targetTabId === null && typeof chrome.tabs.query === 'function') {
    try {
      let tabs = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!Array.isArray(tabs) || tabs.length === 0) {
        tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      }
      if (Array.isArray(tabs) && tabs[0] && typeof tabs[0].id === 'number') {
        targetTabId = tabs[0].id;
      }
    } catch {
      targetTabId = null;
    }
  }

  if (targetTabId !== null) {
    try {
      await chrome.tabs.sendMessage(targetTabId, { type: 'AUTORUN_TICK' });
    } catch {
      // Tab may have closed, navigated, or not match content script host permissions
    }
  }
}

/**
 * Initialize `qaAutoRun` with `active: true`, reset run counters while keeping recent
 * `requestTimestamps` within the last 65 seconds, log to `qaLogs`, and notify the active tab.
 *
 * @param {chrome.runtime.MessageSender} [sender]
 * @returns {Promise<{ ok: true, state: Record<string, any> }>}
 */
export function handleStartAutoRun(sender) {
  const runStart = async () => {
    const now = Date.now();
    const stored =
      (await chrome.storage.local.get([AUTORUN_STATE_STORAGE_KEY, AUTORUN_SETTINGS_STORAGE_KEY])) ||
      {};
    const prev = normalizeAutoRunState(stored[AUTORUN_STATE_STORAGE_KEY], now);
    const recentTimestamps = pruneRequestTimestamps(
      prev.requestTimestamps,
      now,
      AUTORUN_RPM_KEEP_MS
    );

    const nextState = {
      active: true,
      startedAt: now,
      updatedAt: now,
      solvedCount: 0,
      phase: 'idle',
      statusText: 'Starting Auto-Run...',
      nextActionAt: 0,
      requestTimestamps: recentTimestamps,
      visitedTaskUrls: [],
      lastSubmittedUrl: '',
      sameUrlRetries: 0,
      apiRetryRound: 0,
      lastAllApiError: '',
      failedTaskList: [],
    };

    const writePayload = { [AUTORUN_STATE_STORAGE_KEY]: nextState };
    if (!stored[AUTORUN_SETTINGS_STORAGE_KEY] || typeof stored[AUTORUN_SETTINGS_STORAGE_KEY] !== 'object') {
      writePayload[AUTORUN_SETTINGS_STORAGE_KEY] = { ...DEFAULT_AUTORUN_SETTINGS };
    }

    await chrome.storage.local.set(writePayload);
    await appendLog('info', 'Auto-Run started');
    await notifyActiveTabAutoRunTick(sender);

    return { ok: true, state: nextState };
  };

  const next = autoRunUpdateChain.then(runStart, runStart);
  autoRunUpdateChain = next.catch(() => {});
  return next;
}

/**
 * Stop Auto-Run (`active: false`, `phase: "stopped"`, `nextActionAt: 0`) and log to `qaLogs`.
 *
 * @param {string} [reason]
 * @returns {Promise<{ ok: true, state: Record<string, any> }>}
 */
export function handleStopAutoRun(reason = '') {
  const runStop = async () => {
    const now = Date.now();
    const stored = (await chrome.storage.local.get([AUTORUN_STATE_STORAGE_KEY])) || {};
    const prev = normalizeAutoRunState(stored[AUTORUN_STATE_STORAGE_KEY], now);
    const reasonText = typeof reason === 'string' ? reason.trim() : '';

    const nextState = {
      ...prev,
      active: false,
      updatedAt: now,
      phase: 'stopped',
      statusText: reasonText || 'Stopped',
      nextActionAt: 0,
      requestTimestamps: pruneRequestTimestamps(prev.requestTimestamps, now, AUTORUN_RPM_KEEP_MS),
    };

    await chrome.storage.local.set({ [AUTORUN_STATE_STORAGE_KEY]: nextState });
    await appendLog('info', reasonText ? `Auto-Run stopped: ${reasonText}` : 'Auto-Run stopped');

    return { ok: true, state: nextState };
  };

  const next = autoRunUpdateChain.then(runStop, runStop);
  autoRunUpdateChain = next.catch(() => {});
  return next;
}

/**
 * Sliding-window RPM rate limiter backed by `qaAutoRun.requestTimestamps` and
 * `qaAutoRunSettings.maxPerMin`.
 *
 * @returns {Promise<{ ok: true, allowed: boolean, waitMs: number }>}
 */
export function handleCheckAndRecordRpm() {
  const runCheck = async () => {
    const now = Date.now();
    const stored =
      (await chrome.storage.local.get([AUTORUN_STATE_STORAGE_KEY, AUTORUN_SETTINGS_STORAGE_KEY])) ||
      {};
    const settings = normalizeAutoRunSettings(stored[AUTORUN_SETTINGS_STORAGE_KEY]);
    const currentState = normalizeAutoRunState(stored[AUTORUN_STATE_STORAGE_KEY], now);
    const timestamps = pruneRequestTimestamps(
      currentState.requestTimestamps,
      now,
      AUTORUN_RPM_WINDOW_MS
    );

    if (timestamps.length >= settings.maxPerMin) {
      const waitMs = Math.max(1000, timestamps[0] + 61000 - now);
      return { ok: true, allowed: false, waitMs };
    }

    timestamps.push(now);
    const nextState = {
      ...currentState,
      requestTimestamps: timestamps,
      updatedAt: now,
    };

    await chrome.storage.local.set({ [AUTORUN_STATE_STORAGE_KEY]: nextState });
    return { ok: true, allowed: true, waitMs: 0 };
  };

  const next = autoRunUpdateChain.then(runCheck, runCheck);
  autoRunUpdateChain = next.catch(() => {});
  return next;
}

// ---------------------------------------------------------------------------
// Runtime Message Router
// ---------------------------------------------------------------------------

function dispatchRuntimeMessage(message, sender) {
  switch (message.type) {
    case 'RUN_ANALYSIS':
      return handleRunAnalysis(message.payload, { tabUrl: sender?.tab?.url || '' });
    case 'GET_PROVIDER_PRESETS':
      return handleGetProviderPresets();
    case 'UPSERT_PROFILE':
      return handleUpsertProfile(message.profile);
    case 'DELETE_PROFILE':
      return handleDeleteProfile(message.profileId);
    case 'MOVE_PROFILE':
      return handleMoveProfile(message.profileId, message.direction);
    case 'SET_PROFILE_ENABLED':
      return handleSetProfileEnabled(message.profileId, message.enabled);
    case 'SET_AUTO_SWITCH_DISABLED':
      return handleSetAutoSwitchDisabled(message.disabled);
    case 'SOLO_PROFILE':
      return handleSoloProfile(message.profileId);
    case 'ENABLE_ALL_PROFILES':
      return handleEnableAllProfiles();
    case 'UPDATE_BUDGET':
      return handleUpdateBudget({
        remaining: message.remaining,
        maxBudget: message.maxBudget,
        resetSpent: message.resetSpent,
      });
    case 'SET_ACTIVE_PROFILE':
      return handleSetActiveProfile(message.profileId);
    case 'NEXT_ACTIVE_PROFILE':
      return handleNextActiveProfile();
    case 'FETCH_PROVIDER_MODELS':
      return handleFetchProviderModels(
        message.providerType,
        message.apiKey,
        message.baseUrl,
        message.accountIndex,
        message.protocol
      );
    case 'TEST_GEMINI_WEB_SESSION':
      return handleTestGeminiWebSession(message.accountIndex);
    case 'LIST_GEMINI_WEB_ACCOUNTS':
      return handleListGeminiWebAccounts(message.maxSlots);
    case 'RESET_PROFILE_STATUSES':
      return handleResetProfileStatuses();
    case 'CLEAR_LOGS':
      return handleClearLogs();
    case 'APPEND_LOG':
      return appendLog(message.level, message.message, message.details).then(() => ({ ok: true }));
    case 'PREPARE_API_RETRY_ROUND':
      return handlePrepareApiRetryRound(message.round, message.maxRounds);
    case 'CLEAR_SOLVED_MEMORY':
      return handleClearSolvedMemory(message.testKey);
    case 'GET_SOLVED_MEMORY':
      return handleGetSolvedMemory(message.testKey);
    case 'RECORD_SOLVED_TASK':
      return handleRecordSolvedTask(message);
    case 'RECORD_FAILED_TASK':
      return handleRecordFailedTask(message);
    case 'SYNC_SOLVED_TASKS':
      return handleSyncSolvedTasks(message);
    case 'START_AUTORUN':
      return handleStartAutoRun(sender);
    case 'STOP_AUTORUN':
      return handleStopAutoRun(message.reason);
    case 'CHECK_AND_RECORD_RPM':
      return handleCheckAndRecordRpm();
    default:
      return null;
  }
}

if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!message || typeof message.type !== 'string') {
      return false;
    }

    const promise = dispatchRuntimeMessage(message, sender);
    if (!promise) {
      return false;
    }

    promise
      .then((result) => {
        try {
          sendResponse(result);
        } catch {
          // Tab or message channel closed before response arrived
        }
      })
      .catch((err) => {
        try {
          sendResponse({
            ok: false,
            error: redactSecrets(
              err && err.message ? err.message : 'Unhandled background worker error.'
            ),
          });
        } catch {
          // Tab or message channel closed before response arrived
        }
      });

    return true;
  });
}

export {
  MODEL_PRICING,
  PROVIDER_PRESETS,
  STORAGE_KEYS,
  calculateProfileRequestCost,
  calculateRequestCost,
  getActiveModelId,
};
