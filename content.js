/**
 * YaKlass QA Assistant — Content Script Orchestrator & Floating Widget (Content Script 3/3)
 *
 * Loaded after `extractor.js` and `filler.js` on `https://*.yaklass.ru/*`.
 * Wires together `window.__YK_QA__.extractor`, `background.js`, and `window.__YK_QA__.filler`,
 * and mounts an isolated Shadow DOM floating control bar in the bottom-right corner.
 */
(() => {
  'use strict';

  const ROOT_ID = 'yk-qa-root';
  const BUDGET_STORAGE_KEY = 'qaBudget';
  const PROFILES_STORAGE_KEY = 'qaProfiles';
  const LOGS_STORAGE_KEY = 'qaLogs';
  const LAST_ANSWER_NOTE_STORAGE_KEY = 'qaLastAnswerNote';
  const AUTORUN_SETTINGS_STORAGE_KEY = 'qaAutoRunSettings';
  const AUTORUN_STATE_STORAGE_KEY = 'qaAutoRun';
  const SOLVED_TASKS_STORAGE_KEY = 'qaSolvedTasksByTest';
  const SETTINGS_UI_STATE_STORAGE_KEY = 'qaSettingsUiState';
  const DEFAULT_FETCHED_MODELS_STORAGE_KEY = 'qaFetchedModels';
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
  const VALID_SETTINGS_TABS = new Set(['providers', 'autorun', 'budget', 'logs']);
  const SOLVED_TASKS_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
  const AUTORUN_EXPIRE_MS = 2 * 60 * 60 * 1000; // 2 hours
  const MAX_VISIBLE_LOGS = 12;
  const VOLATILE_TASK_QUERY_PARAMS = new Set([
    'previousitemid',
    'fromexerciseposition',
    'fromdirection',
    'edueventtype',
    'c',
  ]);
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
  const DEFAULT_BUDGET = Object.freeze({
    remaining: 10.0,
    totalBudget: 10.0,
    totalSpent: 0.0,
    totalBudgetUsd: 10.0,
    totalSpentUsd: 0.0,
    requestCount: 0,
    lastCost: 0.0,
    lastRequestCostUsd: 0.0,
    lastRequestUnknownPricing: false,
  });

  // Prevent duplicate initialization if the script is injected or executed more than once.
  const ykNs = (window.__YK_QA__ = window.__YK_QA__ || {});
  if (ykNs.contentInitialized && document.getElementById(ROOT_ID)) {
    return;
  }

  let isProcessing = false;
  let isSwitchingProvider = false;
  let isTogglingAutoRun = false;
  let autoRunLoopRunning = false;
  let autoRunAbortRequested = false;
  let isCardOpen = false;
  let activeCardTab = 'answer'; // 'answer' | 'log'
  let currentBudget = { ...DEFAULT_BUDGET };
  let currentProfilesStore = { profiles: [], activeProfileId: '', disableAutoSwitch: false };
  let currentLogs = [];
  let currentAutoRunSettings = { ...DEFAULT_AUTORUN_SETTINGS };
  let currentAutoRun = { ...DEFAULT_AUTORUN_STATE };
  let lastAnswerNote = null; // Persisted qaLastAnswerNote synced with chrome.storage.local
  let logIndicatorLevel = ''; // '' | 'warn' | 'error'
  let toastHideTimer = null;

  // On-page Settings Panel state
  let isSettingsOpen = false;
  let activeSettingsTab = 'providers'; // 'providers' | 'autorun' | 'budget' | 'logs'
  let fetchedModelsStorageKey = DEFAULT_FETCHED_MODELS_STORAGE_KEY;
  let providerPresets = {};
  let presetsLoaded = false;
  let presetsLoadingPromise = null;
  let fetchedModelsByProvider = {};
  let solvedTasksByTest = {};
  let editingProfileId = null;
  let settingsTickerTimer = null;
  let settingsStatusTimer = null;
  let settingsDraggedPosition = null; // { left, top } once dragged
  let settingsConfirmResetSolved = false;
  let settingsFormBaseUrlExpanded = true;
  let settingsFormAccountEmail = '';
  let settingsFormAccountTier = '';
  let settingsFormModelLabel = '';
  let settingsScannedGeminiAccounts = [];
  let settingsGeminiAccountsScannedInForm = false;
  let settingsIsScanningGeminiAccounts = false;
  let settingsLastAutoSuggestedGeminiName = '';
  const expandedSettingsLogIds = new Set();

  const GEMINI_WEB_HEX_MODEL_RE = /^[0-9a-f]{16}$/;
  const GEMINI_WEB_AUTO_MODEL_ENTRY = Object.freeze({
    id: 'auto',
    name: 'Auto',
    subtitle: '',
    label: 'Auto (модель по умолчанию)',
    isThinking: false,
  });

  /** @type {Record<string, HTMLElement | HTMLButtonElement | null>} */
  const ui = {
    host: null,
    shadow: null,
    triggerBtn: null,
    iconWrap: null,
    btnLabel: null,
    settingsToggleBtn: null,
    autoRunBtn: null,
    autoRunPill: null,
    budgetBadge: null,
    providerChip: null,
    providerChipLabel: null,
    switchProviderBtn: null,
    noteToggleBtn: null,
    logToggleBtn: null,
    logDot: null,
    statusPill: null,
    statusText: null,
    detailsToggleBtn: null,
    toast: null,
    toastMsg: null,
    toastActionBtn: null,
    toastCloseBtn: null,
    alertBanner: null,
    alertHeadline: null,
    alertReason: null,
    alertDiag: null,
    alertOpenNoteBtn: null,
    alertStopBtn: null,
    alertCloseBtn: null,
    card: null,
    cardTitle: null,
    cardCloseBtn: null,
    tabAnswerBtn: null,
    tabLogBtn: null,
    cardBody: null,
    settingsPanel: null,
    settingsHeader: null,
    settingsHeaderDot: null,
    settingsHeaderActive: null,
    settingsStatusMsg: null,
    settingsCloseBtn: null,
    settingsTabBtns: null,
    settingsTabPanes: null,
    // Providers tab
    spActiveDot: null,
    spActiveLabel: null,
    spNextProviderBtn: null,
    spProvidersCountBadge: null,
    spLockAutoSwitchCb: null,
    spLockAutoSwitchPill: null,
    spEnableAllBtn: null,
    spResetStatusesBtn: null,
    spAddProviderBtn: null,
    spProvidersListView: null,
    spProvidersList: null,
    spProvidersEmptyState: null,
    spQuickConnectGeminiWebBtn: null,
    spProviderForm: null,
    spProviderFormTitle: null,
    spCancelProviderTopBtn: null,
    spCancelProviderBtn: null,
    spSaveProviderBtn: null,
    spFormProviderType: null,
    spFormProviderName: null,
    spFormApiKeySection: null,
    spFormApiKey: null,
    spProviderKeyHint: null,
    spProviderKeyLink: null,
    spToggleFormKeyBtn: null,
    spFormBrowserSessionSection: null,
    spFormAccountSelect: null,
    spScanGeminiAccountsBtn: null,
    spGeminiAccountScanStatus: null,
    spFormAccountIndex: null,
    spFormAutoDeleteChat: null,
    spCheckGeminiSessionBtn: null,
    spGeminiSessionStatus: null,
    spFormBaseUrlSection: null,
    spFormBaseUrl: null,
    spFormBaseUrlInputWrap: null,
    spFormBaseUrlCollapsedHint: null,
    spFormBaseUrlPreview: null,
    spExpandBaseUrlBtn: null,
    spToggleBaseUrlBtn: null,
    spFormModelSelect: null,
    spFormSelectedModelPreview: null,
    spFormFetchModelsBtn: null,
    spFormCustomModelInput: null,
    spFormFetchStatus: null,
    spFormGeminiWebReasoningHint: null,
    spFormReasoningVisionRow: null,
    spFormReasoningField: null,
    spFormReasoningLevel: null,
    spFormSupportsVision: null,
    spFormPricingRow: null,
    spFormInputPrice: null,
    spFormOutputPrice: null,
    spFormErrorHint: null,
    // Auto-Run tab
    spAutoRunToggleBtn: null,
    spAutoRunStatusBadge: null,
    spAutoRunMinSec: null,
    spAutoRunMaxSec: null,
    spAutoRunMaxPerMin: null,
    spAutoRunMaxApiRetryRounds: null,
    spAutoRunBaseRetryDelaySec: null,
    spAutoRunMaxRetryDelaySec: null,
    spAutoRunRetrySchedulePreview: null,
    spAutoRunStopOnFillError: null,
    spAutoRunAutoFinishTest: null,
    spAutoRunSkipUnsolvableTasks: null,
    spAutoRunMemorySummary: null,
    spResetSolvedBtn: null,
    spResetSolvedConfirmWrap: null,
    spResetSolvedConfirmYesBtn: null,
    spResetSolvedConfirmCancelBtn: null,
    // Budget tab
    spRemainingDisplay: null,
    spResetSpentBtn: null,
    spBudgetProgressBar: null,
    spBudgetProgressFill: null,
    spTotalSpentDisplay: null,
    spRequestCountDisplay: null,
    spLastCostDisplay: null,
    spRemainingBudgetInput: null,
    spTotalBudgetInput: null,
    spSaveBudgetBtn: null,
    spBudgetErrorHint: null,
    // Logs tab
    spLogsCountBadge: null,
    spCopyLogsBtn: null,
    spClearLogsBtn: null,
    spLogsConsole: null,
  };

  // ---------------------------------------------------------------------------
  // Formatting & Budget Helpers
  // ---------------------------------------------------------------------------

  function toNonNegativeNumber(value, fallback) {
    if (value === null || value === undefined || value === '' || typeof value === 'boolean') {
      return fallback;
    }
    const num = Number(value);
    return Number.isFinite(num) && num >= 0 ? num : fallback;
  }

  function hasValidNumber(value) {
    if (value === null || value === undefined || value === '' || typeof value === 'boolean') {
      return false;
    }
    const num = Number(value);
    return Number.isFinite(num) && num >= 0;
  }

  function normalizeBudget(raw) {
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

  function formatBalanceUsd(value) {
    const num = Number.isFinite(Number(value)) ? Number(value) : 0;
    const sign = num < 0 ? '-' : '';
    return `${sign}$${Math.abs(num).toFixed(2)}`;
  }

  function formatCostUsd(cost, unknownPricing = false) {
    if (unknownPricing) return 'N/A';
    const num = Number.isFinite(Number(cost)) && Number(cost) > 0 ? Number(cost) : 0;
    if (num === 0) return '$0.00';
    if (num >= 0.01) return `-$${num.toFixed(2)}`;
    if (num >= 0.001) return `-$${num.toFixed(3)}`;
    return `-$${num.toFixed(4)}`;
  }

  function renderBudgetBadge(budget) {
    currentBudget = normalizeBudget(budget);
    if (!ui.budgetBadge) return;

    const remaining = currentBudget.remaining;
    const totalBudget = currentBudget.totalBudget;
    ui.budgetBadge.textContent = formatBalanceUsd(remaining);
    ui.budgetBadge.classList.remove('low', 'depleted');

    if (remaining <= 0) {
      ui.budgetBadge.classList.add('depleted');
    } else if (totalBudget > 0 && remaining / totalBudget <= 0.2) {
      ui.budgetBadge.classList.add('low');
    }

    ui.budgetBadge.title = `Remaining API budget: ${formatBalanceUsd(remaining)} / ${formatBalanceUsd(totalBudget)}`;
    if (isSettingsOpen) {
      renderSettingsBudget();
    }
  }

  function isGeminiWebProviderType(providerType) {
    if (providerType === 'gemini_web') return true;
    const preset = getPreset(providerType);
    return Boolean(preset && (preset.protocol === 'gemini_web' || preset.requiresApiKey === false));
  }

  function isGeminiWebProfile(profile) {
    if (!profile || typeof profile !== 'object') return false;
    return profile.protocol === 'gemini_web' || isGeminiWebProviderType(profile.providerType);
  }

  function isProfileConfigured(profile) {
    if (!profile || typeof profile !== 'object' || profile.enabled === false) return false;
    if (isGeminiWebProfile(profile)) return true;
    return typeof profile.apiKey === 'string' && String(profile.apiKey).trim().length > 0;
  }

  function normalizeAccountIndexLocal(value) {
    const num = Number(value);
    if (!Number.isFinite(num)) return 0;
    return Math.min(9, Math.max(0, Math.floor(num)));
  }

  function getFetchedModelsCacheKeyLocal(providerType, accountIndex = 0) {
    if (isGeminiWebProviderType(providerType)) {
      return `gemini_web:u${normalizeAccountIndexLocal(accountIndex)}`;
    }
    return providerType;
  }

  function normalizeModelEntryLocal(item) {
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

  function getTierBadgeMetaLocal(rawTier) {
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

  function getDisplayModelLabelLocal(profile) {
    if (!profile || typeof profile !== 'object') return '—';
    const rawModel = typeof profile.model === 'string' ? profile.model.trim() : '';
    if (isGeminiWebProfile(profile)) {
      if (typeof profile.modelLabel === 'string' && profile.modelLabel.trim()) {
        return profile.modelLabel.trim();
      }
      const cacheKey = getFetchedModelsCacheKeyLocal('gemini_web', profile.accountIndex);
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
    const idx = normalizeAccountIndexLocal(profile?.accountIndex);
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

  function getActiveProfile(store) {
    const profiles = Array.isArray(store?.profiles) ? store.profiles : [];
    if (profiles.length === 0) return null;
    const enabledProfiles = profiles.filter((p) => p && p.enabled !== false);
    if (enabledProfiles.length === 0) return null;
    const activeId = typeof store?.activeProfileId === 'string' ? store.activeProfileId : '';
    return (
      (activeId ? enabledProfiles.find((p) => p.id === activeId) : null) ||
      enabledProfiles.find((p) => isProfileConfigured(p)) ||
      enabledProfiles[0] ||
      null
    );
  }

  function getShortProviderLabel(name) {
    const raw = String(name || '').trim();
    if (!raw) return 'No API';
    const lowered = raw.toLowerCase();
    if (lowered.includes('gemini')) return 'Gemini';
    if (lowered.includes('mistral')) return 'Mistral';
    if (lowered.includes('openai')) return 'OpenAI';
    if (lowered.includes('anthropic') || lowered.includes('claude')) return 'Claude';
    if (lowered.includes('groq')) return 'Groq';
    if (lowered.includes('openrouter')) return 'OpenRouter';
    if (lowered.includes('deepseek')) return 'DeepSeek';
    if (lowered.includes('nvidia')) return 'NVIDIA';
    if (lowered.includes('github')) return 'GitHub';
    return raw.length > 12 ? `${raw.slice(0, 11)}…` : raw;
  }

  function stripModelSuffix(label) {
    return String(label || '')
      .replace(/\s*\([^)]*\)\s*$/, '')
      .trim();
  }

  function renderProviderChip(store) {
    const src =
      store && typeof store === 'object'
        ? store
        : { profiles: [], activeProfileId: '', disableAutoSwitch: false };
    currentProfilesStore = {
      profiles: Array.isArray(src.profiles) ? src.profiles : [],
      activeProfileId: typeof src.activeProfileId === 'string' ? src.activeProfileId : '',
      disableAutoSwitch: src.disableAutoSwitch === true,
    };

    if (ui.providerChip && ui.providerChipLabel) {
      const isLocked = currentProfilesStore.disableAutoSwitch === true;
      const active = getActiveProfile(currentProfilesStore);
      ui.providerChip.classList.remove('cooldown', 'invalid', 'empty', 'locked');

      if (!active) {
        ui.providerChipLabel.textContent = '⚠ No Active API';
        ui.providerChip.title =
          currentProfilesStore.profiles.length === 0
            ? 'No provider configured. Open Settings to add one.'
            : 'All providers are disabled. Enable at least one in Settings.';
        ui.providerChip.classList.add('empty');
      } else {
        const name = active.name || active.providerType || 'Provider';
        const model = getDisplayModelLabelLocal(active);
        const shortName = getShortProviderLabel(name);
        const chipBase =
          isGeminiWebProfile(active) && model && model !== '—'
            ? `${shortName} · ${model}`
            : shortName;
        ui.providerChipLabel.textContent = isLocked ? `🔒 ${chipBase}` : chipBase;
        if (isLocked) {
          ui.providerChip.classList.add('locked');
        }

        const lockSuffix = isLocked ? ' [LOCKED: no auto-switch]' : '';
        const status = active.status || 'idle';
        if (status === 'cooldown') {
          ui.providerChip.classList.add('cooldown');
          ui.providerChip.title = `${name} • ${model} (cooldown)${lockSuffix}`;
        } else if (status === 'invalid') {
          ui.providerChip.classList.add('invalid');
          ui.providerChip.title = `${name} • ${model} (invalid key)${lockSuffix}`;
        } else if (!isProfileConfigured(active)) {
          ui.providerChip.classList.add('empty');
          ui.providerChip.title = `${name} • ${model} (no API key)${lockSuffix}`;
        } else {
          const tierSuffix =
            isGeminiWebProfile(active) && active.accountTier
              ? ` [${String(active.accountTier).toUpperCase()}]`
              : '';
          const credHint = isGeminiWebProfile(active)
            ? ` (${formatBrowserSessionLabel(active)}${tierSuffix})`
            : '';
          ui.providerChip.title = `${name} • ${model}${credHint}${lockSuffix}`;
        }
      }
    }

    if (isSettingsOpen) {
      renderSettingsHeaderActive();
      renderSettingsActiveStrip();
      renderSettingsProvidersList();
      updateSettingsTicker();
    }
  }

  function normalizeLogs(rawLogs) {
    return Array.isArray(rawLogs) ? rawLogs : [];
  }

  function normalizeImageStats(rawStats) {
    if (!rawStats || typeof rawStats !== 'object') {
      return { total: 0, attached: 0, failed: 0, errors: [] };
    }
    return {
      total: Number(rawStats.total) || 0,
      attached: Number(rawStats.attached) || 0,
      failed: Number(rawStats.failed) || 0,
      errors: Array.isArray(rawStats.errors) ? rawStats.errors.map((e) => String(e)) : [],
    };
  }

  function normalizeAnswerNote(rawNote) {
    if (!rawNote || typeof rawNote !== 'object') {
      return null;
    }
    return {
      ts: Number(rawNote.ts) || 0,
      url: typeof rawNote.url === 'string' ? rawNote.url : '',
      ok: rawNote.ok !== false,
      providerName: typeof rawNote.providerName === 'string' ? rawNote.providerName : '',
      model: typeof rawNote.model === 'string' ? rawNote.model : '',
      explanation: typeof rawNote.explanation === 'string' ? rawNote.explanation : '',
      answers: Array.isArray(rawNote.answers) ? rawNote.answers : [],
      dragActions: Array.isArray(rawNote.dragActions) ? rawNote.dragActions : [],
      reorderActions: Array.isArray(rawNote.reorderActions) ? rawNote.reorderActions : [],
      failedFields: Array.isArray(rawNote.failedFields) ? rawNote.failedFields : [],
      filledCount: Number.isFinite(Number(rawNote.filledCount)) ? Number(rawNote.filledCount) : null,
      totalCount: Number.isFinite(Number(rawNote.totalCount)) ? Number(rawNote.totalCount) : null,
      imageStats: normalizeImageStats(rawNote.imageStats),
      routeMeta: rawNote.routeMeta && typeof rawNote.routeMeta === 'object' ? rawNote.routeMeta : null,
      error: typeof rawNote.error === 'string' ? rawNote.error : '',
    };
  }

  async function persistAnswerNote(note) {
    const normalized = normalizeAnswerNote(note);
    if (!normalized) return;
    lastAnswerNote = normalized;
    try {
      if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
        await chrome.storage.local.set({ [LAST_ANSWER_NOTE_STORAGE_KEY]: normalized });
      }
    } catch {
      // Ignore storage persistence errors
    }
  }

  function normalizeAutoRunSettings(raw) {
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

  function isRawAutoRunExpired(raw, now = Date.now()) {
    if (!raw || typeof raw !== 'object' || !raw.active) {
      return false;
    }
    const updatedAt = Number(raw.updatedAt) || 0;
    const startedAt = Number(raw.startedAt) || 0;
    const refTs = updatedAt || startedAt;
    return refTs > 0 && now - refTs > AUTORUN_EXPIRE_MS;
  }

  function normalizeAutoRunState(raw, now = Date.now()) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const startedAt = Number.isFinite(Number(src.startedAt)) && Number(src.startedAt) > 0
      ? Math.floor(Number(src.startedAt))
      : 0;
    const updatedAt = Number.isFinite(Number(src.updatedAt)) && Number(src.updatedAt) > 0
      ? Math.floor(Number(src.updatedAt))
      : 0;

    let active = Boolean(src.active);
    let phase =
      typeof src.phase === 'string' && VALID_AUTORUN_PHASES.has(src.phase) ? src.phase : 'idle';
    let statusText = typeof src.statusText === 'string' ? src.statusText : '';
    let nextActionAt =
      Number.isFinite(Number(src.nextActionAt)) && Number(src.nextActionAt) > 0
        ? Math.floor(Number(src.nextActionAt))
        : 0;

    if (active && isRawAutoRunExpired({ active, startedAt, updatedAt }, now)) {
      active = false;
      phase = 'stopped';
      statusText = 'Expired';
      nextActionAt = 0;
    }

    const solvedCount =
      Number.isFinite(Number(src.solvedCount)) && Number(src.solvedCount) >= 0
        ? Math.floor(Number(src.solvedCount))
        : 0;
    const sameUrlRetries =
      Number.isFinite(Number(src.sameUrlRetries)) && Number(src.sameUrlRetries) >= 0
        ? Math.floor(Number(src.sameUrlRetries))
        : 0;
    const apiRetryRound =
      Number.isFinite(Number(src.apiRetryRound)) && Number(src.apiRetryRound) >= 0
        ? Math.floor(Number(src.apiRetryRound))
        : 0;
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

    const requestTimestamps = Array.isArray(src.requestTimestamps)
      ? src.requestTimestamps
          .map((v) => Number(v))
          .filter((ts) => Number.isFinite(ts) && ts > 0 && now - ts <= 65000 && ts <= now + 5000)
          .sort((a, b) => a - b)
      : [];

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

  function renderAutoRunControls(state, overrideDetailText = null) {
    const normalized = normalizeAutoRunState(state);
    currentAutoRun = normalized;

    if (ui.alertStopBtn) {
      ui.alertStopBtn.classList.toggle('hidden', !normalized.active);
    }

    if (!ui.autoRunBtn || !ui.autoRunPill) return;

    if (!normalized.active) {
      ui.autoRunBtn.classList.remove('running');
      ui.autoRunBtn.textContent = '▶ Auto';
      ui.autoRunBtn.title = 'Start multi-page Auto-Run';
      ui.autoRunBtn.setAttribute('aria-pressed', 'false');
      ui.autoRunPill.classList.add('hidden');
      ui.autoRunPill.classList.remove('rpm', 'retry-wait');
      ui.autoRunPill.textContent = '';
      return;
    }

    ui.autoRunBtn.classList.add('running');
    ui.autoRunBtn.textContent = '⏹ Stop';
    ui.autoRunBtn.title = 'Stop Auto-Run';
    ui.autoRunBtn.setAttribute('aria-pressed', 'true');

    const isWorkingOnNext =
      normalized.phase === 'rpm_wait' ||
      normalized.phase === 'solving' ||
      normalized.phase === 'delay_wait' ||
      normalized.phase === 'api_retry_wait';
    const displayNum = isWorkingOnNext
      ? normalized.solvedCount + 1
      : Math.max(1, normalized.solvedCount);

    let detail = overrideDetailText;
    if (!detail) {
      const remSec =
        normalized.nextActionAt > Date.now()
          ? Math.max(1, Math.ceil((normalized.nextActionAt - Date.now()) / 1000))
          : 0;
      if (normalized.phase === 'rpm_wait') {
        detail = remSec > 0 ? `RPM ${remSec}s` : 'RPM wait';
      } else if (normalized.phase === 'api_retry_wait') {
        const roundTag = normalized.apiRetryRound > 0 ? ` ${normalized.apiRetryRound}/${currentAutoRunSettings.maxApiRetryRounds}` : '';
        detail = remSec > 0 ? `RETRY${roundTag} • ${remSec}s` : `RETRY${roundTag}`;
      } else if (normalized.phase === 'delay_wait') {
        detail = remSec > 0 ? `⏳ ${remSec}s` : '⏳ 0s';
      } else if (normalized.phase === 'solving') {
        detail = 'Solving…';
      } else if (normalized.phase === 'submitting') {
        detail = remSec > 0 ? `⏳ ${remSec}s` : 'Submitting…';
      } else if (normalized.phase === 'navigating') {
        detail = remSec > 0 ? `⏳ ${remSec}s` : 'Next…';
      } else {
        detail = remSec > 0 ? `⏳ ${remSec}s` : 'Running…';
      }
    }

    ui.autoRunPill.textContent =
      normalized.phase === 'api_retry_wait' ? detail : `#${displayNum} • ${detail}`;
    ui.autoRunPill.classList.remove('hidden');
    ui.autoRunPill.classList.toggle('rpm', normalized.phase === 'rpm_wait');
    ui.autoRunPill.classList.toggle('retry-wait', normalized.phase === 'api_retry_wait');
    ui.autoRunPill.title =
      normalized.statusText || `Auto-Run active (${normalized.solvedCount} solved)`;
    if (isSettingsOpen) {
      renderSettingsAutoRunControls();
      updateSettingsTicker();
    }
  }

  async function loadInitialStorage() {
    try {
      if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
        const stored = await chrome.storage.local.get([
          BUDGET_STORAGE_KEY,
          PROFILES_STORAGE_KEY,
          LOGS_STORAGE_KEY,
          LAST_ANSWER_NOTE_STORAGE_KEY,
          AUTORUN_SETTINGS_STORAGE_KEY,
          AUTORUN_STATE_STORAGE_KEY,
          SOLVED_TASKS_STORAGE_KEY,
          SETTINGS_UI_STATE_STORAGE_KEY,
          fetchedModelsStorageKey,
        ]);
        renderBudgetBadge(stored ? stored[BUDGET_STORAGE_KEY] : DEFAULT_BUDGET);
        renderProviderChip(stored ? stored[PROFILES_STORAGE_KEY] : null);
        currentLogs = normalizeLogs(stored ? stored[LOGS_STORAGE_KEY] : []);
        lastAnswerNote = normalizeAnswerNote(stored ? stored[LAST_ANSWER_NOTE_STORAGE_KEY] : null);
        currentAutoRunSettings = normalizeAutoRunSettings(
          stored ? stored[AUTORUN_SETTINGS_STORAGE_KEY] : null
        );
        solvedTasksByTest = normalizeSolvedMemoryMapLocal(
          stored ? stored[SOLVED_TASKS_STORAGE_KEY] : null
        );
        fetchedModelsByProvider = normalizeFetchedModelsMap(
          stored ? stored[fetchedModelsStorageKey] : null
        );
        const uiState = stored ? stored[SETTINGS_UI_STATE_STORAGE_KEY] : null;
        if (uiState && typeof uiState.activeTab === 'string' && VALID_SETTINGS_TABS.has(uiState.activeTab)) {
          activeSettingsTab = uiState.activeTab;
        }
        const rawAutoRun = stored ? stored[AUTORUN_STATE_STORAGE_KEY] : null;
        const normalizedAutoRun = normalizeAutoRunState(rawAutoRun);
        if (isRawAutoRunExpired(rawAutoRun)) {
          chrome.storage.local.set({ [AUTORUN_STATE_STORAGE_KEY]: normalizedAutoRun }).catch(() => {});
        }
        renderAutoRunControls(normalizedAutoRun);
        if (isCardOpen) {
          renderCardContent();
        }
        if (isSettingsOpen) {
          syncSettingsPanelAll(true);
        }
        return;
      }
    } catch {
      // Fallback to default display if storage is temporarily unavailable
    }
    renderBudgetBadge(DEFAULT_BUDGET);
    renderProviderChip(null);
    currentLogs = [];
    currentAutoRunSettings = { ...DEFAULT_AUTORUN_SETTINGS };
    solvedTasksByTest = {};
    fetchedModelsByProvider = {};
    renderAutoRunControls(DEFAULT_AUTORUN_STATE);
  }

  // ---------------------------------------------------------------------------
  // SVG & DOM Helpers (safe, no innerHTML with dynamic data)
  // ---------------------------------------------------------------------------

  const SVG_NS = 'http://www.w3.org/2000/svg';

  function createSvgIcon(paths, size = 14) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('width', String(size));
    svg.setAttribute('height', String(size));
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');

    for (const def of paths) {
      const el = document.createElementNS(SVG_NS, def.tag || 'path');
      for (const [k, v] of Object.entries(def)) {
        if (k !== 'tag') el.setAttribute(k, String(v));
      }
      svg.appendChild(el);
    }
    return svg;
  }

  function createSparkleIcon() {
    return createSvgIcon(
      [
        {
          d: 'M12 3l1.9 5.8a2 2 0 0 0 1.3 1.3L21 12l-5.8 1.9a2 2 0 0 0-1.3 1.3L12 21l-1.9-5.8a2 2 0 0 0-1.3-1.3L3 12l5.8-1.9a2 2 0 0 0 1.3-1.3L12 3z',
        },
      ],
      14
    );
  }

  function createChevronIcon(expanded) {
    return createSvgIcon(
      [
        {
          d: expanded ? 'M6 9l6 6 6-6' : 'M18 15l-6-6-6 6',
        },
      ],
      13
    );
  }

  function createCloseIcon() {
    return createSvgIcon(
      [
        { d: 'M18 6L6 18' },
        { d: 'M6 6l12 12' },
      ],
      13
    );
  }

  function createBoltIcon() {
    return createSvgIcon(
      [
        { d: 'M13 2L3 14h9l-1 8 10-12h-9l1-8z' },
      ],
      11
    );
  }

  function createTerminalIcon() {
    return createSvgIcon(
      [
        { d: 'M4 17l6-6-6-6' },
        { d: 'M12 19h8' },
      ],
      12
    );
  }

  function createRefreshIcon() {
    return createSvgIcon(
      [
        { d: 'M21 12a9 9 0 1 1-2.64-6.36' },
        { d: 'M21 3v6h-6' },
      ],
      12
    );
  }

  function createGearIcon(size = 14) {
    return createSvgIcon(
      [
        { tag: 'circle', cx: '12', cy: '12', r: '3' },
        {
          d: 'M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 .99-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.01a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z',
        },
      ],
      size
    );
  }

  // ---------------------------------------------------------------------------
  // Shadow DOM Widget Styles
  // ---------------------------------------------------------------------------

  const WIDGET_CSS = `
    :host {
      all: initial;
      position: fixed !important;
      right: 18px !important;
      bottom: 18px !important;
      z-index: 2147483647 !important;
      display: block !important;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, Arial, sans-serif !important;
      font-size: 13px !important;
      line-height: 1.4 !important;
      color: #0f172a !important;
      pointer-events: none;
    }

    *, *::before, *::after {
      box-sizing: border-box;
    }

    .yk-stack {
      display: flex;
      flex-direction: column;
      align-items: flex-end;
      gap: 8px;
      pointer-events: none;
    }

    .yk-card,
    .yk-toast,
    .yk-alert-banner,
    .yk-pill {
      pointer-events: auto;
    }

    /* Prominent UPPERCASE Failure Alert Banner (no auto-dismiss) */
    .yk-alert-banner {
      width: min(460px, calc(100vw - 36px));
      display: flex;
      flex-direction: column;
      gap: 7px;
      padding: 12px 14px;
      background: #0f172a;
      color: #f8fafc;
      border: 3px solid #ef4444;
      border-radius: 12px;
      box-shadow: 0 16px 40px rgba(0, 0, 0, 0.45), 0 0 0 1px rgba(239, 68, 68, 0.35);
      z-index: 2147483647;
      animation: yk-slide-up 150ms ease-out;
    }

    .yk-alert-banner.warning {
      border-color: #f59e0b;
      box-shadow: 0 16px 40px rgba(0, 0, 0, 0.45), 0 0 0 1px rgba(245, 158, 11, 0.35);
    }

    .yk-alert-banner.hidden {
      display: none;
    }

    .yk-alert-headline {
      font-size: 13px;
      font-weight: 800;
      line-height: 1.35;
      letter-spacing: 0.03em;
      text-transform: uppercase;
      color: #ffffff;
      word-break: break-word;
      user-select: text;
      -webkit-user-select: text;
    }

    .yk-alert-reason {
      font-size: 12px;
      font-weight: 700;
      line-height: 1.35;
      letter-spacing: 0.025em;
      text-transform: uppercase;
      color: #fca5a5;
      word-break: break-word;
      user-select: text;
      -webkit-user-select: text;
    }

    .yk-alert-banner.warning .yk-alert-reason {
      color: #fde68a;
    }

    .yk-alert-diag {
      padding: 7px 9px;
      border-radius: 7px;
      background: rgba(255, 255, 255, 0.08);
      border: 1px solid rgba(148, 163, 184, 0.28);
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 11px;
      line-height: 1.4;
      color: #e2e8f0;
      white-space: pre-wrap;
      word-break: break-word;
      max-height: 120px;
      overflow-y: auto;
      user-select: text;
      -webkit-user-select: text;
    }

    .yk-alert-diag.hidden {
      display: none;
    }

    .yk-alert-actions {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 6px;
      margin-top: 2px;
    }

    .yk-alert-btn {
      appearance: none;
      border: 1px solid rgba(248, 250, 252, 0.28);
      background: rgba(255, 255, 255, 0.12);
      color: #ffffff;
      font-family: inherit;
      font-size: 11.5px;
      font-weight: 700;
      padding: 5px 10px;
      border-radius: 7px;
      cursor: pointer;
      transition: background-color 120ms ease, border-color 120ms ease;
    }

    .yk-alert-btn:hover {
      background: rgba(255, 255, 255, 0.22);
      border-color: rgba(248, 250, 252, 0.55);
    }

    .yk-alert-btn.primary {
      background: #2563eb;
      border-color: #3b82f6;
    }

    .yk-alert-btn.primary:hover {
      background: #1d4ed8;
    }

    .yk-alert-btn.danger {
      background: #dc2626;
      border-color: #ef4444;
    }

    .yk-alert-btn.danger:hover {
      background: #b91c1c;
    }

    .yk-alert-btn.hidden {
      display: none;
    }

    /* Collapsible Output / Info Card */
    .yk-card {
      width: min(400px, calc(100vw - 36px));
      max-height: min(420px, calc(100vh - 110px));
      display: flex;
      flex-direction: column;
      background: #ffffff;
      border: 1px solid #e2e8f0;
      border-radius: 12px;
      box-shadow: 0 12px 32px rgba(15, 23, 42, 0.16), 0 2px 6px rgba(15, 23, 42, 0.08);
      overflow: hidden;
      animation: yk-slide-up 140ms ease-out;
    }

    .yk-card.hidden {
      display: none;
    }

    .yk-card-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 8px 10px 8px 12px;
      background: #f8fafc;
      border-bottom: 1px solid #e2e8f0;
      gap: 8px;
    }

    .yk-card-title {
      font-size: 12px;
      font-weight: 600;
      color: #0f172a;
      letter-spacing: 0.01em;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .yk-card-tabs {
      display: flex;
      gap: 2px;
      padding: 6px 10px 0;
      background: #f8fafc;
      border-bottom: 1px solid #e2e8f0;
    }

    .yk-tab-btn {
      appearance: none;
      border: none;
      border-bottom: 2px solid transparent;
      background: transparent;
      color: #64748b;
      font-family: inherit;
      font-size: 11.5px;
      font-weight: 600;
      padding: 5px 10px 6px;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 5px;
      transition: color 120ms ease, border-color 120ms ease;
    }

    .yk-tab-btn:hover {
      color: #0f172a;
    }

    .yk-tab-btn.active {
      color: #2563eb;
      border-bottom-color: #2563eb;
    }

    .yk-card-body {
      padding: 11px 12px;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 10px;
      font-size: 12.5px;
      line-height: 1.5;
      color: #1e293b;
      user-select: text;
      -webkit-user-select: text;
    }

    .yk-note-meta-strip {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 6px;
      padding: 6px 8px;
      background: #f8fafc;
      border: 1px solid #e2e8f0;
      border-radius: 8px;
      font-size: 11px;
      color: #334155;
    }

    .yk-note-provider {
      font-weight: 600;
      color: #0f172a;
      word-break: break-word;
      flex: 1 1 auto;
      min-width: 0;
    }

    .yk-note-time {
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 10.5px;
      color: #64748b;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
    }

    .yk-img-pill {
      display: inline-flex;
      align-items: center;
      gap: 3px;
      padding: 2px 6px;
      border-radius: 999px;
      font-size: 10.5px;
      font-weight: 600;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
      border: 1px solid transparent;
    }

    .yk-img-pill.ok {
      background: #ecfdf5;
      color: #047857;
      border-color: #a7f3d0;
    }

    .yk-img-pill.warn {
      background: #fffbeb;
      color: #b45309;
      border-color: #fde68a;
    }

    .yk-img-pill.err {
      background: #fef2f2;
      color: #b91c1c;
      border-color: #fecaca;
    }

    .yk-note-error-box {
      background: #fef2f2;
      border: 1px solid #fecaca;
      border-radius: 8px;
      padding: 8px 10px;
      color: #991b1b;
      font-size: 12px;
      line-height: 1.45;
      word-break: break-word;
      white-space: pre-wrap;
    }

    .yk-section-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      margin-bottom: 4px;
    }

    .yk-section-head .yk-section-label {
      margin-bottom: 0;
    }

    .yk-copy-note-btn {
      appearance: none;
      border: 1px solid #cbd5e1;
      background: #ffffff;
      color: #334155;
      font-family: inherit;
      font-size: 11px;
      font-weight: 600;
      padding: 2px 8px;
      border-radius: 6px;
      cursor: pointer;
      transition: background-color 120ms ease, border-color 120ms ease, color 120ms ease;
    }

    .yk-copy-note-btn:hover {
      background: #f1f5f9;
      border-color: #94a3b8;
      color: #0f172a;
    }

    .yk-copy-note-btn.copied {
      background: #ecfdf5;
      border-color: #6ee7b7;
      color: #047857;
    }

    .yk-explanation-box {
      max-height: 190px;
      overflow-y: auto;
      padding: 8px 10px;
      background: #f8fafc;
      border: 1px solid #e2e8f0;
      border-radius: 8px;
      user-select: text;
      -webkit-user-select: text;
    }

    .yk-answers-list {
      margin: 0;
      padding: 0;
      list-style: none;
      display: flex;
      flex-direction: column;
      gap: 4px;
    }

    .yk-answer-row {
      display: flex;
      align-items: baseline;
      gap: 6px;
      padding: 4px 7px;
      border-radius: 6px;
      background: #f8fafc;
      border: 1px solid #e2e8f0;
      font-size: 11.5px;
      line-height: 1.4;
      word-break: break-word;
    }

    .yk-answer-row.failed {
      background: #fef2f2;
      border-color: #fecaca;
      color: #991b1b;
    }

    .yk-answer-id {
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 10.5px;
      font-weight: 600;
      padding: 1px 4px;
      border-radius: 4px;
      background: #e2e8f0;
      color: #1e293b;
      flex-shrink: 0;
    }

    .yk-answer-row.failed .yk-answer-id {
      background: rgba(185, 28, 28, 0.12);
      color: #991b1b;
    }

    .yk-answer-val {
      color: #0f172a;
      min-width: 0;
    }

    .yk-answer-row.failed .yk-answer-val {
      color: #991b1b;
    }

    .yk-route-note {
      font-size: 11px;
      color: #475569;
      background: #f1f5f9;
      border: 1px solid #e2e8f0;
      border-radius: 7px;
      padding: 5px 8px;
      line-height: 1.4;
      word-break: break-word;
    }

    .yk-route-note.switched {
      background: #fffbeb;
      border-color: #fde68a;
      color: #92400e;
    }

    .yk-log-list {
      display: flex;
      flex-direction: column;
      gap: 6px;
    }

    .yk-log-entry {
      border-radius: 7px;
      border: 1px solid #e2e8f0;
      border-left-width: 3px;
      padding: 6px 8px;
      background: #f8fafc;
      font-size: 11.5px;
      line-height: 1.4;
    }

    .yk-log-entry.level-info {
      border-left-color: #64748b;
      background: #f8fafc;
    }

    .yk-log-entry.level-success {
      border-left-color: #10b981;
      background: #ecfdf5;
      border-color: #a7f3d0;
    }

    .yk-log-entry.level-warn {
      border-left-color: #f59e0b;
      background: #fffbeb;
      border-color: #fde68a;
    }

    .yk-log-entry.level-error {
      border-left-color: #ef4444;
      background: #fef2f2;
      border-color: #fecaca;
    }

    .yk-log-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      margin-bottom: 2px;
    }

    .yk-log-level {
      font-size: 10px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: #475569;
    }

    .yk-log-entry.level-success .yk-log-level {
      color: #047857;
    }

    .yk-log-entry.level-warn .yk-log-level {
      color: #b45309;
    }

    .yk-log-entry.level-error .yk-log-level {
      color: #b91c1c;
    }

    .yk-log-time {
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 10px;
      color: #64748b;
      font-variant-numeric: tabular-nums;
    }

    .yk-log-msg {
      color: #0f172a;
      word-break: break-word;
      white-space: pre-wrap;
    }

    .yk-log-details {
      margin-top: 4px;
      padding: 4px 6px;
      border-radius: 5px;
      background: rgba(15, 23, 42, 0.05);
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 10.5px;
      line-height: 1.35;
      color: #334155;
      white-space: pre-wrap;
      word-break: break-word;
      max-height: 110px;
      overflow-y: auto;
    }

    .yk-section-label {
      font-size: 10.5px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: #64748b;
      margin-bottom: 4px;
    }

    .yk-explanation-text {
      margin: 0;
      white-space: pre-wrap;
      word-break: break-word;
      color: #1e293b;
      user-select: text;
      -webkit-user-select: text;
    }

    .yk-empty-note {
      margin: 0;
      color: #64748b;
      font-style: italic;
    }

    .yk-warnings-box {
      background: #fffbeb;
      border: 1px solid #fde68a;
      border-radius: 8px;
      padding: 8px 10px;
    }

    .yk-warnings-box .yk-section-label {
      color: #92400e;
    }

    .yk-warnings-list {
      margin: 0;
      padding-left: 16px;
      color: #78350f;
      font-size: 12px;
      line-height: 1.45;
    }

    .yk-warnings-list li {
      margin-bottom: 3px;
      word-break: break-word;
    }

    .yk-warnings-list li:last-child {
      margin-bottom: 0;
    }

    .yk-field-id {
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 11px;
      background: rgba(180, 83, 9, 0.1);
      padding: 1px 4px;
      border-radius: 4px;
      font-weight: 600;
    }

    /* Dismissible Toast (Error / Warning / Info / Success) */
    .yk-toast {
      max-width: min(400px, calc(100vw - 36px));
      display: flex;
      align-items: flex-start;
      gap: 8px;
      padding: 9px 10px 9px 12px;
      background: #fef2f2;
      color: #991b1b;
      border: 1px solid #fecaca;
      border-radius: 10px;
      box-shadow: 0 8px 24px rgba(15, 23, 42, 0.14);
      font-size: 12.5px;
      line-height: 1.4;
      animation: yk-slide-up 140ms ease-out;
    }

    .yk-toast.warning {
      background: #fffbeb;
      color: #92400e;
      border-color: #fcd34d;
    }

    .yk-toast.info {
      background: #eff6ff;
      color: #1e40af;
      border-color: #bfdbfe;
    }

    .yk-toast.success {
      background: #ecfdf5;
      color: #065f46;
      border-color: #a7f3d0;
    }

    .yk-toast.hidden {
      display: none;
    }

    .yk-toast-content {
      flex: 1;
      display: flex;
      flex-direction: column;
      gap: 6px;
      min-width: 0;
    }

    .yk-toast-msg {
      word-break: break-word;
    }

    .yk-toast-action-btn {
      appearance: none;
      align-self: flex-start;
      border: 1px solid currentColor;
      background: rgba(255, 255, 255, 0.65);
      color: inherit;
      font-family: inherit;
      font-size: 11px;
      font-weight: 600;
      padding: 3px 8px;
      border-radius: 6px;
      cursor: pointer;
      transition: background-color 120ms ease;
    }

    .yk-toast-action-btn:hover {
      background: rgba(255, 255, 255, 0.95);
    }

    .yk-toast-action-btn.hidden {
      display: none;
    }

    /* Icon Close Button */
    .yk-icon-btn {
      appearance: none;
      border: none;
      background: transparent;
      color: #64748b;
      width: 22px;
      height: 22px;
      padding: 0;
      border-radius: 6px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      flex-shrink: 0;
      transition: background-color 120ms ease, color 120ms ease;
    }

    .yk-icon-btn:hover {
      background: rgba(15, 23, 42, 0.08);
      color: #0f172a;
    }

    .yk-toast .yk-icon-btn {
      color: currentColor;
      opacity: 0.78;
    }

    .yk-toast .yk-icon-btn:hover {
      opacity: 1;
      background: rgba(15, 23, 42, 0.08);
    }

    /* Compact Floating Pill Bar */
    .yk-pill {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 5px;
      background: rgba(255, 255, 255, 0.96);
      backdrop-filter: blur(10px);
      -webkit-backdrop-filter: blur(10px);
      border: 1px solid #cbd5e1;
      border-radius: 999px;
      box-shadow: 0 8px 24px rgba(15, 23, 42, 0.14), 0 1px 3px rgba(15, 23, 42, 0.08);
      max-width: calc(100vw - 36px);
    }

    /* Status Pill (shown on Success / Warning / Info) */
    .yk-status-pill {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 4px 8px 4px 10px;
      border-radius: 999px;
      font-size: 11.5px;
      font-weight: 600;
      background: #ecfdf5;
      color: #047857;
      border: 1px solid #a7f3d0;
      white-space: nowrap;
    }

    .yk-status-pill.warning {
      background: #fffbeb;
      color: #b45309;
      border-color: #fde68a;
    }

    .yk-status-pill.info {
      background: #f1f5f9;
      color: #334155;
      border-color: #cbd5e1;
    }

    .yk-status-pill.hidden {
      display: none;
    }

    .yk-details-btn {
      appearance: none;
      border: none;
      background: transparent;
      color: inherit;
      width: 20px;
      height: 20px;
      padding: 0;
      margin-left: 2px;
      border-radius: 999px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      transition: background-color 120ms ease;
    }

    .yk-details-btn:hover {
      background: rgba(15, 23, 42, 0.08);
    }

    .yk-details-btn.hidden {
      display: none;
    }

    /* Main Auto-Fill Trigger Button */
    .yk-trigger-btn {
      appearance: none;
      border: none;
      background: linear-gradient(135deg, #2563eb 0%, #4f46e5 100%);
      color: #ffffff;
      font-family: inherit;
      font-size: 12.5px;
      font-weight: 600;
      line-height: 1;
      padding: 8px 13px;
      border-radius: 999px;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      cursor: pointer;
      white-space: nowrap;
      box-shadow: 0 2px 6px rgba(37, 99, 235, 0.28);
      transition: transform 100ms ease, filter 120ms ease, opacity 120ms ease;
    }

    .yk-trigger-btn:hover:not(:disabled) {
      filter: brightness(1.06);
      transform: translateY(-1px);
    }

    .yk-trigger-btn:active:not(:disabled) {
      transform: translateY(0);
      filter: brightness(0.97);
    }

    .yk-trigger-btn:disabled {
      opacity: 0.78;
      cursor: wait;
      transform: none;
    }

    .yk-trigger-btn:focus-visible,
    .yk-autorun-btn:focus-visible,
    .yk-details-btn:focus-visible,
    .yk-icon-btn:focus-visible {
      outline: 2px solid #2563eb;
      outline-offset: 2px;
    }

    /* Multi-page Auto-Run Toggle Button & Live Progress Pill */
    .yk-autorun-btn {
      appearance: none;
      border: 1px solid #86efac;
      background: #f0fdf4;
      color: #15803d;
      font-family: inherit;
      font-size: 12px;
      font-weight: 600;
      line-height: 1;
      padding: 7px 10px;
      border-radius: 999px;
      display: inline-flex;
      align-items: center;
      gap: 4px;
      cursor: pointer;
      white-space: nowrap;
      transition: transform 100ms ease, filter 120ms ease, background-color 120ms ease, border-color 120ms ease, color 120ms ease;
    }

    .yk-autorun-btn:hover:not(:disabled) {
      background: #dcfce7;
      border-color: #4ade80;
      transform: translateY(-1px);
    }

    .yk-autorun-btn:active:not(:disabled) {
      transform: translateY(0);
    }

    .yk-autorun-btn:disabled {
      opacity: 0.7;
      cursor: wait;
      transform: none;
    }

    .yk-autorun-btn.running {
      border-color: #dc2626;
      background: linear-gradient(135deg, #ef4444 0%, #dc2626 100%);
      color: #ffffff;
      box-shadow: 0 2px 6px rgba(220, 38, 38, 0.28);
    }

    .yk-autorun-btn.running:hover:not(:disabled) {
      filter: brightness(1.06);
      background: linear-gradient(135deg, #ef4444 0%, #dc2626 100%);
      border-color: #b91c1c;
    }

    .yk-autorun-pill {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 4px 8px;
      border-radius: 999px;
      background: #eff6ff;
      color: #1d4ed8;
      border: 1px solid #bfdbfe;
      font-size: 11px;
      font-weight: 600;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
    }

    .yk-autorun-pill.rpm {
      background: #fffbeb;
      color: #b45309;
      border-color: #fde68a;
    }

    .yk-autorun-pill.retry-wait {
      background: #fef2f2;
      color: #b91c1c;
      border-color: #fca5a5;
    }

    .yk-autorun-pill.hidden {
      display: none;
    }

    @media (max-width: 720px) {
      .yk-pill {
        flex-wrap: wrap;
        justify-content: flex-end;
        border-radius: 16px;
      }
    }

    .yk-icon-wrap {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 14px;
      height: 14px;
    }

    .yk-spinner {
      width: 13px;
      height: 13px;
      border: 2px solid rgba(255, 255, 255, 0.35);
      border-top-color: #ffffff;
      border-radius: 50%;
      animation: yk-spin 0.7s linear infinite;
    }

    /* Remaining Balance Badge */
    .yk-budget-badge {
      padding: 4px 9px;
      border-radius: 999px;
      background: #f1f5f9;
      color: #334155;
      font-size: 11.5px;
      font-weight: 600;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
      border: 1px solid #e2e8f0;
    }

    .yk-budget-badge.low {
      background: #fffbeb;
      color: #b45309;
      border-color: #fde68a;
    }

    .yk-budget-badge.depleted {
      background: #fef2f2;
      color: #b91c1c;
      border-color: #fecaca;
    }

    /* Active Provider Chip + Quick Switch */
    .yk-provider-group {
      display: inline-flex;
      align-items: center;
      gap: 2px;
      padding: 2px 3px 2px 7px;
      border-radius: 999px;
      background: #f8fafc;
      border: 1px solid #e2e8f0;
    }

    .yk-provider-chip {
      display: inline-flex;
      align-items: center;
      gap: 3px;
      font-size: 11px;
      font-weight: 600;
      color: #1e293b;
      white-space: nowrap;
      max-width: 138px;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .yk-provider-chip.locked {
      color: #92400e;
    }

    .yk-provider-chip.cooldown {
      color: #b45309;
    }

    .yk-provider-chip.invalid,
    .yk-provider-chip.empty {
      color: #b91c1c;
    }

    .yk-pill-icon-btn {
      appearance: none;
      position: relative;
      border: none;
      background: transparent;
      color: #475569;
      width: 22px;
      height: 22px;
      padding: 0;
      border-radius: 999px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      transition: background-color 120ms ease, color 120ms ease, transform 160ms ease;
    }

    .yk-pill-icon-btn:hover:not(:disabled) {
      background: #e2e8f0;
      color: #0f172a;
    }

    .yk-pill-icon-btn:disabled {
      opacity: 0.55;
      cursor: wait;
    }

    .yk-pill-icon-btn.spinning svg {
      animation: yk-spin 0.65s linear infinite;
    }

    .yk-pill-icon-btn:focus-visible,
    .yk-tab-btn:focus-visible,
    .yk-toast-action-btn:focus-visible {
      outline: 2px solid #2563eb;
      outline-offset: 2px;
    }

    .yk-note-btn {
      appearance: none;
      border: 1px solid #cbd5e1;
      background: #f8fafc;
      color: #1e293b;
      font-family: inherit;
      font-size: 11.5px;
      font-weight: 600;
      line-height: 1;
      padding: 5px 9px;
      border-radius: 999px;
      display: inline-flex;
      align-items: center;
      gap: 4px;
      cursor: pointer;
      white-space: nowrap;
      transition: background-color 120ms ease, border-color 120ms ease, color 120ms ease;
    }

    .yk-note-btn:hover {
      background: #e2e8f0;
      border-color: #94a3b8;
      color: #0f172a;
    }

    .yk-note-btn.active {
      background: #eff6ff;
      border-color: #93c5fd;
      color: #1d4ed8;
    }

    .yk-note-btn:focus-visible,
    .yk-copy-note-btn:focus-visible {
      outline: 2px solid #2563eb;
      outline-offset: 2px;
    }

    .yk-log-btn {
      background: #f1f5f9;
      border: 1px solid #e2e8f0;
      width: 24px;
      height: 24px;
    }

    .yk-log-btn.active {
      background: #eff6ff;
      border-color: #93c5fd;
      color: #1d4ed8;
    }

    .yk-log-dot {
      position: absolute;
      top: 1px;
      right: 1px;
      width: 7px;
      height: 7px;
      border-radius: 999px;
      border: 1.5px solid #ffffff;
      background: #ef4444;
    }

    .yk-log-dot.warn {
      background: #f59e0b;
    }

    .yk-log-dot.error {
      background: #ef4444;
    }

    .yk-log-dot.hidden {
      display: none;
    }

    @keyframes yk-spin {
      to {
        transform: rotate(360deg);
      }
    }

    @keyframes yk-slide-up {
      from {
        opacity: 0;
        transform: translateY(6px);
      }
      to {
        opacity: 1;
        transform: translateY(0);
      }
    }

    /* ---------- Settings Toggle Button on Pill Bar ---------- */
    .yk-settings-btn {
      appearance: none;
      border: 1px solid #cbd5e1;
      background: #f8fafc;
      color: #334155;
      width: 28px;
      height: 28px;
      padding: 0;
      border-radius: 999px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      flex-shrink: 0;
      transition: background-color 120ms ease, border-color 120ms ease, color 120ms ease, transform 120ms ease;
    }

    .yk-settings-btn:hover {
      background: #e2e8f0;
      border-color: #94a3b8;
      color: #0f172a;
    }

    .yk-settings-btn.active {
      background: #eff6ff;
      border-color: #93c5fd;
      color: #1d4ed8;
    }

    .yk-settings-btn:focus-visible {
      outline: 2px solid #2563eb;
      outline-offset: 2px;
    }

    /* ---------- On-Page Draggable Settings Panel ---------- */
    .yk-sp-panel {
      position: fixed;
      right: 18px;
      bottom: 70px;
      width: 440px;
      max-width: calc(100vw - 24px);
      max-height: 76vh;
      display: flex;
      flex-direction: column;
      background: #ffffff;
      color: #0f172a;
      border: 1px solid #cbd5e1;
      border-radius: 12px;
      box-shadow: 0 20px 48px rgba(15, 23, 42, 0.24), 0 4px 12px rgba(15, 23, 42, 0.12);
      z-index: 2147483647;
      overflow: hidden;
      pointer-events: auto;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, Arial, sans-serif;
      font-size: 12.5px;
      line-height: 1.38;
      animation: yk-slide-up 140ms ease-out;
    }

    .yk-sp-panel.hidden {
      display: none !important;
    }

    .yk-sp-panel .yk-sp-hidden {
      display: none !important;
    }

    .yk-sp-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 9px 10px 9px 12px;
      background: #0f172a;
      color: #f8fafc;
      border-bottom: 1px solid #1e293b;
      cursor: grab;
      user-select: none;
      -webkit-user-select: none;
      flex-shrink: 0;
    }

    .yk-sp-header.dragging {
      cursor: grabbing;
    }

    .yk-sp-header-left {
      display: flex;
      align-items: center;
      gap: 8px;
      min-width: 0;
      flex: 1;
    }

    .yk-sp-title {
      font-size: 13px;
      font-weight: 700;
      letter-spacing: -0.01em;
      white-space: nowrap;
      flex-shrink: 0;
    }

    .yk-sp-header-active {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      min-width: 0;
      padding: 2px 7px;
      border-radius: 999px;
      background: rgba(255, 255, 255, 0.1);
      border: 1px solid rgba(148, 163, 184, 0.25);
      font-size: 10.5px;
      font-weight: 600;
      color: #e2e8f0;
      overflow: hidden;
    }

    .yk-sp-header-active-text {
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      min-width: 0;
    }

    .yk-sp-header-right {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-shrink: 0;
    }

    .yk-sp-status-msg {
      font-size: 10.5px;
      font-weight: 600;
      color: #6ee7b7;
      max-width: 130px;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      opacity: 0;
      transition: opacity 150ms ease;
    }

    .yk-sp-status-msg.visible {
      opacity: 1;
    }

    .yk-sp-status-msg.warn {
      color: #fcd34d;
    }

    .yk-sp-status-msg.error {
      color: #fca5a5;
    }

    .yk-sp-close-btn {
      appearance: none;
      width: 24px;
      height: 24px;
      padding: 0;
      border: none;
      border-radius: 6px;
      background: transparent;
      color: #cbd5e1;
      font-size: 17px;
      line-height: 1;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      transition: background-color 120ms ease, color 120ms ease;
    }

    .yk-sp-close-btn:hover {
      background: rgba(255, 255, 255, 0.14);
      color: #ffffff;
    }

    .yk-sp-tabs {
      display: grid;
      grid-template-columns: repeat(4, 1fr);
      gap: 2px;
      padding: 6px 8px 0;
      background: #f8fafc;
      border-bottom: 1px solid #e2e8f0;
      flex-shrink: 0;
    }

    .yk-sp-tab-btn {
      appearance: none;
      border: none;
      border-bottom: 2px solid transparent;
      background: transparent;
      color: #64748b;
      font-family: inherit;
      font-size: 11.5px;
      font-weight: 700;
      padding: 6px 6px 7px;
      cursor: pointer;
      white-space: nowrap;
      transition: color 120ms ease, border-color 120ms ease, background-color 120ms ease;
      border-radius: 6px 6px 0 0;
    }

    .yk-sp-tab-btn:hover {
      color: #0f172a;
      background: rgba(15, 23, 42, 0.03);
    }

    .yk-sp-tab-btn.active {
      color: #2563eb;
      border-bottom-color: #2563eb;
      background: #ffffff;
    }

    .yk-sp-body {
      padding: 10px;
      overflow-y: auto;
      overscroll-behavior: contain;
      display: flex;
      flex-direction: column;
      gap: 8px;
      background: #f1f5f9;
      flex: 1 1 auto;
      min-height: 0;
      user-select: text;
      -webkit-user-select: text;
    }

    .yk-sp-pane {
      display: flex;
      flex-direction: column;
      gap: 8px;
    }

    .yk-sp-card {
      background: #ffffff;
      border: 1px solid #e2e8f0;
      border-radius: 10px;
      padding: 9px 10px;
      display: flex;
      flex-direction: column;
      gap: 7px;
    }

    .yk-sp-active-strip {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 7px 9px;
      background: #eff6ff;
      border: 1px solid #bfdbfe;
      border-radius: 8px;
    }

    .yk-sp-active-strip-info {
      display: flex;
      align-items: center;
      gap: 6px;
      min-width: 0;
      flex: 1;
    }

    .yk-sp-dot {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      flex-shrink: 0;
      background: #94a3b8;
    }

    .yk-sp-dot.ok,
    .yk-sp-dot.active {
      background: #059669;
      box-shadow: 0 0 0 2px rgba(5, 150, 105, 0.22);
    }

    .yk-sp-dot.cooldown {
      background: #d97706;
    }

    .yk-sp-dot.invalid {
      background: #dc2626;
    }

    .yk-sp-active-prefix {
      font-size: 11px;
      font-weight: 700;
      color: #1e40af;
      flex-shrink: 0;
    }

    .yk-sp-active-text {
      font-size: 11.5px;
      font-weight: 600;
      color: #0f172a;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .yk-sp-section-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
    }

    .yk-sp-title-group {
      display: flex;
      align-items: center;
      gap: 6px;
      min-width: 0;
    }

    .yk-sp-section-title {
      margin: 0;
      font-size: 10.5px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.055em;
      color: #64748b;
    }

    .yk-sp-count-badge {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-width: 18px;
      height: 16px;
      padding: 0 5px;
      border-radius: 999px;
      background: #f1f5f9;
      color: #475569;
      font-size: 10px;
      font-weight: 700;
      font-variant-numeric: tabular-nums;
    }

    .yk-sp-toolbar {
      display: flex;
      align-items: center;
      gap: 4px;
      flex-wrap: wrap;
    }

    .yk-sp-test-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      padding: 5px 7px;
      border-radius: 7px;
      background: #f8fafc;
      border: 1px solid #e2e8f0;
    }

    .yk-sp-lock-pill {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      font-size: 10.5px;
      font-weight: 700;
      color: #334155;
      cursor: pointer;
      user-select: none;
      padding: 2px 7px;
      border-radius: 999px;
      border: 1px solid #cbd5e1;
      background: #ffffff;
      transition: background-color 120ms ease, border-color 120ms ease, color 120ms ease;
    }

    .yk-sp-lock-pill input[type="checkbox"] {
      margin: 0;
      width: 13px;
      height: 13px;
      accent-color: #d97706;
      cursor: pointer;
    }

    .yk-sp-lock-pill.is-locked {
      background: #fffbeb;
      border-color: #f59e0b;
      color: #92400e;
    }

    /* Buttons */
    .yk-sp-panel button {
      font-family: inherit;
    }

    .yk-sp-primary-btn {
      height: 29px;
      padding: 0 11px;
      border: 1px solid #2563eb;
      border-radius: 7px;
      background: #2563eb;
      color: #ffffff;
      font-size: 11.5px;
      font-weight: 600;
      cursor: pointer;
      white-space: nowrap;
      transition: background-color 120ms ease, border-color 120ms ease;
    }

    .yk-sp-primary-btn:hover:not(:disabled) {
      background: #1d4ed8;
      border-color: #1d4ed8;
    }

    .yk-sp-secondary-btn {
      height: 29px;
      padding: 0 9px;
      border: 1px solid #cbd5e1;
      border-radius: 6px;
      background: #f8fafc;
      color: #0f172a;
      font-size: 11.5px;
      font-weight: 600;
      cursor: pointer;
      white-space: nowrap;
      transition: background-color 120ms ease;
    }

    .yk-sp-secondary-btn:hover:not(:disabled) {
      background: #e2e8f0;
    }

    .yk-sp-accent-btn {
      height: 24px;
      padding: 0 8px;
      border: 1px solid #bfdbfe;
      border-radius: 5px;
      background: #eff6ff;
      color: #2563eb;
      font-size: 10.5px;
      font-weight: 700;
      cursor: pointer;
      white-space: nowrap;
    }

    .yk-sp-accent-btn:hover:not(:disabled) {
      background: #dbeafe;
      border-color: #93c5fd;
    }

    .yk-sp-subtle-btn {
      height: 24px;
      padding: 0 7px;
      border: 1px solid #e2e8f0;
      border-radius: 5px;
      background: #f8fafc;
      color: #475569;
      font-size: 10.5px;
      font-weight: 600;
      cursor: pointer;
      white-space: nowrap;
    }

    .yk-sp-subtle-btn:hover:not(:disabled) {
      background: #e2e8f0;
      color: #0f172a;
    }

    .yk-sp-subtle-btn.danger-hover:hover:not(:disabled) {
      background: #fef2f2;
      border-color: #fecaca;
      color: #dc2626;
    }

    .yk-sp-chip-btn {
      height: 24px;
      padding: 0 8px;
      border: 1px solid #bfdbfe;
      border-radius: 999px;
      background: #ffffff;
      color: #2563eb;
      font-size: 11px;
      font-weight: 700;
      cursor: pointer;
      white-space: nowrap;
      flex-shrink: 0;
    }

    .yk-sp-chip-btn:hover:not(:disabled) {
      background: #2563eb;
      color: #ffffff;
    }

    .yk-sp-danger-btn {
      height: 24px;
      padding: 0 7px;
      border: 1px solid #fecaca;
      border-radius: 5px;
      background: #dc2626;
      color: #ffffff;
      font-size: 10.5px;
      font-weight: 700;
      cursor: pointer;
      white-space: nowrap;
    }

    .yk-sp-danger-btn:hover:not(:disabled) {
      background: #b91c1c;
    }

    .yk-sp-text-danger-btn {
      padding: 2px 6px;
      border: none;
      border-radius: 5px;
      background: transparent;
      color: #dc2626;
      font-size: 10.5px;
      font-weight: 600;
      cursor: pointer;
    }

    .yk-sp-text-danger-btn:hover:not(:disabled) {
      background: #fef2f2;
    }

    .yk-sp-link-btn {
      padding: 0;
      border: none;
      background: transparent;
      color: #2563eb;
      font-size: 10.5px;
      font-weight: 600;
      cursor: pointer;
    }

    .yk-sp-link-btn:hover {
      text-decoration: underline;
    }

    .yk-sp-panel button:disabled {
      opacity: 0.55;
      cursor: not-allowed;
    }

    /* Inputs & Form */
    .yk-sp-panel label {
      font-size: 10.5px;
      font-weight: 700;
      color: #475569;
    }

    .yk-sp-panel input[type="text"],
    .yk-sp-panel input[type="password"],
    .yk-sp-panel input[type="number"],
    .yk-sp-panel select {
      width: 100%;
      height: 29px;
      padding: 0 8px;
      border: 1px solid #cbd5e1;
      border-radius: 6px;
      background: #ffffff;
      color: #0f172a;
      font-size: 11.5px;
      font-family: inherit;
      outline: none;
      transition: border-color 120ms ease, box-shadow 120ms ease;
    }

    .yk-sp-panel input:focus,
    .yk-sp-panel select:focus {
      border-color: #2563eb;
      box-shadow: 0 0 0 2px rgba(37, 99, 235, 0.16);
    }

    .yk-sp-panel input:disabled,
    .yk-sp-panel select:disabled {
      background: #f1f5f9;
      color: #64748b;
      cursor: not-allowed;
    }

    /* Providers List */
    .yk-sp-providers-list {
      display: flex;
      flex-direction: column;
      gap: 5px;
      max-height: 280px;
      overflow-y: auto;
      overflow-x: hidden;
      overscroll-behavior: contain;
      padding-right: 1px;
    }

    .yk-sp-empty {
      padding: 16px 10px;
      text-align: center;
      font-size: 11.5px;
      color: #64748b;
      background: #f8fafc;
      border: 1px dashed #cbd5e1;
      border-radius: 7px;
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 8px;
    }

    .yk-sp-empty-text {
      margin: 0;
    }

    .yk-sp-quick-connect-btn {
      height: 30px;
      padding: 0 12px;
      border: 1px solid #059669;
      border-radius: 7px;
      background: #059669;
      color: #ffffff;
      font-size: 11.5px;
      font-weight: 700;
      cursor: pointer;
      white-space: nowrap;
      transition: background-color 0.14s ease, border-color 0.14s ease;
    }

    .yk-sp-quick-connect-btn:hover:not(:disabled) {
      background: #047857;
      border-color: #047857;
    }

    .yk-sp-quick-connect-btn:disabled {
      opacity: 0.6;
      cursor: not-allowed;
    }

    .yk-sp-provider-row {
      display: flex;
      align-items: flex-start;
      gap: 8px;
      padding: 7px 8px;
      border: 1px solid #e2e8f0;
      border-left: 3px solid transparent;
      border-radius: 7px;
      background: #ffffff;
      overflow: hidden;
      min-width: 0;
    }

    .yk-sp-provider-row:hover {
      border-color: #cbd5e1;
      background: #fafcff;
    }

    .yk-sp-provider-row.is-active {
      border-color: #bfdbfe;
      border-left-color: #2563eb;
      background: #f6faff;
    }

    .yk-sp-provider-row.is-disabled {
      opacity: 0.56;
      background: #f8fafc;
      border-style: dashed;
      border-color: #cbd5e1;
    }

    .yk-sp-provider-controls {
      flex-shrink: 0;
      display: flex;
      align-items: center;
      gap: 6px;
      padding-top: 2px;
    }

    .yk-sp-switch {
      position: relative;
      display: inline-flex;
      align-items: center;
      width: 30px;
      height: 17px;
      padding: 0;
      border-radius: 999px;
      border: 1px solid #94a3b8;
      background: #cbd5e1;
      cursor: pointer;
      flex-shrink: 0;
      transition: background-color 140ms ease, border-color 140ms ease;
    }

    .yk-sp-switch::after {
      content: '';
      position: absolute;
      left: 2px;
      top: 50%;
      width: 11px;
      height: 11px;
      border-radius: 50%;
      background: #ffffff;
      box-shadow: 0 1px 2px rgba(15, 23, 42, 0.25);
      transform: translateY(-50%);
      transition: transform 140ms ease;
    }

    .yk-sp-switch.is-on {
      background: #10b981;
      border-color: #059669;
    }

    .yk-sp-switch.is-on::after {
      transform: translate(13px, -50%);
    }

    .yk-sp-switch:focus-visible {
      outline: 2px solid #2563eb;
      outline-offset: 1px;
    }

    .yk-sp-cb {
      margin: 0;
      width: 14px;
      height: 14px;
      flex-shrink: 0;
      accent-color: #2563eb;
      cursor: pointer;
    }

    .yk-sp-prio-controls {
      display: flex;
      flex-direction: column;
      gap: 1px;
      flex-shrink: 0;
    }

    .yk-sp-prio-btn {
      width: 16px;
      height: 12px;
      padding: 0;
      border: 1px solid #e2e8f0;
      border-radius: 3px;
      background: #f8fafc;
      color: #475569;
      font-size: 7.5px;
      line-height: 1;
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: center;
    }

    .yk-sp-prio-btn:hover:not(:disabled) {
      background: #e2e8f0;
      color: #0f172a;
    }

    .yk-sp-provider-body {
      flex: 1;
      min-width: 0;
      display: flex;
      flex-direction: column;
      gap: 5px;
    }

    .yk-sp-line-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      min-width: 0;
    }

    .yk-sp-line-bottom {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 4px;
      min-width: 0;
    }

    .yk-sp-provider-name {
      flex: 1;
      min-width: 0;
      font-size: 12.5px;
      font-weight: 600;
      line-height: 1.25;
      color: #0f172a;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .yk-sp-model-badge,
    .yk-sp-reasoning-badge,
    .yk-sp-session-pill,
    .yk-sp-tier-pill,
    .yk-sp-masked-key,
    .yk-sp-provider-type-pill,
    .yk-sp-vision-icon {
      display: inline-flex;
      align-items: center;
      line-height: 1.2;
      padding: 2px 6px;
      font-size: 11px;
      border-radius: 4px;
      max-width: 100%;
      min-width: 0;
      vertical-align: middle;
    }

    .yk-sp-vision-icon {
      padding: 2px 4px;
      border-radius: 4px;
      background: #f1f5f9;
      border: 1px solid #e2e8f0;
      flex-shrink: 0;
      cursor: help;
    }

    .yk-sp-masked-key {
      font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
      font-size: 10.5px;
      color: #64748b;
      background: #f8fafc;
      border: 1px solid #e2e8f0;
      white-space: nowrap;
      flex-shrink: 0;
    }

    .yk-sp-masked-key.missing {
      color: #dc2626;
      background: #fef2f2;
      border-color: #fecaca;
      font-weight: 700;
    }

    .yk-sp-provider-type-pill {
      background: #f8fafc;
      border: 1px solid #e2e8f0;
      color: #475569;
      font-weight: 600;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      max-width: 140px;
    }

    .yk-sp-session-pill {
      border-radius: 999px;
      background: #ecfdf5;
      border: 1px solid #a7f3d0;
      color: #059669;
      font-weight: 600;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      flex-shrink: 0;
    }

    .yk-sp-session-pill.email-pill {
      display: inline-block;
      max-width: 170px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      flex-shrink: 1;
    }

    .yk-sp-tier-pill {
      border-radius: 999px;
      font-size: 10px;
      font-weight: 800;
      letter-spacing: 0.04em;
      text-transform: uppercase;
      white-space: nowrap;
      flex-shrink: 0;
    }

    .yk-sp-tier-pill.tier-ultra {
      background: linear-gradient(135deg, #fef3c7, #ede9fe);
      border: 1px solid #c084fc;
      color: #6d28d9;
    }

    .yk-sp-tier-pill.tier-pro {
      background: linear-gradient(135deg, #ecfdf5, #fef9c3);
      border: 1px solid #eab308;
      color: #854d0e;
    }

    .yk-sp-tier-pill.tier-plus {
      background: #eff6ff;
      border: 1px solid #93c5fd;
      color: #1d4ed8;
    }

    .yk-sp-tier-pill.tier-free {
      background: #f1f5f9;
      border: 1px solid #cbd5e1;
      color: #64748b;
    }

    .yk-sp-browser-session-box {
      display: flex;
      flex-direction: column;
      gap: 6px;
      padding: 8px;
      border-radius: 7px;
      background: #f0fdf4;
      border: 1px solid #a7f3d0;
    }

    .yk-sp-browser-session-title {
      font-size: 10.5px;
      font-weight: 700;
      color: #065f46;
      text-transform: uppercase;
      letter-spacing: 0.04em;
    }

    .yk-sp-browser-session-check-wrap {
      display: flex;
      flex-direction: column;
      gap: 2px;
    }

    .yk-sp-browser-session-actions {
      display: flex;
      align-items: center;
      gap: 6px;
    }

    .yk-sp-session-status-link {
      color: #2563eb;
      font-weight: 600;
      text-decoration: underline;
      margin-left: 4px;
    }

    .yk-sp-model-badge {
      display: inline-block;
      max-width: 195px;
      background: #f1f5f9;
      border: 1px solid #e2e8f0;
      color: #334155;
      font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
      font-size: 10.5px;
      font-weight: 600;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .yk-sp-reasoning-badge {
      background: #f5f3ff;
      border: 1px solid #ddd6fe;
      color: #6d28d9;
      font-size: 10px;
      font-weight: 700;
      text-transform: uppercase;
      flex-shrink: 0;
    }

    .yk-sp-provider-actions {
      display: flex;
      align-items: center;
      gap: 4px;
      flex-shrink: 0;
      white-space: nowrap;
    }

    .yk-sp-status-pill {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      height: 17px;
      padding: 0 5px;
      border-radius: 999px;
      font-size: 9px;
      font-weight: 800;
      letter-spacing: 0.03em;
      text-transform: uppercase;
      white-space: nowrap;
      font-variant-numeric: tabular-nums;
    }

    .yk-sp-status-pill.active {
      background: #2563eb;
      color: #ffffff;
    }

    .yk-sp-status-pill.ok {
      background: #ecfdf5;
      color: #059669;
      border: 1px solid #a7f3d0;
    }

    .yk-sp-status-pill.cooldown {
      background: #fffbeb;
      color: #b45309;
      border: 1px solid #fde68a;
    }

    .yk-sp-status-pill.invalid {
      background: #fef2f2;
      color: #dc2626;
      border: 1px solid #fecaca;
    }

    .yk-sp-status-pill.idle {
      background: #f1f5f9;
      color: #64748b;
      border: 1px solid #e2e8f0;
    }

    .yk-sp-status-pill.disabled {
      background: #e2e8f0;
      color: #475569;
      border: 1px solid #cbd5e1;
    }

    .yk-sp-use-btn {
      height: 20px;
      padding: 0 6px;
      border: 1px solid #bfdbfe;
      border-radius: 4px;
      background: #ffffff;
      color: #2563eb;
      font-size: 10px;
      font-weight: 700;
      cursor: pointer;
    }

    .yk-sp-use-btn:hover:not(:disabled) {
      background: #2563eb;
      color: #ffffff;
    }

    .yk-sp-use-btn:disabled {
      opacity: 0.45;
      border-color: #cbd5e1;
      color: #64748b;
      background: #f1f5f9;
      cursor: not-allowed;
    }

    .yk-sp-solo-btn {
      height: 20px;
      padding: 0 5px;
      border: 1px solid #fcd34d;
      border-radius: 4px;
      background: #fffbeb;
      color: #92400e;
      font-size: 9.5px;
      font-weight: 700;
      cursor: pointer;
      white-space: nowrap;
    }

    .yk-sp-solo-btn:hover:not(:disabled) {
      background: #f59e0b;
      border-color: #d97706;
      color: #ffffff;
    }

    .yk-sp-row-icon-btn {
      width: 21px;
      height: 21px;
      padding: 0;
      border: 1px solid transparent;
      border-radius: 4px;
      background: transparent;
      color: #64748b;
      font-size: 12px;
      line-height: 1;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
    }

    .yk-sp-row-icon-btn:hover {
      background: #e2e8f0;
      color: #0f172a;
    }

    .yk-sp-row-icon-btn.delete:hover {
      background: #fef2f2;
      color: #dc2626;
    }

    .yk-sp-last-error {
      padding: 2px 6px;
      border-radius: 4px;
      font-size: 10px;
      line-height: 1.25;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      color: #dc2626;
      background: #fef2f2;
      border: 1px solid #fecaca;
      min-width: 0;
    }

    .yk-sp-last-error.warn {
      color: #b45309;
      background: #fffbeb;
      border-color: #fde68a;
    }

    /* Add / Edit Provider Form */
    .yk-sp-form {
      display: flex;
      flex-direction: column;
      gap: 7px;
      padding: 9px;
      border-radius: 8px;
      background: #f8fafc;
      border: 1px solid #cbd5e1;
    }

    .yk-sp-form-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding-bottom: 5px;
      border-bottom: 1px solid #e2e8f0;
    }

    .yk-sp-form-title {
      font-size: 12px;
      font-weight: 700;
      color: #0f172a;
    }

    .yk-sp-form-row-2 {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 6px;
    }

    .yk-sp-form-row-2.align-end {
      align-items: end;
    }

    .yk-sp-field {
      display: flex;
      flex-direction: column;
      gap: 3px;
      min-width: 0;
    }

    .yk-sp-label-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      min-width: 0;
    }

    .yk-sp-key-actions {
      display: flex;
      align-items: center;
      gap: 6px;
      min-width: 0;
    }

    .yk-sp-key-hint {
      font-size: 9.5px;
      color: #64748b;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .yk-sp-key-link {
      font-size: 10.5px;
      font-weight: 600;
      color: #2563eb;
      text-decoration: none;
      white-space: nowrap;
      flex-shrink: 0;
    }

    .yk-sp-key-link:hover {
      text-decoration: underline;
    }

    .yk-sp-input-action {
      display: flex;
      align-items: center;
      gap: 5px;
    }

    .yk-sp-input-action input,
    .yk-sp-input-action select {
      flex: 1;
      min-width: 0;
    }

    .yk-sp-collapsed-url {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      padding: 4px 7px;
      border-radius: 5px;
      background: #ffffff;
      border: 1px solid #e2e8f0;
    }

    .yk-sp-mono-truncate {
      font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
      font-size: 10px;
      color: #64748b;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .yk-sp-mono-hint {
      font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
      font-size: 9.5px;
      color: #2563eb;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      max-width: 240px;
    }

    .yk-sp-checkbox-box {
      display: flex;
      align-items: center;
      gap: 6px;
      height: 29px;
      padding: 0 7px;
      border-radius: 6px;
      border: 1px solid #e2e8f0;
      background: #ffffff;
      font-size: 11px;
      font-weight: 600;
      color: #0f172a;
      cursor: pointer;
      user-select: none;
      white-space: nowrap;
    }

    .yk-sp-hint {
      margin: 0;
      font-size: 10.5px;
      color: #64748b;
    }

    .yk-sp-hint.error {
      color: #dc2626;
      font-weight: 600;
    }

    .yk-sp-hint.success {
      color: #059669;
      font-weight: 600;
    }

    .yk-sp-form-actions {
      display: flex;
      justify-content: flex-end;
      gap: 6px;
      padding-top: 2px;
    }

    /* Auto-Run Tab */
    .yk-sp-autorun-row {
      display: flex;
      align-items: center;
      gap: 6px;
    }

    .yk-sp-autorun-toggle-btn {
      height: 29px;
      padding: 0 11px;
      border: 1px solid #059669;
      border-radius: 7px;
      background: #059669;
      color: #ffffff;
      font-size: 11.5px;
      font-weight: 700;
      cursor: pointer;
      white-space: nowrap;
      flex-shrink: 0;
    }

    .yk-sp-autorun-toggle-btn:hover:not(:disabled) {
      background: #047857;
    }

    .yk-sp-autorun-toggle-btn.is-running {
      background: #dc2626;
      border-color: #dc2626;
    }

    .yk-sp-autorun-toggle-btn.is-running:hover:not(:disabled) {
      background: #b91c1c;
    }

    .yk-sp-autorun-badge {
      flex: 1;
      min-width: 0;
      height: 29px;
      padding: 0 8px;
      border-radius: 7px;
      border: 1px solid #e2e8f0;
      background: #f8fafc;
      color: #64748b;
      font-size: 10.5px;
      font-weight: 600;
      font-variant-numeric: tabular-nums;
      display: inline-flex;
      align-items: center;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .yk-sp-autorun-badge.running {
      background: #ecfdf5;
      border-color: #a7f3d0;
      color: #059669;
    }

    .yk-sp-autorun-badge.waiting {
      background: #fffbeb;
      border-color: #fde68a;
      color: #b45309;
    }

    .yk-sp-autorun-badge.finished {
      background: #eff6ff;
      border-color: #bfdbfe;
      color: #2563eb;
    }

    .yk-sp-autorun-badge.stopped {
      background: #fef2f2;
      border-color: #fecaca;
      color: #dc2626;
    }

    .yk-sp-autorun-badge.api-retry-wait {
      background: #fff7ed;
      border-color: #fdba74;
      color: #c2410c;
      font-weight: 700;
    }

    .yk-sp-autorun-badge.finished-with-errors {
      background: #fef2f2;
      border-color: #fecaca;
      color: #dc2626;
      font-weight: 700;
    }

    .yk-sp-grid-3 {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 6px;
      align-items: start;
    }

    .yk-sp-compact-field {
      flex: 1;
      min-width: 0;
      display: flex;
      flex-direction: column;
      gap: 2px;
    }

    .yk-sp-field-micro-hint {
      font-size: 9px;
      color: #64748b;
      line-height: 1.2;
    }

    .yk-sp-schedule-hint {
      margin: -1px 0 0;
      font-size: 10px;
      color: #64748b;
      font-variant-numeric: tabular-nums;
      word-break: break-word;
      padding: 4px 6px;
      border-radius: 5px;
      background: #f8fafc;
      border: 1px solid #e2e8f0;
    }

    .yk-sp-checks {
      display: flex;
      flex-direction: column;
      gap: 5px;
    }

    .yk-sp-check-label {
      display: flex;
      align-items: center;
      gap: 6px;
      font-size: 11px;
      font-weight: 500;
      color: #0f172a;
      cursor: pointer;
      user-select: none;
    }

    .yk-sp-memory-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      padding-top: 6px;
      border-top: 1px solid #e2e8f0;
    }

    .yk-sp-memory-text {
      flex: 1;
      min-width: 0;
      font-size: 10.5px;
      font-weight: 600;
      color: #475569;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .yk-sp-confirm-wrap {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      flex-shrink: 0;
    }

    .yk-sp-confirm-label {
      font-size: 10px;
      font-weight: 700;
      color: #dc2626;
    }

    /* Budget Tab */
    .yk-sp-balance-inline {
      font-size: 12px;
      font-weight: 700;
      font-variant-numeric: tabular-nums;
      color: #0f172a;
    }

    .yk-sp-balance-inline.low {
      color: #b45309;
    }

    .yk-sp-balance-inline.depleted {
      color: #dc2626;
    }

    .yk-sp-progress-track {
      width: 100%;
      height: 6px;
      border-radius: 999px;
      background: #e2e8f0;
      overflow: hidden;
    }

    .yk-sp-progress-fill {
      height: 100%;
      width: 0%;
      border-radius: 999px;
      background: #2563eb;
      transition: width 180ms ease, background-color 180ms ease;
    }

    .yk-sp-progress-fill.low {
      background: #d97706;
    }

    .yk-sp-progress-fill.depleted {
      background: #dc2626;
    }

    .yk-sp-stats-row {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 5px;
    }

    .yk-sp-stat-pill {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 5px 7px;
      border-radius: 6px;
      background: #f8fafc;
      border: 1px solid #e2e8f0;
    }

    .yk-sp-stat-label {
      font-size: 10px;
      color: #64748b;
    }

    .yk-sp-stat-value {
      font-size: 11px;
      font-weight: 700;
      font-variant-numeric: tabular-nums;
      color: #0f172a;
    }

    .yk-sp-budget-inputs {
      display: flex;
      align-items: flex-end;
      gap: 6px;
    }

    /* Logs Tab */
    .yk-sp-logs-console {
      max-height: 330px;
      min-height: 160px;
      overflow-y: auto;
      overscroll-behavior: contain;
      border-radius: 7px;
      background: #0f172a;
      border: 1px solid #1e293b;
      padding: 6px;
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 10.5px;
      line-height: 1.38;
      color: #e2e8f0;
      display: flex;
      flex-direction: column;
      gap: 3px;
    }

    .yk-sp-logs-empty {
      padding: 24px 8px;
      text-align: center;
      color: #64748b;
      font-size: 10.5px;
    }

    .yk-sp-log-entry {
      border-radius: 4px;
      padding: 3px 6px;
      border-left: 2px solid transparent;
      background: rgba(255, 255, 255, 0.02);
    }

    .yk-sp-log-entry.has-details {
      cursor: pointer;
    }

    .yk-sp-log-entry.has-details:hover {
      background: rgba(255, 255, 255, 0.07);
    }

    .yk-sp-log-entry.level-info {
      border-left-color: #60a5fa;
      color: #cbd5e1;
    }

    .yk-sp-log-entry.level-success {
      border-left-color: #34d399;
      color: #6ee7b7;
    }

    .yk-sp-log-entry.level-warn {
      border-left-color: #fbbf24;
      color: #fcd34d;
      background: rgba(251, 191, 36, 0.06);
    }

    .yk-sp-log-entry.level-error {
      border-left-color: #f87171;
      color: #fca5a5;
      background: rgba(248, 113, 113, 0.07);
    }

    .yk-sp-log-head {
      display: flex;
      align-items: flex-start;
      gap: 6px;
    }

    .yk-sp-log-time {
      color: #64748b;
      flex-shrink: 0;
      font-variant-numeric: tabular-nums;
    }

    .yk-sp-log-message {
      flex: 1;
      min-width: 0;
      word-break: break-word;
    }

    .yk-sp-log-caret {
      color: #94a3b8;
      flex-shrink: 0;
      font-size: 9px;
      margin-top: 2px;
    }

    .yk-sp-log-details {
      margin: 4px 0 0;
      padding: 5px 6px;
      border-radius: 4px;
      background: #020617;
      color: #94a3b8;
      font-size: 10px;
      white-space: pre-wrap;
      word-break: break-word;
      border: 1px solid #1e293b;
      font-family: inherit;
    }
  `;

  // ---------------------------------------------------------------------------
  // Widget State Updates
  // ---------------------------------------------------------------------------

  function hideToast() {
    if (toastHideTimer) {
      clearTimeout(toastHideTimer);
      toastHideTimer = null;
    }
    if (ui.toast) {
      ui.toast.classList.add('hidden');
      ui.toast.classList.remove('warning', 'info', 'success');
    }
    if (ui.toastActionBtn) {
      ui.toastActionBtn.classList.add('hidden');
    }
  }

  function showToast(message, variant = 'error', options = {}) {
    if (!ui.toast || !ui.toastMsg) return;
    if (toastHideTimer) {
      clearTimeout(toastHideTimer);
      toastHideTimer = null;
    }

    ui.toastMsg.textContent = String(message || 'An unexpected error occurred.');
    ui.toast.classList.remove('hidden', 'warning', 'info', 'success');
    if (variant === 'warning' || variant === 'info' || variant === 'success') {
      ui.toast.classList.add(variant);
    }

    if (ui.toastActionBtn) {
      ui.toastActionBtn.classList.toggle('hidden', !options.showLogAction);
    }

    const autoHideMs = Number(options.autoHideMs) || 0;
    if (autoHideMs > 0) {
      toastHideTimer = setTimeout(() => {
        toastHideTimer = null;
        hideToast();
      }, autoHideMs);
    }
  }

  function showErrorToast(message, showLogAction = true) {
    showToast(message || 'An unexpected error occurred.', 'error', { showLogAction });
  }

  function hideAlertBanner() {
    if (!ui.alertBanner) return;
    ui.alertBanner.classList.add('hidden');
    ui.alertBanner.classList.remove('warning');
  }

  function showAlertBanner({ headline = '', reasonLine = '', diagnostics = '', variant = 'error' } = {}) {
    if (!ui.alertBanner || !ui.alertHeadline || !ui.alertReason || !ui.alertDiag) return;

    ui.alertHeadline.textContent = String(headline || 'ВНИМАНИЕ: ОШИБКА ВЫПОЛНЕНИЯ ЗАДАНИЯ').toUpperCase();
    ui.alertReason.textContent = String(reasonLine || '').toUpperCase();
    ui.alertReason.classList.toggle('hidden', !reasonLine);

    const diagStr = String(diagnostics || '').trim();
    ui.alertDiag.textContent = diagStr;
    ui.alertDiag.classList.toggle('hidden', !diagStr);

    ui.alertBanner.classList.remove('hidden', 'warning');
    if (variant === 'warning') {
      ui.alertBanner.classList.add('warning');
    }
    if (ui.alertStopBtn) {
      ui.alertStopBtn.classList.toggle('hidden', !currentAutoRun.active);
    }
  }

  function formatSwitchReason(reason) {
    const raw = String(reason || '').trim();
    if (!raw) return 'error';
    const httpMatch = raw.match(/^HTTP\s+(\d{3})$/i);
    if (httpMatch) return httpMatch[1];
    return raw;
  }

  function showFailoverToast(switches) {
    if (!Array.isArray(switches) || switches.length === 0) return;
    const summaryParts = switches.map((sw) => {
      const fromName = stripModelSuffix(sw && sw.from ? sw.from : 'Provider');
      const toName = stripModelSuffix(sw && sw.to ? sw.to : 'next provider');
      const reason = formatSwitchReason(sw && sw.reason);
      return `${fromName} (${reason}) → switched to ${toName}`;
    });
    showToast(summaryParts.join(' · '), 'warning', { showLogAction: true });
  }

  function setLogIndicator(level = '') {
    logIndicatorLevel = level === 'error' || level === 'warn' ? level : '';
    if (!ui.logDot || !ui.logToggleBtn) return;

    ui.logDot.classList.remove('hidden', 'warn', 'error');
    if (logIndicatorLevel === 'error') {
      ui.logDot.classList.add('error');
      ui.logToggleBtn.title = 'Output Log & Info (last request had an error)';
    } else if (logIndicatorLevel === 'warn') {
      ui.logDot.classList.add('warn');
      ui.logToggleBtn.title = 'Output Log & Info (last request auto-switched provider)';
    } else {
      ui.logDot.classList.add('hidden');
      ui.logToggleBtn.title = 'Toggle Answer Note / Output Log';
    }
  }

  function syncDrawerToggleButtons() {
    if (ui.noteToggleBtn) {
      const noteActive = isCardOpen && activeCardTab === 'answer';
      ui.noteToggleBtn.classList.toggle('active', noteActive);
      ui.noteToggleBtn.setAttribute('aria-expanded', String(noteActive));
    }
    if (ui.logToggleBtn) {
      const logActive = isCardOpen && activeCardTab === 'log';
      ui.logToggleBtn.classList.toggle('active', logActive);
      ui.logToggleBtn.setAttribute('aria-expanded', String(logActive));
    }
  }

  function setCardOpen(open) {
    isCardOpen = Boolean(open);
    if (!ui.card) return;

    ui.card.classList.toggle('hidden', !isCardOpen);
    if (ui.detailsToggleBtn) {
      ui.detailsToggleBtn.setAttribute('aria-expanded', String(isCardOpen));
      ui.detailsToggleBtn.title = isCardOpen ? 'Hide answer note & log' : 'Show answer note & log';
      ui.detailsToggleBtn.textContent = '';
      ui.detailsToggleBtn.appendChild(createChevronIcon(isCardOpen));
    }
    syncDrawerToggleButtons();
    if (isCardOpen) {
      renderCardContent();
    }
  }

  function setCardTab(tab) {
    activeCardTab = tab === 'log' ? 'log' : 'answer';
    if (ui.tabAnswerBtn) {
      const isAnswer = activeCardTab === 'answer';
      ui.tabAnswerBtn.classList.toggle('active', isAnswer);
      ui.tabAnswerBtn.setAttribute('aria-selected', String(isAnswer));
    }
    if (ui.tabLogBtn) {
      const isLog = activeCardTab === 'log';
      ui.tabLogBtn.classList.toggle('active', isLog);
      ui.tabLogBtn.setAttribute('aria-selected', String(isLog));
    }
    syncDrawerToggleButtons();
    if (isCardOpen) {
      renderCardContent();
    }
  }

  function openCardOnTab(tab) {
    setCardTab(tab);
    setCardOpen(true);
  }

  function setStatusPill(text, variant = 'success', showDetailsToggle = false) {
    if (!ui.statusPill || !ui.statusText || !ui.detailsToggleBtn) return;
    ui.statusText.textContent = text;
    ui.statusPill.classList.remove('hidden', 'warning', 'info');
    if (variant === 'warning' || variant === 'info') {
      ui.statusPill.classList.add(variant);
    }
    ui.detailsToggleBtn.classList.toggle('hidden', !showDetailsToggle);
  }

  function hideStatusPill() {
    if (ui.statusPill) {
      ui.statusPill.classList.add('hidden');
    }
  }

  function setProcessingState(processing) {
    isProcessing = Boolean(processing);
    if (!ui.triggerBtn || !ui.iconWrap || !ui.btnLabel) return;

    ui.triggerBtn.disabled = isProcessing;
    ui.triggerBtn.setAttribute('aria-busy', String(isProcessing));
    ui.iconWrap.textContent = '';

    if (isProcessing) {
      const spinner = document.createElement('span');
      spinner.className = 'yk-spinner';
      spinner.setAttribute('aria-hidden', 'true');
      ui.iconWrap.appendChild(spinner);
      ui.btnLabel.textContent = 'Analyzing...';
    } else {
      ui.iconWrap.appendChild(createSparkleIcon());
      ui.btnLabel.textContent = 'Auto-Fill';
    }
  }

  function formatLogTimestamp(ts) {
    const num = Number(ts);
    if (!Number.isFinite(num) || num <= 0) return '';
    try {
      const d = new Date(num);
      const hh = String(d.getHours()).padStart(2, '0');
      const mm = String(d.getMinutes()).padStart(2, '0');
      const ss = String(d.getSeconds()).padStart(2, '0');
      return `${hh}:${mm}:${ss}`;
    } catch {
      return '';
    }
  }

  async function copyTextToClipboard(text) {
    const str = String(text || '');
    if (!str) return false;
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(str);
        return true;
      }
    } catch {
      // Fallback to execCommand below
    }
    try {
      const ta = document.createElement('textarea');
      ta.value = str;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.top = '-9999px';
      ta.style.left = '-9999px';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return Boolean(ok);
    } catch {
      return false;
    }
  }

  function formatAnswerActionText(ans) {
    if (!ans || typeof ans !== 'object') return '';
    const action = String(ans.action || '').toLowerCase();
    const val = ans.value !== null && ans.value !== undefined ? String(ans.value) : '';
    const optText = ans.optionText !== null && ans.optionText !== undefined ? String(ans.optionText) : '';
    if (action === 'fill') {
      return val !== '' ? val : '(empty)';
    }
    if (action === 'select') {
      if (optText && val && optText !== val) return `${optText} (${val})`;
      return optText || val || '(selected)';
    }
    if (action === 'check') {
      const stateLabel = ans.checked === false ? 'Uncheck' : 'Check';
      const detail = optText || val;
      return detail ? `${stateLabel}: ${detail}` : stateLabel;
    }
    if (action === 'click') {
      const stateLabel = ans.checked === false ? 'Deselect' : 'Click';
      const detail = optText || val;
      return detail ? `${stateLabel}: ${detail}` : stateLabel;
    }
    return optText || val || action || '(action)';
  }

  function buildCopyableNoteText(note) {
    if (!note) return '';
    const lines = [];
    const providerLabel = [note.providerName, note.model].filter(Boolean).join(' • ');
    if (providerLabel) {
      lines.push(`Provider: ${providerLabel}`);
    }
    if (note.ts) {
      lines.push(`Time: ${formatLogTimestamp(note.ts)}`);
    }
    if (note.imageStats && note.imageStats.total > 0) {
      lines.push(`Images: ${note.imageStats.attached}/${note.imageStats.total}`);
    }
    if (note.error) {
      lines.push('', `Error: ${note.error}`);
    }
    if (note.explanation && note.explanation.trim()) {
      lines.push('', note.explanation.trim());
    }
    if (Array.isArray(note.answers) && note.answers.length > 0) {
      lines.push('', 'Answers:');
      for (const ans of note.answers) {
        const fid = ans && ans.fieldId ? String(ans.fieldId) : 'field';
        lines.push(`- ${fid}: ${formatAnswerActionText(ans)}`);
      }
    }
    if (Array.isArray(note.dragActions) && note.dragActions.length > 0) {
      lines.push('', 'Drag & Drop:');
      for (const d of note.dragActions) {
        lines.push(`- ${d?.sourceId || '?'} -> ${d?.targetId || '?'}`);
      }
    }
    if (Array.isArray(note.reorderActions) && note.reorderActions.length > 0) {
      lines.push('', 'Order:');
      for (const r of note.reorderActions) {
        const items = Array.isArray(r?.orderedItemIds) ? r.orderedItemIds.join(' -> ') : '';
        lines.push(`- ${r?.containerFieldId || 'list'}: ${items}`);
      }
    }
    if (Array.isArray(note.failedFields) && note.failedFields.length > 0) {
      lines.push('', 'Failed Fields:');
      for (const f of note.failedFields) {
        lines.push(`- ${f?.fieldId || 'unknown'}: ${f?.reason || 'Failed to populate'}`);
      }
    }
    return lines.join('\n').trim();
  }

  function renderAnswerNoteBody(note) {
    if (!ui.cardBody || !ui.cardTitle) return;
    ui.cardBody.textContent = '';

    if (!note) {
      ui.cardTitle.textContent = 'Answer Note';
      const emptyNote = document.createElement('p');
      emptyNote.className = 'yk-empty-note';
      emptyNote.textContent = 'No Answer Note yet — run Auto-Fill on a task';
      ui.cardBody.appendChild(emptyNote);
      return;
    }

    const failedFields = Array.isArray(note.failedFields) ? note.failedFields : [];
    const failedFieldIdSet = new Set(
      failedFields.map((f) => (f && f.fieldId ? String(f.fieldId) : '')).filter(Boolean)
    );
    const explanation = typeof note.explanation === 'string' ? note.explanation.trim() : '';
    const answers = Array.isArray(note.answers) ? note.answers : [];
    const dragActions = Array.isArray(note.dragActions) ? note.dragActions : [];
    const reorderActions = Array.isArray(note.reorderActions) ? note.reorderActions : [];
    const imageStats = normalizeImageStats(note.imageStats);
    const routeMeta = note.routeMeta || null;
    const switches = Array.isArray(routeMeta?.switches) ? routeMeta.switches : [];
    const providerName = note.providerName || (routeMeta && routeMeta.activeName) || '';
    const modelName = note.model || (routeMeta && routeMeta.activeModel) || '';

    if (!note.ok) {
      ui.cardTitle.textContent = 'Answer Note (Failed)';
    } else if (note.totalCount !== null && note.filledCount !== null) {
      ui.cardTitle.textContent =
        failedFields.length > 0
          ? `Answer Note (${note.filledCount}/${note.totalCount} filled · ${failedFields.length} warning${failedFields.length === 1 ? '' : 's'})`
          : `Answer Note (${note.filledCount}/${note.totalCount} filled)`;
    } else {
      ui.cardTitle.textContent =
        failedFields.length > 0
          ? `Answer Note (${failedFields.length} warning${failedFields.length === 1 ? '' : 's'})`
          : 'Answer Note';
    }

    // 1. Compact header strip: Provider + Model, timestamp (HH:MM:SS), and image status pill
    const metaStrip = document.createElement('div');
    metaStrip.className = 'yk-note-meta-strip';

    const providerSpan = document.createElement('span');
    providerSpan.className = 'yk-note-provider';
    const providerText = [providerName, modelName].filter(Boolean).join(' • ');
    providerSpan.textContent = providerText || 'Unknown Provider';
    metaStrip.appendChild(providerSpan);

    const tsStr = formatLogTimestamp(note.ts);
    if (tsStr) {
      const timeSpan = document.createElement('span');
      timeSpan.className = 'yk-note-time';
      timeSpan.textContent = tsStr;
      metaStrip.appendChild(timeSpan);
    }

    if (imageStats.total > 0) {
      const imgPill = document.createElement('span');
      const allAttached = imageStats.failed === 0 && imageStats.attached === imageStats.total;
      const noneAttached = imageStats.attached === 0;
      imgPill.className = `yk-img-pill ${allAttached ? 'ok' : noneAttached ? 'err' : 'warn'}`;
      imgPill.textContent = `🖼 ${imageStats.attached}/${imageStats.total}`;
      imgPill.title = allAttached
        ? `Attached all ${imageStats.total} task image(s)`
        : imageStats.errors.length > 0
          ? `Failed image(s):\n${imageStats.errors.join('\n')}`
          : `Attached ${imageStats.attached}/${imageStats.total} task image(s)`;
      metaStrip.appendChild(imgPill);
    }

    ui.cardBody.appendChild(metaStrip);

    // Optional failover note
    if (switches.length > 0 && providerName) {
      const routeNote = document.createElement('div');
      routeNote.className = 'yk-route-note switched';
      const modelSuffix = modelName ? ` • ${modelName}` : '';
      routeNote.textContent = `Switched (${switches.length}×) → ${providerName}${modelSuffix}`;
      ui.cardBody.appendChild(routeNote);
    }

    // Error banner when last analysis failed
    if (!note.ok && note.error) {
      const errBox = document.createElement('div');
      errBox.className = 'yk-note-error-box';
      errBox.textContent = note.error;
      ui.cardBody.appendChild(errBox);
    }

    // 2. Explanation section with Copy Note button
    const expSection = document.createElement('div');
    const expHead = document.createElement('div');
    expHead.className = 'yk-section-head';

    const expLabel = document.createElement('div');
    expLabel.className = 'yk-section-label';
    expLabel.textContent = 'Explanation';

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'yk-copy-note-btn';
    copyBtn.textContent = 'Copy Note';
    copyBtn.addEventListener('click', async () => {
      const copied = await copyTextToClipboard(buildCopyableNoteText(note));
      if (copied) {
        copyBtn.textContent = 'Copied!';
        copyBtn.classList.add('copied');
        setTimeout(() => {
          copyBtn.textContent = 'Copy Note';
          copyBtn.classList.remove('copied');
        }, 1800);
      }
    });

    expHead.appendChild(expLabel);
    expHead.appendChild(copyBtn);
    expSection.appendChild(expHead);

    if (explanation) {
      const expBox = document.createElement('div');
      expBox.className = 'yk-explanation-box';
      const expText = document.createElement('p');
      expText.className = 'yk-explanation-text';
      expText.textContent = explanation;
      expBox.appendChild(expText);
      expSection.appendChild(expBox);
    } else {
      const emptyExp = document.createElement('p');
      emptyExp.className = 'yk-empty-note';
      emptyExp.textContent = note.ok
        ? 'No explanation was returned for this task.'
        : 'No explanation available because the last request failed.';
      expSection.appendChild(emptyExp);
    }
    ui.cardBody.appendChild(expSection);

    // 3. Chosen Answers (answers, dragActions, reorderActions)
    const hasActions = answers.length > 0 || dragActions.length > 0 || reorderActions.length > 0;
    if (hasActions) {
      const ansSection = document.createElement('div');
      const ansLabel = document.createElement('div');
      ansLabel.className = 'yk-section-label';
      ansLabel.textContent = 'Chosen Answers';
      ansSection.appendChild(ansLabel);

      const ansList = document.createElement('ul');
      ansList.className = 'yk-answers-list';

      for (const ans of answers) {
        const fid = ans && ans.fieldId ? String(ans.fieldId) : 'field';
        const li = document.createElement('li');
        li.className = failedFieldIdSet.has(fid) ? 'yk-answer-row failed' : 'yk-answer-row';

        const idSpan = document.createElement('span');
        idSpan.className = 'yk-answer-id';
        idSpan.textContent = fid;

        const valSpan = document.createElement('span');
        valSpan.className = 'yk-answer-val';
        valSpan.textContent = formatAnswerActionText(ans);

        li.appendChild(idSpan);
        li.appendChild(valSpan);
        ansList.appendChild(li);
      }

      for (const drag of dragActions) {
        const srcId = drag && drag.sourceId ? String(drag.sourceId) : '?';
        const tgtId = drag && drag.targetId ? String(drag.targetId) : '?';
        const isFailed = failedFieldIdSet.has(tgtId) || failedFieldIdSet.has(srcId);
        const li = document.createElement('li');
        li.className = isFailed ? 'yk-answer-row failed' : 'yk-answer-row';

        const idSpan = document.createElement('span');
        idSpan.className = 'yk-answer-id';
        idSpan.textContent = 'drag';

        const valSpan = document.createElement('span');
        valSpan.className = 'yk-answer-val';
        valSpan.textContent = `${srcId} → ${tgtId}`;

        li.appendChild(idSpan);
        li.appendChild(valSpan);
        ansList.appendChild(li);
      }

      for (const reord of reorderActions) {
        const cid = reord && reord.containerFieldId ? String(reord.containerFieldId) : 'list';
        const items = Array.isArray(reord?.orderedItemIds) ? reord.orderedItemIds.join(' → ') : '';
        const li = document.createElement('li');
        li.className = failedFieldIdSet.has(cid) ? 'yk-answer-row failed' : 'yk-answer-row';

        const idSpan = document.createElement('span');
        idSpan.className = 'yk-answer-id';
        idSpan.textContent = cid;

        const valSpan = document.createElement('span');
        valSpan.className = 'yk-answer-val';
        valSpan.textContent = items || '(empty order)';

        li.appendChild(idSpan);
        li.appendChild(valSpan);
        ansList.appendChild(li);
      }

      ansSection.appendChild(ansList);
      ui.cardBody.appendChild(ansSection);
    }

    // 4. Highlight failedFields in amber/red if any field failed to fill
    if (failedFields.length > 0) {
      const warnBox = document.createElement('div');
      warnBox.className = 'yk-warnings-box';

      const warnLabel = document.createElement('div');
      warnLabel.className = 'yk-section-label';
      warnLabel.textContent = 'Manual Review Needed (Failed Fields)';

      const warnList = document.createElement('ul');
      warnList.className = 'yk-warnings-list';

      for (const item of failedFields) {
        const li = document.createElement('li');
        const idSpan = document.createElement('span');
        idSpan.className = 'yk-field-id';
        idSpan.textContent = item && item.fieldId ? String(item.fieldId) : 'unknown';
        li.appendChild(idSpan);
        li.appendChild(document.createTextNode(`: ${item && item.reason ? String(item.reason) : 'Failed to populate'}`));
        warnList.appendChild(li);
      }

      warnBox.appendChild(warnLabel);
      warnBox.appendChild(warnList);
      ui.cardBody.appendChild(warnBox);
    }
  }

  function renderOutputLogBody(logs) {
    if (!ui.cardBody || !ui.cardTitle) return;
    ui.cardBody.textContent = '';

    const entries = Array.isArray(logs) ? logs.slice(0, MAX_VISIBLE_LOGS) : [];
    ui.cardTitle.textContent = `Output Log (${entries.length} recent)`;

    if (entries.length === 0) {
      const emptyNote = document.createElement('p');
      emptyNote.className = 'yk-empty-note';
      emptyNote.textContent = 'No diagnostic logs yet.';
      ui.cardBody.appendChild(emptyNote);
      return;
    }

    const list = document.createElement('div');
    list.className = 'yk-log-list';

    for (const entry of entries) {
      const rawLevel = entry && typeof entry.level === 'string' ? entry.level.toLowerCase() : 'info';
      const level =
        rawLevel === 'success' || rawLevel === 'warn' || rawLevel === 'error' ? rawLevel : 'info';

      const card = document.createElement('div');
      card.className = `yk-log-entry level-${level}`;

      const head = document.createElement('div');
      head.className = 'yk-log-head';

      const levelSpan = document.createElement('span');
      levelSpan.className = 'yk-log-level';
      levelSpan.textContent = level;

      const timeSpan = document.createElement('span');
      timeSpan.className = 'yk-log-time';
      timeSpan.textContent = formatLogTimestamp(entry && entry.ts);

      head.appendChild(levelSpan);
      head.appendChild(timeSpan);
      card.appendChild(head);

      const msgDiv = document.createElement('div');
      msgDiv.className = 'yk-log-msg';
      msgDiv.textContent = entry && entry.message ? String(entry.message) : '';
      card.appendChild(msgDiv);

      const details = entry && typeof entry.details === 'string' ? entry.details.trim() : '';
      if (details) {
        const detailsDiv = document.createElement('div');
        detailsDiv.className = 'yk-log-details';
        detailsDiv.textContent = details;
        card.appendChild(detailsDiv);
      }

      list.appendChild(card);
    }

    ui.cardBody.appendChild(list);
  }

  function renderCardContent() {
    if (activeCardTab === 'log') {
      renderOutputLogBody(currentLogs);
    } else {
      renderAnswerNoteBody(lastAnswerNote);
    }
  }

  function renderDetailsCard(note) {
    if (note) {
      lastAnswerNote = normalizeAnswerNote(note);
    }
    if (isCardOpen && activeCardTab === 'answer') {
      renderAnswerNoteBody(lastAnswerNote);
    }
  }

  // ---------------------------------------------------------------------------
  // On-Page Settings Panel (Providers, Auto-Run, Budget, Logs)
  // ---------------------------------------------------------------------------

  function parseDecimalInput(raw) {
    if (raw === null || raw === undefined || typeof raw === 'boolean') return null;
    const cleaned = String(raw).trim().replace(/\s+/g, '').replace(',', '.');
    if (!cleaned || !/^\d*(?:\.\d+)?$/.test(cleaned) || cleaned === '.') return null;
    const num = Number(cleaned);
    return Number.isFinite(num) && num >= 0 ? num : null;
  }

  function maskApiKeyLocal(apiKey) {
    const trimmed = typeof apiKey === 'string' ? apiKey.trim() : '';
    if (!trimmed) return '';
    if (trimmed.length <= 6) return '***';
    if (trimmed.length <= 8) return `${trimmed.slice(0, 2)}...${trimmed.slice(-2)}`;
    const prefixLen = trimmed.startsWith('sk-') ? 3 : 4;
    return `${trimmed.slice(0, prefixLen)}...${trimmed.slice(-3)}`;
  }

  function formatUsdFixed(value, decimals = 2) {
    const num = Number.isFinite(Number(value)) ? Number(value) : 0;
    const sign = num < 0 ? '-' : '';
    return `${sign}$${Math.abs(num).toFixed(decimals)}`;
  }

  function formatPriceInputLocal(val) {
    const num = Number(val);
    if (!Number.isFinite(num) || num < 0) return '0';
    return String(num);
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
            const entry = normalizeModelEntryLocal(item);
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

  function showSettingsStatus(message, tone = 'success', durationMs = 2200) {
    if (!ui.settingsStatusMsg) return;
    ui.settingsStatusMsg.textContent = String(message || '');
    ui.settingsStatusMsg.classList.remove('warn', 'error', 'visible');
    if (tone === 'warn' || tone === 'error') {
      ui.settingsStatusMsg.classList.add(tone);
    }
    ui.settingsStatusMsg.classList.add('visible');
    if (settingsStatusTimer) {
      clearTimeout(settingsStatusTimer);
    }
    settingsStatusTimer = setTimeout(() => {
      if (ui.settingsStatusMsg) {
        ui.settingsStatusMsg.classList.remove('visible');
      }
      settingsStatusTimer = null;
    }, durationMs);
  }

  function setSettingsHint(el, message = '', tone = '') {
    if (!el) return;
    el.classList.remove('yk-sp-hidden', 'error', 'success');
    if (!message) {
      el.textContent = '';
      el.classList.add('yk-sp-hidden');
      return;
    }
    el.textContent = String(message);
    if (tone === 'error' || tone === 'success') {
      el.classList.add(tone);
    }
  }

  function getOrderedProviderKeys() {
    const keys = [];
    for (const k of PROVIDER_ORDER) {
      if (Object.prototype.hasOwnProperty.call(providerPresets, k)) {
        keys.push(k);
      }
    }
    for (const k of Object.keys(providerPresets)) {
      if (!keys.includes(k)) keys.push(k);
    }
    return keys;
  }

  function getPreset(providerType) {
    if (providerPresets && Object.prototype.hasOwnProperty.call(providerPresets, providerType)) {
      return providerPresets[providerType];
    }
    if (providerPresets && Object.prototype.hasOwnProperty.call(providerPresets, 'custom')) {
      return providerPresets.custom;
    }
    return {
      name: 'Custom',
      baseUrl: '',
      defaultModel: '',
      presetModels: [],
      supportsReasoning: false,
      supportsVisionDefault: true,
      apiKeyUrl: '',
      apiKeyHint: '',
    };
  }

  async function ensureProviderPresetsLoaded() {
    if (presetsLoaded) return true;
    if (presetsLoadingPromise) return presetsLoadingPromise;

    presetsLoadingPromise = (async () => {
      try {
        const res = await sendRuntimeMessage({ type: 'GET_PROVIDER_PRESETS' });
        if (res && res.ok && res.presets && typeof res.presets === 'object') {
          providerPresets = res.presets;
          presetsLoaded = true;
          if (typeof res.fetchedModelsStorageKey === 'string' && res.fetchedModelsStorageKey.trim()) {
            const nextKey = res.fetchedModelsStorageKey.trim();
            if (nextKey !== fetchedModelsStorageKey) {
              fetchedModelsStorageKey = nextKey;
              try {
                if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
                  const stored = await chrome.storage.local.get([fetchedModelsStorageKey]);
                  fetchedModelsByProvider = normalizeFetchedModelsMap(stored ? stored[fetchedModelsStorageKey] : null);
                }
              } catch {
                // Ignore storage error
              }
            }
          }
          populateSettingsProviderTypeDropdown();
          return true;
        }
      } catch {
        // Ignore and allow retry later
      } finally {
        presetsLoadingPromise = null;
      }
      return false;
    })();

    return presetsLoadingPromise;
  }

  function isSettingsFocusedElement(el) {
    return Boolean(el && ui.shadow && ui.shadow.activeElement === el);
  }

  function clampSettingsPanelPosition() {
    if (!ui.settingsPanel || !settingsDraggedPosition) return;
    const rect = ui.settingsPanel.getBoundingClientRect();
    const width = rect.width || 440;
    const height = rect.height || 300;
    const maxLeft = Math.max(8, window.innerWidth - width - 8);
    const maxTop = Math.max(8, window.innerHeight - height - 8);
    const left = Math.min(maxLeft, Math.max(8, settingsDraggedPosition.left));
    const top = Math.min(maxTop, Math.max(8, settingsDraggedPosition.top));
    settingsDraggedPosition = { left, top };
    ui.settingsPanel.style.right = 'auto';
    ui.settingsPanel.style.bottom = 'auto';
    ui.settingsPanel.style.left = `${left}px`;
    ui.settingsPanel.style.top = `${top}px`;
  }

  function stopSettingsTicker() {
    if (settingsTickerTimer) {
      clearInterval(settingsTickerTimer);
      settingsTickerTimer = null;
    }
  }

  function hasSettingsActiveCountdown(now = Date.now()) {
    if (currentAutoRun.nextActionAt > now) return true;
    const profiles = Array.isArray(currentProfilesStore.profiles) ? currentProfilesStore.profiles : [];
    return profiles.some((p) => p && p.status === 'cooldown' && Number(p.cooldownUntil) > now);
  }

  function updateSettingsTicker() {
    if (!isSettingsOpen) {
      stopSettingsTicker();
      return;
    }
    const needsTick = hasSettingsActiveCountdown(Date.now());
    if (needsTick && !settingsTickerTimer) {
      settingsTickerTimer = setInterval(() => {
        if (!isSettingsOpen) {
          stopSettingsTicker();
          return;
        }
        const now = Date.now();
        let anyCooldownChanged = false;
        const profiles = Array.isArray(currentProfilesStore.profiles) ? currentProfilesStore.profiles : [];
        for (const p of profiles) {
          if (p && p.status === 'cooldown' && Number(p.cooldownUntil) <= now) {
            p.status = 'idle';
            p.cooldownUntil = 0;
            anyCooldownChanged = true;
          }
        }
        if (activeSettingsTab === 'autorun') {
          renderSettingsAutoRunStatusOnly(now);
        }
        if (activeSettingsTab === 'providers' || anyCooldownChanged) {
          renderSettingsHeaderActive(now);
          renderSettingsActiveStrip(now);
          renderSettingsProvidersList(now);
        }
        if (!hasSettingsActiveCountdown(now)) {
          stopSettingsTicker();
        }
      }, 500);
    } else if (!needsTick && settingsTickerTimer) {
      stopSettingsTicker();
    }
  }

  function setSettingsOpen(open) {
    isSettingsOpen = Boolean(open);
    if (!ui.settingsPanel) return;

    ui.settingsPanel.classList.toggle('hidden', !isSettingsOpen);
    if (ui.settingsToggleBtn) {
      ui.settingsToggleBtn.classList.toggle('active', isSettingsOpen);
      ui.settingsToggleBtn.setAttribute('aria-expanded', String(isSettingsOpen));
    }

    if (isSettingsOpen) {
      setSettingsTab(activeSettingsTab, false);
      syncSettingsPanelAll(true);
      clampSettingsPanelPosition();
      updateSettingsTicker();
      void ensureProviderPresetsLoaded().then((ok) => {
        if (ok && isSettingsOpen && ui.spProviderForm && !ui.spProviderForm.classList.contains('yk-sp-hidden')) {
          const curType = ui.spFormProviderType ? ui.spFormProviderType.value : 'gemini';
          updateSettingsApiKeyLink(curType);
          updateSettingsReasoningAvailability(curType);
          renderSettingsFormModelOptions(curType, {
            preferredValue: ui.spFormModelSelect ? ui.spFormModelSelect.value : '',
          });
        }
      });
    } else {
      stopSettingsTicker();
      settingsConfirmResetSolved = false;
      syncResetSolvedConfirmUI();
    }
  }

  function setSettingsTab(tab, persist = true) {
    const nextTab = VALID_SETTINGS_TABS.has(tab) ? tab : 'providers';
    activeSettingsTab = nextTab;

    if (ui.settingsTabBtns) {
      for (const [key, btn] of Object.entries(ui.settingsTabBtns)) {
        const isActive = key === nextTab;
        btn.classList.toggle('active', isActive);
        btn.setAttribute('aria-selected', String(isActive));
      }
    }
    if (ui.settingsTabPanes) {
      for (const [key, pane] of Object.entries(ui.settingsTabPanes)) {
        pane.classList.toggle('yk-sp-hidden', key !== nextTab);
      }
    }

    if (persist) {
      try {
        if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
          chrome.storage.local.set({ [SETTINGS_UI_STATE_STORAGE_KEY]: { activeTab: nextTab } }).catch(() => {});
        }
      } catch {
        // Ignore storage errors
      }
    }

    if (isSettingsOpen) {
      if (nextTab === 'providers') {
        renderSettingsActiveStrip();
        renderSettingsProvidersList();
      } else if (nextTab === 'autorun') {
        renderSettingsAutoRunInputs(true);
        renderSettingsAutoRunControls();
        renderSettingsSolvedMemorySummary();
      } else if (nextTab === 'budget') {
        renderSettingsBudget(true);
      } else if (nextTab === 'logs') {
        renderSettingsLogs();
      }
      updateSettingsTicker();
    }
  }

  function syncSettingsPanelAll(forceInputs = false) {
    renderSettingsHeaderActive();
    renderSettingsActiveStrip();
    renderSettingsProvidersList();
    renderSettingsAutoRunInputs(forceInputs);
    renderSettingsAutoRunControls();
    renderSettingsSolvedMemorySummary();
    renderSettingsBudget(forceInputs);
    renderSettingsLogs();
  }

  // ---- Providers Tab Rendering & Logic ----

  function renderSettingsHeaderActive(now = Date.now()) {
    if (!ui.settingsHeaderDot || !ui.settingsHeaderActive) return;
    const isLocked = currentProfilesStore.disableAutoSwitch === true;
    const active = getActiveProfile(currentProfilesStore);
    ui.settingsHeaderDot.className = 'yk-sp-dot';
    if (!active) {
      ui.settingsHeaderActive.textContent = '⚠ No Active API';
      ui.settingsHeaderActive.title =
        currentProfilesStore.profiles.length === 0
          ? 'No provider configured'
          : 'All providers are disabled';
      ui.settingsHeaderDot.classList.add('invalid');
      return;
    }
    const statusInfo = getProfileStatusInfo(active, true, now);
    ui.settingsHeaderDot.classList.add(statusInfo.key);
    const modelDisplay = getDisplayModelLabelLocal(active);
    const label = `${isLocked ? '🔒 ' : ''}${active.name || 'Provider'} • ${modelDisplay}`;
    ui.settingsHeaderActive.textContent = `${isLocked ? '🔒 ' : ''}${active.name || 'Provider'}`;
    ui.settingsHeaderActive.title = isLocked ? `${label} [LOCKED: no auto-switch]` : label;
  }

  function renderSettingsActiveStrip(now = Date.now()) {
    if (!ui.spActiveDot || !ui.spActiveLabel || !ui.spNextProviderBtn) return;
    const profiles = Array.isArray(currentProfilesStore.profiles) ? currentProfilesStore.profiles : [];
    const isLocked = currentProfilesStore.disableAutoSwitch === true;
    const active = getActiveProfile(currentProfilesStore);
    ui.spActiveDot.className = 'yk-sp-dot';

    if (ui.spLockAutoSwitchCb) {
      ui.spLockAutoSwitchCb.checked = isLocked;
    }
    if (ui.spLockAutoSwitchPill) {
      ui.spLockAutoSwitchPill.classList.toggle('is-locked', isLocked);
    }
    if (ui.spEnableAllBtn) {
      const anyDisabled = profiles.some((p) => p && p.enabled === false);
      ui.spEnableAllBtn.disabled = !anyDisabled;
    }

    if (!active) {
      ui.spActiveLabel.textContent =
        profiles.length === 0 ? 'None configured' : '⚠ No Active API (all disabled)';
      ui.spActiveLabel.title =
        profiles.length === 0
          ? 'Add a provider profile below to start'
          : 'Enable at least one provider below';
      ui.spActiveDot.classList.add(profiles.length === 0 ? 'idle' : 'invalid');
      ui.spNextProviderBtn.disabled = true;
      return;
    }

    const modelDisplay = getDisplayModelLabelLocal(active);
    const label = `${isLocked ? '🔒 ' : ''}${active.name || 'Provider'} • ${modelDisplay}`;
    ui.spActiveLabel.textContent = label;
    const tierSuffix =
      isGeminiWebProfile(active) && active.accountTier
        ? ` [${String(active.accountTier).toUpperCase()}]`
        : '';
    const credHint = isGeminiWebProfile(active)
      ? ` (${formatBrowserSessionLabel(active)}${tierSuffix})`
      : active.apiKey
        ? ` (${maskApiKeyLocal(active.apiKey)})`
        : ' (No API key)';
    ui.spActiveLabel.title = `${label}${credHint}${isLocked ? ' [LOCKED: no auto-switch]' : ''}`;

    const statusInfo = getProfileStatusInfo(active, true, now);
    ui.spActiveDot.classList.add(statusInfo.key);

    const enabledCount = profiles.filter((p) => p && p.enabled !== false).length;
    ui.spNextProviderBtn.disabled = enabledCount <= 1;
  }

  function renderSettingsProvidersList(now = Date.now()) {
    if (!ui.spProvidersList || !ui.spProvidersEmptyState || !ui.spProvidersCountBadge) return;
    const profiles = Array.isArray(currentProfilesStore.profiles) ? currentProfilesStore.profiles : [];
    const activeProfileId = currentProfilesStore.activeProfileId || '';
    const readyCount = profiles.filter((p) => isProfileConfigured(p)).length;
    ui.spProvidersCountBadge.textContent = profiles.length > 0 ? `${readyCount}/${profiles.length}` : '0';

    ui.spProvidersList.textContent = '';

    if (profiles.length === 0) {
      ui.spProvidersEmptyState.classList.remove('yk-sp-hidden');
      return;
    }
    ui.spProvidersEmptyState.classList.add('yk-sp-hidden');

    profiles.forEach((profile, index) => {
      if (!profile) return;
      const isEnabled = profile.enabled !== false;
      const isActive = isEnabled && profile.id === activeProfileId;
      const statusInfo = getProfileStatusInfo(profile, isActive, now);

      const row = document.createElement('div');
      row.className = 'yk-sp-provider-row';
      row.setAttribute('role', 'listitem');
      if (isActive) row.classList.add('is-active');
      if (!isEnabled) row.classList.add('is-disabled');

      // Left controls column (enable toggle + up/down arrows)
      const controls = document.createElement('div');
      controls.className = 'yk-sp-provider-controls';

      // ON/OFF toggle switch
      const toggleBtn = document.createElement('button');
      toggleBtn.type = 'button';
      toggleBtn.className = `yk-sp-switch ${isEnabled ? 'is-on' : 'is-off'}`;
      toggleBtn.setAttribute('role', 'switch');
      toggleBtn.setAttribute('aria-checked', String(isEnabled));
      toggleBtn.setAttribute('aria-label', `${isEnabled ? 'Disable' : 'Enable'} ${profile.name || 'provider'}`);
      toggleBtn.title = isEnabled
        ? 'ON — click to hard-disable (never used automatically)'
        : 'OFF — disabled (click to enable)';
      toggleBtn.addEventListener('click', async () => {
        const nextEnabled = !isEnabled;
        toggleBtn.disabled = true;
        try {
          const res = await sendRuntimeMessage({
            type: 'SET_PROFILE_ENABLED',
            profileId: profile.id,
            enabled: nextEnabled,
          });
          if (res && res.ok) {
            showSettingsStatus(
              nextEnabled ? `${profile.name} ON` : `${profile.name} OFF (hard-disabled)`
            );
          } else {
            showSettingsStatus(res?.error || 'Update failed', 'error');
          }
        } catch (err) {
          showSettingsStatus(err?.message || 'Update failed', 'error');
        } finally {
          toggleBtn.disabled = false;
        }
      });
      controls.appendChild(toggleBtn);

      // Priority ▲ / ▼
      const prioWrap = document.createElement('div');
      prioWrap.className = 'yk-sp-prio-controls';

      const upBtn = document.createElement('button');
      upBtn.type = 'button';
      upBtn.className = 'yk-sp-prio-btn';
      upBtn.textContent = '▲';
      upBtn.title = 'Move up (higher priority)';
      upBtn.disabled = index === 0;
      upBtn.addEventListener('click', () => moveSettingsProfile(profile.id, 'up'));

      const downBtn = document.createElement('button');
      downBtn.type = 'button';
      downBtn.className = 'yk-sp-prio-btn';
      downBtn.textContent = '▼';
      downBtn.title = 'Move down (lower priority)';
      downBtn.disabled = index === profiles.length - 1;
      downBtn.addEventListener('click', () => moveSettingsProfile(profile.id, 'down'));

      prioWrap.appendChild(upBtn);
      prioWrap.appendChild(downBtn);
      controls.appendChild(prioWrap);
      row.appendChild(controls);

      // Main body wrapper (2 clean rows + optional error line)
      const body = document.createElement('div');
      body.className = 'yk-sp-provider-body';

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
      lineTop.className = 'yk-sp-line-top';

      const nameEl = document.createElement('span');
      nameEl.className = 'yk-sp-provider-name';
      nameEl.textContent = displayTitle;
      nameEl.title =
        rawName && accountEmail && !titleHasEmail ? `${rawName} (${accountEmail})` : displayTitle;
      lineTop.appendChild(nameEl);

      // Right actions
      const actions = document.createElement('div');
      actions.className = 'yk-sp-provider-actions';

      const statusPill = document.createElement('span');
      statusPill.className = `yk-sp-status-pill ${statusInfo.key}`;
      statusPill.textContent = statusInfo.label;
      actions.appendChild(statusPill);

      if (!isActive) {
        const useBtn = document.createElement('button');
        useBtn.type = 'button';
        useBtn.className = 'yk-sp-use-btn';
        useBtn.textContent = 'Use';
        useBtn.disabled = !isEnabled;
        useBtn.title = isEnabled
          ? `Force-switch to ${profile.name}`
          : 'Disabled — turn ON first to use';
        useBtn.addEventListener('click', async () => {
          if (!isEnabled) return;
          try {
            const res = await sendRuntimeMessage({
              type: 'SET_ACTIVE_PROFILE',
              profileId: profile.id,
            });
            if (res && res.ok) {
              showSettingsStatus(`Active: ${profile.name}`);
            } else {
              showSettingsStatus(res?.error || 'Switch failed', 'error');
            }
          } catch (err) {
            showSettingsStatus(err?.message || 'Switch failed', 'error');
          }
        });
        actions.appendChild(useBtn);
      }

      const soloBtn = document.createElement('button');
      soloBtn.type = 'button';
      soloBtn.className = 'yk-sp-solo-btn';
      soloBtn.textContent = 'Solo';
      soloBtn.title = 'Disable all other APIs and test only this one';
      soloBtn.addEventListener('click', async () => {
        soloBtn.disabled = true;
        try {
          const res = await sendRuntimeMessage({
            type: 'SOLO_PROFILE',
            profileId: profile.id,
          });
          if (res && res.ok) {
            showSettingsStatus(`Solo: only ${profile.name} ON`);
          } else {
            showSettingsStatus(res?.error || 'Solo failed', 'error');
          }
        } catch (err) {
          showSettingsStatus(err?.message || 'Solo failed', 'error');
        } finally {
          soloBtn.disabled = false;
        }
      });
      actions.appendChild(soloBtn);

      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'yk-sp-row-icon-btn';
      editBtn.textContent = 'Edit';
      editBtn.style.width = 'auto';
      editBtn.style.padding = '0 5px';
      editBtn.style.fontSize = '10px';
      editBtn.style.fontWeight = '600';
      editBtn.title = `Edit ${profile.name}`;
      editBtn.addEventListener('click', () => openSettingsProviderForm(profile));
      actions.appendChild(editBtn);

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'yk-sp-row-icon-btn delete';
      delBtn.textContent = '×';
      delBtn.title = `Delete ${profile.name}`;
      delBtn.setAttribute('aria-label', `Delete ${profile.name}`);
      delBtn.addEventListener('click', () => deleteSettingsProfile(profile));
      actions.appendChild(delBtn);

      lineTop.appendChild(actions);

      // Row 2: Badges / Metadata Row (wraps cleanly)
      const lineBottom = document.createElement('div');
      lineBottom.className = 'yk-sp-line-bottom';

      const modelBadge = document.createElement('span');
      modelBadge.className = 'yk-sp-model-badge';
      const modelDisplay = getDisplayModelLabelLocal(profile);
      modelBadge.textContent = modelDisplay;
      modelBadge.title =
        profile.model && modelDisplay !== profile.model
          ? `${modelDisplay} (${profile.model})`
          : profile.model || '';
      lineBottom.appendChild(modelBadge);

      if (profile.reasoningLevel && profile.reasoningLevel !== 'default') {
        const rBadge = document.createElement('span');
        rBadge.className = 'yk-sp-reasoning-badge';
        rBadge.textContent = String(profile.reasoningLevel);
        rBadge.title = `Reasoning level: ${profile.reasoningLevel}`;
        lineBottom.appendChild(rBadge);
      }

      if (isGeminiWeb) {
        const tierMeta = getTierBadgeMetaLocal(profile.accountTier);
        if (tierMeta) {
          const tierPill = document.createElement('span');
          tierPill.className = `yk-sp-tier-pill ${tierMeta.className}`;
          tierPill.textContent = tierMeta.upper;
          tierPill.title = `Gemini subscription tier: ${tierMeta.tier}`;
          lineBottom.appendChild(tierPill);
        }

        const fullSessionLabel = formatBrowserSessionLabel(profile);
        if (accountEmail && !titleHasEmail) {
          const emailPill = document.createElement('span');
          emailPill.className = 'yk-sp-session-pill email-pill';
          emailPill.textContent = accountEmail;
          emailPill.title = `${accountEmail} — Uses your logged-in Google Gemini browser session (no API key needed)`;
          lineBottom.appendChild(emailPill);
        }

        const idx = normalizeAccountIndexLocal(profile?.accountIndex);
        const shortSessionLabel = profile?.autoDeleteChat !== false ? `/u/${idx} · Temp` : `/u/${idx}`;
        const sessionPill = document.createElement('span');
        sessionPill.className = 'yk-sp-session-pill';
        sessionPill.textContent = shortSessionLabel;
        sessionPill.title = `${fullSessionLabel} — Uses your logged-in Google Gemini browser session (no API key needed)`;
        lineBottom.appendChild(sessionPill);
      } else {
        const keyEl = document.createElement('span');
        const masked = maskApiKeyLocal(profile.apiKey);
        keyEl.className = masked ? 'yk-sp-masked-key' : 'yk-sp-masked-key missing';
        keyEl.textContent = masked || 'No key';
        lineBottom.appendChild(keyEl);

        const preset = profile.providerType ? getPreset(profile.providerType) : null;
        const presetName = (preset && preset.name) || profile.providerType || '';
        if (presetName) {
          const typePill = document.createElement('span');
          typePill.className = 'yk-sp-provider-type-pill';
          typePill.textContent = presetName;
          typePill.title = `Provider type: ${presetName}`;
          lineBottom.appendChild(typePill);
        }
      }

      if (profile.supportsVision !== false) {
        const visionEl = document.createElement('span');
        visionEl.className = 'yk-sp-vision-icon';
        visionEl.textContent = '👁';
        visionEl.title = 'Supports Images / Vision';
        lineBottom.appendChild(visionEl);
      }

      body.appendChild(lineTop);
      body.appendChild(lineBottom);

      if (profile.lastError && String(profile.lastError).trim()) {
        const errLine = document.createElement('div');
        errLine.className = 'yk-sp-last-error';
        if (statusInfo.key === 'cooldown') errLine.classList.add('warn');
        const errText = String(profile.lastError).trim();
        errLine.textContent = errText;
        errLine.title = errText;
        body.appendChild(errLine);
      }

      row.appendChild(body);
      ui.spProvidersList.appendChild(row);
    });
  }

  async function moveSettingsProfile(profileId, direction) {
    try {
      const res = await sendRuntimeMessage({
        type: 'MOVE_PROFILE',
        profileId,
        direction,
      });
      if (res && res.ok) {
        showSettingsStatus('Priority updated');
      } else {
        showSettingsStatus(res?.error || 'Move failed', 'error');
      }
    } catch (err) {
      showSettingsStatus(err?.message || 'Move failed', 'error');
    }
  }

  async function deleteSettingsProfile(profile) {
    try {
      const res = await sendRuntimeMessage({
        type: 'DELETE_PROFILE',
        profileId: profile.id,
      });
      if (res && res.ok) {
        showSettingsStatus(`Deleted ${profile.name || 'provider'}`);
      } else {
        showSettingsStatus(res?.error || 'Delete failed', 'error');
      }
    } catch (err) {
      showSettingsStatus(err?.message || 'Delete failed', 'error');
    }
  }

  function populateSettingsProviderTypeDropdown() {
    if (!ui.spFormProviderType) return;
    const prev = ui.spFormProviderType.value;
    ui.spFormProviderType.textContent = '';
    const keys = getOrderedProviderKeys();
    if (keys.length === 0) {
      const opt = document.createElement('option');
      opt.value = 'gemini';
      opt.textContent = 'Google Gemini';
      ui.spFormProviderType.appendChild(opt);
      return;
    }
    for (const key of keys) {
      const preset = getPreset(key);
      const opt = document.createElement('option');
      opt.value = key;
      opt.textContent = preset.name || key;
      ui.spFormProviderType.appendChild(opt);
    }
    if (prev && keys.includes(prev)) {
      ui.spFormProviderType.value = prev;
    }
  }

  function getCombinedSettingsModelEntries(providerType, accountIndex = null) {
    if (isGeminiWebProviderType(providerType)) {
      const idx =
        accountIndex !== null && accountIndex !== undefined
          ? normalizeAccountIndexLocal(accountIndex)
          : normalizeAccountIndexLocal(ui.spFormAccountIndex?.value);
      const cacheKey = getFetchedModelsCacheKeyLocal('gemini_web', idx);
      const cached = Array.isArray(fetchedModelsByProvider[cacheKey])
        ? fetchedModelsByProvider[cacheKey]
        : [];
      const merged = [];
      const seen = new Set();
      const pushEntry = (raw) => {
        const entry = normalizeModelEntryLocal(raw);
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

    const preset = getPreset(providerType);
    const presetModels = Array.isArray(preset.presetModels) ? preset.presetModels : [];
    const fetched = Array.isArray(fetchedModelsByProvider[providerType])
      ? fetchedModelsByProvider[providerType]
      : [];
    const merged = [];
    const seen = new Set();
    for (const m of [...presetModels, ...fetched]) {
      const entry = normalizeModelEntryLocal(m);
      if (entry && !seen.has(entry.id)) {
        seen.add(entry.id);
        merged.push(entry);
      }
    }
    return merged;
  }

  function getEffectiveSettingsFormModelSelection() {
    const customTyped = ui.spFormCustomModelInput ? ui.spFormCustomModelInput.value.trim() : '';
    const dropdownVal = ui.spFormModelSelect ? ui.spFormModelSelect.value.trim() : '';
    const providerType = ui.spFormProviderType ? ui.spFormProviderType.value : 'gemini';
    const allEntries = getCombinedSettingsModelEntries(providerType);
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
              : settingsFormModelLabel && editingProfileId
                ? settingsFormModelLabel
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

  function getEffectiveSettingsFormModelId() {
    return getEffectiveSettingsFormModelSelection().id;
  }

  function updateSettingsSelectedModelPreview() {
    if (!ui.spFormSelectedModelPreview) return;
    const { id, name, label } = getEffectiveSettingsFormModelSelection();
    const display = name || label || id;
    ui.spFormSelectedModelPreview.textContent = display ? `Using: ${display}` : '';
    ui.spFormSelectedModelPreview.title =
      id && (label || display) !== id ? `${label || display} (${id})` : display;
  }

  function renderSettingsFormModelOptions(
    providerType,
    { filter = '', preferredValue = '', accountIndex = null } = {}
  ) {
    if (!ui.spFormModelSelect) return;
    const allEntries = getCombinedSettingsModelEntries(providerType, accountIndex);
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

    const previous = preferredValue || ui.spFormModelSelect.value;
    ui.spFormModelSelect.textContent = '';

    if (filtered.length === 0) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent =
        allEntries.length === 0 ? '— Enter custom model ID below —' : '— No matching models —';
      ui.spFormModelSelect.appendChild(opt);
    } else {
      for (const entry of filtered) {
        const opt = document.createElement('option');
        opt.value = entry.id;
        opt.textContent = entry.label;
        ui.spFormModelSelect.appendChild(opt);
      }
    }

    if (previous && filtered.some((e) => e.id === previous)) {
      ui.spFormModelSelect.value = previous;
    } else if (filtered.length > 0) {
      ui.spFormModelSelect.value = filtered[0].id;
    }

    updateSettingsSelectedModelPreview();
  }

  function requiresEditableBaseUrl(providerType) {
    return providerType === 'custom' || providerType === 'anthropic';
  }

  function updateSettingsBaseUrlVisibility(providerType) {
    if (!ui.spFormBaseUrlInputWrap || !ui.spFormBaseUrlCollapsedHint || !ui.spToggleBaseUrlBtn || !ui.spFormBaseUrlPreview) return;
    const alwaysShow = requiresEditableBaseUrl(providerType);
    const showInput = alwaysShow || settingsFormBaseUrlExpanded;
    ui.spFormBaseUrlInputWrap.classList.toggle('yk-sp-hidden', !showInput);
    ui.spFormBaseUrlCollapsedHint.classList.toggle('yk-sp-hidden', showInput);
    ui.spToggleBaseUrlBtn.classList.toggle('yk-sp-hidden', alwaysShow || !settingsFormBaseUrlExpanded);
    const preset = getPreset(providerType);
    ui.spFormBaseUrlPreview.textContent = (ui.spFormBaseUrl && ui.spFormBaseUrl.value.trim()) || preset.baseUrl || '';
  }

  function updateSettingsReasoningAvailability(providerType) {
    if (!ui.spFormReasoningLevel) return;
    const preset = getPreset(providerType);
    const isGeminiWeb = isGeminiWebProviderType(providerType);
    const supported = Boolean(preset.supportsReasoning) && !isGeminiWeb;
    const defaultOpt = ui.spFormReasoningLevel.querySelector('option[value="default"]');
    if (defaultOpt) {
      defaultOpt.textContent = isGeminiWeb
        ? 'Через выбор модели (Fast / Thinking / Pro)'
        : 'Default (off)';
    }
    ui.spFormReasoningLevel.disabled = !supported;
    if (!supported) {
      ui.spFormReasoningLevel.value = 'default';
      ui.spFormReasoningLevel.title = isGeminiWeb
        ? 'На Gemini Web уровень рассуждения выбирается моделью (Fast / Thinking / Pro).'
        : `${preset.name || providerType} does not use reasoning effort parameters.`;
    } else {
      ui.spFormReasoningLevel.title = 'Optional reasoning/thinking effort level.';
    }
  }

  function updateSettingsApiKeyLink(providerType) {
    const preset = getPreset(providerType);
    const url = typeof preset.apiKeyUrl === 'string' ? preset.apiKeyUrl.trim() : '';
    const hint = typeof preset.apiKeyHint === 'string' ? preset.apiKeyHint.trim() : '';

    if (ui.spProviderKeyHint) {
      ui.spProviderKeyHint.textContent = hint;
      ui.spProviderKeyHint.classList.toggle('yk-sp-hidden', !hint);
    }
    if (ui.spProviderKeyLink) {
      if (url && /^https?:\/\//i.test(url)) {
        ui.spProviderKeyLink.href = url;
        ui.spProviderKeyLink.title = `Open ${preset.name || providerType} API keys page`;
        ui.spProviderKeyLink.classList.remove('yk-sp-hidden');
      } else {
        ui.spProviderKeyLink.removeAttribute('href');
        ui.spProviderKeyLink.title = '';
        ui.spProviderKeyLink.classList.add('yk-sp-hidden');
      }
    }
  }

  function renderSettingsSessionTestStatus(message = '', tone = '', includeOpenLink = false) {
    const el = ui.spGeminiSessionStatus;
    if (!el) return;
    el.textContent = '';
    el.classList.remove('yk-sp-hidden', 'error', 'success');
    if (!message) {
      el.classList.add('yk-sp-hidden');
      return;
    }
    el.appendChild(document.createTextNode(String(message)));
    if (includeOpenLink) {
      const link = document.createElement('a');
      link.href = 'https://gemini.google.com/app';
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.className = 'yk-sp-session-status-link';
      link.textContent = 'Open Gemini ↗';
      el.appendChild(link);
    }
    if (tone === 'error' || tone === 'success') {
      el.classList.add(tone);
    }
  }

  function updateSettingsProviderFormMode(providerType) {
    const isGeminiWeb = isGeminiWebProviderType(providerType);
    if (ui.spFormApiKeySection) {
      ui.spFormApiKeySection.classList.toggle('yk-sp-hidden', isGeminiWeb);
    }
    if (ui.spFormBaseUrlSection) {
      ui.spFormBaseUrlSection.classList.toggle('yk-sp-hidden', isGeminiWeb);
    }
    if (ui.spFormBrowserSessionSection) {
      ui.spFormBrowserSessionSection.classList.toggle('yk-sp-hidden', !isGeminiWeb);
    }
    if (ui.spFormReasoningField) {
      ui.spFormReasoningField.classList.toggle('yk-sp-hidden', isGeminiWeb);
    }
    if (ui.spFormReasoningVisionRow) {
      ui.spFormReasoningVisionRow.style.gridTemplateColumns = isGeminiWeb ? '1fr' : '';
    }
    if (ui.spFormPricingRow) {
      ui.spFormPricingRow.classList.toggle('yk-sp-hidden', isGeminiWeb);
    }
    if (ui.spFormGeminiWebReasoningHint) {
      ui.spFormGeminiWebReasoningHint.classList.toggle('yk-sp-hidden', !isGeminiWeb);
    }
    if (ui.spFormFetchModelsBtn) {
      ui.spFormFetchModelsBtn.classList.remove('yk-sp-hidden');
      ui.spFormFetchModelsBtn.title = isGeminiWeb
        ? 'Загрузить доступные модели из вашего аккаунта gemini.google.com'
        : 'Fetch available models from this provider API';
    }
    if (!isGeminiWeb) {
      renderSettingsSessionTestStatus('');
      setSettingsHint(ui.spGeminiAccountScanStatus, '');
    }
  }

  function isDefaultOrAutoSettingsGeminiName(nameVal) {
    const trimmed = String(nameVal || '').trim();
    if (!trimmed) return true;
    const preset = getPreset('gemini_web');
    const presetName = preset && preset.name ? preset.name : 'Gemini Web (Browser Session)';
    if (
      trimmed === presetName ||
      trimmed === 'Gemini Web (Browser Session)' ||
      trimmed === 'Gemini Web'
    ) {
      return true;
    }
    if (settingsLastAutoSuggestedGeminiName && trimmed === settingsLastAutoSuggestedGeminiName) {
      return true;
    }
    return /^Gemini Web \([^)]+\)$/.test(trimmed);
  }

  function maybeAutoSuggestSettingsGeminiName(email) {
    const cleanEmail = typeof email === 'string' ? email.trim() : '';
    if (!cleanEmail || !cleanEmail.includes('@') || !ui.spFormProviderName) return;
    if (isDefaultOrAutoSettingsGeminiName(ui.spFormProviderName.value)) {
      const suggested = `Gemini Web (${cleanEmail})`;
      ui.spFormProviderName.value = suggested;
      settingsLastAutoSuggestedGeminiName = suggested;
    }
  }

  function applySettingsAccountOptionTierStyle(opt, rawTier) {
    const tierMeta = getTierBadgeMetaLocal(rawTier);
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

  function renderSettingsGeminiAccountDropdown(selectedIndex) {
    const select = ui.spFormAccountSelect;
    if (!select) return;
    const idx = normalizeAccountIndexLocal(selectedIndex);
    select.textContent = '';

    if (settingsScannedGeminiAccounts.length === 0) {
      const opt = document.createElement('option');
      if (settingsFormAccountEmail) {
        const tierMeta = getTierBadgeMetaLocal(settingsFormAccountTier);
        const tierTag = tierMeta ? ` [${tierMeta.upper}]` : '';
        opt.value = String(idx);
        opt.textContent = `/u/${idx} — ${settingsFormAccountEmail}${tierTag}`;
        applySettingsAccountOptionTierStyle(opt, settingsFormAccountTier);
      } else {
        opt.value = '';
        opt.textContent = '— Нажмите «Найти аккаунты» —';
      }
      select.appendChild(opt);
      return;
    }

    let matched = false;
    for (const acc of settingsScannedGeminiAccounts) {
      const opt = document.createElement('option');
      opt.value = String(acc.accountIndex);
      const tierMeta = getTierBadgeMetaLocal(acc.planTier);
      const tierTag = tierMeta ? ` [${tierMeta.upper}]` : '';
      opt.textContent = `/u/${acc.accountIndex} — ${acc.email}${tierTag}`;
      applySettingsAccountOptionTierStyle(opt, acc.planTier);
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

  async function cacheSettingsGeminiWebModelsForAccount(accountIndex, models) {
    if (!Array.isArray(models) || models.length === 0) return;
    const cacheKey = getFetchedModelsCacheKeyLocal('gemini_web', accountIndex);
    const normalized = [];
    const seen = new Set();
    for (const item of models) {
      const entry = normalizeModelEntryLocal(item);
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
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
      await chrome.storage.local.set({ [fetchedModelsStorageKey]: fetchedModelsByProvider });
    }
  }

  async function handleSettingsScanGeminiAccounts() {
    if (settingsIsScanningGeminiAccounts) return;
    settingsIsScanningGeminiAccounts = true;
    settingsGeminiAccountsScannedInForm = true;

    const btn = ui.spScanGeminiAccountsBtn;
    const prevLabel = btn ? btn.textContent : 'Найти аккаунты';
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Поиск…';
    }
    setSettingsHint(ui.spGeminiAccountScanStatus, 'Поиск аккаунтов...');

    try {
      const res = await sendRuntimeMessage({ type: 'LIST_GEMINI_WEB_ACCOUNTS' });
      if (res && res.ok) {
        settingsScannedGeminiAccounts = Array.isArray(res.accounts) ? res.accounts : [];
        let anyCached = false;
        const nextMap = { ...fetchedModelsByProvider };
        for (const acc of settingsScannedGeminiAccounts) {
          if (acc && Array.isArray(acc.models) && acc.models.length > 0) {
            const cacheKey = getFetchedModelsCacheKeyLocal('gemini_web', acc.accountIndex);
            const normalized = [];
            const seen = new Set();
            for (const item of acc.models) {
              const entry = normalizeModelEntryLocal(item);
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
          if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
            await chrome.storage.local.set({ [fetchedModelsStorageKey]: fetchedModelsByProvider });
          }
        }

        const currentIdx = normalizeAccountIndexLocal(ui.spFormAccountIndex?.value);
        let selected =
          settingsScannedGeminiAccounts.find((a) => a.accountIndex === currentIdx) || null;
        if (!selected && !editingProfileId && settingsScannedGeminiAccounts.length > 0) {
          selected = settingsScannedGeminiAccounts[0];
        }
        if (selected) {
          if (ui.spFormAccountIndex) {
            ui.spFormAccountIndex.value = String(selected.accountIndex);
          }
          const email =
            typeof selected.email === 'string' && selected.email.includes('@')
              ? selected.email.trim()
              : '';
          if (email) {
            settingsFormAccountEmail = email;
            maybeAutoSuggestSettingsGeminiName(email);
          }
          if (typeof selected.planTier === 'string' && selected.planTier.trim()) {
            settingsFormAccountTier = selected.planTier.trim();
          }
        }
        const activeIdx = normalizeAccountIndexLocal(ui.spFormAccountIndex?.value);
        renderSettingsGeminiAccountDropdown(activeIdx);
        if (ui.spFormProviderType && isGeminiWebProviderType(ui.spFormProviderType.value)) {
          const currentChoice =
            (ui.spFormCustomModelInput ? ui.spFormCustomModelInput.value.trim() : '') ||
            (ui.spFormModelSelect ? ui.spFormModelSelect.value : '');
          renderSettingsFormModelOptions('gemini_web', {
            filter: '',
            preferredValue: currentChoice,
            accountIndex: activeIdx,
          });
          if (
            currentChoice &&
            ui.spFormCustomModelInput &&
            (getCombinedSettingsModelEntries('gemini_web', activeIdx).some(
              (e) => e.id === currentChoice
            ) ||
              currentChoice.toLowerCase() === 'auto')
          ) {
            ui.spFormCustomModelInput.value = '';
            updateSettingsSelectedModelPreview();
          }
        }
        if (settingsScannedGeminiAccounts.length > 0) {
          setSettingsHint(
            ui.spGeminiAccountScanStatus,
            `Найдено аккаунтов: ${settingsScannedGeminiAccounts.length}`,
            'success'
          );
        } else {
          setSettingsHint(
            ui.spGeminiAccountScanStatus,
            'Аккаунты не найдены. Войдите в gemini.google.com.',
            'error'
          );
        }
      } else {
        settingsScannedGeminiAccounts = [];
        renderSettingsGeminiAccountDropdown(normalizeAccountIndexLocal(ui.spFormAccountIndex?.value));
        setSettingsHint(
          ui.spGeminiAccountScanStatus,
          res?.error || 'Не удалось найти аккаунты Google.',
          'error'
        );
      }
    } catch (err) {
      settingsScannedGeminiAccounts = [];
      renderSettingsGeminiAccountDropdown(normalizeAccountIndexLocal(ui.spFormAccountIndex?.value));
      setSettingsHint(
        ui.spGeminiAccountScanStatus,
        err?.message || 'Ошибка поиска аккаунтов Google.',
        'error'
      );
    } finally {
      settingsIsScanningGeminiAccounts = false;
      if (btn) {
        btn.disabled = false;
        btn.textContent = prevLabel;
      }
    }
  }

  function applySettingsPresetToForm(providerType, { keepApiKey = true } = {}) {
    const preset = getPreset(providerType);
    const isGeminiWeb = isGeminiWebProviderType(providerType);
    if (ui.spFormProviderName) ui.spFormProviderName.value = preset.name || providerType;
    if (ui.spFormBaseUrl) ui.spFormBaseUrl.value = preset.baseUrl || '';
    if (ui.spFormSupportsVision) {
      ui.spFormSupportsVision.checked = isGeminiWeb ? true : Boolean(preset.supportsVisionDefault);
    }
    if (ui.spFormCustomModelInput) ui.spFormCustomModelInput.value = '';
    if (!keepApiKey && ui.spFormApiKey) ui.spFormApiKey.value = '';
    if (isGeminiWeb) {
      settingsFormAccountEmail = '';
      settingsFormAccountTier = '';
      settingsFormModelLabel = '';
      settingsLastAutoSuggestedGeminiName = '';
      if (ui.spFormAccountIndex) ui.spFormAccountIndex.value = '0';
      if (ui.spFormAutoDeleteChat) ui.spFormAutoDeleteChat.checked = true;
      renderSettingsGeminiAccountDropdown(0);
    }
    updateSettingsProviderFormMode(providerType);
    settingsFormBaseUrlExpanded = true;
    updateSettingsBaseUrlVisibility(providerType);
    updateSettingsReasoningAvailability(providerType);
    updateSettingsApiKeyLink(providerType);
    if (preset.supportsReasoning && ui.spFormReasoningLevel) {
      ui.spFormReasoningLevel.value = providerType === 'gemini' ? 'medium' : 'default';
    }
    renderSettingsFormModelOptions(providerType, { preferredValue: preset.defaultModel || '' });
    setSettingsHint(ui.spFormFetchStatus, '');
    setSettingsHint(ui.spFormErrorHint, '');
    renderSettingsSessionTestStatus('');
    if (isGeminiWeb && !settingsGeminiAccountsScannedInForm) {
      void handleSettingsScanGeminiAccounts();
    }
  }

  async function openSettingsProviderForm(profile = null) {
    await ensureProviderPresetsLoaded();
    populateSettingsProviderTypeDropdown();

    editingProfileId = profile ? profile.id : null;
    settingsGeminiAccountsScannedInForm = false;
    settingsScannedGeminiAccounts = [];
    settingsFormAccountEmail = '';
    settingsFormAccountTier = '';
    settingsFormModelLabel = '';
    settingsLastAutoSuggestedGeminiName = '';
    setSettingsHint(ui.spGeminiAccountScanStatus, '');
    if (ui.spProviderFormTitle) {
      ui.spProviderFormTitle.textContent = profile ? `Edit ${profile.name}` : 'Add Provider';
    }
    if (ui.spFormApiKey) ui.spFormApiKey.type = 'password';
    if (ui.spToggleFormKeyBtn) {
      ui.spToggleFormKeyBtn.textContent = 'Show';
      ui.spToggleFormKeyBtn.setAttribute('aria-pressed', 'false');
    }

    if (profile) {
      const providerType = Object.prototype.hasOwnProperty.call(providerPresets, profile.providerType)
        ? profile.providerType
        : Object.prototype.hasOwnProperty.call(providerPresets, 'custom')
          ? 'custom'
          : (getOrderedProviderKeys()[0] || 'gemini');
      const preset = getPreset(providerType);
      const isGeminiWeb = isGeminiWebProviderType(providerType);

      if (ui.spFormProviderType) ui.spFormProviderType.value = providerType;
      if (ui.spFormProviderName) ui.spFormProviderName.value = profile.name || preset.name || '';
      if (ui.spFormApiKey) ui.spFormApiKey.value = profile.apiKey || '';
      if (ui.spFormBaseUrl) ui.spFormBaseUrl.value = profile.baseUrl || preset.baseUrl || '';
      if (ui.spFormSupportsVision) ui.spFormSupportsVision.checked = profile.supportsVision !== false;
      if (ui.spFormInputPrice) ui.spFormInputPrice.value = formatPriceInputLocal(profile.pricing?.input ?? 0);
      if (ui.spFormOutputPrice) ui.spFormOutputPrice.value = formatPriceInputLocal(profile.pricing?.output ?? 0);
      if (ui.spFormAccountIndex) {
        ui.spFormAccountIndex.value = String(normalizeAccountIndexLocal(profile.accountIndex));
      }
      if (ui.spFormAutoDeleteChat) {
        ui.spFormAutoDeleteChat.checked = profile.autoDeleteChat !== false;
      }
      if (isGeminiWeb) {
        settingsFormAccountEmail =
          typeof profile.accountEmail === 'string' ? profile.accountEmail.trim() : '';
        settingsFormAccountTier =
          typeof profile.accountTier === 'string' ? profile.accountTier.trim() : '';
        settingsFormModelLabel =
          typeof profile.modelLabel === 'string' ? profile.modelLabel.trim() : '';
        renderSettingsGeminiAccountDropdown(normalizeAccountIndexLocal(profile.accountIndex));
      }

      updateSettingsProviderFormMode(providerType);
      settingsFormBaseUrlExpanded = true;
      updateSettingsBaseUrlVisibility(providerType);
      updateSettingsReasoningAvailability(providerType);
      updateSettingsApiKeyLink(providerType);
      if (preset.supportsReasoning && ui.spFormReasoningLevel) {
        ui.spFormReasoningLevel.value = profile.reasoningLevel || 'default';
      }

      const availableEntries = getCombinedSettingsModelEntries(providerType, profile.accountIndex);
      if (profile.model && availableEntries.some((e) => e.id === profile.model)) {
        if (ui.spFormCustomModelInput) ui.spFormCustomModelInput.value = '';
        renderSettingsFormModelOptions(providerType, {
          preferredValue: profile.model,
          accountIndex: profile.accountIndex,
        });
      } else if (
        isGeminiWeb &&
        (!profile.model || profile.model.toLowerCase() === 'auto') &&
        availableEntries.length > 0
      ) {
        if (ui.spFormCustomModelInput) ui.spFormCustomModelInput.value = '';
        renderSettingsFormModelOptions(providerType, {
          preferredValue: availableEntries[0].id,
          accountIndex: profile.accountIndex,
        });
      } else {
        if (ui.spFormCustomModelInput) ui.spFormCustomModelInput.value = profile.model || '';
        renderSettingsFormModelOptions(providerType, {
          preferredValue: preset.defaultModel || '',
          accountIndex: profile.accountIndex,
        });
      }
      setSettingsHint(ui.spFormFetchStatus, '');
      setSettingsHint(ui.spFormErrorHint, '');
      renderSettingsSessionTestStatus('');
      if (isGeminiWeb) {
        void handleSettingsScanGeminiAccounts();
        if (ui.spFormAccountSelect) {
          ui.spFormAccountSelect.focus();
        }
      }
    } else {
      const defaultType = Object.prototype.hasOwnProperty.call(providerPresets, 'gemini')
        ? 'gemini'
        : (getOrderedProviderKeys()[0] || 'gemini');
      if (ui.spFormProviderType) ui.spFormProviderType.value = defaultType;
      if (ui.spFormInputPrice) ui.spFormInputPrice.value = '0';
      if (ui.spFormOutputPrice) ui.spFormOutputPrice.value = '0';
      applySettingsPresetToForm(defaultType, { keepApiKey: false });
    }

    if (ui.spProvidersListView) ui.spProvidersListView.classList.add('yk-sp-hidden');
    if (ui.spAddProviderBtn) ui.spAddProviderBtn.disabled = true;
    if (ui.spProviderForm) ui.spProviderForm.classList.remove('yk-sp-hidden');
    if (ui.spFormProviderType && !isGeminiWebProviderType(ui.spFormProviderType.value) && ui.spFormApiKey) {
      ui.spFormApiKey.focus();
    }
  }

  function closeSettingsProviderForm() {
    editingProfileId = null;
    settingsGeminiAccountsScannedInForm = false;
    settingsFormAccountEmail = '';
    settingsFormAccountTier = '';
    settingsFormModelLabel = '';
    settingsLastAutoSuggestedGeminiName = '';
    if (ui.spProviderForm) ui.spProviderForm.classList.add('yk-sp-hidden');
    if (ui.spProvidersListView) ui.spProvidersListView.classList.remove('yk-sp-hidden');
    if (ui.spAddProviderBtn) ui.spAddProviderBtn.disabled = false;
    setSettingsHint(ui.spFormFetchStatus, '');
    setSettingsHint(ui.spFormErrorHint, '');
    setSettingsHint(ui.spGeminiAccountScanStatus, '');
    renderSettingsSessionTestStatus('');
  }

  async function handleSettingsCheckGeminiSession() {
    const btn = ui.spCheckGeminiSessionBtn;
    const accountIndex = normalizeAccountIndexLocal(ui.spFormAccountIndex?.value);
    if (ui.spFormAccountIndex) {
      ui.spFormAccountIndex.value = String(accountIndex);
    }
    const prevLabel = btn ? btn.textContent : 'Check Google Session';
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Checking…';
    }
    renderSettingsSessionTestStatus(`Проверка сессии (/u/${accountIndex})…`);
    try {
      const res = await sendRuntimeMessage({
        type: 'TEST_GEMINI_WEB_SESSION',
        accountIndex,
      });
      if (res && res.ok) {
        const checkedIdx = normalizeAccountIndexLocal(res.accountIndex);
        const detectedEmail = typeof res.email === 'string' ? res.email.trim() : '';
        const planTier =
          typeof res.planTier === 'string' && res.planTier.trim() ? res.planTier.trim() : 'Unknown';
        const models = Array.isArray(res.models) ? res.models : [];
        const modelsCount = Number.isFinite(Number(res.modelsCount))
          ? Number(res.modelsCount)
          : models.filter((m) => m && m.id && m.id !== 'auto').length;

        settingsFormAccountTier = planTier;
        if (detectedEmail) {
          settingsFormAccountEmail = detectedEmail;
          maybeAutoSuggestSettingsGeminiName(detectedEmail);
        }
        const existingAcc = settingsScannedGeminiAccounts.find(
          (a) => a.accountIndex === checkedIdx
        );
        if (existingAcc) {
          existingAcc.planTier = planTier;
          existingAcc.modelsCount = modelsCount;
          if (detectedEmail) existingAcc.email = detectedEmail;
        }
        renderSettingsGeminiAccountDropdown(checkedIdx);

        if (models.length > 0) {
          await cacheSettingsGeminiWebModelsForAccount(checkedIdx, models);
          const currentChoice =
            (ui.spFormCustomModelInput ? ui.spFormCustomModelInput.value.trim() : '') ||
            (ui.spFormModelSelect ? ui.spFormModelSelect.value : '');
          renderSettingsFormModelOptions('gemini_web', {
            filter: '',
            preferredValue: currentChoice,
            accountIndex: checkedIdx,
          });
          if (
            currentChoice &&
            ui.spFormCustomModelInput &&
            (getCombinedSettingsModelEntries('gemini_web', checkedIdx).some(
              (e) => e.id === currentChoice
            ) ||
              currentChoice.toLowerCase() === 'auto')
          ) {
            ui.spFormCustomModelInput.value = '';
            updateSettingsSelectedModelPreview();
          }
        } else {
          void handleSettingsFetchModels();
        }

        const tierUpper = planTier.toUpperCase();
        if (detectedEmail) {
          renderSettingsSessionTestStatus(
            `✓ Активна: ${detectedEmail} (/u/${checkedIdx}) • Подписка: ${tierUpper} • Моделей: ${modelsCount}`,
            'success'
          );
        } else {
          renderSettingsSessionTestStatus(
            `✓ Сессия активна (/u/${checkedIdx}) • Подписка: ${tierUpper} • Моделей: ${modelsCount}`,
            'success'
          );
        }
      } else {
        renderSettingsSessionTestStatus(
          `${res?.error || `Нет активной сессии gemini.google.com (/u/${accountIndex}).`} `,
          'error',
          true
        );
      }
    } catch (err) {
      renderSettingsSessionTestStatus(`${err?.message || 'Ошибка проверки сессии.'} `, 'error', true);
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = prevLabel;
      }
    }
  }

  async function handleSettingsQuickConnectGeminiWeb() {
    const btn = ui.spQuickConnectGeminiWebBtn;
    if (btn) btn.disabled = true;
    try {
      await ensureProviderPresetsLoaded();
      const preset = getPreset('gemini_web');
      const res = await sendRuntimeMessage({
        type: 'UPSERT_PROFILE',
        profile: {
          name: preset.name && preset.name !== 'Custom' ? preset.name : 'Gemini Web (Browser Session)',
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
        },
      });
      if (res && res.ok) {
        showSettingsStatus('Browser Gemini connected!');
      } else {
        showSettingsStatus(res?.error || 'Failed to connect Browser Gemini', 'error');
      }
    } catch (err) {
      showSettingsStatus(err?.message || 'Failed to connect Browser Gemini', 'error');
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function handleSettingsFetchModels() {
    const providerType = ui.spFormProviderType ? ui.spFormProviderType.value : 'gemini';
    const isGeminiWeb = isGeminiWebProviderType(providerType);
    const apiKey = ui.spFormApiKey ? ui.spFormApiKey.value.trim() : '';
    const baseUrl = ui.spFormBaseUrl ? ui.spFormBaseUrl.value.trim() : '';
    const accountIndex = normalizeAccountIndexLocal(ui.spFormAccountIndex?.value);

    if (!isGeminiWeb && !apiKey) {
      setSettingsHint(ui.spFormFetchStatus, 'Enter an API key first.', 'error');
      return;
    }

    const btn = ui.spFormFetchModelsBtn;
    const prevLabel = btn ? btn.textContent : 'Fetch Models';
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Fetching…';
    }
    setSettingsHint(
      ui.spFormFetchStatus,
      isGeminiWeb ? `Загрузка моделей (/u/${accountIndex})…` : 'Fetching models…'
    );

    try {
      const res = await sendRuntimeMessage({
        type: 'FETCH_PROVIDER_MODELS',
        providerType,
        ...(isGeminiWeb ? { accountIndex } : { apiKey, baseUrl }),
      });

      if (!res || !res.ok) {
        setSettingsHint(ui.spFormFetchStatus, res?.error || 'Failed to fetch models.', 'error');
        return;
      }

      const models = Array.isArray(res.models) ? res.models : [];
      if (isGeminiWeb) {
        const resolvedIdx = normalizeAccountIndexLocal(res.accountIndex ?? accountIndex);
        const planTier =
          typeof res.planTier === 'string' && res.planTier.trim() ? res.planTier.trim() : 'Unknown';
        const detectedEmail = typeof res.email === 'string' ? res.email.trim() : '';
        const matchedCount =
          res.debugInfo && Number.isFinite(Number(res.debugInfo.matchedCount))
            ? Number(res.debugInfo.matchedCount)
            : models.filter((m) => m && m.id && m.id !== 'auto').length;

        settingsFormAccountTier = planTier;
        if (detectedEmail) {
          settingsFormAccountEmail = detectedEmail;
          maybeAutoSuggestSettingsGeminiName(detectedEmail);
        }
        const existingAcc = settingsScannedGeminiAccounts.find(
          (a) => a.accountIndex === resolvedIdx
        );
        if (existingAcc) {
          existingAcc.planTier = planTier;
          existingAcc.modelsCount = matchedCount;
          if (detectedEmail) existingAcc.email = detectedEmail;
        }
        renderSettingsGeminiAccountDropdown(resolvedIdx);

        await cacheSettingsGeminiWebModelsForAccount(resolvedIdx, models);

        const currentChoice =
          (ui.spFormCustomModelInput ? ui.spFormCustomModelInput.value.trim() : '') ||
          (ui.spFormModelSelect ? ui.spFormModelSelect.value : '');
        renderSettingsFormModelOptions('gemini_web', {
          filter: '',
          preferredValue: currentChoice,
          accountIndex: resolvedIdx,
        });
        if (
          currentChoice &&
          ui.spFormCustomModelInput &&
          (getCombinedSettingsModelEntries('gemini_web', resolvedIdx).some(
            (e) => e.id === currentChoice
          ) ||
            currentChoice.toLowerCase() === 'auto')
        ) {
          ui.spFormCustomModelInput.value = '';
          updateSettingsSelectedModelPreview();
        }

        if (matchedCount > 0) {
          setSettingsHint(
            ui.spFormFetchStatus,
            `Загружено моделей: ${matchedCount} (${planTier.toUpperCase()})`,
            'success'
          );
        } else {
          setSettingsHint(
            ui.spFormFetchStatus,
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
      if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
        await chrome.storage.local.set({ [fetchedModelsStorageKey]: fetchedModelsByProvider });
      }

      const currentChoice =
        (ui.spFormCustomModelInput ? ui.spFormCustomModelInput.value.trim() : '') ||
        (ui.spFormModelSelect ? ui.spFormModelSelect.value : '');
      renderSettingsFormModelOptions(providerType, { filter: '', preferredValue: currentChoice });
      setSettingsHint(ui.spFormFetchStatus, `Loaded ${models.length} model(s).`, 'success');
    } catch (err) {
      setSettingsHint(ui.spFormFetchStatus, err?.message || 'Failed to fetch models.', 'error');
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = prevLabel;
      }
    }
  }

  async function handleSettingsSaveProviderForm(event) {
    event.preventDefault();

    const providerType = ui.spFormProviderType ? ui.spFormProviderType.value : 'gemini';
    const isGeminiWeb = isGeminiWebProviderType(providerType);
    const preset = getPreset(providerType);
    const name = (ui.spFormProviderName ? ui.spFormProviderName.value.trim() : '') || preset.name || providerType;
    const apiKey = isGeminiWeb ? '' : (ui.spFormApiKey ? ui.spFormApiKey.value.trim() : '');
    const baseUrl = isGeminiWeb
      ? (preset.baseUrl || 'https://gemini.google.com')
      : ((ui.spFormBaseUrl ? ui.spFormBaseUrl.value.trim() : '') || preset.baseUrl || '');
    const modelSelection = getEffectiveSettingsFormModelSelection();
    const model = modelSelection.id || (isGeminiWeb ? (preset.defaultModel || 'auto') : '');
    const modelLabel = isGeminiWeb
      ? model === 'auto'
        ? 'Auto'
        : modelSelection.name && modelSelection.name !== model
          ? modelSelection.name
          : modelSelection.label && modelSelection.label !== model
            ? modelSelection.label
            : settingsFormModelLabel && editingProfileId
              ? settingsFormModelLabel
              : ''
      : '';
    const supportsVision = ui.spFormSupportsVision ? ui.spFormSupportsVision.checked : true;
    const reasoningLevel =
      !isGeminiWeb && preset.supportsReasoning && ui.spFormReasoningLevel
        ? ui.spFormReasoningLevel.value
        : 'default';
    const accountIndex = normalizeAccountIndexLocal(ui.spFormAccountIndex?.value);
    const autoDeleteChat = ui.spFormAutoDeleteChat ? ui.spFormAutoDeleteChat.checked : true;
    const matchedScannedAcc = isGeminiWeb
      ? settingsScannedGeminiAccounts.find((a) => a.accountIndex === accountIndex)
      : null;
    const rawAccountTier =
      settingsFormAccountTier ||
      (matchedScannedAcc && typeof matchedScannedAcc.planTier === 'string'
        ? matchedScannedAcc.planTier.trim()
        : '');
    const accountTier =
      rawAccountTier && rawAccountTier.toLowerCase() !== 'unknown' ? rawAccountTier : '';

    const inputRaw = isGeminiWeb ? '0' : ((ui.spFormInputPrice ? ui.spFormInputPrice.value.trim() : '') || '0');
    const outputRaw = isGeminiWeb ? '0' : ((ui.spFormOutputPrice ? ui.spFormOutputPrice.value.trim() : '') || '0');
    const inputRate = isGeminiWeb ? 0 : parseDecimalInput(inputRaw);
    const outputRate = isGeminiWeb ? 0 : parseDecimalInput(outputRaw);

    if (!isGeminiWeb && !apiKey) {
      setSettingsHint(ui.spFormErrorHint, 'Enter an API key.', 'error');
      return;
    }
    if (!isGeminiWeb && requiresEditableBaseUrl(providerType) && (!baseUrl || !/^https?:\/\//i.test(baseUrl))) {
      setSettingsHint(ui.spFormErrorHint, 'Enter a valid http(s) Base URL for custom provider.', 'error');
      return;
    }
    if (!model) {
      setSettingsHint(ui.spFormErrorHint, 'Select a model or enter a custom model ID.', 'error');
      return;
    }
    if (inputRate === null || outputRate === null) {
      setSettingsHint(ui.spFormErrorHint, 'Pricing must be valid non-negative numbers (. or ,).', 'error');
      return;
    }

    setSettingsHint(ui.spFormErrorHint, '');
    if (ui.spSaveProviderBtn) ui.spSaveProviderBtn.disabled = true;

    try {
      const payloadProfile = {
        ...(editingProfileId ? { id: editingProfileId } : {}),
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
              accountEmail: settingsFormAccountEmail,
              accountTier,
              modelLabel,
              autoDeleteChat,
            }
          : {}),
      };
      const res = await sendRuntimeMessage({
        type: 'UPSERT_PROFILE',
        profile: payloadProfile,
      });
      if (res && res.ok) {
        showSettingsStatus(editingProfileId ? `Updated ${name}` : `Added ${name}`);
        closeSettingsProviderForm();
      } else {
        setSettingsHint(ui.spFormErrorHint, res?.error || 'Failed to save provider.', 'error');
      }
    } catch (err) {
      setSettingsHint(ui.spFormErrorHint, err?.message || 'Failed to save provider.', 'error');
    } finally {
      if (ui.spSaveProviderBtn) ui.spSaveProviderBtn.disabled = false;
    }
  }

  // ---- Auto-Run Tab Rendering & Logic ----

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

  function renderSettingsRetrySchedulePreview(sourceSettings = currentAutoRunSettings) {
    if (!ui.spAutoRunRetrySchedulePreview) return;
    const text = formatRetrySchedulePreview(sourceSettings);
    ui.spAutoRunRetrySchedulePreview.textContent = text;
    ui.spAutoRunRetrySchedulePreview.title = text;
  }

  function formatSettingsAutoRunStatus(state, now = Date.now()) {
    const solved = state.solvedCount;
    const remainingSec = state.nextActionAt > now ? Math.max(1, Math.ceil((state.nextActionAt - now) / 1000)) : 0;

    if (state.active) {
      if (state.phase === 'api_retry_wait') {
        const round = state.apiRetryRound > 0 ? state.apiRetryRound : 1;
        const maxRounds = currentAutoRunSettings.maxApiRetryRounds || DEFAULT_AUTORUN_SETTINGS.maxApiRetryRounds;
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
        return { tone: 'waiting', text: remainingSec > 0 ? `RPM wait: ${remainingSec}s` : 'RPM wait…' };
      }
      if (state.phase === 'delay_wait') {
        return {
          tone: 'running',
          text: remainingSec > 0 ? `Running • Solved: ${solved} • Delay ${remainingSec}s` : `Running • Solved: ${solved}`,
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

  function renderSettingsAutoRunStatusOnly(now = Date.now()) {
    if (!ui.spAutoRunStatusBadge) return;
    const { tone, text, title } = formatSettingsAutoRunStatus(currentAutoRun, now);
    ui.spAutoRunStatusBadge.className = `yk-sp-autorun-badge ${tone}`;
    ui.spAutoRunStatusBadge.textContent = text;
    ui.spAutoRunStatusBadge.title = title || text;
  }

  function renderSettingsAutoRunControls() {
    if (!ui.spAutoRunToggleBtn) return;
    const isRunning = Boolean(currentAutoRun.active);
    ui.spAutoRunToggleBtn.classList.toggle('is-running', isRunning);
    ui.spAutoRunToggleBtn.textContent = isRunning ? '⏹ Stop Auto-Run' : '▶ Start Auto-Run';
    ui.spAutoRunToggleBtn.title = isRunning ? 'Stop automated test solving' : 'Start automated test solving';
    renderSettingsAutoRunStatusOnly(Date.now());
  }

  function renderSettingsAutoRunInputs(force = false) {
    if (ui.spAutoRunMinSec && (force || !isSettingsFocusedElement(ui.spAutoRunMinSec))) {
      ui.spAutoRunMinSec.value = String(currentAutoRunSettings.minSec);
    }
    if (ui.spAutoRunMaxSec && (force || !isSettingsFocusedElement(ui.spAutoRunMaxSec))) {
      ui.spAutoRunMaxSec.value = String(currentAutoRunSettings.maxSec);
    }
    if (ui.spAutoRunMaxPerMin && (force || !isSettingsFocusedElement(ui.spAutoRunMaxPerMin))) {
      ui.spAutoRunMaxPerMin.value = String(currentAutoRunSettings.maxPerMin);
    }
    if (ui.spAutoRunMaxApiRetryRounds && (force || !isSettingsFocusedElement(ui.spAutoRunMaxApiRetryRounds))) {
      ui.spAutoRunMaxApiRetryRounds.value = String(currentAutoRunSettings.maxApiRetryRounds);
    }
    if (ui.spAutoRunBaseRetryDelaySec && (force || !isSettingsFocusedElement(ui.spAutoRunBaseRetryDelaySec))) {
      ui.spAutoRunBaseRetryDelaySec.value = String(currentAutoRunSettings.baseRetryDelaySec);
    }
    if (ui.spAutoRunMaxRetryDelaySec && (force || !isSettingsFocusedElement(ui.spAutoRunMaxRetryDelaySec))) {
      ui.spAutoRunMaxRetryDelaySec.value = String(currentAutoRunSettings.maxRetryDelaySec);
    }
    if (ui.spAutoRunStopOnFillError) {
      ui.spAutoRunStopOnFillError.checked = Boolean(currentAutoRunSettings.stopOnFillError);
    }
    if (ui.spAutoRunAutoFinishTest) {
      ui.spAutoRunAutoFinishTest.checked = Boolean(currentAutoRunSettings.autoFinishTest);
    }
    if (ui.spAutoRunSkipUnsolvableTasks) {
      ui.spAutoRunSkipUnsolvableTasks.checked = Boolean(currentAutoRunSettings.skipUnsolvableTasks);
    }
    renderSettingsRetrySchedulePreview(currentAutoRunSettings);
  }

  async function persistSettingsAutoRunFromInputs() {
    const nextSettings = normalizeAutoRunSettings({
      minSec: ui.spAutoRunMinSec ? ui.spAutoRunMinSec.value : currentAutoRunSettings.minSec,
      maxSec: ui.spAutoRunMaxSec ? ui.spAutoRunMaxSec.value : currentAutoRunSettings.maxSec,
      maxPerMin: ui.spAutoRunMaxPerMin ? ui.spAutoRunMaxPerMin.value : currentAutoRunSettings.maxPerMin,
      stopOnFillError: ui.spAutoRunStopOnFillError ? ui.spAutoRunStopOnFillError.checked : currentAutoRunSettings.stopOnFillError,
      autoFinishTest: ui.spAutoRunAutoFinishTest ? ui.spAutoRunAutoFinishTest.checked : currentAutoRunSettings.autoFinishTest,
      maxApiRetryRounds: ui.spAutoRunMaxApiRetryRounds ? ui.spAutoRunMaxApiRetryRounds.value : currentAutoRunSettings.maxApiRetryRounds,
      baseRetryDelaySec: ui.spAutoRunBaseRetryDelaySec ? ui.spAutoRunBaseRetryDelaySec.value : currentAutoRunSettings.baseRetryDelaySec,
      maxRetryDelaySec: ui.spAutoRunMaxRetryDelaySec ? ui.spAutoRunMaxRetryDelaySec.value : currentAutoRunSettings.maxRetryDelaySec,
      retryBackoffMultiplier: currentAutoRunSettings.retryBackoffMultiplier,
      skipUnsolvableTasks: ui.spAutoRunSkipUnsolvableTasks ? ui.spAutoRunSkipUnsolvableTasks.checked : currentAutoRunSettings.skipUnsolvableTasks,
    });

    currentAutoRunSettings = nextSettings;
    renderSettingsAutoRunInputs(true);
    renderSettingsAutoRunStatusOnly(Date.now());
    try {
      if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
        await chrome.storage.local.set({ [AUTORUN_SETTINGS_STORAGE_KEY]: currentAutoRunSettings });
      }
      showSettingsStatus('Auto-Run saved');
    } catch {
      showSettingsStatus('Save failed', 'error');
    }
  }

  async function toggleSettingsAutoRun() {
    if (!ui.spAutoRunToggleBtn) return;
    ui.spAutoRunToggleBtn.disabled = true;
    try {
      if (currentAutoRun.active) {
        const res = await sendRuntimeMessage({
          type: 'STOP_AUTORUN',
          reason: 'Stopped from settings panel',
        });
        if (res && res.ok && res.state) {
          autoRunAbortRequested = true;
          renderAutoRunControls(res.state);
          showSettingsStatus('Auto-Run stopped', 'warn');
        } else {
          showSettingsStatus(res?.error || 'Failed to stop', 'error');
        }
      } else {
        await persistSettingsAutoRunFromInputs();
        autoRunAbortRequested = false;
        const res = await sendRuntimeMessage({ type: 'START_AUTORUN' });
        if (res && res.ok && res.state) {
          renderAutoRunControls(res.state);
          showSettingsStatus('Auto-Run started');
        } else {
          showSettingsStatus(res?.error || 'Failed to start', 'error');
        }
      }
    } catch (err) {
      showSettingsStatus(err?.message || 'Auto-Run error', 'error');
    } finally {
      ui.spAutoRunToggleBtn.disabled = false;
    }
  }

  function syncResetSolvedConfirmUI() {
    if (ui.spResetSolvedBtn) {
      ui.spResetSolvedBtn.classList.toggle('yk-sp-hidden', settingsConfirmResetSolved);
    }
    if (ui.spResetSolvedConfirmWrap) {
      ui.spResetSolvedConfirmWrap.classList.toggle('yk-sp-hidden', !settingsConfirmResetSolved);
    }
  }

  function renderSettingsSolvedMemorySummary() {
    if (!ui.spAutoRunMemorySummary) return;
    let totalSolved = 0;
    let totalFailed = 0;
    for (const entry of Object.values(solvedTasksByTest)) {
      totalSolved += Object.keys(entry.solved || {}).length;
      totalFailed += Object.keys(entry.failed || {}).length;
    }

    const currentTestKey = getTestAndTaskKeys(window.location.href).testKey;
    const curEntry = currentTestKey ? solvedTasksByTest[currentTestKey] : null;
    const curSolved = curEntry ? Object.keys(curEntry.solved || {}).length : 0;
    const curFailed = curEntry ? Object.keys(curEntry.failed || {}).length : 0;

    let text = `Remembered: ${totalSolved} solved, ${totalFailed} failed`;
    if (curEntry && (curSolved !== totalSolved || curFailed !== totalFailed)) {
      text += ` (this test: ${curSolved}/${curFailed})`;
    }
    const title = `Total across ${Object.keys(solvedTasksByTest).length} test(s): ${totalSolved} solved, ${totalFailed} failed • Current test (${currentTestKey}): ${curSolved} solved, ${curFailed} failed`;
    ui.spAutoRunMemorySummary.textContent = text;
    ui.spAutoRunMemorySummary.title = title;

    if (ui.spResetSolvedBtn) {
      ui.spResetSolvedBtn.disabled = totalSolved === 0 && totalFailed === 0;
    }
    if (totalSolved === 0 && totalFailed === 0 && settingsConfirmResetSolved) {
      settingsConfirmResetSolved = false;
      syncResetSolvedConfirmUI();
    }
  }

  async function confirmClearSolvedMemory() {
    settingsConfirmResetSolved = false;
    syncResetSolvedConfirmUI();
    try {
      const res = await sendRuntimeMessage({ type: 'CLEAR_SOLVED_MEMORY' });
      if (res && res.ok) {
        solvedTasksByTest = {};
        renderSettingsSolvedMemorySummary();
        showSettingsStatus('Solved memory cleared');
      } else {
        showSettingsStatus(res?.error || 'Failed to clear', 'error');
      }
    } catch (err) {
      showSettingsStatus(err?.message || 'Failed to clear', 'error');
    }
  }

  // ---- Budget Tab Rendering & Logic ----

  function renderSettingsBudget(forceInputs = false) {
    if (!ui.spRemainingDisplay) return;
    const { remaining, totalBudget, totalSpent, requestCount, lastCost, lastRequestUnknownPricing } = currentBudget;
    const pctSpent = totalBudget > 0 ? Math.min(100, Math.max(0, (totalSpent / totalBudget) * 100)) : 0;

    ui.spRemainingDisplay.textContent = `${formatUsdFixed(remaining, 2)} / ${formatUsdFixed(totalBudget, 2)}`;
    if (ui.spTotalSpentDisplay) ui.spTotalSpentDisplay.textContent = formatUsdFixed(totalSpent, 4);
    if (ui.spRequestCountDisplay) ui.spRequestCountDisplay.textContent = String(requestCount);
    if (ui.spLastCostDisplay) {
      ui.spLastCostDisplay.textContent = lastRequestUnknownPricing ? 'N/A' : formatUsdFixed(lastCost, 4);
    }

    if (ui.spRemainingBudgetInput && (forceInputs || !isSettingsFocusedElement(ui.spRemainingBudgetInput))) {
      ui.spRemainingBudgetInput.value = remaining.toFixed(2);
    }
    if (ui.spTotalBudgetInput && (forceInputs || !isSettingsFocusedElement(ui.spTotalBudgetInput))) {
      ui.spTotalBudgetInput.value = totalBudget.toFixed(2);
    }

    if (ui.spBudgetProgressBar) {
      ui.spBudgetProgressBar.setAttribute('aria-valuenow', String(Math.round(pctSpent)));
    }
    if (ui.spBudgetProgressFill) {
      ui.spBudgetProgressFill.style.width = `${pctSpent}%`;
    }

    const stateClass =
      remaining <= 0 ? 'depleted' : totalBudget > 0 && remaining / totalBudget <= 0.2 ? 'low' : '';
    ui.spRemainingDisplay.classList.remove('low', 'depleted');
    if (ui.spBudgetProgressFill) ui.spBudgetProgressFill.classList.remove('low', 'depleted');
    if (stateClass) {
      ui.spRemainingDisplay.classList.add(stateClass);
      if (ui.spBudgetProgressFill) ui.spBudgetProgressFill.classList.add(stateClass);
    }
  }

  async function saveSettingsBudget() {
    const parsedRemaining = parseDecimalInput(ui.spRemainingBudgetInput ? ui.spRemainingBudgetInput.value : '');
    const parsedTotal = parseDecimalInput(ui.spTotalBudgetInput ? ui.spTotalBudgetInput.value : '');
    if (parsedRemaining === null || parsedTotal === null) {
      setSettingsHint(ui.spBudgetErrorHint, 'Enter valid non-negative amounts (. or ,).', 'error');
      return;
    }
    setSettingsHint(ui.spBudgetErrorHint, '');
    const remaining = parsedRemaining;
    const maxBudget = remaining > parsedTotal ? remaining : parsedTotal;

    if (ui.spSaveBudgetBtn) ui.spSaveBudgetBtn.disabled = true;
    try {
      const res = await sendRuntimeMessage({
        type: 'UPDATE_BUDGET',
        remaining,
        maxBudget,
      });
      if (res && res.ok) {
        if (res.qaBudget) {
          renderBudgetBadge(res.qaBudget);
        }
        renderSettingsBudget(true);
        showSettingsStatus('Budget updated');
      } else {
        setSettingsHint(ui.spBudgetErrorHint, res?.error || 'Failed to update budget.', 'error');
      }
    } catch (err) {
      setSettingsHint(ui.spBudgetErrorHint, err?.message || 'Failed to update budget.', 'error');
    } finally {
      if (ui.spSaveBudgetBtn) ui.spSaveBudgetBtn.disabled = false;
    }
  }

  async function resetSettingsBudgetSpent() {
    setSettingsHint(ui.spBudgetErrorHint, '');
    if (ui.spResetSpentBtn) ui.spResetSpentBtn.disabled = true;
    try {
      const res = await sendRuntimeMessage({
        type: 'UPDATE_BUDGET',
        resetSpent: true,
      });
      if (res && res.ok) {
        if (res.qaBudget) {
          renderBudgetBadge(res.qaBudget);
        }
        renderSettingsBudget(true);
        showSettingsStatus('Spent reset');
      } else {
        setSettingsHint(ui.spBudgetErrorHint, res?.error || 'Failed to reset spent.', 'error');
      }
    } catch (err) {
      setSettingsHint(ui.spBudgetErrorHint, err?.message || 'Failed to reset spent.', 'error');
    } finally {
      if (ui.spResetSpentBtn) ui.spResetSpentBtn.disabled = false;
    }
  }

  // ---- Logs Tab Rendering & Logic ----

  function renderSettingsLogs() {
    if (!ui.spLogsConsole || !ui.spLogsCountBadge) return;
    const logs = Array.isArray(currentLogs) ? currentLogs : [];
    ui.spLogsCountBadge.textContent = String(logs.length);
    ui.spLogsConsole.textContent = '';

    if (logs.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'yk-sp-logs-empty';
      empty.textContent = 'No logs yet. Activity and errors will appear here live.';
      ui.spLogsConsole.appendChild(empty);
      return;
    }

    for (const entry of logs) {
      const rawLevel = entry && typeof entry.level === 'string' ? entry.level.toLowerCase() : 'info';
      const level = ['info', 'success', 'warn', 'error'].includes(rawLevel) ? rawLevel : 'info';
      const hasDetails = Boolean(entry && entry.details && String(entry.details).trim());
      const logId = String(entry?.id || `${entry?.ts}_${entry?.message}`);
      const isExpanded = hasDetails && expandedSettingsLogIds.has(logId);

      const row = document.createElement('div');
      row.className = `yk-sp-log-entry level-${level}`;
      if (hasDetails) row.classList.add('has-details');

      const head = document.createElement('div');
      head.className = 'yk-sp-log-head';

      const time = document.createElement('span');
      time.className = 'yk-sp-log-time';
      time.textContent = formatLogTimestamp(entry?.ts);

      const msg = document.createElement('span');
      msg.className = 'yk-sp-log-message';
      msg.textContent = String(entry?.message || '');

      head.appendChild(time);
      head.appendChild(msg);

      if (hasDetails) {
        const caret = document.createElement('span');
        caret.className = 'yk-sp-log-caret';
        caret.textContent = isExpanded ? '▾' : '▸';
        head.appendChild(caret);

        row.title = isExpanded ? 'Click to hide details' : 'Click to expand details';
        row.addEventListener('click', () => {
          if (expandedSettingsLogIds.has(logId)) {
            expandedSettingsLogIds.delete(logId);
          } else {
            expandedSettingsLogIds.add(logId);
          }
          renderSettingsLogs();
        });
      }

      row.appendChild(head);

      if (hasDetails && isExpanded) {
        const details = document.createElement('pre');
        details.className = 'yk-sp-log-details';
        details.textContent = String(entry.details);
        row.appendChild(details);
      }

      ui.spLogsConsole.appendChild(row);
    }
  }

  async function copySettingsLogs() {
    const logs = Array.isArray(currentLogs) ? currentLogs : [];
    if (logs.length === 0) {
      showSettingsStatus('No logs to copy', 'warn');
      return;
    }
    const text = logs
      .map((entry) => {
        const level = String(entry?.level || 'info').toUpperCase();
        const head = `[${formatLogTimestamp(entry?.ts)}] [${level}] ${entry?.message || ''}`;
        return entry?.details ? `${head}\n  ${String(entry.details)}` : head;
      })
      .join('\n');

    const ok = await copyTextToClipboard(text);
    if (ok) {
      if (ui.spCopyLogsBtn) {
        const prev = ui.spCopyLogsBtn.textContent;
        ui.spCopyLogsBtn.textContent = 'Copied!';
        setTimeout(() => {
          if (ui.spCopyLogsBtn) ui.spCopyLogsBtn.textContent = prev;
        }, 1200);
      }
      showSettingsStatus('Logs copied');
    } else {
      showSettingsStatus('Copy failed', 'error');
      showToast('Could not copy logs to clipboard.', 'error', { autoHideMs: 2800 });
    }
  }

  // ---- Mount Settings Panel DOM ----

  function makeEl(tag, className = '', text = '') {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== '') el.textContent = text;
    return el;
  }

  function mountSettingsPanel(shadow) {
    const panel = makeEl('section', 'yk-sp-panel hidden');
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-modal', 'false');
    panel.setAttribute('aria-label', 'YaKlass QA Assistant Settings');
    panel.setAttribute('tabindex', '-1');

    // Event isolation: stop bubbling to YaKlass page WITHOUT preventDefault()
    for (const evtName of ['keydown', 'keyup', 'keypress', 'paste', 'copy', 'cut', 'wheel']) {
      panel.addEventListener(evtName, (e) => {
        e.stopPropagation();
        if (evtName === 'keydown' && e.key === 'Escape' && isSettingsOpen) {
          setSettingsOpen(false);
          if (ui.settingsToggleBtn) ui.settingsToggleBtn.focus();
        }
      });
    }

    // Header (draggable)
    const header = makeEl('div', 'yk-sp-header');
    const headerLeft = makeEl('div', 'yk-sp-header-left');
    const title = makeEl('span', 'yk-sp-title', 'Settings');
    const headerActiveWrap = makeEl('span', 'yk-sp-header-active');
    const headerDot = makeEl('span', 'yk-sp-dot');
    const headerActiveText = makeEl('span', 'yk-sp-header-active-text', 'No provider');
    headerActiveWrap.appendChild(headerDot);
    headerActiveWrap.appendChild(headerActiveText);
    headerLeft.appendChild(title);
    headerLeft.appendChild(headerActiveWrap);

    const headerRight = makeEl('div', 'yk-sp-header-right');
    const statusMsg = makeEl('span', 'yk-sp-status-msg');
    statusMsg.setAttribute('role', 'status');
    statusMsg.setAttribute('aria-live', 'polite');

    const closeBtn = makeEl('button', 'yk-sp-close-btn', '×');
    closeBtn.type = 'button';
    closeBtn.title = 'Close settings';
    closeBtn.setAttribute('aria-label', 'Close settings');
    closeBtn.addEventListener('click', () => setSettingsOpen(false));

    headerRight.appendChild(statusMsg);
    headerRight.appendChild(closeBtn);
    header.appendChild(headerLeft);
    header.appendChild(headerRight);

    // Header drag behavior within viewport bounds
    header.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      if (e.target && e.target.closest && e.target.closest('button')) return;
      const rect = panel.getBoundingClientRect();
      const offsetX = e.clientX - rect.left;
      const offsetY = e.clientY - rect.top;
      header.classList.add('dragging');
      settingsDraggedPosition = { left: rect.left, top: rect.top };

      const onMove = (moveEvent) => {
        const curRect = panel.getBoundingClientRect();
        const maxLeft = Math.max(8, window.innerWidth - curRect.width - 8);
        const maxTop = Math.max(8, window.innerHeight - curRect.height - 8);
        const nextLeft = Math.min(maxLeft, Math.max(8, moveEvent.clientX - offsetX));
        const nextTop = Math.min(maxTop, Math.max(8, moveEvent.clientY - offsetY));
        settingsDraggedPosition = { left: nextLeft, top: nextTop };
        panel.style.right = 'auto';
        panel.style.bottom = 'auto';
        panel.style.left = `${nextLeft}px`;
        panel.style.top = `${nextTop}px`;
      };

      const onUp = () => {
        header.classList.remove('dragging');
        window.removeEventListener('mousemove', onMove, true);
        window.removeEventListener('mouseup', onUp, true);
      };

      window.addEventListener('mousemove', onMove, true);
      window.addEventListener('mouseup', onUp, true);
      e.preventDefault();
    });

    // Tabs bar
    const tabsBar = makeEl('div', 'yk-sp-tabs');
    tabsBar.setAttribute('role', 'tablist');
    const tabDefs = [
      { key: 'providers', label: 'Providers' },
      { key: 'autorun', label: 'Auto-Run' },
      { key: 'budget', label: 'Budget' },
      { key: 'logs', label: 'Logs' },
    ];
    const tabBtns = {};
    for (const def of tabDefs) {
      const btn = makeEl('button', `yk-sp-tab-btn${def.key === activeSettingsTab ? ' active' : ''}`, def.label);
      btn.type = 'button';
      btn.setAttribute('role', 'tab');
      btn.setAttribute('aria-selected', String(def.key === activeSettingsTab));
      btn.addEventListener('click', () => setSettingsTab(def.key, true));
      tabBtns[def.key] = btn;
      tabsBar.appendChild(btn);
    }

    // Body container
    const body = makeEl('div', 'yk-sp-body');

    // ==================== TAB 1: PROVIDERS ====================
    const paneProviders = makeEl('div', 'yk-sp-pane');

    // Active provider strip
    const activeStrip = makeEl('div', 'yk-sp-active-strip');
    const activeStripInfo = makeEl('div', 'yk-sp-active-strip-info');
    const spActiveDot = makeEl('span', 'yk-sp-dot');
    const spActivePrefix = makeEl('span', 'yk-sp-active-prefix', 'Active:');
    const spActiveLabel = makeEl('span', 'yk-sp-active-text', 'None configured');
    activeStripInfo.appendChild(spActiveDot);
    activeStripInfo.appendChild(spActivePrefix);
    activeStripInfo.appendChild(spActiveLabel);

    const spNextProviderBtn = makeEl('button', 'yk-sp-chip-btn', 'Next ↻');
    spNextProviderBtn.type = 'button';
    spNextProviderBtn.title = 'Force-switch to the next enabled provider';
    spNextProviderBtn.addEventListener('click', async () => {
      try {
        const res = await sendRuntimeMessage({ type: 'NEXT_ACTIVE_PROFILE' });
        if (res && res.ok && res.profile) {
          showSettingsStatus(`Active: ${res.profile.name}`);
        } else {
          showSettingsStatus(res?.error || 'No backup provider', 'warn');
        }
      } catch (err) {
        showSettingsStatus(err?.message || 'Switch failed', 'error');
      }
    });

    activeStrip.appendChild(activeStripInfo);
    activeStrip.appendChild(spNextProviderBtn);
    paneProviders.appendChild(activeStrip);

    // Providers card
    const provCard = makeEl('div', 'yk-sp-card');
    const provHeader = makeEl('div', 'yk-sp-section-header');
    const provTitleGrp = makeEl('div', 'yk-sp-title-group');
    provTitleGrp.appendChild(makeEl('h3', 'yk-sp-section-title', 'Providers'));
    const spProvidersCountBadge = makeEl('span', 'yk-sp-count-badge', '0');
    provTitleGrp.appendChild(spProvidersCountBadge);

    const provToolbar = makeEl('div', 'yk-sp-toolbar');
    const spResetStatusesBtn = makeEl('button', 'yk-sp-subtle-btn', 'Reset Statuses');
    spResetStatusesBtn.type = 'button';
    spResetStatusesBtn.title = 'Clear all cooldowns, errors, and invalid statuses';
    spResetStatusesBtn.addEventListener('click', async () => {
      try {
        const res = await sendRuntimeMessage({ type: 'RESET_PROFILE_STATUSES' });
        if (res && res.ok) {
          showSettingsStatus('Statuses reset');
        } else {
          showSettingsStatus(res?.error || 'Reset failed', 'error');
        }
      } catch (err) {
        showSettingsStatus(err?.message || 'Reset failed', 'error');
      }
    });

    const spAddProviderBtn = makeEl('button', 'yk-sp-accent-btn', '+ Add Provider');
    spAddProviderBtn.type = 'button';
    spAddProviderBtn.addEventListener('click', () => {
      void openSettingsProviderForm(null);
    });

    provToolbar.appendChild(spResetStatusesBtn);
    provToolbar.appendChild(spAddProviderBtn);
    provHeader.appendChild(provTitleGrp);
    provHeader.appendChild(provToolbar);
    provCard.appendChild(provHeader);

    // Test-mode / Auto-Switch Lock bar
    const testBar = makeEl('div', 'yk-sp-test-bar');
    const spLockAutoSwitchPill = makeEl('label', 'yk-sp-lock-pill');
    spLockAutoSwitchPill.title = 'Test mode: never auto-switch to other APIs on error or images';
    const spLockAutoSwitchCb = makeEl('input', '');
    spLockAutoSwitchCb.type = 'checkbox';
    spLockAutoSwitchCb.checked = currentProfilesStore.disableAutoSwitch === true;
    spLockAutoSwitchCb.addEventListener('change', async () => {
      const nextDisabled = spLockAutoSwitchCb.checked;
      spLockAutoSwitchPill.classList.toggle('is-locked', nextDisabled);
      try {
        const res = await sendRuntimeMessage({
          type: 'SET_AUTO_SWITCH_DISABLED',
          disabled: nextDisabled,
        });
        if (res && res.ok) {
          showSettingsStatus(
            nextDisabled ? '🔒 Auto-Switch locked' : '🔓 Auto-Switch unlocked',
            nextDisabled ? 'warn' : 'success'
          );
        } else {
          spLockAutoSwitchCb.checked = !nextDisabled;
          spLockAutoSwitchPill.classList.toggle('is-locked', !nextDisabled);
          showSettingsStatus(res?.error || 'Update failed', 'error');
        }
      } catch (err) {
        spLockAutoSwitchCb.checked = !nextDisabled;
        spLockAutoSwitchPill.classList.toggle('is-locked', !nextDisabled);
        showSettingsStatus(err?.message || 'Update failed', 'error');
      }
    });
    const spLockText = makeEl('span', '', '🔒 Lock Active (No Auto-Switch)');
    spLockAutoSwitchPill.appendChild(spLockAutoSwitchCb);
    spLockAutoSwitchPill.appendChild(spLockText);

    const spEnableAllBtn = makeEl('button', 'yk-sp-subtle-btn', 'Enable All');
    spEnableAllBtn.type = 'button';
    spEnableAllBtn.title = 'Re-enable all provider profiles';
    spEnableAllBtn.addEventListener('click', async () => {
      spEnableAllBtn.disabled = true;
      try {
        const res = await sendRuntimeMessage({ type: 'ENABLE_ALL_PROFILES' });
        if (res && res.ok) {
          showSettingsStatus('All providers enabled');
        } else {
          showSettingsStatus(res?.error || 'Failed to enable all', 'error');
        }
      } catch (err) {
        showSettingsStatus(err?.message || 'Failed to enable all', 'error');
      } finally {
        renderSettingsActiveStrip();
      }
    });

    testBar.appendChild(spLockAutoSwitchPill);
    testBar.appendChild(spEnableAllBtn);
    provCard.appendChild(testBar);

    // List view
    const spProvidersListView = makeEl('div', '');
    const spProvidersList = makeEl('div', 'yk-sp-providers-list');
    spProvidersList.setAttribute('role', 'list');
    const spProvidersEmptyState = makeEl('div', 'yk-sp-empty yk-sp-hidden');
    spProvidersEmptyState.appendChild(
      makeEl(
        'p',
        'yk-sp-empty-text',
        'No providers configured yet. Click + Add Provider or connect your browser Gemini session in one click.'
      )
    );
    const spQuickConnectGeminiWebBtn = makeEl(
      'button',
      'yk-sp-quick-connect-btn',
      '+ Connect Browser Gemini (Free, No Key)'
    );
    spQuickConnectGeminiWebBtn.type = 'button';
    spQuickConnectGeminiWebBtn.addEventListener('click', handleSettingsQuickConnectGeminiWeb);
    spProvidersEmptyState.appendChild(spQuickConnectGeminiWebBtn);
    spProvidersListView.appendChild(spProvidersList);
    spProvidersListView.appendChild(spProvidersEmptyState);
    provCard.appendChild(spProvidersListView);

    // Add / Edit Provider Form
    const spProviderForm = makeEl('form', 'yk-sp-form yk-sp-hidden');
    spProviderForm.setAttribute('novalidate', '');
    spProviderForm.addEventListener('submit', handleSettingsSaveProviderForm);

    const formHeader = makeEl('div', 'yk-sp-form-header');
    const spProviderFormTitle = makeEl('span', 'yk-sp-form-title', 'Add Provider');
    const spCancelProviderTopBtn = makeEl('button', 'yk-sp-row-icon-btn', '×');
    spCancelProviderTopBtn.type = 'button';
    spCancelProviderTopBtn.setAttribute('aria-label', 'Cancel');
    spCancelProviderTopBtn.addEventListener('click', closeSettingsProviderForm);
    formHeader.appendChild(spProviderFormTitle);
    formHeader.appendChild(spCancelProviderTopBtn);
    spProviderForm.appendChild(formHeader);

    // Row 1: Provider preset + Display Name
    const row1 = makeEl('div', 'yk-sp-form-row-2');
    const fType = makeEl('div', 'yk-sp-field');
    fType.appendChild(makeEl('label', '', 'Provider'));
    const spFormProviderType = makeEl('select', '');
    spFormProviderType.addEventListener('change', () => {
      applySettingsPresetToForm(spFormProviderType.value, { keepApiKey: true });
    });
    fType.appendChild(spFormProviderType);

    const fName = makeEl('div', 'yk-sp-field');
    fName.appendChild(makeEl('label', '', 'Display Name'));
    const spFormProviderName = makeEl('input', '');
    spFormProviderName.type = 'text';
    spFormProviderName.placeholder = 'e.g. Gemini Backup';
    spFormProviderName.autocomplete = 'off';
    spFormProviderName.spellcheck = false;
    fName.appendChild(spFormProviderName);

    row1.appendChild(fType);
    row1.appendChild(fName);
    spProviderForm.appendChild(row1);

    // API Key row
    const fKey = makeEl('div', 'yk-sp-field');
    const keyLabelRow = makeEl('div', 'yk-sp-label-row');
    keyLabelRow.appendChild(makeEl('label', '', 'API Key'));
    const keyActions = makeEl('div', 'yk-sp-key-actions');
    const spProviderKeyHint = makeEl('span', 'yk-sp-key-hint yk-sp-hidden');
    const spProviderKeyLink = makeEl('a', 'yk-sp-key-link yk-sp-hidden', 'Get API Key ↗');
    spProviderKeyLink.target = '_blank';
    spProviderKeyLink.rel = 'noopener noreferrer';
    keyActions.appendChild(spProviderKeyHint);
    keyActions.appendChild(spProviderKeyLink);
    keyLabelRow.appendChild(keyActions);
    fKey.appendChild(keyLabelRow);

    const keyInputWrap = makeEl('div', 'yk-sp-input-action');
    const spFormApiKey = makeEl('input', '');
    spFormApiKey.type = 'password';
    spFormApiKey.placeholder = 'Paste API key...';
    spFormApiKey.autocomplete = 'off';
    spFormApiKey.spellcheck = false;

    const spToggleFormKeyBtn = makeEl('button', 'yk-sp-secondary-btn', 'Show');
    spToggleFormKeyBtn.type = 'button';
    spToggleFormKeyBtn.setAttribute('aria-pressed', 'false');
    spToggleFormKeyBtn.addEventListener('click', () => {
      const hidden = spFormApiKey.type === 'password';
      spFormApiKey.type = hidden ? 'text' : 'password';
      spToggleFormKeyBtn.textContent = hidden ? 'Hide' : 'Show';
      spToggleFormKeyBtn.setAttribute('aria-pressed', String(hidden));
    });
    keyInputWrap.appendChild(spFormApiKey);
    keyInputWrap.appendChild(spToggleFormKeyBtn);
    fKey.appendChild(keyInputWrap);
    spProviderForm.appendChild(fKey);

    // Browser Session block (for gemini_web)
    const spFormBrowserSessionSection = makeEl('div', 'yk-sp-browser-session-box yk-sp-hidden');
    spFormBrowserSessionSection.appendChild(makeEl('div', 'yk-sp-browser-session-title', 'Browser Session'));

    const fAccSelect = makeEl('div', 'yk-sp-field');
    fAccSelect.appendChild(makeEl('label', '', 'Google Account'));
    const accSelectWrap = makeEl('div', 'yk-sp-input-action');
    const spFormAccountSelect = makeEl('select', '');
    const defaultAccOpt = makeEl('option', '', '— Нажмите «Найти аккаунты» —');
    defaultAccOpt.value = '';
    spFormAccountSelect.appendChild(defaultAccOpt);
    const spScanGeminiAccountsBtn = makeEl('button', 'yk-sp-secondary-btn', 'Найти аккаунты');
    spScanGeminiAccountsBtn.type = 'button';
    spScanGeminiAccountsBtn.title = 'Scan logged-in Google/Gmail accounts in this browser';
    spScanGeminiAccountsBtn.addEventListener('click', handleSettingsScanGeminiAccounts);
    accSelectWrap.appendChild(spFormAccountSelect);
    accSelectWrap.appendChild(spScanGeminiAccountsBtn);
    fAccSelect.appendChild(accSelectWrap);
    const spGeminiAccountScanStatus = makeEl('p', 'yk-sp-hint yk-sp-hidden');
    spGeminiAccountScanStatus.setAttribute('role', 'status');
    spGeminiAccountScanStatus.setAttribute('aria-live', 'polite');
    fAccSelect.appendChild(spGeminiAccountScanStatus);
    spFormBrowserSessionSection.appendChild(fAccSelect);

    const fAccIdx = makeEl('div', 'yk-sp-field');
    fAccIdx.appendChild(makeEl('label', '', 'Manual Account Index (0–9)'));
    const spFormAccountIndex = makeEl('input', '');
    spFormAccountIndex.type = 'number';
    spFormAccountIndex.min = '0';
    spFormAccountIndex.max = '9';
    spFormAccountIndex.step = '1';
    spFormAccountIndex.value = '0';
    spFormAccountIndex.style.maxWidth = '90px';
    fAccIdx.appendChild(spFormAccountIndex);
    fAccIdx.appendChild(makeEl('span', 'yk-sp-hint', 'Запасной вариант: 0 = /u/0, 1 = /u/1'));
    spFormBrowserSessionSection.appendChild(fAccIdx);

    spFormAccountSelect.addEventListener('change', () => {
      const val = spFormAccountSelect.value;
      if (val === '') return;
      const idx = normalizeAccountIndexLocal(val);
      spFormAccountIndex.value = String(idx);
      const matched = settingsScannedGeminiAccounts.find((a) => a.accountIndex === idx);
      const email =
        matched && typeof matched.email === 'string' && matched.email.includes('@')
          ? matched.email.trim()
          : '';
      settingsFormAccountEmail = email;
      settingsFormAccountTier =
        matched && typeof matched.planTier === 'string' ? matched.planTier.trim() : '';
      if (email) {
        maybeAutoSuggestSettingsGeminiName(email);
      }
      if (isGeminiWebProviderType(spFormProviderType.value)) {
        renderSettingsFormModelOptions('gemini_web', {
          filter: '',
          preferredValue: spFormModelSelect.value,
          accountIndex: idx,
        });
        void handleSettingsFetchModels();
      }
    });

    const syncSettingsManualAccountIndex = () => {
      const idx = normalizeAccountIndexLocal(spFormAccountIndex.value);
      const matched = settingsScannedGeminiAccounts.find((a) => a.accountIndex === idx);
      settingsFormAccountEmail =
        matched && typeof matched.email === 'string' && matched.email.includes('@')
          ? matched.email.trim()
          : '';
      settingsFormAccountTier =
        matched && typeof matched.planTier === 'string' ? matched.planTier.trim() : '';
      renderSettingsGeminiAccountDropdown(idx);
      if (settingsFormAccountEmail) {
        maybeAutoSuggestSettingsGeminiName(settingsFormAccountEmail);
      }
      if (isGeminiWebProviderType(spFormProviderType.value)) {
        renderSettingsFormModelOptions('gemini_web', {
          filter: '',
          preferredValue: spFormModelSelect.value,
          accountIndex: idx,
        });
      }
    };
    spFormAccountIndex.addEventListener('input', syncSettingsManualAccountIndex);
    spFormAccountIndex.addEventListener('change', syncSettingsManualAccountIndex);

    const autoDelWrap = makeEl('div', 'yk-sp-browser-session-check-wrap');
    const autoDelLabel = makeEl('label', 'yk-sp-check-label');
    const spFormAutoDeleteChat = makeEl('input', 'yk-sp-cb');
    spFormAutoDeleteChat.type = 'checkbox';
    spFormAutoDeleteChat.checked = true;
    autoDelLabel.appendChild(spFormAutoDeleteChat);
    autoDelLabel.appendChild(makeEl('span', '', 'Temporary chat & auto-delete'));
    autoDelWrap.appendChild(autoDelLabel);
    autoDelWrap.appendChild(makeEl('span', 'yk-sp-hint', 'Не сохранять разовые запросы в историю Gemini'));
    spFormBrowserSessionSection.appendChild(autoDelWrap);

    const sessionActions = makeEl('div', 'yk-sp-browser-session-actions');
    const spCheckGeminiSessionBtn = makeEl('button', 'yk-sp-secondary-btn', 'Check Google Session');
    spCheckGeminiSessionBtn.type = 'button';
    spCheckGeminiSessionBtn.addEventListener('click', handleSettingsCheckGeminiSession);
    sessionActions.appendChild(spCheckGeminiSessionBtn);
    spFormBrowserSessionSection.appendChild(sessionActions);

    const spGeminiSessionStatus = makeEl('p', 'yk-sp-hint yk-sp-hidden');
    spGeminiSessionStatus.setAttribute('role', 'status');
    spGeminiSessionStatus.setAttribute('aria-live', 'polite');
    spFormBrowserSessionSection.appendChild(spGeminiSessionStatus);

    spProviderForm.appendChild(spFormBrowserSessionSection);

    // Base URL row (always visible & editable)
    const fBase = makeEl('div', 'yk-sp-field');
    const baseLabelRow = makeEl('div', 'yk-sp-label-row');
    baseLabelRow.appendChild(makeEl('label', '', 'Base URL'));
    const spToggleBaseUrlBtn = makeEl('button', 'yk-sp-link-btn yk-sp-hidden', 'Hide');
    spToggleBaseUrlBtn.type = 'button';
    spToggleBaseUrlBtn.addEventListener('click', () => {
      settingsFormBaseUrlExpanded = false;
      updateSettingsBaseUrlVisibility(spFormProviderType.value);
    });
    baseLabelRow.appendChild(spToggleBaseUrlBtn);
    fBase.appendChild(baseLabelRow);

    const spFormBaseUrlInputWrap = makeEl('div', '');
    const spFormBaseUrl = makeEl('input', '');
    spFormBaseUrl.type = 'text';
    spFormBaseUrl.placeholder = 'https://api.example.com/v1';
    spFormBaseUrl.autocomplete = 'off';
    spFormBaseUrl.spellcheck = false;
    spFormBaseUrl.addEventListener('input', () => {
      spFormBaseUrlPreview.textContent = spFormBaseUrl.value.trim();
    });
    spFormBaseUrlInputWrap.appendChild(spFormBaseUrl);

    const spFormBaseUrlCollapsedHint = makeEl('div', 'yk-sp-collapsed-url yk-sp-hidden');
    const spFormBaseUrlPreview = makeEl('span', 'yk-sp-mono-truncate');
    const spExpandBaseUrlBtn = makeEl('button', 'yk-sp-link-btn', 'Edit URL');
    spExpandBaseUrlBtn.type = 'button';
    spExpandBaseUrlBtn.addEventListener('click', () => {
      settingsFormBaseUrlExpanded = true;
      updateSettingsBaseUrlVisibility(spFormProviderType.value);
      spFormBaseUrl.focus();
    });
    spFormBaseUrlCollapsedHint.appendChild(spFormBaseUrlPreview);
    spFormBaseUrlCollapsedHint.appendChild(spExpandBaseUrlBtn);

    fBase.appendChild(spFormBaseUrlInputWrap);
    fBase.appendChild(spFormBaseUrlCollapsedHint);
    spProviderForm.appendChild(fBase);

    // Model selector row
    const fModel = makeEl('div', 'yk-sp-field');
    const modelLabelRow = makeEl('div', 'yk-sp-label-row');
    modelLabelRow.appendChild(makeEl('label', '', 'Model'));
    const spFormSelectedModelPreview = makeEl('span', 'yk-sp-mono-hint');
    modelLabelRow.appendChild(spFormSelectedModelPreview);
    fModel.appendChild(modelLabelRow);

    const modelSelectWrap = makeEl('div', 'yk-sp-input-action');
    const spFormModelSelect = makeEl('select', '');
    spFormModelSelect.addEventListener('change', () => {
      if (spFormModelSelect.value) {
        spFormCustomModelInput.value = '';
      }
      updateSettingsSelectedModelPreview();
    });
    const spFormFetchModelsBtn = makeEl('button', 'yk-sp-secondary-btn', 'Fetch Models');
    spFormFetchModelsBtn.type = 'button';
    spFormFetchModelsBtn.title = 'Fetch available models from this provider API';
    spFormFetchModelsBtn.addEventListener('click', handleSettingsFetchModels);
    modelSelectWrap.appendChild(spFormModelSelect);
    modelSelectWrap.appendChild(spFormFetchModelsBtn);
    fModel.appendChild(modelSelectWrap);

    const spFormCustomModelInput = makeEl('input', '');
    spFormCustomModelInput.type = 'text';
    spFormCustomModelInput.placeholder = 'Filter list or enter custom model ID...';
    spFormCustomModelInput.autocomplete = 'off';
    spFormCustomModelInput.spellcheck = false;
    spFormCustomModelInput.addEventListener('input', () => {
      renderSettingsFormModelOptions(spFormProviderType.value, {
        filter: spFormCustomModelInput.value,
        preferredValue: spFormModelSelect.value,
      });
      updateSettingsSelectedModelPreview();
    });
    fModel.appendChild(spFormCustomModelInput);

    const spFormGeminiWebReasoningHint = makeEl(
      'p',
      'yk-sp-hint yk-sp-hidden',
      'В веб-версии глубина рассуждений зависит от выбранной модели (Авто / Helium / Neon).'
    );
    fModel.appendChild(spFormGeminiWebReasoningHint);

    const spFormFetchStatus = makeEl('p', 'yk-sp-hint yk-sp-hidden');
    spFormFetchStatus.setAttribute('role', 'status');
    fModel.appendChild(spFormFetchStatus);
    spProviderForm.appendChild(fModel);

    // Reasoning + Vision
    const rowRV = makeEl('div', 'yk-sp-form-row-2 align-end');
    const fReason = makeEl('div', 'yk-sp-field');
    fReason.appendChild(makeEl('label', '', 'Reasoning Level'));
    const spFormReasoningLevel = makeEl('select', '');
    for (const [val, lbl] of [
      ['default', 'Default (off)'],
      ['low', 'low'],
      ['medium', 'medium'],
      ['high', 'high'],
      ['xhigh', 'xhigh'],
    ]) {
      const opt = makeEl('option', '', lbl);
      opt.value = val;
      spFormReasoningLevel.appendChild(opt);
    }
    fReason.appendChild(spFormReasoningLevel);

    const visionLabel = makeEl('label', 'yk-sp-checkbox-box');
    visionLabel.title = 'When unchecked, this text-only provider is skipped on tasks with images.';
    const spFormSupportsVision = makeEl('input', 'yk-sp-cb');
    spFormSupportsVision.type = 'checkbox';
    visionLabel.appendChild(spFormSupportsVision);
    visionLabel.appendChild(makeEl('span', '', 'Supports Images / Vision 👁'));

    rowRV.appendChild(fReason);
    rowRV.appendChild(visionLabel);
    spProviderForm.appendChild(rowRV);

    // Pricing
    const rowPrice = makeEl('div', 'yk-sp-form-row-2');
    const fInPrice = makeEl('div', 'yk-sp-field');
    fInPrice.appendChild(makeEl('label', '', 'Input ($/1M)'));
    const spFormInputPrice = makeEl('input', '');
    spFormInputPrice.type = 'text';
    spFormInputPrice.inputMode = 'decimal';
    spFormInputPrice.value = '0';
    spFormInputPrice.placeholder = '0';
    spFormInputPrice.autocomplete = 'off';
    spFormInputPrice.spellcheck = false;
    fInPrice.appendChild(spFormInputPrice);

    const fOutPrice = makeEl('div', 'yk-sp-field');
    fOutPrice.appendChild(makeEl('label', '', 'Output ($/1M)'));
    const spFormOutputPrice = makeEl('input', '');
    spFormOutputPrice.type = 'text';
    spFormOutputPrice.inputMode = 'decimal';
    spFormOutputPrice.value = '0';
    spFormOutputPrice.placeholder = '0';
    spFormOutputPrice.autocomplete = 'off';
    spFormOutputPrice.spellcheck = false;
    fOutPrice.appendChild(spFormOutputPrice);

    rowPrice.appendChild(fInPrice);
    rowPrice.appendChild(fOutPrice);
    spProviderForm.appendChild(rowPrice);

    const spFormErrorHint = makeEl('p', 'yk-sp-hint error yk-sp-hidden');
    spFormErrorHint.setAttribute('role', 'alert');
    spProviderForm.appendChild(spFormErrorHint);

    const formActions = makeEl('div', 'yk-sp-form-actions');
    const spCancelProviderBtn = makeEl('button', 'yk-sp-secondary-btn', 'Cancel');
    spCancelProviderBtn.type = 'button';
    spCancelProviderBtn.addEventListener('click', closeSettingsProviderForm);
    const spSaveProviderBtn = makeEl('button', 'yk-sp-primary-btn', 'Save Provider');
    spSaveProviderBtn.type = 'submit';
    formActions.appendChild(spCancelProviderBtn);
    formActions.appendChild(spSaveProviderBtn);
    spProviderForm.appendChild(formActions);

    provCard.appendChild(spProviderForm);
    paneProviders.appendChild(provCard);

    // ==================== TAB 2: AUTO-RUN ====================
    const paneAutoRun = makeEl('div', 'yk-sp-pane yk-sp-hidden');
    const arCard = makeEl('div', 'yk-sp-card');

    const arHeader = makeEl('div', 'yk-sp-section-header');
    arHeader.appendChild(makeEl('h3', 'yk-sp-section-title', 'Auto-Run Test (Autopilot)'));
    arCard.appendChild(arHeader);

    const arControlsRow = makeEl('div', 'yk-sp-autorun-row');
    const spAutoRunToggleBtn = makeEl('button', 'yk-sp-autorun-toggle-btn', '▶ Start Auto-Run');
    spAutoRunToggleBtn.type = 'button';
    spAutoRunToggleBtn.addEventListener('click', toggleSettingsAutoRun);
    const spAutoRunStatusBadge = makeEl('span', 'yk-sp-autorun-badge idle', 'Idle');
    spAutoRunStatusBadge.setAttribute('role', 'status');
    spAutoRunStatusBadge.setAttribute('aria-live', 'polite');
    arControlsRow.appendChild(spAutoRunToggleBtn);
    arControlsRow.appendChild(spAutoRunStatusBadge);
    arCard.appendChild(arControlsRow);

    // Timing & RPM grid
    const arGrid1 = makeEl('div', 'yk-sp-grid-3');
    const mkNumField = (labelText, min, max, defaultVal, hintText = '') => {
      const wrap = makeEl('div', 'yk-sp-compact-field');
      wrap.appendChild(makeEl('label', '', labelText));
      const inp = makeEl('input', '');
      inp.type = 'number';
      inp.min = String(min);
      inp.max = String(max);
      inp.step = '1';
      inp.value = String(defaultVal);
      wrap.appendChild(inp);
      if (hintText) wrap.appendChild(makeEl('span', 'yk-sp-field-micro-hint', hintText));
      return { wrap, inp };
    };

    const fMin = mkNumField('Min sec', 3, 600, DEFAULT_AUTORUN_SETTINGS.minSec);
    const fMax = mkNumField('Max sec', 3, 600, DEFAULT_AUTORUN_SETTINGS.maxSec);
    const fRpm = mkNumField('Max tasks/min', 1, 60, DEFAULT_AUTORUN_SETTINGS.maxPerMin, 'Gemini Free: 4–5');
    arGrid1.appendChild(fMin.wrap);
    arGrid1.appendChild(fMax.wrap);
    arGrid1.appendChild(fRpm.wrap);
    arCard.appendChild(arGrid1);

    // Retry backoff grid
    const arGrid2 = makeEl('div', 'yk-sp-grid-3');
    const fRounds = mkNumField('Retry rounds', 1, 15, DEFAULT_AUTORUN_SETTINGS.maxApiRetryRounds);
    const fFirstW = mkNumField('First wait (s)', 5, 300, DEFAULT_AUTORUN_SETTINGS.baseRetryDelaySec);
    const fMaxW = mkNumField('Max wait (s)', 30, 1800, DEFAULT_AUTORUN_SETTINGS.maxRetryDelaySec);
    arGrid2.appendChild(fRounds.wrap);
    arGrid2.appendChild(fFirstW.wrap);
    arGrid2.appendChild(fMaxW.wrap);
    arCard.appendChild(arGrid2);

    const spAutoRunRetrySchedulePreview = makeEl('p', 'yk-sp-schedule-hint', '');
    spAutoRunRetrySchedulePreview.setAttribute('aria-live', 'polite');
    arCard.appendChild(spAutoRunRetrySchedulePreview);

    for (const inp of [fMin.inp, fMax.inp, fRpm.inp, fRounds.inp, fFirstW.inp, fMaxW.inp]) {
      inp.addEventListener('change', persistSettingsAutoRunFromInputs);
      inp.addEventListener('blur', persistSettingsAutoRunFromInputs);
    }
    for (const inp of [fRounds.inp, fFirstW.inp, fMaxW.inp]) {
      inp.addEventListener('input', () => {
        const previewSettings = normalizeAutoRunSettings({
          ...currentAutoRunSettings,
          maxApiRetryRounds: fRounds.inp.value,
          baseRetryDelaySec: fFirstW.inp.value,
          maxRetryDelaySec: fMaxW.inp.value,
        });
        renderSettingsRetrySchedulePreview(previewSettings);
      });
    }

    // Checkboxes
    const arChecks = makeEl('div', 'yk-sp-checks');
    const mkCheck = (text, checked) => {
      const lbl = makeEl('label', 'yk-sp-check-label');
      const cb = makeEl('input', 'yk-sp-cb');
      cb.type = 'checkbox';
      cb.checked = checked;
      cb.addEventListener('change', persistSettingsAutoRunFromInputs);
      lbl.appendChild(cb);
      lbl.appendChild(makeEl('span', '', text));
      return { lbl, cb };
    };
    const cStopErr = mkCheck('Stop on fill error', true);
    const cAutoFinish = mkCheck('Auto-click Finish Test', false);
    const cSkipUnsolv = mkCheck('Skip unsolvable tasks & warn at end', true);
    arChecks.appendChild(cStopErr.lbl);
    arChecks.appendChild(cAutoFinish.lbl);
    arChecks.appendChild(cSkipUnsolv.lbl);
    arCard.appendChild(arChecks);

    // Solved memory row with inline confirmation
    const memRow = makeEl('div', 'yk-sp-memory-row');
    const spAutoRunMemorySummary = makeEl('span', 'yk-sp-memory-text', 'Remembered: 0 solved, 0 failed');
    const spResetSolvedBtn = makeEl('button', 'yk-sp-subtle-btn danger-hover', 'Reset Solved');
    spResetSolvedBtn.type = 'button';
    spResetSolvedBtn.title = 'Clear remembered solved and failed tasks';
    spResetSolvedBtn.addEventListener('click', () => {
      settingsConfirmResetSolved = true;
      syncResetSolvedConfirmUI();
    });

    const spResetSolvedConfirmWrap = makeEl('span', 'yk-sp-confirm-wrap yk-sp-hidden');
    spResetSolvedConfirmWrap.appendChild(makeEl('span', 'yk-sp-confirm-label', 'Clear all?'));
    const spResetSolvedConfirmYesBtn = makeEl('button', 'yk-sp-danger-btn', 'Yes');
    spResetSolvedConfirmYesBtn.type = 'button';
    spResetSolvedConfirmYesBtn.addEventListener('click', confirmClearSolvedMemory);
    const spResetSolvedConfirmCancelBtn = makeEl('button', 'yk-sp-subtle-btn', 'Cancel');
    spResetSolvedConfirmCancelBtn.type = 'button';
    spResetSolvedConfirmCancelBtn.addEventListener('click', () => {
      settingsConfirmResetSolved = false;
      syncResetSolvedConfirmUI();
    });
    spResetSolvedConfirmWrap.appendChild(spResetSolvedConfirmYesBtn);
    spResetSolvedConfirmWrap.appendChild(spResetSolvedConfirmCancelBtn);

    memRow.appendChild(spAutoRunMemorySummary);
    memRow.appendChild(spResetSolvedBtn);
    memRow.appendChild(spResetSolvedConfirmWrap);
    arCard.appendChild(memRow);
    paneAutoRun.appendChild(arCard);

    // ==================== TAB 3: BUDGET ====================
    const paneBudget = makeEl('div', 'yk-sp-pane yk-sp-hidden');
    const bCard = makeEl('div', 'yk-sp-card');

    const bHeader = makeEl('div', 'yk-sp-section-header');
    const bTitleGrp = makeEl('div', 'yk-sp-title-group');
    bTitleGrp.appendChild(makeEl('h3', 'yk-sp-section-title', 'Budget'));
    const spRemainingDisplay = makeEl('span', 'yk-sp-balance-inline', '$10.00 / $10.00');
    bTitleGrp.appendChild(spRemainingDisplay);
    const spResetSpentBtn = makeEl('button', 'yk-sp-text-danger-btn', 'Reset Spent');
    spResetSpentBtn.type = 'button';
    spResetSpentBtn.addEventListener('click', resetSettingsBudgetSpent);
    bHeader.appendChild(bTitleGrp);
    bHeader.appendChild(spResetSpentBtn);
    bCard.appendChild(bHeader);

    const spBudgetProgressBar = makeEl('div', 'yk-sp-progress-track');
    spBudgetProgressBar.setAttribute('role', 'progressbar');
    spBudgetProgressBar.setAttribute('aria-valuemin', '0');
    spBudgetProgressBar.setAttribute('aria-valuemax', '100');
    spBudgetProgressBar.setAttribute('aria-valuenow', '0');
    const spBudgetProgressFill = makeEl('div', 'yk-sp-progress-fill');
    spBudgetProgressBar.appendChild(spBudgetProgressFill);
    bCard.appendChild(spBudgetProgressBar);

    const statsRow = makeEl('div', 'yk-sp-stats-row');
    const mkStat = (labelText, initVal) => {
      const pill = makeEl('div', 'yk-sp-stat-pill');
      pill.appendChild(makeEl('span', 'yk-sp-stat-label', labelText));
      const val = makeEl('span', 'yk-sp-stat-value', initVal);
      pill.appendChild(val);
      return { pill, val };
    };
    const stSpent = mkStat('Total Spent', '$0.0000');
    const stReqs = mkStat('Requests', '0');
    const stLast = mkStat('Last Cost', '$0.0000');
    statsRow.appendChild(stSpent.pill);
    statsRow.appendChild(stReqs.pill);
    statsRow.appendChild(stLast.pill);
    bCard.appendChild(statsRow);

    const bInputsRow = makeEl('div', 'yk-sp-budget-inputs');
    const fRem = makeEl('div', 'yk-sp-compact-field');
    fRem.appendChild(makeEl('label', '', 'Remaining ($)'));
    const spRemainingBudgetInput = makeEl('input', '');
    spRemainingBudgetInput.type = 'text';
    spRemainingBudgetInput.inputMode = 'decimal';
    spRemainingBudgetInput.value = '10.00';
    spRemainingBudgetInput.placeholder = '10.00';
    spRemainingBudgetInput.autocomplete = 'off';
    spRemainingBudgetInput.spellcheck = false;
    fRem.appendChild(spRemainingBudgetInput);

    const fMaxB = makeEl('div', 'yk-sp-compact-field');
    fMaxB.appendChild(makeEl('label', '', 'Max Budget ($)'));
    const spTotalBudgetInput = makeEl('input', '');
    spTotalBudgetInput.type = 'text';
    spTotalBudgetInput.inputMode = 'decimal';
    spTotalBudgetInput.value = '10.00';
    spTotalBudgetInput.placeholder = '10.00';
    spTotalBudgetInput.autocomplete = 'off';
    spTotalBudgetInput.spellcheck = false;
    fMaxB.appendChild(spTotalBudgetInput);

    for (const inp of [spRemainingBudgetInput, spTotalBudgetInput]) {
      inp.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          void saveSettingsBudget();
        }
      });
    }

    const spSaveBudgetBtn = makeEl('button', 'yk-sp-primary-btn', 'Save');
    spSaveBudgetBtn.type = 'button';
    spSaveBudgetBtn.addEventListener('click', saveSettingsBudget);

    bInputsRow.appendChild(fRem);
    bInputsRow.appendChild(fMaxB);
    bInputsRow.appendChild(spSaveBudgetBtn);
    bCard.appendChild(bInputsRow);

    const spBudgetErrorHint = makeEl('p', 'yk-sp-hint error yk-sp-hidden');
    spBudgetErrorHint.setAttribute('role', 'alert');
    bCard.appendChild(spBudgetErrorHint);
    paneBudget.appendChild(bCard);

    // ==================== TAB 4: LOGS ====================
    const paneLogs = makeEl('div', 'yk-sp-pane yk-sp-hidden');
    const lCard = makeEl('div', 'yk-sp-card');

    const lHeader = makeEl('div', 'yk-sp-section-header');
    const lTitleGrp = makeEl('div', 'yk-sp-title-group');
    lTitleGrp.appendChild(makeEl('h3', 'yk-sp-section-title', 'Output & Logs'));
    const spLogsCountBadge = makeEl('span', 'yk-sp-count-badge', '0');
    lTitleGrp.appendChild(spLogsCountBadge);

    const lToolbar = makeEl('div', 'yk-sp-toolbar');
    const spCopyLogsBtn = makeEl('button', 'yk-sp-subtle-btn', 'Copy Logs');
    spCopyLogsBtn.type = 'button';
    spCopyLogsBtn.addEventListener('click', copySettingsLogs);
    const spClearLogsBtn = makeEl('button', 'yk-sp-subtle-btn danger-hover', 'Clear');
    spClearLogsBtn.type = 'button';
    spClearLogsBtn.addEventListener('click', async () => {
      expandedSettingsLogIds.clear();
      try {
        await sendRuntimeMessage({ type: 'CLEAR_LOGS' });
        showSettingsStatus('Logs cleared');
      } catch (err) {
        showSettingsStatus(err?.message || 'Clear failed', 'error');
      }
    });
    lToolbar.appendChild(spCopyLogsBtn);
    lToolbar.appendChild(spClearLogsBtn);
    lHeader.appendChild(lTitleGrp);
    lHeader.appendChild(lToolbar);
    lCard.appendChild(lHeader);

    const spLogsConsole = makeEl('div', 'yk-sp-logs-console');
    spLogsConsole.setAttribute('role', 'log');
    spLogsConsole.setAttribute('aria-live', 'polite');
    lCard.appendChild(spLogsConsole);
    paneLogs.appendChild(lCard);

    body.appendChild(paneProviders);
    body.appendChild(paneAutoRun);
    body.appendChild(paneBudget);
    body.appendChild(paneLogs);

    panel.appendChild(header);
    panel.appendChild(tabsBar);
    panel.appendChild(body);
    shadow.appendChild(panel);

    window.addEventListener('resize', clampSettingsPanelPosition);

    ui.settingsPanel = panel;
    ui.settingsHeader = header;
    ui.settingsHeaderDot = headerDot;
    ui.settingsHeaderActive = headerActiveText;
    ui.settingsStatusMsg = statusMsg;
    ui.settingsCloseBtn = closeBtn;
    ui.settingsTabBtns = tabBtns;
    ui.settingsTabPanes = {
      providers: paneProviders,
      autorun: paneAutoRun,
      budget: paneBudget,
      logs: paneLogs,
    };
    ui.spActiveDot = spActiveDot;
    ui.spActiveLabel = spActiveLabel;
    ui.spNextProviderBtn = spNextProviderBtn;
    ui.spProvidersCountBadge = spProvidersCountBadge;
    ui.spLockAutoSwitchCb = spLockAutoSwitchCb;
    ui.spLockAutoSwitchPill = spLockAutoSwitchPill;
    ui.spEnableAllBtn = spEnableAllBtn;
    ui.spResetStatusesBtn = spResetStatusesBtn;
    ui.spAddProviderBtn = spAddProviderBtn;
    ui.spProvidersListView = spProvidersListView;
    ui.spProvidersList = spProvidersList;
    ui.spProvidersEmptyState = spProvidersEmptyState;
    ui.spQuickConnectGeminiWebBtn = spQuickConnectGeminiWebBtn;
    ui.spProviderForm = spProviderForm;
    ui.spProviderFormTitle = spProviderFormTitle;
    ui.spCancelProviderTopBtn = spCancelProviderTopBtn;
    ui.spCancelProviderBtn = spCancelProviderBtn;
    ui.spSaveProviderBtn = spSaveProviderBtn;
    ui.spFormProviderType = spFormProviderType;
    ui.spFormProviderName = spFormProviderName;
    ui.spFormApiKeySection = fKey;
    ui.spFormApiKey = spFormApiKey;
    ui.spProviderKeyHint = spProviderKeyHint;
    ui.spProviderKeyLink = spProviderKeyLink;
    ui.spToggleFormKeyBtn = spToggleFormKeyBtn;
    ui.spFormBrowserSessionSection = spFormBrowserSessionSection;
    ui.spFormAccountSelect = spFormAccountSelect;
    ui.spScanGeminiAccountsBtn = spScanGeminiAccountsBtn;
    ui.spGeminiAccountScanStatus = spGeminiAccountScanStatus;
    ui.spFormAccountIndex = spFormAccountIndex;
    ui.spFormAutoDeleteChat = spFormAutoDeleteChat;
    ui.spCheckGeminiSessionBtn = spCheckGeminiSessionBtn;
    ui.spGeminiSessionStatus = spGeminiSessionStatus;
    ui.spFormBaseUrlSection = fBase;
    ui.spFormBaseUrl = spFormBaseUrl;
    ui.spFormBaseUrlInputWrap = spFormBaseUrlInputWrap;
    ui.spFormBaseUrlCollapsedHint = spFormBaseUrlCollapsedHint;
    ui.spFormBaseUrlPreview = spFormBaseUrlPreview;
    ui.spExpandBaseUrlBtn = spExpandBaseUrlBtn;
    ui.spToggleBaseUrlBtn = spToggleBaseUrlBtn;
    ui.spFormModelSelect = spFormModelSelect;
    ui.spFormSelectedModelPreview = spFormSelectedModelPreview;
    ui.spFormFetchModelsBtn = spFormFetchModelsBtn;
    ui.spFormCustomModelInput = spFormCustomModelInput;
    ui.spFormFetchStatus = spFormFetchStatus;
    ui.spFormGeminiWebReasoningHint = spFormGeminiWebReasoningHint;
    ui.spFormReasoningVisionRow = rowRV;
    ui.spFormReasoningField = fReason;
    ui.spFormReasoningLevel = spFormReasoningLevel;
    ui.spFormSupportsVision = spFormSupportsVision;
    ui.spFormPricingRow = rowPrice;
    ui.spFormInputPrice = spFormInputPrice;
    ui.spFormOutputPrice = spFormOutputPrice;
    ui.spFormErrorHint = spFormErrorHint;
    ui.spAutoRunToggleBtn = spAutoRunToggleBtn;
    ui.spAutoRunStatusBadge = spAutoRunStatusBadge;
    ui.spAutoRunMinSec = fMin.inp;
    ui.spAutoRunMaxSec = fMax.inp;
    ui.spAutoRunMaxPerMin = fRpm.inp;
    ui.spAutoRunMaxApiRetryRounds = fRounds.inp;
    ui.spAutoRunBaseRetryDelaySec = fFirstW.inp;
    ui.spAutoRunMaxRetryDelaySec = fMaxW.inp;
    ui.spAutoRunRetrySchedulePreview = spAutoRunRetrySchedulePreview;
    ui.spAutoRunStopOnFillError = cStopErr.cb;
    ui.spAutoRunAutoFinishTest = cAutoFinish.cb;
    ui.spAutoRunSkipUnsolvableTasks = cSkipUnsolv.cb;
    ui.spAutoRunMemorySummary = spAutoRunMemorySummary;
    ui.spResetSolvedBtn = spResetSolvedBtn;
    ui.spResetSolvedConfirmWrap = spResetSolvedConfirmWrap;
    ui.spResetSolvedConfirmYesBtn = spResetSolvedConfirmYesBtn;
    ui.spResetSolvedConfirmCancelBtn = spResetSolvedConfirmCancelBtn;
    ui.spRemainingDisplay = spRemainingDisplay;
    ui.spResetSpentBtn = spResetSpentBtn;
    ui.spBudgetProgressBar = spBudgetProgressBar;
    ui.spBudgetProgressFill = spBudgetProgressFill;
    ui.spTotalSpentDisplay = stSpent.val;
    ui.spRequestCountDisplay = stReqs.val;
    ui.spLastCostDisplay = stLast.val;
    ui.spRemainingBudgetInput = spRemainingBudgetInput;
    ui.spTotalBudgetInput = spTotalBudgetInput;
    ui.spSaveBudgetBtn = spSaveBudgetBtn;
    ui.spBudgetErrorHint = spBudgetErrorHint;
    ui.spLogsCountBadge = spLogsCountBadge;
    ui.spCopyLogsBtn = spCopyLogsBtn;
    ui.spClearLogsBtn = spClearLogsBtn;
    ui.spLogsConsole = spLogsConsole;
  }

  // ---------------------------------------------------------------------------
  // Shadow DOM Mount
  // ---------------------------------------------------------------------------

  function mountWidget() {
    const existing = document.getElementById(ROOT_ID);
    if (existing) {
      ui.host = existing;
      return existing;
    }

    const host = document.createElement('div');
    host.id = ROOT_ID;
    host.setAttribute('data-yk-qa-widget', '');
    host.setAttribute('data-yk-qa-ignore', '');

    const shadow = host.attachShadow({ mode: 'open' });

    // Prefer constructable CSSStyleSheet to remain resilient under strict page style-src CSPs
    let appliedAdoptedSheet = false;
    if (typeof CSSStyleSheet === 'function' && 'adoptedStyleSheets' in shadow) {
      try {
        const sheet = new CSSStyleSheet();
        sheet.replaceSync(WIDGET_CSS);
        shadow.adoptedStyleSheets = [sheet];
        appliedAdoptedSheet = true;
      } catch {
        appliedAdoptedSheet = false;
      }
    }
    if (!appliedAdoptedSheet) {
      const style = document.createElement('style');
      style.textContent = WIDGET_CSS;
      shadow.appendChild(style);
    }

    const stack = document.createElement('div');
    stack.className = 'yk-stack';

    // 1. Collapsible Output / Info card with tabs
    const card = document.createElement('section');
    card.className = 'yk-card hidden';
    card.setAttribute('role', 'region');
    card.setAttribute('aria-label', 'Auto-Fill answer note and output log');

    const cardHeader = document.createElement('div');
    cardHeader.className = 'yk-card-header';

    const cardTitle = document.createElement('span');
    cardTitle.className = 'yk-card-title';
    cardTitle.textContent = 'Answer Note';

    const cardCloseBtn = document.createElement('button');
    cardCloseBtn.type = 'button';
    cardCloseBtn.className = 'yk-icon-btn';
    cardCloseBtn.setAttribute('aria-label', 'Close drawer');
    cardCloseBtn.appendChild(createCloseIcon());
    cardCloseBtn.addEventListener('click', () => setCardOpen(false));

    cardHeader.appendChild(cardTitle);
    cardHeader.appendChild(cardCloseBtn);

    const cardTabs = document.createElement('div');
    cardTabs.className = 'yk-card-tabs';
    cardTabs.setAttribute('role', 'tablist');

    const tabAnswerBtn = document.createElement('button');
    tabAnswerBtn.type = 'button';
    tabAnswerBtn.className = 'yk-tab-btn active';
    tabAnswerBtn.setAttribute('role', 'tab');
    tabAnswerBtn.setAttribute('aria-selected', 'true');
    tabAnswerBtn.textContent = 'Answer Note';
    tabAnswerBtn.addEventListener('click', () => setCardTab('answer'));

    const tabLogBtn = document.createElement('button');
    tabLogBtn.type = 'button';
    tabLogBtn.className = 'yk-tab-btn';
    tabLogBtn.setAttribute('role', 'tab');
    tabLogBtn.setAttribute('aria-selected', 'false');
    tabLogBtn.textContent = 'Output Log';
    tabLogBtn.addEventListener('click', () => setCardTab('log'));

    cardTabs.appendChild(tabAnswerBtn);
    cardTabs.appendChild(tabLogBtn);

    const cardBody = document.createElement('div');
    cardBody.className = 'yk-card-body';

    card.appendChild(cardHeader);
    card.appendChild(cardTabs);
    card.appendChild(cardBody);
    stack.appendChild(card);

    // 2. Dismissible toast (error / failover warning / switch info)
    const toast = document.createElement('div');
    toast.className = 'yk-toast hidden';
    toast.setAttribute('role', 'alert');

    const toastContent = document.createElement('div');
    toastContent.className = 'yk-toast-content';

    const toastMsg = document.createElement('span');
    toastMsg.className = 'yk-toast-msg';

    const toastActionBtn = document.createElement('button');
    toastActionBtn.type = 'button';
    toastActionBtn.className = 'yk-toast-action-btn hidden';
    toastActionBtn.textContent = 'Output Log';
    toastActionBtn.addEventListener('click', () => {
      openCardOnTab('log');
    });

    toastContent.appendChild(toastMsg);
    toastContent.appendChild(toastActionBtn);

    const toastCloseBtn = document.createElement('button');
    toastCloseBtn.type = 'button';
    toastCloseBtn.className = 'yk-icon-btn';
    toastCloseBtn.setAttribute('aria-label', 'Dismiss notification');
    toastCloseBtn.appendChild(createCloseIcon());
    toastCloseBtn.addEventListener('click', hideToast);

    toast.appendChild(toastContent);
    toast.appendChild(toastCloseBtn);
    stack.appendChild(toast);

    // 2b. Prominent UPPERCASE Alert Banner (no auto-dismiss)
    const alertBanner = document.createElement('section');
    alertBanner.className = 'yk-alert-banner hidden';
    alertBanner.setAttribute('role', 'alert');
    alertBanner.setAttribute('aria-live', 'assertive');

    const alertHeadline = document.createElement('div');
    alertHeadline.className = 'yk-alert-headline';

    const alertReason = document.createElement('div');
    alertReason.className = 'yk-alert-reason';

    const alertDiag = document.createElement('div');
    alertDiag.className = 'yk-alert-diag hidden';

    const alertActions = document.createElement('div');
    alertActions.className = 'yk-alert-actions';

    const alertOpenNoteBtn = document.createElement('button');
    alertOpenNoteBtn.type = 'button';
    alertOpenNoteBtn.className = 'yk-alert-btn primary';
    alertOpenNoteBtn.textContent = 'Открыть Note';
    alertOpenNoteBtn.addEventListener('click', () => {
      openCardOnTab('answer');
    });

    const alertStopBtn = document.createElement('button');
    alertStopBtn.type = 'button';
    alertStopBtn.className = 'yk-alert-btn danger hidden';
    alertStopBtn.textContent = 'Стоп Auto-Run';
    alertStopBtn.addEventListener('click', () => {
      stopAutoRunFromContent('Stopped by user from alert banner');
    });

    const alertCloseBtn = document.createElement('button');
    alertCloseBtn.type = 'button';
    alertCloseBtn.className = 'yk-alert-btn';
    alertCloseBtn.textContent = 'Закрыть';
    alertCloseBtn.addEventListener('click', () => {
      hideAlertBanner();
    });

    alertActions.appendChild(alertOpenNoteBtn);
    alertActions.appendChild(alertStopBtn);
    alertActions.appendChild(alertCloseBtn);

    alertBanner.appendChild(alertHeadline);
    alertBanner.appendChild(alertReason);
    alertBanner.appendChild(alertDiag);
    alertBanner.appendChild(alertActions);
    stack.appendChild(alertBanner);

    // 3. Compact pill bar
    const pill = document.createElement('div');
    pill.className = 'yk-pill';

    // Status pill + details toggle
    const statusPill = document.createElement('div');
    statusPill.className = 'yk-status-pill hidden';

    const statusText = document.createElement('span');

    const detailsToggleBtn = document.createElement('button');
    detailsToggleBtn.type = 'button';
    detailsToggleBtn.className = 'yk-details-btn hidden';
    detailsToggleBtn.setAttribute('aria-expanded', 'false');
    detailsToggleBtn.setAttribute('aria-label', 'Toggle answer note and output log');
    detailsToggleBtn.title = 'Show answer note & log';
    detailsToggleBtn.appendChild(createChevronIcon(false));
    detailsToggleBtn.addEventListener('click', () => {
      if (isCardOpen && activeCardTab === 'answer') {
        setCardOpen(false);
      } else {
        openCardOnTab('answer');
      }
    });

    statusPill.appendChild(statusText);
    statusPill.appendChild(detailsToggleBtn);

    // Active provider chip + quick switch button
    const providerGroup = document.createElement('div');
    providerGroup.className = 'yk-provider-group';

    const providerChip = document.createElement('span');
    providerChip.className = 'yk-provider-chip empty';
    providerChip.title = 'Loading provider...';
    providerChip.appendChild(createBoltIcon());

    const providerChipLabel = document.createElement('span');
    providerChipLabel.textContent = '…';
    providerChip.appendChild(providerChipLabel);

    const switchProviderBtn = document.createElement('button');
    switchProviderBtn.type = 'button';
    switchProviderBtn.className = 'yk-pill-icon-btn';
    switchProviderBtn.title = 'Force switch to next provider';
    switchProviderBtn.setAttribute('aria-label', 'Force switch to next provider');
    switchProviderBtn.appendChild(createRefreshIcon());
    switchProviderBtn.addEventListener('click', () => {
      handleSwitchProviderClick();
    });

    providerGroup.appendChild(providerChip);
    providerGroup.appendChild(switchProviderBtn);

    // Main trigger button
    const triggerBtn = document.createElement('button');
    triggerBtn.type = 'button';
    triggerBtn.className = 'yk-trigger-btn';
    triggerBtn.title = 'Auto-Fill task (Alt+Shift+F)';

    const iconWrap = document.createElement('span');
    iconWrap.className = 'yk-icon-wrap';
    iconWrap.appendChild(createSparkleIcon());

    const btnLabel = document.createElement('span');
    btnLabel.textContent = 'Auto-Fill';

    triggerBtn.appendChild(iconWrap);
    triggerBtn.appendChild(btnLabel);
    triggerBtn.addEventListener('click', () => {
      runAutoFill();
    });

    // Compact On-Page Settings toggle button right next to Auto-Fill
    const settingsToggleBtn = document.createElement('button');
    settingsToggleBtn.type = 'button';
    settingsToggleBtn.className = 'yk-settings-btn';
    settingsToggleBtn.title = 'Settings (Providers, Auto-Run, Budget, Logs)';
    settingsToggleBtn.setAttribute('aria-label', 'Settings (Providers, Auto-Run, Budget, Logs)');
    settingsToggleBtn.setAttribute('aria-expanded', 'false');
    settingsToggleBtn.appendChild(createGearIcon(14));
    settingsToggleBtn.addEventListener('click', () => {
      setSettingsOpen(!isSettingsOpen);
    });

    // Multi-page Auto-Run toggle button + live progress pill
    const autoRunBtn = document.createElement('button');
    autoRunBtn.type = 'button';
    autoRunBtn.className = 'yk-autorun-btn';
    autoRunBtn.textContent = '▶ Auto';
    autoRunBtn.title = 'Start multi-page Auto-Run';
    autoRunBtn.setAttribute('aria-pressed', 'false');
    autoRunBtn.addEventListener('click', () => {
      handleAutoRunToggleClick();
    });

    const autoRunPill = document.createElement('span');
    autoRunPill.className = 'yk-autorun-pill hidden';
    autoRunPill.setAttribute('aria-live', 'polite');

    // Mini budget badge
    const budgetBadge = document.createElement('span');
    budgetBadge.className = 'yk-budget-badge';
    budgetBadge.textContent = formatBalanceUsd(currentBudget.remaining);

    // Always-visible Answer Note drawer toggle button
    const noteToggleBtn = document.createElement('button');
    noteToggleBtn.type = 'button';
    noteToggleBtn.className = 'yk-note-btn';
    noteToggleBtn.title = 'Open Answer Note';
    noteToggleBtn.setAttribute('aria-label', 'Toggle Answer Note drawer');
    noteToggleBtn.setAttribute('aria-expanded', 'false');
    noteToggleBtn.textContent = '📝 Note';
    noteToggleBtn.addEventListener('click', () => {
      if (isCardOpen && activeCardTab === 'answer') {
        setCardOpen(false);
      } else {
        openCardOnTab('answer');
      }
    });

    // Log / terminal drawer toggle button with status dot
    const logToggleBtn = document.createElement('button');
    logToggleBtn.type = 'button';
    logToggleBtn.className = 'yk-pill-icon-btn yk-log-btn';
    logToggleBtn.title = 'Toggle Output Log';
    logToggleBtn.setAttribute('aria-label', 'Toggle Output Log drawer');
    logToggleBtn.setAttribute('aria-expanded', 'false');
    logToggleBtn.appendChild(createTerminalIcon());

    const logDot = document.createElement('span');
    logDot.className = 'yk-log-dot hidden';
    logDot.setAttribute('aria-hidden', 'true');
    logToggleBtn.appendChild(logDot);

    logToggleBtn.addEventListener('click', () => {
      if (isCardOpen && activeCardTab === 'log') {
        setCardOpen(false);
      } else {
        openCardOnTab('log');
      }
    });

    pill.appendChild(statusPill);
    pill.appendChild(providerGroup);
    pill.appendChild(triggerBtn);
    pill.appendChild(settingsToggleBtn);
    pill.appendChild(autoRunBtn);
    pill.appendChild(autoRunPill);
    pill.appendChild(budgetBadge);
    pill.appendChild(noteToggleBtn);
    pill.appendChild(logToggleBtn);
    stack.appendChild(pill);

    shadow.appendChild(stack);
    mountSettingsPanel(shadow);
    (document.body || document.documentElement).appendChild(host);

    ui.host = host;
    ui.shadow = shadow;
    ui.triggerBtn = triggerBtn;
    ui.iconWrap = iconWrap;
    ui.btnLabel = btnLabel;
    ui.settingsToggleBtn = settingsToggleBtn;
    ui.autoRunBtn = autoRunBtn;
    ui.autoRunPill = autoRunPill;
    ui.budgetBadge = budgetBadge;
    ui.providerChip = providerChip;
    ui.providerChipLabel = providerChipLabel;
    ui.switchProviderBtn = switchProviderBtn;
    ui.noteToggleBtn = noteToggleBtn;
    ui.logToggleBtn = logToggleBtn;
    ui.logDot = logDot;
    ui.statusPill = statusPill;
    ui.statusText = statusText;
    ui.detailsToggleBtn = detailsToggleBtn;
    ui.toast = toast;
    ui.toastMsg = toastMsg;
    ui.toastActionBtn = toastActionBtn;
    ui.toastCloseBtn = toastCloseBtn;
    ui.alertBanner = alertBanner;
    ui.alertHeadline = alertHeadline;
    ui.alertReason = alertReason;
    ui.alertDiag = alertDiag;
    ui.alertOpenNoteBtn = alertOpenNoteBtn;
    ui.alertStopBtn = alertStopBtn;
    ui.alertCloseBtn = alertCloseBtn;
    ui.card = card;
    ui.cardTitle = cardTitle;
    ui.cardCloseBtn = cardCloseBtn;
    ui.tabAnswerBtn = tabAnswerBtn;
    ui.tabLogBtn = tabLogBtn;
    ui.cardBody = cardBody;

    return host;
  }

  // ---------------------------------------------------------------------------
  // Chrome Messaging Wrapper
  // ---------------------------------------------------------------------------

  function sendRuntimeMessage(message) {
    return new Promise((resolve, reject) => {
      if (typeof chrome === 'undefined' || !chrome.runtime || typeof chrome.runtime.sendMessage !== 'function') {
        reject(new Error('Extension runtime is unavailable. Please reload the page.'));
        return;
      }

      try {
        chrome.runtime.sendMessage(message, (response) => {
          const runtimeError = chrome.runtime.lastError;
          if (runtimeError) {
            reject(new Error(runtimeError.message || 'Failed to communicate with extension background worker.'));
            return;
          }
          if (!response || typeof response !== 'object') {
            reject(new Error('No response received from background worker. Try reloading the extension.'));
            return;
          }
          resolve(response);
        });
      } catch (err) {
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  function sendAnalysisMessage(payload) {
    return sendRuntimeMessage({ type: 'RUN_ANALYSIS', payload });
  }

  async function logToBackground(level, message, details = '') {
    try {
      await sendRuntimeMessage({
        type: 'APPEND_LOG',
        level,
        message: String(message || ''),
        details: String(details || ''),
      });
    } catch {
      // Ignore background logging failures
    }
  }

  // ---------------------------------------------------------------------------
  // Canonical Task Keys & Persistent Per-Test Solved/Failed Memory
  // ---------------------------------------------------------------------------

  function getTestAndTaskKeys(urlStr = window.location.href) {
    let parsed;
    try {
      parsed = new URL(String(urlStr || window.location.href), window.location.href);
    } catch {
      const safeRaw = String(urlStr || window.location.pathname || '/').trim() || '/';
      return {
        testKey: `path:${safeRaw}`,
        taskKey: `path:${safeRaw}:url:${safeRaw}?`,
        exercisePosition: '',
      };
    }

    const sp = parsed.searchParams;
    const pathname = parsed.pathname || '/';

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
      remainingEntries.sort((a, b) =>
        a[0] === b[0] ? a[1].localeCompare(b[1]) : a[0].localeCompare(b[0])
      );
      const sortedQuery = remainingEntries
        .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
        .join('&');
      taskKey = `${testKey}:url:${pathname}?${sortedQuery}`;
    }

    return { testKey, taskKey, exercisePosition };
  }

  function extractDomTaskPos(fallbackExPos = '') {
    const itemPosEl = document.getElementById('itempos');
    if (itemPosEl) {
      const cleaned = normalizeControlText(itemPosEl.textContent || '')
        .replace(/^№\s*/i, '')
        .replace(/[.:]+$/, '')
        .trim();
      if (cleaned) return cleaned;
    }
    const currentNavItem = document.querySelector('.test-ex-nav-v2__item.is-current');
    if (currentNavItem) {
      const link = currentNavItem.querySelector('a.test-ex-nav-v2__link') || currentNavItem;
      const cleaned = normalizeControlText(link.textContent || '')
        .replace(/^№\s*/i, '')
        .replace(/[.:]+$/, '')
        .trim();
      if (cleaned) return cleaned;
    }
    return String(fallbackExPos || '').trim();
  }

  function extractDomTaskTitle() {
    const titleEl = document.getElementById('itemtitle');
    if (titleEl) {
      const text = normalizeControlText(titleEl.textContent || '');
      if (text) return text;
    }
    return normalizeControlText(document.title || '');
  }

  function getCurrentTaskMeta(urlStr = window.location.href) {
    const keys = getTestAndTaskKeys(urlStr);
    const pos = extractDomTaskPos(keys.exercisePosition);
    const title = extractDomTaskTitle();
    return {
      testKey: keys.testKey,
      taskKey: keys.taskKey,
      exercisePosition: keys.exercisePosition,
      pos,
      title,
    };
  }

  function pruneLocalSolvedMemoryMap(rawMap, now = Date.now()) {
    const src = rawMap && typeof rawMap === 'object' && !Array.isArray(rawMap) ? rawMap : {};
    const out = {};
    for (const [tKey, entry] of Object.entries(src)) {
      if (!tKey || !entry || typeof entry !== 'object') continue;
      const updatedAt = Number(entry.updatedAt) || 0;
      if (updatedAt > 0 && now - updatedAt > SOLVED_TASKS_TTL_MS) continue;
      out[tKey] = {
        solved: entry.solved && typeof entry.solved === 'object' ? { ...entry.solved } : {},
        failed: entry.failed && typeof entry.failed === 'object' ? { ...entry.failed } : {},
        updatedAt: updatedAt || now,
      };
    }
    return out;
  }

  async function readAllSolvedMemory() {
    try {
      const res = await sendRuntimeMessage({ type: 'GET_SOLVED_MEMORY' });
      if (res && res.ok && res.allMemory && typeof res.allMemory === 'object') {
        return res.allMemory;
      }
    } catch {
      // Fall back to direct chrome.storage.local read
    }
    try {
      if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
        const stored = (await chrome.storage.local.get([SOLVED_TASKS_STORAGE_KEY])) || {};
        return pruneLocalSolvedMemoryMap(stored[SOLVED_TASKS_STORAGE_KEY]);
      }
    } catch {
      // Ignore storage errors
    }
    return {};
  }

  async function recordSolvedTask(meta, via = 'autorun_submit') {
    if (!meta || !meta.testKey || !meta.taskKey) return;
    try {
      await sendRuntimeMessage({
        type: 'RECORD_SOLVED_TASK',
        testKey: meta.testKey,
        taskKey: meta.taskKey,
        pos: meta.pos || '',
        title: meta.title || '',
        via,
      });
      return;
    } catch {
      // Fallback to direct storage update
    }
    try {
      if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
        const now = Date.now();
        const stored = (await chrome.storage.local.get([SOLVED_TASKS_STORAGE_KEY])) || {};
        const map = pruneLocalSolvedMemoryMap(stored[SOLVED_TASKS_STORAGE_KEY], now);
        if (!map[meta.testKey]) {
          map[meta.testKey] = { solved: {}, failed: {}, updatedAt: now };
        }
        map[meta.testKey].solved[meta.taskKey] = {
          pos: String(meta.pos || ''),
          title: String(meta.title || '').slice(0, 200),
          solvedAt: now,
          via,
        };
        if (map[meta.testKey].failed && map[meta.testKey].failed[meta.taskKey]) {
          delete map[meta.testKey].failed[meta.taskKey];
        }
        map[meta.testKey].updatedAt = now;
        await chrome.storage.local.set({ [SOLVED_TASKS_STORAGE_KEY]: map });
      }
    } catch {
      // Ignore storage errors
    }
  }

  async function recordFailedTaskMemory(meta, reasonCode, message) {
    if (!meta || !meta.testKey || !meta.taskKey) return;
    try {
      await sendRuntimeMessage({
        type: 'RECORD_FAILED_TASK',
        testKey: meta.testKey,
        taskKey: meta.taskKey,
        pos: meta.pos || '',
        title: meta.title || '',
        reasonCode,
        message: String(message || ''),
      });
      return;
    } catch {
      // Fallback to direct storage update
    }
    try {
      if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
        const now = Date.now();
        const stored = (await chrome.storage.local.get([SOLVED_TASKS_STORAGE_KEY])) || {};
        const map = pruneLocalSolvedMemoryMap(stored[SOLVED_TASKS_STORAGE_KEY], now);
        if (!map[meta.testKey]) {
          map[meta.testKey] = { solved: {}, failed: {}, updatedAt: now };
        }
        map[meta.testKey].failed[meta.taskKey] = {
          pos: String(meta.pos || ''),
          title: String(meta.title || '').slice(0, 200),
          reasonCode: String(reasonCode || 'EXTRACTION_FAILED'),
          message: String(message || '').slice(0, 500),
          failedAt: now,
        };
        map[meta.testKey].updatedAt = now;
        await chrome.storage.local.set({ [SOLVED_TASKS_STORAGE_KEY]: map });
      }
    } catch {
      // Ignore storage errors
    }
  }

  async function syncDomAnsweredTasks(navBar) {
    if (!navBar) return;
    const answeredItems = Array.from(
      navBar.querySelectorAll('.test-ex-nav-v2__item.is-answered')
    );
    if (answeredItems.length === 0) return;

    const toSync = [];
    let primaryTestKey = '';
    for (const item of answeredItems) {
      const link = item.querySelector('a.test-ex-nav-v2__link');
      const posText = normalizeControlText((link || item).textContent || '')
        .replace(/^№\s*/i, '')
        .replace(/[.:]+$/, '')
        .trim();

      let href = '';
      if (link && link.getAttribute('href') && !/^#|^javascript:/i.test(link.getAttribute('href').trim())) {
        href = link.href;
      } else if (item.classList.contains('is-current')) {
        href = window.location.href;
      }
      if (!href) continue;

      const keys = getTestAndTaskKeys(href);
      if (!primaryTestKey) primaryTestKey = keys.testKey;
      toSync.push({
        testKey: keys.testKey,
        taskKey: keys.taskKey,
        pos: posText || keys.exercisePosition || '',
        title: item.classList.contains('is-current') ? extractDomTaskTitle() : '',
        via: 'dom_is_answered',
      });
    }

    if (toSync.length === 0) return;
    try {
      await sendRuntimeMessage({
        type: 'SYNC_SOLVED_TASKS',
        testKey: primaryTestKey,
        items: toSync,
      });
    } catch {
      for (const item of toSync) {
        await recordSolvedTask(item, 'dom_is_answered');
      }
    }
  }

  function createMemoryLookup(allMemory, autoRunState) {
    const map = allMemory && typeof allMemory === 'object' ? allMemory : {};
    const sessionStartedAt = Number(autoRunState && autoRunState.startedAt) || 0;
    const sessionFailedSet = new Set(
      Array.isArray(autoRunState && autoRunState.failedTaskList)
        ? autoRunState.failedTaskList.map((f) => f && f.taskKey).filter(Boolean)
        : []
    );

    return {
      isSolved(testKey, taskKey) {
        if (!testKey || !taskKey) return false;
        const entry = map[testKey];
        return Boolean(entry && entry.solved && entry.solved[taskKey]);
      },
      isSessionFailed(testKey, taskKey) {
        if (!taskKey) return false;
        if (sessionFailedSet.has(taskKey)) return true;
        if (!testKey) return false;
        const entry = map[testKey];
        const rec = entry && entry.failed ? entry.failed[taskKey] : null;
        if (!rec) return false;
        // Skip failed tasks recorded during the current Auto-Run session
        return sessionStartedAt > 0 && Number(rec.failedAt) >= sessionStartedAt;
      },
      isDoneOrSessionFailed(urlStr) {
        const keys = getTestAndTaskKeys(urlStr);
        return (
          this.isSolved(keys.testKey, keys.taskKey) ||
          this.isSessionFailed(keys.testKey, keys.taskKey)
        );
      },
    };
  }

  // ---------------------------------------------------------------------------
  // Smart Failure Classification & Prominent UPPERCASE Alert Reporting
  // ---------------------------------------------------------------------------

  const FAILURE_REASON_UPPER = Object.freeze({
    ALREADY_ANSWERED: 'ЗАДАНИЕ УЖЕ РЕШЕНО (ТОЛЬКО ЧТЕНИЕ)',
    NO_SUPPORTED_FIELDS: 'НЕ НАЙДЕНЫ ПОДДЕРЖИВАЕМЫЕ ПОЛЯ ДЛЯ ЗАПОЛНЕНИЯ',
    IMAGES_MISSING: 'НЕ УДАЛОСЬ ЗАГРУЗИТЬ ОБЯЗАТЕЛЬНЫЕ ИЗОБРАЖЕНИЯ ИЛИ ГРАФИКИ',
    LLM_COULD_NOT_SOLVE: 'МОДЕЛЬ НЕ СМОГЛА РЕШИТЬ ЗАДАНИЕ (ПУСТОЙ ОТВЕТ ИЛИ НЕ ХВАТАЕТ ДАННЫХ)',
    FILL_FAILED: 'НЕ УДАЛОСЬ ЗАПОЛНИТЬ ОДНО ИЛИ НЕСКОЛЬКО ПОЛЕЙ',
    EXTRACTION_FAILED: 'ОШИБКА ИЗВЛЕЧЕНИЯ ЗАДАНИЯ (#taskhtml ОТСУТСТВУЕТ ИЛИ СБОЙ DOM)',
  });

  const FAILURE_SHORT_UPPER = Object.freeze({
    ALREADY_ANSWERED: 'УЖЕ РЕШЕНО',
    NO_SUPPORTED_FIELDS: 'НЕ НАЙДЕНЫ ПОЛЯ',
    IMAGES_MISSING: 'НЕ ЗАГРУЖЕНЫ ИЗОБРАЖЕНИЯ',
    LLM_COULD_NOT_SOLVE: 'МОДЕЛЬ НЕ РЕШИЛА',
    FILL_FAILED: 'ОШИБКА ЗАПОЛНЕНИЯ',
    EXTRACTION_FAILED: 'ОШИБКА ИЗВЛЕЧЕНИЯ',
  });

  const CANNOT_SOLVE_EXPLANATION_REGEX =
    /не\s+могу\s+решить|невозможно\s+решить|недостаточно\s+данных|нет\s+изображен|отсутствует\s+(?:график|изображение|рисунок|чертеж|чертёж)|cannot\s+solve|unable\s+to\s+solve|not\s+enough\s+information|missing\s+(?:image|graph|diagram|data)/i;

  function formatTaskDiagnosticsSummary(diag, extraLines = []) {
    const parts = [];
    if (diag && typeof diag === 'object') {
      parts.push(
        `container=${diag.hasTaskContainer ? 'yes' : 'no'}`,
        `submitBtn=${diag.hasSubmitButton ? 'yes' : 'no'}`,
        `rawInputs=${Number(diag.rawInputCount) || 0}`,
        `rawSelects=${Number(diag.rawSelectCount) || 0}`,
        `rawTextareas=${Number(diag.rawTextareaCount) || 0}`,
        `contentEditable=${Number(diag.rawContentEditableCount) || 0}`,
        `mathJaxInputs=${Number(diag.mathJaxInputCount) || 0}`,
        `mathJaxSelects=${Number(diag.mathJaxSelectCount) || 0}`,
        `dragDrop=${diag.hasDragDrop ? 'yes' : 'no'}`,
        `iframes=${Number(diag.iframeCount) || 0}`,
        `canvases=${Number(diag.canvasCount) || 0}`,
        `inlineSvgs=${Number(diag.inlineSvgCount) || 0}`,
        `images=${Number(diag.imageCount) || 0}`
      );
    }
    const lines = [];
    if (parts.length > 0) {
      lines.push(`DOM: ${parts.join(', ')}`);
    }
    for (const extra of extraLines) {
      if (extra && String(extra).trim()) {
        lines.push(String(extra).trim());
      }
    }
    return lines.join('\n');
  }

  function buildTaskFailureHeadline(taskMeta) {
    const pos = taskMeta && taskMeta.pos ? String(taskMeta.pos).trim() : '';
    const rawTitle = taskMeta && taskMeta.title ? String(taskMeta.title).trim() : '';
    const shortTitle =
      rawTitle.length > 48 ? `${rawTitle.slice(0, 45).trim()}...` : rawTitle;
    const numPart = pos ? ` №${pos}` : '';
    const titlePart = shortTitle ? ` («${shortTitle}»)` : '';
    return `ВНИМАНИЕ: НЕ УДАЛОСЬ РЕШИТЬ ЗАДАНИЕ${numPart}${titlePart}`.toUpperCase();
  }

  function buildNoFieldsReasonDetail(diag) {
    const hints = [];
    if (diag) {
      if (diag.iframeCount > 0) hints.push(`IFRAME: ${diag.iframeCount}`);
      if (diag.canvasCount > 0) hints.push(`CANVAS: ${diag.canvasCount}`);
      if (diag.inlineSvgCount > 0) hints.push(`SVG: ${diag.inlineSvgCount}`);
      if (diag.mathJaxSelectCount > 0) hints.push(`MATHJAX SELECT: ${diag.mathJaxSelectCount}`);
      if (diag.mathJaxInputCount > 0) hints.push(`MATHJAX INPUT: ${diag.mathJaxInputCount}`);
      if (diag.rawInputCount > 0) hints.push(`RAW INPUT: ${diag.rawInputCount}`);
      if (diag.rawSelectCount > 0) hints.push(`RAW SELECT: ${diag.rawSelectCount}`);
      if (diag.rawContentEditableCount > 0) hints.push(`CONTENTEDITABLE: ${diag.rawContentEditableCount}`);
    }
    return hints.length > 0
      ? `${FAILURE_REASON_UPPER.NO_SUPPORTED_FIELDS} (ОБНАРУЖЕНО: ${hints.join(', ')})`
      : FAILURE_REASON_UPPER.NO_SUPPORTED_FIELDS;
  }

  function detectLlmCouldNotSolve(data, imageStats) {
    const answers = Array.isArray(data?.answers) ? data.answers : [];
    const dragActions = Array.isArray(data?.dragActions) ? data.dragActions : [];
    const reorderActions = Array.isArray(data?.reorderActions) ? data.reorderActions : [];
    const totalActions = answers.length + dragActions.length + reorderActions.length;
    const explanation = typeof data?.explanation === 'string' ? data.explanation.trim() : '';
    const failedImages = Number(imageStats?.failed) || 0;

    if (totalActions === 0) {
      return failedImages > 0 ? 'IMAGES_MISSING' : 'LLM_COULD_NOT_SOLVE';
    }
    if (explanation && CANNOT_SOLVE_EXPLANATION_REGEX.test(explanation)) {
      const allEmptyValues =
        dragActions.length === 0 &&
        reorderActions.length === 0 &&
        answers.every((a) => !a || (a.action === 'fill' && (!a.value || !String(a.value).trim())));
      if (allEmptyValues) {
        return failedImages > 0 ? 'IMAGES_MISSING' : 'LLM_COULD_NOT_SOLVE';
      }
    }
    return null;
  }

  async function reportClassifiedTaskFailure({
    reasonCode,
    taskMeta,
    diagnostics = null,
    extraDiagLines = [],
    explanation = '',
    providerName = '',
    model = '',
    answers = [],
    dragActions = [],
    reorderActions = [],
    failedFields = [],
    filledCount = null,
    totalCount = null,
    imageStats = null,
    routeMeta = null,
    variant = 'error',
  }) {
    const meta = taskMeta || getCurrentTaskMeta();
    const headline = buildTaskFailureHeadline(meta);
    const reasonText =
      reasonCode === 'NO_SUPPORTED_FIELDS'
        ? buildNoFieldsReasonDetail(diagnostics)
        : FAILURE_REASON_UPPER[reasonCode] || String(reasonCode || 'НЕИЗВЕСТНАЯ ОШИБКА').toUpperCase();
    const reasonLine = `ПРИЧИНА: ${reasonText}`.toUpperCase();
    const diagText = formatTaskDiagnosticsSummary(diagnostics, extraDiagLines);
    const fullUpperAlert = `${headline}\n${reasonLine}`;

    showAlertBanner({
      headline,
      reasonLine,
      diagnostics: diagText,
      variant,
    });
    setLogIndicator('error');

    const notePayload = {
      ts: Date.now(),
      url: window.location.href,
      ok: false,
      providerName: providerName || '',
      model: model || '',
      explanation: explanation || '',
      answers: Array.isArray(answers) ? answers : [],
      dragActions: Array.isArray(dragActions) ? dragActions : [],
      reorderActions: Array.isArray(reorderActions) ? reorderActions : [],
      failedFields: Array.isArray(failedFields) ? failedFields : [],
      filledCount,
      totalCount,
      imageStats: normalizeImageStats(imageStats),
      routeMeta: routeMeta || null,
      error: diagText ? `${fullUpperAlert}\n${diagText}` : fullUpperAlert,
    };

    await persistAnswerNote(notePayload);
    renderDetailsCard(notePayload);
    await logToBackground('error', fullUpperAlert, diagText);

    return {
      headline,
      reasonText,
      reasonLine,
      diagText,
      fullUpperAlert,
    };
  }

  function buildPartialFinishSummary(failedTaskList) {
    const items = (Array.isArray(failedTaskList) ? failedTaskList : []).map((item) => {
      const posLabel = item && item.pos ? `№${item.pos}` : '№?';
      const shortReason =
        (item && item.reasonCode && FAILURE_SHORT_UPPER[item.reasonCode]) ||
        (item && item.reasonCode) ||
        'ОШИБКА';
      return `${posLabel} (${shortReason})`;
    });
    return `ТЕСТ ЗАВЕРШЁН ЧАСТИЧНО — НЕ РЕШЕНЫ ЗАДАНИЯ: ${items.join(', ')}. ТЕСТ НЕ ОТПРАВЛЕН НА ПРОВЕРКУ!`.toUpperCase();
  }

  async function handleSwitchProviderClick() {
    if (isSwitchingProvider) return;
    isSwitchingProvider = true;
    if (ui.switchProviderBtn) {
      ui.switchProviderBtn.disabled = true;
      ui.switchProviderBtn.classList.add('spinning');
    }

    try {
      const response = await sendRuntimeMessage({ type: 'NEXT_ACTIVE_PROFILE' });
      if (!response.ok) {
        setLogIndicator('error');
        showErrorToast(response.error || 'Could not switch provider.', true);
        return;
      }

      const profile = response.profile || null;
      if (profile) {
        const nextProfiles = currentProfilesStore.profiles.map((p) =>
          p && p.id === profile.id ? { ...p, ...profile } : p
        );
        renderProviderChip({
          profiles: nextProfiles.length > 0 ? nextProfiles : [profile],
          activeProfileId: response.activeProfileId || profile.id,
          disableAutoSwitch: currentProfilesStore.disableAutoSwitch === true,
        });
        showToast(`Switched to ${profile.name} (${profile.model})`, 'info', {
          autoHideMs: 3200,
        });
      }
    } catch (err) {
      setLogIndicator('error');
      showErrorToast(
        err && err.message ? err.message : 'Failed to switch provider.',
        true
      );
    } finally {
      isSwitchingProvider = false;
      if (ui.switchProviderBtn) {
        ui.switchProviderBtn.disabled = false;
        ui.switchProviderBtn.classList.remove('spinning');
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Orchestration Flow
  // ---------------------------------------------------------------------------

  async function executeAutoFillPipeline({ isAutoRun = false, preExtractedPayload = null } = {}) {
    if (isProcessing) {
      return { ok: false, busy: true, error: 'Auto-Fill is already running.' };
    }

    const extractor = ykNs.extractor;
    const filler = ykNs.filler;

    if (!extractor || typeof extractor.extractTaskContext !== 'function') {
      const msg = 'Extractor script is missing. Please reload the page.';
      showErrorToast(msg);
      return { ok: false, reasonCode: 'EXTRACTION_FAILED', error: msg };
    }
    if (!filler || typeof filler.applyAnswers !== 'function') {
      const msg = 'Filler script is missing. Please reload the page.';
      showErrorToast(msg);
      return { ok: false, reasonCode: 'EXTRACTION_FAILED', error: msg };
    }

    const taskMeta = getCurrentTaskMeta();

    hideToast();
    hideStatusPill();
    if (!isAutoRun) {
      hideAlertBanner();
    }
    setLogIndicator('');
    setProcessingState(true);

    try {
      // 1. Extract task context from the active DOM container (or reuse pre-extracted payload)
      const payload = preExtractedPayload || (await extractor.extractTaskContext());
      const diag = (payload && payload.taskDiagnostics) || null;

      if (diag && diag.isAlreadyAnsweredDom) {
        setStatusPill('Задание уже решено (только чтение)', 'info', false);
        if (!isAutoRun) {
          showToast('Задание уже решено (только чтение).', 'info', { autoHideMs: 4000 });
        }
        return {
          ok: false,
          reasonCode: 'ALREADY_ANSWERED',
          alreadyAnswered: true,
          diagnostics: diag,
          payload,
          error: FAILURE_REASON_UPPER.ALREADY_ANSWERED,
        };
      }

      if (!payload || !payload.containerFound) {
        setStatusPill('Не найден контейнер задания', 'warning', true);
        const reported = await reportClassifiedTaskFailure({
          reasonCode: 'EXTRACTION_FAILED',
          taskMeta,
          diagnostics: diag,
          extraDiagLines: ['#taskhtml / task container not found on this page.'],
          variant: 'warning',
        });
        return {
          ok: false,
          noTask: true,
          reasonCode: 'EXTRACTION_FAILED',
          diagnostics: diag,
          diagnosticsText: reported.diagText,
          error: reported.reasonText,
          payload,
        };
      }

      const fieldsCount = Array.isArray(payload.fields) ? payload.fields.length : 0;
      const dragCount = Array.isArray(payload.dragItems) ? payload.dragItems.length : 0;
      const dropCount = Array.isArray(payload.dropZones) ? payload.dropZones.length : 0;

      if (fieldsCount === 0 && dragCount === 0 && dropCount === 0) {
        setStatusPill('Не найдены поддерживаемые поля', 'warning', true);
        const reported = await reportClassifiedTaskFailure({
          reasonCode: 'NO_SUPPORTED_FIELDS',
          taskMeta,
          diagnostics: diag,
          variant: 'error',
        });
        return {
          ok: false,
          noFields: true,
          reasonCode: 'NO_SUPPORTED_FIELDS',
          diagnostics: diag,
          diagnosticsText: reported.diagText,
          error: reported.reasonText,
          payload,
        };
      }

      payload.url = window.location.href;

      // 2. Send extracted context to the background service worker for LLM analysis
      const response = await sendAnalysisMessage(payload);

      if (!response.ok) {
        if (response.note) {
          renderDetailsCard(response.note);
        }
        setLogIndicator('error');
        const errMsg = response.error || 'Analysis failed.';
        if (!isAutoRun) {
          showErrorToast(errMsg, true);
        }
        return {
          ok: false,
          apiFailed: true,
          error: errMsg,
          details: response.details || '',
          failureMeta: response.failureMeta || null,
          response,
          payload,
        };
      }

      const data = response.data || {};
      const usage = response.usage || null;
      const routeMeta = response.routeMeta || null;
      const imageStats = normalizeImageStats(response.imageStats);
      const switches = Array.isArray(routeMeta?.switches) ? routeMeta.switches : [];
      const providerName =
        (routeMeta && routeMeta.activeName) || (response.note && response.note.providerName) || '';
      const modelName =
        (routeMeta && routeMeta.activeModel) || (response.note && response.note.model) || '';

      if (switches.length > 0) {
        setLogIndicator('warn');
        showFailoverToast(switches);
      } else if (imageStats.total > 0 && imageStats.failed > 0) {
        setLogIndicator('warn');
      }

      // Update balance badge immediately from response usage (storage.onChanged will also keep it synced)
      if (usage && (Number.isFinite(Number(usage.remaining)) || Number.isFinite(Number(usage.totalBudget)))) {
        const nextTotalBudget = Number.isFinite(Number(usage.totalBudget))
          ? Number(usage.totalBudget)
          : currentBudget.totalBudget;
        const nextTotalSpent = Number.isFinite(Number(usage.totalSpent))
          ? Number(usage.totalSpent)
          : currentBudget.totalSpent;
        const nextRemaining = Number.isFinite(Number(usage.remaining))
          ? Number(usage.remaining)
          : Math.max(0, nextTotalBudget - nextTotalSpent);
        const nextCost = Number.isFinite(Number(usage.cost)) ? Number(usage.cost) : 0;

        renderBudgetBadge({
          remaining: nextRemaining,
          totalBudget: nextTotalBudget,
          totalSpent: nextTotalSpent,
          totalBudgetUsd: nextTotalBudget,
          totalSpentUsd: nextTotalSpent,
          requestCount: Number(usage.requestCount) || currentBudget.requestCount + 1,
          lastCost: nextCost,
          lastRequestCostUsd: nextCost,
          lastRequestUnknownPricing: Boolean(usage.unknownPricing),
        });
      }

      // 2b. Check whether LLM failed to produce any actionable answers (or images were missing)
      const llmFailureCode = detectLlmCouldNotSolve(data, imageStats);
      if (llmFailureCode) {
        const extraDiag = [];
        if (imageStats.total > 0) {
          extraDiag.push(`Images: attached=${imageStats.attached}/${imageStats.total}, failed=${imageStats.failed}`);
          if (imageStats.errors.length > 0) {
            extraDiag.push(`Image errors: ${imageStats.errors.slice(0, 3).join('; ')}`);
          }
        }
        if (data.explanation) {
          extraDiag.push(`LLM note: ${String(data.explanation).slice(0, 260)}`);
        }
        setStatusPill(
          llmFailureCode === 'IMAGES_MISSING' ? 'Ошибка загрузки изображений' : 'Модель не решила задание',
          'warning',
          true
        );
        const reported = await reportClassifiedTaskFailure({
          reasonCode: llmFailureCode,
          taskMeta,
          diagnostics: diag,
          extraDiagLines: extraDiag,
          explanation: typeof data.explanation === 'string' ? data.explanation : '',
          providerName,
          model: modelName,
          answers: Array.isArray(data.answers) ? data.answers : [],
          dragActions: Array.isArray(data.dragActions) ? data.dragActions : [],
          reorderActions: Array.isArray(data.reorderActions) ? data.reorderActions : [],
          imageStats,
          routeMeta,
          variant: 'error',
        });
        return {
          ok: false,
          apiSucceeded: true,
          reasonCode: llmFailureCode,
          diagnostics: diag,
          diagnosticsText: reported.diagText,
          error: reported.reasonText,
          data,
          response,
          payload,
        };
      }

      // 3. Apply answers to the page via filler.js
      const fillResult = await filler.applyAnswers(data);
      const filledCount = Number(fillResult?.filledCount) || 0;
      const totalCount = Number(fillResult?.totalCount) || 0;
      const failedFields = Array.isArray(fillResult?.failedFields) ? fillResult.failedFields : [];
      const explanation = typeof data.explanation === 'string' ? data.explanation : '';
      const costUsd = usage && Number.isFinite(Number(usage.cost)) ? Number(usage.cost) : 0;
      const unknownPricing = Boolean(usage && usage.unknownPricing);

      const hasFillFailure = failedFields.length > 0 || (totalCount > 0 && filledCount === 0);

      if (hasFillFailure) {
        const failedLines = failedFields.map(
          (f) => `${f?.fieldId || 'unknown'}: ${f?.reason || 'Failed to populate'}`
        );
        const costText = formatCostUsd(costUsd, unknownPricing);
        setStatusPill(`Filled ${filledCount}/${totalCount} • ${costText}`, 'warning', true);

        const reported = await reportClassifiedTaskFailure({
          reasonCode: 'FILL_FAILED',
          taskMeta,
          diagnostics: diag,
          extraDiagLines: [
            `Filled ${filledCount}/${totalCount} field(s).`,
            ...failedLines.slice(0, 6),
          ],
          explanation,
          providerName,
          model: modelName,
          answers: Array.isArray(data.answers) ? data.answers : [],
          dragActions: Array.isArray(data.dragActions) ? data.dragActions : [],
          reorderActions: Array.isArray(data.reorderActions) ? data.reorderActions : [],
          failedFields,
          filledCount,
          totalCount,
          imageStats,
          routeMeta,
          variant: 'warning',
        });

        return {
          ok: true,
          apiSucceeded: true,
          reasonCode: 'FILL_FAILED',
          diagnostics: diag,
          diagnosticsText: reported.diagText,
          error: reported.reasonText,
          filledCount,
          totalCount,
          failedFields,
          explanation,
          data,
          response,
          payload,
        };
      }

      const updatedNote = {
        ts: (response.note && Number(response.note.ts)) || Date.now(),
        url: window.location.href,
        ok: true,
        providerName,
        model: modelName,
        explanation,
        answers: Array.isArray(data.answers) ? data.answers : [],
        dragActions: Array.isArray(data.dragActions) ? data.dragActions : [],
        reorderActions: Array.isArray(data.reorderActions) ? data.reorderActions : [],
        failedFields,
        filledCount,
        totalCount,
        imageStats,
        routeMeta,
        error: '',
      };

      await persistAnswerNote(updatedNote);

      // 4. Update status pill and Answer Note drawer (never auto-closing an open drawer)
      const costText = formatCostUsd(costUsd, unknownPricing);
      const statusVariant = totalCount === 0 ? 'info' : 'success';

      setStatusPill(`Filled ${filledCount}/${totalCount} • ${costText}`, statusVariant, true);
      renderDetailsCard(updatedNote);

      return {
        ok: true,
        apiSucceeded: true,
        filledCount,
        totalCount,
        failedFields,
        explanation,
        data,
        response,
        payload,
      };
    } catch (err) {
      const errMsg = err && err.message ? err.message : 'Unexpected error during Auto-Fill.';
      const reported = await reportClassifiedTaskFailure({
        reasonCode: 'EXTRACTION_FAILED',
        taskMeta,
        extraDiagLines: [errMsg],
        variant: 'error',
      });
      return {
        ok: false,
        reasonCode: 'EXTRACTION_FAILED',
        diagnosticsText: reported.diagText,
        error: errMsg,
      };
    } finally {
      setProcessingState(false);
    }
  }

  async function runAutoFill() {
    if (isProcessing) {
      return;
    }
    await executeAutoFillPipeline();
  }

  // ---------------------------------------------------------------------------
  // Multi-Page Auto-Run (Autopilot) Engine
  // ---------------------------------------------------------------------------

  const FORBIDDEN_SUBMIT_REGEX =
    /завершить|закончить|отмена|назад|выход|сбросить|начать сначала/i;
  const TASK_PRIMARY_SUBMIT_REGEX = /^(ответить!?|сохранить ответ|сохранить)$/i;
  const TASK_SUBMIT_REGEX =
    /^(ответить!?|сохранить ответ|сохранить|далее|следующее задание|продолжить)$/i;
  const CASE_B_NEXT_REGEX =
    /^(следующее задание|к следующему заданию|далее|начать тест|начать работу|продолжить|приступить)$/i;
  const FINISH_TEST_REGEX =
    /завершить работу|закончить работу|завершить тест|завершить/i;

  const EDITABLE_TASK_CONTROLS_SELECTOR = [
    'input:not([type="hidden"]):not([type="submit"]):not([type="button"]):not([type="reset"]):not([type="image"])',
    'input.MathJax_Input',
    'input.gxst-formula-textbox',
    'textarea',
    'select',
    '.ykl-select',
    '.gxs-select',
    '.custom-select',
    '[role="combobox"]',
    '[contenteditable="true"]',
    '[contenteditable=""]',
    '[contenteditable="plaintext-only"]',
    '.mq-editable-field',
    'math-field',
    '.gxs-dnd-field',
    '.gxs-dnd-option',
    '[draggable="true"]',
    '.ui-sortable',
    '.ui-droppable',
    '.gxs-answer-button',
    '.clickable-choice',
    '[data-qa-clickable]',
  ].join(', ');

  function delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, Math.max(0, Number(ms) || 0)));
  }

  function normalizePageUrl(urlStr = window.location.href) {
    try {
      const parsed = new URL(urlStr, window.location.href);
      return `${parsed.origin}${parsed.pathname}${parsed.search}`;
    } catch {
      return `${window.location.origin}${window.location.pathname}${window.location.search}`;
    }
  }

  async function readAutoRunStorage() {
    if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) {
      return {
        state: { ...DEFAULT_AUTORUN_STATE },
        settings: { ...DEFAULT_AUTORUN_SETTINGS },
      };
    }
    try {
      const stored =
        (await chrome.storage.local.get([
          AUTORUN_STATE_STORAGE_KEY,
          AUTORUN_SETTINGS_STORAGE_KEY,
        ])) || {};
      const rawState = stored[AUTORUN_STATE_STORAGE_KEY];
      const state = normalizeAutoRunState(rawState);
      const settings = normalizeAutoRunSettings(stored[AUTORUN_SETTINGS_STORAGE_KEY]);

      if (isRawAutoRunExpired(rawState)) {
        await chrome.storage.local.set({ [AUTORUN_STATE_STORAGE_KEY]: state });
      }

      currentAutoRun = state;
      currentAutoRunSettings = settings;
      return { state, settings };
    } catch {
      return {
        state: normalizeAutoRunState(currentAutoRun),
        settings: normalizeAutoRunSettings(currentAutoRunSettings),
      };
    }
  }

  async function patchAutoRunState(patch, { onlyIfActive = true } = {}) {
    if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) {
      return null;
    }
    try {
      const stored = (await chrome.storage.local.get([AUTORUN_STATE_STORAGE_KEY])) || {};
      const fresh = normalizeAutoRunState(stored[AUTORUN_STATE_STORAGE_KEY]);
      if (onlyIfActive && (!fresh.active || autoRunAbortRequested)) {
        renderAutoRunControls(fresh);
        return null;
      }
      const next = normalizeAutoRunState({
        ...fresh,
        ...patch,
        updatedAt: Date.now(),
      });
      await chrome.storage.local.set({ [AUTORUN_STATE_STORAGE_KEY]: next });
      renderAutoRunControls(next);
      return next;
    } catch {
      return null;
    }
  }

  async function stopAutoRunFromContent(reason) {
    autoRunAbortRequested = true;
    try {
      const res = await sendRuntimeMessage({ type: 'STOP_AUTORUN', reason: reason || '' });
      if (res && res.state) {
        renderAutoRunControls(res.state);
        return;
      }
    } catch {
      // Fallback to direct storage write if background worker is unreachable
    }
    await patchAutoRunState(
      {
        active: false,
        phase: 'stopped',
        statusText: reason || 'Stopped',
        nextActionAt: 0,
      },
      { onlyIfActive: false }
    );
  }

  /**
   * Cancelable sleep that verifies `qaAutoRun.active` every 400ms, keeps `qaAutoRun`
   * synced for popup status display, and updates the Shadow DOM countdown badge live.
   *
   * @param {number} ms
   * @param {string} phase
   * @param {string | ((sec: number) => string)} labelOrFormatter
   * @param {((sec: number) => string) | null} [pillDetailFormatter]
   * @returns {Promise<boolean>} true if completed while still active, false if cancelled
   */
  async function sleepWithCountdown(ms, phase, labelOrFormatter, pillDetailFormatter = null) {
    const duration = Math.max(0, Math.round(Number(ms) || 0));
    const endAt = Date.now() + duration;

    const formatStatus = (sec) =>
      typeof labelOrFormatter === 'function'
        ? labelOrFormatter(sec)
        : `${String(labelOrFormatter || 'Waiting')} ${sec}s`;

    const formatPillDetail = (sec) => {
      if (typeof pillDetailFormatter === 'function') {
        return pillDetailFormatter(sec);
      }
      if (phase === 'rpm_wait') return `RPM ${sec}s`;
      if (phase === 'api_retry_wait') {
        const prefix = typeof labelOrFormatter === 'string' && labelOrFormatter.trim()
          ? labelOrFormatter.trim()
          : 'API RETRY';
        return `${prefix} • ${sec}s`;
      }
      return `⏳ ${sec}s`;
    };

    let lastSec = Math.max(1, Math.ceil(duration / 1000));
    const initial = await patchAutoRunState(
      {
        phase,
        statusText: formatStatus(lastSec),
        nextActionAt: endAt,
      },
      { onlyIfActive: true }
    );
    if (!initial) {
      return false;
    }
    renderAutoRunControls(initial, formatPillDetail(lastSec));

    while (Date.now() < endAt) {
      const slice = Math.min(400, Math.max(0, endAt - Date.now()));
      await delay(slice);

      if (autoRunAbortRequested) {
        return false;
      }

      const { state } = await readAutoRunStorage();
      if (!state.active) {
        renderAutoRunControls(state);
        return false;
      }

      const remMs = Math.max(0, endAt - Date.now());
      const remSec = Math.max(0, Math.ceil(remMs / 1000));

      if (remSec !== lastSec && remMs > 0) {
        lastSec = remSec;
        const updated = await patchAutoRunState(
          {
            phase,
            statusText: formatStatus(remSec),
            nextActionAt: endAt,
          },
          { onlyIfActive: true }
        );
        if (!updated) {
          return false;
        }
        renderAutoRunControls(updated, formatPillDetail(remSec));
      } else {
        renderAutoRunControls(
          { ...state, phase, nextActionAt: endAt, statusText: formatStatus(remSec) },
          formatPillDetail(remSec)
        );
      }
    }

    if (autoRunAbortRequested) {
      return false;
    }
    const { state: finalState } = await readAutoRunStorage();
    return Boolean(finalState.active);
  }

  function isInsideExtensionUi(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE || typeof el.closest !== 'function') {
      return false;
    }
    return Boolean(
      el.closest('#yk-qa-root, .yk-qa-root, [data-yk-qa-widget], [data-yk-qa-ignore]')
    );
  }

  function isElementDisplayed(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) return false;
    let cur = el;
    while (cur && cur.nodeType === Node.ELEMENT_NODE) {
      if (cur.hidden) return false;
      try {
        const cs = window.getComputedStyle(cur);
        if (cs && (cs.display === 'none' || cs.visibility === 'hidden')) {
          return false;
        }
      } catch {
        // Ignore computedStyle errors
      }
      cur = cur.parentElement;
    }
    try {
      const cs = window.getComputedStyle(el);
      if (cs && cs.opacity === '0') return false;
      const rect = el.getBoundingClientRect();
      if (rect && rect.width === 0 && rect.height === 0) {
        return false;
      }
    } catch {
      // Ignore layout errors
    }
    return true;
  }

  function isClickableControlEnabled(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) return false;
    if (isInsideExtensionUi(el)) return false;
    if (el.disabled === true) return false;
    if (el.getAttribute('aria-disabled') === 'true') return false;
    if (el.classList && (el.classList.contains('disabled') || el.classList.contains('ui-state-disabled'))) {
      return false;
    }
    return isElementDisplayed(el);
  }

  function normalizeControlText(str) {
    return String(str || '')
      .replace(/\u00A0/g, ' ')
      .replace(/[\u200B-\u200D\uFEFF]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function getControlLabelText(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) return '';
    if (el.tagName === 'INPUT') {
      return normalizeControlText(
        el.value || el.getAttribute('value') || el.getAttribute('aria-label') || ''
      );
    }
    return normalizeControlText(
      el.innerText || el.textContent || el.getAttribute('aria-label') || ''
    );
  }

  function isForbiddenSubmitControl(el) {
    if (!el) return true;
    const texts = [
      getControlLabelText(el),
      el.getAttribute('aria-label') || '',
      el.getAttribute('title') || '',
      el.tagName === 'INPUT' ? el.value || '' : '',
    ];
    return texts.some((t) => t && FORBIDDEN_SUBMIT_REGEX.test(normalizeControlText(t)));
  }

  function isMathJaxFormulaControl(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) return false;
    if (el.tagName !== 'INPUT' && el.tagName !== 'TEXTAREA' && el.tagName !== 'SELECT') return false;
    if (el.matches && el.matches('.MathJax_Input, .gxst-formula-textbox, .gxst-formula-select')) return true;
    return Boolean(
      el.closest &&
        el.closest('.MathJax, .MathJax_SVG, .MathJax_Display, .MathJax_SVG_Display, .gxst-formula-box-wrap')
    );
  }

  function isOwnElementDisplayed(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE || el.hidden) return false;
    try {
      const cs = window.getComputedStyle(el);
      if (cs && (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0')) {
        return false;
      }
      const rect = el.getBoundingClientRect();
      if (rect && rect.width === 0 && rect.height === 0) {
        return false;
      }
    } catch {
      // Ignore layout errors
    }
    return true;
  }

  function isEditableTaskControl(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) return false;
    if (isInsideExtensionUi(el)) return false;
    if (el.closest && el.closest('.task-buttons')) return false;
    if (el.disabled === true) return false;
    if (el.getAttribute('aria-disabled') === 'true') return false;
    if (
      el.classList &&
      (el.classList.contains('disabled') ||
        el.classList.contains('ui-state-disabled') ||
        el.classList.contains('readonly'))
    ) {
      return false;
    }

    if (isMathJaxFormulaControl(el)) {
      if (el.readOnly) return false;
      return isOwnElementDisplayed(el);
    }

    if (el.tagName === 'TEXTAREA') {
      if (el.readOnly) return false;
      return isElementDisplayed(el);
    }

    if (el.tagName === 'INPUT') {
      const type = (el.getAttribute('type') || 'text').toLowerCase();
      if (type === 'radio' || type === 'checkbox') {
        if (isElementDisplayed(el)) return true;
        if (el.id) {
          const escapedId =
            typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
              ? CSS.escape(el.id)
              : String(el.id).replace(/([^\w-])/g, '\\$1');
          const explicitLbl = document.querySelector(`label[for="${escapedId}"]`);
          if (explicitLbl && isElementDisplayed(explicitLbl)) return true;
        }
        const wrapLbl = el.closest('label');
        return Boolean(wrapLbl && isElementDisplayed(wrapLbl));
      }
      if (el.readOnly) return false;
      return isElementDisplayed(el);
    }

    if (el.tagName === 'SELECT') {
      if (isElementDisplayed(el)) return true;
      const customWrap = el.closest('.ykl-select, .gxs-select, .custom-select, [data-custom-select]');
      return Boolean(customWrap && isElementDisplayed(customWrap));
    }

    return isElementDisplayed(el);
  }

  /**
   * Case A detector: returns the active task form/container if the page has `#taskhtml`
   * or `form.taskForm` with at least one editable input/radio/select/editor/drag-drop widget
   * or pending MathJax formula input (`script[type="math/mml"]` with `ykl-input` / `.gxst-formula-box-wrap`).
   */
  function detectActiveTaskForm() {
    const roots = [
      document.querySelector('form.taskForm'),
      document.querySelector('#taskhtml'),
    ].filter((el) => el && !isInsideExtensionUi(el) && isElementDisplayed(el));

    for (const root of roots) {
      let controls = [];
      try {
        controls = Array.from(root.querySelectorAll(EDITABLE_TASK_CONTROLS_SELECTOR));
      } catch {
        controls = [];
      }
      if (controls.some((ctrl) => isEditableTaskControl(ctrl))) {
        return root;
      }
      // Recognize MathJax formula inputs even before MathJax finishes typesetting
      if (root.querySelector('.gxst-formula-box-wrap')) {
        return root;
      }
      const scripts = root.querySelectorAll('script[type]');
      for (const sc of scripts) {
        const type = (sc.getAttribute('type') || '').toLowerCase();
        if (type.startsWith('math/mml') && (sc.textContent || '').includes('ykl-input')) {
          return root;
        }
      }
    }
    return null;
  }

  /**
   * Broader Case A detector: recognizes active task pages even when 0 standard editable
   * fields are present (e.g., iframe/canvas/unsupported widget inside `#taskhtml` or an
   * active `.test-ex-nav-v2__item.is-current` exercise view), so `extractor.js` can classify
   * `NO_SUPPORTED_FIELDS` or `ALREADY_ANSWERED` instead of silently skipping.
   */
  function detectActiveTaskPage() {
    const formRoot = detectActiveTaskForm();
    if (formRoot) return formRoot;

    const visibleContainer = [
      document.querySelector('form.taskForm'),
      document.querySelector('#taskhtml'),
    ].find((el) => el && !isInsideExtensionUi(el) && isElementDisplayed(el));

    if (!visibleContainer) return null;

    if (findTaskSubmitButton()) {
      return visibleContainer;
    }
    if (document.querySelector('.test-ex-nav-v2__item.is-current')) {
      return visibleContainer;
    }
    return null;
  }

  /**
   * Locate the enabled visible task Submit/Next button while strictly refusing
   * finish/cancel/back/exit/reset buttons.
   * Prioritizes `#submitAnswerBtn` inside `form.taskForm .task-buttons` before generic submit buttons.
   */
  function findTaskSubmitButton() {
    // 0. Highest priority: YaKlass canonical submit button `#submitAnswerBtn` inside `form.taskForm .task-buttons`
    const canonicalBtn =
      document.querySelector('form.taskForm .task-buttons #submitAnswerBtn') ||
      document.querySelector('form.taskForm #submitAnswerBtn') ||
      document.getElementById('submitAnswerBtn');
    if (canonicalBtn && isClickableControlEnabled(canonicalBtn) && !isForbiddenSubmitControl(canonicalBtn)) {
      return canonicalBtn;
    }

    const scopes = [
      { el: document.querySelector('form.taskForm'), allowGenericSubmit: true },
      { el: document.querySelector('#taskhtml'), allowGenericSubmit: true },
      { el: document.querySelector('.exercise-content'), allowGenericSubmit: true },
      { el: document.querySelector('main, [role="main"]'), allowGenericSubmit: false },
      { el: document.body, allowGenericSubmit: false },
    ].filter((s) => s.el);

    const candidateSelector = 'button, input[type="submit"], input[type="button"], a, [role="button"]';

    for (const scope of scopes) {
      const allCandidates = Array.from(scope.el.querySelectorAll(candidateSelector)).filter(
        (el) => isClickableControlEnabled(el) && !isForbiddenSubmitControl(el)
      );

      // 1. Primary answer-submit buttons ("Ответить!", "Сохранить ответ", "Сохранить")
      const primarySubmit =
        allCandidates.find(
          (el) => el.id === 'submitAnswerBtn' && !isForbiddenSubmitControl(el)
        ) ||
        allCandidates.find((el) => TASK_PRIMARY_SUBMIT_REGEX.test(getControlLabelText(el)));
      if (primarySubmit) {
        return primarySubmit;
      }

      // 2. Native submit buttons inside the task form / task container
      if (scope.allowGenericSubmit) {
        const nativeSubmit = allCandidates.find((el) => {
          if (el.tagName === 'INPUT' && (el.getAttribute('type') || '').toLowerCase() === 'submit') {
            return true;
          }
          if (el.tagName === 'BUTTON') {
            const attrType = (el.getAttribute('type') || '').toLowerCase();
            return attrType === 'submit' || (attrType === '' && el.type === 'submit' && Boolean(el.closest('form')));
          }
          return false;
        });
        if (nativeSubmit) {
          return nativeSubmit;
        }
      }

      // 3. Secondary progression buttons ("Далее", "Следующее задание", "Продолжить")
      const secondarySubmit = allCandidates.find((el) =>
        TASK_SUBMIT_REGEX.test(getControlLabelText(el))
      );
      if (secondarySubmit) {
        return secondarySubmit;
      }
    }

    return null;
  }

  function parseSameOriginLinkUrl(linkEl) {
    if (!linkEl || linkEl.tagName !== 'A') return null;
    const rawHref = (linkEl.getAttribute('href') || '').trim();
    if (!rawHref || rawHref === '#' || /^javascript:/i.test(rawHref)) return null;
    try {
      const parsedUrl = new URL(linkEl.href, window.location.href);
      if (parsedUrl.origin !== window.location.origin) return null;
      return `${parsedUrl.origin}${parsedUrl.pathname}${parsedUrl.search}`;
    } catch {
      return null;
    }
  }

  function getTestExNavBar() {
    return (
      document.querySelector('.vs-test.test-ex-nav-v2') ||
      document.querySelector('.test-ex-nav-v2')
    );
  }

  function getUnansweredTestNavKeySet(navBar) {
    const keys = new Set();
    if (!navBar) return keys;
    const links = navBar.querySelectorAll(
      '.test-ex-nav-v2__item:not(.is-answered):not(.is-current) a.test-ex-nav-v2__link'
    );
    for (const a of links) {
      const norm = parseSameOriginLinkUrl(a);
      if (norm) {
        keys.add(getTestAndTaskKeys(norm).taskKey);
      }
    }
    return keys;
  }

  function getAnsweredOrCurrentTestNavKeySet(navBar) {
    const keys = new Set();
    if (!navBar) return keys;
    const links = navBar.querySelectorAll(
      '.test-ex-nav-v2__item.is-answered a.test-ex-nav-v2__link, .test-ex-nav-v2__item.is-current a.test-ex-nav-v2__link'
    );
    for (const a of links) {
      const norm = parseSameOriginLinkUrl(a);
      if (norm) {
        keys.add(getTestAndTaskKeys(norm).taskKey);
      }
    }
    return keys;
  }

  /**
   * Locate the next unanswered task link inside the YaKlass top test bar `.vs-test.test-ex-nav-v2`.
   * Deduplicates strictly by canonical `getTestAndTaskKeys(link.href).taskKey` against
   * `solved` and current-session `failed` memory (never trusting raw URL equality).
   */
  function findUnansweredTestNavLink(navBar, memoryLookup, currentTaskKey) {
    if (!navBar) return null;

    const allItems = Array.from(navBar.querySelectorAll('.test-ex-nav-v2__item'));
    const currentIdx = allItems.findIndex((item) => item.classList.contains('is-current'));

    const unansweredLinks = Array.from(
      navBar.querySelectorAll(
        '.test-ex-nav-v2__item:not(.is-answered):not(.is-current) a.test-ex-nav-v2__link'
      )
    );

    const validLinks = [];
    for (const a of unansweredLinks) {
      if (!isClickableControlEnabled(a)) continue;
      const normUrl = parseSameOriginLinkUrl(a);
      if (!normUrl) continue;
      const linkKeys = getTestAndTaskKeys(normUrl);
      if (currentTaskKey && linkKeys.taskKey === currentTaskKey) continue;
      if (
        memoryLookup &&
        (memoryLookup.isSolved(linkKeys.testKey, linkKeys.taskKey) ||
          memoryLookup.isSessionFailed(linkKeys.testKey, linkKeys.taskKey))
      ) {
        continue;
      }
      validLinks.push(a);
    }

    if (validLinks.length === 0) return null;

    if (currentIdx >= 0) {
      const afterCurrent = [];
      const beforeCurrent = [];
      for (const a of validLinks) {
        const item = a.closest('.test-ex-nav-v2__item');
        const idx = item ? allItems.indexOf(item) : -1;
        if (idx > currentIdx) {
          afterCurrent.push(a);
        } else {
          beforeCurrent.push(a);
        }
      }
      return afterCurrent[0] || beforeCurrent[0] || null;
    }

    return validLinks[0];
  }

  function areAllTestNavItemsHandled(navBar, memoryLookup, currentKeys, justHandledCurrent = false) {
    if (!navBar) return false;
    const allItems = Array.from(navBar.querySelectorAll('.test-ex-nav-v2__item'));
    if (allItems.length === 0) return false;

    return allItems.every((item) => {
      if (item.classList.contains('is-answered')) return true;
      const link = item.querySelector('a.test-ex-nav-v2__link');
      const normUrl = link ? parseSameOriginLinkUrl(link) : null;
      if (normUrl) {
        const k = getTestAndTaskKeys(normUrl);
        if (
          memoryLookup &&
          (memoryLookup.isSolved(k.testKey, k.taskKey) ||
            memoryLookup.isSessionFailed(k.testKey, k.taskKey))
        ) {
          return true;
        }
      }
      if (item.classList.contains('is-current')) {
        if (justHandledCurrent) return true;
        if (
          currentKeys &&
          memoryLookup &&
          (memoryLookup.isSolved(currentKeys.testKey, currentKeys.taskKey) ||
            memoryLookup.isSessionFailed(currentKeys.testKey, currentKeys.taskKey))
        ) {
          return true;
        }
      }
      return false;
    });
  }

  /**
   * Fallback "Next task" link (`a.nav-btn-right`):
   * Allowed ONLY if it points to an unanswered & unrecorded task in `.test-ex-nav-v2`
   * OR no `.test-ex-nav-v2` bar is present.
   */
  function findFallbackNextBtnRight(navBar, memoryLookup, currentTaskKey) {
    const candidates = Array.from(document.querySelectorAll('a.nav-btn-right'));
    if (candidates.length === 0) return null;

    const unansweredNavKeys = navBar ? getUnansweredTestNavKeySet(navBar) : null;

    for (const a of candidates) {
      if (!isClickableControlEnabled(a)) continue;
      if (isForbiddenSubmitControl(a)) continue;
      const normUrl = parseSameOriginLinkUrl(a);
      if (!normUrl) continue;
      const linkKeys = getTestAndTaskKeys(normUrl);
      if (currentTaskKey && linkKeys.taskKey === currentTaskKey) continue;
      if (
        memoryLookup &&
        (memoryLookup.isSolved(linkKeys.testKey, linkKeys.taskKey) ||
          memoryLookup.isSessionFailed(linkKeys.testKey, linkKeys.taskKey))
      ) {
        continue;
      }

      if (navBar) {
        if (!unansweredNavKeys.has(linkKeys.taskKey)) {
          continue;
        }
      } else if (isTaskLinkMarkedCompleted(a)) {
        continue;
      }

      return a;
    }

    return null;
  }

  /**
   * Overview link (`a.test-ex-nav-v2__overview`, "Список заданий") when all tasks in `.test-ex-nav-v2` are handled.
   */
  function findTestNavOverviewLink(navBar, currentNormalizedUrl) {
    const link =
      (navBar && navBar.querySelector('a.test-ex-nav-v2__overview')) ||
      document.querySelector('a.test-ex-nav-v2__overview');
    if (!link || !isClickableControlEnabled(link)) return null;
    const normUrl = parseSameOriginLinkUrl(link);
    if (!normUrl || normUrl === currentNormalizedUrl) return null;
    return link;
  }

  /**
   * Case B Step 1: Find a visible "Next task" / "Start" / "Continue" button or link.
   */
  function findNextOrStartButton(memoryLookup = null, currentTaskKey = '') {
    const navBar = getTestExNavBar();
    const unansweredNavKeys = navBar ? getUnansweredTestNavKeySet(navBar) : null;
    const answeredNavKeys = navBar ? getAnsweredOrCurrentTestNavKeySet(navBar) : null;

    const scopes = [
      document.querySelector('.exercise-content'),
      document.querySelector('.testwork'),
      document.querySelector('main, [role="main"]'),
      document.body,
    ].filter(Boolean);

    const selector = 'a, button, input[type="submit"], input[type="button"], [role="button"]';

    for (const scope of scopes) {
      const candidates = Array.from(scope.querySelectorAll(selector));
      for (const el of candidates) {
        if (!isClickableControlEnabled(el)) continue;
        if (el.closest('header, nav, footer') && !el.matches('a.nav-btn-right')) continue;

        if (el.tagName === 'A') {
          const normUrl = parseSameOriginLinkUrl(el);
          if (normUrl) {
            const linkKeys = getTestAndTaskKeys(normUrl);
            if (currentTaskKey && linkKeys.taskKey === currentTaskKey) continue;
            if (
              memoryLookup &&
              (memoryLookup.isSolved(linkKeys.testKey, linkKeys.taskKey) ||
                memoryLookup.isSessionFailed(linkKeys.testKey, linkKeys.taskKey))
            ) {
              continue;
            }
            if (navBar) {
              if (el.matches('a.nav-btn-right') && !unansweredNavKeys.has(linkKeys.taskKey)) {
                continue;
              }
              if (answeredNavKeys.has(linkKeys.taskKey)) {
                continue;
              }
            }
          }
        }

        const label = getControlLabelText(el);
        if (CASE_B_NEXT_REGEX.test(label) && !isForbiddenSubmitControl(el)) {
          return el;
        }
      }
    }
    return null;
  }

  function hasCompletedClassToken(el) {
    if (!el || typeof el.className !== 'string') return false;
    const tokens = el.className.toLowerCase().split(/\s+/).filter(Boolean);
    const negatedRe = /unsolved|undone|unanswered|incomplete|unchecked|not-done|not-answered|not-solved/;
    const completedRe = /solved|done|answered|complete|passed|checked/;
    return tokens.some((tok) => !negatedRe.test(tok) && completedRe.test(tok));
  }

  function hasCompletedStatusText(rawText) {
    const text = normalizeControlText(rawText);
    if (!text) return false;
    if (/[✓✔☑✅]/.test(text)) return true;
    const strippedNegations = text.replace(/не\s+(?:выполнено|отвечено|проверено)/gi, '');
    return /(?:^|[^а-яёa-z])(выполнено|отвечено|проверено)(?=$|[^а-яёa-z])/i.test(
      strippedNegations
    );
  }

  function isTaskLinkMarkedCompleted(linkEl) {
    if (!linkEl) return false;

    const checkNodeMeta = (node) => {
      if (!node || node.nodeType !== Node.ELEMENT_NODE) return false;
      if (hasCompletedClassToken(node)) return true;
      const aria = node.getAttribute('aria-label') || '';
      const title = node.getAttribute('title') || '';
      if (hasCompletedStatusText(aria) || hasCompletedStatusText(title)) return true;
      return false;
    };

    if (checkNodeMeta(linkEl) || hasCompletedStatusText(linkEl.textContent)) {
      return true;
    }

    const linkIcons = linkEl.querySelectorAll('i, svg, span, [class*="icon"], [class*="status"], [class*="check"]');
    for (const icon of linkIcons) {
      if (checkNodeMeta(icon)) return true;
    }

    const row = linkEl.closest('tr, li, .task-item, .testwork-task, .card, .list-group-item');
    if (row && row !== document.body && !isInsideExtensionUi(row)) {
      const rowTaskLinks = row.querySelectorAll('a[href]');
      if (rowTaskLinks.length <= 3) {
        if (checkNodeMeta(row) || hasCompletedStatusText(row.textContent)) {
          return true;
        }
        const statusEls = row.querySelectorAll(
          'i, svg, span, td, [class*="status"], [class*="state"], [class*="icon"], [class*="check"], [class*="done"], [class*="badge"]'
        );
        for (const st of statusEls) {
          if (checkNodeMeta(st)) return true;
        }
      }
    }

    return false;
  }

  /**
   * Case B Step 2: Find the next unanswered task link in the YaKlass test nav bar or test task list.
   * Deduplicates strictly by canonical `getTestAndTaskKeys(link.href).taskKey`.
   */
  function findUnansweredTaskLink(memoryLookup, currentTaskKey) {
    const navBar = getTestExNavBar();
    if (navBar) {
      const navLink = findUnansweredTestNavLink(navBar, memoryLookup, currentTaskKey);
      if (navLink) return navLink;
    }

    const taskListSelectors = [
      '.testwork a[href]',
      '[class*="testwork"] a[href]',
      '.task-list a[href]',
      '[class*="task-list"] a[href]',
      '.tasks-list a[href]',
      'table a[href]',
      'main a[href]',
      'a[href]',
    ];

    const seen = new Set();
    const candidates = [];

    for (const sel of taskListSelectors) {
      let nodes = [];
      try {
        nodes = Array.from(document.querySelectorAll(sel));
      } catch {
        continue;
      }
      for (const a of nodes) {
        if (seen.has(a)) continue;
        seen.add(a);
        candidates.push(a);
      }
    }

    for (const a of candidates) {
      if (!isClickableControlEnabled(a)) continue;
      if (a.closest('header, nav, footer')) continue;

      const rawHref = (a.getAttribute('href') || '').trim();
      if (!rawHref || rawHref === '#' || /^javascript:/i.test(rawHref)) continue;

      let parsedUrl;
      try {
        parsedUrl = new URL(a.href, window.location.href);
      } catch {
        continue;
      }
      if (parsedUrl.origin !== window.location.origin) continue;

      const normUrl = `${parsedUrl.origin}${parsedUrl.pathname}${parsedUrl.search}`;
      const linkKeys = getTestAndTaskKeys(normUrl);
      if (currentTaskKey && linkKeys.taskKey === currentTaskKey) continue;
      if (
        memoryLookup &&
        (memoryLookup.isSolved(linkKeys.testKey, linkKeys.taskKey) ||
          memoryLookup.isSessionFailed(linkKeys.testKey, linkKeys.taskKey))
      ) {
        continue;
      }

      const matchesTaskHref = /Exercise|TestWorkRun/i.test(`${parsedUrl.pathname}${parsedUrl.search}`);
      const insideTaskContainer = Boolean(
        a.closest('.testwork, [class*="testwork"], .task-list, [class*="task-list"], .tasks-list, table')
      );
      if (!matchesTaskHref && !insideTaskContainer) continue;

      const label = getControlLabelText(a);
      if (FORBIDDEN_SUBMIT_REGEX.test(label) || FINISH_TEST_REGEX.test(label)) continue;

      if (isTaskLinkMarkedCompleted(a)) continue;

      return a;
    }

    return null;
  }

  /**
   * Case B Step 3: Find a visible final Finish Test button.
   */
  function findFinishTestButton() {
    const selector = 'button, input[type="submit"], input[type="button"], a, [role="button"]';
    const candidates = Array.from(document.querySelectorAll(selector));
    for (const el of candidates) {
      if (!isClickableControlEnabled(el)) continue;
      if (el.closest('header, nav, footer')) continue;
      const label = getControlLabelText(el);
      if (FINISH_TEST_REGEX.test(label)) {
        return el;
      }
    }
    return null;
  }

  function clickControlSafely(el) {
    if (!el) return;
    try {
      if (typeof el.scrollIntoView === 'function') {
        el.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
      }
    } catch {
      // Ignore scroll errors
    }
    el.click();
  }

  async function handleAutoRunToggleClick() {
    if (isTogglingAutoRun) return;
    isTogglingAutoRun = true;
    if (ui.autoRunBtn) {
      ui.autoRunBtn.disabled = true;
    }

    try {
      const { state } = await readAutoRunStorage();
      if (state.active) {
        await stopAutoRunFromContent('Stopped by user');
        showToast('Auto-Run stopped.', 'info', { autoHideMs: 2500 });
      } else {
        autoRunAbortRequested = false;
        const response = await sendRuntimeMessage({ type: 'START_AUTORUN' });
        if (!response.ok) {
          showErrorToast(response.error || 'Could not start Auto-Run.', true);
          return;
        }
        if (response.state) {
          renderAutoRunControls(response.state);
        }
        if (!autoRunLoopRunning) {
          runAutoRunLoop().catch(() => {});
        }
      }
    } catch (err) {
      showErrorToast(
        err && err.message ? err.message : 'Failed to toggle Auto-Run.',
        true
      );
    } finally {
      isTogglingAutoRun = false;
      if (ui.autoRunBtn) {
        ui.autoRunBtn.disabled = false;
      }
    }
  }

  async function recordAutoRunTaskFailure(taskMeta, reasonCode, message) {
    await recordFailedTaskMemory(taskMeta, reasonCode, message);
    const { state } = await readAutoRunStorage();
    const existingList = Array.isArray(state.failedTaskList) ? state.failedTaskList : [];
    const nextEntry = {
      taskKey: taskMeta.taskKey,
      pos: taskMeta.pos || '',
      title: taskMeta.title || '',
      reasonCode: String(reasonCode || 'EXTRACTION_FAILED'),
      message: String(message || '').slice(0, 500),
    };
    const filtered = existingList.filter((item) => item && item.taskKey !== taskMeta.taskKey);
    filtered.push(nextEntry);
    await patchAutoRunState({ failedTaskList: filtered }, { onlyIfActive: false });
    return filtered;
  }

  async function runAutoRunLoop() {
    if (autoRunLoopRunning) {
      return;
    }
    autoRunLoopRunning = true;
    autoRunAbortRequested = false;

    try {
      // If a manual Auto-Fill is already running, wait briefly until it finishes
      while (isProcessing && !autoRunAbortRequested) {
        const { state } = await readAutoRunStorage();
        if (!state.active) return;
        await delay(250);
      }

      const MAX_SPA_STEPS = 50;
      for (let step = 0; step < MAX_SPA_STEPS; step++) {
        if (autoRunAbortRequested) return;

        const { state, settings } = await readAutoRunStorage();
        if (!state.active) {
          renderAutoRunControls(state);
          return;
        }

        renderAutoRunControls(state);

        // Sync any DOM `.is-answered` tasks in `.test-ex-nav-v2` into persistent solved memory
        const topNavBar = getTestExNavBar();
        if (topNavBar) {
          await syncDomAnsweredTasks(topNavBar);
        }

        const allMemory = await readAllSolvedMemory();
        const memoryLookup = createMemoryLookup(allMemory, state);

        const currentUrl = normalizePageUrl(window.location.href);
        const taskMeta = getCurrentTaskMeta(window.location.href);
        const activeTaskRoot = detectActiveTaskPage();
        let handledCurrentHere = false;
        let submittedFromUrl = '';
        let shouldRunCaseB = !activeTaskRoot;

        // -------------------------------------------------------------------
        // Case A — Active Task Page
        // -------------------------------------------------------------------
        if (activeTaskRoot) {
          // 0. Smart Skip BEFORE calling any API or consuming RPM
          const posLabel = taskMeta.pos ? `#${taskMeta.pos}` : taskMeta.taskKey;
          const isCurrentNavAnswered = Boolean(
            document.querySelector('.test-ex-nav-v2__item.is-current.is-answered')
          );

          if (isCurrentNavAnswered) {
            await recordSolvedTask(taskMeta, 'dom_is_answered');
            await logToBackground('info', `Skipped solved task ${posLabel} (DOM .is-answered)`);
            showToast(`Skipped solved task ${posLabel}`, 'info', { autoHideMs: 2500 });
            handledCurrentHere = true;
            shouldRunCaseB = true;
          } else if (memoryLookup.isSolved(taskMeta.testKey, taskMeta.taskKey)) {
            await logToBackground('info', `Skipped solved task ${posLabel} (persistent memory)`);
            showToast(`Skipped solved task ${posLabel}`, 'info', { autoHideMs: 2500 });
            handledCurrentHere = true;
            shouldRunCaseB = true;
          } else if (memoryLookup.isSessionFailed(taskMeta.testKey, taskMeta.taskKey)) {
            await logToBackground(
              'info',
              `Skipped failed task ${posLabel} (already failed in this Auto-Run session)`
            );
            handledCurrentHere = true;
            shouldRunCaseB = true;
          }

          let prePayload = null;

          if (!shouldRunCaseB) {
            // 1. Anti-loop check (by canonical taskKey, only when stuck on same submitted task)
            const lastSubmittedKey = state.lastSubmittedUrl
              ? getTestAndTaskKeys(state.lastSubmittedUrl).taskKey
              : '';
            if (lastSubmittedKey && taskMeta.taskKey === lastSubmittedKey) {
              const nextRetries = (state.sameUrlRetries || 0) + 1;
              await patchAutoRunState({ sameUrlRetries: nextRetries }, { onlyIfActive: true });
              if (nextRetries >= 2) {
                await stopAutoRunFromContent('Task did not advance after submit');
                showAlertBanner({
                  headline: 'АВТОПИЛОТ ОСТАНОВЛЕН: ЗАДАНИЕ НЕ ПЕРЕКЛЮЧИЛОСЬ ПОСЛЕ ОТПРАВКИ',
                  reasonLine: `ПРИЧИНА: СТРАНИЦА ЗАДАНИЯ ${posLabel} ОСТАЛАСЬ ПРЕЖНЕЙ ПОСЛЕ ПОВТОРНОЙ ОТПРАВКИ`,
                  diagnostics: `taskKey=${taskMeta.taskKey}`,
                  variant: 'warning',
                });
                return;
              }
            } else if (state.sameUrlRetries > 0) {
              await patchAutoRunState({ sameUrlRetries: 0 }, { onlyIfActive: true });
            }

            // 2. Pre-extract task diagnostics BEFORE RPM gate / API call
            const extractor = ykNs.extractor;
            if (extractor && typeof extractor.extractTaskContext === 'function') {
              try {
                prePayload = await extractor.extractTaskContext();
              } catch (extractErr) {
                const errMsg =
                  extractErr && extractErr.message
                    ? extractErr.message
                    : 'Unexpected extraction error';
                await reportClassifiedTaskFailure({
                  reasonCode: 'EXTRACTION_FAILED',
                  taskMeta,
                  extraDiagLines: [errMsg],
                  variant: 'error',
                });
                await recordAutoRunTaskFailure(taskMeta, 'EXTRACTION_FAILED', errMsg);
                if (!settings.skipUnsolvableTasks) {
                  await stopAutoRunFromContent(`Extraction failed on task ${posLabel}`);
                  return;
                }
                const alive = await sleepWithCountdown(
                  1500,
                  'navigating',
                  (sec) => `Skipping broken task in ${sec}s`,
                  (sec) => `⏳ ${sec}s`
                );
                if (!alive) return;
                handledCurrentHere = true;
                shouldRunCaseB = true;
              }
            }

            if (!shouldRunCaseB && prePayload) {
              const diag = prePayload.taskDiagnostics || null;
              const fieldsCount = Array.isArray(prePayload.fields) ? prePayload.fields.length : 0;
              const dragCount = Array.isArray(prePayload.dragItems) ? prePayload.dragItems.length : 0;
              const dropCount = Array.isArray(prePayload.dropZones) ? prePayload.dropZones.length : 0;

              if (diag && diag.isAlreadyAnsweredDom) {
                await recordSolvedTask(taskMeta, 'dom_is_answered');
                await logToBackground('info', `Skipped solved task ${posLabel} (read-only DOM)`);
                showToast(`Skipped solved task ${posLabel}`, 'info', { autoHideMs: 2500 });
                handledCurrentHere = true;
                shouldRunCaseB = true;
              } else if (!prePayload.containerFound) {
                const reported = await reportClassifiedTaskFailure({
                  reasonCode: 'EXTRACTION_FAILED',
                  taskMeta,
                  diagnostics: diag,
                  extraDiagLines: ['#taskhtml missing during Auto-Run.'],
                  variant: 'error',
                });
                await recordAutoRunTaskFailure(taskMeta, 'EXTRACTION_FAILED', reported.reasonText);
                if (!settings.skipUnsolvableTasks) {
                  await stopAutoRunFromContent(`Extraction failed on task ${posLabel}`);
                  return;
                }
                const alive = await sleepWithCountdown(
                  1500,
                  'navigating',
                  (sec) => `Skipping task in ${sec}s`,
                  (sec) => `⏳ ${sec}s`
                );
                if (!alive) return;
                handledCurrentHere = true;
                shouldRunCaseB = true;
              } else if (fieldsCount === 0 && dragCount === 0 && dropCount === 0) {
                const reported = await reportClassifiedTaskFailure({
                  reasonCode: 'NO_SUPPORTED_FIELDS',
                  taskMeta,
                  diagnostics: diag,
                  variant: 'error',
                });
                await recordAutoRunTaskFailure(taskMeta, 'NO_SUPPORTED_FIELDS', reported.reasonText);
                if (!settings.skipUnsolvableTasks) {
                  await stopAutoRunFromContent(`No supported fields on task ${posLabel}`);
                  return;
                }
                const alive = await sleepWithCountdown(
                  1500,
                  'navigating',
                  (sec) => `Skipping unsupported task in ${sec}s`,
                  (sec) => `⏳ ${sec}s`
                );
                if (!alive) return;
                handledCurrentHere = true;
                shouldRunCaseB = true;
              }
            }
          }

          if (!shouldRunCaseB) {
            // 3. Record start time and humanized target duration
            const taskStartedAt = Date.now();
            const targetSec =
              settings.minSec + Math.random() * Math.max(0, settings.maxSec - settings.minSec);

            // 4. Inner API Retry Backoff Loop on the SAME current task
            let fillOutcome = null;
            while (true) {
              if (autoRunAbortRequested) return;
              const loopSnap = await readAutoRunStorage();
              if (!loopSnap.state.active) return;

              // 4a. RPM Gate
              while (true) {
                if (autoRunAbortRequested) return;
                const latestBeforeRpm = await readAutoRunStorage();
                if (!latestBeforeRpm.state.active) return;

                const rpmRes = await sendRuntimeMessage({ type: 'CHECK_AND_RECORD_RPM' });
                if (rpmRes && rpmRes.allowed) {
                  break;
                }
                const waitMs = Math.max(1000, Number(rpmRes && rpmRes.waitMs) || 5000);
                const stillActive = await sleepWithCountdown(
                  waitMs,
                  'rpm_wait',
                  (sec) => `RPM limit: ${sec}s`,
                  (sec) => `RPM ${sec}s`
                );
                if (!stillActive) return;
              }

              // 4b. RUN_ANALYSIS + Form-filling pipeline
              const solvingState = await patchAutoRunState(
                {
                  phase: 'solving',
                  statusText: 'Solving task...',
                  nextActionAt: 0,
                },
                { onlyIfActive: true }
              );
              if (!solvingState) return;

              fillOutcome = await executeAutoFillPipeline({
                isAutoRun: true,
                preExtractedPayload: prePayload,
              });

              const afterSolve = await readAutoRunStorage();
              if (!afterSolve.state.active || autoRunAbortRequested) {
                return;
              }

              // Handle API-level failure (all providers failed / 0 enabled / all 401-403 invalid)
              if (fillOutcome.apiFailed) {
                const failureMeta = fillOutcome.failureMeta || {};
                const latestErr = fillOutcome.error || 'All API providers failed.';
                const latestDetails = fillOutcome.details || latestErr;
                const activeSettings = afterSolve.settings;

                if (failureMeta.enabledCount === 0) {
                  const headline = 'ОШИБКА: НЕ ДОБАВЛЕНО НИ ОДНОГО АКТИВНОГО API-ПРОВАЙДЕРА';
                  const reasonLine =
                    'ПРИЧИНА: ОТКРОЙТЕ POPUP РАСШИРЕНИЯ И ДОБАВЬТЕ ХОТЯ БЫ ОДИН ВКЛЮЧЁННЫЙ API-КЛЮЧ';
                  await stopAutoRunFromContent(headline);
                  await logToBackground('error', headline, latestErr);
                  showAlertBanner({
                    headline,
                    reasonLine,
                    diagnostics: latestErr,
                    variant: 'error',
                  });
                  return;
                }

                if (failureMeta.allInvalid === true) {
                  const headline =
                    'АВТОПИЛОТ ОСТАНОВЛЕН: ВСЕ API-КЛЮЧИ ОТКЛОНЕНЫ (401/403). ПРОВЕРЬТЕ КЛЮЧИ ИЛИ ДОБАВЬТЕ РАБОЧИЕ';
                  const reasonLine =
                    'ПРИЧИНА: ВСЕ АКТИВНЫЕ ПРОВАЙДЕРЫ ВЕРНУЛИ ОШИБКУ АВТОРИЗАЦИИ (HTTP 401/403)';
                  await stopAutoRunFromContent(headline);
                  await logToBackground('error', headline, latestDetails);
                  showAlertBanner({
                    headline,
                    reasonLine,
                    diagnostics: latestErr,
                    variant: 'error',
                  });
                  return;
                }

                // Recoverable temporary failure (429 / 5xx / timeout / network / parse / mixed)
                const nextRound = (afterSolve.state.apiRetryRound || 0) + 1;
                const maxRounds = activeSettings.maxApiRetryRounds;

                await patchAutoRunState(
                  {
                    apiRetryRound: nextRound,
                    lastAllApiError: latestErr,
                  },
                  { onlyIfActive: true }
                );

                if (nextRound > maxRounds) {
                  const headline = `АВТОПИЛОТ ОСТАНОВЛЕН: ВСЕ API НЕ ОТВЕТИЛИ ПОСЛЕ ${maxRounds} ПОПЫТОК ПОВТОРА`;
                  const reasonLine = `ПРИЧИНА: ИСЧЕРПАН ЛИМИТ ПОВТОРНЫХ ПОПЫТОК (${maxRounds}/${maxRounds})`;
                  await stopAutoRunFromContent(headline);
                  await logToBackground('error', headline, latestDetails);
                  await persistAnswerNote({
                    ts: Date.now(),
                    url: window.location.href,
                    ok: false,
                    providerName: '',
                    model: '',
                    explanation: '',
                    answers: [],
                    dragActions: [],
                    reorderActions: [],
                    failedFields: [],
                    error: `${headline}\n${reasonLine}\n${latestErr}`,
                  });
                  showAlertBanner({
                    headline,
                    reasonLine,
                    diagnostics: latestErr,
                    variant: 'error',
                  });
                  return;
                }

                const waitSec = Math.min(
                  activeSettings.maxRetryDelaySec,
                  Math.round(
                    activeSettings.baseRetryDelaySec *
                      Math.pow(activeSettings.retryBackoffMultiplier, nextRound - 1)
                  )
                );

                await logToBackground(
                  'warn',
                  `All APIs failed. Retry round ${nextRound}/${maxRounds} scheduled in ${waitSec}s`,
                  latestErr
                );

                const retryBannerLabel = `ВСЕ API НЕДОСТУПНЫ • ПОВТОР ${nextRound}/${maxRounds}`;
                const stillActiveAfterRetryWait = await sleepWithCountdown(
                  waitSec * 1000,
                  'api_retry_wait',
                  retryBannerLabel
                );
                if (!stillActiveAfterRetryWait) return;

                try {
                  await sendRuntimeMessage({
                    type: 'PREPARE_API_RETRY_ROUND',
                    round: nextRound,
                    maxRounds,
                  });
                } catch {
                  // Continue retry attempt even if status reset failed
                }

                // Re-attempt RUN_ANALYSIS on the SAME current task
                continue;
              }

              // Any successful API response resets apiRetryRound immediately!
              if (
                (fillOutcome.apiSucceeded || fillOutcome.ok) &&
                (afterSolve.state.apiRetryRound > 0 || afterSolve.state.lastAllApiError)
              ) {
                await patchAutoRunState(
                  { apiRetryRound: 0, lastAllApiError: '' },
                  { onlyIfActive: true }
                );
              }
              break;
            }

            if (!fillOutcome) return;

            if (fillOutcome.alreadyAnswered || fillOutcome.reasonCode === 'ALREADY_ANSWERED') {
              await recordSolvedTask(taskMeta, 'dom_is_answered');
              handledCurrentHere = true;
              shouldRunCaseB = true;
            } else if (
              fillOutcome.reasonCode === 'NO_SUPPORTED_FIELDS' ||
              fillOutcome.reasonCode === 'IMAGES_MISSING' ||
              fillOutcome.reasonCode === 'LLM_COULD_NOT_SOLVE' ||
              fillOutcome.reasonCode === 'EXTRACTION_FAILED'
            ) {
              await recordAutoRunTaskFailure(
                taskMeta,
                fillOutcome.reasonCode,
                fillOutcome.error || FAILURE_REASON_UPPER[fillOutcome.reasonCode] || 'Task failed'
              );
              if (!settings.skipUnsolvableTasks) {
                await stopAutoRunFromContent(
                  `${fillOutcome.reasonCode} on task ${posLabel}`
                );
                return;
              }
              const alive = await sleepWithCountdown(
                1500,
                'navigating',
                (sec) => `Skipping failed task in ${sec}s`,
                (sec) => `⏳ ${sec}s`
              );
              if (!alive) return;
              handledCurrentHere = true;
              shouldRunCaseB = true;
            } else if (fillOutcome.reasonCode === 'FILL_FAILED') {
              await recordAutoRunTaskFailure(
                taskMeta,
                'FILL_FAILED',
                fillOutcome.error || FAILURE_REASON_UPPER.FILL_FAILED
              );
              if (settings.stopOnFillError) {
                const failCount = Array.isArray(fillOutcome.failedFields)
                  ? fillOutcome.failedFields.length
                  : 1;
                await stopAutoRunFromContent(`${failCount} field(s) failed to fill`);
                openCardOnTab('answer');
                return;
              }
              const alive = await sleepWithCountdown(
                1500,
                'navigating',
                (sec) => `Skipping fill-failed task in ${sec}s`,
                (sec) => `⏳ ${sec}s`
              );
              if (!alive) return;
              handledCurrentHere = true;
              shouldRunCaseB = true;
            } else if (!fillOutcome.ok) {
              await stopAutoRunFromContent(fillOutcome.error || 'Analysis failed');
              showErrorToast(fillOutcome.error || 'Analysis failed.', true);
              return;
            } else {
              // 5. Humanized Delay before clicking Submit
              const elapsedMs = Date.now() - taskStartedAt;
              const remainingMs = Math.max(1500, Math.round(targetSec * 1000 - elapsedMs));
              const stillActiveAfterDelay = await sleepWithCountdown(
                remainingMs,
                'delay_wait',
                (sec) => `Submit in ${sec}s`,
                (sec) => `⏳ ${sec}s`
              );
              if (!stillActiveAfterDelay) return;

              // 6. Re-verify active, locate submit button, record solved memory, and click Submit
              const preSubmit = await readAutoRunStorage();
              if (!preSubmit.state.active || autoRunAbortRequested) return;

              const submitBtn = findTaskSubmitButton();
              if (!submitBtn) {
                await reportClassifiedTaskFailure({
                  reasonCode: 'FILL_FAILED',
                  taskMeta,
                  extraDiagLines: ['Submit button (#submitAnswerBtn) not found after filling.'],
                  variant: 'warning',
                });
                await recordAutoRunTaskFailure(
                  taskMeta,
                  'FILL_FAILED',
                  'Submit button not found'
                );
                await stopAutoRunFromContent('Submit button not found');
                return;
              }

              const nextVisited = Array.from(
                new Set([...(preSubmit.state.visitedTaskUrls || []), currentUrl])
              );
              const nextSolvedCount = (preSubmit.state.solvedCount || 0) + 1;

              const savedSubmit = await patchAutoRunState(
                {
                  visitedTaskUrls: nextVisited,
                  lastSubmittedUrl: currentUrl,
                  solvedCount: nextSolvedCount,
                  phase: 'submitting',
                  statusText: 'Submitting answer...',
                  nextActionAt: 0,
                },
                { onlyIfActive: true }
              );
              if (!savedSubmit) return;

              // Record taskKey into persistent solved memory ONLY on successful fill + submit click
              await recordSolvedTask(taskMeta, 'autorun_submit');

              submittedFromUrl = currentUrl;
              handledCurrentHere = true;
              clickControlSafely(submitBtn);

              // Wait 3500ms after clicking; if page did not reload, continue to Case B
              const aliveAfterSubmit = await sleepWithCountdown(
                3500,
                'submitting',
                (sec) => `Waiting after submit (${sec}s)`,
                () => 'Submitting…'
              );
              if (!aliveAfterSubmit) return;

              shouldRunCaseB = true;
            }
          }
        }

        // -------------------------------------------------------------------
        // Case B — Test Overview / Between-Tasks / Post-Submit Page
        // -------------------------------------------------------------------
        if (shouldRunCaseB) {
          const { state: bState, settings: bSettings } = await readAutoRunStorage();
          if (!bState.active || autoRunAbortRequested) return;

          const nowUrl = normalizePageUrl(window.location.href);
          const nowKeys = getTestAndTaskKeys(window.location.href);
          const navBar = getTestExNavBar();
          if (navBar) {
            await syncDomAnsweredTasks(navBar);
          }

          const latestMemoryMap = await readAllSolvedMemory();
          const bMemoryLookup = createMemoryLookup(latestMemoryMap, bState);

          const navigateToLink = async (linkEl, countdownText, loadingText) => {
            const stillActive = await sleepWithCountdown(
              1500,
              'navigating',
              countdownText,
              (sec) => `⏳ ${sec}s`
            );
            if (!stillActive) return 'stopped';

            const targetHref = linkEl && linkEl.tagName === 'A' ? linkEl.href : '';
            clickControlSafely(linkEl);

            const aliveAfterNav = await sleepWithCountdown(
              3500,
              'navigating',
              () => loadingText,
              () => 'Next…'
            );
            if (!aliveAfterNav) return 'stopped';

            const postClickUrl = normalizePageUrl(window.location.href);
            if (postClickUrl !== nowUrl) {
              return 'continue';
            }
            if (targetHref && /^https?:/i.test(targetHref)) {
              window.location.assign(targetHref);
              return 'done';
            }
            if (detectActiveTaskPage()) {
              return 'continue';
            }
            return 'done';
          };

          // 1. Real YaKlass top task bar `.vs-test.test-ex-nav-v2` navigation
          if (navBar) {
            // 1a. Unanswered & unrecorded task links in `.test-ex-nav-v2`
            const navUnanswered = findUnansweredTestNavLink(navBar, bMemoryLookup, nowKeys.taskKey);
            if (navUnanswered) {
              const res = await navigateToLink(
                navUnanswered,
                (sec) => `Opening task in ${sec}s`,
                'Opening task...'
              );
              if (res === 'continue') continue;
              return;
            }

            // 1b. Fallback `a.nav-btn-right` ONLY if it points to an unanswered task in `.test-ex-nav-v2`
            const navNextRight = findFallbackNextBtnRight(navBar, bMemoryLookup, nowKeys.taskKey);
            if (navNextRight) {
              const res = await navigateToLink(
                navNextRight,
                (sec) => `Next task in ${sec}s`,
                'Loading next task...'
              );
              if (res === 'continue') continue;
              return;
            }

            // 1c. All tasks in `.test-ex-nav-v2` are answered/handled -> navigate to Overview ("Список заданий")
            const justHandledHere = Boolean(
              handledCurrentHere || (submittedFromUrl && submittedFromUrl === nowUrl)
            );
            if (areAllTestNavItemsHandled(navBar, bMemoryLookup, nowKeys, justHandledHere)) {
              const overviewLink = findTestNavOverviewLink(navBar, nowUrl);
              if (overviewLink) {
                const res = await navigateToLink(
                  overviewLink,
                  (sec) => `Opening overview in ${sec}s`,
                  'Opening test overview...'
                );
                if (res === 'continue') continue;
                return;
              }
            }
          }

          // 2. Fallback "Next task" (`a.nav-btn-right` when no `.test-ex-nav-v2` bar) or Start/Continue button
          const nextBtn =
            (!navBar ? findFallbackNextBtnRight(null, bMemoryLookup, nowKeys.taskKey) : null) ||
            findNextOrStartButton(bMemoryLookup, nowKeys.taskKey);
          if (nextBtn) {
            const res = await navigateToLink(
              nextBtn,
              (sec) => `Next task in ${sec}s`,
              'Loading next task...'
            );
            if (res === 'continue') continue;
            return;
          }

          // 3. Unanswered task link in a test overview task list
          const unansweredLink = findUnansweredTaskLink(bMemoryLookup, nowKeys.taskKey);
          if (unansweredLink) {
            const res = await navigateToLink(
              unansweredLink,
              (sec) => `Opening task in ${sec}s`,
              'Opening task...'
            );
            if (res === 'continue') continue;
            return;
          }

          // SPA safeguard: if submit already transitioned directly to a new task URL with an active form
          if (submittedFromUrl && nowUrl !== submittedFromUrl && detectActiveTaskPage()) {
            continue;
          }

          // 4. No unanswered tasks remain
          const solvedCount = bState.solvedCount || 0;
          const failedList = Array.isArray(bState.failedTaskList) ? bState.failedTaskList : [];

          if (failedList.length > 0) {
            // NEVER auto-click Finish Test when any task failed!
            const summaryHeadline = buildPartialFinishSummary(failedList);
            const summaryDiag = failedList
              .map(
                (f) =>
                  `№${f.pos || '?'} (${f.title || f.taskKey}): ${f.reasonCode}${f.message ? ` — ${f.message}` : ''}`
              )
              .join('\n');

            await patchAutoRunState(
              {
                active: false,
                phase: 'finished_with_errors',
                statusText: summaryHeadline,
                nextActionAt: 0,
              },
              { onlyIfActive: true }
            );
            await persistAnswerNote({
              ts: Date.now(),
              url: window.location.href,
              ok: false,
              providerName: '',
              model: '',
              explanation: '',
              answers: [],
              dragActions: [],
              reorderActions: [],
              failedFields: [],
              error: `${summaryHeadline}\n${summaryDiag}`,
            });
            await logToBackground('error', summaryHeadline, summaryDiag);
            showAlertBanner({
              headline: summaryHeadline,
              reasonLine: `РЕШЕНО ЗАДАНИЙ: ${solvedCount} • НЕ РЕШЕНО: ${failedList.length}`,
              diagnostics: summaryDiag,
              variant: 'error',
            });
            return;
          }

          if (bSettings.autoFinishTest === true) {
            const finishBtn = findFinishTestButton();
            if (finishBtn) {
              const stillActive = await sleepWithCountdown(
                2000,
                'submitting',
                (sec) => `Finishing test in ${sec}s`,
                (sec) => `Finish ${sec}s`
              );
              if (!stillActive) return;

              await patchAutoRunState(
                {
                  active: false,
                  phase: 'finished',
                  statusText: `Auto-Run complete (${solvedCount} tasks)`,
                  nextActionAt: 0,
                },
                { onlyIfActive: true }
              );
              clickControlSafely(finishBtn);
              showToast(
                `Auto-Run complete (${solvedCount} tasks). Test finished automatically.`,
                'success'
              );
              return;
            }
          }

          await patchAutoRunState(
            {
              active: false,
              phase: 'finished',
              statusText: `Auto-Run complete (${solvedCount} tasks)`,
              nextActionAt: 0,
            },
            { onlyIfActive: true }
          );
          showToast(
            `Auto-Run complete (${solvedCount} tasks). Review and click Finish manually.`,
            'success'
          );
          return;
        }
      }
    } catch (err) {
      const errMsg = err && err.message ? err.message : 'Unexpected Auto-Run error.';
      await stopAutoRunFromContent(errMsg);
      showErrorToast(`Auto-Run error: ${errMsg}`, true);
    } finally {
      autoRunLoopRunning = false;
      renderAutoRunControls(currentAutoRun);
    }
  }

  function schedulePageLoadAutoRun() {
    const startAfterSettle = () => {
      const runSettle = () => {
        setTimeout(() => {
          runAutoRunLoop().catch(() => {});
        }, 1200);
      };
      if (typeof window.requestIdleCallback === 'function') {
        window.requestIdleCallback(() => runSettle(), { timeout: 800 });
      } else {
        runSettle();
      }
    };

    if (document.readyState === 'complete') {
      startAfterSettle();
    } else {
      let triggered = false;
      const onReady = () => {
        if (triggered) return;
        triggered = true;
        startAfterSettle();
      };
      window.addEventListener('load', onReady, { once: true });
      setTimeout(onReady, 3000);
    }
  }

  // ---------------------------------------------------------------------------
  // Event Listeners & Initialization
  // ---------------------------------------------------------------------------

  function handleStorageChanged(changes, areaName) {
    if (areaName !== 'local' || !changes) {
      return;
    }
    if (changes[BUDGET_STORAGE_KEY]) {
      renderBudgetBadge(changes[BUDGET_STORAGE_KEY].newValue);
    }
    if (changes[PROFILES_STORAGE_KEY]) {
      renderProviderChip(changes[PROFILES_STORAGE_KEY].newValue);
    }
    if (changes[LOGS_STORAGE_KEY]) {
      currentLogs = normalizeLogs(changes[LOGS_STORAGE_KEY].newValue);
      if (isCardOpen && activeCardTab === 'log') {
        renderOutputLogBody(currentLogs);
      }
      if (isSettingsOpen) {
        renderSettingsLogs();
      }
    }
    if (changes[LAST_ANSWER_NOTE_STORAGE_KEY]) {
      lastAnswerNote = normalizeAnswerNote(changes[LAST_ANSWER_NOTE_STORAGE_KEY].newValue);
      if (isCardOpen && activeCardTab === 'answer') {
        renderAnswerNoteBody(lastAnswerNote);
      }
    }
    if (changes[AUTORUN_SETTINGS_STORAGE_KEY]) {
      currentAutoRunSettings = normalizeAutoRunSettings(
        changes[AUTORUN_SETTINGS_STORAGE_KEY].newValue
      );
      if (isSettingsOpen) {
        renderSettingsAutoRunInputs(false);
        renderSettingsAutoRunStatusOnly(Date.now());
      }
    }
    if (changes[AUTORUN_STATE_STORAGE_KEY]) {
      const nextAutoRun = normalizeAutoRunState(changes[AUTORUN_STATE_STORAGE_KEY].newValue);
      if (!nextAutoRun.active) {
        autoRunAbortRequested = true;
      }
      renderAutoRunControls(nextAutoRun);
    }
    if (changes[SOLVED_TASKS_STORAGE_KEY]) {
      solvedTasksByTest = normalizeSolvedMemoryMapLocal(changes[SOLVED_TASKS_STORAGE_KEY].newValue);
      if (isSettingsOpen) {
        renderSettingsSolvedMemorySummary();
      }
    }
    if (changes[fetchedModelsStorageKey]) {
      fetchedModelsByProvider = normalizeFetchedModelsMap(
        changes[fetchedModelsStorageKey].newValue
      );
      if (isSettingsOpen && ui.spProviderForm && !ui.spProviderForm.classList.contains('yk-sp-hidden')) {
        const curType = ui.spFormProviderType ? ui.spFormProviderType.value : 'gemini';
        renderSettingsFormModelOptions(curType, {
          filter: ui.spFormCustomModelInput ? ui.spFormCustomModelInput.value : '',
          preferredValue: ui.spFormModelSelect ? ui.spFormModelSelect.value : '',
        });
      }
    }
    if (changes[SETTINGS_UI_STATE_STORAGE_KEY]) {
      const nextUi = changes[SETTINGS_UI_STATE_STORAGE_KEY].newValue;
      if (nextUi && typeof nextUi.activeTab === 'string' && VALID_SETTINGS_TABS.has(nextUi.activeTab)) {
        if (nextUi.activeTab !== activeSettingsTab) {
          setSettingsTab(nextUi.activeTab, false);
        }
      }
    }
  }

  function handleRuntimeMessage(message, _sender, sendResponse) {
    if (!message || typeof message.type !== 'string') {
      return false;
    }
    if (message.type === 'AUTORUN_TICK') {
      autoRunAbortRequested = false;
      try {
        sendResponse({ ok: true });
      } catch {
        // Ignore closed channel
      }
      runAutoRunLoop().catch(() => {});
      return false;
    }
    return false;
  }

  function handleKeyDown(event) {
    // Ignore global shortcut while focused inside the on-page Settings Panel
    if (ui.settingsPanel && typeof event.composedPath === 'function') {
      if (event.composedPath().includes(ui.settingsPanel)) {
        return;
      }
    }
    if (!event.altKey || !event.shiftKey || event.ctrlKey || event.metaKey) {
      return;
    }
    const isFKey =
      event.code === 'KeyF' ||
      (typeof event.key === 'string' && event.key.toLowerCase() === 'f');
    if (!isFKey) {
      return;
    }
    if (isProcessing) {
      return;
    }
    event.preventDefault();
    runAutoFill();
  }

  function init() {
    mountWidget();
    loadInitialStorage();

    if (!ykNs.listenersBound) {
      if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.onChanged) {
        chrome.storage.onChanged.addListener(handleStorageChanged);
      }
      if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
        chrome.runtime.onMessage.addListener(handleRuntimeMessage);
      }
      document.addEventListener('keydown', handleKeyDown, true);
      ykNs.listenersBound = true;
    }

    ykNs.contentInitialized = true;
    ykNs.content = {
      runAutoFill,
      runAutoRunLoop,
      mountWidget,
      getTestAndTaskKeys,
    };

    schedulePageLoadAutoRun();
  }

  if (document.body) {
    init();
  } else {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  }
})();
