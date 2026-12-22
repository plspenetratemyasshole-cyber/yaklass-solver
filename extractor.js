/**
 * YaKlass QA Assistant — DOM & Media Extractor (Content Script 1/3)
 *
 * Loaded first on `https://*.yaklass.ru/*` before `filler.js` and `content.js`.
 * Exposes public API on `window.__YK_QA__.extractor` (and aliases `window.YaKlassExtractor`).
 */
(() => {
  'use strict';

  const VERSION = '0.3.0';
  const MAX_MEDIA_DIMENSION = 1280;
  const SVG_MAX_SCALE = 2;
  const MIN_IMG_DIMENSION = 20;
  const MIN_VECTOR_DIMENSION = 24;
  const MAX_SVG_STYLE_NODES = 2000;
  const IMG_LOAD_TIMEOUT_MS = 4000;
  const MATHJAX_POLL_INTERVAL_MS = 150;
  const MATHJAX_WAIT_TIMEOUT_MS = 4000;

  /**
   * Configurable priority list of selectors for locating the active task container
   * on yaklass.ru (with generic fallbacks).
   */
  const CONTAINER_SELECTORS = [
    '#taskhtml',
    '.taskhtmlwrapper',
    '.taskbody',
    'form.taskForm',
    '.exercise-content',
    '.exercise-content-block',
    '.exercise',
    '[id*="task"]',
  ];

  /**
   * Selectors for page chrome and extension UI that must always be ignored.
   */
  const IGNORED_ELEMENT_SELECTORS = [
    'nav',
    'header',
    'footer',
    'aside',
    '.task-buttons',
    '.exercise-content-header',
    '.dnd-helpers',
    '#yk-qa-root',
    '.yk-qa-root',
    '.yk-qa-widget',
    '.yk-qa-overlay',
    '[data-yk-qa-widget]',
    '[data-yk-qa-ignore]',
  ];

  const IGNORED_TAG_NAMES = new Set([
    'STYLE',
    'NOSCRIPT',
    'TEMPLATE',
    'META',
    'LINK',
    'HEAD',
    'TITLE',
    'IFRAME',
    'OBJECT',
    'EMBED',
    'AUDIO',
    'VIDEO',
  ]);

  const BLOCK_TAG_NAMES = new Set([
    'ADDRESS',
    'ARTICLE',
    'ASIDE',
    'BLOCKQUOTE',
    'DD',
    'DETAILS',
    'DIALOG',
    'DIV',
    'DL',
    'DT',
    'FIELDSET',
    'FIGCAPTION',
    'FIGURE',
    'FOOTER',
    'FORM',
    'H1',
    'H2',
    'H3',
    'H4',
    'H5',
    'H6',
    'HEADER',
    'HR',
    'LI',
    'MAIN',
    'NAV',
    'OL',
    'P',
    'PRE',
    'SECTION',
    'SUMMARY',
    'TABLE',
    'TR',
    'UL',
  ]);

  const SVG_STYLE_PROPS = [
    'fill',
    'fill-opacity',
    'fill-rule',
    'stroke',
    'stroke-opacity',
    'stroke-width',
    'stroke-dasharray',
    'stroke-dashoffset',
    'stroke-linecap',
    'stroke-linejoin',
    'stroke-miterlimit',
    'opacity',
    'color',
    'font-family',
    'font-size',
    'font-weight',
    'font-style',
    'text-anchor',
    'dominant-baseline',
    'visibility',
    'display',
    'clip-rule',
    'vector-effect',
    'paint-order',
  ];

  const UNIT_AFTER_REGEX =
    /^\s*(°C|°F|°|%|см²|см³|м²|м³|мм²|мм³|дм²|дм³|км²|км\/ч|м\/с²|м\/с|кВт·ч|кВт|МВт|кДж|МДж|кПа|МПа|гПа|кг|мг|км|см|мм|дм|мл|л|м|г|т|с|мин|ч|сут|Н|Па|Дж|Вт|А|В|Ом|Кл|Гц|моль|руб\.?|коп\.?|ед\.?|шт\.?)(?=[\s.,;:!?)]|$)/u;

  const UNIT_BEFORE_REGEX =
    /([№$€£₽])\s*$/u;

  const INTERACTIVE_QUERY = [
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
  ].join(', ');

  const CUSTOM_DROPDOWN_WRAPPER_SELECTOR =
    '.ykl-select, .gxs-select, .custom-select, [data-custom-select]';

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

  // ---------------------------------------------------------------------------
  // Utility helpers
  // ---------------------------------------------------------------------------

  function cssEscape(value) {
    if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
      return CSS.escape(String(value));
    }
    return String(value).replace(/([^\w-])/g, '\\$1');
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

  function isIgnoredElement(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) {
      return false;
    }
    if (IGNORED_TAG_NAMES.has(el.tagName)) {
      return true;
    }
    for (const sel of IGNORED_ELEMENT_SELECTORS) {
      if (safeMatches(el, sel)) {
        return true;
      }
    }
    return false;
  }

  function isInsideIgnoredChrome(el, stopAt) {
    let cur = el;
    while (cur && cur !== stopAt && cur.nodeType === Node.ELEMENT_NODE) {
      if (isIgnoredElement(cur)) {
        return true;
      }
      cur = cur.parentElement;
    }
    return false;
  }

  const MATHJAX_INPUT_SELECTOR = [
    'input.MathJax_Input:not([type="hidden"])',
    'input.gxst-formula-textbox:not([type="hidden"])',
    'textarea.MathJax_Input',
    'textarea.gxst-formula-textbox',
    '.MathJax input:not([type="hidden"]):not([type="submit"]):not([type="button"]):not([type="reset"]):not([type="image"])',
    '.MathJax textarea',
    '.MathJax_SVG input:not([type="hidden"]):not([type="submit"]):not([type="button"]):not([type="reset"]):not([type="image"])',
    '.MathJax_SVG textarea',
    '.MathJax_Display input:not([type="hidden"]):not([type="submit"]):not([type="button"]):not([type="reset"]):not([type="image"])',
    '.MathJax_Display textarea',
    '.gxst-formula-box-wrap input:not([type="hidden"]):not([type="submit"]):not([type="button"]):not([type="reset"]):not([type="image"])',
    '.gxst-formula-box-wrap textarea',
  ].join(', ');

  const MATHJAX_SELECT_SELECTOR = [
    'select.MathJax_Input',
    'select.gxst-formula-select',
    '.MathJax select',
    '.MathJax_SVG select',
    '.MathJax_Display select',
    '.MathJax_SVG_Display select',
    '.gxst-formula-box-wrap select',
  ].join(', ');

  const MATHJAX_CONTROL_SELECTOR = `${MATHJAX_INPUT_SELECTOR}, ${MATHJAX_SELECT_SELECTOR}`;

  function isMathJaxFormulaSelect(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) return false;
    if (el.tagName !== 'SELECT') return false;
    if (safeMatches(el, '.MathJax_Input, .gxst-formula-select')) {
      return true;
    }
    return Boolean(
      safeClosest(
        el,
        '.MathJax, .MathJax_SVG, .MathJax_Display, .MathJax_SVG_Display, .gxst-formula-box-wrap'
      )
    );
  }

  function isMathJaxFormulaInput(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) return false;
    if (el.tagName !== 'INPUT' && el.tagName !== 'TEXTAREA') return false;
    if (el.tagName === 'INPUT') {
      const type = (el.getAttribute('type') || 'text').toLowerCase();
      if (
        type === 'hidden' ||
        type === 'submit' ||
        type === 'button' ||
        type === 'reset' ||
        type === 'image'
      ) {
        return false;
      }
    }
    if (safeMatches(el, '.MathJax_Input, .gxst-formula-textbox')) {
      return true;
    }
    return Boolean(
      safeClosest(
        el,
        '.MathJax, .MathJax_SVG, .MathJax_Display, .MathJax_SVG_Display, .gxst-formula-box-wrap'
      )
    );
  }

  function isMathJaxFormulaControl(el) {
    return isMathJaxFormulaInput(el) || isMathJaxFormulaSelect(el);
  }

  function hasActiveLayout() {
    const ref = document.body || document.documentElement;
    if (!ref || typeof ref.getBoundingClientRect !== 'function') return false;
    const rect = ref.getBoundingClientRect();
    return Boolean(rect && (rect.width > 0 || rect.height > 0));
  }

  /**
   * Checks whether `el` itself is visible based on its own `display`, `visibility`,
   * `hidden`, and `getBoundingClientRect()` (width > 0 && height > 0 when layout is active).
   * Deliberately does NOT reject a MathJax formula input because a MathJax ancestor has
   * `height: 0px`, `clip: rect(...)`, or `aria-hidden="true"`.
   */
  function isElementVisible(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) {
      return false;
    }
    if (el.hidden) {
      return false;
    }
    const inlineStyle = el.style;
    if (inlineStyle && (inlineStyle.display === 'none' || inlineStyle.visibility === 'hidden')) {
      return false;
    }
    const cs = safeGetComputedStyle(el);
    if (cs && (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse')) {
      return false;
    }

    const isMathControl = isMathJaxFormulaControl(el);
    if (!isMathControl && el.getAttribute('aria-hidden') === 'true') {
      return false;
    }

    if (typeof el.getBoundingClientRect === 'function' && hasActiveLayout()) {
      const rect = el.getBoundingClientRect();
      if (rect && !(rect.width > 0 && rect.height > 0)) {
        return false;
      }
    }
    return true;
  }

  function isActiveMathJaxFormulaInput(el) {
    if (!isMathJaxFormulaInput(el)) return false;
    if (el.disabled === true) return false;
    return isElementVisible(el);
  }

  function isActiveMathJaxFormulaSelect(el) {
    if (!isMathJaxFormulaSelect(el)) return false;
    if (el.disabled === true) return false;
    return isElementVisible(el);
  }

  /**
   * Returns true if an element is explicitly hidden via attributes or inline/computed CSS.
   * Never hides a MathJax formula input/select or a container wrapping one solely because of
   * `aria-hidden="true"`, ancestor `height: 0px`, or `clip: rect(...)`.
   */
  function isExplicitlyHidden(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) {
      return false;
    }
    if (isMathJaxFormulaControl(el)) {
      return !isElementVisible(el);
    }
    if (el.hidden) {
      return true;
    }
    const inlineStyle = el.style;
    if (inlineStyle) {
      if (inlineStyle.display === 'none' || inlineStyle.visibility === 'hidden') {
        return true;
      }
    }
    const cs = safeGetComputedStyle(el);
    if (cs) {
      if (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse') {
        return true;
      }
    }
    if (el.getAttribute('aria-hidden') === 'true') {
      // Do not hide a MathJax container/wrapper that holds active formula inputs or selects
      if (typeof el.querySelector === 'function' && el.querySelector(MATHJAX_CONTROL_SELECTOR)) {
        return false;
      }
      return true;
    }
    return false;
  }

  function isElementVisibleForCandidate(el) {
    let cur = el;
    while (cur && cur.nodeType === Node.ELEMENT_NODE) {
      if (cur.hidden) return false;
      const cs = safeGetComputedStyle(cur);
      if (cs && (cs.display === 'none' || cs.visibility === 'hidden')) {
        return false;
      }
      cur = cur.parentElement;
    }
    return true;
  }

  function normalizeInlineText(str) {
    return String(str || '')
      .replace(/[\u00A0\u202F\u2007]/g, ' ')
      .replace(/[\u200B-\u200D\uFEFF]/g, '')
      .replace(/[ \t\r\n]+/g, ' ');
  }

  function normalizeBlockText(raw) {
    const cleaned = String(raw || '')
      .replace(/[\u00A0\u202F\u2007]/g, ' ')
      .replace(/[\u200B-\u200D\uFEFF]/g, '')
      .replace(/\r\n?/g, '\n');

    const lines = cleaned.split('\n').map((line) => line.replace(/[ \t]+/g, ' ').trim());
    const out = [];
    let blankRun = 0;
    for (const line of lines) {
      if (line === '') {
        if (out.length > 0 && blankRun === 0) {
          out.push('');
          blankRun++;
        }
      } else {
        out.push(line);
        blankRun = 0;
      }
    }
    while (out.length > 0 && out[out.length - 1] === '') {
      out.pop();
    }
    return out.join('\n');
  }

  function clearMarkers(root = document) {
    if (!root || typeof root.querySelectorAll !== 'function') {
      return;
    }
    const attrs = [
      'data-qa-field-id',
      'data-qa-select-wrapper',
      'data-qa-select-id',
      'data-qa-drag-id',
      'data-qa-drop-id',
      'data-qa-media-id',
    ];
    for (const attr of attrs) {
      const nodes = root.querySelectorAll(`[${attr}]`);
      for (const node of nodes) {
        node.removeAttribute(attr);
      }
    }
  }

  function getNormalizedTextNodeValue(textNode) {
    if (!textNode || textNode.nodeType !== Node.TEXT_NODE) return '';
    const norm = window.__YK_QA__ && window.__YK_QA__.normalizer;
    if (norm && typeof norm.getNormalizedTextForNode === 'function') {
      try {
        const decoded = norm.getNormalizedTextForNode(textNode);
        if (typeof decoded === 'string') return decoded;
      } catch {
        // Fall back to raw nodeValue
      }
    }
    return textNode.nodeValue || '';
  }

  // ---------------------------------------------------------------------------
  // 1. Container Discovery
  // ---------------------------------------------------------------------------

  function scoreContainerCandidate(el) {
    if (!el || !isElementVisibleForCandidate(el)) {
      return -1;
    }
    if (isInsideIgnoredChrome(el, document.body)) {
      return -1;
    }
    const textLen = normalizeInlineText(el.textContent || '').trim().length;
    const interactiveCount = el.querySelectorAll(INTERACTIVE_QUERY).length;
    const pendingFormulaCount =
      el.querySelectorAll('.gxst-formula-box-wrap').length +
      Array.from(el.querySelectorAll('script[type]')).filter((sc) => {
        const t = (sc.getAttribute('type') || '').toLowerCase();
        return t.startsWith('math/mml') && (sc.textContent || '').includes('ykl-input');
      }).length;
    const mediaCount = el.querySelectorAll('img, svg, canvas').length;
    if (textLen === 0 && interactiveCount === 0 && pendingFormulaCount === 0 && mediaCount === 0) {
      return 0;
    }
    return (interactiveCount + pendingFormulaCount) * 100 + Math.min(textLen, 5000) + mediaCount * 15;
  }

  /**
   * If the matched element is `#taskhtml` / `.taskhtmlwrapper`, check whether its
   * enclosing `form.taskForm` or `.exercise-content` contains sibling interactive
   * widgets (such as a detached `.answer-box`). If so, promote to that wrapper.
   */
  function maybePromoteTaskContainer(el) {
    if (!el) return el;
    if (safeMatches(el, '#taskhtml, .taskhtmlwrapper')) {
      const parentForm = safeClosest(el, 'form.taskForm, .exercise-content');
      if (parentForm && parentForm !== el) {
        const answerBoxes = parentForm.querySelectorAll('.answer-box');
        for (const box of answerBoxes) {
          if (!el.contains(box)) {
            return parentForm;
          }
        }
      }
    }
    return el;
  }

  function findTaskContainer(customSelectors) {
    const selectors =
      Array.isArray(customSelectors) && customSelectors.length > 0
        ? customSelectors
        : CONTAINER_SELECTORS;

    for (const selector of selectors) {
      let matches;
      try {
        matches = Array.from(document.querySelectorAll(selector));
      } catch {
        continue;
      }
      if (matches.length === 0) continue;

      let bestEl = null;
      let bestScore = -1;
      for (const candidate of matches) {
        const score = scoreContainerCandidate(candidate);
        if (score > bestScore) {
          bestScore = score;
          bestEl = candidate;
        }
      }
      if (bestEl && bestScore > 0) {
        return maybePromoteTaskContainer(bestEl);
      }
    }

    // Fallback 1: <main> or [role="main"]
    const mainCandidates = Array.from(document.querySelectorAll('main, [role="main"]'));
    let bestMain = null;
    let bestMainScore = -1;
    for (const candidate of mainCandidates) {
      const score = scoreContainerCandidate(candidate);
      if (score > bestMainScore) {
        bestMainScore = score;
        bestMain = candidate;
      }
    }
    if (bestMain && bestMainScore > 0) {
      return bestMain;
    }

    // Fallback 2: Largest <form> container
    const forms = Array.from(document.querySelectorAll('form'));
    let bestForm = null;
    let bestFormScore = -1;
    for (const form of forms) {
      const score = scoreContainerCandidate(form);
      if (score > bestFormScore) {
        bestFormScore = score;
        bestForm = form;
      }
    }
    if (bestForm && bestFormScore > 0) {
      return bestForm;
    }

    return null;
  }

  function extractPageTitle(container) {
    const docTitle = normalizeInlineText(document.title || '').trim();
    const headingEl =
      document.getElementById('itemtitle') ||
      (container && container.querySelector('h1, h2')) ||
      document.querySelector('main h1, .exercise-header h1, h1');
    const headingText = headingEl ? normalizeInlineText(headingEl.textContent || '').trim() : '';

    if (headingText && docTitle && !docTitle.toLowerCase().includes(headingText.toLowerCase())) {
      return `${headingText} — ${docTitle}`;
    }
    return docTitle || headingText || '';
  }

  // ---------------------------------------------------------------------------
  // 2. Math & Formula Serialization Helpers
  // ---------------------------------------------------------------------------

  function findTexAnnotation(root) {
    if (!root || typeof root.querySelector !== 'function') {
      return null;
    }
    const annotations = root.querySelectorAll('annotation');
    for (const ann of annotations) {
      const enc = (ann.getAttribute('encoding') || '').toLowerCase();
      if (enc.includes('tex') || enc.includes('latex')) {
        const tex = (ann.textContent || '').trim();
        if (tex) return tex;
      }
    }
    return null;
  }

  const MATHML_BINARY_OPS = new Set([
    '=',
    '≠',
    '<',
    '>',
    '≤',
    '≥',
    '≈',
    '≡',
    '+',
    '-',
    '±',
    '∓',
    '*',
    '×',
    '÷',
    '/',
    '∈',
    '∉',
    '⊂',
    '⊃',
    '⊆',
    '⊇',
    '∪',
    '∩',
    '→',
    '⇒',
    '⇔',
    '↔',
    '∥',
    '⊥',
    '∧',
    '∨',
  ]);

  const MATHML_OPEN_OPS = new Set(['(', '[', '{', '⟨', '∠', '△', '¬', '∣']);
  const MATHML_CLOSE_OPS = new Set([')', ']', '}', '⟩', '!', '°', '∘', '%', '′', '″']);
  const MATHML_PUNCT_OPS = new Set([',', ';', ':']);
  const MATHML_SIGN_OPS = new Set(['+', '-', '±', '∓']);

  function getMathMLInputId(node) {
    if (!node || node.nodeType !== Node.ELEMENT_NODE) return null;
    const cls = (node.getAttribute('class') || '').trim();
    if (/\bykl-input\b|\bMathJax_Input\b|\bgxst-formula-textbox\b/i.test(cls)) {
      const idVal =
        (node.getAttribute('data-id') || '').trim() ||
        (node.getAttribute('id') || '').trim() ||
        (node.getAttribute('data-name') || '').trim() ||
        (node.getAttribute('name') || '').trim();
      if (idVal) return idVal;
    }
    const tag = (node.localName || node.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select') {
      const type = tag === 'input' ? (node.getAttribute('type') || 'text').toLowerCase() : tag;
      if (type !== 'hidden') {
        const idVal =
          (node.getAttribute('id') || '').trim() ||
          (node.getAttribute('data-id') || '').trim() ||
          (node.getAttribute('name') || '').trim() ||
          (node.getAttribute('data-name') || '').trim();
        if (idVal) return idVal;
      }
    }
    return null;
  }

  function mathMLContainsInput(node) {
    if (!node || node.nodeType !== Node.ELEMENT_NODE) return false;
    if (getMathMLInputId(node)) return true;
    if (typeof node.querySelector === 'function') {
      try {
        if (
          node.querySelector(
            '.ykl-input, .MathJax_Input, .gxst-formula-textbox, .gxst-formula-select, input:not([type="hidden"]), textarea, select'
          )
        ) {
          return true;
        }
      } catch {
        // Ignore selector errors on XML documents
      }
    }
    for (const ch of node.children || []) {
      if (mathMLContainsInput(ch)) return true;
    }
    return false;
  }

  function parseMathMLString(mmlText) {
    const raw = String(mmlText || '').trim();
    if (!raw || typeof DOMParser !== 'function') return null;

    const parser = new DOMParser();

    // 1. Strict XML parse
    try {
      const xmlDoc = parser.parseFromString(raw, 'application/xml');
      const parseErr = xmlDoc && xmlDoc.querySelector('parsererror');
      if (xmlDoc && !parseErr) {
        const docEl = xmlDoc.documentElement;
        if (docEl && (docEl.localName || docEl.tagName || '').toLowerCase() === 'math') {
          return docEl;
        }
        const mathEl = xmlDoc.querySelector('math');
        if (mathEl) return mathEl;
        if (docEl) return docEl;
      }
    } catch {
      // Fall back to text/html below
    }

    // 2. HTML fallback (handles named HTML entities like &nbsp;, &middot;, &angle;, &deg;)
    try {
      const htmlDoc = parser.parseFromString(raw, 'text/html');
      if (htmlDoc) {
        const mathEl = htmlDoc.querySelector('math');
        if (mathEl) return mathEl;
        if (htmlDoc.body && htmlDoc.body.firstElementChild) {
          return htmlDoc.body.firstElementChild;
        }
      }
    } catch {
      // Ignore parse errors
    }

    return null;
  }

  function normalizeMathMLOperator(opText) {
    const cleaned = normalizeInlineText(opText || '').trim();
    if (!cleaned) return '';
    if (cleaned === '⋅' || cleaned === '·' || cleaned === '∗') {
      return '*';
    }
    if (cleaned === '−') {
      return '-';
    }
    return cleaned;
  }

  function startsWithMtextChild(node) {
    if (!node || node.nodeType !== Node.ELEMENT_NODE) return false;
    const tag = (node.localName || node.tagName || '').toLowerCase();
    if (tag === 'mtext') return true;
    if ((tag === 'msup' || tag === 'msub' || tag === 'msubsup') && node.children && node.children[0]) {
      return startsWithMtextChild(node.children[0]);
    }
    return false;
  }

  function serializeMathMLChildren(elemChildren, collectedInputIds) {
    const tokens = [];
    for (const child of elemChildren) {
      const tag = (child.localName || child.tagName || '').toLowerCase();
      if (tag === 'mphantom') continue;
      if (tag === 'mspace') {
        tokens.push({ tag: 'mspace', text: ' ', isTextUnit: false, isInput: false });
        continue;
      }
      const text = serializeMathMLNode(child, collectedInputIds);
      if (!text) continue;
      tokens.push({
        tag,
        text,
        isTextUnit: startsWithMtextChild(child),
        isInput: Boolean(getMathMLInputId(child)),
      });
    }

    if (tokens.length === 0) return '';

    let out = '';
    let prevToken = null;
    let prevWasUnaryOrOpen = false;

    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      if (tok.tag === 'mspace') {
        if (out && !out.endsWith(' ')) out += ' ';
        prevToken = tok;
        prevWasUnaryOrOpen = true;
        continue;
      }

      if (tok.tag === 'mo') {
        const op = tok.text;
        const isUnarySign =
          MATHML_SIGN_OPS.has(op) &&
          (!prevToken ||
            prevToken.tag === 'mspace' ||
            (prevToken.tag === 'mo' && !MATHML_CLOSE_OPS.has(prevToken.text)));

        if (isUnarySign) {
          if (out && !out.endsWith(' ') && !MATHML_OPEN_OPS.has(out[out.length - 1])) {
            out += ' ';
          }
          out += op;
          prevToken = tok;
          prevWasUnaryOrOpen = true;
          continue;
        }

        if (MATHML_PUNCT_OPS.has(op)) {
          out = out.replace(/[ \t]+$/, '');
          out += `${op} `;
          prevToken = tok;
          prevWasUnaryOrOpen = true;
          continue;
        }

        if (MATHML_OPEN_OPS.has(op)) {
          if (
            out &&
            !out.endsWith(' ') &&
            (op === '∠' || op === '△' || op === '¬') &&
            !MATHML_OPEN_OPS.has(out[out.length - 1])
          ) {
            out += ' ';
          }
          out += op;
          prevToken = tok;
          prevWasUnaryOrOpen = true;
          continue;
        }

        if (MATHML_CLOSE_OPS.has(op)) {
          out = out.replace(/[ \t]+$/, '');
          out += op;
          prevToken = tok;
          prevWasUnaryOrOpen = false;
          continue;
        }

        if (MATHML_BINARY_OPS.has(op)) {
          if (out && !out.endsWith(' ')) out += ' ';
          out += `${op} `;
          prevToken = tok;
          prevWasUnaryOrOpen = true;
          continue;
        }

        out += op;
        prevToken = tok;
        prevWasUnaryOrOpen = false;
        continue;
      }

      // Non-<mo> token
      if (out && !out.endsWith(' ') && !prevWasUnaryOrOpen) {
        const needsLeadingSpace =
          (tok.isTextUnit && !/^[,.;:!?°%)\]}]/.test(tok.text)) ||
          (prevToken && prevToken.isTextUnit && !/^[,.;:!?°%)\]}]/.test(tok.text)) ||
          (tok.isInput && prevToken && prevToken.isInput);
        if (needsLeadingSpace) {
          out += ' ';
        }
      }

      out += tok.text;
      prevToken = tok;
      prevWasUnaryOrOpen = false;
    }

    return out.replace(/[ \t]{2,}/g, ' ').trim();
  }

  function serializeMathMLNode(node, collectedInputIds = null) {
    if (!node) return '';
    if (node.nodeType === Node.TEXT_NODE) {
      return normalizeInlineText(node.nodeValue || '').trim();
    }
    if (node.nodeType !== Node.ELEMENT_NODE) {
      return '';
    }

    const inputId = getMathMLInputId(node);
    if (inputId) {
      if (Array.isArray(collectedInputIds) && !collectedInputIds.includes(inputId)) {
        collectedInputIds.push(inputId);
      }
      return `[INPUT:${inputId}]`;
    }

    const tag = node.localName ? node.localName.toLowerCase() : node.tagName.toLowerCase();
    if (tag === 'annotation' || tag === 'mphantom') {
      return '';
    }
    if (tag === 'annotation-xml') {
      const innerInput =
        typeof node.querySelector === 'function'
          ? node.querySelector('input:not([type="hidden"]), textarea, .ykl-input')
          : null;
      if (innerInput) {
        const innerId = getMathMLInputId(innerInput);
        if (innerId) {
          if (Array.isArray(collectedInputIds) && !collectedInputIds.includes(innerId)) {
            collectedInputIds.push(innerId);
          }
          return `[INPUT:${innerId}]`;
        }
      }
      return '';
    }

    const elemChildren = Array.from(node.children || []);

    switch (tag) {
      case 'math': {
        if (!mathMLContainsInput(node)) {
          const tex = findTexAnnotation(node);
          if (tex) return tex;
        }
        return serializeMathMLChildren(elemChildren, collectedInputIds);
      }
      case 'semantics': {
        const hasInput = mathMLContainsInput(node);
        if (!hasInput) {
          const tex = findTexAnnotation(node);
          if (tex) return tex;
        }
        const primaryChild = elemChildren.find((ch) => {
          const chTag = (ch.localName || ch.tagName || '').toLowerCase();
          return chTag !== 'annotation' && chTag !== 'annotation-xml';
        });
        const primaryText = primaryChild ? serializeMathMLNode(primaryChild, collectedInputIds) : '';
        if (primaryText) {
          return primaryText;
        }
        // Fallback: check annotation-xml for embedded inputs
        for (const ch of elemChildren) {
          const chTag = (ch.localName || ch.tagName || '').toLowerCase();
          if (chTag === 'annotation-xml') {
            const annOut = serializeMathMLNode(ch, collectedInputIds);
            if (annOut) return annOut;
          }
        }
        return '';
      }
      case 'mfrac': {
        const num = serializeMathMLNode(elemChildren[0], collectedInputIds);
        const den = serializeMathMLNode(elemChildren[1], collectedInputIds);
        return `(${num})/(${den})`;
      }
      case 'msup': {
        const base = serializeMathMLNode(elemChildren[0], collectedInputIds);
        const exp = serializeMathMLNode(elemChildren[1], collectedInputIds);
        if (exp === '°' || exp === '∘') {
          return `${base}°`;
        }
        return `${base}^(${exp})`;
      }
      case 'msub': {
        const base = serializeMathMLNode(elemChildren[0], collectedInputIds);
        const sub = serializeMathMLNode(elemChildren[1], collectedInputIds);
        return `${base}_${sub}`;
      }
      case 'msubsup': {
        const base = serializeMathMLNode(elemChildren[0], collectedInputIds);
        const sub = serializeMathMLNode(elemChildren[1], collectedInputIds);
        const sup = serializeMathMLNode(elemChildren[2], collectedInputIds);
        return `${base}_${sub}^(${sup})`;
      }
      case 'msqrt': {
        const inner = serializeMathMLChildren(elemChildren, collectedInputIds);
        return `sqrt(${inner})`;
      }
      case 'mroot': {
        const base = serializeMathMLNode(elemChildren[0], collectedInputIds);
        const idx = serializeMathMLNode(elemChildren[1], collectedInputIds);
        return `root(${idx}, ${base})`;
      }
      case 'mover': {
        const base = serializeMathMLNode(elemChildren[0], collectedInputIds);
        const over = serializeMathMLNode(elemChildren[1], collectedInputIds);
        return over === '¯' || over === '―' || over === '‾' || over === '_'
          ? `overline(${base})`
          : over === '→' || over === '⃗'
            ? `vec(${base})`
            : `${base}`;
      }
      case 'munder': {
        const base = serializeMathMLNode(elemChildren[0], collectedInputIds);
        const under = serializeMathMLNode(elemChildren[1], collectedInputIds);
        return `${base}_${under}`;
      }
      case 'munderover': {
        const base = serializeMathMLNode(elemChildren[0], collectedInputIds);
        const under = serializeMathMLNode(elemChildren[1], collectedInputIds);
        const over = serializeMathMLNode(elemChildren[2], collectedInputIds);
        return `${base}_${under}^(${over})`;
      }
      case 'mfenced': {
        const open = node.getAttribute('open') ?? '(';
        const close = node.getAttribute('close') ?? ')';
        const sep = node.getAttribute('separators') ?? ',';
        return `${open}${elemChildren
          .map((ch) => serializeMathMLNode(ch, collectedInputIds))
          .join(sep)}${close}`;
      }
      case 'mtable': {
        const rows = elemChildren
          .map((ch) => serializeMathMLNode(ch, collectedInputIds))
          .filter(Boolean);
        return rows.join(' ; ');
      }
      case 'mtr':
      case 'mlabeledtr': {
        const cells = elemChildren.map((ch) => serializeMathMLNode(ch, collectedInputIds));
        return cells.join(' | ');
      }
      case 'mtd': {
        return serializeMathMLChildren(elemChildren, collectedInputIds);
      }
      case 'mspace':
        return ' ';
      case 'mo':
        return normalizeMathMLOperator(node.textContent || '');
      case 'mn':
      case 'mi':
      case 'mtext':
      case 'ms':
        return normalizeInlineText(node.textContent || '').trim();
      case 'mrow':
      case 'mstyle':
      case 'mpadded':
      case 'menclose':
      case 'merror':
      default: {
        if (elemChildren.length === 0) {
          return normalizeInlineText(node.textContent || '').trim();
        }
        return serializeMathMLChildren(elemChildren, collectedInputIds);
      }
    }
  }

  function serializeMathMLString(mmlText) {
    const parsedRoot = parseMathMLString(mmlText);
    const inputIds = [];
    if (!parsedRoot) {
      return { text: '', inputIds };
    }
    const text = serializeMathMLNode(parsedRoot, inputIds);
    return { text, inputIds };
  }

  function isMathMLScript(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE || el.tagName !== 'SCRIPT') {
      return false;
    }
    const type = (el.getAttribute('type') || '').toLowerCase();
    return type.startsWith('math/mml');
  }

  function extractExpectedMathJaxInputIds(root) {
    const expectedIds = [];
    let hasFormulaBoxWrap = false;
    let hasMmlInputScript = false;

    if (!root || typeof root.querySelectorAll !== 'function') {
      return { expectedIds, hasFormulaBoxWrap, hasMmlInputScript };
    }

    hasFormulaBoxWrap = Boolean(root.querySelector('.gxst-formula-box-wrap'));

    const scripts = root.querySelectorAll('script[type]');
    for (const sc of scripts) {
      if (!isMathMLScript(sc)) continue;
      const raw = sc.textContent || '';
      if (!raw.includes('ykl-input')) continue;
      hasMmlInputScript = true;

      const { inputIds } = serializeMathMLString(raw);
      for (const id of inputIds) {
        if (id && !expectedIds.includes(id)) {
          expectedIds.push(id);
        }
      }

      // Regex fallback in case any ykl-input element wasn't captured via DOMParser
      const tagRegex = /<[^>]*\bykl-input\b[^>]*>/gi;
      let tagMatch;
      while ((tagMatch = tagRegex.exec(raw)) !== null) {
        const tagStr = tagMatch[0];
        const dataIdMatch = /\bdata-id\s*=\s*["']([^"']+)["']/i.exec(tagStr);
        const dataNameMatch = /\bdata-name\s*=\s*["']([^"']+)["']/i.exec(tagStr);
        const idVal = ((dataIdMatch && dataIdMatch[1]) || (dataNameMatch && dataNameMatch[1]) || '').trim();
        if (idVal && !expectedIds.includes(idVal)) {
          expectedIds.push(idVal);
        }
      }
    }

    return { expectedIds, hasFormulaBoxWrap, hasMmlInputScript };
  }

  function findMathJaxInputInRoot(root, expectedId) {
    if (!root || !expectedId) return null;
    const idStr = String(expectedId).trim();
    if (!idStr) return null;
    const escaped = cssEscape(idStr);

    const directSelectors = [
      `input#${escaped}`,
      `textarea#${escaped}`,
      `select#${escaped}`,
      `input[name="${escaped}"]`,
      `textarea[name="${escaped}"]`,
      `select[name="${escaped}"]`,
      `input[data-id="${escaped}"]`,
      `select[data-id="${escaped}"]`,
    ];
    if (!idStr.includes('|')) {
      const escapedTb = cssEscape(`${idStr}|tb`);
      directSelectors.push(`input[name="${escapedTb}"]`);
      const escapedDd = cssEscape(`${idStr}|dd`);
      directSelectors.push(`select[name="${escapedDd}"]`);
    } else {
      const baseId = idStr.split('|')[0];
      if (baseId) {
        directSelectors.push(
          `input#${cssEscape(baseId)}`,
          `textarea#${cssEscape(baseId)}`,
          `select#${cssEscape(baseId)}`
        );
      }
    }

    for (const sel of directSelectors) {
      try {
        const found = root.querySelector(sel);
        if (found && isMathJaxFormulaControl(found)) {
          return found;
        }
      } catch {
        // Ignore selector errors
      }
    }

    // Fallback: document.getElementById constrained to root
    const byId = document.getElementById(idStr);
    if (byId && root.contains(byId) && isMathJaxFormulaControl(byId)) {
      return byId;
    }

    // Fallback: scan MathJax inputs/selects inside root by id / name / prefix
    try {
      const allMathControls = root.querySelectorAll(MATHJAX_CONTROL_SELECTOR);
      for (const inp of allMathControls) {
        const inpId = (inp.id || '').trim();
        const inpName = (inp.getAttribute('name') || '').trim();
        if (
          inpId === idStr ||
          inpName === idStr ||
          inpName === `${idStr}|tb` ||
          inpName === `${idStr}|dd` ||
          inpName.startsWith(`${idStr}|`) ||
          (idStr.includes('|') && inpId === idStr.split('|')[0])
        ) {
          return inp;
        }
      }
    } catch {
      // Ignore selector errors
    }

    return null;
  }

  async function waitForMathJaxFormulaInputs(
    container,
    timeoutMs = MATHJAX_WAIT_TIMEOUT_MS,
    pollIntervalMs = MATHJAX_POLL_INTERVAL_MS
  ) {
    if (!container) return;

    const initial = extractExpectedMathJaxInputIds(container);
    if (
      initial.expectedIds.length === 0 &&
      !initial.hasFormulaBoxWrap &&
      !initial.hasMmlInputScript
    ) {
      return;
    }

    const areAllRendered = () => {
      const current = extractExpectedMathJaxInputIds(container);
      if (current.expectedIds.length > 0) {
        return current.expectedIds.every((id) => Boolean(findMathJaxInputInRoot(container, id)));
      }
      if (current.hasFormulaBoxWrap || current.hasMmlInputScript) {
        try {
          return Boolean(container.querySelector(MATHJAX_CONTROL_SELECTOR));
        } catch {
          return false;
        }
      }
      return true;
    };

    if (areAllRendered()) {
      return;
    }

    const deadline = Date.now() + Math.max(0, Number(timeoutMs) || MATHJAX_WAIT_TIMEOUT_MS);
    const interval = Math.max(50, Number(pollIntervalMs) || MATHJAX_POLL_INTERVAL_MS);

    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, Math.min(interval, Math.max(10, deadline - Date.now()))));
      if (areAllRendered()) {
        return;
      }
    }
  }

  function wrapFormula(tex, isDisplay) {
    const trimmed = String(tex || '').trim();
    if (!trimmed) return '';
    return isDisplay ? `$$${trimmed}$$` : `$${trimmed}$`;
  }

  function isMathJaxScript(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE || el.tagName !== 'SCRIPT') {
      return false;
    }
    const type = (el.getAttribute('type') || '').toLowerCase();
    return type.startsWith('math/tex') || type.startsWith('math/asciimath') || type.startsWith('math/mml');
  }

  /**
   * For a MathJax v2 rendered element (`.MathJax`, `.MathJax_SVG`, `.MathJax_Display`),
   * find its paired `<script type="math/...">` sibling or descendant.
   */
  function findPairedMathJaxScript(el) {
    if (!el) return null;

    // 1. Direct id match: MathJax-Element-1-Frame -> MathJax-Element-1
    const id = el.getAttribute('id') || '';
    if (id.endsWith('-Frame')) {
      const scriptId = id.slice(0, -'-Frame'.length);
      const byId = document.getElementById(scriptId);
      if (byId && isMathJaxScript(byId)) {
        return byId;
      }
    }

    // 2. Immediate next element sibling (skipping MathJax assistive/preview spans)
    let next = el.nextElementSibling;
    let hops = 0;
    while (next && hops < 3) {
      if (isMathJaxScript(next)) {
        return next;
      }
      if (!safeMatches(next, '.MJX_Assistive_MathML, .MathJax_Preview, .MathJax_Processing')) {
        break;
      }
      next = next.nextElementSibling;
      hops++;
    }

    // 3. Inside `.MathJax_Display`, look at child script or inner Frame id
    if (safeMatches(el, '.MathJax_Display, .MathJax_SVG_Display')) {
      const innerScript = el.querySelector('script[type^="math/"]');
      if (innerScript && isMathJaxScript(innerScript)) {
        return innerScript;
      }
      const frame = el.querySelector('[id$="-Frame"]');
      if (frame) {
        const frameId = frame.getAttribute('id') || '';
        const byId = document.getElementById(frameId.slice(0, -'-Frame'.length));
        if (byId && isMathJaxScript(byId)) {
          return byId;
        }
      }
    }

    // 4. Fallback inside `.gxst-formula-box-wrap` if it contains a single MathJax script
    const formulaWrap = safeClosest(el, '.gxst-formula-box-wrap');
    if (formulaWrap) {
      const wrapScripts = Array.from(formulaWrap.querySelectorAll('script[type]')).filter(isMathJaxScript);
      if (wrapScripts.length === 1) {
        return wrapScripts[0];
      }
    }

    return null;
  }

  function isInsideMathFormula(el, container) {
    let cur = el;
    while (cur && cur !== container && cur.nodeType === Node.ELEMENT_NODE) {
      if (
        safeMatches(
          cur,
          '.MathJax, .MathJax_SVG, .MathJax_Display, .MathJax_SVG_Display, mjx-container, .katex, .katex-display, math, .formula, .math, [class*="formula"], [class*="math"]'
        )
      ) {
        return true;
      }
      cur = cur.parentElement;
    }
    return false;
  }

  /**
   * Check whether a media element (typically an `<svg>`) belongs to a rendered math
   * container whose LaTeX source is already available in DOM (`<script type="math/tex">`
   * or `<annotation encoding="application/x-tex">`). Avoiding rasterizing those keeps
   * mediaItems focused on real diagrams/figures and prevents token spam.
   */
  function isRedundantMathRenderedSvg(svgEl, container) {
    const mathAncestor = safeClosest(
      svgEl,
      '.MathJax, .MathJax_SVG, .MathJax_Display, .MathJax_SVG_Display, mjx-container, .katex, .katex-display'
    );
    if (!mathAncestor || (container && !container.contains(mathAncestor))) {
      return false;
    }
    if (findTexAnnotation(mathAncestor)) {
      return true;
    }
    if (findPairedMathJaxScript(mathAncestor)) {
      return true;
    }
    if (mathAncestor.querySelector('math, mjx-assistive-mml')) {
      return true;
    }
    return false;
  }

  function isFormulaImage(img) {
    if (!img || img.tagName !== 'IMG') return false;
    const cls = (img.className || '').toString().toLowerCase();
    const src = (img.currentSrc || img.getAttribute('src') || '').toLowerCase();
    const alt = (img.getAttribute('alt') || '').trim();
    const hasTexAttr = Boolean(img.getAttribute('data-tex') || img.getAttribute('data-latex'));
    if (hasTexAttr) return true;
    if (cls.includes('latex') || cls.includes('formula') || cls.includes('math') || cls.includes('tex')) {
      return true;
    }
    if (src.includes('latex') || src.includes('mathtex') || src.includes('codecogs') || src.includes('wiris')) {
      return true;
    }
    if (alt && /\\[a-z]+|[_^]{|\$\$?/.test(alt)) {
      return true;
    }
    return false;
  }

  // ---------------------------------------------------------------------------
  // 3. Strict In-Container Media Harvester
  // ---------------------------------------------------------------------------

  function parseNumericLengthAttr(val) {
    if (!val) return 0;
    const trimmed = String(val).trim();
    if (trimmed.endsWith('%')) return 0;
    const num = parseFloat(trimmed);
    return Number.isFinite(num) && num > 0 ? num : 0;
  }

  function parseViewBoxDimensions(viewBoxStr) {
    if (!viewBoxStr || typeof viewBoxStr !== 'string') return null;
    const parts = viewBoxStr
      .trim()
      .split(/[\s,]+/)
      .map(Number);
    if (parts.length === 4 && parts.every(Number.isFinite) && parts[2] > 0 && parts[3] > 0) {
      return { minX: parts[0], minY: parts[1], width: parts[2], height: parts[3] };
    }
    return null;
  }

  function safeGetSvgBBox(svgEl) {
    if (!svgEl || typeof svgEl.getBBox !== 'function') return null;
    try {
      const box = svgEl.getBBox();
      if (box && Number.isFinite(box.width) && Number.isFinite(box.height) && box.width > 0 && box.height > 0) {
        return {
          x: Number.isFinite(box.x) ? box.x : 0,
          y: Number.isFinite(box.y) ? box.y : 0,
          width: box.width,
          height: box.height,
        };
      }
    } catch {
      // getBBox() throws on hidden/detached SVGs
    }
    return null;
  }

  function getElementDimensions(el) {
    let w = 0;
    let h = 0;

    if (typeof el.getBoundingClientRect === 'function') {
      const rect = el.getBoundingClientRect();
      if (rect) {
        if (Number.isFinite(rect.width) && rect.width > 0) w = rect.width;
        if (Number.isFinite(rect.height) && rect.height > 0) h = rect.height;
      }
    }

    const tag = el.tagName.toLowerCase();
    if (tag === 'img') {
      if (!w && el.naturalWidth) w = el.naturalWidth;
      if (!h && el.naturalHeight) h = el.naturalHeight;
      if (!w) w = parseNumericLengthAttr(el.getAttribute('width'));
      if (!h) h = parseNumericLengthAttr(el.getAttribute('height'));
    } else if (tag === 'canvas') {
      if (!w && el.width) w = el.width;
      if (!h && el.height) h = el.height;
      if (!w) w = parseNumericLengthAttr(el.getAttribute('width'));
      if (!h) h = parseNumericLengthAttr(el.getAttribute('height'));
    } else if (tag === 'svg') {
      if (!w) w = parseNumericLengthAttr(el.getAttribute('width'));
      if (!h) h = parseNumericLengthAttr(el.getAttribute('height'));
      if (!w || !h) {
        let vb = parseViewBoxDimensions(el.getAttribute('viewBox'));
        if (!vb && el.viewBox && el.viewBox.baseVal) {
          const bv = el.viewBox.baseVal;
          if (Number.isFinite(bv.width) && bv.width > 0 && Number.isFinite(bv.height) && bv.height > 0) {
            vb = { minX: bv.x || 0, minY: bv.y || 0, width: bv.width, height: bv.height };
          }
        }
        if (vb) {
          if (w > 0 && !h) {
            h = (w * vb.height) / vb.width;
          } else if (h > 0 && !w) {
            w = (h * vb.width) / vb.height;
          } else if (!w && !h) {
            w = vb.width;
            h = vb.height;
          }
        }
      }
      if (!w || !h) {
        const bbox = safeGetSvgBBox(el);
        if (bbox) {
          if (!w) w = bbox.width;
          if (!h) h = bbox.height;
        }
      }
    }

    return { width: w, height: h };
  }

  function isAncestorHidden(el, stopAt) {
    let cur = el ? el.parentElement : null;
    while (cur && cur !== stopAt && cur.nodeType === Node.ELEMENT_NODE) {
      if (cur.hidden) return true;
      if (cur.style && (cur.style.display === 'none' || cur.style.visibility === 'hidden')) {
        return true;
      }
      const cs = safeGetComputedStyle(cur);
      if (cs && (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse')) {
        return true;
      }
      cur = cur.parentElement;
    }
    return false;
  }

  function isEmptySvgSpriteContainer(svg) {
    // Skip hidden sprite sheets that only contain <defs>, <symbol>, <style>, <title>, <desc>
    const children = Array.from(svg.children);
    if (children.length === 0) return true;
    const nonRenderOnly = new Set(['defs', 'symbol', 'style', 'title', 'desc', 'metadata']);
    return children.every((ch) => nonRenderOnly.has((ch.localName || ch.tagName).toLowerCase()));
  }

  function isOffscreenHelperCanvas(canvasEl, container) {
    if (!canvasEl || canvasEl.tagName !== 'CANVAS') return false;
    const cs = safeGetComputedStyle(canvasEl);
    if (cs) {
      if (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse') {
        return true;
      }
      const opacity = parseFloat(cs.opacity);
      if (Number.isFinite(opacity) && opacity <= 0) {
        return true;
      }
    }
    if (typeof canvasEl.getBoundingClientRect === 'function') {
      const rect = canvasEl.getBoundingClientRect();
      const containerRect =
        container && typeof container.getBoundingClientRect === 'function'
          ? container.getBoundingClientRect()
          : null;
      const hasLayout = Boolean(
        containerRect && (containerRect.width > 0 || containerRect.height > 0)
      );
      if (hasLayout && rect) {
        if (rect.width < MIN_VECTOR_DIMENSION || rect.height < MIN_VECTOR_DIMENSION) {
          return true;
        }
        if (
          cs &&
          (cs.position === 'fixed' || cs.position === 'absolute') &&
          (rect.right <= -500 || rect.bottom <= -500)
        ) {
          return true;
        }
      }
    }
    return false;
  }

  /**
   * Discover all qualifying media elements inside `container` in exact DOM order.
   * Returns `{ elements: Element[], idByElement: Map<Element, string> }`.
   */
  function discoverMediaElements(container) {
    const elements = [];
    const idByElement = new Map();
    if (!container || typeof container.querySelectorAll !== 'function') {
      return { elements, idByElement };
    }

    const candidates = container.querySelectorAll('img, svg, canvas');
    let idx = 0;

    for (const el of candidates) {
      if (isInsideIgnoredChrome(el, container)) {
        continue;
      }

      const tag = el.tagName.toLowerCase();

      // Skip nested <svg> inside another <svg>
      if (tag === 'svg' && el.parentElement && safeClosest(el.parentElement, 'svg')) {
        continue;
      }

      // Skip hidden media or media inside display:none / visibility:hidden ancestors
      if (isExplicitlyHidden(el) || isAncestorHidden(el, container)) {
        continue;
      }

      if (tag === 'svg') {
        if (isEmptySvgSpriteContainer(el)) {
          continue;
        }
        if (isRedundantMathRenderedSvg(el, container)) {
          continue;
        }
      }

      if (tag === 'canvas' && isOffscreenHelperCanvas(el, container)) {
        continue;
      }

      if (tag === 'img') {
        const src = (el.currentSrc || el.getAttribute('src') || '').trim();
        if (!src) {
          continue;
        }
      }

      const inMath = isInsideMathFormula(el, container) || (tag === 'img' && isFormulaImage(el));
      const { width, height } = getElementDimensions(el);

      if (tag === 'img') {
        // Skip tiny decorative icons < 20x20px (unless inside a math formula)
        if (!inMath && width > 0 && height > 0 && width < MIN_IMG_DIMENSION && height < MIN_IMG_DIMENSION) {
          continue;
        }
      } else if (tag === 'svg' || tag === 'canvas') {
        // Require rendered width >= 24px and height >= 24px for inline SVGs and visible canvases
        if (width < MIN_VECTOR_DIMENSION || height < MIN_VECTOR_DIMENSION) {
          continue;
        }
      }

      const mediaId = `image_${idx++}`;
      el.setAttribute('data-qa-media-id', mediaId);
      elements.push(el);
      idByElement.set(el, mediaId);
    }

    return { elements, idByElement };
  }

  function computeClampedSize(srcW, srcH, maxScale) {
    const safeW = Math.max(1, Math.round(srcW || 300));
    const safeH = Math.max(1, Math.round(srcH || 150));
    const scale = Math.min(maxScale, MAX_MEDIA_DIMENSION / safeW, MAX_MEDIA_DIMENSION / safeH);
    const outW = Math.max(1, Math.min(MAX_MEDIA_DIMENSION, Math.round(safeW * scale)));
    const outH = Math.max(1, Math.min(MAX_MEDIA_DIMENSION, Math.round(safeH * scale)));
    return { width: outW, height: outH };
  }

  function createWhiteBackedCanvas(width, height) {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('2D canvas context unavailable');
    }
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, width, height);
    return { canvas, ctx };
  }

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
    const mimeType = (tokens.find((t) => t.includes('/')) || 'application/octet-stream').toLowerCase();
    return { mimeType, isBase64, payload };
  }

  function base64ToUtf8(base64) {
    const binary = atob(String(base64 || '').replace(/\s+/g, ''));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    if (typeof TextDecoder === 'function') {
      return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    }
    return binary;
  }

  function extractDimensionsFromSvgXml(svgXml) {
    const openTagMatch = /<svg\b[^>]*>/i.exec(svgXml || '');
    if (!openTagMatch) return { width: 0, height: 0, viewBox: null };
    const openTag = openTagMatch[0];
    const wMatch = /\bwidth\s*=\s*["']([^"']+)["']/i.exec(openTag);
    const hMatch = /\bheight\s*=\s*["']([^"']+)["']/i.exec(openTag);
    const vbMatch = /\bviewBox\s*=\s*["']([^"']+)["']/i.exec(openTag);

    let width = wMatch ? parseNumericLengthAttr(wMatch[1]) : 0;
    let height = hMatch ? parseNumericLengthAttr(hMatch[1]) : 0;
    const viewBox = vbMatch ? parseViewBoxDimensions(vbMatch[1]) : null;
    if (viewBox) {
      if (width > 0 && !height) {
        height = (width * viewBox.height) / viewBox.width;
      } else if (height > 0 && !width) {
        width = (height * viewBox.width) / viewBox.height;
      } else if (!width && !height) {
        width = viewBox.width;
        height = viewBox.height;
      }
    }
    return { width, height, viewBox };
  }

  function inlineSvgComputedStyles(sourceSvg, clonedSvg) {
    if (typeof window.getComputedStyle !== 'function') {
      return;
    }
    const srcStack = [sourceSvg];
    const dstStack = [clonedSvg];
    let processed = 0;

    while (srcStack.length > 0 && processed < MAX_SVG_STYLE_NODES) {
      const srcEl = srcStack.pop();
      const dstEl = dstStack.pop();
      processed++;

      const cs = safeGetComputedStyle(srcEl);
      if (cs && dstEl.style) {
        for (const prop of SVG_STYLE_PROPS) {
          const val = cs.getPropertyValue(prop);
          if (val && val !== '' && !dstEl.style.getPropertyValue(prop)) {
            try {
              dstEl.style.setProperty(prop, val);
            } catch {
              // Ignore unsupported CSS properties
            }
          }
        }
      }

      const srcChildren = srcEl.children;
      const dstChildren = dstEl.children;
      const len = Math.min(srcChildren.length, dstChildren.length);
      for (let i = len - 1; i >= 0; i--) {
        srcStack.push(srcChildren[i]);
        dstStack.push(dstChildren[i]);
      }
    }
  }

  function resolveExternalSvgUseRefs(clonedSvg) {
    const uses = clonedSvg.querySelectorAll('use');
    if (uses.length === 0) return;

    let defs = clonedSvg.querySelector('defs');
    for (const useEl of uses) {
      const href = useEl.getAttribute('href') || useEl.getAttribute('xlink:href') || '';
      if (!href.startsWith('#')) continue;
      const targetId = href.slice(1);
      if (!targetId) continue;

      // Already defined inside clonedSvg?
      if (clonedSvg.querySelector(`#${cssEscape(targetId)}`)) {
        continue;
      }
      const externalTarget = document.getElementById(targetId);
      if (externalTarget) {
        if (!defs) {
          defs = document.createElementNS('http://www.w3.org/2000/svg', 'defs');
          clonedSvg.insertBefore(defs, clonedSvg.firstChild);
        }
        defs.appendChild(externalTarget.cloneNode(true));
      }
    }
  }

  function loadImageFromSrc(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          reject(new Error('Image load timeout'));
        }
      }, IMG_LOAD_TIMEOUT_MS);

      img.onload = () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(img);
        }
      };
      img.onerror = (err) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(err || new Error('Image load failed'));
        }
      };
      img.src = src;
    });
  }

  async function rasterizeSvgStringToPng(svgXml, srcWidth, srcHeight) {
    const xmlDims = extractDimensionsFromSvgXml(svgXml);
    let resolvedW = srcWidth > 0 ? srcWidth : xmlDims.width;
    let resolvedH = srcHeight > 0 ? srcHeight : xmlDims.height;

    // Ensure root <svg> has explicit numeric width/height so Image() renders reliably
    let preparedXml = String(svgXml || '');
    if (resolvedW > 0 && resolvedH > 0) {
      preparedXml = preparedXml.replace(/<svg\b([^>]*)>/i, (full, attrs) => {
        let nextAttrs = attrs;
        if (!/\bxmlns\s*=/i.test(nextAttrs)) {
          nextAttrs += ' xmlns="http://www.w3.org/2000/svg"';
        }
        if (!/\bwidth\s*=\s*["']\d/i.test(nextAttrs)) {
          nextAttrs = nextAttrs.replace(/\bwidth\s*=\s*["'][^"']*["']/gi, '');
          nextAttrs += ` width="${Math.round(resolvedW)}"`;
        }
        if (!/\bheight\s*=\s*["']\d/i.test(nextAttrs)) {
          nextAttrs = nextAttrs.replace(/\bheight\s*=\s*["'][^"']*["']/gi, '');
          nextAttrs += ` height="${Math.round(resolvedH)}"`;
        }
        return `<svg${nextAttrs}>`;
      });
    }

    let img = null;
    let blobUrl = null;
    try {
      if (typeof Blob !== 'undefined' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
        const blob = new Blob([preparedXml], { type: 'image/svg+xml;charset=utf-8' });
        blobUrl = URL.createObjectURL(blob);
        try {
          img = await loadImageFromSrc(blobUrl);
        } catch {
          img = null;
        }
      }
      if (!img) {
        const encoded = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(preparedXml)}`;
        img = await loadImageFromSrc(encoded);
      }

      if (!resolvedW && img.naturalWidth > 0) resolvedW = img.naturalWidth;
      if (!resolvedH && img.naturalHeight > 0) resolvedH = img.naturalHeight;
      const { width, height } = computeClampedSize(resolvedW || 300, resolvedH || 150, SVG_MAX_SCALE);

      const { canvas, ctx } = createWhiteBackedCanvas(width, height);
      ctx.drawImage(img, 0, 0, width, height);
      const dataUrl = canvas.toDataURL('image/png');
      const parsed = parseDataUrl(dataUrl);
      if (!parsed || !parsed.payload) {
        throw new Error('Empty PNG output from SVG rasterization');
      }
      return {
        mimeType: 'image/png',
        data: parsed.payload,
        dataUrl,
        width,
        height,
      };
    } finally {
      if (blobUrl && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
        URL.revokeObjectURL(blobUrl);
      }
    }
  }

  function serializeClonedInlineSvg(svgEl) {
    const { width: rawW, height: rawH } = getElementDimensions(svgEl);
    const bbox = !svgEl.getAttribute('viewBox') ? safeGetSvgBBox(svgEl) : null;
    const cs = safeGetComputedStyle(svgEl);
    const csW = cs ? parseNumericLengthAttr(cs.width) : 0;
    const csH = cs ? parseNumericLengthAttr(cs.height) : 0;
    const srcW = rawW > 0 ? rawW : csW > 0 ? csW : bbox ? bbox.width : 300;
    const srcH = rawH > 0 ? rawH : csH > 0 ? csH : bbox ? bbox.height : 150;

    const cloned = svgEl.cloneNode(true);
    // Strip embedded <script> tags for clean, safe serialization
    for (const scriptEl of Array.from(cloned.querySelectorAll('script'))) {
      scriptEl.remove();
    }

    cloned.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    if (!cloned.getAttribute('xmlns:xlink') && cloned.outerHTML && cloned.outerHTML.includes('xlink:')) {
      cloned.setAttribute('xmlns:xlink', 'http://www.w3.org/1999/xlink');
    }
    if (!cloned.getAttribute('viewBox')) {
      if (bbox && rawW === 0 && rawH === 0) {
        cloned.setAttribute('viewBox', `${bbox.x} ${bbox.y} ${bbox.width} ${bbox.height}`);
      } else {
        cloned.setAttribute('viewBox', `0 0 ${srcW} ${srcH}`);
      }
    }
    cloned.setAttribute('width', String(Math.round(srcW)));
    cloned.setAttribute('height', String(Math.round(srcH)));

    inlineSvgComputedStyles(svgEl, cloned);
    resolveExternalSvgUseRefs(cloned);

    // Ensure copied responsive inline styles (e.g. width: 100%; height: auto) cannot
    // override the explicit pixel dimensions during standalone Image() rasterization.
    if (cloned.style) {
      cloned.style.removeProperty('width');
      cloned.style.removeProperty('height');
      cloned.style.removeProperty('max-width');
      cloned.style.removeProperty('max-height');
    }

    const serializer = new XMLSerializer();
    const svgXml = serializer.serializeToString(cloned);
    return { svgXml, srcW, srcH };
  }

  /**
   * Ensure a lazy-loaded or in-flight `<img>` finishes loading and decoding before capture,
   * bounded by a 4000ms per-image timeout.
   */
  async function waitForImgReady(imgEl) {
    if (!imgEl || imgEl.tagName !== 'IMG') return;

    try {
      if (imgEl.loading !== 'eager') {
        imgEl.loading = 'eager';
      }
    } catch {
      // Ignore read-only property errors
    }

    const needsLoad = !imgEl.complete || imgEl.naturalWidth === 0;
    if (needsLoad && typeof imgEl.scrollIntoView === 'function') {
      try {
        const rect = typeof imgEl.getBoundingClientRect === 'function' ? imgEl.getBoundingClientRect() : null;
        const viewportH = window.innerHeight || (document.documentElement && document.documentElement.clientHeight) || 900;
        const inView = Boolean(rect && rect.bottom >= 0 && rect.top <= viewportH);
        if (!inView) {
          imgEl.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        }
      } catch {
        // Ignore scroll errors
      }
    }

    const deadline = Date.now() + IMG_LOAD_TIMEOUT_MS;

    if (!imgEl.complete) {
      await new Promise((resolve) => {
        let done = false;
        let timer = null;
        const finish = () => {
          if (!done) {
            done = true;
            if (timer !== null) clearTimeout(timer);
            imgEl.removeEventListener('load', finish);
            imgEl.removeEventListener('error', finish);
            resolve();
          }
        };
        const remaining = Math.max(50, deadline - Date.now());
        timer = setTimeout(finish, remaining);
        imgEl.addEventListener('load', finish, { once: true });
        imgEl.addEventListener('error', finish, { once: true });
      });
    }

    if (typeof imgEl.decode === 'function' && imgEl.naturalWidth > 0) {
      const remaining = deadline - Date.now();
      if (remaining > 20) {
        await Promise.race([
          imgEl.decode().catch(() => {}),
          new Promise((resolve) => setTimeout(resolve, remaining)),
        ]);
      }
    }
  }

  /**
   * Capture a rendered DOM `<img>`, inline `<svg>`, or `<canvas>` to a white-backed PNG base64 string.
   * Scales down proportionally if the longest side exceeds 1280px.
   * Returns `null` if the element cannot be captured (e.g. cross-origin SecurityError on `<img>`).
   *
   * @param {Element} el
   * @returns {Promise<string | null>}
   */
  async function captureElementToPngBase64(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) {
      return null;
    }

    const tag = el.tagName.toLowerCase();

    if (tag === 'img') {
      await waitForImgReady(el);
      const { width: rawW, height: rawH } = getElementDimensions(el);
      const rawSrc = (el.currentSrc || el.src || el.getAttribute('src') || '').trim();
      const isSvgImg =
        /^data:image\/svg\+xml/i.test(rawSrc) || /\.svg(?:[?#]|$)/i.test(rawSrc);
      const drawW = el.naturalWidth > 0 ? el.naturalWidth : isSvgImg ? rawW : 0;
      const drawH = el.naturalHeight > 0 ? el.naturalHeight : isSvgImg ? rawH : 0;

      if (drawW > 0 && drawH > 0) {
        try {
          const { width, height } = computeClampedSize(drawW, drawH, 1);
          const { canvas, ctx } = createWhiteBackedCanvas(width, height);
          ctx.drawImage(el, 0, 0, width, height);
          const dataUrl = canvas.toDataURL('image/png');
          const parsed = parseDataUrl(dataUrl);
          if (parsed && parsed.payload) {
            return parsed.payload;
          }
        } catch {
          // Cross-origin SecurityError or canvas export failure -> let background.js handle fallback fetch
          return null;
        }
      }

      // Fallback for inline data:image/svg+xml img when naturalWidth is 0
      if (/^data:image\/svg\+xml/i.test(rawSrc)) {
        const parsed = parseDataUrl(rawSrc);
        if (parsed && parsed.payload) {
          try {
            const svgXml = parsed.isBase64
              ? base64ToUtf8(parsed.payload)
              : decodeURIComponent(parsed.payload);
            const png = await rasterizeSvgStringToPng(svgXml, rawW, rawH);
            if (png && png.data) {
              return png.data;
            }
          } catch {
            return null;
          }
        }
      }

      return null;
    }

    if (tag === 'svg') {
      try {
        const { svgXml, srcW, srcH } = serializeClonedInlineSvg(el);
        const png = await rasterizeSvgStringToPng(svgXml, srcW, srcH);
        return png && png.data ? png.data : null;
      } catch {
        return null;
      }
    }

    if (tag === 'canvas') {
      const { width: rawW, height: rawH } = getElementDimensions(el);
      const srcW = el.width || rawW;
      const srcH = el.height || rawH;
      if (!srcW || !srcH) {
        return null;
      }
      try {
        const { width, height } = computeClampedSize(srcW, srcH, 1);
        const { canvas, ctx } = createWhiteBackedCanvas(width, height);
        ctx.drawImage(el, 0, 0, width, height);
        const dataUrl = canvas.toDataURL('image/png');
        const parsed = parseDataUrl(dataUrl);
        return parsed && parsed.payload ? parsed.payload : null;
      } catch {
        return null;
      }
    }

    return null;
  }

  function resolveAbsoluteUrl(urlStr) {
    if (!urlStr) return null;
    try {
      return new URL(urlStr, window.location.href).href;
    } catch {
      return urlStr;
    }
  }

  function getOptionOrdinal(inputEl, container) {
    if (!inputEl || !container || typeof container.querySelectorAll !== 'function') {
      return 0;
    }
    const tag = inputEl.tagName;
    if (tag === 'INPUT') {
      const type = (inputEl.getAttribute('type') || '').toLowerCase();
      if (type === 'radio') {
        const name = (inputEl.getAttribute('name') || '').trim();
        const selector = name
          ? `input[type="radio"][name="${cssEscape(name)}"]`
          : 'input[type="radio"]';
        const peers = Array.from(container.querySelectorAll(selector));
        const idx = peers.indexOf(inputEl);
        return idx >= 0 ? idx + 1 : 0;
      }
      if (type === 'checkbox') {
        const peers = Array.from(container.querySelectorAll('input[type="checkbox"]'));
        const idx = peers.indexOf(inputEl);
        return idx >= 0 ? idx + 1 : 0;
      }
    }
    const fieldId = inputEl.getAttribute('data-qa-field-id');
    if (fieldId) {
      const peers = Array.from(container.querySelectorAll('[data-qa-field-id]'));
      const idx = peers.indexOf(inputEl);
      return idx >= 0 ? idx + 1 : 0;
    }
    return 0;
  }

  function describeAssociatedOptionControl(controlEl, container) {
    if (!controlEl) return '';
    const fieldId = controlEl.getAttribute('data-qa-field-id') || '';
    const tag = controlEl.tagName;
    const type = tag === 'INPUT' ? (controlEl.getAttribute('type') || '').toLowerCase() : '';
    const ordinal = getOptionOrdinal(controlEl, container);
    const kindLabel =
      type === 'radio'
        ? 'radio option'
        : type === 'checkbox'
          ? 'checkbox option'
          : 'option';
    const numPart = ordinal > 0 ? ` #${ordinal}` : '';
    const idPart = fieldId ? ` (${fieldId})` : '';
    return `Inside ${kindLabel}${numPart}${idPart}`;
  }

  function findOptionControlForElement(el, container) {
    if (!el || !container) return null;

    // 1. Inside an explicit <label> (wrapping input or linked via `for`)
    const labelEl = safeClosest(el, 'label');
    if (labelEl && container.contains(labelEl)) {
      const nestedInput = labelEl.querySelector('input[type="radio"], input[type="checkbox"]');
      if (nestedInput) return nestedInput;
      const forId = (labelEl.getAttribute('for') || '').trim();
      if (forId) {
        const linked = document.getElementById(forId);
        if (linked && linked.tagName === 'INPUT') return linked;
      }
    }

    // 2. Inside a clickable option widget or role=radio/checkbox/option
    const roleOption = safeClosest(
      el,
      '[role="radio"], [role="checkbox"], [role="option"], .gxs-answer-button, .clickable-choice, [data-qa-clickable]'
    );
    if (roleOption && container.contains(roleOption)) {
      const innerInput = roleOption.querySelector('input[type="radio"], input[type="checkbox"]');
      return innerInput || roleOption;
    }

    // 3. Inside a single-option wrapper (li, option div, etc.) containing exactly 1 radio/checkbox
    let cur = el.parentElement;
    let depth = 0;
    while (cur && cur !== container && depth < 5) {
      if (cur.tagName === 'TD' || cur.tagName === 'TH' || cur.tagName === 'TR' || cur.tagName === 'TABLE') {
        break;
      }
      const choices = cur.querySelectorAll('input[type="radio"], input[type="checkbox"]');
      if (choices.length === 1) {
        return choices[0];
      }
      if (choices.length > 1) {
        break;
      }
      cur = cur.parentElement;
      depth++;
    }

    return null;
  }

  function describeTableCellContext(cellEl, container) {
    if (!cellEl) return '';
    const tr = safeClosest(cellEl, 'tr');
    const table = safeClosest(cellEl, 'table');
    if (!tr || !table || !container.contains(table)) return '';

    const rows = Array.from(table.querySelectorAll('tr')).filter((r) => safeClosest(r, 'table') === table);
    const rowIdx = rows.indexOf(tr);
    const cells = Array.from(tr.children).filter((c) => c.tagName === 'TD' || c.tagName === 'TH');
    const colIdx = cells.indexOf(cellEl);

    const rowChoices = tr.querySelectorAll('input[type="radio"], input[type="checkbox"]');
    const posStr = rowIdx >= 0 && colIdx >= 0 ? `table row ${rowIdx + 1}, col ${colIdx + 1}` : 'table cell';

    if (rowChoices.length === 1) {
      const optionDesc = describeAssociatedOptionControl(rowChoices[0], container);
      return `${optionDesc}, ${posStr}`;
    }

    let headerHint = '';
    if (rows.length > 1 && rowIdx > 0 && colIdx >= 0) {
      const headerCells = Array.from(rows[0].children).filter((c) => c.tagName === 'TD' || c.tagName === 'TH');
      const headerCell = headerCells[colIdx];
      if (headerCell) {
        const text = normalizeInlineText(headerCell.textContent || '').trim();
        if (text && text.length <= 40) {
          headerHint = `, column "${text}"`;
        }
      }
    }

    return `Inside ${posStr}${headerHint}`;
  }

  /**
   * Determine concise DOM context for an image/SVG/canvas so the LLM unambiguously
   * maps diagrams and graphs to the right radio/checkbox option, table cell, or DnD tile.
   */
  function getNearbyContext(el, container) {
    if (!el || !container) return '';

    // 1. Draggable tile or dropzone
    const dragEl = safeClosest(el, '[data-qa-drag-id]');
    if (dragEl && container.contains(dragEl)) {
      const dragId = dragEl.getAttribute('data-qa-drag-id');
      return `Inside draggable item ${dragId}`;
    }
    const dropEl = safeClosest(el, '[data-qa-drop-id]');
    if (dropEl && container.contains(dropEl)) {
      const dropId = dropEl.getAttribute('data-qa-drop-id');
      return `Inside drop zone ${dropId}`;
    }

    // 2. Radio / checkbox label or single-option container
    const optionControl = findOptionControlForElement(el, container);
    if (optionControl) {
      return describeAssociatedOptionControl(optionControl, container);
    }

    // 3. Table cell (also checks if the table row pairs a radio/checkbox with this image)
    const cellEl = safeClosest(el, 'td, th');
    if (cellEl && container.contains(cellEl)) {
      const tableDesc = describeTableCellContext(cellEl, container);
      if (tableDesc) return tableDesc;
    }

    // 4. <figure> with <figcaption>
    const figureEl = safeClosest(el, 'figure');
    if (figureEl && container.contains(figureEl)) {
      const caption = figureEl.querySelector('figcaption');
      const capText = caption ? normalizeInlineText(caption.textContent || '').trim() : '';
      if (capText) {
        return `Figure: ${capText.slice(0, 80)}`;
      }
    }

    return '';
  }

  async function extractInlineSvgItem(svgEl, mediaId, container) {
    const { width: rawW, height: rawH } = getElementDimensions(svgEl);
    const alt =
      (svgEl.getAttribute('aria-label') ||
        (svgEl.querySelector('title') && svgEl.querySelector('title').textContent) ||
        '').trim();
    const nearbyContext = getNearbyContext(svgEl, container);

    const base64 = await captureElementToPngBase64(svgEl);
    if (base64) {
      const { width, height } = computeClampedSize(rawW || 300, rawH || 150, SVG_MAX_SCALE);
      return {
        id: mediaId,
        label: mediaId,
        marker: `[IMAGE: ${mediaId}]`,
        type: 'base64',
        sourceTag: 'svg',
        mimeType: 'image/png',
        base64,
        data: base64,
        dataUrl: `data:image/png;base64,${base64}`,
        url: null,
        width,
        height,
        alt,
        nearbyContext,
      };
    }

    let svgXml = '';
    try {
      svgXml = serializeClonedInlineSvg(svgEl).svgXml;
    } catch {
      svgXml = '';
    }

    return {
      id: mediaId,
      label: mediaId,
      marker: `[IMAGE: ${mediaId}]`,
      type: 'svg_error',
      sourceTag: 'svg',
      mimeType: 'image/png',
      base64: null,
      data: null,
      url: null,
      svgText: svgXml,
      width: Math.round(rawW),
      height: Math.round(rawH),
      alt,
      nearbyContext,
      error: 'Inline SVG rasterization failed',
    };
  }

  async function extractCanvasItem(canvasEl, mediaId, container) {
    const { width: rawW, height: rawH } = getElementDimensions(canvasEl);
    const srcW = canvasEl.width || rawW || 300;
    const srcH = canvasEl.height || rawH || 150;
    const { width, height } = computeClampedSize(srcW, srcH, 1);
    const alt = (canvasEl.getAttribute('aria-label') || canvasEl.getAttribute('title') || '').trim();
    const nearbyContext = getNearbyContext(canvasEl, container);

    const base64 = await captureElementToPngBase64(canvasEl);
    if (base64) {
      return {
        id: mediaId,
        label: mediaId,
        marker: `[IMAGE: ${mediaId}]`,
        type: 'base64',
        sourceTag: 'canvas',
        mimeType: 'image/png',
        base64,
        data: base64,
        dataUrl: `data:image/png;base64,${base64}`,
        url: null,
        width,
        height,
        alt,
        nearbyContext,
      };
    }

    return {
      id: mediaId,
      label: mediaId,
      marker: `[IMAGE: ${mediaId}]`,
      type: 'canvas_error',
      sourceTag: 'canvas',
      mimeType: 'image/png',
      base64: null,
      data: null,
      url: null,
      width,
      height,
      alt,
      nearbyContext,
      error: 'Canvas export failed (possibly tainted)',
    };
  }

  async function extractImgItem(imgEl, mediaId, container) {
    const base64 = await captureElementToPngBase64(imgEl);

    const rawSrc = (imgEl.currentSrc || imgEl.src || imgEl.getAttribute('src') || '').trim();
    const alt = (imgEl.getAttribute('alt') || imgEl.getAttribute('title') || '').trim();
    const { width: rawW, height: rawH } = getElementDimensions(imgEl);
    const nearbyContext = getNearbyContext(imgEl, container);
    const absoluteUrl = /^data:/i.test(rawSrc) ? rawSrc : resolveAbsoluteUrl(rawSrc);

    if (base64) {
      const srcW = imgEl.naturalWidth || rawW || 300;
      const srcH = imgEl.naturalHeight || rawH || 150;
      const { width, height } = computeClampedSize(srcW, srcH, 1);
      return {
        id: mediaId,
        label: mediaId,
        marker: `[IMAGE: ${mediaId}]`,
        type: 'base64',
        sourceTag: 'img',
        mimeType: 'image/png',
        base64,
        data: base64,
        dataUrl: `data:image/png;base64,${base64}`,
        url: absoluteUrl,
        width,
        height,
        alt,
        nearbyContext,
      };
    }

    // Fallback: if src is already a raster data:image/...;base64 URL and canvas capture was unavailable
    if (/^data:/i.test(rawSrc)) {
      const parsed = parseDataUrl(rawSrc);
      if (parsed && parsed.isBase64 && parsed.payload && parsed.mimeType !== 'image/svg+xml') {
        return {
          id: mediaId,
          label: mediaId,
          marker: `[IMAGE: ${mediaId}]`,
          type: 'base64',
          sourceTag: 'img',
          mimeType: parsed.mimeType,
          base64: parsed.payload,
          data: parsed.payload,
          dataUrl: rawSrc,
          url: rawSrc,
          width: Math.round(rawW),
          height: Math.round(rawH),
          alt,
          nearbyContext,
        };
      }
    }

    // Cross-origin (SecurityError) or unloaded image -> pass absolute URL for background.js fallback fetch
    return {
      id: mediaId,
      label: mediaId,
      marker: `[IMAGE: ${mediaId}]`,
      type: 'url',
      sourceTag: 'img',
      mimeType: 'image/png',
      base64: null,
      data: null,
      url: absoluteUrl,
      width: Math.round(rawW),
      height: Math.round(rawH),
      alt,
      nearbyContext,
    };
  }

  async function extractMediaFromDiscovery(discovery, container) {
    const prevScrollX = typeof window.scrollX === 'number' ? window.scrollX : 0;
    const prevScrollY = typeof window.scrollY === 'number' ? window.scrollY : 0;

    try {
      const tasks = discovery.elements.map((el) => {
        const mediaId = discovery.idByElement.get(el);
        const tag = el.tagName.toLowerCase();
        if (tag === 'svg') {
          return extractInlineSvgItem(el, mediaId, container);
        }
        if (tag === 'canvas') {
          return extractCanvasItem(el, mediaId, container);
        }
        return extractImgItem(el, mediaId, container);
      });
      return await Promise.all(tasks);
    } finally {
      if (
        typeof window.scrollTo === 'function' &&
        (window.scrollX !== prevScrollX || window.scrollY !== prevScrollY)
      ) {
        try {
          window.scrollTo(prevScrollX, prevScrollY);
        } catch {
          // Ignore scroll restore errors
        }
      }
    }
  }

  /**
   * Public strict in-container media harvester.
   * Scans ONLY inside `container` for qualifying `<img>`, `<svg>`, and `<canvas>`.
   */
  async function extractMedia(container) {
    if (!container) return [];
    const discovery = discoverMediaElements(container);
    return extractMediaFromDiscovery(discovery, container);
  }

  // ---------------------------------------------------------------------------
  // 4. Field, Drag/Drop, Sortable & Rich Text Serializer
  // ---------------------------------------------------------------------------

  function findLinkedListboxForDropdown(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) return null;
    const sources = [el];
    const innerTrigger = el.querySelector('[aria-controls], [aria-owns]');
    if (innerTrigger && innerTrigger !== el) {
      sources.push(innerTrigger);
    }
    for (const src of sources) {
      const refIds = `${src.getAttribute('aria-controls') || ''} ${src.getAttribute('aria-owns') || ''}`
        .trim()
        .split(/\s+/)
        .filter(Boolean);
      for (const id of refIds) {
        const target = document.getElementById(id);
        if (
          target &&
          (safeMatches(target, CUSTOM_DROPDOWN_LIST_SELECTOR) ||
            Boolean(target.querySelector(CUSTOM_DROPDOWN_OPTION_SELECTOR)))
        ) {
          return target;
        }
      }
    }
    return el.querySelector(CUSTOM_DROPDOWN_LIST_SELECTOR);
  }

  function findAssociatedHiddenSelect(wrapper, consumedNodes) {
    if (!wrapper || wrapper.nodeType !== Node.ELEMENT_NODE) return null;
    const innerSelect = wrapper.querySelector('select');
    if (innerSelect && (!consumedNodes || !consumedNodes.has(innerSelect))) {
      return innerSelect;
    }
    for (const sib of [wrapper.previousElementSibling, wrapper.nextElementSibling]) {
      if (
        sib &&
        sib.tagName === 'SELECT' &&
        isExplicitlyHidden(sib) &&
        (!consumedNodes || !consumedNodes.has(sib))
      ) {
        return sib;
      }
    }
    return null;
  }

  const DROPDOWN_INTERNAL_ELEMENT_SELECTOR = [
    'select',
    'button',
    'input[type="hidden"]',
    '[role="listbox"]',
    '[role="option"]',
    '[role="combobox"]',
    '[role="button"]',
    CUSTOM_DROPDOWN_TRIGGER_SELECTOR,
    CUSTOM_DROPDOWN_LIST_SELECTOR,
    CUSTOM_DROPDOWN_OPTION_SELECTOR,
  ].join(', ');

  function isDropdownInternalElement(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) return false;
    if (safeMatches(el, DROPDOWN_INTERNAL_ELEMENT_SELECTOR)) return true;
    const cls = typeof el.className === 'string' ? el.className : '';
    if (/\b(?:ykl|gxs|custom)-select__/.test(cls)) return true;
    return false;
  }

  /**
   * Returns true if `el` contains `.gxs-text` or any non-whitespace visible text /
   * prose elements outside of dropdown widget internals (`<select>`, `.ykl-select__*`,
   * trigger buttons, `[role="listbox"]`, options, etc.).
   * Prevents ever mistaking a sentence container `<div>` for a custom dropdown wrapper
   * and prevents text serialization from deleting surrounding task prose.
   */
  function hasNonDropdownContent(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) return false;

    const stack = Array.from(el.childNodes);
    while (stack.length > 0) {
      const node = stack.pop();
      if (!node) continue;

      if (node.nodeType === Node.TEXT_NODE) {
        const text = normalizeInlineText(node.nodeValue || '').trim();
        if (text.length > 0) {
          return true;
        }
        continue;
      }

      if (node.nodeType !== Node.ELEMENT_NODE) continue;
      if (isIgnoredElement(node) || isExplicitlyHidden(node)) continue;
      if (isDropdownInternalElement(node)) continue;

      if (safeMatches(node, '.gxs-text')) {
        return true;
      }
      if (
        node.tagName === 'P' ||
        node.tagName === 'LI' ||
        node.tagName === 'TABLE' ||
        node.tagName === 'H1' ||
        node.tagName === 'H2' ||
        node.tagName === 'H3' ||
        node.tagName === 'H4' ||
        node.tagName === 'H5' ||
        node.tagName === 'H6'
      ) {
        return true;
      }
      if (node.tagName === 'INPUT' || node.tagName === 'TEXTAREA') {
        continue;
      }

      for (const child of node.childNodes) {
        stack.push(child);
      }
    }

    return false;
  }

  function getCustomDropdownKind(el, container) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) return null;
    if (el === container) return null;
    const tag = el.tagName;
    if (tag === 'FORM' || tag === 'BODY' || tag === 'MAIN' || tag === 'SELECT') return null;

    if (safeMatches(el, '.ykl-select')) {
      return hasNonDropdownContent(el) ? null : 'ykl-select';
    }
    if (safeMatches(el, '.gxs-select')) {
      return hasNonDropdownContent(el) ? null : 'gxs-select';
    }
    if (safeMatches(el, '.custom-select')) {
      return hasNonDropdownContent(el) ? null : 'custom-select';
    }
    if (safeMatches(el, '[data-custom-select]')) {
      return hasNonDropdownContent(el) ? null : 'custom-select';
    }

    if ((el.getAttribute('role') || '').toLowerCase() === 'combobox') {
      if (tag === 'INPUT') {
        const inputType = (el.getAttribute('type') || 'text').toLowerCase();
        if (inputType !== 'hidden') {
          // Only treat text-like <input role="combobox"> as a dropdown if it has a linked listbox/options
          const listbox = findLinkedListboxForDropdown(el);
          if (!listbox) return null;
        }
      }
      return 'combobox';
    }

    // Generic custom dropdown container heuristic: must be a tight widget wrapper,
    // NEVER a sentence/question ancestor wrapping a known dropdown or sibling task prose.
    if (
      tag === 'TABLE' ||
      tag === 'THEAD' ||
      tag === 'TBODY' ||
      tag === 'TFOOT' ||
      tag === 'TR' ||
      tag === 'TD' ||
      tag === 'TH' ||
      tag === 'UL' ||
      tag === 'OL' ||
      tag === 'LI' ||
      tag === 'P' ||
      tag === 'SECTION' ||
      tag === 'ARTICLE' ||
      tag === 'FIELDSET'
    ) {
      return null;
    }

    // Never hijack an ancestor of a real `.ykl-select` / `.gxs-select` / `.custom-select` widget
    if (el.querySelector(CUSTOM_DROPDOWN_WRAPPER_SELECTOR)) return null;

    // Never hijack an element containing `.gxs-text` or any text outside dropdown internals
    if (hasNonDropdownContent(el)) return null;

    const triggers = el.querySelectorAll(CUSTOM_DROPDOWN_TRIGGER_SELECTOR);
    if (triggers.length !== 1) return null;

    const hasListOrOptions = Boolean(
      el.querySelector(CUSTOM_DROPDOWN_LIST_SELECTOR) ||
        el.querySelector(CUSTOM_DROPDOWN_OPTION_SELECTOR)
    );
    if (!hasListOrOptions) return null;

    // Avoid swallowing multi-control containers (e.g. a whole question block)
    if (el.querySelectorAll('select').length > 1) return null;
    const unrelatedInputs = el.querySelectorAll(
      'textarea, input:not([type="hidden"]):not([role="combobox"])'
    );
    if (unrelatedInputs.length > 0) return null;

    return 'custom-dropdown';
  }

  function isMathQuillEditor(el) {
    return safeMatches(el, '.mq-editable-field');
  }

  function isCustomMathEditor(el) {
    return safeMatches(
      el,
      '.mq-editable-field, math-field, .formula-input, [data-math-input], .gxs-math-input'
    );
  }

  function isContentEditableControl(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) return false;
    if (isCustomMathEditor(el)) return true;
    const attr = el.getAttribute('contenteditable');
    if (attr === '' || attr === 'true' || attr === 'plaintext-only') {
      // Avoid double-registering nested contenteditable inside an already-editable ancestor
      const parentCe = el.parentElement
        ? safeClosest(el.parentElement, '[contenteditable="true"], [contenteditable=""], [contenteditable="plaintext-only"], .mq-editable-field')
        : null;
      return !parentCe;
    }
    return false;
  }

  function isYaKlassDndField(el) {
    return safeMatches(el, '.gxs-dnd-field');
  }

  function isYaKlassDndOption(el) {
    return safeMatches(el, '.gxs-dnd-option');
  }

  function isSortableList(el) {
    return safeMatches(el, '.ui-sortable, .gxs-sortable, [data-sortable="true"], [data-sortable="1"]');
  }

  function isGenericDropZone(el) {
    if (isYaKlassDndField(el)) return true;
    if (isYaKlassDndOption(el)) return false;
    if (safeMatches(el, '[data-dropzone], .dropzone, .drop-target, [aria-dropeffect]')) {
      return true;
    }
    if (safeMatches(el, '.ui-droppable')) {
      // Avoid treating wrappers that merely contain nested dropzones or draggable options
      if (el.querySelector('.gxs-dnd-field, .gxs-dnd-option')) {
        return false;
      }
      return true;
    }
    return false;
  }

  function isGenericDraggable(el) {
    if (isYaKlassDndOption(el)) return true;
    if (el.getAttribute('draggable') === 'true') {
      // Skip images/links that browsers mark draggable by default unless explicit attr is present
      // (getAttribute('draggable') === 'true' already checks explicit attribute!)
      return true;
    }
    if (safeMatches(el, '.ui-draggable') && !isGenericDropZone(el)) {
      return true;
    }
    return false;
  }

  function isClickableChoiceWidget(el, container) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) return false;
    if (isInsideIgnoredChrome(el, container)) return false;
    if (
      safeClosest(
        el,
        '.ykl-select, .gxs-select, .custom-select, [role="combobox"], [role="listbox"], .task-buttons, .answer-box-header'
      )
    ) {
      return false;
    }
    if (isYaKlassDndOption(el) || isYaKlassDndField(el)) return false;

    const tag = el.tagName;
    if (tag === 'BUTTON') {
      const btnType = (el.getAttribute('type') || '').toLowerCase();
      if (btnType === 'submit' || btnType === 'reset') return false;
      if (el.id === 'submitAnswerBtn') return false;
      if (
        el.hasAttribute('aria-pressed') ||
        safeMatches(el, '.gxs-answer-button, .clickable-choice, [data-qa-clickable], [data-choice], [data-option]')
      ) {
        return true;
      }
      return false;
    }

    const role = (el.getAttribute('role') || '').toLowerCase();
    if (role === 'radio' || role === 'checkbox' || role === 'option' || role === 'switch') {
      // Only treat as custom clickable widget if it does not wrap a native input
      if (!el.querySelector('input[type="radio"], input[type="checkbox"]')) {
        return true;
      }
    }

    if (safeMatches(el, '.gxs-answer-button, .clickable-choice, [data-qa-clickable]')) {
      return true;
    }

    return false;
  }

  function isNativeTextLikeInput(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) return false;
    if (el.tagName === 'TEXTAREA') {
      // Skip MathQuill internal hidden textarea
      if (safeClosest(el, '.mq-textarea, .mq-editable-field')) {
        return false;
      }
      return true;
    }
    if (el.tagName !== 'INPUT') return false;
    const type = (el.getAttribute('type') || 'text').toLowerCase();
    return [
      'text',
      'number',
      'email',
      'search',
      'tel',
      'url',
      'date',
      'time',
      'datetime-local',
      'month',
      'week',
      'password',
    ].includes(type);
  }

  function detectNumericInput(el) {
    const type = (el.getAttribute('type') || 'text').toLowerCase();
    const inputMode = (el.getAttribute('inputmode') || '').toLowerCase();
    const cls = (el.className || '').toString();
    const isNumberClass = /\bgxs-answer-number\b|\bnumberRU\b|\bnumeric\b/i.test(cls);
    const isNumeric = type === 'number' || inputMode === 'numeric' || inputMode === 'decimal' || isNumberClass;
    const numericLocale = /\bnumberRU\b/.test(cls) ? 'ru' : undefined;
    return { isNumeric, numericLocale };
  }

  /**
   * Build the full structured extraction for `container`.
   */
  function serializeContainer(container, mediaDiscovery) {
    const fields = [];
    const dragItems = [];
    const dropZones = [];
    const dragItemMap = {};
    const dropZoneMap = {};
    const selectFieldMap = {};
    const fieldElementMap = {};

    const radioGroupByKey = new Map();
    const anonRadioGroupIds = new WeakMap();
    const clickGroupIds = new WeakMap();
    const consumedNodes = new WeakSet();
    const registeredElements = new WeakSet();
    const fieldById = new Map();
    const dropById = new Map();

    let fieldCounter = 0;
    let dragCounter = 0;
    let dropCounter = 0;
    let radioGroupCounter = 0;

    function nextFieldId() {
      return `field_${fieldCounter++}`;
    }

    function nextDragId() {
      return `drag_${dragCounter++}`;
    }

    function nextDropId() {
      return `drop_${dropCounter++}`;
    }

    /**
     * Extract clean readable text (including math & `[IMAGE: image_N]`) from a subtree
     * without registering new fields. Used for labels, drag tiles, and table headers.
     */
    function extractSubtreeLabel(root, skipEl = null) {
      if (!root) return '';
      const localConsumed = new WeakSet();
      const parts = [];

      function walkLabel(node) {
        if (!node || node === skipEl || localConsumed.has(node)) return;

        if (node.nodeType === Node.TEXT_NODE) {
          parts.push(node.nodeValue || '');
          return;
        }
        if (node.nodeType !== Node.ELEMENT_NODE) return;
        if (isIgnoredElement(node)) return;

        if (node.tagName === 'INPUT' || node.tagName === 'SELECT' || node.tagName === 'TEXTAREA') {
          return;
        }
        if (safeMatches(node, '.select-check')) {
          return;
        }
        if (node.tagName === 'BR') {
          parts.push(' ');
          return;
        }

        // Media marker
        if (mediaDiscovery.idByElement.has(node)) {
          const mediaId = mediaDiscovery.idByElement.get(node);
          parts.push(`[IMAGE: ${mediaId}]`);
          return;
        }

        // Math handling inside labels
        const mathResult = trySerializeMathNode(node, localConsumed);
        if (mathResult !== null) {
          parts.push(mathResult);
          return;
        }

        if (isExplicitlyHidden(node)) return;

        for (const child of node.childNodes) {
          walkLabel(child);
        }
      }

      walkLabel(root);
      return normalizeInlineText(parts.join('')).trim();
    }

    function registerInputsForMathFormula(mathEl, inputIds, formulaText) {
      const formulaWrap = safeClosest(mathEl, '.gxst-formula-box-wrap');
      const searchRoots = [mathEl, formulaWrap, container].filter(Boolean);
      const registeredIds = [];

      const findInScopes = (expectedId) => {
        for (const root of searchRoots) {
          const found = findMathJaxInputInRoot(root, expectedId);
          if (found) return found;
        }
        return null;
      };

      // 1. Register inputs & selects referenced in MathML (preserves exact formula order and data-id mapping)
      if (Array.isArray(inputIds)) {
        for (const expectedId of inputIds) {
          const inp = findInScopes(expectedId);
          if (!inp || registeredElements.has(inp)) continue;
          if (isActiveMathJaxFormulaInput(inp)) {
            const preferredId = (inp.id || expectedId || inp.getAttribute('name') || '').trim();
            const fid = registerTextOrNumberField(inp, {
              isMathJaxInput: true,
              preferredFieldId: preferredId,
              formulaContext: formulaText,
            });
            registeredIds.push(fid);
          } else if (isActiveMathJaxFormulaSelect(inp)) {
            const preferredId = (inp.id || expectedId || inp.getAttribute('name') || '').trim();
            const fid = registerDropdownField(inp, null, {
              isMathJaxSelect: true,
              preferredFieldId: preferredId,
              formulaContext: formulaText,
            });
            registeredIds.push(fid);
          }
        }
      }

      // 2. Catch any additional active MathJax inputs or selects nested directly inside `mathEl`
      if (mathEl && typeof mathEl.querySelectorAll === 'function') {
        let nested = [];
        try {
          nested = Array.from(mathEl.querySelectorAll(MATHJAX_CONTROL_SELECTOR));
        } catch {
          nested = [];
        }
        for (const inp of nested) {
          if (registeredElements.has(inp)) continue;
          if (isActiveMathJaxFormulaInput(inp)) {
            const preferredId = (inp.id || inp.getAttribute('name') || '').trim();
            const fid = registerTextOrNumberField(inp, {
              isMathJaxInput: true,
              preferredFieldId: preferredId,
              formulaContext: formulaText,
            });
            registeredIds.push(fid);
          } else if (isActiveMathJaxFormulaSelect(inp)) {
            const preferredId = (inp.id || inp.getAttribute('name') || '').trim();
            const fid = registerDropdownField(inp, null, {
              isMathJaxSelect: true,
              preferredFieldId: preferredId,
              formulaContext: formulaText,
            });
            registeredIds.push(fid);
          }
        }
      }

      return registeredIds;
    }

    /**
     * Try to serialize a math element (`MathJax` v2/v3, `KaTeX`, `<math>`, `<script type="math/...">`).
     * Returns string if handled (even `""` for preview/deduped frames), or `null` if not a math node.
     */
    function trySerializeMathNode(el, visitedSet, registerInputs = false) {
      // 1. MathJax v2 Preview & Assistive MathML duplicates
      if (safeMatches(el, '.MathJax_Preview')) {
        const next = el.nextElementSibling;
        if (
          next &&
          (safeMatches(next, '.MathJax, .MathJax_SVG, .MathJax_Display, .MathJax_SVG_Display') ||
            isMathJaxScript(next))
        ) {
          return '';
        }
        return null;
      }

      if (safeMatches(el, '.MJX_Assistive_MathML')) {
        const prev = el.previousElementSibling;
        if (
          (prev && safeMatches(prev, '.MathJax, .MathJax_SVG, .MathJax_Display, .MathJax_SVG_Display')) ||
          safeClosest(el.parentElement, '.MathJax, .MathJax_SVG, .MathJax_Display, .MathJax_SVG_Display')
        ) {
          return '';
        }
        return null;
      }

      // 2. MathJax v2 <script type="math/mml"> / <script type="math/tex">
      if (el.tagName === 'SCRIPT') {
        if (!isMathJaxScript(el)) {
          return '';
        }
        const type = (el.getAttribute('type') || '').toLowerCase();
        const isDisplay = type.includes('mode=display');

        if (isMathMLScript(el)) {
          const { text, inputIds } = serializeMathMLString(el.textContent || '');
          const frameId = el.id ? `${el.id}-Frame` : '';
          const pairedFrame = frameId ? document.getElementById(frameId) : null;
          if (pairedFrame && !visitedSet.has(pairedFrame)) {
            visitedSet.add(pairedFrame);
          }
          if (registerInputs) {
            registerInputsForMathFormula(pairedFrame || el, inputIds, text);
          }
          if (!text) return '';
          return isDisplay ? `\n${text}\n` : text;
        }

        const tex = (el.textContent || '').trim();
        return wrapFormula(tex, isDisplay);
      }

      // 3. MathJax v2 rendered frame (.MathJax, .MathJax_SVG, .MathJax_Display)
      if (safeMatches(el, '.MathJax, .MathJax_SVG, .MathJax_Display, .MathJax_SVG_Display')) {
        const isDisplayFrame = safeMatches(el, '.MathJax_Display, .MathJax_SVG_Display');
        const pairedScript = findPairedMathJaxScript(el);
        if (pairedScript) {
          visitedSet.add(pairedScript);
          const type = (pairedScript.getAttribute('type') || '').toLowerCase();
          const isDisplay = type.includes('mode=display') || isDisplayFrame;

          if (isMathMLScript(pairedScript)) {
            const { text, inputIds } = serializeMathMLString(pairedScript.textContent || '');
            if (registerInputs) {
              registerInputsForMathFormula(el, inputIds, text);
            }
            if (text) {
              return isDisplay ? `\n${text}\n` : text;
            }
          } else {
            const tex = (pairedScript.textContent || '').trim();
            if (registerInputs) {
              registerInputsForMathFormula(el, [], tex);
            }
            return wrapFormula(tex, isDisplay);
          }
        }

        const mathEl = el.querySelector('math');
        if (mathEl) {
          const collectedIds = [];
          const text = serializeMathMLNode(mathEl, collectedIds);
          if (registerInputs) {
            registerInputsForMathFormula(el, collectedIds, text);
          }
          if (text) {
            return isDisplayFrame ? `\n${text}\n` : text;
          }
        }

        const nestedControls = Array.from(el.querySelectorAll(MATHJAX_CONTROL_SELECTOR)).filter(
          (ctrl) => isActiveMathJaxFormulaInput(ctrl) || isActiveMathJaxFormulaSelect(ctrl)
        );
        if (nestedControls.length > 0) {
          const rawFallbackText = normalizeInlineText(el.textContent || '').trim();
          const registeredIds = registerInputs
            ? registerInputsForMathFormula(el, [], rawFallbackText)
            : nestedControls
                .map((inp) => (inp.id || inp.getAttribute('name') || '').trim())
                .filter(Boolean);
          const markers = registeredIds.map((id) => `[INPUT:${id}]`).join(' ');
          return rawFallbackText ? `${rawFallbackText} ${markers}`.trim() : markers;
        }

        const ann = findTexAnnotation(el);
        if (ann) {
          return wrapFormula(ann, isDisplayFrame);
        }

        // Fallback: if rendered as SVG without TeX/MathML, let inner media marker come through if present
        const innerSvg = el.querySelector('svg');
        if (innerSvg && mediaDiscovery.idByElement.has(innerSvg)) {
          return `[IMAGE: ${mediaDiscovery.idByElement.get(innerSvg)}]`;
        }
        const fallback = normalizeInlineText(el.textContent || '').trim();
        return fallback ? wrapFormula(fallback, false) : '';
      }

      // 4. MathJax v3 (<mjx-container>)
      if (el.tagName.toLowerCase() === 'mjx-container') {
        const isDisplay = el.getAttribute('display') === 'true';
        const mathEl = el.querySelector('math');
        if (mathEl && mathMLContainsInput(mathEl)) {
          const collectedIds = [];
          const text = serializeMathMLNode(mathEl, collectedIds);
          if (registerInputs) {
            registerInputsForMathFormula(el, collectedIds, text);
          }
          return isDisplay ? `\n${text}\n` : text;
        }
        const ann = findTexAnnotation(el) || el.getAttribute('data-tex') || el.getAttribute('data-latex');
        if (ann) {
          return wrapFormula(ann, isDisplay);
        }
        if (mathEl) {
          const serialized = serializeMathMLNode(mathEl);
          return isDisplay ? `\n${serialized}\n` : serialized;
        }
        const innerSvg = el.querySelector('svg');
        if (innerSvg && mediaDiscovery.idByElement.has(innerSvg)) {
          return `[IMAGE: ${mediaDiscovery.idByElement.get(innerSvg)}]`;
        }
        const fallback = normalizeInlineText(el.getAttribute('aria-label') || el.textContent || '').trim();
        return fallback ? wrapFormula(fallback, isDisplay) : '';
      }

      // 5. KaTeX (.katex, .katex-display)
      if (safeMatches(el, '.katex-display, .katex')) {
        const isDisplay = safeMatches(el, '.katex-display');
        const ann = findTexAnnotation(el);
        if (ann) {
          return wrapFormula(ann, isDisplay);
        }
        const mathEl = el.querySelector('math');
        if (mathEl) {
          const serialized = serializeMathMLNode(mathEl);
          return isDisplay ? `\n${serialized}\n` : serialized;
        }
        const fallback = normalizeInlineText(el.textContent || '').trim();
        return fallback ? wrapFormula(fallback, isDisplay) : '';
      }

      // 6. Native MathML <math>
      if ((el.localName || el.tagName).toLowerCase() === 'math') {
        const isDisplay = (el.getAttribute('display') || '').toLowerCase() === 'block';
        const collectedIds = [];
        const serialized = serializeMathMLNode(el, collectedIds);
        if (registerInputs && collectedIds.length > 0) {
          registerInputsForMathFormula(el, collectedIds, serialized);
        }
        return isDisplay ? `\n${serialized}\n` : serialized;
      }

      return null;
    }

    function findAssociatedLabelText(inputEl) {
      // 1. Explicit <label for="id">
      if (inputEl.id) {
        const selector = `label[for="${cssEscape(inputEl.id)}"]`;
        const lbl = container.querySelector(selector) || document.querySelector(selector);
        if (lbl) {
          const text = extractSubtreeLabel(lbl, inputEl);
          if (text) return text;
        }
      }

      // 2. Ancestor <label>
      const parentLabel = safeClosest(inputEl, 'label');
      if (parentLabel) {
        const text = extractSubtreeLabel(parentLabel, inputEl);
        if (text) return text;
      }

      // 3. aria-labelledby
      const labelledBy = (inputEl.getAttribute('aria-labelledby') || '').trim();
      if (labelledBy) {
        const texts = labelledBy
          .split(/\s+/)
          .map((id) => document.getElementById(id))
          .filter(Boolean)
          .map((el) => extractSubtreeLabel(el, inputEl))
          .filter(Boolean);
        if (texts.length > 0) return texts.join(' ');
      }

      // 4. aria-label / title
      const ariaLabel = (inputEl.getAttribute('aria-label') || '').trim();
      if (ariaLabel) return ariaLabel;

      return '';
    }

    function collectMediaIdsInSubtree(root) {
      const ids = [];
      if (!root || typeof root.querySelectorAll !== 'function') return ids;
      if (mediaDiscovery.idByElement.has(root)) {
        ids.push(mediaDiscovery.idByElement.get(root));
      }
      const mediaNodes = root.querySelectorAll('img, svg, canvas');
      for (const m of mediaNodes) {
        if (mediaDiscovery.idByElement.has(m)) {
          ids.push(mediaDiscovery.idByElement.get(m));
        }
      }
      return ids;
    }

    function registerTextOrNumberField(el, opts = {}) {
      if (registeredElements.has(el)) {
        return el.getAttribute('data-qa-field-id') || '';
      }

      const isMathInput = Boolean(opts.isMathJaxInput) || isMathJaxFormulaInput(el);
      const domId = (el.id || '').trim();
      const nameAttr = (el.getAttribute('name') || '').trim();

      let fieldId;
      if (isMathInput) {
        const preferred = String(opts.preferredFieldId || domId || nameAttr || '').trim();
        fieldId = preferred && !fieldById.has(preferred) ? preferred : nextFieldId();
      } else {
        fieldId = nextFieldId();
      }

      el.setAttribute('data-qa-field-id', fieldId);
      registeredElements.add(el);
      consumedNodes.add(el);

      fieldElementMap[fieldId] = el;
      if (domId && !fieldElementMap[domId]) {
        fieldElementMap[domId] = el;
      }
      if (nameAttr && !fieldElementMap[nameAttr]) {
        fieldElementMap[nameAttr] = el;
      }

      const isTextarea = el.tagName === 'TEXTAREA';
      const { isNumeric, numericLocale } = isTextarea
        ? { isNumeric: false, numericLocale: undefined }
        : detectNumericInput(el);

      const rawMaxLen = el.getAttribute('maxlength');
      const parsedMaxLen = rawMaxLen !== null && rawMaxLen !== '' ? Number(rawMaxLen) : null;
      const maxLength = Number.isFinite(parsedMaxLen) && parsedMaxLen >= 0 ? parsedMaxLen : null;

      let label = findAssociatedLabelText(el);
      const formulaContext = typeof opts.formulaContext === 'string' ? opts.formulaContext.trim() : '';
      if (formulaContext) {
        if (!label) {
          label = `Formula: ${formulaContext}`;
        } else if (!label.includes(formulaContext)) {
          label = `${label} (Formula: ${formulaContext})`;
        }
      }

      const context = { before: '', after: '' };
      if (formulaContext) {
        context.formula = formulaContext;
        const token = `[INPUT:${fieldId}]`;
        const tokIdx = formulaContext.indexOf(token);
        if (tokIdx !== -1) {
          context.before = formulaContext.slice(0, tokIdx).trim();
          context.after = formulaContext.slice(tokIdx + token.length).trim();
        }
      }

      const field = {
        fieldId,
        type: isTextarea ? 'textarea' : isNumeric ? 'number' : 'text',
        tagName: el.tagName.toLowerCase(),
        inputType: isTextarea ? 'textarea' : (el.getAttribute('type') || 'text').toLowerCase(),
        name: nameAttr,
        domId,
        value: typeof el.value === 'string' ? el.value : '',
        placeholder: el.getAttribute('placeholder') || '',
        maxLength,
        label,
        units: { before: '', after: '' },
        context,
        disabled: Boolean(el.disabled),
        readOnly: Boolean(el.readOnly),
      };

      if (isMathInput) {
        field.isMathJaxInput = true;
      }
      if (numericLocale) {
        field.numericLocale = numericLocale;
      }

      fields.push(field);
      fieldById.set(fieldId, field);
      return fieldId;
    }

    /**
     * Extract and normalize text for a dropdown `<option>` or custom option item
     * (`.ykl-select__option`, `[role="option"]`, etc.) without skipping hidden menus.
     * Decodes custom-font text nodes via `window.__YK_QA__.normalizer.getNormalizedTextForNode`.
     */
    function extractDropdownOptionText(optEl) {
      if (!optEl) return '';
      if (optEl.tagName === 'OPTION') {
        const parts = [];
        for (const child of optEl.childNodes) {
          if (child.nodeType === Node.TEXT_NODE) {
            parts.push(getNormalizedTextNodeValue(child));
          } else if (child.nodeType === Node.ELEMENT_NODE && !isIgnoredElement(child)) {
            parts.push(child.textContent || '');
          }
        }
        const raw = parts.length > 0 ? parts.join('') : optEl.textContent || '';
        return normalizeInlineText(raw).trim();
      }

      const localConsumed = new WeakSet();
      const parts = [];

      function walkOption(node) {
        if (!node || localConsumed.has(node)) return;
        if (node.nodeType === Node.TEXT_NODE) {
          parts.push(getNormalizedTextNodeValue(node));
          return;
        }
        if (node.nodeType !== Node.ELEMENT_NODE) return;
        if (isIgnoredElement(node)) return;
        if (node.tagName === 'BR') {
          parts.push(' ');
          return;
        }
        // Skip only genuine inline decoy children explicitly hidden inside the option itself
        // (do NOT skip because a parent menu is display:none or visibility:hidden)
        if (node !== optEl && (node.hidden || (node.style && node.style.display === 'none'))) {
          return;
        }
        if (mediaDiscovery.idByElement.has(node)) {
          parts.push(`[IMAGE: ${mediaDiscovery.idByElement.get(node)}]`);
          return;
        }
        const mathResult = trySerializeMathNode(node, localConsumed);
        if (mathResult !== null) {
          parts.push(mathResult);
          return;
        }
        for (const child of node.childNodes) {
          walkOption(child);
        }
      }

      walkOption(optEl);
      return normalizeInlineText(parts.join('')).trim();
    }

    function collectCustomOptionElements(wrapperEl, linkedListbox) {
      const seen = new Set();
      const rawCandidates = [];

      const collectFrom = (root) => {
        if (!root || typeof root.querySelectorAll !== 'function') return;
        const nodes = root.querySelectorAll(CUSTOM_DROPDOWN_OPTION_SELECTOR);
        for (const node of nodes) {
          if (node === wrapperEl || seen.has(node)) continue;
          if (isIgnoredElement(node)) continue;
          // Avoid picking a container that wraps nested option items
          if (node.querySelector(CUSTOM_DROPDOWN_OPTION_SELECTOR)) continue;
          seen.add(node);
          rawCandidates.push(node);
        }
      };

      collectFrom(wrapperEl);
      if (linkedListbox && linkedListbox !== wrapperEl) {
        collectFrom(linkedListbox);
      }

      return rawCandidates;
    }

    /**
     * Extract the surrounding sentence for a dropdown widget from its nearest
     * enclosing sentence block (`div, p, li, tr, td`), replacing the dropdown
     * widget itself (and any sibling controls) with `___`.
     */
    function extractSurroundingSentenceForDropdown(anchorEl) {
      if (!anchorEl || !anchorEl.parentElement) return '';
      const sentenceBlock = safeClosest(
        anchorEl.parentElement,
        'div, p, li, tr, td, dd, dt, blockquote, figcaption'
      );
      if (!sentenceBlock) return '';
      if (sentenceBlock !== container && !container.contains(sentenceBlock)) return '';

      const localConsumed = new WeakSet();
      const parts = [];

      function walkSentence(node) {
        if (!node || localConsumed.has(node)) return;
        if (node === anchorEl) {
          parts.push(' ___ ');
          return;
        }
        if (node.nodeType === Node.TEXT_NODE) {
          parts.push(getNormalizedTextNodeValue(node));
          return;
        }
        if (node.nodeType !== Node.ELEMENT_NODE) return;
        if (isIgnoredElement(node)) return;

        if (
          safeMatches(node, CUSTOM_DROPDOWN_WRAPPER_SELECTOR) ||
          node.tagName === 'SELECT' ||
          node.tagName === 'TEXTAREA' ||
          (node.tagName === 'INPUT' &&
            !['hidden', 'submit', 'button', 'reset', 'image'].includes(
              (node.getAttribute('type') || 'text').toLowerCase()
            ))
        ) {
          parts.push(' ___ ');
          return;
        }

        if (node.tagName === 'BR') {
          parts.push(' ');
          return;
        }
        if (mediaDiscovery.idByElement.has(node)) {
          parts.push(`[IMAGE: ${mediaDiscovery.idByElement.get(node)}]`);
          return;
        }
        const mathResult = trySerializeMathNode(node, localConsumed);
        if (mathResult !== null) {
          parts.push(mathResult);
          return;
        }
        if (isExplicitlyHidden(node)) return;

        for (const child of node.childNodes) {
          walkSentence(child);
        }
      }

      walkSentence(sentenceBlock);
      const text = normalizeInlineText(parts.join(''))
        .replace(/\s+([.,;:!?])/g, '$1')
        .trim();
      if (!text || text === '___') return '';
      if (sentenceBlock === container && text.length > 320) return '';
      return text.length > 360 ? `${text.slice(0, 357).trim()}...` : text;
    }

    function registerDropdownField(rootEl, customWrapperKind = null, opts = {}) {
      // If called directly on a <select> nested inside a tight `.ykl-select` widget,
      // attach attributes strictly to `.ykl-select` (never to a sentence parent <div>).
      if (rootEl && rootEl.tagName === 'SELECT' && !opts.isMathJaxSelect) {
        const yklWrap = safeClosest(rootEl, '.ykl-select');
        if (yklWrap && yklWrap !== container && !hasNonDropdownContent(yklWrap)) {
          rootEl = yklWrap;
          customWrapperKind = customWrapperKind || 'ykl-select';
        }
      }

      if (registeredElements.has(rootEl)) {
        return rootEl.getAttribute('data-qa-field-id') || '';
      }

      const isCustom = Boolean(customWrapperKind);
      const isMathSelect = Boolean(opts.isMathJaxSelect) || isMathJaxFormulaSelect(rootEl);

      const selectEl =
        rootEl.tagName === 'SELECT' ? rootEl : findAssociatedHiddenSelect(rootEl, consumedNodes);
      const hiddenInputEl =
        isCustom && rootEl.tagName !== 'SELECT' ? rootEl.querySelector('input[type="hidden"]') : null;
      const linkedListbox = isCustom ? findLinkedListboxForDropdown(rootEl) : null;

      let fieldId;
      if (isMathSelect) {
        const preferred = String(
          opts.preferredFieldId ||
            (selectEl && selectEl.id) ||
            rootEl.id ||
            (selectEl && selectEl.getAttribute('name')) ||
            ''
        ).trim();
        fieldId = preferred && !fieldById.has(preferred) ? preferred : nextFieldId();
      } else {
        fieldId = nextFieldId();
      }

      // Mark primary element once and consume all linked/nested dropdown internals to prevent duplication
      rootEl.setAttribute('data-qa-field-id', fieldId);
      registeredElements.add(rootEl);
      consumedNodes.add(rootEl);
      fieldElementMap[fieldId] = rootEl;
      if (selectEl) {
        registeredElements.add(selectEl);
        if (selectEl !== rootEl) {
          selectEl.setAttribute('data-qa-select-id', fieldId);
        }
        if (selectEl.id && !fieldElementMap[selectEl.id]) {
          fieldElementMap[selectEl.id] = rootEl;
        }
        const selName = (selectEl.getAttribute('name') || '').trim();
        if (selName && !fieldElementMap[selName]) {
          fieldElementMap[selName] = rootEl;
        }
      }
      if (isCustom) {
        rootEl.setAttribute('data-qa-select-wrapper', 'custom-dropdown');
      }
      if (selectEl && selectEl !== rootEl) {
        consumedNodes.add(selectEl);
      }
      if (hiddenInputEl && hiddenInputEl !== rootEl) {
        consumedNodes.add(hiddenInputEl);
      }
      if (linkedListbox && linkedListbox !== rootEl && !rootEl.contains(linkedListbox)) {
        consumedNodes.add(linkedListbox);
      }

      const customOptionEls = isCustom ? collectCustomOptionElements(rootEl, linkedListbox) : [];
      for (const optEl of customOptionEls) {
        consumedNodes.add(optEl);
      }

      // Build normalized option list from native <select> and/or custom option items (even when menu is closed)
      const nativeOptionEls = selectEl
        ? Array.from(selectEl.options || selectEl.querySelectorAll('option'))
        : [];

      let rawOptions = [];
      if (nativeOptionEls.length > 0) {
        const leadingBlankNative =
          nativeOptionEls.length === customOptionEls.length + 1 &&
          (nativeOptionEls[0].value ?? '') === '' &&
          extractDropdownOptionText(nativeOptionEls[0]) === '';
        const customByValue = new Map();
        for (const cEl of customOptionEls) {
          const cVal =
            cEl.getAttribute('data-value') ??
            cEl.getAttribute('data-id') ??
            cEl.getAttribute('value') ??
            '';
          if (cVal !== '' && !customByValue.has(cVal)) {
            customByValue.set(cVal, cEl);
          }
        }

        rawOptions = nativeOptionEls.map((opt, idx) => {
          let text = extractDropdownOptionText(opt);
          const optVal = opt.value ?? '';
          let pairedCustom = optVal !== '' ? customByValue.get(optVal) || null : null;
          if (!pairedCustom && customOptionEls.length === nativeOptionEls.length) {
            pairedCustom = customOptionEls[idx];
          } else if (!pairedCustom && leadingBlankNative && idx > 0) {
            pairedCustom = customOptionEls[idx - 1];
          }
          if (pairedCustom) {
            const customText = extractDropdownOptionText(pairedCustom);
            if (customText) {
              text = customText;
            }
          }
          return {
            value: optVal,
            text,
            selected: Boolean(opt.selected),
            disabled: Boolean(opt.disabled),
          };
        });
      } else if (customOptionEls.length > 0) {
        rawOptions = customOptionEls.map((optEl) => {
          const text = extractDropdownOptionText(optEl);
          const rawVal =
            optEl.getAttribute('data-value') ??
            optEl.getAttribute('data-id') ??
            optEl.getAttribute('value') ??
            '';
          const selected =
            optEl.getAttribute('aria-selected') === 'true' ||
            safeMatches(optEl, '.selected, .active, .is-selected, .ykl-select__option--selected');
          const disabled =
            Boolean(optEl.disabled) ||
            optEl.getAttribute('aria-disabled') === 'true' ||
            safeMatches(optEl, '.disabled, .is-disabled');
          return {
            value: rawVal,
            text,
            selected,
            disabled,
          };
        });
      }

      // Filter out completely blank placeholder options unless all options are blank
      const nonEmptyOptions = rawOptions.filter((o) => o.value !== '' || o.text !== '');
      const filteredOptions = nonEmptyOptions.length > 0 ? nonEmptyOptions : rawOptions;
      const options = filteredOptions.map((o, idx) => ({
        index: idx,
        value: o.value,
        text: o.text,
        selected: o.selected,
        disabled: o.disabled,
      }));

      const triggerEl = isCustom
        ? rootEl.querySelector(CUSTOM_DROPDOWN_TRIGGER_SELECTOR) || rootEl
        : null;
      const selectedOpt = options.find((o) => o.selected);
      const currentValue =
        (selectEl && typeof selectEl.value === 'string' ? selectEl.value : '') ||
        (hiddenInputEl && typeof hiddenInputEl.value === 'string' ? hiddenInputEl.value : '') ||
        (selectedOpt ? selectedOpt.value || selectedOpt.text : '') ||
        (triggerEl && triggerEl !== rootEl ? extractDropdownOptionText(triggerEl) : '');

      const name =
        (selectEl && selectEl.getAttribute('name')) ||
        (hiddenInputEl && hiddenInputEl.getAttribute('name')) ||
        rootEl.getAttribute('name') ||
        rootEl.getAttribute('data-name') ||
        '';
      const domId = (selectEl && selectEl.id) || rootEl.id || '';
      const disabled = Boolean(
        (selectEl && selectEl.disabled) ||
          rootEl.disabled ||
          rootEl.getAttribute('aria-disabled') === 'true' ||
          safeMatches(rootEl, '.disabled, .is-disabled')
      );
      let label =
        (selectEl ? findAssociatedLabelText(selectEl) : '') || findAssociatedLabelText(rootEl);
      const formulaContext = typeof opts.formulaContext === 'string' ? opts.formulaContext.trim() : '';
      if (formulaContext) {
        if (!label) {
          label = `Formula: ${formulaContext}`;
        } else if (!label.includes(formulaContext)) {
          label = `${label} (Formula: ${formulaContext})`;
        }
      }

      const sentenceContext = !formulaContext
        ? extractSurroundingSentenceForDropdown(rootEl)
        : '';
      if (!label && sentenceContext) {
        label = sentenceContext;
      }

      const context = { before: '', after: '' };
      if (formulaContext) {
        context.formula = formulaContext;
      }
      if (sentenceContext) {
        context.sentence = sentenceContext;
      }

      selectFieldMap[fieldId] = {
        fieldId,
        isCustom,
        customWrapper: customWrapperKind,
        wrapperEl: isCustom ? rootEl : null,
        selectEl: selectEl || null,
        hiddenInputEl: hiddenInputEl || null,
        listboxEl: linkedListbox || null,
      };

      const field = {
        fieldId,
        type: 'select',
        tagName: rootEl.tagName.toLowerCase(),
        name,
        domId,
        value: currentValue,
        multiple: Boolean(selectEl && selectEl.multiple),
        customWrapper: customWrapperKind,
        hasNativeSelect: Boolean(selectEl),
        hasHiddenInput: Boolean(hiddenInputEl),
        options,
        label,
        context,
        disabled,
      };
      if (isMathSelect) {
        field.isMathJaxSelect = true;
      }

      fields.push(field);
      fieldById.set(fieldId, field);
      return fieldId;
    }

    function registerRadioInput(inputEl) {
      const fieldId = nextFieldId();
      inputEl.setAttribute('data-qa-field-id', fieldId);

      const name = (inputEl.getAttribute('name') || '').trim();
      let groupKey;
      if (name) {
        groupKey = `name:${name}`;
      } else {
        const sharedContainer =
          safeClosest(inputEl, '[role="radiogroup"], fieldset, ul, ol, .gxs-answer-select') ||
          inputEl.parentElement ||
          container;
        let anonId = anonRadioGroupIds.get(sharedContainer);
        if (!anonId) {
          anonId = `anon_${radioGroupCounter}`;
          anonRadioGroupIds.set(sharedContainer, anonId);
        }
        groupKey = `container:${anonId}`;
      }

      let group = radioGroupByKey.get(groupKey);
      if (!group) {
        const groupId = `radio_group_${radioGroupCounter++}`;
        const fieldset = safeClosest(inputEl, 'fieldset');
        const legend = fieldset ? fieldset.querySelector('legend') : null;
        group = {
          fieldId: groupId,
          groupId,
          type: 'radio',
          name,
          label: legend ? extractSubtreeLabel(legend) : '',
          options: [],
        };
        radioGroupByKey.set(groupKey, group);
        fields.push(group);
      }

      const optionEntry = {
        fieldId,
        value: inputEl.getAttribute('value') ?? inputEl.value ?? '',
        label: findAssociatedLabelText(inputEl),
        checked: Boolean(inputEl.checked),
        disabled: Boolean(inputEl.disabled),
      };
      group.options.push(optionEntry);
      fieldById.set(fieldId, optionEntry);

      return { fieldId, checked: optionEntry.checked };
    }

    function registerCheckboxInput(inputEl) {
      const fieldId = nextFieldId();
      inputEl.setAttribute('data-qa-field-id', fieldId);

      const name = inputEl.getAttribute('name') || '';
      const pipeIdx = name.indexOf('|');
      const groupKey = pipeIdx > 0 ? name.slice(0, pipeIdx) : '';

      const field = {
        fieldId,
        type: 'checkbox',
        tagName: 'input',
        name,
        domId: inputEl.id || '',
        groupKey,
        value: inputEl.getAttribute('value') ?? inputEl.value ?? 'on',
        label: findAssociatedLabelText(inputEl),
        checked: Boolean(inputEl.checked),
        disabled: Boolean(inputEl.disabled),
      };

      fields.push(field);
      fieldById.set(fieldId, field);
      return { fieldId, checked: field.checked };
    }

    function registerRichEditorField(el) {
      const fieldId = nextFieldId();
      el.setAttribute('data-qa-field-id', fieldId);

      let editorKind = 'contenteditable';
      let currentValue = '';
      if (isMathQuillEditor(el)) {
        editorKind = 'mathquill';
        const rootBlock = el.querySelector('.mq-root-block');
        currentValue = normalizeInlineText(
          (rootBlock && rootBlock.textContent) || el.textContent || ''
        ).trim();
      } else if (el.tagName.toLowerCase() === 'math-field') {
        editorKind = 'mathlive';
        currentValue = typeof el.value === 'string' ? el.value : (el.textContent || '').trim();
      } else if (safeMatches(el, '.ql-editor')) {
        editorKind = 'quill';
        currentValue = normalizeBlockText(el.innerText || el.textContent || '');
      } else if (isCustomMathEditor(el)) {
        editorKind = 'formula_box';
        currentValue = normalizeInlineText(el.textContent || '').trim();
      } else {
        currentValue = normalizeBlockText(el.innerText || el.textContent || '');
      }

      const isMath = editorKind === 'mathquill' || editorKind === 'mathlive' || editorKind === 'formula_box';
      const field = {
        fieldId,
        type: isMath ? 'math_editor' : 'contenteditable',
        editorKind,
        tagName: el.tagName.toLowerCase(),
        domId: el.id || '',
        value: currentValue,
        placeholder: el.getAttribute('data-placeholder') || el.getAttribute('placeholder') || '',
        label: findAssociatedLabelText(el),
        context: { before: '', after: '' },
        disabled: el.getAttribute('aria-disabled') === 'true',
      };

      fields.push(field);
      fieldById.set(fieldId, field);
      return fieldId;
    }

    function registerClickableWidget(el) {
      const fieldId = nextFieldId();
      el.setAttribute('data-qa-field-id', fieldId);

      const role = (el.getAttribute('role') || (el.tagName === 'BUTTON' ? 'button' : 'clickable')).toLowerCase();
      const selected =
        el.getAttribute('aria-pressed') === 'true' ||
        el.getAttribute('aria-selected') === 'true' ||
        el.getAttribute('aria-checked') === 'true' ||
        safeMatches(el, '.selected, .active, .is-selected');

      const groupEl = safeClosest(el, '[role="radiogroup"], [role="listbox"], [role="group"]');
      let groupId = null;
      if (groupEl) {
        let existingClickGroupId = clickGroupIds.get(groupEl);
        if (!existingClickGroupId) {
          existingClickGroupId = groupEl.id || `click_group_${fields.length}`;
          clickGroupIds.set(groupEl, existingClickGroupId);
        }
        groupId = existingClickGroupId;
      }

      const label = extractSubtreeLabel(el) || (el.getAttribute('aria-label') || '').trim();
      const field = {
        fieldId,
        type: 'clickable',
        role,
        groupId,
        domId: el.id || '',
        value: el.getAttribute('data-value') || el.getAttribute('value') || label,
        label,
        selected,
        disabled: Boolean(el.disabled) || el.getAttribute('aria-disabled') === 'true',
      };

      fields.push(field);
      fieldById.set(fieldId, field);
      return { fieldId, label };
    }

    function registerDragItem(el, opts = {}) {
      const dragId = nextDragId();
      el.setAttribute('data-qa-drag-id', dragId);

      const answerBox = safeClosest(el, '.answer-box');
      const boxId = (answerBox && answerBox.id) || opts.boxId || el.getAttribute('data-boxid') || '';
      const resolvedBoxEl = answerBox || (boxId ? document.getElementById(boxId) : null);
      const infinite =
        opts.infinite !== undefined
          ? Boolean(opts.infinite)
          : Boolean(
              resolvedBoxEl &&
                resolvedBoxEl.classList &&
                resolvedBoxEl.classList.contains('infinite-answers')
            );
      const reusable = opts.reusable !== undefined ? Boolean(opts.reusable) : infinite;

      const label = extractSubtreeLabel(el);
      const rawText = normalizeInlineText(el.textContent || '').trim();
      const mediaIds = collectMediaIdsInSubtree(el);
      const nativeDataId = el.getAttribute('data-id');
      const dataId = nativeDataId !== null && nativeDataId !== '' ? nativeDataId : el.id || '';

      const item = {
        dragId,
        kind: opts.kind || 'draggable',
        dataId,
        label,
        boxId,
        groupId: opts.groupId || boxId || '',
        infinite,
        reusable,
        order: typeof opts.order === 'number' ? opts.order : dragItems.length,
        mediaIds,
      };
      if (opts.placedInDropId) {
        item.placedInDropId = opts.placedInDropId;
      }

      dragItems.push(item);
      dragItemMap[dragId] = {
        dragId,
        dataId,
        boxId,
        label,
        rawText,
        infinite,
        reusable,
        kind: item.kind,
      };
      return item;
    }

    function registerDropZone(el) {
      const dropId = nextDropId();
      el.setAttribute('data-qa-drop-id', dropId);

      const hiddenInput =
        el.querySelector('input[type="hidden"][name$="|dnd"]') || el.querySelector('input[type="hidden"]');
      const name = (hiddenInput && hiddenInput.getAttribute('name')) || el.getAttribute('name') || '';
      const currentValue = (hiddenInput && hiddenInput.value) || el.getAttribute('data-value') || '';
      const boxId = el.getAttribute('data-boxid') || '';

      // Check if an answer tile was already dropped inside this dropzone
      let currentDragId = null;
      let currentLabel = '';
      const placedOption = el.querySelector('.gxs-dnd-option, [draggable="true"]');
      if (placedOption && placedOption !== el) {
        consumedNodes.add(placedOption);
        const placedItem = registerDragItem(placedOption, {
          kind: 'draggable',
          boxId,
          placedInDropId: dropId,
        });
        currentDragId = placedItem.dragId;
        currentLabel = placedItem.label;
      }

      const zone = {
        dropId,
        kind: 'dropzone',
        domId: el.id || '',
        name,
        boxId,
        label: (el.getAttribute('aria-label') || el.getAttribute('data-label') || '').trim(),
        context: { before: '', after: '' },
        currentValue,
        currentDragId,
        currentLabel,
      };

      dropZones.push(zone);
      dropById.set(dropId, zone);
      dropZoneMap[dropId] = {
        dropId,
        boxId,
        name,
        domId: zone.domId,
        kind: zone.kind,
      };
      return dropId;
    }

    function registerSortableList(listEl) {
      const dropId = nextDropId();
      listEl.setAttribute('data-qa-drop-id', dropId);

      const groupId = listEl.id || dropId;
      // Pick direct sortable items (e.g., <li> or children with data-id / .ui-sortable-handle)
      const directItems = Array.from(listEl.children).filter(
        (ch) => ch.nodeType === Node.ELEMENT_NODE && !isIgnoredElement(ch) && !isExplicitlyHidden(ch)
      );

      const itemIds = [];
      const renderedLines = [];
      directItems.forEach((itemEl, idx) => {
        consumedNodes.add(itemEl);
        const dragItem = registerDragItem(itemEl, {
          kind: 'sortable',
          groupId,
          infinite: false,
          reusable: false,
          order: idx,
        });
        itemIds.push(dragItem.dragId);
        renderedLines.push(`${idx + 1}. [${dragItem.dragId}: ${dragItem.label}]`);
      });

      const zone = {
        dropId,
        kind: 'sortable_list',
        domId: listEl.id || '',
        name: listEl.getAttribute('data-name') || '',
        boxId: groupId,
        label: (listEl.getAttribute('aria-label') || '').trim(),
        context: { before: '', after: '' },
        itemIds,
      };

      dropZones.push(zone);
      dropById.set(dropId, zone);
      dropZoneMap[dropId] = {
        dropId,
        boxId: zone.boxId,
        name: zone.name,
        domId: zone.domId,
        kind: zone.kind,
      };

      return `\n[SORTABLE ${dropId}]\n${renderedLines.join('\n')}\n`;
    }

    /**
     * Serialize an HTML `<table>` into a clean Markdown table while registering
     * all inline controls, dropzones, formulas, and images inside its cells.
     */
    function serializeTable(tableEl) {
      // Collect rows belonging directly to this table (avoid flattening nested tables prematurely)
      const rows = [];
      const sections = Array.from(tableEl.children);
      for (const sec of sections) {
        if (sec.tagName === 'TR') {
          rows.push(sec);
        } else if (sec.tagName === 'THEAD' || sec.tagName === 'TBODY' || sec.tagName === 'TFOOT') {
          for (const tr of sec.children) {
            if (tr.tagName === 'TR') rows.push(tr);
          }
        }
      }

      if (rows.length === 0) return '';

      const grid = [];
      const cellFieldRefs = []; // { row, col, fieldIds, dropIds }
      let maxCols = 0;

      rows.forEach((tr, rowIdx) => {
        const cells = Array.from(tr.children).filter((c) => c.tagName === 'TD' || c.tagName === 'TH');
        const rowValues = [];
        let colIdx = 0;

        for (const cell of cells) {
          const beforeFieldIdCount = fieldById.size;
          const beforeDropCount = dropZones.length;

          const rawCellText = walkChildren(cell, { inTableCell: true });
          const cleanCell = normalizeInlineText(rawCellText)
            .replace(/\|/g, '\\|')
            .trim();

          const newFieldIds = Array.from(fieldById.keys()).slice(beforeFieldIdCount);
          const newDropIds = [];
          for (let i = beforeDropCount; i < dropZones.length; i++) {
            newDropIds.push(dropZones[i].dropId);
          }
          if (newFieldIds.length > 0 || newDropIds.length > 0) {
            cellFieldRefs.push({ row: rowIdx, col: colIdx, fieldIds: newFieldIds, dropIds: newDropIds });
          }

          const colspan = Math.max(1, parseInt(cell.getAttribute('colspan') || '1', 10) || 1);
          rowValues.push(cleanCell);
          for (let k = 1; k < colspan; k++) {
            rowValues.push('');
          }
          colIdx += colspan;
        }

        if (rowValues.length > maxCols) maxCols = rowValues.length;
        grid.push(rowValues);
      });

      if (maxCols === 0) return '';

      // Pad rows to uniform column count
      for (const row of grid) {
        while (row.length < maxCols) {
          row.push('');
        }
      }

      // Attach table header context to fields/dropzones inside cells
      const headerRow = grid.length > 1 ? grid[0] : null;
      for (const ref of cellFieldRefs) {
        const colHeader = headerRow && ref.row > 0 ? headerRow[ref.col] || '' : '';
        const rowHeader = ref.col > 0 ? grid[ref.row][0] || '' : '';
        const tableCtx = {
          row: ref.row,
          col: ref.col,
          columnHeader: colHeader,
          rowHeader: rowHeader && !/\[\[(field|drop)_\d+\]\]/.test(rowHeader) ? rowHeader : '',
        };
        for (const fid of ref.fieldIds) {
          const f = fieldById.get(fid);
          if (f) f.tableContext = tableCtx;
        }
        for (const did of ref.dropIds) {
          const d = dropById.get(did);
          if (d) d.tableContext = tableCtx;
        }
      }

      // Format Markdown table
      const mdLines = [];
      mdLines.push(`| ${grid[0].join(' | ')} |`);
      if (grid.length > 1) {
        mdLines.push(`| ${grid[0].map(() => '---').join(' | ')} |`);
        for (let r = 1; r < grid.length; r++) {
          mdLines.push(`| ${grid[r].join(' | ')} |`);
        }
      }

      return `\n${mdLines.join('\n')}\n`;
    }

    function isBlockBreakElement(el) {
      if (!BLOCK_TAG_NAMES.has(el.tagName)) {
        return false;
      }
      // Inline-styled divs (e.g. inline-block widgets) should not force line breaks
      const cs = safeGetComputedStyle(el);
      if (cs && (cs.display === 'inline' || cs.display === 'inline-block' || cs.display === 'inline-flex')) {
        return false;
      }
      return true;
    }

    function walkNode(node, ctx) {
      if (!node || consumedNodes.has(node)) return '';

      if (node.nodeType === Node.TEXT_NODE) {
        const val = node.nodeValue || '';
        return ctx.inTableCell ? val.replace(/[\r\n]+/g, ' ') : val;
      }

      if (node.nodeType !== Node.ELEMENT_NODE) {
        return '';
      }

      if (isIgnoredElement(node)) {
        return '';
      }

      // 1. Math elements (handled before hidden checks because <script type="math/..."> is non-rendered!)
      const mathOut = trySerializeMathNode(node, consumedNodes, true);
      if (mathOut !== null) {
        return mathOut;
      }

      // 2. Skip genuinely hidden elements (closed dropdown menus inside a visible custom wrapper
      //    are handled inside `registerDropdownField` without skipping their options).
      if (isExplicitlyHidden(node)) {
        return '';
      }

      // 2b. Standalone MathJax formula inputs & selects (e.g. inside .gxst-formula-box-wrap without .MathJax)
      if (isMathJaxFormulaInput(node)) {
        if (!isActiveMathJaxFormulaInput(node)) {
          return '';
        }
        const fieldId = registerTextOrNumberField(node, { isMathJaxInput: true });
        return `[INPUT:${fieldId}]`;
      }

      if (isMathJaxFormulaSelect(node)) {
        if (!isActiveMathJaxFormulaSelect(node)) {
          return '';
        }
        const fieldId = registerDropdownField(node, null, { isMathJaxSelect: true });
        return `[[${fieldId}]]`;
      }

      // 3. Custom dropdown widgets (`.ykl-select`, `[role="combobox"]`, `.gxs-select`, `.custom-select`,
      //    or tight containers holding a trigger + options list). Registered ONCE and linked to any
      //    underlying hidden `<select>` / `<input type="hidden">`.
      //    Safety guard: NEVER collapse an element that contains `.gxs-text` or non-dropdown prose.
      const customDropdownKind = getCustomDropdownKind(node, container);
      if (customDropdownKind && !hasNonDropdownContent(node)) {
        const fieldId = registerDropdownField(node, customDropdownKind);
        return `[[${fieldId}]]`;
      }

      // 4. Native form controls
      if (node.tagName === 'SELECT') {
        const fieldId = registerDropdownField(node, null);
        return `[[${fieldId}]]`;
      }

      if (node.tagName === 'INPUT') {
        const type = (node.getAttribute('type') || 'text').toLowerCase();
        if (type === 'hidden' || type === 'submit' || type === 'button' || type === 'reset' || type === 'image') {
          return '';
        }
        if (type === 'radio') {
          const { fieldId, checked } = registerRadioInput(node);
          return `${checked ? '(x)' : '( )'} [[${fieldId}]] `;
        }
        if (type === 'checkbox') {
          const { fieldId, checked } = registerCheckboxInput(node);
          return `${checked ? '[x]' : '[ ]'} [[${fieldId}]] `;
        }
        if (isNativeTextLikeInput(node)) {
          const fieldId = registerTextOrNumberField(node);
          return `[[${fieldId}]]`;
        }
        return '';
      }

      if (isNativeTextLikeInput(node)) {
        const fieldId = registerTextOrNumberField(node);
        return `[[${fieldId}]]`;
      }

      // 5. Contenteditable & rich math editors (MathQuill, Quill, MathLive, etc.)
      if (isContentEditableControl(node)) {
        const fieldId = registerRichEditorField(node);
        return `[[${fieldId}]]`;
      }

      // 6. YaKlass DnD dropzone (`.gxs-dnd-field`) & generic dropzones (inline!)
      if (isYaKlassDndField(node) || isGenericDropZone(node)) {
        const dropId = registerDropZone(node);
        return `[[${dropId}]]`;
      }

      // 7. Sortable lists (`.ui-sortable`, etc.)
      if (isSortableList(node)) {
        return registerSortableList(node);
      }

      // 8. Draggable source items (`.gxs-dnd-option`, `[draggable="true"]`, `.ui-draggable`)
      if (isGenericDraggable(node)) {
        const item = registerDragItem(node, { kind: 'draggable' });
        const displayLabel = item.label || (item.mediaIds.length > 0 ? item.mediaIds.map((m) => `[IMAGE: ${m}]`).join(' ') : item.dataId);
        return ` [${item.dragId}: ${displayLabel}] `;
      }

      // 9. Clickable tile/button choice widgets
      if (isClickableChoiceWidget(node, container)) {
        const { fieldId, label } = registerClickableWidget(node);
        return ` [[${fieldId}]] ${label} `;
      }

      // 10. Media elements (`<img>`, `<svg>`, `<canvas>`)
      if (mediaDiscovery.idByElement.has(node)) {
        const mediaId = mediaDiscovery.idByElement.get(node);
        if (node.tagName === 'IMG' && isFormulaImage(node)) {
          const formulaText = (
            node.getAttribute('data-tex') ||
            node.getAttribute('data-latex') ||
            node.getAttribute('alt') ||
            node.getAttribute('title') ||
            ''
          ).trim();
          if (formulaText) {
            return ` ${wrapFormula(formulaText, false)} [IMAGE: ${mediaId}] `;
          }
        }
        return `[IMAGE: ${mediaId}]`;
      }

      // 11. Tables -> Markdown table
      if (node.tagName === 'TABLE') {
        return serializeTable(node);
      }

      // 12. Line breaks
      if (node.tagName === 'BR') {
        return ctx.inTableCell ? ' ' : '\n';
      }

      // 13. Skip decorative empty `.select-check` spans inside YaKlass radio/checkbox labels
      if (safeMatches(node, '.select-check')) {
        return '';
      }

      // 14. List items -> clean compact bullet prefix
      if (node.tagName === 'LI') {
        const inner = walkChildren(node, ctx).trim();
        if (!inner) return '';
        return ctx.inTableCell ? `${inner} ` : `\n- ${inner}`;
      }

      // 15. Answer box header formatting
      if (safeMatches(node, '.answer-box-header')) {
        const headerText = normalizeInlineText(node.textContent || '').trim();
        return headerText ? `\n${headerText}:\n` : '';
      }

      // 16. General container element
      const inner = walkChildren(node, ctx);
      if (!ctx.inTableCell && isBlockBreakElement(node)) {
        return `\n${inner}\n`;
      }
      return inner;
    }

    function walkChildren(el, ctx) {
      let out = '';
      for (const child of el.childNodes) {
        out += walkNode(child, ctx);
      }
      return out;
    }

    const rawPrompt = walkChildren(container, { inTableCell: false });
    const promptText = normalizeBlockText(rawPrompt);

    // Safety net: ensure no active MathJax / formula-box input or select inside `container` was missed
    try {
      const strayMathControls = container.querySelectorAll(MATHJAX_CONTROL_SELECTOR);
      for (const ctrl of strayMathControls) {
        if (registeredElements.has(ctrl)) continue;
        if (isInsideIgnoredChrome(ctrl, container)) continue;

        const isInput = isActiveMathJaxFormulaInput(ctrl);
        const isSelect = !isInput && isActiveMathJaxFormulaSelect(ctrl);
        if (!isInput && !isSelect) continue;

        let formulaContext = '';
        const mathFrame = safeClosest(
          ctrl,
          '.MathJax, .MathJax_SVG, .MathJax_Display, .MathJax_SVG_Display'
        );
        const pairedScript = mathFrame ? findPairedMathJaxScript(mathFrame) : null;
        if (pairedScript && isMathMLScript(pairedScript)) {
          formulaContext = serializeMathMLString(pairedScript.textContent || '').text;
        } else {
          const wrap = safeClosest(ctrl, '.gxst-formula-box-wrap');
          if (wrap) {
            const mml = Array.from(wrap.querySelectorAll('script[type]')).find(isMathMLScript);
            if (mml) {
              formulaContext = serializeMathMLString(mml.textContent || '').text;
            }
          }
        }

        if (isInput) {
          registerTextOrNumberField(ctrl, {
            isMathJaxInput: true,
            formulaContext,
          });
        } else if (isSelect) {
          registerDropdownField(ctrl, null, {
            isMathJaxSelect: true,
            formulaContext,
          });
        }
      }
    } catch {
      // Ignore query errors
    }

    // Enrich fields and dropzones with exact surrounding text context & detected units
    enrichSurroundingContext(promptText, fieldById, dropById);

    return {
      promptText,
      fields,
      dragItems,
      dropZones,
      dragItemMap,
      dropZoneMap,
      selectFieldMap,
      fieldElementMap,
    };
  }

  function enrichSurroundingContext(promptText, fieldById, dropById) {
    const markerRegex = /\[\[(field_\d+|drop_\d+)\]\]|\[INPUT:([^\]]+)\]/g;
    let match;

    while ((match = markerRegex.exec(promptText)) !== null) {
      const markerId = match[1] || match[2];
      const isDrop = Boolean(match[1] && match[1].startsWith('drop_'));
      const target = isDrop ? dropById.get(markerId) : fieldById.get(markerId);

      if (!target || !target.context) continue;

      const startIdx = match.index;
      const endIdx = startIdx + match[0].length;

      // Restrict context window to the same line (up to 60 chars on each side for math formulas)
      const lineStart = promptText.lastIndexOf('\n', startIdx - 1) + 1;
      const nextNewline = promptText.indexOf('\n', endIdx);
      const lineEnd = nextNewline === -1 ? promptText.length : nextNewline;

      const windowChars = target.type === 'select' ? 160 : match[2] ? 60 : 40;
      const beforeRaw = promptText.slice(Math.max(lineStart, startIdx - windowChars), startIdx);
      const afterRaw = promptText.slice(endIdx, Math.min(lineEnd, endIdx + windowChars));

      target.context.before = beforeRaw.trim();
      target.context.after = afterRaw.trim();

      if (target.isMathJaxInput) {
        const fullLine = promptText.slice(lineStart, lineEnd).trim();
        if (fullLine && (!target.label || fullLine.length > (target.context.formula || '').length)) {
          if (fullLine.length <= 240) {
            target.context.formula = target.context.formula || fullLine;
            if (!target.label) {
              target.label = `Formula: ${fullLine}`;
            } else if (
              target.label.startsWith('Formula: ') &&
              fullLine.includes(target.label.slice('Formula: '.length))
            ) {
              target.label = `Formula: ${fullLine}`;
            }
          }
        }
      }

      if (target.units) {
        const afterUnit = UNIT_AFTER_REGEX.exec(afterRaw);
        const beforeUnit = UNIT_BEFORE_REGEX.exec(beforeRaw);
        if (afterUnit) target.units.after = afterUnit[1];
        if (beforeUnit) target.units.before = beforeUnit[1];
      }
    }
  }

  // ---------------------------------------------------------------------------
  // 4b. Structured Task Diagnostics
  // ---------------------------------------------------------------------------

  const ANSWERED_DOM_TEXT_REGEX =
    /ваш\s+ответ|правильный\s+ответ|выполнено|ответ\s+засчитан|задание\s+выполнено/i;

  function extractTaskPos() {
    const itemPosEl = document.getElementById('itempos');
    if (itemPosEl) {
      const raw = normalizeInlineText(itemPosEl.textContent || '').trim();
      const cleaned = raw.replace(/^№\s*/i, '').replace(/[.:]+$/, '').trim();
      if (cleaned) return cleaned;
    }

    const currentNavItem = document.querySelector('.test-ex-nav-v2__item.is-current');
    if (currentNavItem) {
      const link = currentNavItem.querySelector('a.test-ex-nav-v2__link') || currentNavItem;
      const raw = normalizeInlineText(link.textContent || '').trim();
      const cleaned = raw.replace(/^№\s*/i, '').replace(/[.:]+$/, '').trim();
      if (cleaned) return cleaned;
    }

    try {
      const url = new URL(window.location.href);
      const exPos = (url.searchParams.get('exercisePosition') || '').trim();
      if (exPos) return exPos;
    } catch {
      // Ignore URL parse errors
    }

    return '';
  }

  function hasVisibleEnabledSubmitButton(container) {
    const isUsableBtn = (btn) => {
      if (!btn || btn.nodeType !== Node.ELEMENT_NODE) return false;
      if (btn.disabled === true || btn.getAttribute('aria-disabled') === 'true') return false;
      if (btn.classList && (btn.classList.contains('disabled') || btn.classList.contains('ui-state-disabled'))) {
        return false;
      }
      return isElementVisibleForCandidate(btn) && isElementVisible(btn);
    };

    const canonicalBtn =
      document.querySelector('form.taskForm .task-buttons #submitAnswerBtn') ||
      document.querySelector('form.taskForm #submitAnswerBtn') ||
      document.getElementById('submitAnswerBtn');
    if (canonicalBtn && isUsableBtn(canonicalBtn)) {
      return true;
    }

    const scope =
      document.querySelector('form.taskForm') ||
      container ||
      document.querySelector('#taskhtml');
    if (!scope || typeof scope.querySelectorAll !== 'function') {
      return false;
    }

    const submitCandidates = scope.querySelectorAll('button[type="submit"], input[type="submit"]');
    for (const btn of submitCandidates) {
      if (isUsableBtn(btn)) {
        const txt = normalizeInlineText(btn.value || btn.textContent || '').trim();
        if (!/завершить|закончить|отмена|назад|выход|сбросить/i.test(txt)) {
          return true;
        }
      }
    }
    return false;
  }

  function countMatchingInContainer(container, selector, filterFn = null) {
    if (!container || typeof container.querySelectorAll !== 'function') return 0;
    let nodes;
    try {
      nodes = Array.from(container.querySelectorAll(selector));
    } catch {
      return 0;
    }
    let count = 0;
    for (const node of nodes) {
      if (isInsideIgnoredChrome(node, container)) continue;
      if (filterFn && !filterFn(node)) continue;
      count++;
    }
    return count;
  }

  function collectTaskDiagnostics(container, extracted, pageTitle) {
    const hasTaskContainer = Boolean(container);
    const hasSubmitButton = hasVisibleEnabledSubmitButton(container);
    const taskPos = extractTaskPos();
    const isCurrentNavAnswered = Boolean(
      document.querySelector('.test-ex-nav-v2__item.is-current.is-answered')
    );

    if (!container) {
      return {
        hasTaskContainer: false,
        hasSubmitButton,
        isAlreadyAnsweredDom: isCurrentNavAnswered,
        rawInputCount: 0,
        rawSelectCount: 0,
        rawTextareaCount: 0,
        rawContentEditableCount: 0,
        iframeCount: 0,
        canvasCount: 0,
        inlineSvgCount: 0,
        imageCount: 0,
        mathJaxInputCount: 0,
        mathJaxSelectCount: 0,
        hasDragDrop: false,
        pageTitle: pageTitle || '',
        taskPos,
      };
    }

    const rawInputSelector =
      'input:not([type="hidden"]):not([type="submit"]):not([type="button"]):not([type="reset"]):not([type="image"])';
    const rawInputCount = countMatchingInContainer(container, rawInputSelector);
    const nativeSelectCount = countMatchingInContainer(container, 'select');
    const standaloneCustomSelectCount = countMatchingInContainer(
      container,
      '.ykl-select, .gxs-select, .custom-select, [role="combobox"]',
      (el) => el.tagName !== 'SELECT' && !el.querySelector('select')
    );
    const rawSelectCount = nativeSelectCount + standaloneCustomSelectCount;
    const rawTextareaCount = countMatchingInContainer(container, 'textarea');
    const rawContentEditableCount = countMatchingInContainer(
      container,
      '[contenteditable="true"], [contenteditable=""], [contenteditable="plaintext-only"], .mq-editable-field, math-field'
    );
    const iframeCount = countMatchingInContainer(container, 'iframe');
    const canvasCount = countMatchingInContainer(container, 'canvas');
    const inlineSvgCount = countMatchingInContainer(container, 'svg', (svg) => {
      if (svg.parentElement && safeClosest(svg.parentElement, 'svg')) return false;
      if (isEmptySvgSpriteContainer(svg)) return false;
      if (isRedundantMathRenderedSvg(svg, container)) return false;
      return true;
    });
    const imageCount = countMatchingInContainer(container, 'img');
    const mathJaxInputCount = countMatchingInContainer(container, MATHJAX_INPUT_SELECTOR);
    const mathJaxSelectCount = countMatchingInContainer(container, MATHJAX_SELECT_SELECTOR);

    const hasDragDropDom =
      countMatchingInContainer(
        container,
        '.gxs-dnd-field, .gxs-dnd-option, [draggable="true"], .ui-sortable, .ui-droppable'
      ) > 0;
    const hasDragDrop = Boolean(
      hasDragDropDom ||
        (extracted && Array.isArray(extracted.dragItems) && extracted.dragItems.length > 0) ||
        (extracted && Array.isArray(extracted.dropZones) && extracted.dropZones.length > 0)
    );

    const hasEnabledEditableControl = (() => {
      try {
        const controls = container.querySelectorAll(
          `${rawInputSelector}, textarea, select, .ykl-select, .gxs-select, .custom-select, [role="combobox"], [contenteditable="true"], [contenteditable=""], [contenteditable="plaintext-only"], .mq-editable-field, math-field, .gxs-dnd-field, .gxs-dnd-option, [draggable="true"], .ui-sortable, .ui-droppable`
        );
        for (const ctrl of controls) {
          if (isInsideIgnoredChrome(ctrl, container)) continue;
          if (ctrl.disabled === true || ctrl.readOnly === true) continue;
          if (ctrl.getAttribute('aria-disabled') === 'true') continue;
          if (
            ctrl.classList &&
            (ctrl.classList.contains('disabled') ||
              ctrl.classList.contains('ui-state-disabled') ||
              ctrl.classList.contains('readonly'))
          ) {
            continue;
          }
          if (isMathJaxFormulaControl(ctrl)) {
            if (isElementVisible(ctrl)) return true;
            continue;
          }
          if (ctrl.tagName === 'SELECT') {
            if (isElementVisibleForCandidate(ctrl)) return true;
            const wrap = safeClosest(ctrl, CUSTOM_DROPDOWN_WRAPPER_SELECTOR);
            if (wrap && isElementVisibleForCandidate(wrap)) return true;
            continue;
          }
          if (isElementVisibleForCandidate(ctrl)) {
            return true;
          }
        }
      } catch {
        // Ignore query errors
      }
      return false;
    })();

    const containerText = normalizeInlineText(container.textContent || '');
    const pageTextHint =
      ANSWERED_DOM_TEXT_REGEX.test(containerText) ||
      ANSWERED_DOM_TEXT_REGEX.test(
        normalizeInlineText(
          (document.querySelector('.exercise-content, form.taskForm, .taskbody')?.textContent || '').slice(
            0,
            4000
          )
        )
      );

    const isAlreadyAnsweredDom = Boolean(
      isCurrentNavAnswered || (!hasSubmitButton && !hasEnabledEditableControl && pageTextHint)
    );

    return {
      hasTaskContainer,
      hasSubmitButton,
      isAlreadyAnsweredDom,
      rawInputCount,
      rawSelectCount,
      rawTextareaCount,
      rawContentEditableCount,
      iframeCount,
      canvasCount,
      inlineSvgCount,
      imageCount,
      mathJaxInputCount,
      mathJaxSelectCount,
      hasDragDrop,
      pageTitle: pageTitle || '',
      taskPos,
    };
  }

  // ---------------------------------------------------------------------------
  // 5. Main Public Entrypoint
  // ---------------------------------------------------------------------------

  /**
   * Extract the complete structured representation of the active yaklass.ru task.
   *
   * @param {{ containerSelectors?: string[], container?: Element }} [options]
   * @returns {Promise<{
   *   pageTitle: string,
   *   promptText: string,
   *   fields: Array<Record<string, unknown>>,
   *   dragItems: Array<Record<string, unknown>>,
   *   dropZones: Array<Record<string, unknown>>,
   *   mediaItems: Array<Record<string, unknown>>,
   *   containerFound: boolean,
   *   taskDiagnostics: Record<string, unknown>
   * }>}
   */
  async function extractTaskContext(options = {}) {
    clearMarkers(document);

    const ykNs = (window.__YK_QA__ = window.__YK_QA__ || {});
    ykNs.dragItemMap = {};
    ykNs.dropZoneMap = {};
    ykNs.selectFieldMap = {};
    ykNs.fieldElementMap = {};

    const container =
      options && options.container && options.container.nodeType === Node.ELEMENT_NODE
        ? options.container
        : findTaskContainer(options && options.containerSelectors);

    const pageTitle = extractPageTitle(container);

    if (!container) {
      const taskDiagnostics = collectTaskDiagnostics(null, null, pageTitle);
      return {
        pageTitle,
        promptText: '',
        fields: [],
        dragItems: [],
        dropZones: [],
        mediaItems: [],
        containerFound: false,
        taskDiagnostics,
      };
    }

    // Ensure custom-font normalizer maps are ready before decoding option labels & text
    if (ykNs.normalizer && typeof ykNs.normalizer.ensureReady === 'function') {
      try {
        await ykNs.normalizer.ensureReady(container);
      } catch {
        // Continue extraction even if font normalizer fails
      }
    }

    // Wait for MathJax to finish typesetting any formula inputs (<script type="math/mml"> with ykl-input / .gxst-formula-box-wrap)
    await waitForMathJaxFormulaInputs(container);

    // Step 1: Strictly discover in-container media elements in DOM order so markers match indices
    const mediaDiscovery = discoverMediaElements(container);

    // Step 2: Walk container DOM to serialize text/math/tables and discover all interactive widgets
    const {
      promptText,
      fields,
      dragItems,
      dropZones,
      dragItemMap,
      dropZoneMap,
      selectFieldMap,
      fieldElementMap,
    } = serializeContainer(container, mediaDiscovery);

    ykNs.dragItemMap = dragItemMap;
    ykNs.dropZoneMap = dropZoneMap;
    ykNs.selectFieldMap = selectFieldMap;
    ykNs.fieldElementMap = fieldElementMap;

    // Step 3: Rasterize SVGs/canvases and harvest images asynchronously (after DOM markers are stamped)
    const mediaItems = await extractMediaFromDiscovery(mediaDiscovery, container);

    const taskDiagnostics = collectTaskDiagnostics(
      container,
      { fields, dragItems, dropZones },
      pageTitle
    );

    return {
      pageTitle,
      promptText,
      fields,
      dragItems,
      dropZones,
      mediaItems,
      containerFound: true,
      taskDiagnostics,
    };
  }

  // ---------------------------------------------------------------------------
  // Export public API
  // ---------------------------------------------------------------------------

  const api = {
    version: VERSION,
    CONTAINER_SELECTORS,
    findTaskContainer,
    isElementVisible,
    waitForMathJaxFormulaInputs,
    serializeMathMLString,
    captureElementToPngBase64,
    extractMedia,
    extractTaskContext,
    clearMarkers,
    // Backward-compatible alias for scaffolded content.js
    extractExercise: extractTaskContext,
  };

  window.__YK_QA__ = window.__YK_QA__ || {};
  window.__YK_QA__.extractor = api;
  window.YaKlassExtractor = api;
})();
