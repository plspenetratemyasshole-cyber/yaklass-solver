import { PROVIDER_PRESETS } from './providers.js';
import {
  DEFAULT_BUDGET,
  STORAGE_KEYS,
  normalizeBudget,
  parseDecimalInput,
} from './pricing.js';

const PROVIDER_ORDER = [
  'gemini',
  'mistral',
  'openrouter',
  'groq',
  'nvidia',
  'github',
  'deepseek',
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
  autoRunStopOnFillError: document.getElementById('autoRunStopOnFillError'),
  autoRunAutoFinishTest: document.getElementById('autoRunAutoFinishTest'),

  // Providers pool
  providersCountBadge: document.getElementById('providersCountBadge'),
  resetStatusesBtn: document.getElementById('resetStatusesBtn'),
  addProviderBtn: document.getElementById('addProviderBtn'),
  providersListView: document.getElementById('providersListView'),
  providersList: document.getElementById('providersList'),
  providersEmptyState: document.getElementById('providersEmptyState'),

  // Add / Edit form
  providerForm: document.getElementById('providerForm'),
  providerFormTitle: document.getElementById('providerFormTitle'),
  cancelProviderTopBtn: document.getElementById('cancelProviderTopBtn'),
  cancelProviderBtn: document.getElementById('cancelProviderBtn'),
  saveProviderBtn: document.getElementById('saveProviderBtn'),
  formProviderType: document.getElementById('formProviderType'),
  formProviderName: document.getElementById('formProviderName'),
  formApiKey: document.getElementById('formApiKey'),
  providerKeyLink: document.getElementById('providerKeyLink'),
  providerKeyHint: document.getElementById('providerKeyHint'),
  toggleFormKeyBtn: document.getElementById('toggleFormKeyBtn'),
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
  formReasoningLevel: document.getElementById('formReasoningLevel'),
  formSupportsVision: document.getElementById('formSupportsVision'),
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
const DEFAULT_AUTORUN_SETTINGS = Object.freeze({
  minSec: 15,
  maxSec: 35,
  maxPerMin: 4,
  stopOnFillError: true,
  autoFinishTest: false,
});
const DEFAULT_AUTORUN_STATE = Object.freeze({
  active: false,
  startedAt: 0,
  updatedAt: 0,
  solvedCount: 0,
  phase: 'idle',
  statusText: '',
  nextActionAt: 0,
});

let statusTimer = null;
let cooldownTicker = null;
let autoRunTicker = null;

let profilesStore = { profiles: [], activeProfileId: '' };
let currentBudget = { ...DEFAULT_BUDGET };
let autoRunSettings = { ...DEFAULT_AUTORUN_SETTINGS };
let autoRunState = { ...DEFAULT_AUTORUN_STATE };
let fetchedModelsByProvider = {};
let currentLogs = [];
const expandedLogIds = new Set();

// Form state
let editingProfileId = null;
let formBaseUrlExpanded = false;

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
      if (Array.isArray(list)) {
        out[key] = Array.from(
          new Set(list.filter((item) => typeof item === 'string' && item.trim()).map((s) => s.trim()))
        );
      }
    }
    return out;
  }
  return {};
}

