/**
 * Shared pricing and configuration constants for YaKlass QA Assistant.
 * Imported as an ES module by both `popup.js` and `background.js`.
 */

/**
 * Storage keys used in `chrome.storage.local`.
 */
export const STORAGE_KEYS = {
  SETTINGS: 'qaSettings',
  BUDGET: 'qaBudget',
  CUSTOM_PRICING: 'qaCustomPricing',
  FETCHED_MODELS: 'qaFetchedModels',
  PROFILES: 'qaProfiles',
  LOGS: 'qaLogs',
};

/**
 * Supported Gemini model pricing in USD per 1,000,000 tokens.
 * Note: Thinking tokens (`thoughtsTokenCount`) are billed at the `output` rate.
 *
 * @type {Record<string, { input: number | null, output: number | null, freeTier: boolean }>}
 */
export const MODEL_PRICING = {
  'gemini-4-hydrogen': { input: 1.50, output: 7.50, freeTier: true },
  'gemini-4-helium': { input: null, output: null, freeTier: false },
  'gemini-4-neon': { input: 3.00, output: 15.00, freeTier: false },
  'gemini-4-carbon': { input: 4.00, output: 20.00, freeTier: false },
  'gemini-3.8-flash': { input: 0.75, output: 3.75, freeTier: true },
  'gemini-3.5-flash-lite': { input: 0.30, output: 2.50, freeTier: true },
};

/**
 * Sentinel value in the model dropdown representing a user-entered custom model ID.
 */
export const CUSTOM_MODEL_OPTION = '__custom__';

/**
 * Supported reasoning/thinking levels.
 */
export const REASONING_LEVELS = ['low', 'medium', 'high', 'xhigh'];

/**
 * Default values persisted under `chrome.storage.local.qaSettings`.
 */
export const DEFAULT_SETTINGS = {
  apiKey: '',
  model: 'gemini-4-hydrogen',
  customModel: '',
  reasoningLevel: 'medium',
};

/**
 * Default values persisted under `chrome.storage.local.qaBudget`.
 */
export const DEFAULT_BUDGET = {
  remaining: 10.0,
  totalBudget: 10.0,
  totalSpent: 0.0,
  totalBudgetUsd: 10.0,
  totalSpentUsd: 0.0,
  requestCount: 0,
  lastCost: 0.0,
  lastRequestCostUsd: 0.0,
  lastRequestUnknownPricing: false,
};

/**
 * Normalize a Gemini model identifier by trimming whitespace and removing
 * any accidental leading `models/` resource prefix.
 *
 * @param {unknown} rawModelId
 * @returns {string}
 */
export function normalizeModelId(rawModelId) {
  if (typeof rawModelId !== 'string') {
    return '';
  }
  return rawModelId.trim().replace(/^models\//i, '').trim();
}

/**
 * Safely parse a non-negative finite number, rejecting `null`, `undefined`,
 * empty strings, and booleans (which `Number()` would otherwise coerce to `0`).
 *
 * @param {unknown} value
 * @param {number} fallback
 * @returns {number}
 */
function toNonNegativeNumber(value, fallback) {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') {
    return fallback;
  }
  const num = Number(value);
  return Number.isFinite(num) && num >= 0 ? num : fallback;
}

/**
 * Parse a user-entered non-negative decimal string supporting both `.` and `,`
 * decimal separators (e.g., `"1.5"`, `"1,5"`, `"0"`).
 * Returns `null` when empty, negative, or invalid.
 *
 * @param {unknown} rawValue
 * @returns {number | null}
 */
export function parseDecimalInput(rawValue) {
  if (typeof rawValue === 'number') {
    return Number.isFinite(rawValue) && rawValue >= 0 ? rawValue : null;
  }
  if (typeof rawValue !== 'string') {
    return null;
  }
  const trimmed = rawValue.trim();
  if (!trimmed) {
    return null;
  }
  if (!/^(?:\d+(?:[.,]\d*)?|[.,]\d+)$/.test(trimmed)) {
    return null;
  }
  const normalized = trimmed.replace(',', '.');
  const num = Number(normalized);
  return Number.isFinite(num) && num >= 0 ? num : null;
}

/**
 * Normalize a persisted `qaSettings` object with safe defaults.
 *
 * @param {Record<string, unknown> | null | undefined} raw
 * @returns {{ apiKey: string, model: string, customModel: string, reasoningLevel: string }}
 */
export function normalizeSettings(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const rawModel = typeof src.model === 'string' ? src.model.trim() : DEFAULT_SETTINGS.model;
  const normalizedModel =
    rawModel === CUSTOM_MODEL_OPTION ? CUSTOM_MODEL_OPTION : normalizeModelId(rawModel);
  const rawReasoning =
    typeof src.reasoningLevel === 'string' ? src.reasoningLevel.trim() : DEFAULT_SETTINGS.reasoningLevel;

  return {
    apiKey: typeof src.apiKey === 'string' ? src.apiKey.trim() : DEFAULT_SETTINGS.apiKey,
    model: normalizedModel || DEFAULT_SETTINGS.model,
    customModel: typeof src.customModel === 'string' ? src.customModel.trim() : DEFAULT_SETTINGS.customModel,
    reasoningLevel: REASONING_LEVELS.includes(rawReasoning)
      ? rawReasoning
      : DEFAULT_SETTINGS.reasoningLevel,
  };
}

