/**
 * YaKlass QA Assistant — Form Filler & Interactive Widget Automator (Content Script 2/3)
 *
 * Loaded right after `extractor.js` and before `content.js` on `https://*.yaklass.ru/*`.
 * Exposes public API on `window.__YK_QA__.filler` (and aliases `window.YaKlassFiller`).
 *
 * Matches every `data-qa-*` attribute and widget type produced by `extractor.js`:
 * - `data-qa-field-id` : text, number, textarea, select (incl. `.ykl-select`), radio, checkbox,
 *                        contenteditable, math_editor (MathQuill, MathLive, Quill, formula boxes),
 *                        clickable cards / toggle buttons
 * - `data-qa-drag-id`  : draggable tiles (`.gxs-dnd-option`, `[draggable="true"]`, `.ui-draggable`)
 *                        and sortable list items
 * - `data-qa-drop-id`  : dropzones (`.gxs-dnd-field`, `.ui-droppable`, `[data-dropzone]`, ...)
 *                        and sortable list containers (`.ui-sortable`, `.gxs-sortable`, ...)
 */
(() => {
  'use strict';

  const VERSION = '0.2.0';

  const DEFAULT_STEP_DELAY_MS = 40;
  const DEFAULT_DRAG_STEPS = 6;
  const DEFAULT_POST_DROP_SETTLE_MS = 220;
  const DEFAULT_CHAR_DELAY_MS = 10;
  const DEFAULT_HIGHLIGHT_MS = 2200;
  const DROPDOWN_OPEN_WAIT_MS = 120;
  const DROPDOWN_SELECT_WAIT_MS = 80;

  const CUSTOM_DROPDOWN_WRAPPER_SELECTOR =
    '.ykl-select, .gxs-select, .custom-select, [data-custom-select], [data-qa-select-wrapper]';

  const CUSTOM_DROPDOWN_TRIGGER_SELECTOR = [
    '.ykl-select__field',
    '.ykl-select__current',
    '.ykl-select__trigger',
    '.ykl-select__button',
    '.gxs-select__field',
    '.custom-select__trigger',
    '.select-trigger',
    '[role="combobox"]',
    '[aria-haspopup="listbox"]',
  ].join(', ');

  const CUSTOM_DROPDOWN_LIST_SELECTOR = [
    '.ykl-select__menu',
    '.ykl-select__list',
    '.ykl-select__options',
    '.ykl-select__dropdown',
    '.gxs-select__list',
    '.custom-select__list',
    '[role="listbox"]',
    '.dropdown-menu',
    '.select-dropdown',
  ].join(', ');

  const CUSTOM_DROPDOWN_OPTION_SELECTOR = [
    '.ykl-select__option',
    '.ykl-select__item',
    '.gxs-select__option',
    '.custom-select__option',
    '[role="option"]',
    'li[data-value]',
    '.dropdown-item',
  ].join(', ');

  const SUCCESS_BORDER = '2px solid #22c55e';
  const FAILURE_OUTLINE = '2px solid #f59e0b';

  const IGNORED_TAG_NAMES = new Set([
    'STYLE',
    'SCRIPT',
    'NOSCRIPT',
    'TEMPLATE',
    'META',
    'LINK',
  ]);

  /**
   * Tracks active highlight restore state per element so rapid re-highlights
   * always restore the element's original inline styles cleanly.
   * @type {WeakMap<Element, { timer: ReturnType<typeof setTimeout>, origBorder: string, origOutline: string, origOutlineOffset: string, origTransition: string }>}
   */
  const highlightStateMap = new WeakMap();

  // ---------------------------------------------------------------------------
  // 1. Utility & DOM Lookup Helpers
  // ---------------------------------------------------------------------------

  function cssEscape(value) {
    if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
      return CSS.escape(String(value));
    }
    return String(value).replace(/([^\w-])/g, '\\$1');
  }

  function sleep(ms) {
    const delay = Number(ms);
    if (!Number.isFinite(delay) || delay <= 0) {
      return Promise.resolve();
    }
    return new Promise((resolve) => setTimeout(resolve, delay));
  }

  function safeQuerySelector(root, selector) {
    if (!root || typeof root.querySelector !== 'function') return null;
    try {
      return root.querySelector(selector);
    } catch {
      return null;
    }
  }

  function safeQuerySelectorAll(root, selector) {
    if (!root || typeof root.querySelectorAll !== 'function') return [];
    try {
      return Array.from(root.querySelectorAll(selector));
    } catch {
      return [];
    }
  }

  function isIgnoredTargetElement(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) return true;
    if (safeClosest(el, '#yk-qa-root, .yk-qa-root, [data-yk-qa-widget], [data-yk-qa-ignore], .task-buttons')) {
      return true;
    }
    if (el.id === 'submitAnswerBtn') return true;
    if (el.tagName === 'BUTTON' || el.tagName === 'INPUT') {
      const type = (el.getAttribute('type') || '').toLowerCase();
      if (type === 'submit' || type === 'reset') return true;
    }
    return false;
  }

  function isMathJaxFormulaInput(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) return false;
    if (el.tagName !== 'INPUT' && el.tagName !== 'TEXTAREA') return false;
    if (safeMatches(el, '.MathJax_Input, .gxst-formula-textbox')) return true;
    return Boolean(safeClosest(el, '.MathJax, .MathJax_SVG, .MathJax_Display, .MathJax_SVG_Display, .gxst-formula-box-wrap'));
  }

  function isMathJaxFormulaSelect(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) return false;
    if (el.tagName !== 'SELECT') return false;
    if (safeMatches(el, '.MathJax_Input, .gxst-formula-select')) return true;
    return Boolean(safeClosest(el, '.MathJax, .MathJax_SVG, .MathJax_Display, .MathJax_SVG_Display, .gxst-formula-box-wrap'));
  }

  function isSafeInteractiveFallbackTarget(el) {
    if (!el || isIgnoredTargetElement(el)) return false;
    if (
      el.hasAttribute('data-qa-field-id') ||
      el.hasAttribute('data-qa-drag-id') ||
      el.hasAttribute('data-qa-drop-id')
    ) {
      return true;
    }
    if (isMathJaxFormulaInput(el)) {
      const type = el.tagName === 'INPUT' ? (el.getAttribute('type') || 'text').toLowerCase() : 'textarea';
      return type !== 'hidden';
    }
    return (
      el.tagName === 'SELECT' ||
      el.tagName === 'TEXTAREA' ||
      (el.tagName === 'INPUT' && (el.getAttribute('type') || 'text').toLowerCase() !== 'hidden') ||
      isContentEditableElement(el) ||
      safeMatches(
        el,
        '.ykl-select, .gxs-select, .custom-select, [role="combobox"], [role="radio"], [role="checkbox"], [role="option"], [role="switch"], [aria-pressed], .gxs-answer-button, .clickable-choice, [data-qa-clickable]'
      )
    );
  }

  function safeMatches(el, selector) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE || typeof el.matches !== 'function') {
      return false;
    }
    try {
      return el.matches(selector);
    } catch {
      return false;
    }
  }

  function safeClosest(el, selector) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE || typeof el.closest !== 'function') {
      return null;
    }
    try {
      return el.closest(selector);
    } catch {
      return null;
    }
  }

  function safeGetComputedStyle(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE || typeof window.getComputedStyle !== 'function') {
      return null;
    }
    try {
      return window.getComputedStyle(el);
    } catch {
      return null;
    }
  }

  function normalizeText(str) {
    return String(str ?? '')
      .replace(/\u00A0/g, ' ')
      .replace(/[\u200B-\u200D\uFEFF]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function decodeNodeTextWithNormalizer(node) {
    if (!node) return '';
    const norm = window.__YK_QA__ && window.__YK_QA__.normalizer;
    const decodeTextNode = (tn) => {
      if (norm && typeof norm.getNormalizedTextForNode === 'function') {
        try {
          const decoded = norm.getNormalizedTextForNode(tn);
          if (typeof decoded === 'string') return decoded;
        } catch {
          // Fall back to raw nodeValue
        }
      }
      return tn.nodeValue || '';
    };

    if (node.nodeType === Node.TEXT_NODE) {
      return decodeTextNode(node);
    }
    if (node.nodeType !== Node.ELEMENT_NODE) {
      return '';
    }

    const parts = [];
    const stack = [node];
    while (stack.length > 0) {
      const cur = stack.pop();
      if (!cur) continue;
      if (cur.nodeType === Node.TEXT_NODE) {
        parts.push(decodeTextNode(cur));
        continue;
      }
      if (cur.nodeType !== Node.ELEMENT_NODE) continue;
      if (IGNORED_TAG_NAMES.has(cur.tagName)) continue;
      if (cur.tagName === 'BR') {
        parts.push(' ');
        continue;
      }
      if (cur !== node && (cur.hidden || (cur.style && cur.style.display === 'none'))) {
        continue;
      }
      const children = cur.childNodes;
      for (let i = children.length - 1; i >= 0; i--) {
        stack.push(children[i]);
      }
    }
    return parts.join('');
  }

  /**
   * Normalize option text from either a DOM node (decoding via `window.__YK_QA__.normalizer`
   * so it works even when visual normalization is OFF) or a plain string.
   * Replaces `\u00A0`, strips zero-width chars, collapses whitespace, trims, and optionally
   * folds `ё`/`е` ONLY when `opts.foldYo` is true (last-resort fallback).
   */
  function normalizeOptionText(input, opts = {}) {
    const raw =
      input && typeof input === 'object' && typeof input.nodeType === 'number'
        ? decodeNodeTextWithNormalizer(input)
        : String(input ?? '');

    let cleaned = raw
      .replace(/[\u00A0\u202F\u2007]/g, ' ')
      .replace(/[\u200B-\u200D\uFEFF]/g, '')
      .replace(/\s+/g, ' ')
      .trim();

    if (opts && opts.foldYo) {
      cleaned = cleaned.replace(/ё/g, 'е').replace(/Ё/g, 'Е');
    }
    return cleaned;
  }

  function summarizeElement(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) return 'none';
    const tag = el.tagName.toLowerCase();
    const idPart = el.id ? `#${el.id}` : '';
    const classes =
      typeof el.className === 'string'
        ? el.className
            .trim()
            .split(/\s+/)
            .filter(Boolean)
            .slice(0, 3)
            .map((c) => `.${c}`)
            .join('')
        : '';
    const nameAttr = el.getAttribute('name');
    const namePart = nameAttr ? `[name="${nameAttr}"]` : '';
    const roleAttr = el.getAttribute('role');
    const rolePart = roleAttr ? `[role="${roleAttr}"]` : '';
    return `${tag}${idPart}${classes}${namePart}${rolePart}`;
  }

  function isElementHiddenOrZeroSize(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) return true;
    if (el.hidden) return true;
    const cs = safeGetComputedStyle(el);
    if (cs && (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0')) {
      return true;
    }
    if (typeof el.getBoundingClientRect === 'function') {
      const rect = el.getBoundingClientRect();
      if (rect && rect.width === 0 && rect.height === 0) {
        return true;
      }
    }
    return false;
  }

  function isExplicitlyDisabled(el) {
    if (!el) return true;
    if (el.disabled === true) return true;
    if (el.getAttribute && el.getAttribute('aria-disabled') === 'true') return true;
    return false;
  }

  function getElementRect(el) {
    if (!el || typeof el.getBoundingClientRect !== 'function') {
      return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
    }
    const r = el.getBoundingClientRect();
    return {
      left: Number.isFinite(r.left) ? r.left : 0,
      top: Number.isFinite(r.top) ? r.top : 0,
      right: Number.isFinite(r.right) ? r.right : 0,
      bottom: Number.isFinite(r.bottom) ? r.bottom : 0,
      width: Number.isFinite(r.width) ? r.width : 0,
      height: Number.isFinite(r.height) ? r.height : 0,
    };
  }

  function getElementCenter(el) {
    const r = getElementRect(el);
    return {
      x: r.left + r.width / 2,
      y: r.top + r.height / 2,
      rect: r,
    };
  }

  async function scrollIntoViewGently(el, settleMs = 30) {
    const target = getVisualHighlightTarget(el) || el;
    if (!target || typeof target.scrollIntoView !== 'function') {
      return;
    }
    try {
      const rect = getElementRect(target);
      const vh = window.innerHeight || document.documentElement.clientHeight || 0;
      const vw = window.innerWidth || document.documentElement.clientWidth || 0;
      const hasLayout = rect.width > 0 || rect.height > 0;
      const inView =
        hasLayout &&
        vh > 0 &&
        rect.top >= 32 &&
        rect.bottom <= vh - 32 &&
        rect.left >= 0 &&
        rect.right <= vw;

      if (!inView) {
        target.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
        await sleep(settleMs);
      }
    } catch {
      try {
        target.scrollIntoView();
      } catch {
        // Ignore in environments without layout/scrolling
      }
    }
  }

  function isMathQuillEditor(el) {
    return safeMatches(el, '.mq-editable-field');
  }

  function isMathLiveEditor(el) {
    return Boolean(el && el.tagName && el.tagName.toLowerCase() === 'math-field');
  }

  function isCustomMathEditor(el) {
    return safeMatches(
      el,
      '.mq-editable-field, math-field, .formula-input, [data-math-input], .gxs-math-input'
    );
  }

  function isContentEditableElement(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) return false;
    if (isCustomMathEditor(el)) return true;
    const attr = el.getAttribute('contenteditable');
    return attr === '' || attr === 'true' || attr === 'plaintext-only' || el.isContentEditable === true;
  }

  function isTextLikeInput(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) return false;
    if (el.tagName === 'TEXTAREA') return true;
    if (el.tagName !== 'INPUT') return false;
    const type = (el.getAttribute('type') || 'text').toLowerCase();
    return type !== 'radio' && type !== 'checkbox' && type !== 'button' && type !== 'submit' && type !== 'reset' && type !== 'hidden' && type !== 'image';
  }

  function findAssociatedLabel(inputEl) {
    if (!inputEl) return null;
    if (inputEl.id) {
      const explicit = safeQuerySelector(document, `label[for="${cssEscape(inputEl.id)}"]`);
      if (explicit) return explicit;
    }
    return safeClosest(inputEl, 'label');
  }

  function getRadioLabelText(inputEl) {
    const lbl = findAssociatedLabel(inputEl);
    if (lbl) {
      return normalizeText(lbl.textContent);
    }
    return normalizeText(inputEl.getAttribute('aria-label') || '');
  }

  /**
   * Reconstruct radio groups in DOM order matching `extractor.js` so that if an AI
   * passes `fieldId: "radio_group_0"` with `value` or `optionText`, we can still
   * resolve the exact `<input type="radio">` element cleanly.
   */
  function resolveRadioFromGroupId(groupId, answer) {
    const allRadios = Array.from(document.querySelectorAll('input[type="radio"][data-qa-field-id]'));
    if (allRadios.length === 0) return null;

    const groupByKey = new Map();
    const anonKeyByContainer = new WeakMap();
    const groups = [];
    let anonCounter = 0;

    for (const radio of allRadios) {
      const name = (radio.getAttribute('name') || '').trim();
      let key;
      if (name) {
        key = `name:${name}`;
      } else {
        const shared =
          safeClosest(radio, '[role="radiogroup"], fieldset, ul, ol, .gxs-answer-select') ||
          radio.parentElement ||
          document.body;
        let anonKey = anonKeyByContainer.get(shared);
        if (!anonKey) {
          anonKey = `anon_${anonCounter++}`;
          anonKeyByContainer.set(shared, anonKey);
        }
        key = `container:${anonKey}`;
      }
      let list = groupByKey.get(key);
      if (!list) {
        list = [];
        groupByKey.set(key, list);
        groups.push(list);
      }
      list.push(radio);
    }

    const match = /^radio_group_(\d+)$/.exec(String(groupId));
    const groupIndex = match ? Number(match[1]) : -1;
    const candidates = groupIndex >= 0 && groupIndex < groups.length ? groups[groupIndex] : null;
    if (!candidates || candidates.length === 0) return null;

    const targetValue = answer.value !== undefined && answer.value !== null ? String(answer.value) : null;
    const targetText =
      answer.optionText !== undefined && answer.optionText !== null
        ? normalizeText(answer.optionText)
        : targetValue !== null
          ? normalizeText(targetValue)
          : null;

    // 1. Exact value match
    if (targetValue !== null) {
      const byVal = candidates.find(
        (r) => (r.getAttribute('value') ?? r.value ?? '') === targetValue
      );
      if (byVal) return byVal;
    }

    // 2. Exact trimmed label match
    if (targetText !== null) {
      const byExactLabel = candidates.find((r) => getRadioLabelText(r) === targetText);
      if (byExactLabel) return byExactLabel;

      // 3. Case-insensitive trimmed label match
      const lower = targetText.toLowerCase();
      const byCiLabel = candidates.find((r) => getRadioLabelText(r).toLowerCase() === lower);
      if (byCiLabel) return byCiLabel;
    }

    return null;
  }

  function findByIdOrName(candidateId) {
    if (!candidateId) return null;
    const idStr = String(candidateId).trim();
    if (!idStr) return null;
    const escaped = cssEscape(idStr);

    // 1. Direct DOM reference stored by extractor.js
    const fieldMap = window.__YK_QA__ && window.__YK_QA__.fieldElementMap;
    if (fieldMap && typeof fieldMap === 'object') {
      const mapped = fieldMap[idStr];
      if (mapped && mapped.isConnected && !isIgnoredTargetElement(mapped)) {
        return mapped;
      }
      if (!idStr.includes('|')) {
        const mappedTb = fieldMap[`${idStr}|tb`];
        if (mappedTb && mappedTb.isConnected && !isIgnoredTargetElement(mappedTb)) {
          return mappedTb;
        }
      } else {
        const baseId = idStr.split('|')[0];
        const mappedBase = baseId ? fieldMap[baseId] : null;
        if (mappedBase && mappedBase.isConnected && !isIgnoredTargetElement(mappedBase)) {
          return mappedBase;
        }
      }
    }

    // 2. Stamped data-qa-field-id
    const direct = safeQuerySelector(document, `[data-qa-field-id="${escaped}"]`);
    if (direct && !isIgnoredTargetElement(direct)) return direct;

    // 3. Direct DOM id (via getElementById and escaped #id selector)
    const byDomId = document.getElementById(idStr) || safeQuerySelector(document, `#${escaped}`);
    if (byDomId && isSafeInteractiveFallbackTarget(byDomId)) return byDomId;

    // 4. Match by name attribute using CSS.escape (handles names like "e30r4|tb")
    const nameMatches = safeQuerySelectorAll(document, `[name="${escaped}"]`).filter(
      isSafeInteractiveFallbackTarget
    );
    if (nameMatches.length > 0) {
      return nameMatches.find(isMathJaxFormulaInput) || nameMatches[0];
    }

    // 5. Cross-match YaKlass id <-> name pairs ("e30r4" <-> "e30r4|tb" / "e30r4|dd")
    if (!idStr.includes('|')) {
      const escapedTb = cssEscape(`${idStr}|tb`);
      const byTbName = safeQuerySelectorAll(document, `[name="${escapedTb}"]`).filter(
        isSafeInteractiveFallbackTarget
      );
      if (byTbName.length > 0) {
        return byTbName.find(isMathJaxFormulaInput) || byTbName[0];
      }
      const escapedDd = cssEscape(`${idStr}|dd`);
      const byDdName = safeQuerySelectorAll(document, `[name="${escapedDd}"]`).filter(
        isSafeInteractiveFallbackTarget
      );
      if (byDdName.length > 0) {
        return byDdName.find(isMathJaxFormulaSelect) || byDdName[0];
      }
      const byPrefixMathControl = safeQuerySelector(
        document,
        `input.MathJax_Input[name^="${escaped}|"], input.gxst-formula-textbox[name^="${escaped}|"], select.MathJax_Input[name^="${escaped}|"], select.gxst-formula-select[name^="${escaped}|"], .MathJax select[name^="${escaped}|"], .gxst-formula-box-wrap select[name^="${escaped}|"]`
      );
      if (byPrefixMathControl && isSafeInteractiveFallbackTarget(byPrefixMathControl)) {
        return byPrefixMathControl;
      }
    } else {
      const baseId = idStr.split('|')[0];
      if (baseId) {
        const escapedBase = cssEscape(baseId);
        const byBaseQa = safeQuerySelector(document, `[data-qa-field-id="${escapedBase}"]`);
        if (byBaseQa && !isIgnoredTargetElement(byBaseQa)) return byBaseQa;
        const byBaseDomId =
          document.getElementById(baseId) || safeQuerySelector(document, `#${escapedBase}`);
        if (byBaseDomId && isSafeInteractiveFallbackTarget(byBaseDomId)) return byBaseDomId;
      }
    }

    return null;
  }

  function findFieldElement(fieldId, answer = null) {
    if (fieldId === null || fieldId === undefined || fieldId === '') return null;
    const rawStr = String(fieldId).trim();
    const idStr =
      rawStr
        .replace(/^\[(?:INPUT|SELECT):([^\]]+)\]$/i, '$1')
        .replace(/^\[\[([^\]]+)\]\]$/, '$1')
        .trim() || rawStr;
    const escaped = cssEscape(idStr);

    if (idStr.startsWith('radio_group_') && answer) {
      const radioEl = resolveRadioFromGroupId(idStr, answer);
      if (radioEl && !isIgnoredTargetElement(radioEl)) return radioEl;
    }

    const matched = findByIdOrName(idStr);
    if (matched) return matched;

    if (rawStr !== idStr) {
      const rawMatched = findByIdOrName(rawStr);
      if (rawMatched) return rawMatched;
    }

    // Defensive fallbacks in case a caller passed a drop/drag id, while refusing chrome/submit buttons
    const dropOrDrag =
      safeQuerySelector(document, `[data-qa-drop-id="${escaped}"]`) ||
      safeQuerySelector(document, `[data-qa-drag-id="${escaped}"]`);
    if (dropOrDrag && !isIgnoredTargetElement(dropOrDrag)) return dropOrDrag;

    return null;
  }

  function findDragElement(dragId, scope = document) {
    if (dragId === null || dragId === undefined || dragId === '') return null;
    const idStr = String(dragId);
    const escaped = cssEscape(idStr);
    const root = scope && typeof scope.querySelector === 'function' ? scope : document;

    const candidate =
      safeQuerySelector(root, `[data-qa-drag-id="${escaped}"]`) ||
      safeQuerySelector(document, `[data-qa-drag-id="${escaped}"]`) ||
      safeQuerySelector(root, `[data-qa-field-id="${escaped}"]`) ||
      safeQuerySelector(document, `[data-qa-field-id="${escaped}"]`) ||
      safeQuerySelector(root, `[data-id="${escaped}"]`) ||
      document.getElementById(idStr);

    return candidate && !isIgnoredTargetElement(candidate) ? candidate : null;
  }

  function findDropElement(dropId) {
    if (dropId === null || dropId === undefined || dropId === '') return null;
    const idStr = String(dropId);
    const escaped = cssEscape(idStr);

    const candidate =
      safeQuerySelector(document, `[data-qa-drop-id="${escaped}"]`) ||
      safeQuerySelector(document, `[data-qa-field-id="${escaped}"]`) ||
      safeQuerySelector(document, `[data-qa-drag-id="${escaped}"]`) ||
      document.getElementById(idStr);

    return candidate && !isIgnoredTargetElement(candidate) ? candidate : null;
  }

  // ---------------------------------------------------------------------------
  // 2. Visual Feedback Helpers
  // ---------------------------------------------------------------------------

  function getVisualHighlightTarget(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) return el;

    // For custom dropdown wrappers around a hidden native <select>, highlight the visible wrapper
    if (el.tagName === 'SELECT') {
      const wrapper = safeClosest(el, CUSTOM_DROPDOWN_WRAPPER_SELECTOR);
      if (wrapper && isElementHiddenOrZeroSize(el)) {
        return wrapper;
      }
    }

    // For visually hidden custom-styled radio/checkbox, highlight the associated <label>
    if (el.tagName === 'INPUT' && (el.type === 'radio' || el.type === 'checkbox')) {
      if (isElementHiddenOrZeroSize(el)) {
        const lbl = findAssociatedLabel(el);
        if (lbl) return lbl;
      }
    }

    return el;
  }

  function restoreElementHighlight(target) {
    const state = highlightStateMap.get(target);
    if (!state) return;
    clearTimeout(state.timer);
    if (target && target.style) {
      target.style.border = state.origBorder;
      target.style.outline = state.origOutline;
      target.style.outlineOffset = state.origOutlineOffset;
      target.style.transition = state.origTransition;
    }
    highlightStateMap.delete(target);
  }

  /**
   * Briefly highlight an element with a subtle green border (`2px solid #22c55e`)
   * for success, or an amber outline (`2px solid #f59e0b`) for failure.
   *
   * @param {Element} el
   * @param {'success' | 'error'} status
   * @param {number} [durationMs]
   */
  function highlightElement(el, status = 'success', durationMs = DEFAULT_HIGHLIGHT_MS) {
    const target = getVisualHighlightTarget(el);
    if (!target || !target.style) return;

    const existing = highlightStateMap.get(target);
    let origBorder;
    let origOutline;
    let origOutlineOffset;
    let origTransition;

    if (existing) {
      clearTimeout(existing.timer);
      origBorder = existing.origBorder;
      origOutline = existing.origOutline;
      origOutlineOffset = existing.origOutlineOffset;
      origTransition = existing.origTransition;
    } else {
      origBorder = target.style.border || '';
      origOutline = target.style.outline || '';
      origOutlineOffset = target.style.outlineOffset || '';
      origTransition = target.style.transition || '';
    }

    target.style.transition = 'border-color 0.2s ease, outline-color 0.2s ease';
    if (status === 'success') {
      target.style.border = SUCCESS_BORDER;
    } else {
      target.style.outline = FAILURE_OUTLINE;
      target.style.outlineOffset = '1px';
    }

    const timer = setTimeout(() => {
      restoreElementHighlight(target);
    }, Math.max(200, Number(durationMs) || DEFAULT_HIGHLIGHT_MS));

    highlightStateMap.set(target, {
      timer,
      origBorder,
      origOutline,
      origOutlineOffset,
      origTransition,
    });
  }

  // ---------------------------------------------------------------------------
  // 3. Native Descriptor Setters & Synthetic Event Dispatchers
  // ---------------------------------------------------------------------------

  function updateReactValueTracker(el, previousValue) {
    const tracker = el && el._valueTracker;
    if (tracker && typeof tracker.setValue === 'function') {
      try {
        tracker.setValue(previousValue);
      } catch {
        // Ignore tracker errors
      }
    }
  }

  function setNativeInputValue(el, newValue) {
    const prevValue = el.value;
    const proto =
      el.tagName === 'TEXTAREA'
        ? window.HTMLTextAreaElement && window.HTMLTextAreaElement.prototype
        : window.HTMLInputElement && window.HTMLInputElement.prototype;
    const descriptor = proto ? Object.getOwnPropertyDescriptor(proto, 'value') : null;

    if (descriptor && typeof descriptor.set === 'function') {
      descriptor.set.call(el, newValue);
    } else {
      el.value = newValue;
    }

    updateReactValueTracker(el, prevValue === newValue ? `${newValue}\u200B` : prevValue);
  }

  function setNativeChecked(el, checked) {
    const prevChecked = Boolean(el.checked);
    const proto = window.HTMLInputElement && window.HTMLInputElement.prototype;
    const descriptor = proto ? Object.getOwnPropertyDescriptor(proto, 'checked') : null;

    if (descriptor && typeof descriptor.set === 'function') {
      descriptor.set.call(el, Boolean(checked));
    } else {
      el.checked = Boolean(checked);
    }

    updateReactValueTracker(el, String(prevChecked === Boolean(checked) ? !checked : prevChecked));
  }

  function setNativeSelectValue(selectEl, value) {
    const prevValue = selectEl.value;
    const proto = window.HTMLSelectElement && window.HTMLSelectElement.prototype;
    const descriptor = proto ? Object.getOwnPropertyDescriptor(proto, 'value') : null;

    if (descriptor && typeof descriptor.set === 'function') {
      descriptor.set.call(selectEl, value);
    } else {
      selectEl.value = value;
    }

    updateReactValueTracker(selectEl, prevValue === value ? `${value}\u200B` : prevValue);
  }

  function dispatchFocusEvent(el, type, bubbles) {
    try {
      el.dispatchEvent(new FocusEvent(type, { bubbles, cancelable: false, composed: true }));
    } catch {
      el.dispatchEvent(new Event(type, { bubbles, cancelable: false, composed: true }));
    }
  }

  function triggerFocus(el) {
    if (!el) return;
    let fired = false;
    const onFocus = () => {
      fired = true;
    };
    el.addEventListener('focus', onFocus, { once: true });
    try {
      if (typeof el.focus === 'function') {
        el.focus({ preventScroll: true });
      }
    } catch {
      try {
        if (typeof el.focus === 'function') {
          el.focus();
        }
      } catch {
        // Ignore non-focusable element errors
      }
    }
    el.removeEventListener('focus', onFocus);
    if (!fired) {
      dispatchFocusEvent(el, 'focus', false);
      dispatchFocusEvent(el, 'focusin', true);
    }
  }

  function triggerBlur(el) {
    if (!el) return;
    let fired = false;
    const onBlur = () => {
      fired = true;
    };
    el.addEventListener('blur', onBlur, { once: true });
    try {
      if (typeof el.blur === 'function') {
        el.blur();
      }
    } catch {
      // Ignore blur errors
    }
    el.removeEventListener('blur', onBlur);
    if (!fired) {
      dispatchFocusEvent(el, 'blur', false);
      dispatchFocusEvent(el, 'focusout', true);
    }
  }

  function dispatchInputEvent(el, inputType = 'insertText', data = null) {
    try {
      const evt = new InputEvent('input', {
        bubbles: true,
        cancelable: false,
        composed: true,
        inputType,
        data: data === null || data === undefined ? null : String(data),
      });
      el.dispatchEvent(evt);
    } catch {
      const evt = new Event('input', { bubbles: true, cancelable: false, composed: true });
      try {
        Object.defineProperty(evt, 'inputType', { value: inputType });
        if (data !== null && data !== undefined) {
          Object.defineProperty(evt, 'data', { value: String(data) });
        }
      } catch {
        // Ignore if non-configurable
      }
      el.dispatchEvent(evt);
    }
  }

  function dispatchBeforeInputEvent(el, inputType = 'insertText', data = null) {
    try {
      const evt = new InputEvent('beforeinput', {
        bubbles: true,
        cancelable: true,
        composed: true,
        inputType,
        data: data === null || data === undefined ? null : String(data),
      });
      return el.dispatchEvent(evt);
    } catch {
      return true;
    }
  }

  function dispatchChangeEvent(el) {
    el.dispatchEvent(new Event('change', { bubbles: true, cancelable: true, composed: true }));
  }

  function getKeyMetadata(ch) {
    if (ch === '\n' || ch === 'Enter') {
      return { key: 'Enter', code: 'Enter', keyCode: 13, charCode: 13, which: 13 };
    }
    if (ch === 'Backspace') {
      return { key: 'Backspace', code: 'Backspace', keyCode: 8, charCode: 0, which: 8 };
    }
    if (ch === 'Delete') {
      return { key: 'Delete', code: 'Delete', keyCode: 46, charCode: 0, which: 46 };
    }
    if (ch === 'Tab') {
      return { key: 'Tab', code: 'Tab', keyCode: 9, charCode: 0, which: 9 };
    }
    if (ch === ' ') {
      return { key: ' ', code: 'Space', keyCode: 32, charCode: 32, which: 32 };
    }
    const charStr = String(ch || '');
    const codePoint = charStr.length > 0 ? charStr.charCodeAt(0) : 0;
    let code = '';
    if (/^[a-zA-Z]$/.test(charStr)) {
      code = `Key${charStr.toUpperCase()}`;
    } else if (/^[0-9]$/.test(charStr)) {
      code = `Digit${charStr}`;
    }
    return {
      key: charStr || 'Unidentified',
      code,
      keyCode: codePoint,
      charCode: codePoint,
      which: codePoint,
    };
  }

  function dispatchKeyboardEvent(el, type, ch, extra = {}) {
    const meta = getKeyMetadata(ch);
    const init = {
      bubbles: true,
      cancelable: true,
      composed: true,
      view: window,
      key: meta.key,
      code: meta.code,
      keyCode: meta.keyCode,
      charCode: type === 'keypress' ? meta.charCode : 0,
      which: meta.which,
      ...extra,
    };
    try {
      el.dispatchEvent(new KeyboardEvent(type, init));
    } catch {
      el.dispatchEvent(new Event(type, { bubbles: true, cancelable: true, composed: true }));
    }
  }

  function dispatchPointerEvent(target, type, coords, extra = {}) {
    const x = Number.isFinite(coords.x) ? coords.x : 0;
    const y = Number.isFinite(coords.y) ? coords.y : 0;
    const init = {
      bubbles: type !== 'pointerenter' && type !== 'pointerleave',
      cancelable: type !== 'pointerenter' && type !== 'pointerleave',
      composed: true,
      view: window,
      clientX: x,
      clientY: y,
      screenX: x,
      screenY: y,
      pointerId: 1,
      pointerType: 'mouse',
      isPrimary: true,
      width: 1,
      height: 1,
      pressure: extra.buttons ? 0.5 : 0,
      button: 0,
      buttons: 0,
      ...extra,
    };

    try {
      if (typeof window.PointerEvent === 'function') {
        target.dispatchEvent(new PointerEvent(type, init));
        return;
      }
    } catch {
      // Fall back to MouseEvent below
    }
    try {
      target.dispatchEvent(new MouseEvent(type, init));
    } catch {
      target.dispatchEvent(new Event(type, { bubbles: init.bubbles, cancelable: init.cancelable }));
    }
  }

  function dispatchMouseEvent(target, type, coords, extra = {}) {
    const x = Number.isFinite(coords.x) ? coords.x : 0;
    const y = Number.isFinite(coords.y) ? coords.y : 0;
    const isPrimaryButtonEvent =
      type === 'click' ||
      type === 'mousedown' ||
      type === 'mouseup' ||
      Boolean(extra.buttons && (extra.buttons & 1));
    const init = {
      bubbles: type !== 'mouseenter' && type !== 'mouseleave',
      cancelable: type !== 'mouseenter' && type !== 'mouseleave',
      composed: true,
      view: window,
      clientX: x,
      clientY: y,
      screenX: x,
      screenY: y,
      detail: type === 'click' || type === 'mousedown' || type === 'mouseup' ? 1 : 0,
      button: 0,
      buttons: 0,
      which: isPrimaryButtonEvent ? 1 : 0,
      ...extra,
    };

    try {
      target.dispatchEvent(new MouseEvent(type, init));
    } catch {
      target.dispatchEvent(new Event(type, { bubbles: init.bubbles, cancelable: init.cancelable }));
    }
  }

  /**
   * Simulate a complete pointer + mouse click sequence at an element's center:
   * `pointerdown` -> `mousedown` -> `pointerup` -> `mouseup` -> `click`.
   */
  function simulatePointerClick(el) {
    const coords = getElementCenter(el);
    dispatchPointerEvent(el, 'pointerdown', coords, { button: 0, buttons: 1 });
    dispatchMouseEvent(el, 'mousedown', coords, { button: 0, buttons: 1 });
    triggerFocus(el);
    dispatchPointerEvent(el, 'pointerup', coords, { button: 0, buttons: 0 });
    dispatchMouseEvent(el, 'mouseup', coords, { button: 0, buttons: 0 });
    dispatchMouseEvent(el, 'click', coords, { button: 0, buttons: 0 });
  }

  // ---------------------------------------------------------------------------
  // 4. Widget Handlers
  // ---------------------------------------------------------------------------

  /**
   * Handler 1: Text / Number / Textarea inputs.
   */
  async function fillTextLikeInput(el, answer, opts) {
    if (isExplicitlyDisabled(el)) {
      return { ok: false, reason: 'Element is disabled' };
    }
    if (el.readOnly) {
      return { ok: false, reason: 'Element is read-only' };
    }

    const rawValue =
      answer.action === 'clear'
        ? ''
        : answer.value !== undefined && answer.value !== null
          ? String(answer.value)
          : answer.optionText !== undefined && answer.optionText !== null
            ? String(answer.optionText)
            : '';

    await scrollIntoViewGently(el, opts.stepDelayMs);
    triggerFocus(el);

    let valueToSet = rawValue;
    const isNativeNumber = el.tagName === 'INPUT' && (el.getAttribute('type') || '').toLowerCase() === 'number';
    if (isNativeNumber && /^-?\d+,\d+$/.test(valueToSet.trim())) {
      valueToSet = valueToSet.trim().replace(',', '.');
    }

    setNativeInputValue(el, valueToSet);

    // Fallback for native <input type="number"> if browser cleared non-standard comma formatting
    if (isNativeNumber && valueToSet !== '' && el.value === '' && valueToSet.includes(',')) {
      const normalized = valueToSet.replace(/\s+/g, '').replace(',', '.');
      setNativeInputValue(el, normalized);
      valueToSet = normalized;
    }

    const isMathJaxInput = isMathJaxFormulaInput(el);
    const lastChar = valueToSet.length > 0 ? valueToSet[valueToSet.length - 1] : '';
    if (isMathJaxInput) {
      dispatchInputEvent(el, valueToSet === '' ? 'deleteContentBackward' : 'insertText', valueToSet);
      dispatchKeyboardEvent(el, 'keyup', lastChar);
      dispatchChangeEvent(el);
      try {
        if (typeof el.blur === 'function' && document.activeElement === el) {
          el.blur();
        }
      } catch {
        // Ignore blur errors
      }
      dispatchFocusEvent(el, 'blur', true);
      dispatchFocusEvent(el, 'focusout', true);
    } else {
      dispatchInputEvent(el, valueToSet === '' ? 'deleteContentBackward' : 'insertText', valueToSet);
      dispatchKeyboardEvent(el, 'keyup', lastChar);
      dispatchChangeEvent(el);
      triggerBlur(el);
    }

    // Verify populated value (respecting maxlength truncation if present)
    const maxLen = el.maxLength > 0 ? el.maxLength : null;
    const expected = maxLen !== null ? valueToSet.slice(0, maxLen) : valueToSet;
    if (el.value !== expected) {
      // Allow numeric equivalence on <input type="number"> (e.g. "05" -> "5" or "2.50" -> "2.5")
      const numericMatch =
        isNativeNumber &&
        expected !== '' &&
        el.value !== '' &&
        Number.isFinite(Number(expected)) &&
        Number(el.value) === Number(expected);

      if (!numericMatch) {
        return {
          ok: false,
          reason: `Value verification failed: expected "${expected}", got "${el.value}"`,
        };
      }
    }

    return { ok: true };
  }

  /**
   * Parse desired boolean checked state from an answer object.
   */
  function resolveDesiredCheckedState(answer, isRadio) {
    if (typeof answer.checked === 'boolean') return answer.checked;
    if (typeof answer.selected === 'boolean') return answer.selected;
    const action = String(answer.action || '').toLowerCase();
    if (action === 'uncheck' || action === 'deselect' || action === 'clear') return false;
    if (action === 'check' || action === 'select' || action === 'click') return true;

    if (typeof answer.value === 'boolean') return answer.value;
    if (typeof answer.value === 'string') {
      const lower = answer.value.trim().toLowerCase();
      if (lower === 'false' || lower === '0' || lower === 'no' || lower === 'unchecked') {
        return false;
      }
      if (lower === 'true' || lower === '1' || lower === 'yes' || lower === 'checked') {
        return true;
      }
    }
    return isRadio ? true : true;
  }

  /**
   * Handler 2: Radio & Checkbox inputs.
   */
  async function fillRadioOrCheckbox(el, answer, opts) {
    if (isExplicitlyDisabled(el)) {
      return { ok: false, reason: 'Element is disabled' };
    }

    const isRadio = (el.getAttribute('type') || '').toLowerCase() === 'radio';
    const desiredChecked = resolveDesiredCheckedState(answer, isRadio);

    if (Boolean(el.checked) === desiredChecked) {
      return { ok: true };
    }

    await scrollIntoViewGently(el, opts.stepDelayMs);

    let changeFired = false;
    const onChange = () => {
      changeFired = true;
    };
    el.addEventListener('change', onChange, { once: true });

    try {
      triggerFocus(el);
      if (typeof el.click === 'function') {
        el.click();
      }
    } catch {
      // Continue to fallback below
    }

    // If clicking a visually hidden input didn't toggle it, try its associated <label>
    if (Boolean(el.checked) !== desiredChecked) {
      const lbl = findAssociatedLabel(el);
      if (lbl && typeof lbl.click === 'function') {
        try {
          lbl.click();
        } catch {
          // Continue to native fallback
        }
      }
    }

    // Final fallback: set `.checked` via native descriptor and dispatch events
    if (Boolean(el.checked) !== desiredChecked) {
      setNativeChecked(el, desiredChecked);
      dispatchInputEvent(el, 'insertReplacementText', String(desiredChecked));
      dispatchChangeEvent(el);
      changeFired = true;
    }

    el.removeEventListener('change', onChange);

    // Ensure `change` event fallback fired even if `.click()` didn't dispatch it
    if (!changeFired) {
      dispatchChangeEvent(el);
    }

    triggerBlur(el);

    if (Boolean(el.checked) !== desiredChecked) {
      return {
        ok: false,
        reason: `Checked state mismatch: expected ${desiredChecked}, got ${Boolean(el.checked)}`,
      };
    }

    return { ok: true };
  }

  function isCustomDropdownElement(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) return false;
    if (el.tagName === 'SELECT') return false;
    if (el.hasAttribute('data-qa-select-wrapper')) return true;
    if (safeMatches(el, CUSTOM_DROPDOWN_WRAPPER_SELECTOR)) return true;

    const fieldId = el.getAttribute('data-qa-field-id');
    const selectMap = window.__YK_QA__ && window.__YK_QA__.selectFieldMap;
    if (fieldId && selectMap && selectMap[fieldId] && selectMap[fieldId].isCustom) {
      return true;
    }

    if ((el.getAttribute('role') || '').toLowerCase() === 'combobox') {
      if (el.tagName === 'INPUT') {
        const type = (el.getAttribute('type') || 'text').toLowerCase();
        if (type !== 'hidden') {
          return Boolean(findLinkedListbox(el));
        }
      }
      return true;
    }

    return false;
  }

  function findLinkedListbox(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) return null;
    const sources = [el];
    const inner = safeQuerySelector(el, '[aria-controls], [aria-owns]');
    if (inner && inner !== el) sources.push(inner);

    for (const src of sources) {
      const ids = `${src.getAttribute('aria-controls') || ''} ${src.getAttribute('aria-owns') || ''}`
        .trim()
        .split(/\s+/)
        .filter(Boolean);
      for (const id of ids) {
        const target = document.getElementById(id);
        if (
          target &&
          (safeMatches(target, CUSTOM_DROPDOWN_LIST_SELECTOR) ||
            Boolean(safeQuerySelector(target, CUSTOM_DROPDOWN_OPTION_SELECTOR)))
        ) {
          return target;
        }
      }
    }
    return safeQuerySelector(el, CUSTOM_DROPDOWN_LIST_SELECTOR);
  }

  function isElementVisiblyDisplayed(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE || !el.isConnected) return false;
    let cur = el;
    while (cur && cur.nodeType === Node.ELEMENT_NODE) {
      if (cur.hidden) return false;
      const cs = safeGetComputedStyle(cur);
      if (cs && (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse')) {
        return false;
      }
      cur = cur.parentElement;
    }
    return true;
  }

  function formatOptionSummary(opt) {
    const text = opt.text || '';
    const val = opt.value || '';
    if (text && val && val !== text) return `"${text}" (value="${val}")`;
    if (text) return `"${text}"`;
    if (val) return `(value="${val}")`;
    return '""';
  }

  function extractAnswerCandidates(answer) {
    const raw = [];
    if (answer && answer.value !== undefined && answer.value !== null) {
      raw.push(String(answer.value));
    }
    if (answer && answer.optionText !== undefined && answer.optionText !== null) {
      const s = String(answer.optionText);
      if (!raw.includes(s)) raw.push(s);
    }
    if (answer && answer.index !== undefined && answer.index !== null) {
      const s = String(answer.index);
      if (!raw.includes(s)) raw.push(s);
    }
    return raw;
  }

  /**
   * Match an LLM answer against normalized dropdown option records in strict priority order:
   * 1. Exact `value` match (`value` / `data-value` / `data-id`)
   * 2. Exact normalized text match
   * 3. Case-insensitive normalized text match
   * 4. Numeric 0-based or 1-based option index (only if clearly an index and no option text equals that number)
   * 5. Unique substring match (only if exactly one option contains or is contained by the answer)
   * 6. Last-resort fallback: case-insensitive value, then `ё`/`е`-folded exact & unique substring match
   *
   * @param {Array<{ index: number, value: string, dataValue?: string, dataId?: string, text: string, disabled?: boolean }>} optionRecords
   * @param {string[]} candidates
   */
  function findMatchingDropdownOption(optionRecords, candidates) {
    const validCandidates = (candidates || [])
      .filter((c) => c !== undefined && c !== null)
      .map((c) => String(c));

    if (validCandidates.length === 0) return null;

    const enabled = optionRecords.filter((opt) => !opt.disabled);
    if (enabled.length === 0) return null;

    // 1. Exact value match (`value` / `data-value` / `data-id`)
    for (const cand of validCandidates) {
      const exactVal = enabled.find((opt) => {
        if (opt.value !== '' && opt.value === cand) return true;
        if (opt.dataValue && opt.dataValue === cand) return true;
        if (opt.dataId && opt.dataId === cand) return true;
        if (cand === '' && opt.value === '' && opt.text === '') return true;
        return false;
      });
      if (exactVal) return exactVal;
    }

    // 2. Exact normalized text match
    for (const cand of validCandidates) {
      const normCand = normalizeOptionText(cand);
      const exactText = enabled.find((opt) => opt.text === normCand);
      if (exactText) return exactText;
    }

    // 3. Case-insensitive normalized text match
    for (const cand of validCandidates) {
      const lowerCand = normalizeOptionText(cand).toLowerCase();
      if (!lowerCand) continue;
      const ciText = enabled.find((opt) => opt.text.toLowerCase() === lowerCand);
      if (ciText) return ciText;
    }

    // 4. Numeric 0-based or 1-based option index (only if clearly an index and no option text equals that number)
    const selectable = enabled.filter((o) => o.value !== '' || o.text !== '');
    const indexPool = selectable.length > 0 ? selectable : enabled;
    for (const cand of validCandidates) {
      const normCand = normalizeOptionText(cand);
      if (!/^\d+$/.test(normCand)) continue;
      const anyTextEqualsNum = enabled.some((opt) => opt.text === normCand);
      if (anyTextEqualsNum) continue;

      const num = Number(normCand);
      if (!Number.isInteger(num) || num < 0) continue;

      if (num < indexPool.length) {
        return indexPool[num];
      }
      if (num === indexPool.length && num >= 1) {
        return indexPool[num - 1];
      }
    }

    // 5. Unique substring match (only if exactly one option contains or is contained by the answer)
    for (const cand of validCandidates) {
      const lowerCand = normalizeOptionText(cand).toLowerCase();
      if (!lowerCand) continue;
      const subMatches = enabled.filter((opt) => {
        const optLower = opt.text.toLowerCase();
        if (!optLower) return false;
        return optLower.includes(lowerCand) || lowerCand.includes(optLower);
      });
      if (subMatches.length === 1) {
        return subMatches[0];
      }
    }

    // 6a. Case-insensitive value fallback
    for (const cand of validCandidates) {
      const lowerVal = cand.trim().toLowerCase();
      if (!lowerVal) continue;
      const ciVal = enabled.find(
        (opt) =>
          (opt.value && opt.value.trim().toLowerCase() === lowerVal) ||
          (opt.dataValue && opt.dataValue.trim().toLowerCase() === lowerVal) ||
          (opt.dataId && opt.dataId.trim().toLowerCase() === lowerVal)
      );
      if (ciVal) return ciVal;
    }

    // 6b. Last-resort fallback: `ё`/`е`-folded exact & unique substring match
    for (const cand of validCandidates) {
      const foldedCand = normalizeOptionText(cand, { foldYo: true }).toLowerCase();
      if (!foldedCand) continue;
      const foldedExact = enabled.find(
        (opt) => normalizeOptionText(opt.text, { foldYo: true }).toLowerCase() === foldedCand
      );
      if (foldedExact) return foldedExact;

      const foldedSub = enabled.filter((opt) => {
        const optFolded = normalizeOptionText(opt.text, { foldYo: true }).toLowerCase();
        if (!optFolded) return false;
        return optFolded.includes(foldedCand) || foldedCand.includes(optFolded);
      });
      if (foldedSub.length === 1) {
        return foldedSub[0];
      }
    }

    return null;
  }

  function buildNativeOptionRecords(selectEl) {
    const optionEls = Array.from(selectEl.options || selectEl.querySelectorAll('option'));
    return optionEls.map((opt, idx) => ({
      index: idx,
      value: opt.value ?? '',
      dataValue: opt.getAttribute('data-value') || '',
      dataId: opt.getAttribute('data-id') || '',
      text: normalizeOptionText(opt),
      disabled: Boolean(opt.disabled),
      nativeOption: opt,
      el: opt,
    }));
  }

  function findDropdownTrigger(wrapperEl) {
    if (!wrapperEl) return null;
    const candidates = [
      ...safeQuerySelectorAll(wrapperEl, CUSTOM_DROPDOWN_TRIGGER_SELECTOR),
      ...safeQuerySelectorAll(wrapperEl, 'button'),
    ];
    const seen = new Set();
    const unique = [];
    for (const c of candidates) {
      if (c && !seen.has(c) && !safeMatches(c, CUSTOM_DROPDOWN_OPTION_SELECTOR)) {
        seen.add(c);
        unique.push(c);
      }
    }
    const visible = unique.find((el) => isElementVisiblyDisplayed(el) && !isElementHiddenOrZeroSize(el));
    if (visible) return visible;
    if (unique.length > 0) return unique[0];
    return wrapperEl;
  }

  function collectLiveCustomOptionElements(wrapperEl, triggerEl, linkedListbox) {
    const collectOptionsFrom = (root, requireVisible) => {
      if (!root || typeof root.querySelectorAll !== 'function') return [];
      const nodes = safeQuerySelectorAll(root, CUSTOM_DROPDOWN_OPTION_SELECTOR);
      const out = [];
      const seen = new Set();
      for (const node of nodes) {
        if (node === wrapperEl || node === triggerEl || seen.has(node)) continue;
        if (isIgnoredTargetElement(node)) continue;
        if (safeQuerySelector(node, CUSTOM_DROPDOWN_OPTION_SELECTOR)) continue;
        if (requireVisible && !isElementVisiblyDisplayed(node)) continue;
        seen.add(node);
        out.push(node);
      }
      return out;
    };

    // 1. Visible options inside wrapper
    const visibleInWrapper = collectOptionsFrom(wrapperEl, true);
    if (visibleInWrapper.length > 0) return visibleInWrapper;

    // 2. Visible options inside linked listbox (aria-controls / aria-owns)
    const activeListbox = linkedListbox || findLinkedListbox(wrapperEl) || findLinkedListbox(triggerEl);
    if (activeListbox) {
      const visibleInLinked = collectOptionsFrom(activeListbox, true);
      if (visibleInLinked.length > 0) return visibleInLinked;
    }

    // 3. Visible options inside an open floating portal mounted in document.body
    const portalLists = safeQuerySelectorAll(document.body || document, CUSTOM_DROPDOWN_LIST_SELECTOR);
    for (const listEl of portalLists) {
      if (isIgnoredTargetElement(listEl)) continue;
      if (wrapperEl.contains(listEl)) continue;
      if (!isElementVisiblyDisplayed(listEl)) continue;
      const portalOpts = collectOptionsFrom(listEl, true);
      if (portalOpts.length > 0) return portalOpts;
    }

    // 4. Fallback: all option elements inside wrapper / linked listbox (even if layout engine reports hidden)
    const allInWrapper = collectOptionsFrom(wrapperEl, false);
    if (allInWrapper.length > 0) return allInWrapper;
    if (activeListbox) {
      const allInLinked = collectOptionsFrom(activeListbox, false);
      if (allInLinked.length > 0) return allInLinked;
    }

    return [];
  }

  function buildCustomOptionRecords(optionEls) {
    return optionEls.map((optEl, idx) => ({
      index: idx,
      value:
        optEl.getAttribute('data-value') ??
        optEl.getAttribute('data-id') ??
        optEl.getAttribute('value') ??
        '',
      dataValue: optEl.getAttribute('data-value') || '',
      dataId: optEl.getAttribute('data-id') || '',
      text: normalizeOptionText(optEl),
      disabled:
        Boolean(optEl.disabled) ||
        optEl.getAttribute('aria-disabled') === 'true' ||
        safeMatches(optEl, '.disabled, .is-disabled'),
      el: optEl,
      nativeOption: null,
    }));
  }

  function buildDropdownFailure(baseReason, wantedAnswer, availableOptions, el) {
    const elementSummary = summarizeElement(el);
    const availText =
      availableOptions.length > 0 ? availableOptions.slice(0, 12).join(', ') : '(none)';
    const fullReason = `${baseReason} | wanted: "${wantedAnswer}" | available: [${availText}] | element: ${elementSummary}`;
    return {
      ok: false,
      reason: fullReason,
      wantedAnswer,
      availableOptions,
      elementSummary,
    };
  }

  /**
   * Execution Strategy B — Native `<select>`.
   * Uses the native HTMLSelectElement value setter, sets `selected` & `selectedIndex`,
   * and dispatches bubbling `focus`, `input`, `change`, and `blur` events.
   */
  function applyNativeSelectStrategy(selectEl, matchedRecord, optionRecords) {
    const matchedOption = matchedRecord.nativeOption;
    const matchedIndex = matchedRecord.index;
    const prevValue = selectEl.value;

    triggerFocus(selectEl);
    setNativeSelectValue(selectEl, matchedOption.value);
    matchedOption.selected = true;
    selectEl.selectedIndex = matchedIndex;
    updateReactValueTracker(
      selectEl,
      prevValue === matchedOption.value ? `${matchedOption.value}\u200B` : prevValue
    );

    dispatchInputEvent(selectEl, 'insertReplacementText', matchedOption.value);
    dispatchChangeEvent(selectEl);
    if (isMathJaxFormulaSelect(selectEl)) {
      try {
        if (typeof selectEl.blur === 'function' && document.activeElement === selectEl) {
          selectEl.blur();
        }
      } catch {
        // Ignore blur errors
      }
      dispatchFocusEvent(selectEl, 'blur', true);
      dispatchFocusEvent(selectEl, 'focusout', true);
    } else {
      triggerBlur(selectEl);
    }

    const verified =
      selectEl.selectedIndex === matchedIndex || selectEl.value === matchedOption.value;
    if (!verified) {
      return {
        ok: false,
        reason: `Select value verification failed: expected "${matchedOption.value}", got "${selectEl.value}"`,
      };
    }

    return { ok: true };
  }

  function doesTriggerTextMatchOption(triggerText, targetText) {
    if (!triggerText || !targetText) return false;
    const tLow = normalizeOptionText(triggerText).toLowerCase();
    const gLow = normalizeOptionText(targetText).toLowerCase();
    if (tLow === gLow || tLow.includes(gLow)) return true;

    const tFold = normalizeOptionText(triggerText, { foldYo: true }).toLowerCase();
    const gFold = normalizeOptionText(targetText, { foldYo: true }).toLowerCase();
    return tFold === gFold || tFold.includes(gFold);
  }

  /**
   * Execution Strategy A — Custom Dropdown / Wrapped `<select>` (`.ykl-select`, `[role="combobox"]`, etc.).
   */
  async function applyCustomDropdownStrategy(wrapperEl, selectEl, hiddenInputEl, linkedListbox, answer, opts) {
    const candidates = extractAnswerCandidates(answer);
    const wantedAnswer = candidates.join(' / ') || '(empty)';
    const triggerEl = findDropdownTrigger(wrapperEl);

    const beforeSelectVal = selectEl ? selectEl.value : null;
    const beforeHiddenVal = hiddenInputEl ? hiddenInputEl.value : null;

    // 1. Scroll trigger into view and open with full pointer/mouse sequence
    try {
      if (triggerEl && typeof triggerEl.scrollIntoView === 'function') {
        triggerEl.scrollIntoView({ block: 'center', inline: 'nearest' });
      }
    } catch {
      // Ignore in environments without scrollIntoView
    }

    if (triggerEl) {
      simulatePointerClick(triggerEl);
    }

    // 2. Wait 120ms for dropdown menu (inline or floating portal) to render/open
    await sleep(DROPDOWN_OPEN_WAIT_MS);

    // 3. Re-query visible option elements inside wrapper OR open floating portal
    const liveOptionEls = collectLiveCustomOptionElements(wrapperEl, triggerEl, linkedListbox);
    const customRecords = buildCustomOptionRecords(liveOptionEls);
    const nativeRecords = selectEl ? buildNativeOptionRecords(selectEl) : [];

    const matchedCustom =
      customRecords.length > 0 ? findMatchingDropdownOption(customRecords, candidates) : null;
    let matchedNative =
      nativeRecords.length > 0 ? findMatchingDropdownOption(nativeRecords, candidates) : null;

    // If custom option matched (e.g. via decoded custom-font text) but native <select> didn't match directly,
    // link to the corresponding native <option> by value/text/index so we can sync Strategy B if needed.
    if (matchedCustom && !matchedNative && nativeRecords.length > 0) {
      const bridgeCandidates = [];
      if (matchedCustom.value) bridgeCandidates.push(matchedCustom.value);
      if (matchedCustom.text) bridgeCandidates.push(matchedCustom.text);
      matchedNative = findMatchingDropdownOption(nativeRecords, bridgeCandidates);
      if (!matchedNative && customRecords.length === nativeRecords.length) {
        matchedNative = nativeRecords[matchedCustom.index] || null;
      }
    }

    const availableOptions = (customRecords.length > 0 ? customRecords : nativeRecords)
      .filter((o) => o.value !== '' || o.text !== '')
      .map(formatOptionSummary);

    if (!matchedCustom && !matchedNative) {
      // Close dropdown if we opened it by clicking trigger again or blurring
      if (triggerEl) triggerBlur(triggerEl);
      return buildDropdownFailure('No matching dropdown option found', wantedAnswer, availableOptions, wrapperEl);
    }

    // 4. Click the matched custom UI option element with full pointer/mouse sequence
    if (matchedCustom && matchedCustom.el) {
      try {
        if (typeof matchedCustom.el.scrollIntoView === 'function') {
          matchedCustom.el.scrollIntoView({ block: 'nearest' });
        }
      } catch {
        // Ignore
      }
      simulatePointerClick(matchedCustom.el);
      await sleep(DROPDOWN_SELECT_WAIT_MS);
    }

    // 5. If an underlying <select> exists and its value didn't update after UI click, sync via Strategy B
    let nativeSyncOk = false;
    if (selectEl && matchedNative) {
      const alreadySynced =
        selectEl.value === matchedNative.value &&
        selectEl.selectedIndex === matchedNative.index;
      if (alreadySynced) {
        nativeSyncOk = true;
      } else {
        const nativeRes = applyNativeSelectStrategy(selectEl, matchedNative, nativeRecords);
        nativeSyncOk = Boolean(nativeRes && nativeRes.ok);
      }
    }

    // 6. Verification: check <select>.value, <input type="hidden">.value, or visible trigger text
    const expectedText = (matchedCustom && matchedCustom.text) || (matchedNative && matchedNative.text) || '';
    const expectedValue =
      (matchedNative && matchedNative.value) ||
      (matchedCustom && matchedCustom.value) ||
      '';

    const selectStuck = Boolean(
      selectEl &&
        matchedNative &&
        (selectEl.value === matchedNative.value ||
          selectEl.selectedIndex === matchedNative.index ||
          (beforeSelectVal !== null && selectEl.value !== beforeSelectVal))
    );
    const hiddenStuck = Boolean(
      hiddenInputEl &&
        ((expectedValue !== '' && hiddenInputEl.value === expectedValue) ||
          (beforeHiddenVal !== null &&
            hiddenInputEl.value !== beforeHiddenVal &&
            hiddenInputEl.value !== ''))
    );
    const afterTriggerText = triggerEl ? normalizeOptionText(triggerEl) : '';
    const triggerStuck = Boolean(
      expectedText && doesTriggerTextMatchOption(afterTriggerText, expectedText)
    );

    if (selectStuck || nativeSyncOk || hiddenStuck || triggerStuck) {
      return { ok: true };
    }

    return buildDropdownFailure(
      `Dropdown selection did not stick (trigger="${afterTriggerText}", select="${selectEl ? selectEl.value : 'n/a'}", hidden="${hiddenInputEl ? hiddenInputEl.value : 'n/a'}")`,
      wantedAnswer,
      availableOptions,
      wrapperEl
    );
  }

  /**
   * Handler 3: Native `<select>` and custom dropdown widgets (`.ykl-select`, `[role="combobox"]`, etc.).
   */
  async function fillDropdownElement(el, answer, opts) {
    if (isExplicitlyDisabled(el)) {
      return buildDropdownFailure(
        'Dropdown element is disabled',
        extractAnswerCandidates(answer).join(' / ') || '(empty)',
        [],
        el
      );
    }

    const fieldId = el.getAttribute('data-qa-field-id');
    const selectMap = window.__YK_QA__ && window.__YK_QA__.selectFieldMap;
    const mapped = fieldId && selectMap ? selectMap[fieldId] : null;

    // Resolve wrapper, native <select>, <input type="hidden">, and linked listbox
    let wrapperEl = null;
    let selectEl = null;
    let hiddenInputEl = null;
    let linkedListbox = null;

    if (el.tagName === 'SELECT') {
      selectEl = el;
      wrapperEl =
        safeClosest(el, '.ykl-select') ||
        (mapped && mapped.wrapperEl && mapped.wrapperEl.isConnected ? mapped.wrapperEl : null) ||
        safeClosest(el, CUSTOM_DROPDOWN_WRAPPER_SELECTOR);
      hiddenInputEl =
        (mapped && mapped.hiddenInputEl && mapped.hiddenInputEl.isConnected
          ? mapped.hiddenInputEl
          : null) || (wrapperEl ? safeQuerySelector(wrapperEl, 'input[type="hidden"]') : null);
      linkedListbox =
        (mapped && mapped.listboxEl && mapped.listboxEl.isConnected ? mapped.listboxEl : null) ||
        (wrapperEl ? findLinkedListbox(wrapperEl) : null);
    } else {
      wrapperEl = safeMatches(el, '.ykl-select')
        ? el
        : safeClosest(el, '.ykl-select') || el;
      selectEl =
        safeQuerySelector(wrapperEl, 'select') ||
        (mapped && mapped.selectEl && mapped.selectEl.isConnected ? mapped.selectEl : null);
      hiddenInputEl =
        (mapped && mapped.hiddenInputEl && mapped.hiddenInputEl.isConnected
          ? mapped.hiddenInputEl
          : null) || safeQuerySelector(wrapperEl, 'input[type="hidden"]');
      linkedListbox =
        (mapped && mapped.listboxEl && mapped.listboxEl.isConnected ? mapped.listboxEl : null) ||
        findLinkedListbox(wrapperEl);
    }

    // Strategy A: Custom dropdown widget or wrapped <select>
    if (wrapperEl) {
      return applyCustomDropdownStrategy(
        wrapperEl,
        selectEl,
        hiddenInputEl,
        linkedListbox,
        answer,
        opts
      );
    }

    // Strategy B: Pure native <select>
    const optionRecords = buildNativeOptionRecords(selectEl);
    const availableOptions = optionRecords
      .filter((o) => o.value !== '' || o.text !== '')
      .map(formatOptionSummary);
    const candidates = extractAnswerCandidates(answer);
    const wantedAnswer = candidates.join(' / ') || '(empty)';

    if (optionRecords.length === 0) {
      return buildDropdownFailure('Select element has no options', wantedAnswer, availableOptions, selectEl);
    }

    await scrollIntoViewGently(selectEl, opts.stepDelayMs);

    // Handle multi-select when an array of values is supplied
    if (selectEl.multiple && Array.isArray(answer.value)) {
      const matched = [];
      for (const item of answer.value) {
        const rec = findMatchingDropdownOption(optionRecords, [String(item)]);
        if (!rec || !rec.nativeOption) {
          return buildDropdownFailure(
            `No matching option found for "${item}"`,
            String(item),
            availableOptions,
            selectEl
          );
        }
        matched.push(rec.nativeOption);
      }

      triggerFocus(selectEl);
      const matchedSet = new Set(matched);
      for (const rec of optionRecords) {
        rec.nativeOption.selected = matchedSet.has(rec.nativeOption);
      }
      dispatchInputEvent(selectEl, 'insertReplacementText', answer.value.join(','));
      dispatchChangeEvent(selectEl);
      triggerBlur(selectEl);
      return { ok: true };
    }

    const matchedRecord = findMatchingDropdownOption(optionRecords, candidates);
    if (!matchedRecord || !matchedRecord.nativeOption) {
      return buildDropdownFailure('No matching <option> found', wantedAnswer, availableOptions, selectEl);
    }

    const res = applyNativeSelectStrategy(selectEl, matchedRecord, optionRecords);
    if (!res.ok) {
      return buildDropdownFailure(res.reason, wantedAnswer, availableOptions, selectEl);
    }

    return { ok: true };
  }

  /**
   * Select all content inside an element using the DOM Selection API.
   */
  function selectAllContents(el) {
    try {
      const sel = window.getSelection && window.getSelection();
      if (!sel || typeof document.createRange !== 'function') return false;
      const range = document.createRange();
      range.selectNodeContents(el);
      sel.removeAllRanges();
      sel.addRange(range);
      return true;
    } catch {
      return false;
    }
  }

  function tryExecCommand(command, value = undefined) {
    if (typeof document.execCommand !== 'function') return false;
    try {
      return Boolean(document.execCommand(command, false, value));
    } catch {
      return false;
    }
  }

  /**
   * Type text character-by-character using synthetic `keydown`, `keypress`,
   * `beforeinput`, `input`, and `keyup` events (for MathQuill and custom math editors).
   */
  async function typeCharByChar(targetEl, strValue, charDelayMs, isTextareaBacked = false) {
    for (let i = 0; i < strValue.length; i++) {
      const ch = strValue[i];
      dispatchKeyboardEvent(targetEl, 'keydown', ch);
      dispatchKeyboardEvent(targetEl, 'keypress', ch);
      dispatchBeforeInputEvent(targetEl, 'insertText', ch);

      if (isTextareaBacked) {
        // MathQuill's hidden textarea reads the newly typed character on `input` / timer flush
        setNativeInputValue(targetEl, ch);
      } else {
        tryExecCommand('insertText', ch);
      }

      dispatchInputEvent(targetEl, 'insertText', ch);
      dispatchKeyboardEvent(targetEl, 'keyup', ch);

      if (charDelayMs > 0) {
        await sleep(charDelayMs);
      }
    }
  }

  /**
   * Handler 4a: MathQuill editors (`.mq-editable-field`).
   */
  async function fillMathQuillEditor(el, strValue, opts) {
    await scrollIntoViewGently(el, opts.stepDelayMs);

    const mqTextarea = el.querySelector('.mq-textarea textarea, textarea');
    const rootBlock = el.querySelector('.mq-root-block');
    const inputTarget = mqTextarea || el;

    // Activate MathQuill cursor
    simulatePointerClick(el);
    triggerFocus(inputTarget);
    await sleep(20);

    // Clear existing content via Ctrl+A + Backspace
    const beforeClear = normalizeText((rootBlock || el).textContent);
    if (beforeClear.length > 0) {
      dispatchKeyboardEvent(inputTarget, 'keydown', 'a', { ctrlKey: true });
      dispatchKeyboardEvent(inputTarget, 'keyup', 'a', { ctrlKey: true });
      dispatchKeyboardEvent(inputTarget, 'keydown', 'Backspace');
      dispatchKeyboardEvent(inputTarget, 'keyup', 'Backspace');
      await sleep(20);

      // If characters remain, send bounded Backspace presses
      let remaining = normalizeText((rootBlock || el).textContent);
      const maxSteps = Math.min(40, remaining.length + 2);
      for (let i = 0; i < maxSteps && remaining.length > 0; i++) {
        const prevLen = remaining.length;
        dispatchKeyboardEvent(inputTarget, 'keydown', 'Backspace');
        dispatchKeyboardEvent(inputTarget, 'keyup', 'Backspace');
        await sleep(5);
        remaining = normalizeText((rootBlock || el).textContent);
        if (remaining.length >= prevLen) {
          // MathQuill JS did not respond to synthetic Backspace; break to fallback
          break;
        }
      }

      // Fallback clear if MathQuill runtime is not attached
      if (normalizeText((rootBlock || el).textContent).length > 0) {
        if (rootBlock) {
          rootBlock.textContent = '';
        } else if (!mqTextarea) {
          el.textContent = '';
        }
      }
    }

    if (strValue.length > 0) {
      // Type character-by-character into MathQuill's hidden textarea (or root)
      const charDelay = strValue.length > 40 ? 4 : opts.charDelayMs;
      await typeCharByChar(inputTarget, strValue, charDelay, Boolean(mqTextarea));
      await sleep(opts.stepDelayMs);

      // Verify whether MathQuill updated `.mq-root-block` (or element text)
      const currentText = normalizeText((rootBlock || el).textContent);
      if (currentText.length === 0) {
        // Fallback: set textContent directly and fire input/change/blur
        if (rootBlock) {
          rootBlock.textContent = strValue;
        } else {
          el.textContent = strValue;
        }
        dispatchInputEvent(el, 'insertText', strValue);
      }
    }

    dispatchChangeEvent(inputTarget);
    if (inputTarget !== el) {
      dispatchChangeEvent(el);
    }
    triggerBlur(inputTarget);
    if (inputTarget !== el) {
      triggerBlur(el);
    }

    return { ok: true };
  }

  /**
   * Handler 4b: `contenteditable`, Quill, MathLive, and generic math/formula editors.
   */
  async function fillContentEditableOrMath(el, answer, opts) {
    if (isExplicitlyDisabled(el)) {
      return { ok: false, reason: 'Editor element is disabled' };
    }

    const strValue =
      answer.action === 'clear'
        ? ''
        : answer.value !== undefined && answer.value !== null
          ? String(answer.value)
          : answer.optionText !== undefined && answer.optionText !== null
            ? String(answer.optionText)
            : '';

    // Delegate MathQuill to specialized handler
    if (isMathQuillEditor(el)) {
      return fillMathQuillEditor(el, strValue, opts);
    }

    await scrollIntoViewGently(el, opts.stepDelayMs);
    triggerFocus(el);

    // Handle MathLive `<math-field>` web component
    if (isMathLiveEditor(el)) {
      let applied = false;
      if (typeof el.setValue === 'function') {
        try {
          el.setValue(strValue, { suppressChangeNotifications: false });
          applied = true;
        } catch {
          applied = false;
        }
      }
      if (!applied && 'value' in el) {
        try {
          el.value = strValue;
          applied = true;
        } catch {
          applied = false;
        }
      }
      if (!applied) {
        await typeCharByChar(el, strValue, opts.charDelayMs, false);
        if (strValue && normalizeText(el.textContent) === '') {
          el.textContent = strValue;
        }
      }
      dispatchInputEvent(el, 'insertText', strValue);
      dispatchChangeEvent(el);
      triggerBlur(el);
      return { ok: true };
    }

    // Standard `contenteditable` / `.ql-editor` / `.formula-input` / `.gxs-math-input`
    const isMathBox = isCustomMathEditor(el);

    // Step 1: Clear existing content
    selectAllContents(el);
    tryExecCommand('delete');
    if (normalizeText(el.textContent).length > 0) {
      el.textContent = '';
      dispatchInputEvent(el, 'deleteContentBackward', null);
    }

    // Step 2: Insert text
    let inputAlreadyDispatched = false;
    const onInput = () => {
      inputAlreadyDispatched = true;
    };
    el.addEventListener('input', onInput, { once: true });

    if (strValue.length > 0) {
      let populated = false;

      if (isMathBox) {
        // Try character-by-character keyboard/input sequence for custom math boxes
        await typeCharByChar(el, strValue, opts.charDelayMs, false);
        populated = normalizeText(el.textContent) === normalizeText(strValue);
      }

      if (!populated) {
        selectAllContents(el);
        const execOk = tryExecCommand('insertText', strValue);
        populated = execOk && normalizeText(el.textContent) === normalizeText(strValue);
      }

      if (!populated) {
        el.textContent = strValue;
      }
    }

    el.removeEventListener('input', onInput);

    if (!inputAlreadyDispatched) {
      dispatchInputEvent(el, strValue === '' ? 'deleteContentBackward' : 'insertText', strValue);
    }
    dispatchChangeEvent(el);
    triggerBlur(el);

    if (strValue.length > 0 && normalizeText(el.textContent) !== normalizeText(strValue)) {
      return {
        ok: false,
        reason: `Editor verification failed: expected "${normalizeText(strValue)}", got "${normalizeText(el.textContent)}"`,
      };
    }

    return { ok: true };
  }

  /**
   * Handler 5: Clickable option cards / custom toggle buttons.
   */
  function isClickableCurrentlySelected(el) {
    return (
      el.getAttribute('aria-pressed') === 'true' ||
      el.getAttribute('aria-selected') === 'true' ||
      el.getAttribute('aria-checked') === 'true' ||
      safeMatches(el, '.selected, .active, .is-selected')
    );
  }

  async function fillClickableWidget(el, answer, opts) {
    if (isExplicitlyDisabled(el)) {
      return { ok: false, reason: 'Clickable widget is disabled' };
    }

    const action = String(answer.action || '').toLowerCase();
    const hasExplicitDesired =
      typeof answer.checked === 'boolean' ||
      typeof answer.selected === 'boolean' ||
      action === 'check' ||
      action === 'uncheck' ||
      action === 'select' ||
      action === 'deselect';

    if (hasExplicitDesired) {
      const desired =
        typeof answer.checked === 'boolean'
          ? answer.checked
          : typeof answer.selected === 'boolean'
            ? answer.selected
            : action === 'check' || action === 'select';

      const currentlySelected = isClickableCurrentlySelected(el);
      if (currentlySelected === desired) {
        return { ok: true };
      }
    }

    await scrollIntoViewGently(el, opts.stepDelayMs);
    simulatePointerClick(el);
    await sleep(opts.stepDelayMs);

    return { ok: true };
  }

  /**
   * Dispatch a single answer entry to the appropriate widget handler.
   */
  async function applySingleAnswer(answer, opts) {
    if (!answer || typeof answer !== 'object' || answer.fieldId === null || answer.fieldId === undefined || answer.fieldId === '') {
      return {
        ok: false,
        fieldId: (answer && answer.fieldId) || 'unknown',
        reason: 'Missing fieldId in answer entry',
        element: null,
      };
    }

    const fieldId = String(answer.fieldId);
    let el = null;
    try {
      el = findFieldElement(fieldId, answer);

      if (!el) {
        return {
          ok: false,
          fieldId,
          reason: `Element not found for fieldId "${fieldId}"`,
          element: null,
        };
      }

      const tag = el.tagName;
      const inputType = tag === 'INPUT' ? (el.getAttribute('type') || 'text').toLowerCase() : '';
      let outcome;

      if (tag === 'SELECT' || isCustomDropdownElement(el)) {
        outcome = await fillDropdownElement(el, answer, opts);
      } else if (tag === 'INPUT' && (inputType === 'radio' || inputType === 'checkbox')) {
        outcome = await fillRadioOrCheckbox(el, answer, opts);
      } else if (isContentEditableElement(el)) {
        outcome = await fillContentEditableOrMath(el, answer, opts);
      } else if (isTextLikeInput(el)) {
        outcome = await fillTextLikeInput(el, answer, opts);
      } else {
        // Clickable option cards, custom toggle buttons, ARIA role="radio|checkbox|option|switch"
        outcome = await fillClickableWidget(el, answer, opts);
      }

      const resultEntry = {
        ok: Boolean(outcome && outcome.ok),
        fieldId,
        reason: outcome && outcome.reason ? outcome.reason : '',
        element: el,
      };
      if (outcome && outcome.wantedAnswer !== undefined) {
        resultEntry.wantedAnswer = outcome.wantedAnswer;
      }
      if (outcome && outcome.availableOptions !== undefined) {
        resultEntry.availableOptions = outcome.availableOptions;
      }
      if (outcome && outcome.elementSummary !== undefined) {
        resultEntry.elementSummary = outcome.elementSummary;
      }
      return resultEntry;
    } catch (err) {
      return {
        ok: false,
        fieldId,
        reason: err && err.message ? err.message : 'Unexpected error while filling field',
        element: el,
      };
    }
  }

  // ---------------------------------------------------------------------------
  // 5. Drag-and-Drop & Sortable List Handlers
  // ---------------------------------------------------------------------------

  function createDataTransfer(sourceEl, sourceId) {
    let dt = null;
    try {
      dt = new DataTransfer();
    } catch {
      const store = new Map();
      dt = {
        dropEffect: 'move',
        effectAllowed: 'all',
        files: [],
        items: [],
        types: [],
        setData(format, data) {
          const key = String(format);
          store.set(key, String(data));
          if (!this.types.includes(key)) {
            this.types.push(key);
          }
        },
        getData(format) {
          return store.get(String(format)) || '';
        },
        clearData(format) {
          if (format) {
            store.delete(String(format));
            this.types = this.types.filter((t) => t !== String(format));
          } else {
            store.clear();
            this.types = [];
          }
        },
        setDragImage() {},
      };
    }

    const payload =
      (sourceEl && (sourceEl.getAttribute('data-id') || sourceEl.id)) ||
      String(sourceId || '') ||
      normalizeText(sourceEl && sourceEl.textContent);

    try {
      dt.effectAllowed = 'all';
      dt.dropEffect = 'move';
      dt.setData('text/plain', payload);
      dt.setData('text', payload);
    } catch {
      // Ignore read-only properties on some synthetic DataTransfer implementations
    }

    return dt;
  }

  function createDragEvent(type, dataTransfer, coords) {
    const x = Number.isFinite(coords.x) ? coords.x : 0;
    const y = Number.isFinite(coords.y) ? coords.y : 0;
    const init = {
      bubbles: true,
      cancelable: true,
      composed: true,
      view: window,
      clientX: x,
      clientY: y,
      screenX: x,
      screenY: y,
      dataTransfer,
    };

    try {
      const evt = new DragEvent(type, init);
      if (!evt.dataTransfer && dataTransfer) {
        try {
          Object.defineProperty(evt, 'dataTransfer', { value: dataTransfer });
        } catch {
          // Ignore non-configurable property
        }
      }
      return evt;
    } catch {
      const evt = new Event(type, { bubbles: true, cancelable: true, composed: true });
      try {
        Object.defineProperty(evt, 'dataTransfer', { value: dataTransfer });
      } catch {
        // Ignore
      }
      return evt;
    }
  }

  function snapshotDropZoneState(targetEl, sourceEl) {
    const hiddenInput = targetEl ? targetEl.querySelector('input[type="hidden"]') : null;
    return {
      containsSource: Boolean(targetEl && sourceEl && targetEl.contains(sourceEl)),
      childCount: targetEl ? targetEl.children.length : 0,
      hiddenValue: hiddenInput ? hiddenInput.value : null,
      text: targetEl ? normalizeText(targetEl.textContent) : '',
    };
  }

  function didDropZoneStateChange(before, targetEl, sourceEl) {
    if (!sourceEl || !sourceEl.isConnected) return true;
    const after = snapshotDropZoneState(targetEl, sourceEl);
    if (!before.containsSource && after.containsSource) return true;
    if (after.childCount > before.childCount) return true;
    if (before.hiddenValue !== null && after.hiddenValue !== before.hiddenValue) return true;
    if (before.text !== after.text) return true;
    return false;
  }

  /**
   * Phase 1 of Drag-and-Drop: HTML5 Drag-and-Drop API sequence with a real `DataTransfer`.
   */
  async function simulateHtml5DragAndDrop(sourceEl, targetEl, sourceId, opts) {
    const delay = opts.stepDelayMs;
    const srcCoords = getElementCenter(sourceEl);
    const dstCoords = getElementCenter(targetEl);
    const dt = createDataTransfer(sourceEl, sourceId);

    sourceEl.dispatchEvent(createDragEvent('dragstart', dt, srcCoords));
    await sleep(delay);

    targetEl.dispatchEvent(createDragEvent('dragenter', dt, dstCoords));
    await sleep(delay);

    targetEl.dispatchEvent(createDragEvent('dragover', dt, dstCoords));
    await sleep(delay);

    targetEl.dispatchEvent(createDragEvent('drop', dt, dstCoords));
    await sleep(delay);

    sourceEl.dispatchEvent(createDragEvent('dragend', dt, dstCoords));
    await sleep(delay);
  }

  function isInsideDisallowedDragAncestor(el) {
    return Boolean(safeClosest(el, '.gxs-dnd-field, .dnd-helpers'));
  }

  function isExplicitlyHiddenElement(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) return true;
    if (el.hidden || el.getAttribute('aria-hidden') === 'true') return true;
    if (el.style && (el.style.display === 'none' || el.style.visibility === 'hidden')) {
      return true;
    }
    const cs = safeGetComputedStyle(el);
    if (cs && (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse')) {
      return true;
    }
    return false;
  }

  function isValidAnswerBoxOption(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE || !el.isConnected) return false;
    if (isIgnoredTargetElement(el)) return false;
    if (isInsideDisallowedDragAncestor(el)) return false;
    if (!safeClosest(el, '.answer-box')) return false;
    if (safeMatches(el, '.ui-draggable-dragging')) return false;
    if (isExplicitlyHiddenElement(el)) return false;
    return true;
  }

  function pickBestValidAnswerBoxOption(candidates) {
    const valid = [];
    for (const el of candidates) {
      if (isValidAnswerBoxOption(el)) {
        valid.push(el);
      }
    }
    if (valid.length === 0) return null;
    if (valid.length === 1) return valid[0];
    const withLayout = valid.find((el) => {
      const r = getElementRect(el);
      return r.width > 0 && r.height > 0;
    });
    return withLayout || valid[0];
  }

  function getDndHiddenInput(targetEl) {
    if (!targetEl || typeof targetEl.querySelector !== 'function') return null;
    return (
      safeQuerySelector(targetEl, 'input[type="hidden"][name$="|dnd"]') ||
      safeQuerySelector(targetEl, 'input[type="hidden"]')
    );
  }

  function isDndHiddenInputPopulated(hiddenInput) {
    return Boolean(hiddenInput && String(hiddenInput.value || '').trim() !== '');
  }

  function readDragMetadataFromDom(sourceId) {
    if (sourceId === null || sourceId === undefined || sourceId === '') return null;
    const escaped = cssEscape(String(sourceId));
    const el = safeQuerySelector(document, `[data-qa-drag-id="${escaped}"]`);
    if (!el) return null;

    const answerBox = safeClosest(el, '.answer-box');
    const dropField = safeClosest(el, '.gxs-dnd-field');
    const boxId =
      (answerBox && answerBox.id) ||
      el.getAttribute('data-boxid') ||
      (dropField && dropField.getAttribute('data-boxid')) ||
      '';
    const dataId = el.getAttribute('data-id') || '';
    const rawText = normalizeText(el.textContent);
    const resolvedBoxEl = answerBox || (boxId ? document.getElementById(boxId) : null);
    const infinite = Boolean(
      resolvedBoxEl && resolvedBoxEl.classList && resolvedBoxEl.classList.contains('infinite-answers')
    );

    return {
      dragId: String(sourceId),
      dataId,
      boxId,
      label: rawText,
      rawText,
      infinite,
    };
  }

  function buildDragMetaCache(dragActions, options) {
    const cache = new Map();

    // 1. Seed from `window.__YK_QA__.dragItemMap` populated by `extractor.js`
    const globalMap = window.__YK_QA__ && window.__YK_QA__.dragItemMap;
    if (globalMap && typeof globalMap === 'object') {
      for (const [key, entry] of Object.entries(globalMap)) {
        if (entry && typeof entry === 'object') {
          cache.set(String(key), {
            dragId: String(entry.dragId || key),
            dataId: entry.dataId ? String(entry.dataId) : '',
            boxId: entry.boxId ? String(entry.boxId) : '',
            label: entry.label ? String(entry.label) : '',
            rawText: entry.rawText ? String(entry.rawText) : entry.label ? String(entry.label) : '',
            infinite: Boolean(entry.infinite ?? entry.reusable),
          });
        }
      }
    }

    // 2. Merge optional `options.dragItems` if caller passed extracted metadata explicitly
    if (options && Array.isArray(options.dragItems)) {
      for (const item of options.dragItems) {
        if (!item || !item.dragId) continue;
        const key = String(item.dragId);
        const existing = cache.get(key) || {};
        cache.set(key, {
          dragId: key,
          dataId: item.dataId ? String(item.dataId) : existing.dataId || '',
          boxId: item.boxId ? String(item.boxId) : existing.boxId || '',
          label: item.label ? String(item.label) : existing.label || '',
          rawText: item.rawText ? String(item.rawText) : existing.rawText || item.label || '',
          infinite: Boolean(item.infinite ?? item.reusable ?? existing.infinite),
        });
      }
    }

    // 3. Snapshot DOM metadata for any action sourceId not yet cached BEFORE any drag mutates DOM
    if (Array.isArray(dragActions)) {
      for (const action of dragActions) {
        if (!action || typeof action !== 'object') continue;
        const rawSourceId = action.sourceId ?? action.dragId ?? action.from;
        if (rawSourceId === null || rawSourceId === undefined || rawSourceId === '') continue;
        const key = String(rawSourceId);
        const existing = cache.get(key) || null;
        const domMeta =
          !existing || (!existing.dataId && !existing.rawText && !existing.label)
            ? readDragMetadataFromDom(key)
            : null;
        const merged = {
          dragId: key,
          dataId: String(action.dataId || (existing && existing.dataId) || (domMeta && domMeta.dataId) || ''),
          boxId: String(action.boxId || (existing && existing.boxId) || (domMeta && domMeta.boxId) || ''),
          label: String(action.label || (existing && existing.label) || (domMeta && domMeta.label) || ''),
          rawText: String(
            action.rawText ||
              (existing && existing.rawText) ||
              (domMeta && domMeta.rawText) ||
              action.label ||
              (existing && existing.label) ||
              ''
          ),
          infinite: Boolean(
            action.infinite !== undefined
              ? action.infinite
              : existing
                ? existing.infinite
                : domMeta
                  ? domMeta.infinite
                  : false
          ),
        };
        cache.set(key, merged);
      }
    }

    return cache;
  }

  function resolveDragSourceMeta(sourceId, action, dragMetaCache) {
    const key = String(sourceId || '');
    let base = (dragMetaCache && dragMetaCache.get(key)) || null;

    if (!base && dragMetaCache) {
      for (const entry of dragMetaCache.values()) {
        if (entry && entry.dataId && entry.dataId === key) {
          base = entry;
          break;
        }
      }
    }

    if (!base) {
      const globalMap = window.__YK_QA__ && window.__YK_QA__.dragItemMap;
      if (globalMap && globalMap[key]) {
        base = globalMap[key];
      }
    }

    if (!base) {
      base = readDragMetadataFromDom(key);
    }

    return {
      dragId: key,
      dataId: String((action && action.dataId) || (base && base.dataId) || ''),
      boxId: String((action && action.boxId) || (base && base.boxId) || ''),
      label: String((action && action.label) || (base && base.label) || ''),
      rawText: String((action && action.rawText) || (base && base.rawText) || (base && base.label) || ''),
      infinite: Boolean(action && action.infinite !== undefined ? action.infinite : base && base.infinite),
    };
  }

  /**
   * Look up a FRESH draggable source tile strictly inside `.answer-box`
   * (NEVER inside `.gxs-dnd-field` or `.dnd-helpers`).
   */
  function findFreshAnswerBoxSource(sourceId, sourceMeta, targetEl) {
    const idStr = String(sourceId || '');
    const targetBoxId =
      targetEl && typeof targetEl.getAttribute === 'function'
        ? (targetEl.getAttribute('data-boxid') || '').trim()
        : '';
    const boxId = targetBoxId || (sourceMeta && sourceMeta.boxId ? String(sourceMeta.boxId).trim() : '');
    const dataId = sourceMeta && sourceMeta.dataId ? String(sourceMeta.dataId).trim() : '';

    const labelCandidates = [];
    for (const raw of [sourceMeta && sourceMeta.rawText, sourceMeta && sourceMeta.label]) {
      const norm = normalizeText(raw || '');
      if (norm && !labelCandidates.includes(norm)) {
        labelCandidates.push(norm);
      }
    }

    // 1. Primary lookup: `#${CSS.escape(boxId)} .gxs-dnd-option[data-id="${CSS.escape(dataId)}"]`
    //    strictly filtering out any element inside `.gxs-dnd-field` or `.dnd-helpers`.
    if (boxId && dataId) {
      const selector = `#${cssEscape(boxId)} .gxs-dnd-option[data-id="${cssEscape(dataId)}"]`;
      let found = pickBestValidAnswerBoxOption(safeQuerySelectorAll(document, selector));
      if (!found) {
        const boxEl = document.getElementById(boxId);
        if (boxEl) {
          const innerSelector = `.gxs-dnd-option[data-id="${cssEscape(dataId)}"]`;
          found = pickBestValidAnswerBoxOption(safeQuerySelectorAll(boxEl, innerSelector));
        }
      }
      if (found) return found;
    }

    // 2. Fallback 1 (only when boxId lookup returned null): `.answer-box .gxs-dnd-option` by `data-id`
    if (dataId) {
      const byDataId = pickBestValidAnswerBoxOption(
        safeQuerySelectorAll(document, `.answer-box .gxs-dnd-option[data-id="${cssEscape(dataId)}"]`)
      );
      if (byDataId) return byDataId;
    }

    // 3. Fallback 2: `.answer-box .gxs-dnd-option` by trimmed text (preferring target boxId first)
    if (labelCandidates.length > 0) {
      if (boxId) {
        let boxOptions = safeQuerySelectorAll(document, `#${cssEscape(boxId)} .gxs-dnd-option`);
        if (boxOptions.length === 0) {
          const boxEl = document.getElementById(boxId);
          if (boxEl) boxOptions = safeQuerySelectorAll(boxEl, '.gxs-dnd-option');
        }
        const byBoxText = pickBestValidAnswerBoxOption(
          boxOptions.filter((el) => labelCandidates.includes(normalizeText(el.textContent)))
        );
        if (byBoxText) return byBoxText;
      }

      const allBoxOptions = safeQuerySelectorAll(document, '.answer-box .gxs-dnd-option');
      const byText = pickBestValidAnswerBoxOption(
        allBoxOptions.filter((el) => labelCandidates.includes(normalizeText(el.textContent)))
      );
      if (byText) return byText;
    }

    // 4. Fallback 3 (still strictly inside `.answer-box`): direct `data-id` or `data-qa-drag-id` match
    if (idStr) {
      const escapedId = cssEscape(idStr);
      if (idStr !== dataId) {
        if (boxId) {
          const byRawDataIdInBox = pickBestValidAnswerBoxOption(
            safeQuerySelectorAll(document, `#${cssEscape(boxId)} .gxs-dnd-option[data-id="${escapedId}"]`)
          );
          if (byRawDataIdInBox) return byRawDataIdInBox;
        }
        const byRawDataId = pickBestValidAnswerBoxOption(
          safeQuerySelectorAll(document, `.answer-box .gxs-dnd-option[data-id="${escapedId}"]`)
        );
        if (byRawDataId) return byRawDataId;
      }

      if (boxId) {
        const byMarkerInBox = pickBestValidAnswerBoxOption(
          safeQuerySelectorAll(document, `#${cssEscape(boxId)} [data-qa-drag-id="${escapedId}"]`)
        );
        if (byMarkerInBox) return byMarkerInBox;
      }
      const byMarkerInAnswerBox = pickBestValidAnswerBoxOption(
        safeQuerySelectorAll(document, `.answer-box [data-qa-drag-id="${escapedId}"]`)
      );
      if (byMarkerInAnswerBox) return byMarkerInAnswerBox;
    }

    // 5. Generic non-YaKlass DnD fallback (only when target is NOT `.gxs-dnd-field` and no `.answer-box` applies)
    const isYaKlassDndTarget = safeMatches(targetEl, '.gxs-dnd-field');
    if (!isYaKlassDndTarget && !boxId && !safeQuerySelector(document, '.answer-box')) {
      const genericEl = findDragElement(idStr);
      if (genericEl && !isInsideDisallowedDragAncestor(genericEl)) {
        return genericEl;
      }
    }

    return null;
  }

  function resolveFallbackHiddenValue(sourceMeta, freshSourceEl, sourceId) {
    if (sourceMeta && sourceMeta.dataId) {
      return String(sourceMeta.dataId);
    }
    const attrDataId =
      freshSourceEl && typeof freshSourceEl.getAttribute === 'function'
        ? freshSourceEl.getAttribute('data-id')
        : '';
    if (attrDataId) {
      return String(attrDataId);
    }
    if (sourceMeta && sourceMeta.rawText) {
      return String(sourceMeta.rawText);
    }
    if (sourceMeta && sourceMeta.label) {
      return String(sourceMeta.label);
    }
    if (sourceId && !/^drag_\d+$/.test(String(sourceId))) {
      return String(sourceId);
    }
    return '';
  }

  /**
   * Phase 2 of Drag-and-Drop (also used by Sortable Lists):
   * Pointer + Mouse interpolated dragging compatible with jQuery UI, SortableJS, and pointer listeners.
   *
   * @param {Element} sourceEl
   * @param {Element | { x: number, y: number, targetEl?: Element }} destination
   * @param {{ stepDelayMs?: number, dragSteps?: number, postReleaseDelayMs?: number }} [opts]
   */
  async function simulatePointerDrag(sourceEl, destination, opts = {}) {
    const delay = Number.isFinite(opts.stepDelayMs) ? opts.stepDelayMs : DEFAULT_STEP_DELAY_MS;
    const steps = Math.max(2, Number.isFinite(opts.dragSteps) ? opts.dragSteps : DEFAULT_DRAG_STEPS);
    const postReleaseDelay = Number.isFinite(opts.postReleaseDelayMs) ? opts.postReleaseDelayMs : delay;

    const startCoords = getElementCenter(sourceEl);
    const isDestElement = destination && destination.nodeType === Node.ELEMENT_NODE;
    const destEl = isDestElement ? destination : destination && destination.targetEl ? destination.targetEl : null;

    const getTargetPoint = () => {
      if (isDestElement) {
        return getElementCenter(destination);
      }
      return {
        x: Number.isFinite(destination && destination.x) ? destination.x : startCoords.x,
        y: Number.isFinite(destination && destination.y) ? destination.y : startCoords.y,
      };
    };

    // 1. Press down at source center
    dispatchPointerEvent(sourceEl, 'pointerover', startCoords, { button: 0, buttons: 0 });
    dispatchMouseEvent(sourceEl, 'mouseover', startCoords, { button: 0, buttons: 0 });
    dispatchPointerEvent(sourceEl, 'pointerdown', startCoords, { button: 0, buttons: 1 });
    dispatchMouseEvent(sourceEl, 'mousedown', startCoords, { button: 0, buttons: 1 });
    await sleep(delay);

    // 2. Small initial nudge to exceed drag-distance thresholds (e.g., jQuery UI distance >= 1px)
    let endCoords = getTargetPoint();
    const dx = endCoords.x - startCoords.x;
    const dy = endCoords.y - startCoords.y;
    const nudgeCoords = {
      x: startCoords.x + (Math.abs(dx) >= 2 ? Math.sign(dx) * 3 : 3),
      y: startCoords.y + (Math.abs(dy) >= 2 ? Math.sign(dy) * 3 : 3),
    };
    dispatchPointerEvent(sourceEl, 'pointermove', nudgeCoords, { button: 0, buttons: 1 });
    dispatchMouseEvent(sourceEl, 'mousemove', nudgeCoords, { button: 0, buttons: 1 });
    await sleep(delay);

    // 3. Interpolated moves from source center to target center
    for (let i = 1; i <= steps; i++) {
      // Refresh destination coordinates if dragging toward a live DOM element
      if (isDestElement) {
        endCoords = getTargetPoint();
      }
      const t = i / steps;
      const curCoords = {
        x: startCoords.x + (endCoords.x - startCoords.x) * t,
        y: startCoords.y + (endCoords.y - startCoords.y) * t,
      };

      const isFinalStep = i === steps;
      let moveTarget = document;
      if (isFinalStep && destEl) {
        moveTarget = destEl;
      } else if (typeof document.elementFromPoint === 'function') {
        const under = document.elementFromPoint(curCoords.x, curCoords.y);
        if (under) moveTarget = under;
      }

      if (isFinalStep && destEl) {
        dispatchPointerEvent(destEl, 'pointerover', curCoords, { button: 0, buttons: 1 });
        dispatchMouseEvent(destEl, 'mouseover', curCoords, { button: 0, buttons: 1 });
        dispatchPointerEvent(destEl, 'pointerenter', curCoords, { button: 0, buttons: 1 });
        dispatchMouseEvent(destEl, 'mouseenter', curCoords, { button: 0, buttons: 1 });
      }

      dispatchPointerEvent(moveTarget, 'pointermove', curCoords, { button: 0, buttons: 1 });
      dispatchMouseEvent(moveTarget, 'mousemove', curCoords, { button: 0, buttons: 1 });
      await sleep(delay);
    }

    // 4. Release pointer/mouse at destination
    const releaseCoords = isDestElement ? getTargetPoint() : endCoords;
    const releaseTarget = destEl || document;
    dispatchPointerEvent(releaseTarget, 'pointerup', releaseCoords, { button: 0, buttons: 0 });
    dispatchMouseEvent(releaseTarget, 'mouseup', releaseCoords, { button: 0, buttons: 0 });
    await sleep(postReleaseDelay);
  }

  /**
   * Combined Drag-and-Drop helper: runs pointer/jQuery UI drag (directly for YaKlass `.gxs-dnd-field`)
   * or HTML5 DnD + pointer fallback for generic draggables, waiting `postDropSettleMs` after `mouseup`.
   */
  async function simulateDragAndDrop(sourceEl, targetEl, options = {}) {
    const postDropSettleMs = Number.isFinite(options.postDropSettleMs)
      ? options.postDropSettleMs
      : DEFAULT_POST_DROP_SETTLE_MS;
    const opts = {
      stepDelayMs: Number.isFinite(options.stepDelayMs) ? options.stepDelayMs : DEFAULT_STEP_DELAY_MS,
      dragSteps: Number.isFinite(options.dragSteps) ? options.dragSteps : DEFAULT_DRAG_STEPS,
      postReleaseDelayMs: postDropSettleMs,
      sourceId: options.sourceId || sourceEl.getAttribute('data-qa-drag-id') || '',
    };

    await scrollIntoViewGently(sourceEl, opts.stepDelayMs);
    const beforeState = snapshotDropZoneState(targetEl, sourceEl);
    const isYaKlassDnd =
      safeMatches(targetEl, '.gxs-dnd-field') || safeMatches(sourceEl, '.gxs-dnd-option');

    if (isYaKlassDnd && sourceEl.getAttribute('draggable') !== 'true') {
      // YaKlass uses jQuery UI mouse/pointer draggable + droppable
      await simulatePointerDrag(sourceEl, targetEl, opts);
      return;
    }

    // 1. HTML5 Drag-and-Drop sequence
    await simulateHtml5DragAndDrop(sourceEl, targetEl, opts.sourceId, opts);

    // 2. Pointer / jQuery UI drag sequence (skip only if HTML5 DnD already moved/populated target)
    if (!didDropZoneStateChange(beforeState, targetEl, sourceEl)) {
      await simulatePointerDrag(sourceEl, targetEl, opts);
    } else if (postDropSettleMs > 0) {
      await sleep(postDropSettleMs);
    }
  }

  async function applyDragAction(action, opts, dragMetaCache = null) {
    const sourceId = action && (action.sourceId ?? action.dragId ?? action.from);
    const targetId = action && (action.targetId ?? action.dropId ?? action.to);
    const labelId = sourceId && targetId ? `${sourceId}->${targetId}` : String(targetId || sourceId || 'drag_action');

    if (!sourceId || !targetId) {
      return {
        ok: false,
        fieldId: labelId,
        reason: 'Drag action requires both sourceId and targetId',
        elements: [],
        sourceId: sourceId ? String(sourceId) : '',
        targetId: targetId ? String(targetId) : '',
        sourceMeta: null,
        targetEl: null,
      };
    }

    const sourceIdStr = String(sourceId);
    const targetIdStr = String(targetId);
    let sourceEl = null;
    let targetEl = null;
    const sourceMeta = resolveDragSourceMeta(sourceIdStr, action, dragMetaCache);

    try {
      targetEl = findDropElement(targetIdStr);
      if (!targetEl) {
        return {
          ok: false,
          fieldId: labelId,
          reason: `Drop target "${targetIdStr}" not found`,
          elements: [],
          sourceId: sourceIdStr,
          targetId: targetIdStr,
          sourceMeta,
          targetEl: null,
        };
      }

      // Immediately BEFORE this drag, look up a FRESH source tile strictly inside `.answer-box`
      sourceEl = findFreshAnswerBoxSource(sourceIdStr, sourceMeta, targetEl);

      if (!sourceEl) {
        return {
          ok: false,
          fieldId: labelId,
          reason: `Fresh draggable source "${sourceIdStr}" not found in .answer-box`,
          elements: [targetEl],
          sourceId: sourceIdStr,
          targetId: targetIdStr,
          sourceMeta,
          targetEl,
        };
      }

      await simulateDragAndDrop(sourceEl, targetEl, {
        ...opts,
        sourceId: sourceIdStr,
        postDropSettleMs: opts.postDropSettleMs,
      });

      return {
        ok: true,
        fieldId: labelId,
        reason: '',
        elements: [targetEl],
        sourceId: sourceIdStr,
        targetId: targetIdStr,
        sourceMeta,
        targetEl,
      };
    } catch (err) {
      const elements = [];
      if (sourceEl) elements.push(sourceEl);
      if (targetEl) elements.push(targetEl);
      return {
        ok: false,
        fieldId: labelId,
        reason: err && err.message ? err.message : 'Drag-and-drop simulation failed',
        elements,
        sourceId: sourceIdStr,
        targetId: targetIdStr,
        sourceMeta,
        targetEl,
      };
    }
  }

  /**
   * Verify a YaKlass `.gxs-dnd-field` target has a non-empty child `<input type="hidden" name$="|dnd">`.
   * If still empty after all drags complete, retry this single drag ONCE with a fresh source lookup
   * from `.answer-box`, and only fall back to setting the hidden input directly if it remains empty.
   */
  async function verifyAndRecoverDndTarget(record, opts) {
    if (!record || !record.targetEl || !safeMatches(record.targetEl, '.gxs-dnd-field')) {
      return;
    }

    const hiddenInput = getDndHiddenInput(record.targetEl);
    if (!hiddenInput) {
      return;
    }

    if (isDndHiddenInputPopulated(hiddenInput)) {
      record.ok = true;
      record.reason = '';
      record.elements = [record.targetEl];
      return;
    }

    // Single retry with a fresh source lookup strictly inside `.answer-box`
    let retrySourceEl = null;
    try {
      retrySourceEl = findFreshAnswerBoxSource(record.sourceId, record.sourceMeta, record.targetEl);
      if (retrySourceEl) {
        await simulateDragAndDrop(retrySourceEl, record.targetEl, {
          ...opts,
          sourceId: record.sourceId,
          postDropSettleMs: opts.postDropSettleMs,
        });
      }
    } catch {
      // Proceed to re-check hidden input and fallback below
    }

    if (isDndHiddenInputPopulated(hiddenInput)) {
      record.ok = true;
      record.reason = '';
      record.elements = [record.targetEl];
      return;
    }

    // Fallback: set the hidden input value directly and dispatch input/change events
    const fallbackValue = resolveFallbackHiddenValue(record.sourceMeta, retrySourceEl, record.sourceId);
    if (fallbackValue) {
      setNativeInputValue(hiddenInput, fallbackValue);
      dispatchInputEvent(hiddenInput, 'insertReplacementText', fallbackValue);
      dispatchChangeEvent(hiddenInput);

      if (isDndHiddenInputPopulated(hiddenInput)) {
        record.ok = true;
        record.reason = '';
        record.elements = [record.targetEl];
        return;
      }
    }

    record.ok = false;
    record.reason = record.reason || `Drop target "${record.targetId}" hidden input remained empty after retry`;
    record.elements = [record.targetEl];
  }

  /**
   * Collect live sortable direct children of a container in current DOM order
   * (matching `extractor.js`'s `registerSortableList` child filtering).
   */
  function getSortableChildren(containerEl) {
    return Array.from(containerEl.children).filter(
      (ch) => ch.nodeType === Node.ELEMENT_NODE && !IGNORED_TAG_NAMES.has(ch.tagName) && !ch.hidden
    );
  }

  /**
   * Handler 6: Sortable Lists (`reorderActions`).
   * Reorders items step-by-step using `simulatePointerDrag` from each item's current
   * bounding rect to its target slot's bounding rect.
   */
  async function applyReorderAction(action, opts) {
    const containerFieldId =
      action && (action.containerFieldId ?? action.dropId ?? action.containerId ?? '');
    const orderedItemIds = action && Array.isArray(action.orderedItemIds) ? action.orderedItemIds : null;
    const labelId = String(containerFieldId || 'reorder_action');

    let containerEl = null;
    try {
      if (!orderedItemIds || orderedItemIds.length === 0) {
        return {
          ok: false,
          fieldId: labelId,
          reason: 'Reorder action requires a non-empty orderedItemIds array',
          element: containerFieldId ? findDropElement(containerFieldId) : null,
        };
      }

      containerEl = containerFieldId ? findDropElement(containerFieldId) : null;

      // Fallback: infer container from the first item's parentElement if containerFieldId wasn't directly matched
      if (!containerEl) {
        const firstItem = findDragElement(orderedItemIds[0]);
        if (firstItem && firstItem.parentElement) {
          containerEl = firstItem.parentElement;
        }
      }

      if (!containerEl) {
        return {
          ok: false,
          fieldId: labelId,
          reason: `Sortable container "${containerFieldId}" not found`,
          element: null,
        };
      }

      // Validate all requested items exist before mutating order
      const resolvedItems = [];
      for (const itemId of orderedItemIds) {
        const itemEl = findDragElement(itemId, containerEl);
        if (!itemEl) {
          return {
            ok: false,
            fieldId: labelId,
            reason: `Sortable item "${itemId}" not found inside "${labelId}"`,
            element: containerEl,
          };
        }
        resolvedItems.push({ itemId, el: itemEl });
      }

      await scrollIntoViewGently(containerEl, opts.stepDelayMs);

      for (let targetIdx = 0; targetIdx < resolvedItems.length; targetIdx++) {
        const { itemId, el: itemEl } = resolvedItems[targetIdx];
        const currentChildren = getSortableChildren(containerEl);
        const currentIdx = currentChildren.indexOf(itemEl);

        if (currentIdx === -1) {
          return {
            ok: false,
            fieldId: labelId,
            reason: `Sortable item "${itemId}" is no longer a direct child of "${labelId}"`,
            element: containerEl,
          };
        }

        if (currentIdx === targetIdx) {
          continue;
        }

        const slotEl = currentChildren[targetIdx];
        if (!slotEl || slotEl === itemEl) {
          continue;
        }

        // Determine list orientation (vertical vs horizontal) from first & last item rects
        const firstRect = getElementRect(currentChildren[0]);
        const lastRect = getElementRect(currentChildren[currentChildren.length - 1]);
        const isHorizontal =
          Math.abs(lastRect.left - firstRect.left) > Math.abs(lastRect.top - firstRect.top);

        // Prefer explicit `.ui-sortable-handle` if present inside the sortable item
        const dragHandle = itemEl.querySelector('.ui-sortable-handle') || itemEl;
        const slotRect = getElementRect(slotEl);
        const movingForward = currentIdx > targetIdx;

        // Aim past the midpoint of the target slot so sortable intersection triggers reliably
        let targetX = slotRect.left + slotRect.width / 2;
        let targetY = slotRect.top + slotRect.height / 2;
        if (isHorizontal) {
          targetX = movingForward
            ? slotRect.left + Math.min(slotRect.width * 0.25, 12)
            : slotRect.right - Math.min(slotRect.width * 0.25, 12);
        } else {
          targetY = movingForward
            ? slotRect.top + Math.min(slotRect.height * 0.25, 12)
            : slotRect.bottom - Math.min(slotRect.height * 0.25, 12);
        }

        await simulatePointerDrag(
          dragHandle,
          { x: targetX, y: targetY, targetEl: slotEl },
          opts
        );

        // If item uses HTML5 draggable and pointer drag didn't relocate it, also run HTML5 DnD
        const afterChildren = getSortableChildren(containerEl);
        if (afterChildren.indexOf(itemEl) === currentIdx && itemEl.getAttribute('draggable') === 'true') {
          await simulateHtml5DragAndDrop(itemEl, slotEl, itemId, opts);
        }

        await sleep(opts.stepDelayMs);
      }

      return {
        ok: true,
        fieldId: labelId,
        reason: '',
        element: containerEl,
      };
    } catch (err) {
      return {
        ok: false,
        fieldId: labelId,
        reason: err && err.message ? err.message : 'Sortable reorder failed',
        element: containerEl,
      };
    }
  }

  // ---------------------------------------------------------------------------
  // 6. Main Public Entrypoint
  // ---------------------------------------------------------------------------

  /**
   * Reliably populate all form fields, interactive widgets, drag-and-drop pairs,
   * and sortable lists returned by AI analysis.
   *
   * @param {{
   *   answers?: Array<{ fieldId: string, action?: string, value?: unknown, checked?: boolean, optionText?: string }>,
   *   dragActions?: Array<{ sourceId: string, targetId: string }>,
   *   reorderActions?: Array<{ containerFieldId: string, orderedItemIds: string[] }>
   * }} result
   * @param {{
   *   stepDelayMs?: number,
   *   dragSteps?: number,
   *   charDelayMs?: number,
   *   highlightDurationMs?: number
   * }} [options]
   * @returns {Promise<{
   *   filledCount: number,
   *   totalCount: number,
   *   failedFields: Array<{ fieldId: string, reason: string }>
   * }>}
   */
  async function applyAnswers(result, options = {}) {
    const safeOptions = options && typeof options === 'object' ? options : {};
    const opts = {
      stepDelayMs: Number.isFinite(safeOptions.stepDelayMs) ? safeOptions.stepDelayMs : DEFAULT_STEP_DELAY_MS,
      dragSteps: Number.isFinite(safeOptions.dragSteps) ? safeOptions.dragSteps : DEFAULT_DRAG_STEPS,
      postDropSettleMs: Number.isFinite(safeOptions.postDropSettleMs)
        ? safeOptions.postDropSettleMs
        : DEFAULT_POST_DROP_SETTLE_MS,
      charDelayMs: Number.isFinite(safeOptions.charDelayMs) ? safeOptions.charDelayMs : DEFAULT_CHAR_DELAY_MS,
      highlightDurationMs: Number.isFinite(safeOptions.highlightDurationMs)
        ? safeOptions.highlightDurationMs
        : DEFAULT_HIGHLIGHT_MS,
    };

    const answers = result && Array.isArray(result.answers) ? result.answers : [];
    const dragActions = result && Array.isArray(result.dragActions) ? result.dragActions : [];
    const reorderActions = result && Array.isArray(result.reorderActions) ? result.reorderActions : [];

    const totalCount = answers.length + dragActions.length + reorderActions.length;
    let filledCount = 0;
    const failedFields = [];

    // 1. Standard & rich fields (text, number, textarea, radio, checkbox, select, contenteditable, math, clickable)
    for (const answer of answers) {
      const outcome = await applySingleAnswer(answer, opts);
      if (outcome.ok) {
        filledCount++;
        if (outcome.element) {
          highlightElement(outcome.element, 'success', opts.highlightDurationMs);
        }
      } else {
        const failEntry = {
          fieldId: outcome.fieldId,
          reason: outcome.reason || 'Failed to populate field',
        };
        if (outcome.wantedAnswer !== undefined) failEntry.wantedAnswer = outcome.wantedAnswer;
        if (outcome.availableOptions !== undefined) failEntry.availableOptions = outcome.availableOptions;
        if (outcome.elementSummary !== undefined) failEntry.elementSummary = outcome.elementSummary;
        failedFields.push(failEntry);
        if (outcome.element) {
          highlightElement(outcome.element, 'error', opts.highlightDurationMs);
        }
      }
    }

    // 2. Drag-and-Drop / Matching actions (strictly sequential)
    const dragMetaCache = dragActions.length > 0 ? buildDragMetaCache(dragActions, safeOptions) : null;
    const executedDrags = [];
    for (const dragAction of dragActions) {
      const record = await applyDragAction(dragAction, opts, dragMetaCache);
      executedDrags.push(record);
    }

    // 2b. Verify every target `.gxs-dnd-field` has a non-empty child `<input type="hidden" name$="|dnd">`
    for (const record of executedDrags) {
      await verifyAndRecoverDndTarget(record, opts);
    }

    for (const record of executedDrags) {
      if (record.ok) {
        filledCount++;
        for (const el of record.elements) {
          highlightElement(el, 'success', opts.highlightDurationMs);
        }
      } else {
        failedFields.push({
          fieldId: record.fieldId,
          reason: record.reason || 'Failed to perform drag-and-drop',
        });
        for (const el of record.elements) {
          highlightElement(el, 'error', opts.highlightDurationMs);
        }
      }
    }

    // 3. Sortable List reorder actions
    for (const reorderAction of reorderActions) {
      const outcome = await applyReorderAction(reorderAction, opts);
      if (outcome.ok) {
        filledCount++;
        if (outcome.element) {
          highlightElement(outcome.element, 'success', opts.highlightDurationMs);
        }
      } else {
        failedFields.push({
          fieldId: outcome.fieldId,
          reason: outcome.reason || 'Failed to reorder sortable list',
        });
        if (outcome.element) {
          highlightElement(outcome.element, 'error', opts.highlightDurationMs);
        }
      }
    }

    return {
      filledCount,
      totalCount,
      failedFields,
    };
  }

  // ---------------------------------------------------------------------------
  // Export public API
  // ---------------------------------------------------------------------------

  const api = {
    version: VERSION,
    applyAnswers,
    highlightElement,
    simulatePointerClick,
    simulatePointerDrag,
    simulateDragAndDrop,
    // Backward-compatible alias for scaffolded content.js
    applyValues: applyAnswers,
  };

  window.__YK_QA__ = window.__YK_QA__ || {};
  window.__YK_QA__.filler = api;
  window.YaKlassFiller = api;
})();