function getProfileStatusInfo(profile, isActive, now = Date.now()) {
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
  let activeProfileId = typeof src.activeProfileId === 'string' ? src.activeProfileId : '';
  if (!activeProfileId || !list.some((p) => p.id === activeProfileId)) {
    const fallback =
      list.find((p) => p.enabled && p.apiKey && p.apiKey.trim()) ||
      list.find((p) => p.enabled) ||
      list[0];
    activeProfileId = fallback ? fallback.id : '';
  }
  return { profiles: list, activeProfileId };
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
  const { profiles, activeProfileId } = profilesStore;
  const active = profiles.find((p) => p.id === activeProfileId) || null;
  const now = Date.now();

  elements.activeStatusDot.className = 'status-dot';

  if (!active) {
    elements.activeProviderLabel.textContent = 'None configured';
    elements.activeProviderLabel.title = 'Add a provider profile below to start';
    elements.activeStatusDot.classList.add('idle');
    elements.nextProviderBtn.disabled = true;
    return;
  }

  const label = `${active.name} • ${active.model}`;
  elements.activeProviderLabel.textContent = label;
  elements.activeProviderLabel.title = `${label}${active.apiKey ? ` (${maskApiKey(active.apiKey)})` : ' (No API key)'}`;

  const statusInfo = getProfileStatusInfo(active, true, now);
  elements.activeStatusDot.classList.add(statusInfo.key);

  const enabledCount = profiles.filter((p) => p.enabled).length;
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
  const enabledReadyCount = profiles.filter((p) => p.enabled && p.apiKey && p.apiKey.trim()).length;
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
    const isActive = profile.id === activeProfileId;
    const statusInfo = getProfileStatusInfo(profile, isActive, now);

    const row = document.createElement('div');
    row.className = 'provider-row';
    row.setAttribute('role', 'listitem');
    if (isActive) row.classList.add('is-active');
    if (!profile.enabled) row.classList.add('is-disabled');

    // Main horizontal row
    const main = document.createElement('div');
    main.className = 'provider-row-main';

    // Enable checkbox
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.className = 'provider-enable-cb';
    cb.checked = Boolean(profile.enabled);
    cb.title = profile.enabled ? 'Disable provider in failover pool' : 'Enable provider in failover pool';
    cb.setAttribute('aria-label', `Enable ${profile.name}`);
    cb.addEventListener('change', async () => {
      const nextProfiles = profilesStore.profiles.map((p) =>
        p.id === profile.id ? { ...p, enabled: cb.checked } : p
      );
      await persistProfilesStore(
        { ...profilesStore, profiles: nextProfiles },
        cb.checked ? `${profile.name} enabled` : `${profile.name} disabled`
      );
    });
    main.appendChild(cb);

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
    main.appendChild(prioWrap);

    // Body (2 compact lines)
    const body = document.createElement('div');
    body.className = 'provider-body';

    const lineTop = document.createElement('div');
    lineTop.className = 'provider-line-top';

    const nameEl = document.createElement('span');
    nameEl.className = 'provider-name';
    nameEl.textContent = profile.name || 'Provider';
    nameEl.title = profile.name || 'Provider';
    lineTop.appendChild(nameEl);

    if (profile.supportsVision !== false) {
      const vision = document.createElement('span');
      vision.className = 'vision-icon';
      vision.textContent = '👁';
      vision.title = 'Supports Images / Vision';
      lineTop.appendChild(vision);
    }

    const keyEl = document.createElement('span');
    const masked = maskApiKey(profile.apiKey);
    keyEl.className = masked ? 'masked-key' : 'masked-key missing';
    keyEl.textContent = masked || 'No key';
    lineTop.appendChild(keyEl);

    const lineBottom = document.createElement('div');
    lineBottom.className = 'provider-line-bottom';

    const modelBadge = document.createElement('span');
    modelBadge.className = 'model-badge';
    modelBadge.textContent = profile.model || '—';
    modelBadge.title = profile.model || '';
    lineBottom.appendChild(modelBadge);

    if (profile.reasoningLevel && profile.reasoningLevel !== 'default') {
      const rBadge = document.createElement('span');
      rBadge.className = 'reasoning-badge';
      rBadge.textContent = profile.reasoningLevel;
      rBadge.title = `Reasoning level: ${profile.reasoningLevel}`;
      lineBottom.appendChild(rBadge);
    }

    body.appendChild(lineTop);
    body.appendChild(lineBottom);
    main.appendChild(body);

    // Right actions: status pill + Use + Edit + Delete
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
      useBtn.title = `Force-switch to ${profile.name}`;
      useBtn.addEventListener('click', async () => {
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

    main.appendChild(actions);
    row.appendChild(main);

    // Inline lastError row
    if (profile.lastError && String(profile.lastError).trim()) {
      const errLine = document.createElement('div');
      errLine.className = 'provider-last-error';
      if (statusInfo.key === 'cooldown') {
        errLine.classList.add('warn');
      }
      errLine.textContent = String(profile.lastError).trim();
      errLine.title = String(profile.lastError).trim();
      row.appendChild(errLine);
    }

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
      nextProfiles.find((p) => p.enabled && p.apiKey && p.apiKey.trim()) ||
      nextProfiles.find((p) => p.enabled) ||
      nextProfiles[0];
    nextActiveId = fallback ? fallback.id : '';
  }
  await persistProfilesStore(
    { profiles: nextProfiles, activeProfileId: nextActiveId },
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

function getCombinedModelsForProvider(providerType) {
  const preset = PROVIDER_PRESETS[providerType] || PROVIDER_PRESETS.custom;
  const presetModels = Array.isArray(preset.presetModels) ? preset.presetModels : [];
  const fetched = Array.isArray(fetchedModelsByProvider[providerType])
    ? fetchedModelsByProvider[providerType]
    : [];
  const merged = [];
  const seen = new Set();
  for (const m of [...presetModels, ...fetched]) {
    const clean = typeof m === 'string' ? m.trim() : '';
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      merged.push(clean);
    }
  }
  return merged;
}

function renderFormModelOptions(providerType, { filter = '', preferredValue = '' } = {}) {
  const allModels = getCombinedModelsForProvider(providerType);
  const query = String(filter || '').trim().toLowerCase();
  const filtered = query
    ? allModels.filter((id) => id.toLowerCase().includes(query))
    : allModels;

  const previous = preferredValue || elements.formModelSelect.value;
  elements.formModelSelect.textContent = '';

  if (filtered.length === 0) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = allModels.length === 0 ? '— Use custom model ID below —' : '— No matching preset/fetched models —';
    elements.formModelSelect.appendChild(opt);
  } else {
    for (const modelId of filtered) {
      const opt = document.createElement('option');
      opt.value = modelId;
      opt.textContent = modelId;
      elements.formModelSelect.appendChild(opt);
    }
  }

  if (previous && filtered.includes(previous)) {
    elements.formModelSelect.value = previous;
  } else if (filtered.length > 0) {
    elements.formModelSelect.value = filtered[0];
  }

  updateFormSelectedModelPreview();
}

function getEffectiveFormModelId() {
  const customTyped = elements.formCustomModelInput.value.trim();
  const dropdownVal = elements.formModelSelect.value.trim();
  const providerType = elements.formProviderType.value;
  const allModels = getCombinedModelsForProvider(providerType);

  if (customTyped) {
    // If the user typed a partial filter that matches dropdown, use custom only if it's an exact match
    // or doesn't match any known model as a prefix/substring? Better: always show exact choice clearly.
    if (allModels.includes(customTyped)) {
      return customTyped;
    }
    return customTyped;
  }
  return dropdownVal;
}

function updateFormSelectedModelPreview() {
  const modelId = getEffectiveFormModelId();
  elements.formSelectedModelPreview.textContent = modelId ? `Using: ${modelId}` : '';
}

function updateBaseUrlVisibility(providerType) {
  const isCustom = providerType === 'custom';
  const showInput = isCustom || formBaseUrlExpanded;

  elements.formBaseUrlInputWrap.classList.toggle('hidden', !showInput);
  elements.formBaseUrlCollapsedHint.classList.toggle('hidden', showInput);
  elements.toggleBaseUrlBtn.classList.toggle('hidden', isCustom || !formBaseUrlExpanded);
  elements.formBaseUrlPreview.textContent =
    elements.formBaseUrl.value.trim() || PROVIDER_PRESETS[providerType]?.baseUrl || '';
}

function updateReasoningAvailability(providerType) {
  const preset = PROVIDER_PRESETS[providerType] || PROVIDER_PRESETS.custom;
  const supported = Boolean(preset.supportsReasoning);
  elements.formReasoningLevel.disabled = !supported;
  if (!supported) {
    elements.formReasoningLevel.value = 'default';
    elements.formReasoningLevel.title = `${preset.name} does not use reasoning effort parameters.`;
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

function applyPresetToForm(providerType, { keepApiKey = true } = {}) {
  const preset = PROVIDER_PRESETS[providerType] || PROVIDER_PRESETS.custom;
  elements.formProviderName.value = preset.name;
  elements.formBaseUrl.value = preset.baseUrl;
  elements.formSupportsVision.checked = Boolean(preset.supportsVisionDefault);
  elements.formCustomModelInput.value = '';
  if (!keepApiKey) {
    elements.formApiKey.value = '';
  }
  formBaseUrlExpanded = providerType === 'custom';
  updateBaseUrlVisibility(providerType);
  updateReasoningAvailability(providerType);
  updateApiKeyLink(providerType);
  if (preset.supportsReasoning) {
    elements.formReasoningLevel.value = providerType === 'gemini' ? 'medium' : 'default';
  }
  renderFormModelOptions(providerType, { preferredValue: preset.defaultModel });
  setHint(elements.formFetchStatus, '');
  setHint(elements.formErrorHint, '');
}

function openProviderForm(profile = null) {
  editingProfileId = profile ? profile.id : null;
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

    elements.formProviderType.value = providerType;
    elements.formProviderName.value = profile.name || preset.name;
    elements.formApiKey.value = profile.apiKey || '';
    elements.formBaseUrl.value = profile.baseUrl || preset.baseUrl;
    elements.formSupportsVision.checked = profile.supportsVision !== false;
    elements.formInputPrice.value = formatPriceInput(profile.pricing?.input ?? 0);
    elements.formOutputPrice.value = formatPriceInput(profile.pricing?.output ?? 0);

    formBaseUrlExpanded = providerType === 'custom' || (profile.baseUrl && profile.baseUrl !== preset.baseUrl);
    updateBaseUrlVisibility(providerType);
    updateReasoningAvailability(providerType);
    updateApiKeyLink(providerType);
    if (preset.supportsReasoning) {
      elements.formReasoningLevel.value = profile.reasoningLevel || 'default';
    }

    const availableModels = getCombinedModelsForProvider(providerType);
    if (profile.model && availableModels.includes(profile.model)) {
      elements.formCustomModelInput.value = '';
      renderFormModelOptions(providerType, { preferredValue: profile.model });
    } else {
      elements.formCustomModelInput.value = profile.model || '';
      renderFormModelOptions(providerType, { preferredValue: preset.defaultModel });
    }
    setHint(elements.formFetchStatus, '');
    setHint(elements.formErrorHint, '');
  } else {
    elements.formProviderType.value = 'gemini';
    elements.formInputPrice.value = '0';
    elements.formOutputPrice.value = '0';
    applyPresetToForm('gemini', { keepApiKey: false });
  }

  elements.providersListView.classList.add('hidden');
  elements.addProviderBtn.disabled = true;
  elements.providerForm.classList.remove('hidden');
  elements.formApiKey.focus();
}

function closeProviderForm() {
  editingProfileId = null;
  elements.providerForm.classList.add('hidden');
  elements.providersListView.classList.remove('hidden');
  elements.addProviderBtn.disabled = false;
  setHint(elements.formFetchStatus, '');
  setHint(elements.formErrorHint, '');
}

async function handleFormFetchModels() {
  const providerType = elements.formProviderType.value;
  const apiKey = elements.formApiKey.value.trim();
  const baseUrl = elements.formBaseUrl.value.trim();

  if (!apiKey) {
    setHint(elements.formFetchStatus, 'Enter an API key first.', 'error');
    return;
  }

  const prevLabel = elements.formFetchModelsBtn.textContent;
  elements.formFetchModelsBtn.disabled = true;
  elements.formFetchModelsBtn.textContent = 'Fetching…';
  setHint(elements.formFetchStatus, 'Fetching models…');

  const res = await sendBgMessage({
    type: 'FETCH_PROVIDER_MODELS',
    providerType,
    apiKey,
    baseUrl,
  });

  elements.formFetchModelsBtn.disabled = false;
  elements.formFetchModelsBtn.textContent = prevLabel;

  if (!res || !res.ok) {
    setHint(elements.formFetchStatus, res?.error || 'Failed to fetch models.', 'error');
    return;
  }

  const models = Array.isArray(res.models) ? res.models : [];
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
  const preset = PROVIDER_PRESETS[providerType] || PROVIDER_PRESETS.custom;
  const name = elements.formProviderName.value.trim() || preset.name;
  const apiKey = elements.formApiKey.value.trim();
  const baseUrl = elements.formBaseUrl.value.trim() || preset.baseUrl;
  const model = getEffectiveFormModelId();
  const supportsVision = elements.formSupportsVision.checked;
  const reasoningLevel = preset.supportsReasoning ? elements.formReasoningLevel.value : 'default';

  const inputRaw = elements.formInputPrice.value.trim() || '0';
  const outputRaw = elements.formOutputPrice.value.trim() || '0';
  const inputRate = parseDecimalInput(inputRaw);
  const outputRate = parseDecimalInput(outputRaw);

  if (providerType === 'custom' && (!baseUrl || !/^https?:\/\//i.test(baseUrl))) {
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
    };
    list.push(newProfile);
    if (!nextActiveId) {
      nextActiveId = newProfile.id;
    }
  }

  await persistProfilesStore(
    { profiles: list, activeProfileId: nextActiveId },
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

  const rawMin =
    src.minSec !== undefined && src.minSec !== null && src.minSec !== '' && typeof src.minSec !== 'boolean'
      ? Number(src.minSec)
      : NaN;
  const minSec = Number.isFinite(rawMin)
    ? Math.min(600, Math.max(3, Math.round(rawMin)))
    : DEFAULT_AUTORUN_SETTINGS.minSec;

  const rawMax =
    src.maxSec !== undefined && src.maxSec !== null && src.maxSec !== '' && typeof src.maxSec !== 'boolean'
      ? Number(src.maxSec)
      : NaN;
  const clampedMax = Number.isFinite(rawMax)
    ? Math.min(600, Math.max(3, Math.round(rawMax)))
    : DEFAULT_AUTORUN_SETTINGS.maxSec;
  const maxSec = Math.max(minSec, clampedMax);

  const rawRpm =
    src.maxPerMin !== undefined &&
    src.maxPerMin !== null &&
    src.maxPerMin !== '' &&
    typeof src.maxPerMin !== 'boolean'
      ? Number(src.maxPerMin)
      : NaN;
  const maxPerMin = Number.isFinite(rawRpm)
    ? Math.min(60, Math.max(1, Math.floor(rawRpm)))
    : DEFAULT_AUTORUN_SETTINGS.maxPerMin;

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
  };
}

function normalizeAutoRunState(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const rawSolved = Number(src.solvedCount);
  const rawNext = Number(src.nextActionAt);
  return {
    active: Boolean(src.active),
    startedAt: Number(src.startedAt) || 0,
    updatedAt: Number(src.updatedAt) || 0,
    solvedCount: Number.isFinite(rawSolved) && rawSolved >= 0 ? Math.floor(rawSolved) : 0,
    phase: typeof src.phase === 'string' && src.phase ? src.phase : 'idle',
    statusText: typeof src.statusText === 'string' ? src.statusText : '',
    nextActionAt: Number.isFinite(rawNext) && rawNext > 0 ? Math.floor(rawNext) : 0,
  };
}

function formatAutoRunStatus(state, now = Date.now()) {
  const solved = state.solvedCount;
  const remainingSec =
    state.nextActionAt > now ? Math.max(1, Math.ceil((state.nextActionAt - now) / 1000)) : 0;

  if (state.active) {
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
  const { tone, text } = formatAutoRunStatus(autoRunState, now);
  elements.autoRunStatusBadge.className = `autorun-status-badge ${tone}`;
  elements.autoRunStatusBadge.textContent = text;
  elements.autoRunStatusBadge.title = text;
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
  elements.autoRunStopOnFillError.checked = Boolean(autoRunSettings.stopOnFillError);
  elements.autoRunAutoFinishTest.checked = Boolean(autoRunSettings.autoFinishTest);
}

async function persistAutoRunSettingsFromInputs() {
  const nextSettings = normalizeAutoRunSettings({
    minSec: elements.autoRunMinSec.value,
    maxSec: elements.autoRunMaxSec.value,
    maxPerMin: elements.autoRunMaxPerMin.value,
    stopOnFillError: elements.autoRunStopOnFillError.checked,
    autoFinishTest: elements.autoRunAutoFinishTest.checked,
  });

  autoRunSettings = nextSettings;
  renderAutoRunSettingsInputs(true);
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
  for (const inputEl of [elements.autoRunMinSec, elements.autoRunMaxSec, elements.autoRunMaxPerMin]) {
    inputEl.addEventListener('change', persistAutoRunSettingsFromInputs);
    inputEl.addEventListener('blur', persistAutoRunSettingsFromInputs);
  }
  elements.autoRunStopOnFillError.addEventListener('change', persistAutoRunSettingsFromInputs);
  elements.autoRunAutoFinishTest.addEventListener('change', persistAutoRunSettingsFromInputs);

  // Providers toolbar
  elements.addProviderBtn.addEventListener('click', () => openProviderForm(null));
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
    }
    if (changes[AUTORUN_STATE_KEY]) {
      autoRunState = normalizeAutoRunState(changes[AUTORUN_STATE_KEY].newValue);
      renderAutoRunControls();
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
      ])) || {};

    fetchedModelsByProvider = normalizeFetchedModelsMap(stored[STORAGE_KEYS.FETCHED_MODELS]);
    profilesStore = normalizeLocalProfilesStore(stored[STORAGE_KEYS.PROFILES]);
    currentBudget = normalizeBudget(stored[STORAGE_KEYS.BUDGET]);
    currentLogs = Array.isArray(stored[STORAGE_KEYS.LOGS]) ? stored[STORAGE_KEYS.LOGS] : [];
    autoRunSettings = normalizeAutoRunSettings(stored[AUTORUN_SETTINGS_KEY]);
    autoRunState = normalizeAutoRunState(stored[AUTORUN_STATE_KEY]);

    renderActiveStrip();
    renderAutoRunSettingsInputs(true);
    renderAutoRunControls();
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
    renderProvidersList();
    renderBudget(DEFAULT_BUDGET, true);
    renderLogs([]);
  }
}

init();