function hasValidNumber(value) {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') {
    return false;
  }
  const num = Number(value);
  return Number.isFinite(num) && num >= 0;
}

/**
 * Normalize a persisted `qaBudget` object with safe defaults.
 * Keeps canonical `remaining`, `totalBudget`, `totalSpent`, `lastCost` fields
 * synchronized with legacy `*Usd` aliases.
 *
 * @param {Record<string, unknown> | null | undefined} raw
 * @returns {{ remaining: number, totalBudget: number, totalSpent: number, totalBudgetUsd: number, totalSpentUsd: number, requestCount: number, lastCost: number, lastRequestCostUsd: number, lastRequestUnknownPricing: boolean }}
 */
export function normalizeBudget(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  let totalBudget = hasValidNumber(src.totalBudget)
    ? Number(src.totalBudget)
    : toNonNegativeNumber(src.totalBudgetUsd, DEFAULT_BUDGET.totalBudget);
  const totalSpent = hasValidNumber(src.totalSpent)
    ? Number(src.totalSpent)
    : toNonNegativeNumber(src.totalSpentUsd, DEFAULT_BUDGET.totalSpent);
  const remaining = hasValidNumber(src.remaining)
    ? Number(src.remaining)
    : Math.max(0, totalBudget - totalSpent);
  if (remaining > totalBudget) {
    totalBudget = remaining;
  }
  const requestCount = Math.floor(toNonNegativeNumber(src.requestCount, DEFAULT_BUDGET.requestCount));
  const lastCost = hasValidNumber(src.lastCost)
    ? Number(src.lastCost)
    : toNonNegativeNumber(src.lastRequestCostUsd, DEFAULT_BUDGET.lastCost);

  return {
    remaining,
    totalBudget,
    totalSpent,
    totalBudgetUsd: totalBudget,
    totalSpentUsd: totalSpent,
    requestCount,
    lastCost,
    lastRequestCostUsd: lastCost,
    lastRequestUnknownPricing: Boolean(src.lastRequestUnknownPricing),
  };
}

/**
 * Resolve the effective model ID from a `qaSettings` object.
 *
 * @param {{ model?: string, customModel?: string }} settings
 * @returns {string}
 */
export function getActiveModelId(settings) {
  if (!settings || typeof settings !== 'object') {
    return DEFAULT_SETTINGS.model;
  }
  if (settings.model === CUSTOM_MODEL_OPTION) {
    return normalizeModelId(settings.customModel || '');
  }
  return normalizeModelId(settings.model || DEFAULT_SETTINGS.model) || DEFAULT_SETTINGS.model;
}

/**
 * Resolve effective pricing for a model, prioritizing user-saved `qaCustomPricing[modelId]`
 * over hardcoded `MODEL_PRICING[modelId]`.
 *
 * @param {string} modelId
 * @param {Record<string, { input?: number | null, output?: number | null }> | null | undefined} [customPricing]
 * @returns {{ input: number, output: number, source: 'custom' | 'default', freeTier?: boolean } | null}
 */
export function getEffectiveModelPricing(modelId, customPricing = null) {
  const normalizedId = normalizeModelId(modelId);
  if (!normalizedId) {
    return null;
  }

  if (
    customPricing &&
    typeof customPricing === 'object' &&
    Object.prototype.hasOwnProperty.call(customPricing, normalizedId)
  ) {
    const customEntry = customPricing[normalizedId];
    if (
      customEntry &&
      typeof customEntry === 'object' &&
      hasValidNumber(customEntry.input) &&
      hasValidNumber(customEntry.output)
    ) {
      return {
        input: Number(customEntry.input),
        output: Number(customEntry.output),
        source: 'custom',
      };
    }
  }

  const defaultEntry = Object.prototype.hasOwnProperty.call(MODEL_PRICING, normalizedId)
    ? MODEL_PRICING[normalizedId]
    : undefined;
  if (
    defaultEntry &&
    defaultEntry.input !== null &&
    defaultEntry.output !== null &&
    Number.isFinite(defaultEntry.input) &&
    Number.isFinite(defaultEntry.output) &&
    defaultEntry.input >= 0 &&
    defaultEntry.output >= 0
  ) {
    return {
      input: defaultEntry.input,
      output: defaultEntry.output,
      freeTier: defaultEntry.freeTier,
      source: 'default',
    };
  }

  return null;
}

/**
 * Check whether a model is missing from both `qaCustomPricing` and `MODEL_PRICING`
 * or has `null`/unpublished pricing.
 *
 * @param {string} modelId - Gemini model identifier.
 * @param {Record<string, { input?: number | null, output?: number | null }> | null | undefined} [customPricing]
 * @returns {boolean}
 */
