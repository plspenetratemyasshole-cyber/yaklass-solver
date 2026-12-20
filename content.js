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
  const AUTORUN_EXPIRE_MS = 2 * 60 * 60 * 1000; // 2 hours
  const MAX_VISIBLE_LOGS = 12;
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
    requestTimestamps: [],
    visitedTaskUrls: [],
    lastSubmittedUrl: '',
    sameUrlRetries: 0,
  });
  const VALID_AUTORUN_PHASES = new Set([
    'idle',
    'rpm_wait',
    'solving',
    'delay_wait',
    'submitting',
    'navigating',
    'finished',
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
  let currentProfilesStore = { profiles: [], activeProfileId: '' };
  let currentLogs = [];
  let currentAutoRunSettings = { ...DEFAULT_AUTORUN_SETTINGS };
  let currentAutoRun = { ...DEFAULT_AUTORUN_STATE };
  let lastAnswerNote = null; // Persisted qaLastAnswerNote synced with chrome.storage.local
  let logIndicatorLevel = ''; // '' | 'warn' | 'error'
  let toastHideTimer = null;

  /** @type {Record<string, HTMLElement | HTMLButtonElement | null>} */
  const ui = {
    host: null,
    shadow: null,
    triggerBtn: null,
    iconWrap: null,
    btnLabel: null,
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
    card: null,
    cardTitle: null,
    cardCloseBtn: null,
    tabAnswerBtn: null,
    tabLogBtn: null,
    cardBody: null,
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
  }

  function getActiveProfile(store) {
    const profiles = Array.isArray(store?.profiles) ? store.profiles : [];
    if (profiles.length === 0) return null;
    const activeId = typeof store?.activeProfileId === 'string' ? store.activeProfileId : '';
    return (
      (activeId ? profiles.find((p) => p && p.id === activeId) : null) ||
      profiles.find((p) => p && p.enabled && p.apiKey) ||
      profiles.find((p) => p && p.enabled) ||
      profiles[0] ||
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
    const src = store && typeof store === 'object' ? store : { profiles: [], activeProfileId: '' };
    currentProfilesStore = {
      profiles: Array.isArray(src.profiles) ? src.profiles : [],
      activeProfileId: typeof src.activeProfileId === 'string' ? src.activeProfileId : '',
    };

    if (!ui.providerChip || !ui.providerChipLabel) return;

    const active = getActiveProfile(currentProfilesStore);
    ui.providerChip.classList.remove('cooldown', 'invalid', 'empty');

    if (!active) {
      ui.providerChipLabel.textContent = 'No API';
      ui.providerChip.title = 'No provider configured. Open popup to add one.';
      ui.providerChip.classList.add('empty');
      return;
    }

    const name = active.name || active.providerType || 'Provider';
    const model = active.model || 'unknown';
    ui.providerChipLabel.textContent = getShortProviderLabel(name);

    const status = active.status || 'idle';
    if (status === 'cooldown') {
      ui.providerChip.classList.add('cooldown');
      ui.providerChip.title = `${name} • ${model} (cooldown)`;
    } else if (status === 'invalid') {
      ui.providerChip.classList.add('invalid');
      ui.providerChip.title = `${name} • ${model} (invalid key)`;
    } else if (!active.apiKey) {
      ui.providerChip.classList.add('empty');
      ui.providerChip.title = `${name} • ${model} (no API key)`;
    } else {
      ui.providerChip.title = `${name} • ${model}`;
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

    return {
      minSec,
      maxSec,
      maxPerMin,
      stopOnFillError,
      autoFinishTest,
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
    };
  }

  function renderAutoRunControls(state, overrideDetailText = null) {
    const normalized = normalizeAutoRunState(state);
    currentAutoRun = normalized;

    if (!ui.autoRunBtn || !ui.autoRunPill) return;

    if (!normalized.active) {
      ui.autoRunBtn.classList.remove('running');
      ui.autoRunBtn.textContent = '▶ Auto';
      ui.autoRunBtn.title = 'Start multi-page Auto-Run';
      ui.autoRunBtn.setAttribute('aria-pressed', 'false');
      ui.autoRunPill.classList.add('hidden');
      ui.autoRunPill.classList.remove('rpm');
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
      normalized.phase === 'delay_wait';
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

    ui.autoRunPill.textContent = `#${displayNum} • ${detail}`;
    ui.autoRunPill.classList.remove('hidden');
    ui.autoRunPill.classList.toggle('rpm', normalized.phase === 'rpm_wait');
    ui.autoRunPill.title =
      normalized.statusText || `Auto-Run active (${normalized.solvedCount} solved)`;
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
        ]);
        renderBudgetBadge(stored ? stored[BUDGET_STORAGE_KEY] : DEFAULT_BUDGET);
        renderProviderChip(stored ? stored[PROFILES_STORAGE_KEY] : null);
        currentLogs = normalizeLogs(stored ? stored[LOGS_STORAGE_KEY] : []);
        lastAnswerNote = normalizeAnswerNote(stored ? stored[LAST_ANSWER_NOTE_STORAGE_KEY] : null);
        currentAutoRunSettings = normalizeAutoRunSettings(
          stored ? stored[AUTORUN_SETTINGS_STORAGE_KEY] : null
        );
        const rawAutoRun = stored ? stored[AUTORUN_STATE_STORAGE_KEY] : null;
        const normalizedAutoRun = normalizeAutoRunState(rawAutoRun);
        if (isRawAutoRunExpired(rawAutoRun)) {
          chrome.storage.local.set({ [AUTORUN_STATE_STORAGE_KEY]: normalizedAutoRun }).catch(() => {});
        }
        renderAutoRunControls(normalizedAutoRun);
        if (isCardOpen) {
          renderCardContent();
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
    .yk-pill {
      pointer-events: auto;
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
      max-width: 108px;
      overflow: hidden;
      text-overflow: ellipsis;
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
    pill.appendChild(autoRunBtn);
    pill.appendChild(autoRunPill);
    pill.appendChild(budgetBadge);
    pill.appendChild(noteToggleBtn);
    pill.appendChild(logToggleBtn);
    stack.appendChild(pill);

    shadow.appendChild(stack);
    (document.body || document.documentElement).appendChild(host);

    ui.host = host;
    ui.shadow = shadow;
    ui.triggerBtn = triggerBtn;
    ui.iconWrap = iconWrap;
    ui.btnLabel = btnLabel;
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

  async function executeAutoFillPipeline() {
    if (isProcessing) {
      return { ok: false, busy: true, error: 'Auto-Fill is already running.' };
    }

    const extractor = ykNs.extractor;
    const filler = ykNs.filler;

    if (!extractor || typeof extractor.extractTaskContext !== 'function') {
      const msg = 'Extractor script is missing. Please reload the page.';
      showErrorToast(msg);
      return { ok: false, error: msg };
    }
    if (!filler || typeof filler.applyAnswers !== 'function') {
      const msg = 'Filler script is missing. Please reload the page.';
      showErrorToast(msg);
      return { ok: false, error: msg };
    }

    hideToast();
    hideStatusPill();
    setLogIndicator('');
    setProcessingState(true);

    try {
      // 1. Extract task context from the active DOM container
      const payload = await extractor.extractTaskContext();

      if (!payload || !payload.containerFound) {
        setStatusPill('No task detected on this page', 'info', false);
        return { ok: false, noTask: true, error: 'No task detected on this page' };
      }

      const fieldsCount = Array.isArray(payload.fields) ? payload.fields.length : 0;
      const dragCount = Array.isArray(payload.dragItems) ? payload.dragItems.length : 0;
      const dropCount = Array.isArray(payload.dropZones) ? payload.dropZones.length : 0;

      if (fieldsCount === 0 && dragCount === 0 && dropCount === 0) {
        setStatusPill('No fillable fields found', 'info', false);
        return { ok: false, noFields: true, error: 'No fillable fields found' };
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
        showErrorToast(errMsg, true);
        return { ok: false, error: errMsg, response };
      }

      const data = response.data || {};
      const usage = response.usage || null;
      const routeMeta = response.routeMeta || null;
      const imageStats = normalizeImageStats(response.imageStats);
      const switches = Array.isArray(routeMeta?.switches) ? routeMeta.switches : [];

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

      // 3. Apply answers to the page via filler.js
      const fillResult = await filler.applyAnswers(data);
      const filledCount = Number(fillResult?.filledCount) || 0;
      const totalCount = Number(fillResult?.totalCount) || 0;
      const failedFields = Array.isArray(fillResult?.failedFields) ? fillResult.failedFields : [];
      const explanation = typeof data.explanation === 'string' ? data.explanation : '';
      const costUsd = usage && Number.isFinite(Number(usage.cost)) ? Number(usage.cost) : 0;
      const unknownPricing = Boolean(usage && usage.unknownPricing);

      const updatedNote = {
        ts: (response.note && Number(response.note.ts)) || Date.now(),
        url: window.location.href,
        ok: true,
        providerName: (routeMeta && routeMeta.activeName) || (response.note && response.note.providerName) || '',
        model: (routeMeta && routeMeta.activeModel) || (response.note && response.note.model) || '',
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
      const statusVariant =
        totalCount === 0
          ? 'info'
          : failedFields.length > 0 || filledCount < totalCount
            ? 'warning'
            : 'success';

      setStatusPill(`Filled ${filledCount}/${totalCount} • ${costText}`, statusVariant, true);
      renderDetailsCard(updatedNote);

      return {
        ok: true,
        filledCount,
        totalCount,
        failedFields,
        explanation,
        data,
        response,
      };
    } catch (err) {
      const errMsg = err && err.message ? err.message : 'Unexpected error during Auto-Fill.';
      setLogIndicator('error');
      showErrorToast(errMsg, true);
      return { ok: false, error: errMsg };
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
      return phase === 'rpm_wait' ? `RPM ${sec}s` : `⏳ ${sec}s`;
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
    if (el.tagName !== 'INPUT' && el.tagName !== 'TEXTAREA') return false;
    if (el.matches && el.matches('.MathJax_Input, .gxst-formula-textbox')) return true;
    return Boolean(el.closest && el.closest('.MathJax, .MathJax_SVG, .MathJax_Display, .gxst-formula-box-wrap'));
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

  function getUnansweredTestNavUrlSet(navBar) {
    const urls = new Set();
    if (!navBar) return urls;
    const links = navBar.querySelectorAll(
      '.test-ex-nav-v2__item:not(.is-answered):not(.is-current) a.test-ex-nav-v2__link'
    );
    for (const a of links) {
      const norm = parseSameOriginLinkUrl(a);
      if (norm) urls.add(norm);
    }
    return urls;
  }

  function getAnsweredOrCurrentTestNavUrlSet(navBar) {
    const urls = new Set();
    if (!navBar) return urls;
    const links = navBar.querySelectorAll(
      '.test-ex-nav-v2__item.is-answered a.test-ex-nav-v2__link, .test-ex-nav-v2__item.is-current a.test-ex-nav-v2__link'
    );
    for (const a of links) {
      const norm = parseSameOriginLinkUrl(a);
      if (norm) urls.add(norm);
    }
    return urls;
  }

  /**
   * Locate the next unanswered task link inside the YaKlass top test bar `.vs-test.test-ex-nav-v2`.
   * Prefers unanswered items after `.is-current` before wrapping around to earlier ones.
   */
  function findUnansweredTestNavLink(navBar, visitedSet, currentNormalizedUrl) {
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
      if (normUrl === currentNormalizedUrl) continue;
      if (visitedSet && visitedSet.has(normUrl)) continue;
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

  function areAllTestNavItemsAnswered(navBar, visitedSet, currentNormalizedUrl, justSubmittedCurrent = false) {
    if (!navBar) return false;
    const allItems = Array.from(navBar.querySelectorAll('.test-ex-nav-v2__item'));
    if (allItems.length === 0) return false;
    if (allItems.every((item) => item.classList.contains('is-answered'))) {
      return true;
    }
    if (justSubmittedCurrent) {
      return allItems.every(
        (item) =>
          item.classList.contains('is-answered') ||
          (item.classList.contains('is-current') &&
            Boolean(visitedSet && visitedSet.has(currentNormalizedUrl)))
      );
    }
    return false;
  }

  /**
   * Fallback "Next task" link (`a.nav-btn-right`):
   * Allowed ONLY if it points to an unanswered task in `.test-ex-nav-v2` OR no `.test-ex-nav-v2` bar is present.
   */
  function findFallbackNextBtnRight(navBar, visitedSet, currentNormalizedUrl) {
    const candidates = Array.from(document.querySelectorAll('a.nav-btn-right'));
    if (candidates.length === 0) return null;

    const unansweredNavUrls = navBar ? getUnansweredTestNavUrlSet(navBar) : null;

    for (const a of candidates) {
      if (!isClickableControlEnabled(a)) continue;
      if (isForbiddenSubmitControl(a)) continue;
      const normUrl = parseSameOriginLinkUrl(a);
      if (!normUrl) continue;
      if (normUrl === currentNormalizedUrl) continue;
      if (visitedSet && visitedSet.has(normUrl)) continue;

      if (navBar) {
        if (!unansweredNavUrls.has(normUrl)) {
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
   * Overview link (`a.test-ex-nav-v2__overview`, "Список заданий") when all tasks in `.test-ex-nav-v2` are answered.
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
  function findNextOrStartButton(visitedSet = null, currentNormalizedUrl = '') {
    const navBar = getTestExNavBar();
    const unansweredNavUrls = navBar ? getUnansweredTestNavUrlSet(navBar) : null;
    const answeredNavUrls = navBar ? getAnsweredOrCurrentTestNavUrlSet(navBar) : null;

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
            if (currentNormalizedUrl && normUrl === currentNormalizedUrl) continue;
            if (visitedSet && visitedSet.has(normUrl)) continue;
            if (navBar) {
              if (el.matches('a.nav-btn-right') && !unansweredNavUrls.has(normUrl)) {
                continue;
              }
              if (answeredNavUrls.has(normUrl)) {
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
   */
  function findUnansweredTaskLink(visitedSet, currentNormalizedUrl) {
    const navBar = getTestExNavBar();
    if (navBar) {
      const navLink = findUnansweredTestNavLink(navBar, visitedSet, currentNormalizedUrl);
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
      if (normUrl === currentNormalizedUrl) continue;
      if (visitedSet.has(normUrl)) continue;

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

        const currentUrl = normalizePageUrl(window.location.href);
        const activeTaskRoot = detectActiveTaskForm();
        let submittedFromUrl = '';
        let shouldRunCaseB = !activeTaskRoot;

        // -------------------------------------------------------------------
        // Case A — Active Task Page
        // -------------------------------------------------------------------
        if (activeTaskRoot) {
          // 1. Anti-loop check
          if (state.lastSubmittedUrl && currentUrl === state.lastSubmittedUrl) {
            const nextRetries = (state.sameUrlRetries || 0) + 1;
            await patchAutoRunState({ sameUrlRetries: nextRetries }, { onlyIfActive: true });
            if (nextRetries >= 2) {
              await stopAutoRunFromContent('Task did not advance after submit');
              showToast('Auto-Run stopped: task did not advance after submit', 'warning', {
                showLogAction: true,
              });
              return;
            }
          } else if (state.sameUrlRetries > 0) {
            await patchAutoRunState({ sameUrlRetries: 0 }, { onlyIfActive: true });
          }

          // 2. Record start time and choose humanized total duration
          const taskStartedAt = Date.now();
          const targetSec =
            settings.minSec + Math.random() * Math.max(0, settings.maxSec - settings.minSec);

          // 3. RPM Gate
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

          // 4. Extraction -> RUN_ANALYSIS -> Form-filling pipeline
          const solvingState = await patchAutoRunState(
            {
              phase: 'solving',
              statusText: 'Solving task...',
              nextActionAt: 0,
            },
            { onlyIfActive: true }
          );
          if (!solvingState) return;

          const fillOutcome = await executeAutoFillPipeline();

          const afterSolve = await readAutoRunStorage();
          if (!afterSolve.state.active || autoRunAbortRequested) {
            return;
          }

          if (fillOutcome.noTask || fillOutcome.noFields) {
            shouldRunCaseB = true;
          } else if (!fillOutcome.ok) {
            await stopAutoRunFromContent(fillOutcome.error || 'Analysis failed');
            showErrorToast(fillOutcome.error || 'Analysis failed.', true);
            return;
          } else if (
            settings.stopOnFillError &&
            Array.isArray(fillOutcome.failedFields) &&
            fillOutcome.failedFields.length > 0
          ) {
            const failCount = fillOutcome.failedFields.length;
            await stopAutoRunFromContent(`${failCount} field(s) failed to fill`);
            openCardOnTab('answer');
            showToast(
              `Auto-Run paused: ${failCount} field${failCount === 1 ? '' : 's'} failed to fill. Fix manually and resume.`,
              'warning',
              { showLogAction: true }
            );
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

            // 6. Re-verify active, persist solved metadata, and click Submit
            const preSubmit = await readAutoRunStorage();
            if (!preSubmit.state.active || autoRunAbortRequested) return;

            const submitBtn = findTaskSubmitButton();
            if (!submitBtn) {
              await stopAutoRunFromContent('Submit button not found');
              showToast('Auto-Run stopped: task submit button not found.', 'warning', {
                showLogAction: true,
              });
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

            submittedFromUrl = currentUrl;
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

        // -------------------------------------------------------------------
        // Case B — Test Overview / Between-Tasks / Post-Submit Page
        // -------------------------------------------------------------------
        if (shouldRunCaseB) {
          const { state: bState, settings: bSettings } = await readAutoRunStorage();
          if (!bState.active || autoRunAbortRequested) return;

          const nowUrl = normalizePageUrl(window.location.href);
          const visitedSet = new Set(bState.visitedTaskUrls || []);
          const navBar = getTestExNavBar();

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
            if (detectActiveTaskForm()) {
              return 'continue';
            }
            return 'done';
          };

          // 1. Real YaKlass top task bar `.vs-test.test-ex-nav-v2` navigation
          if (navBar) {
            // 1a. Unanswered task links in `.test-ex-nav-v2`
            const navUnanswered = findUnansweredTestNavLink(navBar, visitedSet, nowUrl);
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
            const navNextRight = findFallbackNextBtnRight(navBar, visitedSet, nowUrl);
            if (navNextRight) {
              const res = await navigateToLink(
                navNextRight,
                (sec) => `Next task in ${sec}s`,
                'Loading next task...'
              );
              if (res === 'continue') continue;
              return;
            }

            // 1c. All tasks in `.test-ex-nav-v2` have `.is-answered` -> navigate to Overview ("Список заданий")
            const justSubmittedHere = Boolean(submittedFromUrl && submittedFromUrl === nowUrl);
            if (areAllTestNavItemsAnswered(navBar, visitedSet, nowUrl, justSubmittedHere)) {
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
            (!navBar ? findFallbackNextBtnRight(null, visitedSet, nowUrl) : null) ||
            findNextOrStartButton(visitedSet, nowUrl);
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
          const unansweredLink = findUnansweredTaskLink(visitedSet, nowUrl);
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
          if (submittedFromUrl && nowUrl !== submittedFromUrl && detectActiveTaskForm()) {
            continue;
          }

          // 4. No unanswered tasks remain
          const solvedCount = bState.solvedCount || 0;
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
    }
    if (changes[AUTORUN_STATE_STORAGE_KEY]) {
      const nextAutoRun = normalizeAutoRunState(changes[AUTORUN_STATE_STORAGE_KEY].newValue);
      if (!nextAutoRun.active) {
        autoRunAbortRequested = true;
      }
      renderAutoRunControls(nextAutoRun);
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
    };

    schedulePageLoadAutoRun();
  }

  if (document.body) {
    init();
  } else {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  }
})();
