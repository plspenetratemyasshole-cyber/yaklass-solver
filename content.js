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
  const MAX_VISIBLE_LOGS = 12;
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
  let isCardOpen = false;
  let activeCardTab = 'answer'; // 'answer' | 'log'
  let currentBudget = { ...DEFAULT_BUDGET };
  let currentProfilesStore = { profiles: [], activeProfileId: '' };
  let currentLogs = [];
  let lastResult = null; // { filledCount, totalCount, failedFields, explanation, cost, unknownPricing, routeMeta }
  let logIndicatorLevel = ''; // '' | 'warn' | 'error'
  let toastHideTimer = null;

  /** @type {Record<string, HTMLElement | HTMLButtonElement | null>} */
  const ui = {
    host: null,
    shadow: null,
    triggerBtn: null,
    iconWrap: null,
    btnLabel: null,
    budgetBadge: null,
    providerChip: null,
    providerChipLabel: null,
    switchProviderBtn: null,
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

  async function loadInitialStorage() {
    try {
      if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
        const stored = await chrome.storage.local.get([
          BUDGET_STORAGE_KEY,
          PROFILES_STORAGE_KEY,
          LOGS_STORAGE_KEY,
        ]);
        renderBudgetBadge(stored ? stored[BUDGET_STORAGE_KEY] : DEFAULT_BUDGET);
        renderProviderChip(stored ? stored[PROFILES_STORAGE_KEY] : null);
        currentLogs = normalizeLogs(stored ? stored[LOGS_STORAGE_KEY] : []);
        if (isCardOpen && activeCardTab === 'log') {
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
    .yk-details-btn:focus-visible,
    .yk-icon-btn:focus-visible {
      outline: 2px solid #2563eb;
      outline-offset: 2px;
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

    .yk-log-btn {
      background: #f1f5f9;
      border: 1px solid #e2e8f0;
      width: 24px;
      height: 24px;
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
    if (ui.logToggleBtn) {
      ui.logToggleBtn.setAttribute('aria-expanded', String(isCardOpen));
    }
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
    if (!showDetailsToggle) {
      setCardOpen(false);
    }
  }

  function hideStatusPill() {
    if (ui.statusPill) {
      ui.statusPill.classList.add('hidden');
    }
    setCardOpen(false);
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

  function renderAnswerNoteBody(result) {
    if (!ui.cardBody || !ui.cardTitle) return;
    ui.cardBody.textContent = '';

    if (!result) {
      ui.cardTitle.textContent = 'Answer Note';
      const emptyNote = document.createElement('p');
      emptyNote.className = 'yk-empty-note';
      emptyNote.textContent = 'Run Auto-Fill to view the explanation and warnings for the current task.';
      ui.cardBody.appendChild(emptyNote);
      return;
    }

    const failedFields = Array.isArray(result.failedFields) ? result.failedFields : [];
    const explanation = typeof result.explanation === 'string' ? result.explanation.trim() : '';
    const routeMeta = result.routeMeta || null;
    const switches = Array.isArray(routeMeta?.switches) ? routeMeta.switches : [];

    ui.cardTitle.textContent =
      failedFields.length > 0
        ? `Result (${result.filledCount}/${result.totalCount} filled · ${failedFields.length} warning${failedFields.length === 1 ? '' : 's'})`
        : `Answer Note (${result.filledCount}/${result.totalCount} filled)`;

    if (routeMeta && routeMeta.activeName) {
      const routeNote = document.createElement('div');
      routeNote.className = switches.length > 0 ? 'yk-route-note switched' : 'yk-route-note';
      const modelSuffix = routeMeta.activeModel ? ` • ${routeMeta.activeModel}` : '';
      routeNote.textContent =
        switches.length > 0
          ? `Switched (${switches.length}×) → ${routeMeta.activeName}${modelSuffix}`
          : `Provider: ${routeMeta.activeName}${modelSuffix}`;
      ui.cardBody.appendChild(routeNote);
    }

    if (explanation) {
      const expSection = document.createElement('div');
      const expLabel = document.createElement('div');
      expLabel.className = 'yk-section-label';
      expLabel.textContent = 'Explanation';
      const expText = document.createElement('p');
      expText.className = 'yk-explanation-text';
      expText.textContent = explanation;
      expSection.appendChild(expLabel);
      expSection.appendChild(expText);
      ui.cardBody.appendChild(expSection);
    } else {
      const emptyNote = document.createElement('p');
      emptyNote.className = 'yk-empty-note';
      emptyNote.textContent = 'No explanation was returned for this task.';
      ui.cardBody.appendChild(emptyNote);
    }

    if (failedFields.length > 0) {
      const warnBox = document.createElement('div');
      warnBox.className = 'yk-warnings-box';

      const warnLabel = document.createElement('div');
      warnLabel.className = 'yk-section-label';
      warnLabel.textContent = 'Manual Review Needed';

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
      renderAnswerNoteBody(lastResult);
    }
  }

  function renderDetailsCard(result) {
    lastResult = result || null;
    if (activeCardTab === 'answer') {
      renderAnswerNoteBody(lastResult);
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

    // Mini budget badge
    const budgetBadge = document.createElement('span');
    budgetBadge.className = 'yk-budget-badge';
    budgetBadge.textContent = formatBalanceUsd(currentBudget.remaining);

    // Log / terminal drawer toggle button with status dot
    const logToggleBtn = document.createElement('button');
    logToggleBtn.type = 'button';
    logToggleBtn.className = 'yk-pill-icon-btn yk-log-btn';
    logToggleBtn.title = 'Toggle Answer Note / Output Log';
    logToggleBtn.setAttribute('aria-label', 'Toggle Output Log drawer');
    logToggleBtn.setAttribute('aria-expanded', 'false');
    logToggleBtn.appendChild(createTerminalIcon());

    const logDot = document.createElement('span');
    logDot.className = 'yk-log-dot hidden';
    logDot.setAttribute('aria-hidden', 'true');
    logToggleBtn.appendChild(logDot);

    logToggleBtn.addEventListener('click', () => {
      if (isCardOpen) {
        setCardOpen(false);
      } else {
        openCardOnTab(logIndicatorLevel ? 'log' : activeCardTab);
      }
    });

    pill.appendChild(statusPill);
    pill.appendChild(providerGroup);
    pill.appendChild(triggerBtn);
    pill.appendChild(budgetBadge);
    pill.appendChild(logToggleBtn);
    stack.appendChild(pill);

    shadow.appendChild(stack);
    (document.body || document.documentElement).appendChild(host);

    ui.host = host;
    ui.shadow = shadow;
    ui.triggerBtn = triggerBtn;
    ui.iconWrap = iconWrap;
    ui.btnLabel = btnLabel;
    ui.budgetBadge = budgetBadge;
    ui.providerChip = providerChip;
    ui.providerChipLabel = providerChipLabel;
    ui.switchProviderBtn = switchProviderBtn;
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

  async function runAutoFill() {
    if (isProcessing) {
      return;
    }

    const extractor = ykNs.extractor;
    const filler = ykNs.filler;

    if (!extractor || typeof extractor.extractTaskContext !== 'function') {
      showErrorToast('Extractor script is missing. Please reload the page.');
      return;
    }
    if (!filler || typeof filler.applyAnswers !== 'function') {
      showErrorToast('Filler script is missing. Please reload the page.');
      return;
    }

    hideToast();
    hideStatusPill();
    setLogIndicator('');
    setProcessingState(true);

    try {
      // 1. Extract task context from the active DOM container
      const payload = await extractor.extractTaskContext();

      if (!payload || !payload.containerFound) {
        lastResult = null;
        setStatusPill('No task detected on this page', 'info', false);
        return;
      }

      const fieldsCount = Array.isArray(payload.fields) ? payload.fields.length : 0;
      const dragCount = Array.isArray(payload.dragItems) ? payload.dragItems.length : 0;
      const dropCount = Array.isArray(payload.dropZones) ? payload.dropZones.length : 0;

      if (fieldsCount === 0 && dragCount === 0 && dropCount === 0) {
        lastResult = null;
        setStatusPill('No fillable fields found', 'info', false);
        return;
      }

      // 2. Send extracted context to the background service worker for Gemini analysis
      const response = await sendAnalysisMessage(payload);

      if (!response.ok) {
        setLogIndicator('error');
        showErrorToast(response.error || 'Analysis failed.', true);
        return;
      }

      const data = response.data || {};
      const usage = response.usage || null;
      const routeMeta = response.routeMeta || null;
      const switches = Array.isArray(routeMeta?.switches) ? routeMeta.switches : [];

      if (switches.length > 0) {
        setLogIndicator('warn');
        showFailoverToast(switches);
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

      lastResult = {
        filledCount,
        totalCount,
        failedFields,
        explanation,
        cost: costUsd,
        unknownPricing,
        routeMeta,
      };

      // 4. Update status pill and collapsible explanation/warnings card
      const costText = formatCostUsd(costUsd, unknownPricing);
      const statusVariant =
        totalCount === 0
          ? 'info'
          : failedFields.length > 0 || filledCount < totalCount
            ? 'warning'
            : 'success';
      const hasDetails = Boolean(explanation.trim()) || failedFields.length > 0 || switches.length > 0;

      setStatusPill(`Filled ${filledCount}/${totalCount} • ${costText}`, statusVariant, hasDetails);
      renderDetailsCard(lastResult);
    } catch (err) {
      setLogIndicator('error');
      showErrorToast(err && err.message ? err.message : 'Unexpected error during Auto-Fill.', true);
    } finally {
      setProcessingState(false);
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
      document.addEventListener('keydown', handleKeyDown, true);
      ykNs.listenersBound = true;
    }

    ykNs.contentInitialized = true;
    ykNs.content = {
      runAutoFill,
      mountWidget,
    };
  }

  if (document.body) {
    init();
  } else {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  }
})();