export function hasUnknownPricing(modelId, customPricing = null) {
  return getEffectiveModelPricing(modelId, customPricing) === null;
}

/**
 * Calculate the USD cost of a single Gemini API request from its `usageMetadata`.
 * Always prioritizes `customPricing[modelId]` (`qaCustomPricing`) over hardcoded `MODEL_PRICING`.
 * Thinking tokens (`thoughtsTokenCount`) are billed at the model's `output` rate.
 * Missing fields, null-priced models, or custom/unlisted models safely default to `0`.
 *
 * @param {string} modelId - Gemini model identifier.
 * @param {{ promptTokenCount?: number, candidatesTokenCount?: number, thoughtsTokenCount?: number } | null | undefined} usageMetadata
 * @param {Record<string, { input?: number | null, output?: number | null }> | null | undefined} [customPricing]
 * @returns {number} Estimated request cost in USD.
 */
export function calculateRequestCost(modelId, usageMetadata, customPricing = null) {
  const pricing = getEffectiveModelPricing(modelId, customPricing);
  if (!pricing || !usageMetadata || typeof usageMetadata !== 'object') {
    return 0;
  }

  const promptTokens = toNonNegativeNumber(usageMetadata.promptTokenCount, 0);
  const candidateTokens = toNonNegativeNumber(usageMetadata.candidatesTokenCount, 0);
  const thoughtTokens = toNonNegativeNumber(usageMetadata.thoughtsTokenCount, 0);

  const inputCost = (promptTokens / 1_000_000) * pricing.input;
  const outputCost = ((candidateTokens + thoughtTokens) / 1_000_000) * pricing.output;
  const totalCost = inputCost + outputCost;

  return Number.isFinite(totalCost) && totalCost >= 0 ? totalCost : 0;
}

/**
 * Resolve effective pricing for a multi-provider profile request.
 * Priority:
 * 1. Explicit non-zero `profilePricing` (`{ input, output }`) configured on the profile.
 * 2. Model pricing from `qaCustomPricing` or `MODEL_PRICING` (via `getEffectiveModelPricing`).
 * 3. Explicit zero `profilePricing` (`{ input: 0, output: 0 }`) when no catalog rate applies.
 * 4. `null` when pricing is unknown.
 *
 * @param {string} modelId
 * @param {{ input?: number | null, output?: number | null } | null | undefined} [profilePricing]
 * @param {Record<string, { input?: number | null, output?: number | null }> | null | undefined} [customPricing]
 * @returns {{ input: number, output: number, source: 'profile' | 'custom' | 'default', freeTier?: boolean } | null}
 */
export function getEffectiveProfilePricing(modelId, profilePricing = null, customPricing = null) {
  const hasProfilePricing =
    profilePricing &&
    typeof profilePricing === 'object' &&
    hasValidNumber(profilePricing.input) &&
    hasValidNumber(profilePricing.output);

  if (hasProfilePricing) {
    const input = Number(profilePricing.input);
    const output = Number(profilePricing.output);
    if (input > 0 || output > 0) {
      return {
        input,
        output,
        source: 'profile',
      };
    }
  }

  const catalogOrCustom = getEffectiveModelPricing(modelId, customPricing);
  if (catalogOrCustom) {
    return catalogOrCustom;
  }

  if (hasProfilePricing) {
    return {
      input: 0,
      output: 0,
      source: 'profile',
    };
  }

  return null;
}

/**
 * Calculate the USD cost of a provider request using profile-level pricing first,
 * falling back to `qaCustomPricing` and `MODEL_PRICING` in `pricing.js`.
 *
 * @param {string} modelId
 * @param {{ promptTokenCount?: number, candidatesTokenCount?: number, thoughtsTokenCount?: number } | null | undefined} usageMetadata
 * @param {{ input?: number | null, output?: number | null } | null | undefined} [profilePricing]
 * @param {Record<string, { input?: number | null, output?: number | null }> | null | undefined} [customPricing]
 * @returns {number}
 */
export function calculateProfileRequestCost(
  modelId,
  usageMetadata,
  profilePricing = null,
  customPricing = null
) {
  const pricing = getEffectiveProfilePricing(modelId, profilePricing, customPricing);
  if (!pricing || !usageMetadata || typeof usageMetadata !== 'object') {
    return 0;
  }

  const promptTokens = toNonNegativeNumber(usageMetadata.promptTokenCount, 0);
  const candidateTokens = toNonNegativeNumber(usageMetadata.candidatesTokenCount, 0);
  const thoughtTokens = toNonNegativeNumber(usageMetadata.thoughtsTokenCount, 0);

  const inputCost = (promptTokens / 1_000_000) * pricing.input;
  const outputCost = ((candidateTokens + thoughtTokens) / 1_000_000) * pricing.output;
  const totalCost = inputCost + outputCost;

  return Number.isFinite(totalCost) && totalCost >= 0 ? totalCost : 0;
}
