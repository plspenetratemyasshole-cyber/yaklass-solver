import { PROVIDER_PRESETS } from './providers.js';
import {
  DEFAULT_BUDGET,
  STORAGE_KEYS,
  normalizeBudget,
  parseDecimalInput,
} from './pricing.js';

const PROVIDER_ORDER = [
  'gemini',
  'gemini_web',
  'mistral',
  'openrouter',
  'groq',
  'nvidia',
  'github',
  'deepseek',
  'anthropic',
  'custom',
];

const elements = {
  // Top bar & status strip
  saveStatus: document.getElementById('saveStatus'),
  autoFillBtn: document.getElementById('autoFillBtn'),
  activeStatusDot: document.getElementById('activeStatusDot'),
  activeProviderLabel: document.getElementById('activeProviderLabel'),
  nextProviderBtn: document.getElementById('nextProviderBtn'),

  // Auto-Run (Autopilot)
  autoRunToggleBtn: document.getElementById('autoRunToggleBtn'),
  autoRunStatusBadge: document.getElementById('autoRunStatusBadge'),
  autoRunMinSec: document.getElementById('autoRunMinSec'),
  autoRunMaxSec: document.getElementById('autoRunMaxSec'),
  autoRunMaxPerMin: document.getElementById('autoRunMaxPerMin'),
  autoRunMaxApiRetryRounds: document.getElementById('autoRunMaxApiRetryRounds'),
  autoRunBaseRetryDelaySec: document.getElementById('autoRunBaseRetryDelaySec'),
  autoRunMaxRetryDelaySec: document.getElementById('autoRunMaxRetryDelaySec'),
  autoRunRetrySchedulePreview: document.getElementById('autoRunRetrySchedulePreview'),
  autoRunStopOnFillError: document.getElementById('autoRunStopOnFillError'),
  autoRunAutoFinishTest: document.getElementById('autoRunAutoFinishTest'),
  autoRunSkipUnsolvableTasks: document.getElementById('autoRunSkipUnsolvableTasks'),
  autoRunMemorySummary: document.getElementById('autoRunMemorySummary'),
  resetSolvedMemoryBtn: document.getElementById('resetSolvedMemoryBtn'),

  // Providers pool
  providersCountBadge: document.getElementById('providersCountBadge'),
  lockAutoSwitchPill: document.getElementById('lockAutoSwitchPill'),
  lockAutoSwitchCb: document.getElementById('lockAutoSwitchCb'),
  enableAllProvidersBtn: document.getElementById('enableAllProvidersBtn'),
  resetStatusesBtn: document.getElementById('resetStatusesBtn'),
  addProviderBtn: document.getElementById('addProviderBtn'),
  providersListView: document.getElementById('providersListView'),
  providersList: document.getElementById('providersList'),
  providersEmptyState: document.getElementById('providersEmptyState'),
  quickConnectGeminiWebBtn: document.getElementById('quickConnectGeminiWebBtn'),

  // Add / Edit form
  providerForm: document.getElementById('providerForm'),
  providerFormTitle: document.getElementById('providerFormTitle'),
  cancelProviderTopBtn: document.getElementById('cancelProviderTopBtn'),
  cancelProviderBtn: document.getElementById('cancelProviderBtn'),
  saveProviderBtn: document.getElementById('saveProviderBtn'),
  formProviderType: document.getElementById('formProviderType'),
  formProviderName: document.getElementById('formProviderName'),
  formApiKeySection: document.getElementById('formApiKeySection'),
  formApiKey: document.getElementById('formApiKey'),
  providerKeyLink: document.getElementById('providerKeyLink'),
  providerKeyHint: document.getElementById('providerKeyHint'),
  toggleFormKeyBtn: document.getElementById('toggleFormKeyBtn'),
  formBrowserSessionSection: document.getElementById('formBrowserSessionSection'),
  formAccountSelect: document.getElementById('formAccountSelect'),
  scanGeminiAccountsBtn: document.getElementById('scanGeminiAccountsBtn'),
  geminiAccountScanStatus: document.getElementById('geminiAccountScanStatus'),
  formAccountIndex: document.getElementById('formAccountIndex'),
  formAutoDeleteChat: document.getElementById('formAutoDeleteChat'),
  checkGeminiSessionBtn: document.getElementById('checkGeminiSessionBtn'),
  geminiSessionStatus: document.getElementById('geminiSessionStatus'),
  formBaseUrlSection: document.getElementById('formBaseUrlSection'),
  formBaseUrl: document.getElementById('formBaseUrl'),
  formBaseUrlInputWrap: document.getElementById('formBaseUrlInputWrap'),
  formBaseUrlCollapsedHint: document.getElementById('formBaseUrlCollapsedHint'),
  formBaseUrlPreview: document.getElementById('formBaseUrlPreview'),
  expandBaseUrlBtn: document.getElementById('expandBaseUrlBtn'),
  toggleBaseUrlBtn: document.getElementById('toggleBaseUrlBtn'),
  formModelSelect: document.getElementById('formModelSelect'),
  formSelectedModelPreview: document.getElementById('formSelectedModelPreview'),
  formFetchModelsBtn: document.getElementById('formFetchModelsBtn'),
  formCustomModelInput: document.getElementById('formCustomModelInput'),
  formFetchStatus: document.getElementById('formFetchStatus'),
  formGeminiWebReasoningHint: document.getElementById('formGeminiWebReasoningHint'),
  formReasoningVisionRow: document.getElementById('formReasoningVisionRow'),
  formReasoningField: document.getElementById('formReasoningField'),
  formReasoningLevel: document.getElementById('formReasoningLevel'),
  formSupportsVision: document.getElementById('formSupportsVision'),
  formPricingRow: document.getElementById('formPricingRow'),
  formInputPrice: document.getElementById('formInputPrice'),
  formOutputPrice: document.getElementById('formOutputPrice'),
  formErrorHint: document.getElementById('formErrorHint'),

  // Budget
  remainingDisplay: document.getElementById('remainingDisplay'),
  resetSpentBtn: document.getElementById('resetSpentBtn'),
  budgetProgressBar: document.getElementById('budgetProgressBar'),
  budgetProgressFill: document.getElementById('budgetProgressFill'),
  totalSpentDisplay: document.getElementById('totalSpentDisplay'),
  requestCountDisplay: document.getElementById('requestCountDisplay'),
  lastCostDisplay: document.getElementById('lastCostDisplay'),
  remainingBudgetInput: document.getElementById('remainingBudgetInput'),
  totalBudgetInput: document.getElementById('totalBudgetInput'),
  saveBudgetBtn: document.getElementById('saveBudgetBtn'),
  budgetErrorHint: document.getElementById('budgetErrorHint'),

  // Console
  logsCountBadge: document.getElementById('logsCountBadge'),
  copyLogsBtn: document.getElementById('copyLogsBtn'),
  clearLogsBtn: document.getElementById('clearLogsBtn'),
  logsConsole: document.getElementById('logsConsole'),
};

