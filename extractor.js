/**
 * YaKlass QA Assistant — DOM & Media Extractor (Content Script 1/3)
 *
 * Loaded first on `https://*.yaklass.ru/*` before `filler.js` and `content.js`.
 * Exposes public API on `window.__YK_QA__.extractor` (and aliases `window.YaKlassExtractor`).
 */
(() => {
  'use strict';

  const VERSION = '0.2.0';
  const MAX_MEDIA_DIMENSION = 1400;
  const SVG_MAX_SCALE = 2;
  const MIN_ICON_DIMENSION = 16;
  const MAX_SVG_STYLE_NODES = 2000;
  const IMG_LOAD_TIMEOUT_MS = 1500;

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
    'textarea',
    'select',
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

  /**
   * Returns true if an element is explicitly hidden via attributes or inline/computed CSS.
   * Deliberately does NOT reject elements solely because `getBoundingClientRect()` is 0x0
   * when no layout engine is active, except where display/visibility explicitly hides them.
   */
  function isExplicitlyHidden(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) {
      return false;
    }
    if (el.hidden || el.getAttribute('aria-hidden') === 'true') {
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
      .replace(/\u00A0/g, ' ')
      .replace(/[\u200B-\u200D\uFEFF]/g, '')
      .replace(/[ \t\r\n]+/g, ' ');
  }

  function normalizeBlockText(raw) {
    const cleaned = String(raw || '')
      .replace(/\u00A0/g, ' ')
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
    const attrs = ['data-qa-field-id', 'data-qa-drag-id', 'data-qa-drop-id', 'data-qa-media-id'];
    for (const attr of attrs) {
      const nodes = root.querySelectorAll(`[${attr}]`);
      for (const node of nodes) {
        node.removeAttribute(attr);
      }
    }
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
    const mediaCount = el.querySelectorAll('img, svg, canvas').length;
    if (textLen === 0 && interactiveCount === 0 && mediaCount === 0) {
      return 0;
    }
    return interactiveCount * 100 + Math.min(textLen, 5000) + mediaCount * 15;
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

  function serializeMathMLNode(node) {
    if (!node) return '';
    if (node.nodeType === Node.TEXT_NODE) {
      return normalizeInlineText(node.nodeValue || '').trim();
    }
    if (node.nodeType !== Node.ELEMENT_NODE) {
      return '';
    }
    const tag = node.localName ? node.localName.toLowerCase() : node.tagName.toLowerCase();
    if (tag === 'annotation' || tag === 'annotation-xml') {
      return '';
    }

    const elemChildren = Array.from(node.children);

    switch (tag) {
      case 'math':
      case 'semantics': {
        const tex = findTexAnnotation(node);
        if (tex) return tex;
        return elemChildren.map(serializeMathMLNode).filter(Boolean).join('');
      }
      case 'mfrac': {
        const num = serializeMathMLNode(elemChildren[0]);
        const den = serializeMathMLNode(elemChildren[1]);
        return `\\frac{${num}}{${den}}`;
      }
      case 'msup': {
        const base = serializeMathMLNode(elemChildren[0]);
        const exp = serializeMathMLNode(elemChildren[1]);
        return `${base}^{${exp}}`;
      }
      case 'msub': {
        const base = serializeMathMLNode(elemChildren[0]);
        const sub = serializeMathMLNode(elemChildren[1]);
        return `${base}_{${sub}}`;
      }
      case 'msubsup': {
        const base = serializeMathMLNode(elemChildren[0]);
        const sub = serializeMathMLNode(elemChildren[1]);
        const sup = serializeMathMLNode(elemChildren[2]);
        return `${base}_{${sub}}^{${sup}}`;
      }
      case 'msqrt': {
        const inner = elemChildren.map(serializeMathMLNode).join('');
        return `\\sqrt{${inner}}`;
      }
      case 'mroot': {
        const base = serializeMathMLNode(elemChildren[0]);
        const idx = serializeMathMLNode(elemChildren[1]);
        return `\\sqrt[${idx}]{${base}}`;
      }
      case 'mover': {
        const base = serializeMathMLNode(elemChildren[0]);
        const over = serializeMathMLNode(elemChildren[1]);
        return over === '¯' || over === '―' || over === '_'
          ? `\\overline{${base}}`
          : over === '→'
            ? `\\vec{${base}}`
            : `${base}`;
      }
      case 'munder': {
        const base = serializeMathMLNode(elemChildren[0]);
        const under = serializeMathMLNode(elemChildren[1]);
        return `${base}_{${under}}`;
      }
      case 'munderover': {
        const base = serializeMathMLNode(elemChildren[0]);
        const under = serializeMathMLNode(elemChildren[1]);
        const over = serializeMathMLNode(elemChildren[2]);
        return `${base}_{${under}}^{${over}}`;
      }
      case 'mfenced': {
        const open = node.getAttribute('open') ?? '(';
        const close = node.getAttribute('close') ?? ')';
        const sep = node.getAttribute('separators') ?? ',';
        return `${open}${elemChildren.map(serializeMathMLNode).join(sep)}${close}`;
      }
      case 'mtable': {
        const rows = elemChildren.map(serializeMathMLNode).filter(Boolean);
        return rows.join(' \\\\ ');
      }
      case 'mtr':
      case 'mlabeledtr': {
        const cells = elemChildren.map(serializeMathMLNode);
        return cells.join(' & ');
      }
      case 'mtd': {
        return elemChildren.map(serializeMathMLNode).join('');
      }
      case 'mspace':
        return ' ';
      case 'mn':
      case 'mi':
      case 'mo':
      case 'mtext':
      case 'ms':
        return normalizeInlineText(node.textContent || '').trim();
      default: {
        if (elemChildren.length === 0) {
          return normalizeInlineText(node.textContent || '').trim();
        }
        return elemChildren.map(serializeMathMLNode).join('');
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
   * find its paired `<script type="math/tex">` sibling or descendant.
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

    // 2. Immediate next element sibling
    let next = el.nextElementSibling;
    if (next && isMathJaxScript(next)) {
      return next;
    }

    // 3. Inside `.MathJax_Display`, look at the next sibling after `.MathJax_Display` or child script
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

      if (tag === 'img') {
        const src = (el.currentSrc || el.getAttribute('src') || '').trim();
        if (!src) {
          continue;
        }
      }

      const inMath = isInsideMathFormula(el, container) || (tag === 'img' && isFormulaImage(el));
      const { width, height } = getElementDimensions(el);

      // Skip tiny decorative icons < 16x16px unless inside a math formula
      if (!inMath && width > 0 && height > 0 && width < MIN_ICON_DIMENSION && height < MIN_ICON_DIMENSION) {
        continue;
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

  async function extractInlineSvgItem(svgEl, mediaId) {
    const { width: rawW, height: rawH } = getElementDimensions(svgEl);
    const bbox = !svgEl.getAttribute('viewBox') ? safeGetSvgBBox(svgEl) : null;
    const srcW = rawW > 0 ? rawW : bbox ? bbox.width : 300;
    const srcH = rawH > 0 ? rawH : bbox ? bbox.height : 150;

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
    const alt =
      (svgEl.getAttribute('aria-label') ||
        (svgEl.querySelector('title') && svgEl.querySelector('title').textContent) ||
        '').trim();

    try {
      const png = await rasterizeSvgStringToPng(svgXml, srcW, srcH);
      return {
        id: mediaId,
        marker: `[IMAGE: ${mediaId}]`,
        type: 'base64',
        sourceTag: 'svg',
        mimeType: png.mimeType,
        data: png.data,
        dataUrl: png.dataUrl,
        width: png.width,
        height: png.height,
        alt,
      };
    } catch (err) {
      return {
        id: mediaId,
        marker: `[IMAGE: ${mediaId}]`,
        type: 'svg_error',
        sourceTag: 'svg',
        svgText: svgXml,
        width: Math.round(srcW),
        height: Math.round(srcH),
        alt,
        error: err && err.message ? err.message : 'SVG rasterization failed',
      };
    }
  }

  function extractCanvasItem(canvasEl, mediaId) {
    const { width: rawW, height: rawH } = getElementDimensions(canvasEl);
    const srcW = canvasEl.width || rawW || 300;
    const srcH = canvasEl.height || rawH || 150;
    const { width, height } = computeClampedSize(srcW, srcH, 1);
    const alt = (canvasEl.getAttribute('aria-label') || canvasEl.getAttribute('title') || '').trim();

    try {
      const { canvas, ctx } = createWhiteBackedCanvas(width, height);
      ctx.drawImage(canvasEl, 0, 0, width, height);
      const dataUrl = canvas.toDataURL('image/png');
      const parsed = parseDataUrl(dataUrl);
      return {
        id: mediaId,
        marker: `[IMAGE: ${mediaId}]`,
        type: 'base64',
        sourceTag: 'canvas',
        mimeType: 'image/png',
        data: parsed ? parsed.payload : '',
        dataUrl,
        width,
        height,
        alt,
      };
    } catch (err) {
      return {
        id: mediaId,
        marker: `[IMAGE: ${mediaId}]`,
        type: 'canvas_error',
        sourceTag: 'canvas',
        width,
        height,
        alt,
        error: err && err.message ? err.message : 'Canvas export failed (possibly tainted)',
      };
    }
  }

  function waitForImgReady(imgEl) {
    if (imgEl.complete) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (!done) {
          done = true;
          resolve();
        }
      };
      const timer = setTimeout(finish, IMG_LOAD_TIMEOUT_MS);
      imgEl.addEventListener(
        'load',
        () => {
          clearTimeout(timer);
          finish();
        },
        { once: true }
      );
      imgEl.addEventListener(
        'error',
        () => {
          clearTimeout(timer);
          finish();
        },
        { once: true }
      );
    });
  }

  function isSameOriginUrl(urlStr) {
    try {
      const parsed = new URL(urlStr, window.location.href);
      return parsed.origin === window.location.origin;
    } catch {
      return false;
    }
  }

  function resolveAbsoluteUrl(urlStr) {
    try {
      return new URL(urlStr, window.location.href).href;
    } catch {
      return urlStr;
    }
  }

  async function extractImgItem(imgEl, mediaId) {
    await waitForImgReady(imgEl);

    const rawSrc = (imgEl.currentSrc || imgEl.src || imgEl.getAttribute('src') || '').trim();
    const alt = (imgEl.getAttribute('alt') || imgEl.getAttribute('title') || '').trim();
    const { width: rawW, height: rawH } = getElementDimensions(imgEl);

    // Case 1: Already a data: URL
    if (/^data:/i.test(rawSrc)) {
      const parsed = parseDataUrl(rawSrc);
      if (parsed && parsed.mimeType === 'image/svg+xml') {
        // Rasterize inline SVG data URL onto white-backed PNG for vision model compatibility
        try {
          const svgXml = parsed.isBase64
            ? base64ToUtf8(parsed.payload)
            : decodeURIComponent(parsed.payload);
          const png = await rasterizeSvgStringToPng(svgXml, rawW, rawH);
          return {
            id: mediaId,
            marker: `[IMAGE: ${mediaId}]`,
            type: 'base64',
            sourceTag: 'img',
            mimeType: png.mimeType,
            data: png.data,
            dataUrl: png.dataUrl,
            width: png.width,
            height: png.height,
            alt,
          };
        } catch {
          // Fall through to returning data URL directly if rasterization fails
        }
      }

      if (parsed && parsed.isBase64) {
        return {
          id: mediaId,
          marker: `[IMAGE: ${mediaId}]`,
          type: 'base64',
          sourceTag: 'img',
          mimeType: parsed.mimeType,
          data: parsed.payload,
          dataUrl: rawSrc,
          width: Math.round(rawW),
          height: Math.round(rawH),
          alt,
        };
      }

      return {
        id: mediaId,
        marker: `[IMAGE: ${mediaId}]`,
        type: 'url',
        sourceTag: 'img',
        url: rawSrc,
        width: Math.round(rawW),
        height: Math.round(rawH),
        alt,
      };
    }

    const absoluteUrl = resolveAbsoluteUrl(rawSrc);

    // Case 2: Same-origin image — attempt white-backed canvas export
    const isSameOriginSvg = /\.svg(?:[?#]|$)/i.test(absoluteUrl);
    const drawW = imgEl.naturalWidth > 0 ? imgEl.naturalWidth : isSameOriginSvg ? rawW : 0;
    const drawH = imgEl.naturalHeight > 0 ? imgEl.naturalHeight : isSameOriginSvg ? rawH : 0;
    if (isSameOriginUrl(absoluteUrl) && drawW > 0 && drawH > 0) {
      try {
        const { width, height } = computeClampedSize(drawW, drawH, 1);
        const { canvas, ctx } = createWhiteBackedCanvas(width, height);
        ctx.drawImage(imgEl, 0, 0, width, height);
        const dataUrl = canvas.toDataURL('image/png');
        const parsed = parseDataUrl(dataUrl);
        if (parsed && parsed.payload) {
          return {
            id: mediaId,
            marker: `[IMAGE: ${mediaId}]`,
            type: 'base64',
            sourceTag: 'img',
            mimeType: 'image/png',
            data: parsed.payload,
            dataUrl,
            width,
            height,
            alt,
          };
        }
      } catch {
        // Canvas tainted or unavailable — fall back to URL for background.js fetch
      }
    }

    // Case 3: Cross-origin or fallback URL (background.js will fetch without CORS restrictions)
    return {
      id: mediaId,
      marker: `[IMAGE: ${mediaId}]`,
      type: 'url',
      sourceTag: 'img',
      url: absoluteUrl,
      width: Math.round(rawW),
      height: Math.round(rawH),
      alt,
    };
  }

  async function extractMediaFromDiscovery(discovery) {
    const tasks = discovery.elements.map((el) => {
      const mediaId = discovery.idByElement.get(el);
      const tag = el.tagName.toLowerCase();
      if (tag === 'svg') {
        return extractInlineSvgItem(el, mediaId);
      }
      if (tag === 'canvas') {
        return Promise.resolve(extractCanvasItem(el, mediaId));
      }
      return extractImgItem(el, mediaId);
    });
    return Promise.all(tasks);
  }

  /**
   * Public strict in-container media harvester.
   * Scans ONLY inside `container` for qualifying `<img>`, `<svg>`, and `<canvas>`.
   */
  async function extractMedia(container) {
    if (!container) return [];
    const discovery = discoverMediaElements(container);
    return extractMediaFromDiscovery(discovery);
  }

  // ---------------------------------------------------------------------------
  // 4. Field, Drag/Drop, Sortable & Rich Text Serializer
  // ---------------------------------------------------------------------------

  function isYklSelectWrapper(el) {
    return safeMatches(el, '.ykl-select') && Boolean(el.querySelector('select'));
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
    if (safeClosest(el, '.ykl-select, .task-buttons, .answer-box-header')) return false;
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

    const radioGroupByKey = new Map();
    const anonRadioGroupIds = new WeakMap();
    const clickGroupIds = new WeakMap();
    const consumedNodes = new WeakSet();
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

    /**
     * Try to serialize a math element (`MathJax` v2/v3, `KaTeX`, `<math>`, `<script type="math/tex">`).
     * Returns string if handled (even `""` for preview/deduped frames), or `null` if not a math node.
     */
    function trySerializeMathNode(el, visitedSet) {
      // 1. MathJax v2 Preview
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

      // 2. MathJax v2 <script type="math/tex">
      if (el.tagName === 'SCRIPT') {
        if (!isMathJaxScript(el)) {
          return '';
        }
        const type = (el.getAttribute('type') || '').toLowerCase();
        const isDisplay = type.includes('mode=display');
        const tex = (el.textContent || '').trim();
        return wrapFormula(tex, isDisplay);
      }

      // 3. MathJax v2 rendered frame (.MathJax, .MathJax_SVG, .MathJax_Display)
      if (safeMatches(el, '.MathJax, .MathJax_SVG, .MathJax_Display, .MathJax_SVG_Display')) {
        const pairedScript = findPairedMathJaxScript(el);
        if (pairedScript) {
          visitedSet.add(pairedScript);
          const type = (pairedScript.getAttribute('type') || '').toLowerCase();
          const isDisplay =
            type.includes('mode=display') || safeMatches(el, '.MathJax_Display, .MathJax_SVG_Display');
          const tex = (pairedScript.textContent || '').trim();
          return wrapFormula(tex, isDisplay);
        }
        const ann = findTexAnnotation(el);
        if (ann) {
          return wrapFormula(ann, safeMatches(el, '.MathJax_Display, .MathJax_SVG_Display'));
        }
        const mathEl = el.querySelector('math');
        if (mathEl) {
          return wrapFormula(serializeMathMLNode(mathEl), safeMatches(el, '.MathJax_Display'));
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
        const ann = findTexAnnotation(el) || el.getAttribute('data-tex') || el.getAttribute('data-latex');
        if (ann) {
          return wrapFormula(ann, isDisplay);
        }
        const mathEl = el.querySelector('math');
        if (mathEl) {
          return wrapFormula(serializeMathMLNode(mathEl), isDisplay);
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
          return wrapFormula(serializeMathMLNode(mathEl), isDisplay);
        }
        const fallback = normalizeInlineText(el.textContent || '').trim();
        return fallback ? wrapFormula(fallback, isDisplay) : '';
      }

      // 6. Native MathML <math>
      if ((el.localName || el.tagName).toLowerCase() === 'math') {
        const isDisplay = (el.getAttribute('display') || '').toLowerCase() === 'block';
        const serialized = serializeMathMLNode(el);
        return wrapFormula(serialized, isDisplay);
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

    function registerTextOrNumberField(el) {
      const fieldId = nextFieldId();
      el.setAttribute('data-qa-field-id', fieldId);

      const isTextarea = el.tagName === 'TEXTAREA';
      const { isNumeric, numericLocale } = isTextarea
        ? { isNumeric: false, numericLocale: undefined }
        : detectNumericInput(el);

      const rawMaxLen = el.getAttribute('maxlength');
      const parsedMaxLen = rawMaxLen !== null && rawMaxLen !== '' ? Number(rawMaxLen) : null;
      const maxLength = Number.isFinite(parsedMaxLen) && parsedMaxLen >= 0 ? parsedMaxLen : null;

      const field = {
        fieldId,
        type: isTextarea ? 'textarea' : isNumeric ? 'number' : 'text',
        tagName: el.tagName.toLowerCase(),
        inputType: isTextarea ? 'textarea' : (el.getAttribute('type') || 'text').toLowerCase(),
        name: el.getAttribute('name') || '',
        domId: el.id || '',
        value: typeof el.value === 'string' ? el.value : '',
        placeholder: el.getAttribute('placeholder') || '',
        maxLength,
        label: findAssociatedLabelText(el),
        units: { before: '', after: '' },
        context: { before: '', after: '' },
        disabled: Boolean(el.disabled),
        readOnly: Boolean(el.readOnly),
      };

      if (numericLocale) {
        field.numericLocale = numericLocale;
      }

      fields.push(field);
      fieldById.set(fieldId, field);
      return fieldId;
    }

    function registerSelectField(selectEl, customWrapperKind = null) {
      const fieldId = nextFieldId();
      selectEl.setAttribute('data-qa-field-id', fieldId);

      const allOptions = Array.from(selectEl.options || selectEl.querySelectorAll('option')).map((opt) => ({
        value: opt.value ?? '',
        text: normalizeInlineText(opt.textContent || '').trim(),
        selected: Boolean(opt.selected),
        disabled: Boolean(opt.disabled),
      }));

      // Filter out completely blank placeholder `<option></option>` unless all options are blank
      const nonEmptyOptions = allOptions.filter((o) => o.value !== '' || o.text !== '');
      const options = nonEmptyOptions.length > 0 ? nonEmptyOptions : allOptions;

      const field = {
        fieldId,
        type: 'select',
        tagName: 'select',
        name: selectEl.getAttribute('name') || '',
        domId: selectEl.id || '',
        value: typeof selectEl.value === 'string' ? selectEl.value : '',
        multiple: Boolean(selectEl.multiple),
        customWrapper: customWrapperKind,
        options,
        label: findAssociatedLabelText(selectEl),
        context: { before: '', after: '' },
        disabled: Boolean(selectEl.disabled),
      };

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

      // 1. Math elements (handled before hidden checks because <script type="math/tex"> is non-rendered!)
      const mathOut = trySerializeMathNode(node, consumedNodes);
      if (mathOut !== null) {
        return mathOut;
      }

      // 2. YaKlass custom select wrapper (`.ykl-select`) — must be checked BEFORE hidden check
      // because YaKlass visually hides the native `<select>` inside it.
      if (isYklSelectWrapper(node)) {
        const selectEl = node.querySelector('select');
        if (selectEl) {
          consumedNodes.add(selectEl);
          const fieldId = registerSelectField(selectEl, 'ykl-select');
          return `[[${fieldId}]]`;
        }
      }

      // 3. Skip hidden elements (note: native <select> outside .ykl-select is still checked below)
      if (isExplicitlyHidden(node)) {
        return '';
      }

      // 4. Native form controls
      if (node.tagName === 'SELECT') {
        const fieldId = registerSelectField(node, null);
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

    // Enrich fields and dropzones with exact surrounding text context & detected units
    enrichSurroundingContext(promptText, fieldById, dropById);

    return {
      promptText,
      fields,
      dragItems,
      dropZones,
      dragItemMap,
      dropZoneMap,
    };
  }

  function enrichSurroundingContext(promptText, fieldById, dropById) {
    const markerRegex = /\[\[(field_\d+|drop_\d+)\]\]/g;
    let match;

    while ((match = markerRegex.exec(promptText)) !== null) {
      const markerId = match[1];
      const target = markerId.startsWith('field_')
        ? fieldById.get(markerId)
        : dropById.get(markerId);

      if (!target || !target.context) continue;

      const startIdx = match.index;
      const endIdx = startIdx + match[0].length;

      // Restrict context window to the same line (up to 40 chars on each side)
      const lineStart = promptText.lastIndexOf('\n', startIdx - 1) + 1;
      const nextNewline = promptText.indexOf('\n', endIdx);
      const lineEnd = nextNewline === -1 ? promptText.length : nextNewline;

      const beforeRaw = promptText.slice(Math.max(lineStart, startIdx - 40), startIdx);
      const afterRaw = promptText.slice(endIdx, Math.min(lineEnd, endIdx + 40));

      target.context.before = beforeRaw.trim();
      target.context.after = afterRaw.trim();

      if (target.units) {
        const afterUnit = UNIT_AFTER_REGEX.exec(afterRaw);
        const beforeUnit = UNIT_BEFORE_REGEX.exec(beforeRaw);
        if (afterUnit) target.units.after = afterUnit[1];
        if (beforeUnit) target.units.before = beforeUnit[1];
      }
    }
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
   *   containerFound: boolean
   * }>}
   */
  async function extractTaskContext(options = {}) {
    clearMarkers(document);

    const ykNs = (window.__YK_QA__ = window.__YK_QA__ || {});
    ykNs.dragItemMap = {};
    ykNs.dropZoneMap = {};

    const container =
      options && options.container && options.container.nodeType === Node.ELEMENT_NODE
        ? options.container
        : findTaskContainer(options && options.containerSelectors);

    const pageTitle = extractPageTitle(container);

    if (!container) {
      return {
        pageTitle,
        promptText: '',
        fields: [],
        dragItems: [],
        dropZones: [],
        mediaItems: [],
        containerFound: false,
      };
    }

    // Step 1: Strictly discover in-container media elements in DOM order so markers match indices
    const mediaDiscovery = discoverMediaElements(container);

    // Step 2: Walk container DOM to serialize text/math/tables and discover all interactive widgets
    const { promptText, fields, dragItems, dropZones, dragItemMap, dropZoneMap } = serializeContainer(
      container,
      mediaDiscovery
    );

    ykNs.dragItemMap = dragItemMap;
    ykNs.dropZoneMap = dropZoneMap;

    // Step 3: Rasterize SVGs/canvases and harvest images asynchronously
    const mediaItems = await extractMediaFromDiscovery(mediaDiscovery);

    return {
      pageTitle,
      promptText,
      fields,
      dragItems,
      dropZones,
      mediaItems,
      containerFound: true,
    };
  }

  // ---------------------------------------------------------------------------
  // Export public API
  // ---------------------------------------------------------------------------

  const api = {
    version: VERSION,
    CONTAINER_SELECTORS,
    findTaskContainer,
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