const AUTORUN_SETTINGS_KEY = 'qaAutoRunSettings';
const AUTORUN_STATE_KEY = 'qaAutoRun';
const SOLVED_TASKS_STORAGE_KEY = 'qaSolvedTasksByTest';
const DEFAULT_AUTORUN_SETTINGS = Object.freeze({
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
const DEFAULT_AUTORUN_STATE = Object.freeze({
  active: false,
  startedAt: 0,
  updatedAt: 0,
  solvedCount: 0,
  phase: 'idle',
  statusText: '',
  nextActionAt: 0,
  apiRetryRound: 0,
  lastAllApiError: '',
  failedTaskList: [],
});

let statusTimer = null;
let cooldownTicker = null;
let autoRunTicker = null;

let profilesStore = { profiles: [], activeProfileId: '', disableAutoSwitch: false };
let currentBudget = { ...DEFAULT_BUDGET };
let autoRunSettings = { ...DEFAULT_AUTORUN_SETTINGS };
let autoRunState = { ...DEFAULT_AUTORUN_STATE };
let solvedTasksByTest = {};
let activeTabTestKey = '';
let fetchedModelsByProvider = {};
let currentLogs = [];
const expandedLogIds = new Set();

// Form state
let editingProfileId = null;
let formBaseUrlExpanded = false;
let formAccountEmail = '';
let formAccountTier = '';
let formModelLabel = '';
let scannedGeminiAccounts = [];
let geminiAccountsScannedInForm = false;
let isScanningGeminiAccounts = false;
let lastAutoSuggestedGeminiName = '';

const GEMINI_WEB_HEX_MODEL_RE = /^[0-9a-f]{16}$/;
const GEMINI_WEB_AUTO_MODEL_ENTRY = Object.freeze({
  id: 'auto',
  name: 'Auto',
  subtitle: '',
  label: 'Auto (модель по умолчанию)',
  isThinking: false,
});

// ---------------------------------------------------------------------------
// Utility Helpers
// ---------------------------------------------------------------------------

function showStatus(label, tone = 'success', durationMs = 1800) {
  elements.saveStatus.textContent = label;
  elements.saveStatus.classList.remove('error', 'warn');
  if (tone === 'error' || tone === 'warn') {
    elements.saveStatus.classList.add(tone);
  }
  elements.saveStatus.classList.add('visible');
  if (statusTimer) {
    clearTimeout(statusTimer);
  }
  statusTimer = setTimeout(() => {
    elements.saveStatus.classList.remove('visible');
  }, durationMs);
}

function setHint(el, message = '', tone = '') {
  if (!el) return;
  el.classList.remove('hidden', 'error', 'success');
  if (!message) {
    el.textContent = '';
    el.classList.add('hidden');
    return;
  }
  el.textContent = message;
  if (tone === 'error' || tone === 'success') {
    el.classList.add(tone);
  }
}

function maskApiKey(apiKey) {
  const trimmed = typeof apiKey === 'string' ? apiKey.trim() : '';
  if (!trimmed) return '';
  if (trimmed.length <= 6) return '***';
  if (trimmed.length <= 8) return `${trimmed.slice(0, 2)}...${trimmed.slice(-2)}`;
  const prefixLen = trimmed.startsWith('sk-') ? 3 : 4;
  return `${trimmed.slice(0, prefixLen)}...${trimmed.slice(-3)}`;
}

function formatUsd(value, decimals = 2) {
  const num = Number.isFinite(Number(value)) ? Number(value) : 0;
  const sign = num < 0 ? '-' : '';
  return `${sign}$${Math.abs(num).toFixed(decimals)}`;
}

function formatLogTime(ts) {
  const date = new Date(Number(ts) || Date.now());
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

function formatPriceInput(val) {
  const num = Number(val);
  if (!Number.isFinite(num) || num < 0) return '0';
  return String(num);
}

function isGeminiWebProviderType(providerType) {
  if (providerType === 'gemini_web') return true;
  const preset = PROVIDER_PRESETS[providerType];
  return Boolean(preset && (preset.protocol === 'gemini_web' || preset.requiresApiKey === false));
}

function isGeminiWebProfile(profile) {
  if (!profile || typeof profile !== 'object') return false;
  return profile.protocol === 'gemini_web' || isGeminiWebProviderType(profile.providerType);
}

function isProfileConfigured(profile) {
  if (!profile || typeof profile !== 'object' || profile.enabled === false) return false;
  if (isGeminiWebProfile(profile)) return true;
  return typeof profile.apiKey === 'string' && profile.apiKey.trim().length > 0;
}

function normalizeAccountIndex(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  return Math.min(9, Math.max(0, Math.floor(num)));
}

function getFetchedModelsCacheKey(providerType, accountIndex = 0) {
  if (isGeminiWebProviderType(providerType)) {
    return `gemini_web:u${normalizeAccountIndex(accountIndex)}`;
  }
  return providerType;
}

function normalizeModelEntry(item) {
  if (typeof item === 'string') {
    const clean = item.trim();
    if (!clean) return null;
    if (clean === 'auto') {
      return { ...GEMINI_WEB_AUTO_MODEL_ENTRY };
    }
    return { id: clean, name: clean, subtitle: '', label: clean, isThinking: false };
  }
  if (item && typeof item === 'object') {
    const id = typeof item.id === 'string' ? item.id.trim() : '';
    if (!id) return null;
    if (id === 'auto') {
      return {
        id: 'auto',
        name: typeof item.name === 'string' && item.name.trim() ? item.name.trim() : 'Auto',
        subtitle: typeof item.subtitle === 'string' ? item.subtitle.trim() : '',
        label:
          typeof item.label === 'string' && item.label.trim()
            ? item.label.trim()
            : 'Auto (модель по умолчанию)',
        isThinking: false,
      };
    }
    const name = typeof item.name === 'string' && item.name.trim() ? item.name.trim() : id;
    const subtitle = typeof item.subtitle === 'string' ? item.subtitle.trim() : '';
    const label =
      typeof item.label === 'string' && item.label.trim()
        ? item.label.trim()
        : subtitle && subtitle.toLowerCase() !== name.toLowerCase()
          ? `${name} — ${subtitle}`
          : name;
    return {
      id,
      name,
      subtitle,
      label,
      isThinking: Boolean(item.isThinking),
    };
  }
  return null;
}

function getTierBadgeMeta(rawTier) {
  const clean = typeof rawTier === 'string' ? rawTier.trim() : '';
  if (!clean) return null;
  const lower = clean.toLowerCase();
  if (lower === 'unknown') return null;
  if (lower === 'ultra') return { tier: 'Ultra', upper: 'ULTRA', className: 'tier-ultra' };
  if (lower === 'pro') return { tier: 'Pro', upper: 'PRO', className: 'tier-pro' };
  if (lower === 'plus') return { tier: 'Plus', upper: 'PLUS', className: 'tier-plus' };
  if (lower === 'free') return { tier: 'Free', upper: 'FREE', className: 'tier-free' };
  return { tier: clean, upper: clean.toUpperCase(), className: 'tier-free' };
}

function getDisplayModelLabel(profile) {
  if (!profile || typeof profile !== 'object') return '—';
  const rawModel = typeof profile.model === 'string' ? profile.model.trim() : '';
  if (isGeminiWebProfile(profile)) {
    if (typeof profile.modelLabel === 'string' && profile.modelLabel.trim()) {
      return profile.modelLabel.trim();
    }
    const cacheKey = getFetchedModelsCacheKey('gemini_web', profile.accountIndex);
    const cachedList = Array.isArray(fetchedModelsByProvider[cacheKey])
      ? fetchedModelsByProvider[cacheKey]
      : [];
    const matched = cachedList.find((m) => m && m.id === rawModel);
    if (matched) {
      return matched.name || matched.label || rawModel;
    }
    if (!rawModel || rawModel.toLowerCase() === 'auto') {
      return 'Auto';
    }
    if (GEMINI_WEB_HEX_MODEL_RE.test(rawModel)) {
      return `${rawModel.slice(0, 8)}…`;
    }
    return rawModel;
  }
  return rawModel || '—';
}

function formatBrowserSessionLabel(profile) {
  const idx = normalizeAccountIndex(profile?.accountIndex);
  const email = typeof profile?.accountEmail === 'string' ? profile.accountEmail.trim() : '';
  if (email) {
    return profile?.autoDeleteChat !== false
      ? `${email} (/u/${idx}) • Temp`
      : `${email} (/u/${idx})`;
  }
  return profile?.autoDeleteChat !== false
    ? `Browser /u/${idx} • Temp Chat`
    : `Browser /u/${idx}`;
}

function renderSessionTestStatus(message = '', tone = '', includeOpenLink = false) {
  const el = elements.geminiSessionStatus;
  if (!el) return;
  el.textContent = '';
  el.classList.remove('hidden', 'error', 'success');
  if (!message) {
    el.classList.add('hidden');
    return;
  }
  el.appendChild(document.createTextNode(message));
  if (includeOpenLink) {
    const link = document.createElement('a');
    link.href = 'https://gemini.google.com/app';
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.className = 'session-status-link';
    link.textContent = 'Open Gemini ↗';
    el.appendChild(link);
  }
  if (tone === 'error' || tone === 'success') {
    el.classList.add(tone);
  }
}

function generateProfileId() {
  return `prof_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
}

function sendBgMessage(message) {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage(message, (response) => {
        if (chrome.runtime.lastError) {
          resolve({ ok: false, error: chrome.runtime.lastError.message || 'Background worker unavailable.' });
          return;
        }
        resolve(response || { ok: false, error: 'No response from background worker.' });
      });
    } catch (err) {
      resolve({ ok: false, error: err?.message || 'Failed to send message.' });
    }
  });
}

function normalizeFetchedModelsMap(raw) {
  if (!raw) return {};
  if (Array.isArray(raw)) {
    const clean = raw.filter((item) => typeof item === 'string' && item.trim()).map((s) => s.trim());
    return clean.length > 0 ? { gemini: clean } : {};
  }
  if (typeof raw === 'object') {
    const out = {};
    for (const [key, list] of Object.entries(raw)) {
      if (!Array.isArray(list)) continue;
      if (key.startsWith('gemini_web')) {
        const seen = new Set();
        const normalized = [];
        for (const item of list) {
          const entry = normalizeModelEntry(item);
          if (entry && !seen.has(entry.id)) {
            seen.add(entry.id);
            normalized.push(entry);
          }
        }
        out[key] = normalized;
      } else {
        out[key] = Array.from(
          new Set(
            list
              .map((item) =>
                typeof item === 'string'
                  ? item.trim()
                  : item && typeof item.id === 'string'
                    ? item.id.trim()
                    : ''
              )
              .filter(Boolean)
          )
        );
      }
    }
    return out;
  }
  return {};
}

function getProfileStatusInfo(profile, isActive, now = Date.now()) {
  if (profile.enabled === false) {
    return { key: 'disabled', label: 'DISABLED' };
  }
  if (profile.status === 'invalid') {
    return { key: 'invalid', label: 'INVALID' };
  }
  if (profile.status === 'cooldown' && Number(profile.cooldownUntil) > now) {
    const secs = Math.max(1, Math.ceil((Number(profile.cooldownUntil) - now) / 1000));
    return { key: 'cooldown', label: `429 ${secs}s`, secs };
  }
  if (isActive) {
    return { key: 'active', label: 'ACTIVE' };
  }
  if (profile.status === 'ok') {
    return { key: 'ok', label: 'OK' };
  }
  return { key: 'idle', label: 'IDLE' };
}

function normalizeLocalProfilesStore(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const list = Array.isArray(src.profiles) ? src.profiles.map((p) => ({ ...p })) : [];
  const disableAutoSwitch = src.disableAutoSwitch === true;
  let activeProfileId = typeof src.activeProfileId === 'string' ? src.activeProfileId.trim() : '';
  if (!activeProfileId || !list.some((p) => p.id === activeProfileId && p.enabled !== false)) {
    const fallback =
      list.find((p) => isProfileConfigured(p)) ||
      list.find((p) => p.enabled !== false);
    activeProfileId = fallback ? fallback.id : '';
  }
  return { profiles: list, activeProfileId, disableAutoSwitch };
}

async function persistProfilesStore(nextStore, label = '') {
  profilesStore = normalizeLocalProfilesStore(nextStore);
  await chrome.storage.local.set({ [STORAGE_KEYS.PROFILES]: profilesStore });
  renderActiveStrip();
  renderProvidersList();
  if (label) showStatus(label);
}

// ---------------------------------------------------------------------------
// Active Status Strip & Providers List Rendering
// ---------------------------------------------------------------------------

function renderActiveStrip() {
  const { profiles, activeProfileId, disableAutoSwitch } = profilesStore;
  const isLocked = disableAutoSwitch === true;
  const active = profiles.find((p) => p.id === activeProfileId && p.enabled !== false) || null;
  const now = Date.now();

  if (elements.lockAutoSwitchCb) {
    elements.lockAutoSwitchCb.checked = isLocked;
  }
  if (elements.lockAutoSwitchPill) {
    elements.lockAutoSwitchPill.classList.toggle('is-locked', isLocked);
  }
  if (elements.enableAllProvidersBtn) {
    elements.enableAllProvidersBtn.disabled = !profiles.some((p) => p.enabled === false);
  }

  elements.activeStatusDot.className = 'status-dot';

  if (!active) {
    elements.activeProviderLabel.textContent =
      profiles.length === 0 ? 'None configured' : '⚠ No Active API (all disabled)';
    elements.activeProviderLabel.title =
      profiles.length === 0
        ? 'Add a provider profile below to start'
        : 'Enable at least one provider below';
    elements.activeStatusDot.classList.add(profiles.length === 0 ? 'idle' : 'invalid');
    elements.nextProviderBtn.disabled = true;
    return;
  }

  const modelDisplay = getDisplayModelLabel(active);
  const label = `${isLocked ? '🔒 ' : ''}${active.name} • ${modelDisplay}`;
  elements.activeProviderLabel.textContent = label;
  const tierSuffix =
    isGeminiWebProfile(active) && active.accountTier
      ? ` [${String(active.accountTier).toUpperCase()}]`
      : '';
  const credHint = isGeminiWebProfile(active)
    ? ` (${formatBrowserSessionLabel(active)}${tierSuffix})`
    : active.apiKey
      ? ` (${maskApiKey(active.apiKey)})`
      : ' (No API key)';
  elements.activeProviderLabel.title = `${label}${credHint}${isLocked ? ' [LOCKED: no auto-switch]' : ''}`;

  const statusInfo = getProfileStatusInfo(active, true, now);
  elements.activeStatusDot.classList.add(statusInfo.key);

  const enabledCount = profiles.filter((p) => p.enabled !== false).length;
  elements.nextProviderBtn.disabled = enabledCount <= 1;
}

function updateCooldownTickers() {
  const now = Date.now();
  const hasActiveCooldown = profilesStore.profiles.some(
    (p) => p.status === 'cooldown' && Number(p.cooldownUntil) > now
  );

  if (hasActiveCooldown && !cooldownTicker) {
    cooldownTicker = setInterval(() => {
      const currentNow = Date.now();
      let anyRemaining = false;
      let anyExpired = false;

      for (const p of profilesStore.profiles) {
        if (p.status === 'cooldown') {
          if (Number(p.cooldownUntil) > currentNow) {
            anyRemaining = true;
          } else {
            p.status = 'idle';
            p.cooldownUntil = 0;
            anyExpired = true;
          }
        }
      }

      if (anyExpired || anyRemaining) {
        renderActiveStrip();
        renderProvidersList();
      }

      if (!anyRemaining && cooldownTicker) {
        clearInterval(cooldownTicker);
        cooldownTicker = null;
      }
    }, 1000);
  } else if (!hasActiveCooldown && cooldownTicker) {
    clearInterval(cooldownTicker);
    cooldownTicker = null;
  }
}

function renderProvidersList() {
  const { profiles, activeProfileId } = profilesStore;
  const enabledReadyCount = profiles.filter((p) => isProfileConfigured(p)).length;
  elements.providersCountBadge.textContent =
    profiles.length > 0 ? `${enabledReadyCount}/${profiles.length}` : '0';

  elements.providersList.textContent = '';

  if (profiles.length === 0) {
    elements.providersEmptyState.classList.remove('hidden');
    updateCooldownTickers();
    return;
  }

  elements.providersEmptyState.classList.add('hidden');
  const now = Date.now();

  profiles.forEach((profile, index) => {
    const isEnabled = profile.enabled !== false;
    const isActive = isEnabled && profile.id === activeProfileId;
    const statusInfo = getProfileStatusInfo(profile, isActive, now);

    const row = document.createElement('div');
    row.className = 'provider-row';
    row.setAttribute('role', 'listitem');
    if (isActive) row.classList.add('is-active');
    if (!isEnabled) row.classList.add('is-disabled');

    // Left controls column (enable toggle + up/down arrows)
    const controls = document.createElement('div');
    controls.className = 'provider-row-controls';

    // ON/OFF toggle switch
    const toggleBtn = document.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.className = `provider-switch ${isEnabled ? 'is-on' : 'is-off'}`;
    toggleBtn.setAttribute('role', 'switch');
    toggleBtn.setAttribute('aria-checked', String(isEnabled));
    toggleBtn.setAttribute('aria-label', `${isEnabled ? 'Disable' : 'Enable'} ${profile.name}`);
    toggleBtn.title = isEnabled
      ? 'ON — click to hard-disable (never used automatically)'
      : 'OFF — disabled (click to enable)';
    toggleBtn.addEventListener('click', async () => {
      const nextEnabled = !isEnabled;
      toggleBtn.disabled = true;
      try {
        const res = await sendBgMessage({
          type: 'SET_PROFILE_ENABLED',
          profileId: profile.id,
          enabled: nextEnabled,
        });
        if (res.ok) {
          showStatus(nextEnabled ? `${profile.name} ON` : `${profile.name} OFF (hard-disabled)`);
        } else {
          showStatus(res.error || 'Update failed', 'error');
        }
      } finally {
        toggleBtn.disabled = false;
      }
    });
    controls.appendChild(toggleBtn);

    // Priority Up / Down
    const prioWrap = document.createElement('div');
    prioWrap.className = 'priority-controls';

    const upBtn = document.createElement('button');
    upBtn.type = 'button';
    upBtn.className = 'prio-btn';
    upBtn.textContent = '▲';
    upBtn.title = 'Move up (higher priority)';
    upBtn.disabled = index === 0;
    upBtn.addEventListener('click', () => moveProfile(index, -1));

    const downBtn = document.createElement('button');
    downBtn.type = 'button';
    downBtn.className = 'prio-btn';
    downBtn.textContent = '▼';
    downBtn.title = 'Move down (lower priority)';
    downBtn.disabled = index === profiles.length - 1;
    downBtn.addEventListener('click', () => moveProfile(index, 1));

    prioWrap.appendChild(upBtn);
    prioWrap.appendChild(downBtn);
    controls.appendChild(prioWrap);
    row.appendChild(controls);

    // Main body wrapper (2 clean rows + optional error line)
    const body = document.createElement('div');
    body.className = 'provider-body';

    const rawName = typeof profile.name === 'string' ? profile.name.trim() : '';
    const accountEmail = typeof profile.accountEmail === 'string' ? profile.accountEmail.trim() : '';
    const isGeminiWeb = isGeminiWebProfile(profile);
    const isGenericGeminiName =
      !rawName || /^(gemini(\s+web)?|provider|browser|google\s+gemini)$/i.test(rawName);
    const displayTitle =
      isGeminiWeb && accountEmail && isGenericGeminiName
        ? accountEmail
        : rawName || accountEmail || 'Provider';
    const titleHasEmail =
      Boolean(accountEmail) && displayTitle.toLowerCase().includes(accountEmail.toLowerCase());

    // Row 1: Card Header (title left + actions right)
    const lineTop = document.createElement('div');
    lineTop.className = 'provider-line-top';

    const nameEl = document.createElement('span');
    nameEl.className = 'provider-name';
    nameEl.textContent = displayTitle;
    nameEl.title =
      rawName && accountEmail && !titleHasEmail ? `${rawName} (${accountEmail})` : displayTitle;
    lineTop.appendChild(nameEl);

    // Right actions: status pill + Use + Solo + Edit + Delete
    const actions = document.createElement('div');
    actions.className = 'provider-actions';

    const statusPill = document.createElement('span');
    statusPill.className = `status-pill ${statusInfo.key}`;
    statusPill.textContent = statusInfo.label;
    actions.appendChild(statusPill);

    if (!isActive) {
      const useBtn = document.createElement('button');
      useBtn.type = 'button';
      useBtn.className = 'use-btn';
      useBtn.textContent = 'Use';
      useBtn.disabled = !isEnabled;
      useBtn.title = isEnabled
        ? `Force-switch to ${profile.name}`
        : 'Disabled — turn ON first to use';
      useBtn.addEventListener('click', async () => {
        if (!isEnabled) return;
        const res = await sendBgMessage({
          type: 'SET_ACTIVE_PROFILE',
          profileId: profile.id,
        });
        if (res.ok) {
          showStatus(`Active: ${profile.name}`);
        } else {
          showStatus(res.error || 'Switch failed', 'error');
        }
      });
      actions.appendChild(useBtn);
    }

    const soloBtn = document.createElement('button');
    soloBtn.type = 'button';
    soloBtn.className = 'solo-btn';
    soloBtn.textContent = 'Solo';
    soloBtn.title = 'Disable all other APIs and test only this one';
    soloBtn.addEventListener('click', async () => {
      soloBtn.disabled = true;
      try {
        const res = await sendBgMessage({
          type: 'SOLO_PROFILE',
          profileId: profile.id,
        });
        if (res.ok) {
          showStatus(`Solo: only ${profile.name} ON`);
        } else {
          showStatus(res.error || 'Solo failed', 'error');
        }
      } finally {
        soloBtn.disabled = false;
      }
    });
    actions.appendChild(soloBtn);

    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'row-icon-btn';
    editBtn.textContent = '✎';
    editBtn.title = `Edit ${profile.name}`;
    editBtn.setAttribute('aria-label', `Edit ${profile.name}`);
    editBtn.addEventListener('click', () => openProviderForm(profile));
    actions.appendChild(editBtn);

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'row-icon-btn delete';
    delBtn.textContent = '×';
    delBtn.title = `Delete ${profile.name}`;
    delBtn.setAttribute('aria-label', `Delete ${profile.name}`);
    delBtn.addEventListener('click', () => deleteProfile(profile.id));
    actions.appendChild(delBtn);

    lineTop.appendChild(actions);

    // Row 2: Badges / Metadata Row (wraps cleanly)
    const lineBottom = document.createElement('div');
    lineBottom.className = 'provider-line-bottom';

    const modelBadge = document.createElement('span');
    modelBadge.className = 'model-badge';
    const modelDisplay = getDisplayModelLabel(profile);
    modelBadge.textContent = modelDisplay;
    modelBadge.title =
      profile.model && modelDisplay !== profile.model
        ? `${modelDisplay} (${profile.model})`
        : profile.model || '';
    lineBottom.appendChild(modelBadge);

    if (profile.reasoningLevel && profile.reasoningLevel !== 'default') {
      const rBadge = document.createElement('span');
      rBadge.className = 'reasoning-badge';
      rBadge.textContent = profile.reasoningLevel;
      rBadge.title = `Reasoning level: ${profile.reasoningLevel}`;
      lineBottom.appendChild(rBadge);
    }

    if (isGeminiWeb) {
      const tierMeta = getTierBadgeMeta(profile.accountTier);
      if (tierMeta) {
        const tierPill = document.createElement('span');
        tierPill.className = `tier-pill ${tierMeta.className}`;
        tierPill.textContent = tierMeta.upper;
        tierPill.title = `Gemini subscription tier: ${tierMeta.tier}`;
        lineBottom.appendChild(tierPill);
      }

      const fullSessionLabel = formatBrowserSessionLabel(profile);
      if (accountEmail && !titleHasEmail) {
        const emailPill = document.createElement('span');
        emailPill.className = 'session-pill email-pill';
        emailPill.textContent = accountEmail;
        emailPill.title = `${accountEmail} — Uses your logged-in Google Gemini browser session (no API key needed)`;
        lineBottom.appendChild(emailPill);
      }

      const idx = normalizeAccountIndex(profile?.accountIndex);
      const shortSessionLabel = profile?.autoDeleteChat !== false ? `/u/${idx} · Temp` : `/u/${idx}`;
      const sessionPill = document.createElement('span');
      sessionPill.className = 'session-pill';
      sessionPill.textContent = shortSessionLabel;
      sessionPill.title = `${fullSessionLabel} — Uses your logged-in Google Gemini browser session (no API key needed)`;
      lineBottom.appendChild(sessionPill);
    } else {
      const keyEl = document.createElement('span');
      const masked = maskApiKey(profile.apiKey);
      keyEl.className = masked ? 'masked-key' : 'masked-key missing';
      keyEl.textContent = masked || 'No key';
      lineBottom.appendChild(keyEl);

      const presetName =
        (profile.providerType && PROVIDER_PRESETS[profile.providerType]?.name) ||
        profile.providerType ||
        '';
      if (presetName) {
        const typePill = document.createElement('span');
        typePill.className = 'provider-type-pill';
        typePill.textContent = presetName;
        typePill.title = `Provider type: ${presetName}`;
        lineBottom.appendChild(typePill);
      }
    }

    if (profile.supportsVision !== false) {
      const vision = document.createElement('span');
      vision.className = 'vision-icon';
      vision.textContent = '👁';
      vision.title = 'Supports Images / Vision';
      lineBottom.appendChild(vision);
    }

    body.appendChild(lineTop);
    body.appendChild(lineBottom);

    // Inline lastError row
    if (profile.lastError && String(profile.lastError).trim()) {
      const errLine = document.createElement('div');
      errLine.className = 'provider-last-error';
      if (statusInfo.key === 'cooldown') {
        errLine.classList.add('warn');
      }
      errLine.textContent = String(profile.lastError).trim();
      errLine.title = String(profile.lastError).trim();
      body.appendChild(errLine);
    }

    row.appendChild(body);

    elements.providersList.appendChild(row);
  });

  updateCooldownTickers();
}

async function moveProfile(index, direction) {
  const targetIdx = index + direction;
  const list = [...profilesStore.profiles];
  if (targetIdx < 0 || targetIdx >= list.length) return;
  [list[index], list[targetIdx]] = [list[targetIdx], list[index]];
  await persistProfilesStore({ ...profilesStore, profiles: list }, 'Priority updated');
}

async function deleteProfile(profileId) {
  const target = profilesStore.profiles.find((p) => p.id === profileId);
  if (!target) return;
  const nextProfiles = profilesStore.profiles.filter((p) => p.id !== profileId);
  let nextActiveId = profilesStore.activeProfileId;
  if (nextActiveId === profileId) {
    const fallback =
      nextProfiles.find((p) => isProfileConfigured(p)) ||
      nextProfiles.find((p) => p.enabled !== false);
    nextActiveId = fallback ? fallback.id : '';
  }
  await persistProfilesStore(
    {
      profiles: nextProfiles,
      activeProfileId: nextActiveId,
      disableAutoSwitch: profilesStore.disableAutoSwitch === true,
    },
    `Deleted ${target.name}`
  );
}

// ---------------------------------------------------------------------------
// Add / Edit Provider Form Logic
// ---------------------------------------------------------------------------

function populateProviderTypeDropdown() {
  elements.formProviderType.textContent = '';
  for (const key of PROVIDER_ORDER) {
    const preset = PROVIDER_PRESETS[key];
    if (!preset) continue;
    const opt = document.createElement('option');
    opt.value = key;
    opt.textContent = preset.name;
    elements.formProviderType.appendChild(opt);
  }
}

function getCombinedModelEntries(providerType, accountIndex = null) {
  if (isGeminiWebProviderType(providerType)) {
    const idx =
      accountIndex !== null && accountIndex !== undefined
        ? normalizeAccountIndex(accountIndex)
        : normalizeAccountIndex(elements.formAccountIndex?.value);
    const cacheKey = getFetchedModelsCacheKey('gemini_web', idx);
    const cached = Array.isArray(fetchedModelsByProvider[cacheKey])
      ? fetchedModelsByProvider[cacheKey]
      : [];
    const merged = [];
    const seen = new Set();
    const pushEntry = (raw) => {
      const entry = normalizeModelEntry(raw);
      if (entry && !seen.has(entry.id)) {
        seen.add(entry.id);
        merged.push(entry);
      }
    };
    if (cached.length > 0) {
      for (const item of cached) {
        pushEntry(item);
      }
    }
    if (merged.length === 0) {
      pushEntry(GEMINI_WEB_AUTO_MODEL_ENTRY);
    }
    return merged;
  }

  const preset = PROVIDER_PRESETS[providerType] || PROVIDER_PRESETS.custom;
  const presetModels = Array.isArray(preset.presetModels) ? preset.presetModels : [];
  const fetched = Array.isArray(fetchedModelsByProvider[providerType])
    ? fetchedModelsByProvider[providerType]
    : [];
  const merged = [];
  const seen = new Set();
  for (const m of [...presetModels, ...fetched]) {
    const entry = normalizeModelEntry(m);
    if (entry && !seen.has(entry.id)) {
      seen.add(entry.id);
      merged.push(entry);
    }
  }
  return merged;
}

function renderFormModelOptions(providerType, { filter = '', preferredValue = '', accountIndex = null } = {}) {
  const allEntries = getCombinedModelEntries(providerType, accountIndex);
  const query = String(filter || '').trim().toLowerCase();
  const filtered = query
    ? allEntries.filter(
        (entry) =>
          entry.id.toLowerCase().includes(query) ||
          entry.name.toLowerCase().includes(query) ||
          entry.subtitle.toLowerCase().includes(query) ||
          entry.label.toLowerCase().includes(query)
      )
    : allEntries;

  const previous = preferredValue || elements.formModelSelect.value;
  elements.formModelSelect.textContent = '';

  if (filtered.length === 0) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent =
      allEntries.length === 0
        ? '— Use custom model ID below —'
        : '— No matching preset/fetched models —';
    elements.formModelSelect.appendChild(opt);
  } else {
    for (const entry of filtered) {
      const opt = document.createElement('option');
      opt.value = entry.id;
      opt.textContent = entry.label;
      elements.formModelSelect.appendChild(opt);
    }
  }

  if (previous && filtered.some((e) => e.id === previous)) {
    elements.formModelSelect.value = previous;
  } else if (filtered.length > 0) {
    elements.formModelSelect.value = filtered[0].id;
  }

  updateFormSelectedModelPreview();
}

function getEffectiveFormModelSelection() {
  const customTyped = elements.formCustomModelInput.value.trim();
  const dropdownVal = elements.formModelSelect.value.trim();
  const providerType = elements.formProviderType.value;
  const allEntries = getCombinedModelEntries(providerType);
  const isGeminiWeb = isGeminiWebProviderType(providerType);

  if (customTyped) {
    const exactMatch = allEntries.find((e) => e.id === customTyped);
    if (exactMatch) {
      return { id: exactMatch.id, name: exactMatch.name, label: exactMatch.label };
    }
    if (isGeminiWeb) {
      if (GEMINI_WEB_HEX_MODEL_RE.test(customTyped) || customTyped.toLowerCase() === 'auto') {
        const name =
          customTyped.toLowerCase() === 'auto'
            ? GEMINI_WEB_AUTO_MODEL_ENTRY.name
            : formModelLabel && editingProfileId
              ? formModelLabel
              : customTyped;
        const label =
          customTyped.toLowerCase() === 'auto'
            ? GEMINI_WEB_AUTO_MODEL_ENTRY.label
            : name;
        return { id: customTyped, name, label };
      }
      if (dropdownVal) {
        const ddEntry = allEntries.find((e) => e.id === dropdownVal);
        return {
          id: dropdownVal,
          name: ddEntry ? ddEntry.name : dropdownVal,
          label: ddEntry ? ddEntry.label : dropdownVal,
        };
      }
    }
    return { id: customTyped, name: customTyped, label: customTyped };
  }

  if (dropdownVal) {
    const ddEntry = allEntries.find((e) => e.id === dropdownVal);
    return {
      id: dropdownVal,
      name: ddEntry ? ddEntry.name : dropdownVal,
      label: ddEntry ? ddEntry.label : dropdownVal,
    };
  }

  return { id: '', name: '', label: '' };
}

function getEffectiveFormModelId() {
  return getEffectiveFormModelSelection().id;
}

function updateFormSelectedModelPreview() {
  const { id, name, label } = getEffectiveFormModelSelection();
  const display = name || label || id;
  elements.formSelectedModelPreview.textContent = display ? `Using: ${display}` : '';
  elements.formSelectedModelPreview.title =
    id && (label || display) !== id ? `${label || display} (${id})` : display;
}

function requiresEditableBaseUrl(providerType) {
  return providerType === 'custom' || providerType === 'anthropic';
}

function updateBaseUrlVisibility(providerType) {
  const alwaysShow = requiresEditableBaseUrl(providerType);
  const showInput = alwaysShow || formBaseUrlExpanded;

  elements.formBaseUrlInputWrap.classList.toggle('hidden', !showInput);
  elements.formBaseUrlCollapsedHint.classList.toggle('hidden', showInput);
  elements.toggleBaseUrlBtn.classList.toggle('hidden', alwaysShow || !formBaseUrlExpanded);
  elements.formBaseUrlPreview.textContent =
    elements.formBaseUrl.value.trim() || PROVIDER_PRESETS[providerType]?.baseUrl || '';
}

function updateReasoningAvailability(providerType) {
  const preset = PROVIDER_PRESETS[providerType] || PROVIDER_PRESETS.custom;
  const isGeminiWeb = isGeminiWebProviderType(providerType);
  const supported = Boolean(preset.supportsReasoning) && !isGeminiWeb;
  const defaultOpt = elements.formReasoningLevel.querySelector('option[value="default"]');
  if (defaultOpt) {
    defaultOpt.textContent = isGeminiWeb
      ? 'Через выбор модели (Fast / Thinking / Pro)'
      : 'Default (off)';
  }
  elements.formReasoningLevel.disabled = !supported;
  if (!supported) {
    elements.formReasoningLevel.value = 'default';
    elements.formReasoningLevel.title = isGeminiWeb
      ? 'На Gemini Web уровень рассуждения выбирается моделью (Fast / Thinking / Pro).'
      : `${preset.name} does not use reasoning effort parameters.`;
  } else {
    elements.formReasoningLevel.title = 'Optional reasoning/thinking effort level.';
  }
}

function updateApiKeyLink(providerType) {
  const preset = PROVIDER_PRESETS[providerType] || PROVIDER_PRESETS.custom;
  const url = typeof preset.apiKeyUrl === 'string' ? preset.apiKeyUrl.trim() : '';
  const hint = typeof preset.apiKeyHint === 'string' ? preset.apiKeyHint.trim() : '';

  if (elements.providerKeyHint) {
    elements.providerKeyHint.textContent = hint;
    elements.providerKeyHint.classList.toggle('hidden', !hint);
  }

  if (elements.providerKeyLink) {
    if (url) {
      elements.providerKeyLink.href = url;
      elements.providerKeyLink.title = `Open ${preset.name} API keys page`;
      elements.providerKeyLink.classList.remove('hidden');
    } else {
      elements.providerKeyLink.removeAttribute('href');
      elements.providerKeyLink.title = '';
      elements.providerKeyLink.classList.add('hidden');
    }
  }
}

function updateProviderFormMode(providerType) {
  const isGeminiWeb = isGeminiWebProviderType(providerType);
  if (elements.formApiKeySection) {
    elements.formApiKeySection.classList.toggle('hidden', isGeminiWeb);
  }
  if (elements.formBaseUrlSection) {
    elements.formBaseUrlSection.classList.toggle('hidden', isGeminiWeb);
  }
  if (elements.formBrowserSessionSection) {
    elements.formBrowserSessionSection.classList.toggle('hidden', !isGeminiWeb);
  }
  if (elements.formReasoningField) {
    elements.formReasoningField.classList.toggle('hidden', isGeminiWeb);
  }
  if (elements.formReasoningVisionRow) {
    elements.formReasoningVisionRow.style.gridTemplateColumns = isGeminiWeb ? '1fr' : '';
  }
  if (elements.formPricingRow) {
    elements.formPricingRow.classList.toggle('hidden', isGeminiWeb);
  }
  if (elements.formGeminiWebReasoningHint) {
    elements.formGeminiWebReasoningHint.classList.toggle('hidden', !isGeminiWeb);
  }
  if (elements.formFetchModelsBtn) {
    elements.formFetchModelsBtn.classList.remove('hidden');
    elements.formFetchModelsBtn.title = isGeminiWeb
      ? 'Загрузить доступные модели из вашего аккаунта gemini.google.com'
      : 'Fetch available models from this provider API';
  }
  if (!isGeminiWeb) {
    renderSessionTestStatus('');
    setHint(elements.geminiAccountScanStatus, '');
  }
}

function isDefaultOrAutoGeminiName(nameVal) {
  const trimmed = String(nameVal || '').trim();
  if (!trimmed) return true;
  const presetName = PROVIDER_PRESETS.gemini_web?.name || 'Gemini Web (Browser Session)';
  if (
    trimmed === presetName ||
    trimmed === 'Gemini Web (Browser Session)' ||
    trimmed === 'Gemini Web'
  ) {
    return true;
  }
  if (lastAutoSuggestedGeminiName && trimmed === lastAutoSuggestedGeminiName) {
    return true;
  }
  return /^Gemini Web \([^)]+\)$/.test(trimmed);
}

function maybeAutoSuggestGeminiName(email) {
  const cleanEmail = typeof email === 'string' ? email.trim() : '';
  if (!cleanEmail || !cleanEmail.includes('@')) return;
  if (isDefaultOrAutoGeminiName(elements.formProviderName.value)) {
    const suggested = `Gemini Web (${cleanEmail})`;
    elements.formProviderName.value = suggested;
    lastAutoSuggestedGeminiName = suggested;
  }
}

function applyAccountOptionTierStyle(opt, rawTier) {
  const tierMeta = getTierBadgeMeta(rawTier);
  if (!tierMeta) return;
  if (tierMeta.className === 'tier-ultra') {
    opt.style.fontWeight = '700';
    opt.style.color = '#6d28d9';
  } else if (tierMeta.className === 'tier-pro') {
    opt.style.fontWeight = '700';
    opt.style.color = '#b45309';
  } else if (tierMeta.className === 'tier-plus') {
    opt.style.fontWeight = '600';
    opt.style.color = '#1d4ed8';
  } else {
    opt.style.color = '#64748b';
  }
}

function renderGeminiAccountDropdown(selectedIndex) {
  const select = elements.formAccountSelect;
  if (!select) return;
  const idx = normalizeAccountIndex(selectedIndex);
  select.textContent = '';

  if (scannedGeminiAccounts.length === 0) {
    const opt = document.createElement('option');
    if (formAccountEmail) {
      const tierMeta = getTierBadgeMeta(formAccountTier);
      const tierTag = tierMeta ? ` [${tierMeta.upper}]` : '';
      opt.value = String(idx);
      opt.textContent = `/u/${idx} — ${formAccountEmail}${tierTag}`;
      applyAccountOptionTierStyle(opt, formAccountTier);
    } else {
      opt.value = '';
      opt.textContent = '— Нажмите «Найти аккаунты» —';
    }
    select.appendChild(opt);
    return;
  }

  let matched = false;
  for (const acc of scannedGeminiAccounts) {
    const opt = document.createElement('option');
    opt.value = String(acc.accountIndex);
    const tierMeta = getTierBadgeMeta(acc.planTier);
    const tierTag = tierMeta ? ` [${tierMeta.upper}]` : '';
    opt.textContent = `/u/${acc.accountIndex} — ${acc.email}${tierTag}`;
    applyAccountOptionTierStyle(opt, acc.planTier);
    select.appendChild(opt);
    if (acc.accountIndex === idx) {
      matched = true;
    }
  }

  if (matched) {
    select.value = String(idx);
  } else {
    const customOpt = document.createElement('option');
    customOpt.value = '';
    customOpt.textContent = `— Вручную (/u/${idx}) —`;
    select.insertBefore(customOpt, select.firstChild);
    select.value = '';
  }
}

async function cacheGeminiWebModelsForAccount(accountIndex, models) {
  if (!Array.isArray(models) || models.length === 0) return;
  const cacheKey = getFetchedModelsCacheKey('gemini_web', accountIndex);
  const normalized = [];
  const seen = new Set();
  for (const item of models) {
    const entry = normalizeModelEntry(item);
    if (entry && !seen.has(entry.id)) {
      seen.add(entry.id);
      normalized.push(entry);
    }
  }
  if (normalized.length === 0) return;
  fetchedModelsByProvider = {
    ...fetchedModelsByProvider,
    [cacheKey]: normalized,
  };
  await chrome.storage.local.set({ [STORAGE_KEYS.FETCHED_MODELS]: fetchedModelsByProvider });
}

async function handleScanGeminiAccounts() {
  if (isScanningGeminiAccounts) return;
  isScanningGeminiAccounts = true;
  geminiAccountsScannedInForm = true;

  const btn = elements.scanGeminiAccountsBtn;
  const prevLabel = btn ? btn.textContent : 'Найти аккаунты';
  if (btn) {
    btn.disabled = true;
    btn.textContent = 'Поиск…';
  }
  setHint(elements.geminiAccountScanStatus, 'Поиск аккаунтов...');

  try {
    const res = await sendBgMessage({ type: 'LIST_GEMINI_WEB_ACCOUNTS' });
    if (res && res.ok) {
      scannedGeminiAccounts = Array.isArray(res.accounts) ? res.accounts : [];
      let anyCached = false;
      const nextMap = { ...fetchedModelsByProvider };
      for (const acc of scannedGeminiAccounts) {
        if (acc && Array.isArray(acc.models) && acc.models.length > 0) {
          const cacheKey = getFetchedModelsCacheKey('gemini_web', acc.accountIndex);
          const normalized = [];
          const seen = new Set();
          for (const item of acc.models) {
            const entry = normalizeModelEntry(item);
            if (entry && !seen.has(entry.id)) {
              seen.add(entry.id);
              normalized.push(entry);
            }
          }
          if (normalized.length > 0) {
            nextMap[cacheKey] = normalized;
            anyCached = true;
          }
        }
      }
      if (anyCached) {
        fetchedModelsByProvider = nextMap;
        await chrome.storage.local.set({ [STORAGE_KEYS.FETCHED_MODELS]: fetchedModelsByProvider });
      }

      const currentIdx = normalizeAccountIndex(elements.formAccountIndex?.value);
      let selected = scannedGeminiAccounts.find((a) => a.accountIndex === currentIdx) || null;
      if (!selected && !editingProfileId && scannedGeminiAccounts.length > 0) {
        selected = scannedGeminiAccounts[0];
      }
      if (selected) {
        if (elements.formAccountIndex) {
          elements.formAccountIndex.value = String(selected.accountIndex);
        }
        const email =
          typeof selected.email === 'string' && selected.email.includes('@')
            ? selected.email.trim()
            : '';
        if (email) {
          formAccountEmail = email;
          maybeAutoSuggestGeminiName(email);
        }
        if (typeof selected.planTier === 'string' && selected.planTier.trim()) {
          formAccountTier = selected.planTier.trim();
        }
      }
      const activeIdx = normalizeAccountIndex(elements.formAccountIndex?.value);
      renderGeminiAccountDropdown(activeIdx);
      if (isGeminiWebProviderType(elements.formProviderType.value)) {
        const currentChoice =
          elements.formCustomModelInput.value.trim() || elements.formModelSelect.value;
        renderFormModelOptions('gemini_web', {
          filter: '',
          preferredValue: currentChoice,
          accountIndex: activeIdx,
        });
        if (
          currentChoice &&
          (getCombinedModelEntries('gemini_web', activeIdx).some((e) => e.id === currentChoice) ||
            currentChoice.toLowerCase() === 'auto')
        ) {
          elements.formCustomModelInput.value = '';
          updateFormSelectedModelPreview();
        }
      }
      if (scannedGeminiAccounts.length > 0) {
        setHint(
          elements.geminiAccountScanStatus,
          `Найдено аккаунтов: ${scannedGeminiAccounts.length}`,
          'success'
        );
      } else {
        setHint(
          elements.geminiAccountScanStatus,
          'Аккаунты не найдены. Войдите в gemini.google.com.',
          'error'
        );
      }
    } else {
      scannedGeminiAccounts = [];
      renderGeminiAccountDropdown(normalizeAccountIndex(elements.formAccountIndex?.value));
      setHint(
        elements.geminiAccountScanStatus,
        res?.error || 'Не удалось найти аккаунты Google.',
        'error'
      );
    }
  } catch (err) {
    scannedGeminiAccounts = [];
    renderGeminiAccountDropdown(normalizeAccountIndex(elements.formAccountIndex?.value));
    setHint(
      elements.geminiAccountScanStatus,
      err?.message || 'Ошибка поиска аккаунтов Google.',
      'error'
    );
  } finally {
    isScanningGeminiAccounts = false;
    if (btn) {
      btn.disabled = false;
      btn.textContent = prevLabel;
    }
  }
}

function applyPresetToForm(providerType, { keepApiKey = true } = {}) {
  const preset = PROVIDER_PRESETS[providerType] || PROVIDER_PRESETS.custom;
  const isGeminiWeb = isGeminiWebProviderType(providerType);
  elements.formProviderName.value = preset.name;
  elements.formBaseUrl.value = preset.baseUrl;
  elements.formSupportsVision.checked = isGeminiWeb ? true : Boolean(preset.supportsVisionDefault);
  elements.formCustomModelInput.value = '';
  if (!keepApiKey) {
    elements.formApiKey.value = '';
  }
  if (isGeminiWeb) {
    formAccountEmail = '';
    formAccountTier = '';
    formModelLabel = '';
    lastAutoSuggestedGeminiName = '';
    if (elements.formAccountIndex) elements.formAccountIndex.value = '0';
    if (elements.formAutoDeleteChat) elements.formAutoDeleteChat.checked = true;
    renderGeminiAccountDropdown(0);
  }
  updateProviderFormMode(providerType);
  formBaseUrlExpanded = requiresEditableBaseUrl(providerType);
  updateBaseUrlVisibility(providerType);
  updateReasoningAvailability(providerType);
  updateApiKeyLink(providerType);
  if (preset.supportsReasoning) {
    elements.formReasoningLevel.value = providerType === 'gemini' ? 'medium' : 'default';
  }
  renderFormModelOptions(providerType, { preferredValue: preset.defaultModel });
  setHint(elements.formFetchStatus, '');
  setHint(elements.formErrorHint, '');
  renderSessionTestStatus('');
  if (isGeminiWeb && !geminiAccountsScannedInForm) {
    void handleScanGeminiAccounts();
  }
}

function openProviderForm(profile = null) {
  editingProfileId = profile ? profile.id : null;
  geminiAccountsScannedInForm = false;
  scannedGeminiAccounts = [];
  formAccountEmail = '';
  formAccountTier = '';
  formModelLabel = '';
  lastAutoSuggestedGeminiName = '';
  setHint(elements.geminiAccountScanStatus, '');
  elements.providerFormTitle.textContent = profile ? `Edit ${profile.name}` : 'Add Provider';

  // Reset key visibility
  elements.formApiKey.type = 'password';
  elements.toggleFormKeyBtn.textContent = 'Show';
  elements.toggleFormKeyBtn.setAttribute('aria-pressed', 'false');

  if (profile) {
    const providerType = Object.prototype.hasOwnProperty.call(PROVIDER_PRESETS, profile.providerType)
      ? profile.providerType
      : 'custom';
    const preset = PROVIDER_PRESETS[providerType];

    const isGeminiWeb = isGeminiWebProviderType(providerType);
    elements.formProviderType.value = providerType;
    elements.formProviderName.value = profile.name || preset.name;
    elements.formApiKey.value = profile.apiKey || '';
    elements.formBaseUrl.value = profile.baseUrl || preset.baseUrl;
    elements.formSupportsVision.checked = profile.supportsVision !== false;
    elements.formInputPrice.value = formatPriceInput(profile.pricing?.input ?? 0);
    elements.formOutputPrice.value = formatPriceInput(profile.pricing?.output ?? 0);
    if (elements.formAccountIndex) {
      elements.formAccountIndex.value = String(normalizeAccountIndex(profile.accountIndex));
    }
    if (elements.formAutoDeleteChat) {
      elements.formAutoDeleteChat.checked = profile.autoDeleteChat !== false;
    }
    if (isGeminiWeb) {
      formAccountEmail =
        typeof profile.accountEmail === 'string' ? profile.accountEmail.trim() : '';
      formAccountTier =
        typeof profile.accountTier === 'string' ? profile.accountTier.trim() : '';
      formModelLabel =
        typeof profile.modelLabel === 'string' ? profile.modelLabel.trim() : '';
      renderGeminiAccountDropdown(normalizeAccountIndex(profile.accountIndex));
    }

    updateProviderFormMode(providerType);
    formBaseUrlExpanded =
      requiresEditableBaseUrl(providerType) || (profile.baseUrl && profile.baseUrl !== preset.baseUrl);
    updateBaseUrlVisibility(providerType);
    updateReasoningAvailability(providerType);
    updateApiKeyLink(providerType);
    if (preset.supportsReasoning) {
      elements.formReasoningLevel.value = profile.reasoningLevel || 'default';
    }

    const availableEntries = getCombinedModelEntries(providerType, profile.accountIndex);
    if (profile.model && availableEntries.some((e) => e.id === profile.model)) {
      elements.formCustomModelInput.value = '';
      renderFormModelOptions(providerType, {
        preferredValue: profile.model,
        accountIndex: profile.accountIndex,
      });
    } else if (isGeminiWeb && (!profile.model || profile.model.toLowerCase() === 'auto') && availableEntries.length > 0) {
      elements.formCustomModelInput.value = '';
      renderFormModelOptions(providerType, {
        preferredValue: availableEntries[0].id,
        accountIndex: profile.accountIndex,
      });
    } else {
      elements.formCustomModelInput.value = profile.model || '';
      renderFormModelOptions(providerType, {
        preferredValue: preset.defaultModel,
        accountIndex: profile.accountIndex,
      });
    }
    setHint(elements.formFetchStatus, '');
    setHint(elements.formErrorHint, '');
    renderSessionTestStatus('');
    if (isGeminiWeb) {
      void handleScanGeminiAccounts();
      if (elements.formAccountSelect) {
        elements.formAccountSelect.focus();
      }
    }
  } else {
    elements.formProviderType.value = 'gemini';
    elements.formInputPrice.value = '0';
    elements.formOutputPrice.value = '0';
    applyPresetToForm('gemini', { keepApiKey: false });
  }

  elements.providersListView.classList.add('hidden');
  elements.addProviderBtn.disabled = true;
  elements.providerForm.classList.remove('hidden');
  if (!isGeminiWebProviderType(elements.formProviderType.value)) {
    elements.formApiKey.focus();
  }
}

function closeProviderForm() {
  editingProfileId = null;
  geminiAccountsScannedInForm = false;
  formAccountEmail = '';
  formAccountTier = '';
  formModelLabel = '';
  lastAutoSuggestedGeminiName = '';
  elements.providerForm.classList.add('hidden');
  elements.providersListView.classList.remove('hidden');
  elements.addProviderBtn.disabled = false;
  setHint(elements.formFetchStatus, '');
  setHint(elements.formErrorHint, '');
  setHint(elements.geminiAccountScanStatus, '');
  renderSessionTestStatus('');
}

async function handleCheckGeminiSession() {
  const btn = elements.checkGeminiSessionBtn;
  const accountIndex = normalizeAccountIndex(elements.formAccountIndex?.value);
  if (elements.formAccountIndex) {
    elements.formAccountIndex.value = String(accountIndex);
  }
  const prevLabel = btn ? btn.textContent : 'Check Google Session';
  if (btn) {
    btn.disabled = true;
    btn.textContent = 'Checking…';
  }
  renderSessionTestStatus(`Проверка сессии (/u/${accountIndex})…`);
  try {
    const res = await sendBgMessage({
      type: 'TEST_GEMINI_WEB_SESSION',
      accountIndex,
    });
    if (res && res.ok) {
      const checkedIdx = normalizeAccountIndex(res.accountIndex);
      const detectedEmail = typeof res.email === 'string' ? res.email.trim() : '';
      const planTier = typeof res.planTier === 'string' && res.planTier.trim() ? res.planTier.trim() : 'Unknown';
      const models = Array.isArray(res.models) ? res.models : [];
      const modelsCount = Number.isFinite(Number(res.modelsCount))
        ? Number(res.modelsCount)
        : models.filter((m) => m && m.id && m.id !== 'auto').length;

      formAccountTier = planTier;
      if (detectedEmail) {
        formAccountEmail = detectedEmail;
        maybeAutoSuggestGeminiName(detectedEmail);
      }

      const existingAcc = scannedGeminiAccounts.find((a) => a.accountIndex === checkedIdx);
      if (existingAcc) {
        existingAcc.planTier = planTier;
        existingAcc.modelsCount = modelsCount;
        if (detectedEmail) existingAcc.email = detectedEmail;
      }
      renderGeminiAccountDropdown(checkedIdx);

      if (models.length > 0) {
        await cacheGeminiWebModelsForAccount(checkedIdx, models);
        const currentChoice =
          elements.formCustomModelInput.value.trim() || elements.formModelSelect.value;
        renderFormModelOptions('gemini_web', {
          filter: '',
          preferredValue: currentChoice,
          accountIndex: checkedIdx,
        });
        if (
          currentChoice &&
          (getCombinedModelEntries('gemini_web', checkedIdx).some((e) => e.id === currentChoice) ||
            currentChoice.toLowerCase() === 'auto')
        ) {
          elements.formCustomModelInput.value = '';
          updateFormSelectedModelPreview();
        }
      } else {
        void handleFormFetchModels();
      }

      const tierUpper = planTier.toUpperCase();
      if (detectedEmail) {
        renderSessionTestStatus(
          `✓ Активна: ${detectedEmail} (/u/${checkedIdx}) • Подписка: ${tierUpper} • Моделей: ${modelsCount}`,
          'success'
        );
      } else {
        renderSessionTestStatus(
          `✓ Сессия активна (/u/${checkedIdx}) • Подписка: ${tierUpper} • Моделей: ${modelsCount}`,
          'success'
        );
      }
    } else {
      renderSessionTestStatus(
        `${res?.error || `Нет активной сессии gemini.google.com (/u/${accountIndex}).`} `,
        'error',
        true
      );
    }
  } catch (err) {
    renderSessionTestStatus(`${err?.message || 'Ошибка проверки сессии.'} `, 'error', true);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = prevLabel;
    }
  }
}

async function handleQuickConnectGeminiWeb() {
  const btn = elements.quickConnectGeminiWebBtn;
  if (btn) btn.disabled = true;
  try {
    const preset = PROVIDER_PRESETS.gemini_web || {};
    const profilePayload = {
      name: preset.name || 'Gemini Web (Browser Session)',
      providerType: 'gemini_web',
      baseUrl: preset.baseUrl || 'https://gemini.google.com',
      apiKey: '',
      model: preset.defaultModel || 'auto',
      reasoningLevel: 'default',
      supportsVision: true,
      accountIndex: 0,
      autoDeleteChat: true,
      enabled: true,
      pricing: { input: 0, output: 0 },
    };
    const res = await sendBgMessage({
      type: 'UPSERT_PROFILE',
      profile: profilePayload,
    });
    if (res && res.ok) {
      showStatus('Browser Gemini connected!');
    } else {
      showStatus(res?.error || 'Failed to connect Browser Gemini', 'error');
    }
  } catch (err) {
    showStatus(err?.message || 'Failed to connect Browser Gemini', 'error');
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function handleFormFetchModels() {
  const providerType = elements.formProviderType.value;
  const isGeminiWeb = isGeminiWebProviderType(providerType);
  const apiKey = elements.formApiKey.value.trim();
  const baseUrl = elements.formBaseUrl.value.trim();
  const accountIndex = normalizeAccountIndex(elements.formAccountIndex?.value);

  if (!isGeminiWeb && !apiKey) {
    setHint(elements.formFetchStatus, 'Enter an API key first.', 'error');
    return;
  }

  const prevLabel = elements.formFetchModelsBtn.textContent;
  elements.formFetchModelsBtn.disabled = true;
  elements.formFetchModelsBtn.textContent = 'Fetching…';
  setHint(
    elements.formFetchStatus,
    isGeminiWeb ? `Загрузка моделей (/u/${accountIndex})…` : 'Fetching models…'
  );

  const res = await sendBgMessage({
    type: 'FETCH_PROVIDER_MODELS',
    providerType,
    ...(isGeminiWeb ? { accountIndex } : { apiKey, baseUrl }),
  });

  elements.formFetchModelsBtn.disabled = false;
  elements.formFetchModelsBtn.textContent = prevLabel;

  if (!res || !res.ok) {
    setHint(elements.formFetchStatus, res?.error || 'Failed to fetch models.', 'error');
    return;
  }

  const models = Array.isArray(res.models) ? res.models : [];
  if (isGeminiWeb) {
    const resolvedIdx = normalizeAccountIndex(res.accountIndex ?? accountIndex);
    const planTier = typeof res.planTier === 'string' && res.planTier.trim() ? res.planTier.trim() : 'Unknown';
    const detectedEmail = typeof res.email === 'string' ? res.email.trim() : '';
    const matchedCount =
      res.debugInfo && Number.isFinite(Number(res.debugInfo.matchedCount))
        ? Number(res.debugInfo.matchedCount)
        : models.filter((m) => m && m.id && m.id !== 'auto').length;

    formAccountTier = planTier;
    if (detectedEmail) {
      formAccountEmail = detectedEmail;
      maybeAutoSuggestGeminiName(detectedEmail);
    }
    const existingAcc = scannedGeminiAccounts.find((a) => a.accountIndex === resolvedIdx);
    if (existingAcc) {
      existingAcc.planTier = planTier;
      existingAcc.modelsCount = matchedCount;
      if (detectedEmail) existingAcc.email = detectedEmail;
    }
    renderGeminiAccountDropdown(resolvedIdx);

    await cacheGeminiWebModelsForAccount(resolvedIdx, models);

    const currentChoice = elements.formCustomModelInput.value.trim() || elements.formModelSelect.value;
    renderFormModelOptions('gemini_web', {
      filter: '',
      preferredValue: currentChoice,
      accountIndex: resolvedIdx,
    });
    if (
      currentChoice &&
      (getCombinedModelEntries('gemini_web', resolvedIdx).some((e) => e.id === currentChoice) ||
        currentChoice.toLowerCase() === 'auto')
    ) {
      elements.formCustomModelInput.value = '';
      updateFormSelectedModelPreview();
    }

    if (matchedCount > 0) {
      setHint(
        elements.formFetchStatus,
        `Загружено моделей: ${matchedCount} (${planTier.toUpperCase()})`,
        'success'
      );
    } else {
      setHint(
        elements.formFetchStatus,
        `Найдена только Auto — живые модели не обнаружены (${planTier.toUpperCase()})`,
        'error'
      );
    }
    return;
  }

  fetchedModelsByProvider = {
    ...fetchedModelsByProvider,
    [providerType]: models,
  };
  await chrome.storage.local.set({ [STORAGE_KEYS.FETCHED_MODELS]: fetchedModelsByProvider });

  const currentChoice = elements.formCustomModelInput.value.trim() || elements.formModelSelect.value;
  renderFormModelOptions(providerType, {
    filter: '',
    preferredValue: currentChoice,
  });

  setHint(elements.formFetchStatus, `Loaded ${models.length} model(s).`, 'success');
}

async function handleSaveProviderForm(event) {
  event.preventDefault();

  const providerType = elements.formProviderType.value;
  const isGeminiWeb = isGeminiWebProviderType(providerType);
  const preset = PROVIDER_PRESETS[providerType] || PROVIDER_PRESETS.custom;
  const name = elements.formProviderName.value.trim() || preset.name;
  const apiKey = isGeminiWeb ? '' : elements.formApiKey.value.trim();
  const baseUrl = isGeminiWeb
    ? (preset.baseUrl || 'https://gemini.google.com')
    : (elements.formBaseUrl.value.trim() || preset.baseUrl);
  const modelSelection = getEffectiveFormModelSelection();
  const model = modelSelection.id || (isGeminiWeb ? (preset.defaultModel || 'auto') : '');
  const modelLabel = isGeminiWeb
    ? model === 'auto'
      ? 'Auto'
      : modelSelection.name && modelSelection.name !== model
        ? modelSelection.name
        : modelSelection.label && modelSelection.label !== model
          ? modelSelection.label
          : formModelLabel && editingProfileId
            ? formModelLabel
            : ''
    : '';
  const supportsVision = elements.formSupportsVision.checked;
  const reasoningLevel =
    !isGeminiWeb && preset.supportsReasoning ? elements.formReasoningLevel.value : 'default';
  const accountIndex = normalizeAccountIndex(elements.formAccountIndex?.value);
  const autoDeleteChat = elements.formAutoDeleteChat ? elements.formAutoDeleteChat.checked : true;
  const matchedScannedAcc = isGeminiWeb
    ? scannedGeminiAccounts.find((a) => a.accountIndex === accountIndex)
    : null;
  const rawAccountTier =
    formAccountTier ||
    (matchedScannedAcc && typeof matchedScannedAcc.planTier === 'string'
      ? matchedScannedAcc.planTier.trim()
      : '');
  const accountTier =
    rawAccountTier && rawAccountTier.toLowerCase() !== 'unknown' ? rawAccountTier : '';

  const inputRaw = isGeminiWeb ? '0' : (elements.formInputPrice.value.trim() || '0');
  const outputRaw = isGeminiWeb ? '0' : (elements.formOutputPrice.value.trim() || '0');
  const inputRate = isGeminiWeb ? 0 : parseDecimalInput(inputRaw);
  const outputRate = isGeminiWeb ? 0 : parseDecimalInput(outputRaw);

  if (!isGeminiWeb && !apiKey) {
    setHint(elements.formErrorHint, 'Enter an API key.', 'error');
    return;
  }
  if (!isGeminiWeb && requiresEditableBaseUrl(providerType) && (!baseUrl || !/^https?:\/\//i.test(baseUrl))) {
    setHint(elements.formErrorHint, 'Enter a valid http(s) Base URL for custom provider.', 'error');
    return;
  }
  if (!model) {
    setHint(elements.formErrorHint, 'Select a model or enter a custom model ID.', 'error');
    return;
  }
  if (inputRate === null || outputRate === null) {
    setHint(elements.formErrorHint, 'Pricing must be valid non-negative numbers (. or ,).', 'error');
    return;
  }

  setHint(elements.formErrorHint, '');

  const list = [...profilesStore.profiles];
  let nextActiveId = profilesStore.activeProfileId;

  if (editingProfileId) {
    const idx = list.findIndex((p) => p.id === editingProfileId);
    if (idx !== -1) {
      list[idx] = {
        ...list[idx],
        name,
        providerType,
        baseUrl,
        apiKey,
        model,
        reasoningLevel,
        supportsVision,
        pricing: { input: inputRate, output: outputRate },
        ...(isGeminiWeb
          ? {
              accountIndex,
              accountEmail: formAccountEmail,
              accountTier,
              modelLabel,
              autoDeleteChat,
            }
          : {}),
      };
    }
  } else {
    const newProfile = {
      id: generateProfileId(),
      name,
      providerType,
      baseUrl,
      apiKey,
      model,
      reasoningLevel,
      supportsVision,
      enabled: true,
      status: 'idle',
      cooldownUntil: 0,
      lastError: '',
      successCount: 0,
      errorCount: 0,
      pricing: { input: inputRate, output: outputRate },
      ...(isGeminiWeb
        ? {
            accountIndex,
            accountEmail: formAccountEmail,
            accountTier,
            modelLabel,
            autoDeleteChat,
          }
        : {}),
    };
    list.push(newProfile);
    if (!nextActiveId) {
      nextActiveId = newProfile.id;
    }
  }

  await persistProfilesStore(
    {
      profiles: list,
      activeProfileId: nextActiveId,
      disableAutoSwitch: profilesStore.disableAutoSwitch === true,
    },
    editingProfileId ? `Updated ${name}` : `Added ${name}`
  );
  closeProviderForm();
}

// ---------------------------------------------------------------------------
// Budget Tracker
// ---------------------------------------------------------------------------

function renderBudget(budget, forceInputs = false) {
  currentBudget = normalizeBudget(budget);
  const { remaining, totalBudget, totalSpent, requestCount, lastCost, lastRequestUnknownPricing } =
    currentBudget;

  const pctSpent =
    totalBudget > 0 ? Math.min(100, Math.max(0, (totalSpent / totalBudget) * 100)) : 0;

  elements.remainingDisplay.textContent = `${formatUsd(remaining, 2)} / ${formatUsd(totalBudget, 2)}`;
  elements.totalSpentDisplay.textContent = formatUsd(totalSpent, 4);
  elements.requestCountDisplay.textContent = String(requestCount);
  elements.lastCostDisplay.textContent = lastRequestUnknownPricing ? 'N/A' : formatUsd(lastCost, 4);

  if (forceInputs || document.activeElement !== elements.remainingBudgetInput) {
    elements.remainingBudgetInput.value = remaining.toFixed(2);
  }
  if (forceInputs || document.activeElement !== elements.totalBudgetInput) {
    elements.totalBudgetInput.value = totalBudget.toFixed(2);
  }

  elements.budgetProgressBar.setAttribute('aria-valuenow', String(Math.round(pctSpent)));
  elements.budgetProgressFill.style.width = `${pctSpent}%`;

  const stateClass =
    remaining <= 0 ? 'depleted' : totalBudget > 0 && remaining / totalBudget <= 0.2 ? 'low' : '';
  elements.remainingDisplay.classList.remove('low', 'depleted');
  elements.budgetProgressFill.classList.remove('low', 'depleted');
  if (stateClass) {
    elements.remainingDisplay.classList.add(stateClass);
    elements.budgetProgressFill.classList.add(stateClass);
  }
}

async function persistBudget(nextBudget, label = 'Budget updated') {
  currentBudget = normalizeBudget(nextBudget);
  await chrome.storage.local.set({ [STORAGE_KEYS.BUDGET]: currentBudget });
  renderBudget(currentBudget, true);
  showStatus(label);
}

async function saveManualBudget() {
  const parsedRemaining = parseDecimalInput(elements.remainingBudgetInput.value);
  const parsedTotal = parseDecimalInput(elements.totalBudgetInput.value);
  if (parsedRemaining === null || parsedTotal === null) {
    setHint(elements.budgetErrorHint, 'Enter valid non-negative amounts (. or ,).', 'error');
    return;
  }
  setHint(elements.budgetErrorHint, '');
  const remaining = parsedRemaining;
  const totalBudget = remaining > parsedTotal ? remaining : parsedTotal;
  const totalSpent = Math.max(0, totalBudget - remaining);

  await persistBudget({
    ...currentBudget,
    remaining,
    totalBudget,
    totalSpent,
    totalBudgetUsd: totalBudget,
    totalSpentUsd: totalSpent,
  });
}

// ---------------------------------------------------------------------------
// Live OUTPUT & LOGS Console
// ---------------------------------------------------------------------------

function renderLogs(logs) {
  currentLogs = Array.isArray(logs) ? logs : [];
  elements.logsCountBadge.textContent = String(currentLogs.length);
  elements.logsConsole.textContent = '';

  if (currentLogs.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'logs-empty';
    empty.textContent = 'No logs yet. Activity and errors will appear here live.';
    elements.logsConsole.appendChild(empty);
    return;
  }

  for (const entry of currentLogs) {
    const level = ['info', 'success', 'warn', 'error'].includes(entry?.level) ? entry.level : 'info';
    const hasDetails = Boolean(entry?.details && String(entry.details).trim());
    const logId = String(entry?.id || `${entry?.ts}_${entry?.message}`);
    const isExpanded = hasDetails && expandedLogIds.has(logId);

    const row = document.createElement('div');
    row.className = `log-entry level-${level}`;
    if (hasDetails) row.classList.add('has-details');

    const head = document.createElement('div');
    head.className = 'log-entry-head';

    const time = document.createElement('span');
    time.className = 'log-time';
    time.textContent = formatLogTime(entry?.ts);

    const msg = document.createElement('span');
    msg.className = 'log-message';
    msg.textContent = String(entry?.message || '');

    head.appendChild(time);
    head.appendChild(msg);

    if (hasDetails) {
      const caret = document.createElement('span');
      caret.className = 'log-caret';
      caret.textContent = isExpanded ? '▾' : '▸';
      head.appendChild(caret);

      row.title = isExpanded ? 'Click to hide details' : 'Click to expand details';
      row.addEventListener('click', () => {
        if (expandedLogIds.has(logId)) {
          expandedLogIds.delete(logId);
        } else {
          expandedLogIds.add(logId);
        }
        renderLogs(currentLogs);
      });
    }

    row.appendChild(head);

    if (hasDetails && isExpanded) {
      const details = document.createElement('pre');
      details.className = 'log-details';
      details.textContent = String(entry.details);
      row.appendChild(details);
    }

    elements.logsConsole.appendChild(row);
  }
}

async function copyLogsToClipboard() {
  if (currentLogs.length === 0) {
    showStatus('No logs to copy', 'warn');
    return;
  }
  const text = currentLogs
    .map((entry) => {
      const level = String(entry?.level || 'info').toUpperCase();
      const head = `[${formatLogTime(entry?.ts)}] [${level}] ${entry?.message || ''}`;
      return entry?.details ? `${head}\n  ${String(entry.details)}` : head;
    })
    .join('\n');

  try {
    await navigator.clipboard.writeText(text);
    const prev = elements.copyLogsBtn.textContent;
    elements.copyLogsBtn.textContent = 'Copied!';
    setTimeout(() => {
      elements.copyLogsBtn.textContent = prev;
    }, 1200);
  } catch {
    showStatus('Copy failed', 'error');
  }
}

// ---------------------------------------------------------------------------
// Auto-Run (Autopilot) Controls & Live Countdown
// ---------------------------------------------------------------------------

function normalizeAutoRunSettings(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};

  const parseNum = (val) =>
    val !== undefined && val !== null && val !== '' && typeof val !== 'boolean' ? Number(val) : NaN;

  const rawMin = parseNum(src.minSec);
  const minSec = Number.isFinite(rawMin)
    ? Math.min(600, Math.max(3, Math.round(rawMin)))
    : DEFAULT_AUTORUN_SETTINGS.minSec;

  const rawMax = parseNum(src.maxSec);
  const clampedMax = Number.isFinite(rawMax)
    ? Math.min(600, Math.max(3, Math.round(rawMax)))
    : DEFAULT_AUTORUN_SETTINGS.maxSec;
  const maxSec = Math.max(minSec, clampedMax);

  const rawRpm = parseNum(src.maxPerMin);
  const maxPerMin = Number.isFinite(rawRpm)
    ? Math.min(60, Math.max(1, Math.floor(rawRpm)))
    : DEFAULT_AUTORUN_SETTINGS.maxPerMin;

  const rawMaxRetries = parseNum(src.maxApiRetryRounds);
  const maxApiRetryRounds = Number.isFinite(rawMaxRetries)
    ? Math.min(15, Math.max(1, Math.floor(rawMaxRetries)))
    : DEFAULT_AUTORUN_SETTINGS.maxApiRetryRounds;

  const rawBaseDelay = parseNum(src.baseRetryDelaySec);
  const baseRetryDelaySec = Number.isFinite(rawBaseDelay)
    ? Math.min(300, Math.max(5, Math.round(rawBaseDelay)))
    : DEFAULT_AUTORUN_SETTINGS.baseRetryDelaySec;

  const rawMaxDelay = parseNum(src.maxRetryDelaySec);
  const clampedMaxDelay = Number.isFinite(rawMaxDelay)
    ? Math.min(1800, Math.max(30, Math.round(rawMaxDelay)))
    : DEFAULT_AUTORUN_SETTINGS.maxRetryDelaySec;
  const maxRetryDelaySec = Math.max(baseRetryDelaySec, clampedMaxDelay);

  const rawMult = parseNum(src.retryBackoffMultiplier);
  const retryBackoffMultiplier = Number.isFinite(rawMult)
    ? Math.round(Math.min(5, Math.max(1, rawMult)) * 100) / 100
    : DEFAULT_AUTORUN_SETTINGS.retryBackoffMultiplier;

  return {
    minSec,
    maxSec,
    maxPerMin,
    stopOnFillError:
      typeof src.stopOnFillError === 'boolean'
        ? src.stopOnFillError
        : DEFAULT_AUTORUN_SETTINGS.stopOnFillError,
    autoFinishTest:
      typeof src.autoFinishTest === 'boolean'
        ? src.autoFinishTest
        : DEFAULT_AUTORUN_SETTINGS.autoFinishTest,
    maxApiRetryRounds,
    baseRetryDelaySec,
    maxRetryDelaySec,
    retryBackoffMultiplier,
    skipUnsolvableTasks:
      typeof src.skipUnsolvableTasks === 'boolean'
        ? src.skipUnsolvableTasks
        : DEFAULT_AUTORUN_SETTINGS.skipUnsolvableTasks,
  };
}

function normalizeAutoRunState(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const rawSolved = Number(src.solvedCount);
  const rawNext = Number(src.nextActionAt);
  const rawRetryRound = Number(src.apiRetryRound);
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
  return {
    active: Boolean(src.active),
    startedAt: Number(src.startedAt) || 0,
    updatedAt: Number(src.updatedAt) || 0,
    solvedCount: Number.isFinite(rawSolved) && rawSolved >= 0 ? Math.floor(rawSolved) : 0,
    phase: typeof src.phase === 'string' && src.phase ? src.phase : 'idle',
    statusText: typeof src.statusText === 'string' ? src.statusText : '',
    nextActionAt: Number.isFinite(rawNext) && rawNext > 0 ? Math.floor(rawNext) : 0,
    apiRetryRound: Number.isFinite(rawRetryRound) && rawRetryRound >= 0 ? Math.floor(rawRetryRound) : 0,
    lastAllApiError: typeof src.lastAllApiError === 'string' ? src.lastAllApiError : '',
    failedTaskList,
  };
}

function formatRetrySchedulePreview(settings) {
  const rounds = Math.min(15, Math.max(1, Math.floor(settings.maxApiRetryRounds || 7)));
  const base = Math.min(300, Math.max(5, Math.round(settings.baseRetryDelaySec || 30)));
  const maxDelay = Math.max(base, Math.min(1800, Math.max(30, Math.round(settings.maxRetryDelaySec || 420))));
  const mult = Number.isFinite(settings.retryBackoffMultiplier)
    ? Math.min(5, Math.max(1, settings.retryBackoffMultiplier))
    : 1.8;

  const delays = [];
  for (let i = 0; i < rounds; i++) {
    delays.push(`${Math.min(maxDelay, Math.round(base * Math.pow(mult, i)))}s`);
  }
  return `Schedule: ${delays.join(' -> ')}`;
}

function renderRetrySchedulePreview(sourceSettings = autoRunSettings) {
  if (!elements.autoRunRetrySchedulePreview) return;
  const text = formatRetrySchedulePreview(sourceSettings);
  elements.autoRunRetrySchedulePreview.textContent = text;
  elements.autoRunRetrySchedulePreview.title = text;
}

function getTestKeyFromUrl(urlStr) {
  let parsed;
  try {
    parsed = new URL(String(urlStr || ''));
  } catch {
    return '';
  }
  if (!/^https?:$/i.test(parsed.protocol)) {
    return '';
  }
  const sp = parsed.searchParams;
  const pathname = parsed.pathname || '/';
  const testResultId = (sp.get('testResultId') || '').trim();
  const tvMatch = pathname.match(/\/tv-([^/]+)/i);
  const workId = (sp.get('testWorkId') || sp.get('workId') || '').trim();

  if (testResultId) return `test:${testResultId}`;
  if (tvMatch && tvMatch[1]) return `tv:${tvMatch[1]}`;
  if (workId) return `work:${workId}`;
  return `path:${pathname.replace(/\/te\/?$/i, '')}`;
}

function normalizeSolvedMemoryMapLocal(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const out = {};
  for (const [testKey, entry] of Object.entries(src)) {
    if (!testKey || !entry || typeof entry !== 'object') continue;
    out[testKey] = {
      solved: entry.solved && typeof entry.solved === 'object' && !Array.isArray(entry.solved) ? entry.solved : {},
      failed: entry.failed && typeof entry.failed === 'object' && !Array.isArray(entry.failed) ? entry.failed : {},
      updatedAt: Number(entry.updatedAt) || 0,
    };
  }
  return out;
}

function renderSolvedMemorySummary() {
  if (!elements.autoRunMemorySummary) return;

  let totalSolved = 0;
  let totalFailed = 0;
  for (const entry of Object.values(solvedTasksByTest)) {
    totalSolved += Object.keys(entry.solved || {}).length;
    totalFailed += Object.keys(entry.failed || {}).length;
  }

  let text = `Remembered: ${totalSolved} solved, ${totalFailed} failed`;
  let title = `Total across ${Object.keys(solvedTasksByTest).length} test(s): ${totalSolved} solved, ${totalFailed} failed`;

  if (activeTabTestKey && solvedTasksByTest[activeTabTestKey]) {
    const cur = solvedTasksByTest[activeTabTestKey];
    const curSolved = Object.keys(cur.solved || {}).length;
    const curFailed = Object.keys(cur.failed || {}).length;
    if (curSolved !== totalSolved || curFailed !== totalFailed) {
      text += ` (tab: ${curSolved}/${curFailed})`;
      title += ` • Current tab (${activeTabTestKey}): ${curSolved} solved, ${curFailed} failed`;
    } else {
      title += ` • Current tab: ${activeTabTestKey}`;
    }
  }

  elements.autoRunMemorySummary.textContent = text;
  elements.autoRunMemorySummary.title = title;
  if (elements.resetSolvedMemoryBtn) {
    elements.resetSolvedMemoryBtn.disabled = totalSolved === 0 && totalFailed === 0;
  }
}

async function refreshActiveTabTestKey() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    activeTabTestKey = tab && typeof tab.url === 'string' ? getTestKeyFromUrl(tab.url) : '';
  } catch {
    activeTabTestKey = '';
  }
  renderSolvedMemorySummary();
}

async function handleResetSolvedMemory() {
  const confirmed = window.confirm(
    'Clear all remembered solved and failed tasks? Auto-Run will re-solve tasks from scratch.'
  );
  if (!confirmed) return;

  elements.resetSolvedMemoryBtn.disabled = true;
  try {
    const res = await sendBgMessage({ type: 'CLEAR_SOLVED_MEMORY' });
    if (res && res.ok) {
      solvedTasksByTest = {};
      renderSolvedMemorySummary();
      showStatus('Solved memory cleared');
    } else {
      showStatus(res?.error || 'Failed to clear memory', 'error');
      renderSolvedMemorySummary();
    }
  } catch {
    showStatus('Failed to clear memory', 'error');
    renderSolvedMemorySummary();
  }
}

function formatAutoRunStatus(state, now = Date.now()) {
  const solved = state.solvedCount;
  const remainingSec =
    state.nextActionAt > now ? Math.max(1, Math.ceil((state.nextActionAt - now) / 1000)) : 0;

  if (state.active) {
    if (state.phase === 'api_retry_wait') {
      const round = state.apiRetryRound > 0 ? state.apiRetryRound : 1;
      const maxRounds = autoRunSettings.maxApiRetryRounds || DEFAULT_AUTORUN_SETTINGS.maxApiRetryRounds;
      const label =
        remainingSec > 0
          ? `ALL APIs FAILED • RETRY ${round}/${maxRounds} IN ${remainingSec}s`
          : `ALL APIs FAILED • RETRY ${round}/${maxRounds}…`;
      return {
        tone: 'api-retry-wait',
        text: label,
        title: state.lastAllApiError ? `${label} — ${state.lastAllApiError}` : label,
      };
    }
    if (state.phase === 'rpm_wait') {
      return {
        tone: 'waiting',
        text: remainingSec > 0 ? `RPM wait: ${remainingSec}s` : 'RPM wait…',
      };
    }
    if (state.phase === 'delay_wait') {
      return {
        tone: 'running',
        text:
          remainingSec > 0
            ? `Running • Solved: ${solved} • Delay ${remainingSec}s`
            : `Running • Solved: ${solved}`,
      };
    }
    if (state.phase === 'solving') {
      return { tone: 'running', text: `Running • Solved: ${solved} • Solving…` };
    }
    if (state.phase === 'submitting') {
      return { tone: 'running', text: `Running • Solved: ${solved} • Submitting…` };
    }
    if (state.phase === 'navigating') {
      return { tone: 'running', text: `Running • Solved: ${solved} • Next task…` };
    }
    if (remainingSec > 0) {
      return { tone: 'running', text: `Running • Solved: ${solved} • Delay ${remainingSec}s` };
    }
    return {
      tone: 'running',
      text: state.statusText ? `Running • Solved: ${solved} • ${state.statusText}` : `Running • Solved: ${solved}`,
    };
  }

  if (state.phase === 'finished_with_errors') {
    const failedCount = Array.isArray(state.failedTaskList) ? state.failedTaskList.length : 0;
    const text = `DONE WITH ERRORS: ${solved} solved, ${failedCount} FAILED`;
    return {
      tone: 'finished-with-errors',
      text,
      title: state.statusText ? `${text} — ${state.statusText}` : text,
    };
  }
  if (state.phase === 'finished') {
    return { tone: 'finished', text: `Finished (${solved} solved)` };
  }
  if (state.phase === 'stopped') {
    return {
      tone: 'stopped',
      text: state.statusText ? `Stopped: ${state.statusText}` : `Stopped (${solved} solved)`,
    };
  }
  return { tone: 'idle', text: 'Idle' };
}

function updateAutoRunTicker() {
  const needsTick = autoRunState.nextActionAt > Date.now();
  if (needsTick && !autoRunTicker) {
    autoRunTicker = setInterval(() => {
      const now = Date.now();
      renderAutoRunStatusOnly(now);
      if (autoRunState.nextActionAt <= now && autoRunTicker) {
        clearInterval(autoRunTicker);
        autoRunTicker = null;
      }
    }, 500);
  } else if (!needsTick && autoRunTicker) {
    clearInterval(autoRunTicker);
    autoRunTicker = null;
  }
}

function renderAutoRunStatusOnly(now = Date.now()) {
  const { tone, text, title } = formatAutoRunStatus(autoRunState, now);
  elements.autoRunStatusBadge.className = `autorun-status-badge ${tone}`;
  elements.autoRunStatusBadge.textContent = text;
  elements.autoRunStatusBadge.title = title || text;
}

function renderAutoRunControls() {
  const isRunning = Boolean(autoRunState.active);
  elements.autoRunToggleBtn.classList.toggle('is-running', isRunning);
  elements.autoRunToggleBtn.textContent = isRunning ? '⏹ Stop Auto-Run' : '▶ Start Auto-Run';
  elements.autoRunToggleBtn.title = isRunning
    ? 'Stop automated test solving'
    : 'Start automated test solving on the active tab';

  renderAutoRunStatusOnly(Date.now());
  updateAutoRunTicker();
}

function renderAutoRunSettingsInputs(force = false) {
  if (force || document.activeElement !== elements.autoRunMinSec) {
    elements.autoRunMinSec.value = String(autoRunSettings.minSec);
  }
  if (force || document.activeElement !== elements.autoRunMaxSec) {
    elements.autoRunMaxSec.value = String(autoRunSettings.maxSec);
  }
  if (force || document.activeElement !== elements.autoRunMaxPerMin) {
    elements.autoRunMaxPerMin.value = String(autoRunSettings.maxPerMin);
  }
  if (force || document.activeElement !== elements.autoRunMaxApiRetryRounds) {
    elements.autoRunMaxApiRetryRounds.value = String(autoRunSettings.maxApiRetryRounds);
  }
  if (force || document.activeElement !== elements.autoRunBaseRetryDelaySec) {
    elements.autoRunBaseRetryDelaySec.value = String(autoRunSettings.baseRetryDelaySec);
  }
  if (force || document.activeElement !== elements.autoRunMaxRetryDelaySec) {
    elements.autoRunMaxRetryDelaySec.value = String(autoRunSettings.maxRetryDelaySec);
  }
  elements.autoRunStopOnFillError.checked = Boolean(autoRunSettings.stopOnFillError);
  elements.autoRunAutoFinishTest.checked = Boolean(autoRunSettings.autoFinishTest);
  elements.autoRunSkipUnsolvableTasks.checked = Boolean(autoRunSettings.skipUnsolvableTasks);
  renderRetrySchedulePreview(autoRunSettings);
}

async function persistAutoRunSettingsFromInputs() {
  const nextSettings = normalizeAutoRunSettings({
    minSec: elements.autoRunMinSec.value,
    maxSec: elements.autoRunMaxSec.value,
    maxPerMin: elements.autoRunMaxPerMin.value,
    stopOnFillError: elements.autoRunStopOnFillError.checked,
    autoFinishTest: elements.autoRunAutoFinishTest.checked,
    maxApiRetryRounds: elements.autoRunMaxApiRetryRounds.value,
    baseRetryDelaySec: elements.autoRunBaseRetryDelaySec.value,
    maxRetryDelaySec: elements.autoRunMaxRetryDelaySec.value,
    retryBackoffMultiplier: autoRunSettings.retryBackoffMultiplier,
    skipUnsolvableTasks: elements.autoRunSkipUnsolvableTasks.checked,
  });

  autoRunSettings = nextSettings;
  renderAutoRunSettingsInputs(true);
  renderAutoRunStatusOnly(Date.now());
  await chrome.storage.local.set({ [AUTORUN_SETTINGS_KEY]: autoRunSettings });
  showStatus('Auto-Run saved');
}

async function toggleAutoRun() {
  elements.autoRunToggleBtn.disabled = true;
  try {
    if (autoRunState.active) {
      const res = await sendBgMessage({
        type: 'STOP_AUTORUN',
        reason: 'Stopped from popup',
      });
      if (res && res.ok && res.state) {
        autoRunState = normalizeAutoRunState(res.state);
        renderAutoRunControls();
        showStatus('Auto-Run stopped', 'warn');
      } else {
        showStatus(res?.error || 'Failed to stop Auto-Run', 'error');
      }
    } else {
      await persistAutoRunSettingsFromInputs();
      const res = await sendBgMessage({ type: 'START_AUTORUN' });
      if (res && res.ok && res.state) {
        autoRunState = normalizeAutoRunState(res.state);
        renderAutoRunControls();
        showStatus('Auto-Run started');
      } else {
        showStatus(res?.error || 'Failed to start Auto-Run', 'error');
      }
    }
  } finally {
    elements.autoRunToggleBtn.disabled = false;
  }
}

// ---------------------------------------------------------------------------
// Auto-Fill Trigger
// ---------------------------------------------------------------------------

async function triggerAutoFill() {
  const prevLabel = elements.autoFillBtn.textContent;
  elements.autoFillBtn.disabled = true;
  elements.autoFillBtn.textContent = 'Triggering…';

  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || typeof tab.id !== 'number') {
      showStatus('No active tab found', 'error');
      return;
    }

    chrome.tabs.sendMessage(tab.id, { type: 'TRIGGER_AUTOFILL' }, (response) => {
      if (chrome.runtime.lastError) {
        showStatus('Reload page or open a supported tab', 'warn', 2400);
        return;
      }
      if (response && response.ok === false) {
        showStatus(response.error || 'Auto-fill failed', 'error', 2400);
        return;
      }
      showStatus('Auto-fill triggered!');
    });
  } catch {
    showStatus('Failed to trigger auto-fill', 'error');
  } finally {
    setTimeout(() => {
      elements.autoFillBtn.disabled = false;
      elements.autoFillBtn.textContent = prevLabel;
    }, 350);
  }
}

// ---------------------------------------------------------------------------
// Event Wiring & Initialization
// ---------------------------------------------------------------------------

function bindEvents() {
  // Top bar & strip
  elements.autoFillBtn.addEventListener('click', triggerAutoFill);

  elements.nextProviderBtn.addEventListener('click', async () => {
    const res = await sendBgMessage({ type: 'NEXT_ACTIVE_PROFILE' });
    if (res.ok && res.profile) {
      showStatus(`Active: ${res.profile.name}`);
    } else {
      showStatus(res.error || 'No backup provider', 'warn');
    }
  });

  // Auto-Run events
  elements.autoRunToggleBtn.addEventListener('click', toggleAutoRun);
  for (const inputEl of [
    elements.autoRunMinSec,
    elements.autoRunMaxSec,
    elements.autoRunMaxPerMin,
    elements.autoRunMaxApiRetryRounds,
    elements.autoRunBaseRetryDelaySec,
    elements.autoRunMaxRetryDelaySec,
  ]) {
    inputEl.addEventListener('change', persistAutoRunSettingsFromInputs);
    inputEl.addEventListener('blur', persistAutoRunSettingsFromInputs);
  }
  for (const retryInputEl of [
    elements.autoRunMaxApiRetryRounds,
    elements.autoRunBaseRetryDelaySec,
    elements.autoRunMaxRetryDelaySec,
  ]) {
    retryInputEl.addEventListener('input', () => {
      const previewSettings = normalizeAutoRunSettings({
        ...autoRunSettings,
        maxApiRetryRounds: retryInputEl === elements.autoRunMaxApiRetryRounds ? retryInputEl.value : elements.autoRunMaxApiRetryRounds.value,
        baseRetryDelaySec: retryInputEl === elements.autoRunBaseRetryDelaySec ? retryInputEl.value : elements.autoRunBaseRetryDelaySec.value,
        maxRetryDelaySec: retryInputEl === elements.autoRunMaxRetryDelaySec ? retryInputEl.value : elements.autoRunMaxRetryDelaySec.value,
      });
      renderRetrySchedulePreview(previewSettings);
    });
  }
  elements.autoRunStopOnFillError.addEventListener('change', persistAutoRunSettingsFromInputs);
  elements.autoRunAutoFinishTest.addEventListener('change', persistAutoRunSettingsFromInputs);
  elements.autoRunSkipUnsolvableTasks.addEventListener('change', persistAutoRunSettingsFromInputs);
  if (elements.resetSolvedMemoryBtn) {
    elements.resetSolvedMemoryBtn.addEventListener('click', handleResetSolvedMemory);
  }

  // Providers toolbar
  elements.addProviderBtn.addEventListener('click', () => openProviderForm(null));
  if (elements.quickConnectGeminiWebBtn) {
    elements.quickConnectGeminiWebBtn.addEventListener('click', handleQuickConnectGeminiWeb);
  }
  if (elements.checkGeminiSessionBtn) {
    elements.checkGeminiSessionBtn.addEventListener('click', handleCheckGeminiSession);
  }
  if (elements.scanGeminiAccountsBtn) {
    elements.scanGeminiAccountsBtn.addEventListener('click', handleScanGeminiAccounts);
  }
  if (elements.formAccountSelect) {
    elements.formAccountSelect.addEventListener('change', () => {
      const val = elements.formAccountSelect.value;
      if (val === '') return;
      const idx = normalizeAccountIndex(val);
      if (elements.formAccountIndex) {
        elements.formAccountIndex.value = String(idx);
      }
      const matched = scannedGeminiAccounts.find((a) => a.accountIndex === idx);
      const email =
        matched && typeof matched.email === 'string' && matched.email.includes('@')
          ? matched.email.trim()
          : '';
      formAccountEmail = email;
      formAccountTier =
        matched && typeof matched.planTier === 'string' ? matched.planTier.trim() : '';
      if (email) {
        maybeAutoSuggestGeminiName(email);
      }
      if (isGeminiWebProviderType(elements.formProviderType.value)) {
        renderFormModelOptions('gemini_web', {
          filter: '',
          preferredValue: elements.formModelSelect.value,
          accountIndex: idx,
        });
        void handleFormFetchModels();
      }
    });
  }
  if (elements.formAccountIndex) {
    const syncManualAccountIndex = () => {
      const idx = normalizeAccountIndex(elements.formAccountIndex.value);
      const matched = scannedGeminiAccounts.find((a) => a.accountIndex === idx);
      formAccountEmail =
        matched && typeof matched.email === 'string' && matched.email.includes('@')
          ? matched.email.trim()
          : '';
      formAccountTier =
        matched && typeof matched.planTier === 'string' ? matched.planTier.trim() : '';
      renderGeminiAccountDropdown(idx);
      if (formAccountEmail) {
        maybeAutoSuggestGeminiName(formAccountEmail);
      }
      if (isGeminiWebProviderType(elements.formProviderType.value)) {
        renderFormModelOptions('gemini_web', {
          filter: '',
          preferredValue: elements.formModelSelect.value,
          accountIndex: idx,
        });
      }
    };
    elements.formAccountIndex.addEventListener('input', syncManualAccountIndex);
    elements.formAccountIndex.addEventListener('change', syncManualAccountIndex);
  }
  if (elements.lockAutoSwitchCb) {
    elements.lockAutoSwitchCb.addEventListener('change', async () => {
      const nextDisabled = elements.lockAutoSwitchCb.checked;
      if (elements.lockAutoSwitchPill) {
        elements.lockAutoSwitchPill.classList.toggle('is-locked', nextDisabled);
      }
      const res = await sendBgMessage({
        type: 'SET_AUTO_SWITCH_DISABLED',
        disabled: nextDisabled,
      });
      if (res.ok) {
        showStatus(
          nextDisabled ? '🔒 Auto-Switch locked' : '🔓 Auto-Switch unlocked',
          nextDisabled ? 'warn' : 'success'
        );
      } else {
        elements.lockAutoSwitchCb.checked = !nextDisabled;
        if (elements.lockAutoSwitchPill) {
          elements.lockAutoSwitchPill.classList.toggle('is-locked', !nextDisabled);
        }
        showStatus(res.error || 'Update failed', 'error');
      }
    });
  }
  if (elements.enableAllProvidersBtn) {
    elements.enableAllProvidersBtn.addEventListener('click', async () => {
      elements.enableAllProvidersBtn.disabled = true;
      try {
        const res = await sendBgMessage({ type: 'ENABLE_ALL_PROFILES' });
        if (res.ok) {
          showStatus('All providers enabled');
        } else {
          showStatus(res.error || 'Failed to enable all', 'error');
        }
      } finally {
        renderActiveStrip();
      }
    });
  }
  elements.resetStatusesBtn.addEventListener('click', async () => {
    const res = await sendBgMessage({ type: 'RESET_PROFILE_STATUSES' });
    if (res.ok) {
      showStatus('Statuses reset');
    } else {
      showStatus(res.error || 'Reset failed', 'error');
    }
  });

  // Form events
  elements.cancelProviderTopBtn.addEventListener('click', closeProviderForm);
  elements.cancelProviderBtn.addEventListener('click', closeProviderForm);
  elements.providerForm.addEventListener('submit', handleSaveProviderForm);

  elements.formProviderType.addEventListener('change', () => {
    applyPresetToForm(elements.formProviderType.value, { keepApiKey: true });
  });

  elements.toggleFormKeyBtn.addEventListener('click', () => {
    const isHidden = elements.formApiKey.type === 'password';
    elements.formApiKey.type = isHidden ? 'text' : 'password';
    elements.toggleFormKeyBtn.textContent = isHidden ? 'Hide' : 'Show';
    elements.toggleFormKeyBtn.setAttribute('aria-pressed', String(isHidden));
    elements.toggleFormKeyBtn.setAttribute('aria-label', isHidden ? 'Hide API key' : 'Show API key');
  });

  elements.expandBaseUrlBtn.addEventListener('click', () => {
    formBaseUrlExpanded = true;
    updateBaseUrlVisibility(elements.formProviderType.value);
    elements.formBaseUrl.focus();
  });

  elements.toggleBaseUrlBtn.addEventListener('click', () => {
    formBaseUrlExpanded = false;
    updateBaseUrlVisibility(elements.formProviderType.value);
  });

  elements.formBaseUrl.addEventListener('input', () => {
    elements.formBaseUrlPreview.textContent = elements.formBaseUrl.value.trim();
  });

  elements.formModelSelect.addEventListener('change', () => {
    if (elements.formModelSelect.value) {
      elements.formCustomModelInput.value = '';
    }
    updateFormSelectedModelPreview();
  });

  elements.formCustomModelInput.addEventListener('input', () => {
    const typed = elements.formCustomModelInput.value;
    renderFormModelOptions(elements.formProviderType.value, {
      filter: typed,
      preferredValue: elements.formModelSelect.value,
    });
    updateFormSelectedModelPreview();
  });

  elements.formFetchModelsBtn.addEventListener('click', handleFormFetchModels);

  // Budget events
  elements.saveBudgetBtn.addEventListener('click', saveManualBudget);
  for (const inputEl of [elements.remainingBudgetInput, elements.totalBudgetInput]) {
    inputEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') saveManualBudget();
    });
  }
  elements.resetSpentBtn.addEventListener('click', () => {
    setHint(elements.budgetErrorHint, '');
    persistBudget(
      {
        ...currentBudget,
        remaining: currentBudget.totalBudget,
        totalSpent: 0,
        totalSpentUsd: 0,
        requestCount: 0,
        lastCost: 0,
        lastRequestCostUsd: 0,
        lastRequestUnknownPricing: false,
      },
      'Spent reset'
    );
  });

  // Logs events
  elements.copyLogsBtn.addEventListener('click', copyLogsToClipboard);
  elements.clearLogsBtn.addEventListener('click', async () => {
    expandedLogIds.clear();
    await sendBgMessage({ type: 'CLEAR_LOGS' });
  });

  // Live storage subscriptions
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'local') return;

    if (changes[STORAGE_KEYS.PROFILES]) {
      profilesStore = normalizeLocalProfilesStore(changes[STORAGE_KEYS.PROFILES].newValue);
      renderActiveStrip();
      renderProvidersList();
    }
    if (changes[STORAGE_KEYS.BUDGET]) {
      renderBudget(changes[STORAGE_KEYS.BUDGET].newValue);
    }
    if (changes[STORAGE_KEYS.LOGS]) {
      renderLogs(changes[STORAGE_KEYS.LOGS].newValue);
    }
    if (changes[STORAGE_KEYS.FETCHED_MODELS]) {
      fetchedModelsByProvider = normalizeFetchedModelsMap(
        changes[STORAGE_KEYS.FETCHED_MODELS].newValue
      );
    }
    if (changes[AUTORUN_SETTINGS_KEY]) {
      autoRunSettings = normalizeAutoRunSettings(changes[AUTORUN_SETTINGS_KEY].newValue);
      renderAutoRunSettingsInputs();
      renderAutoRunStatusOnly(Date.now());
    }
    if (changes[AUTORUN_STATE_KEY]) {
      autoRunState = normalizeAutoRunState(changes[AUTORUN_STATE_KEY].newValue);
      renderAutoRunControls();
    }
    if (changes[SOLVED_TASKS_STORAGE_KEY]) {
      solvedTasksByTest = normalizeSolvedMemoryMapLocal(changes[SOLVED_TASKS_STORAGE_KEY].newValue);
      renderSolvedMemorySummary();
    }
  });
}

async function init() {
  populateProviderTypeDropdown();
  bindEvents();

  try {
    const stored =
      (await chrome.storage.local.get([
        STORAGE_KEYS.PROFILES,
        STORAGE_KEYS.BUDGET,
        STORAGE_KEYS.FETCHED_MODELS,
        STORAGE_KEYS.LOGS,
        AUTORUN_SETTINGS_KEY,
        AUTORUN_STATE_KEY,
        SOLVED_TASKS_STORAGE_KEY,
      ])) || {};

    fetchedModelsByProvider = normalizeFetchedModelsMap(stored[STORAGE_KEYS.FETCHED_MODELS]);
    profilesStore = normalizeLocalProfilesStore(stored[STORAGE_KEYS.PROFILES]);
    currentBudget = normalizeBudget(stored[STORAGE_KEYS.BUDGET]);
    currentLogs = Array.isArray(stored[STORAGE_KEYS.LOGS]) ? stored[STORAGE_KEYS.LOGS] : [];
    autoRunSettings = normalizeAutoRunSettings(stored[AUTORUN_SETTINGS_KEY]);
    autoRunState = normalizeAutoRunState(stored[AUTORUN_STATE_KEY]);
    solvedTasksByTest = normalizeSolvedMemoryMapLocal(stored[SOLVED_TASKS_STORAGE_KEY]);

    renderActiveStrip();
    renderAutoRunSettingsInputs(true);
    renderAutoRunControls();
    renderSolvedMemorySummary();
    void refreshActiveTabTestKey();
    renderProvidersList();
    renderBudget(currentBudget, true);
    renderLogs(currentLogs);

    if (!stored[STORAGE_KEYS.BUDGET]) {
      await chrome.storage.local.set({ [STORAGE_KEYS.BUDGET]: currentBudget });
    }
    if (!stored[AUTORUN_SETTINGS_KEY]) {
      await chrome.storage.local.set({ [AUTORUN_SETTINGS_KEY]: autoRunSettings });
    }
  } catch (err) {
    console.error('[YaKlass QA] Failed to initialize popup:', err);
    renderActiveStrip();
    renderAutoRunSettingsInputs(true);
    renderAutoRunControls();
    renderSolvedMemorySummary();
    renderProvidersList();
    renderBudget(DEFAULT_BUDGET, true);
    renderLogs([]);
  }
}

init();
