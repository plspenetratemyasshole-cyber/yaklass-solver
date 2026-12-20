const TARGET_FONT_SELECTORS = ['.font-cipher', '[class*="font-cipher"]'];
const NORMALIZED_HTML_CLASS = 'ykl-norm-enabled';

/**
 * YaKlass QA Assistant — Custom-Font Text Normalizer (Content Script 1/4)
 *
 * Loaded first on `https://*.yaklass.ru/*` right before `extractor.js`.
 * Detects custom-encoded `@font-face` blocks whose visual glyphs look like standard
 * Cyrillic/digits while their DOM code points are remapped, solves the 1-to-1 glyph
 * mapping via offscreen canvas rendering + the Hungarian (Munkres) algorithm, and
 * provides safe, reversible DOM normalization plus synchronous in-memory lookup for
 * `extractor.js`.
 *
 * Public API exposed on `window.__YK_QA__.normalizer`.
 */
(() => {
  'use strict';

  const VERSION = '0.1.0';
  const STORAGE_KEY = 'qaNormalizeEnabled';
  const STYLE_TAG_ID = 'yk-qa-normalizer-style';
  const DEFAULT_REFERENCE_FONT = 'Montserrat, "Segoe UI", Arial, sans-serif';

  const CYRILLIC_LOWER = 'абвгдеёжзийклмнопрстуфхцчшщъыьэюя'; // 33
  const CYRILLIC_UPPER = 'АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ'; // 33
  const DIGITS = '0123456789'; // 10
  const ALL_SAMPLE_CHARS = CYRILLIC_LOWER + CYRILLIC_UPPER + DIGITS;

  // Offscreen canvas & feature extraction constants
  const CANVAS_SIZE = 64;
  const FONT_SIZE_PX = 36;
  const BASELINE_Y = 48;
  const DRAW_X = 32;
  const GRID_SIZE = 24;
  const WIN_SIZE = 54;
  const WIN_TOP = 8; // 40px above baseline, 14px below baseline (8..62 inside 64px)
  const INK_THRESHOLD = 0.05;
  const EXTRA_FEATURE_COUNT = 8;
  const FEATURE_DIM = GRID_SIZE * GRID_SIZE + EXTRA_FEATURE_COUNT;

  // Assignment thresholds
  const IDENTITY_SKIP_RATIO = 0.9; // >90% identity => standard Unicode font
  const DIGIT_SIMILARITY_IMPROVEMENT_THRESHOLD = 0.08;
  const DIGIT_MIN_ASSIGNED_SIMILARITY = 0.7;
  const FONT_LOAD_TIMEOUT_MS = 1500;
  const MUTATION_DEBOUNCE_MS = 150;

  const SKIPPED_TAG_NAMES = new Set([
    'SCRIPT',
    'STYLE',
    'NOSCRIPT',
    'TEMPLATE',
    'TEXTAREA',
    'INPUT',
    'SELECT',
    'OPTION',
    'HEAD',
    'META',
    'LINK',
    'TITLE',
  ]);

  const BLOCK_TAG_NAMES = new Set([
    'ADDRESS',
    'ARTICLE',
    'ASIDE',
    'BLOCKQUOTE',
    'DD',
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
    'TABLE',
    'TR',
    'UL',
  ]);

  const MATH_EXCLUDE_SELECTOR =
    '.MathJax, .MathJax_SVG, .MathJax_Display, .MathJax_SVG_Display, mjx-container, .katex, .katex-display, math, .mq-math-mode, .mq-editable-field';

  const IGNORED_UI_SELECTOR = '#yk-qa-root, .yk-qa-root, [data-yk-qa-widget], [data-yk-qa-ignore]';

  // Prevent duplicate initialization if injected more than once
  const ykNs = (window.__YK_QA__ = window.__YK_QA__ || {});
  if (ykNs.normalizer && ykNs.normalizer.version) {
    return;
  }

  // ---------------------------------------------------------------------------
  // Internal State & Caches
  // ---------------------------------------------------------------------------

  /** @type {Map<string, Map<string, string>>} key: `${fontFamily}|${fontWeight}|${fontStyle}` */
  const fontMapCache = new Map();

  /** @type {Map<string, Promise<Map<string, string>>>} */
  const inFlightFontMaps = new Map();

  /** @type {Map<string, { lower: Array<Object>, upper: Array<Object>, digits: Array<Object> }>} */
  const referenceFeatureCache = new Map();

  /** Stores original raw `node.nodeValue` for every processed DOM Text node. */
  const rawNodeMap = new WeakMap();

  /** Stores resolved font cache key `${fontFamily}|${fontWeight}|${fontStyle}` per element. */
  const elementFontKeyMap = new WeakMap();

  /** Optional WeakRef registry so `setEnabled(false)` restores even detached/reclassed nodes. */
  const trackedNodeRefs = new Set();

  let enabledState = true;
  let cachedReferenceFont = null;
  let observer = null;
  let observerPauseDepth = 0;
  let mutationTimer = null;
  let stateEpoch = 0;
  let initPromise = null;

  // Reusable offscreen canvas for glyph rendering
  let scratchCanvas = null;
  let scratchCtx = null;

  // ---------------------------------------------------------------------------
  // Utility Helpers
  // ---------------------------------------------------------------------------

  function delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function getCombinedTargetSelector() {
    if (!Array.isArray(TARGET_FONT_SELECTORS) || TARGET_FONT_SELECTORS.length === 0) {
      return '';
    }
    return TARGET_FONT_SELECTORS.filter((s) => typeof s === 'string' && s.trim().length > 0).join(', ');
  }

  function safeMatches(el, selector) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE || !selector || typeof el.matches !== 'function') {
      return false;
    }
    try {
      return el.matches(selector);
    } catch {
      return false;
    }
  }

  function safeClosest(el, selector) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE || !selector || typeof el.closest !== 'function') {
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

  function makeFontKey(fontFamily, fontWeight, fontStyle) {
    const fam = String(fontFamily || '').trim();
    const weight = String(fontWeight || '400').trim() || '400';
    const style = String(fontStyle || 'normal').trim() || 'normal';
    return `${fam}|${weight}|${style}`;
  }

  function formatFontFamilyForCanvas(fontFamily) {
    const trimmed = String(fontFamily || '').trim();
    if (!trimmed) return DEFAULT_REFERENCE_FONT;
    if (trimmed.includes(',') || trimmed.includes('"') || trimmed.includes("'")) {
      return trimmed;
    }
    const lower = trimmed.toLowerCase();
    const generics = new Set(['serif', 'sans-serif', 'monospace', 'cursive', 'fantasy', 'system-ui', 'ui-sans-serif']);
    if (!generics.has(lower) && /\s/.test(trimmed)) {
      return `"${trimmed}"`;
    }
    return trimmed;
  }

  function getReferenceFontFamily() {
    if (cachedReferenceFont) {
      return cachedReferenceFont;
    }
    try {
      const body = document.body;
      if (body && typeof window.getComputedStyle === 'function') {
        const bodyFont = (window.getComputedStyle(body).fontFamily || '').trim();
        if (
          bodyFont &&
          bodyFont.toLowerCase() !== 'inherit' &&
          bodyFont.toLowerCase() !== 'initial' &&
          bodyFont.toLowerCase() !== 'unset'
        ) {
          cachedReferenceFont = bodyFont;
          return cachedReferenceFont;
        }
      }
    } catch {
      // Fall through to default
    }
    return DEFAULT_REFERENCE_FONT;
  }

  function ensureOverrideStyleElement() {
    if (typeof document === 'undefined') return;
    if (document.getElementById(STYLE_TAG_ID)) return;

    const selectors = Array.isArray(TARGET_FONT_SELECTORS)
      ? TARGET_FONT_SELECTORS.map((s) => String(s || '').trim()).filter(Boolean)
      : [];
    if (selectors.length === 0) return;

    const refFont = getReferenceFontFamily();
    const excludeNot =
      ':not(math):not(math *):not(.MathJax):not(.MathJax *):not(.MathJax_SVG):not(.MathJax_SVG *):not(mjx-container):not(mjx-container *):not(.katex):not(.katex *):not(.mq-math-mode):not(.mq-math-mode *):not(svg):not(svg *)';

    const ruleSelectors = [];
    for (const sel of selectors) {
      ruleSelectors.push(`html.${NORMALIZED_HTML_CLASS} ${sel}`);
      ruleSelectors.push(`html.${NORMALIZED_HTML_CLASS} ${sel} *${excludeNot}`);
    }

    const styleEl = document.createElement('style');
    styleEl.id = STYLE_TAG_ID;
    styleEl.setAttribute('data-yk-qa-ignore', 'true');
    styleEl.textContent = `${ruleSelectors.join(',\n')} {\n  font-family: ${refFont} !important;\n}\n`;

    const parent = document.head || document.documentElement;
    if (parent) {
      pauseObserver();
      try {
        parent.appendChild(styleEl);
      } finally {
        resumeObserver();
      }
    }
  }

  function getScratchCanvasContext() {
    if (scratchCtx) {
      return scratchCtx;
    }
    scratchCanvas = document.createElement('canvas');
    scratchCanvas.width = CANVAS_SIZE;
    scratchCanvas.height = CANVAS_SIZE;
    scratchCtx = scratchCanvas.getContext('2d', { willReadFrequently: true });
    if (!scratchCtx) {
      throw new Error('2D canvas context unavailable for glyph analysis');
    }
    return scratchCtx;
  }

  function isIgnoredOrMathElement(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) return true;
    if (SKIPPED_TAG_NAMES.has(el.tagName)) return true;
    if (safeClosest(el, IGNORED_UI_SELECTOR)) return true;
    if (safeClosest(el, MATH_EXCLUDE_SELECTOR)) return true;
    return false;
  }

  function isInsideTargetSelector(el) {
    const combined = getCombinedTargetSelector();
    if (!combined || !el || el.nodeType !== Node.ELEMENT_NODE) return false;
    return Boolean(safeClosest(el, combined));
  }

  function findMatchedElements(root = document) {
    const combined = getCombinedTargetSelector();
    if (!combined || !root) return [];

    const results = [];
    const seen = new Set();

    if (root.nodeType === Node.ELEMENT_NODE && safeMatches(root, combined)) {
      if (!isIgnoredOrMathElement(root)) {
        results.push(root);
        seen.add(root);
      }
    }

    if (typeof root.querySelectorAll === 'function') {
      let nodes;
      try {
        nodes = root.querySelectorAll(combined);
      } catch {
        nodes = [];
      }
      for (const el of nodes) {
        if (!seen.has(el) && !isIgnoredOrMathElement(el)) {
          seen.add(el);
          results.push(el);
        }
      }
    }

    return results;
  }

  function collectTextNodesInElement(rootEl) {
    const textNodes = [];
    if (!rootEl) return textNodes;

    const walker = document.createTreeWalker(rootEl, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        const parent = node.parentElement;
        if (!parent || isIgnoredOrMathElement(parent)) {
          return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_ACCEPT;
      },
    });

    let current = walker.nextNode();
    while (current) {
      textNodes.push(current);
      current = walker.nextNode();
    }
    return textNodes;
  }

  function recordRawNodeValue(textNode) {
    if (!textNode || textNode.nodeType !== Node.TEXT_NODE) return '';
    if (!rawNodeMap.has(textNode)) {
      const raw = textNode.nodeValue || '';
      rawNodeMap.set(textNode, raw);
      if (typeof WeakRef === 'function') {
        trackedNodeRefs.add(new WeakRef(textNode));
      }
      return raw;
    }
    return rawNodeMap.get(textNode);
  }

  // ---------------------------------------------------------------------------
  // 1. Canvas Glyph Feature Extraction
  // ---------------------------------------------------------------------------

  /**
   * Render a single character on the 64x64 offscreen canvas with fixed baseline
   * (y = 48, 36px, alphabetic) and extract a normalized feature vector:
   * - 24x24 grayscale intensity grid horizontally centered by tight ink bounds
   *   [minX, maxX] while preserving vertical offset relative to the fixed baseline
   * - 8 aspect-ratio and vertical-extent features (ascent, descent, diacritic/descender ink)
   */
  function extractGlyphFeatures(char, fontSpec) {
    const ctx = getScratchCanvasContext();
    ctx.clearRect(0, 0, CANVAS_SIZE, CANVAS_SIZE);
    ctx.fillStyle = '#000000';
    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = 'center';
    ctx.font = fontSpec;
    ctx.fillText(char, DRAW_X, BASELINE_Y);

    const data = ctx.getImageData(0, 0, CANVAS_SIZE, CANVAS_SIZE).data;
    const alpha = new Float32Array(CANVAS_SIZE * CANVAS_SIZE);

    let minX = CANVAS_SIZE;
    let maxX = -1;
    let minY = CANVAS_SIZE;
    let maxY = -1;
    let totalInk = 0;

    for (let y = 0; y < CANVAS_SIZE; y++) {
      const rowOffset = y * CANVAS_SIZE;
      for (let x = 0; x < CANVAS_SIZE; x++) {
        const a = data[(rowOffset + x) * 4 + 3] / 255;
        alpha[rowOffset + x] = a;
        totalInk += a;
        if (a > INK_THRESHOLD) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }

    // Fallback scan with lower threshold for hairline/ultra-light glyphs
    if (maxX < minX && totalInk > 0) {
      for (let y = 0; y < CANVAS_SIZE; y++) {
        const rowOffset = y * CANVAS_SIZE;
        for (let x = 0; x < CANVAS_SIZE; x++) {
          if (alpha[rowOffset + x] > 0.005) {
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
      }
    }

    const vector = new Float32Array(FEATURE_DIM);
    if (maxX < minX) {
      return { empty: true, vector, norm: 0 };
    }

    const inkWidth = maxX - minX + 1;
    const inkHeight = maxY - minY + 1;
    const inkCenterX = (minX + maxX + 1) * 0.5;
    const winLeft = inkCenterX - WIN_SIZE * 0.5;
    const cellSize = WIN_SIZE / GRID_SIZE;
    const cellArea = cellSize * cellSize;

    // Area-averaged downsampling to 24x24 (horizontally centered, fixed baseline vertically)
    const rawGrid = new Float32Array(GRID_SIZE * GRID_SIZE);

    for (let gy = 0; gy < GRID_SIZE; gy++) {
      const sy0 = WIN_TOP + gy * cellSize;
      const sy1 = sy0 + cellSize;
      const iy0 = Math.max(0, Math.floor(sy0));
      const iy1 = Math.min(CANVAS_SIZE - 1, Math.ceil(sy1) - 1);

      for (let gx = 0; gx < GRID_SIZE; gx++) {
        const sx0 = winLeft + gx * cellSize;
        const sx1 = sx0 + cellSize;
        const ix0 = Math.max(0, Math.floor(sx0));
        const ix1 = Math.min(CANVAS_SIZE - 1, Math.ceil(sx1) - 1);

        let sum = 0;
        for (let y = iy0; y <= iy1; y++) {
          const oy = Math.min(sy1, y + 1) - Math.max(sy0, y);
          if (oy <= 0) continue;
          const rowOffset = y * CANVAS_SIZE;
          for (let x = ix0; x <= ix1; x++) {
            const ox = Math.min(sx1, x + 1) - Math.max(sx0, x);
            if (ox <= 0) continue;
            sum += alpha[rowOffset + x] * ox * oy;
          }
        }
        rawGrid[gy * GRID_SIZE + gx] = sum / cellArea;
      }
    }

    // Blend 50% crisp 24x24 + 50% 3x3 Gaussian-smoothed 24x24 for 1px typeface tolerance
    const gridLen = GRID_SIZE * GRID_SIZE;
    for (let gy = 0; gy < GRID_SIZE; gy++) {
      for (let gx = 0; gx < GRID_SIZE; gx++) {
        let blurred = 0;
        let wSum = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const ny = gy + dy;
          if (ny < 0 || ny >= GRID_SIZE) continue;
          const wy = dy === 0 ? 2 : 1;
          for (let dx = -1; dx <= 1; dx++) {
            const nx = gx + dx;
            if (nx < 0 || nx >= GRID_SIZE) continue;
            const w = wy * (dx === 0 ? 2 : 1);
            blurred += rawGrid[ny * GRID_SIZE + nx] * w;
            wSum += w;
          }
        }
        const idx = gy * GRID_SIZE + gx;
        vector[idx] = 0.5 * rawGrid[idx] + 0.5 * (blurred / wSum);
      }
    }

    // Upper diacritic zone (above x-height: y in [8, 25]) & descender zone (below baseline: y in [49, 61])
    let upperZoneInk = 0;
    for (let y = 8; y <= 25; y++) {
      const rowOffset = y * CANVAS_SIZE;
      for (let x = minX; x <= maxX; x++) {
        upperZoneInk += alpha[rowOffset + x];
      }
    }
    let lowerZoneInk = 0;
    for (let y = 49; y <= 61; y++) {
      const rowOffset = y * CANVAS_SIZE;
      for (let x = minX; x <= maxX; x++) {
        lowerZoneInk += alpha[rowOffset + x];
      }
    }

    const aspectRatio = Math.min(3, inkWidth / Math.max(1, inkHeight)) / 3;
    const normWidth = Math.min(1, inkWidth / WIN_SIZE);
    const normHeight = Math.min(1, inkHeight / WIN_SIZE);
    const ascentExtent = Math.max(0, Math.min(1.2, (BASELINE_Y - minY) / 40));
    const descentExtent = Math.max(0, Math.min(1.2, (maxY + 1 - BASELINE_Y) / 14));
    const verticalCenter = Math.max(0, Math.min(1, (BASELINE_Y - (minY + maxY + 1) * 0.5) / 40));
    const normUpperInk = Math.min(1, upperZoneInk / Math.max(1, inkWidth * 10));
    const normLowerInk = Math.min(1, lowerZoneInk / Math.max(1, inkWidth * 8));

    vector[gridLen + 0] = aspectRatio * 1.5;
    vector[gridLen + 1] = normWidth * 1.5;
    vector[gridLen + 2] = normHeight * 1.5;
    vector[gridLen + 3] = ascentExtent * 2.0;
    vector[gridLen + 4] = descentExtent * 2.0;
    vector[gridLen + 5] = verticalCenter * 1.5;
    vector[gridLen + 6] = normUpperInk * 2.0;
    vector[gridLen + 7] = normLowerInk * 2.0;

    let normSq = 0;
    for (let i = 0; i < FEATURE_DIM; i++) {
      normSq += vector[i] * vector[i];
    }

    return {
      empty: false,
      vector,
      norm: Math.sqrt(normSq),
    };
  }

  function extractAlphabetFeatures(alphabet, fontSpec) {
    const features = new Array(alphabet.length);
    for (let i = 0; i < alphabet.length; i++) {
      features[i] = extractGlyphFeatures(alphabet[i], fontSpec);
    }
    return features;
  }

  /**
   * Combined normalized distance combining cosine distance and relative L2 distance.
   * Always returns a finite value in [0, 1] where 0 means identical.
   */
  function computeFeatureCost(featA, featB) {
    if (featA.empty && featB.empty) return 0;
    if (featA.empty || featB.empty || featA.norm === 0 || featB.norm === 0) return 1;

    const va = featA.vector;
    const vb = featB.vector;
    let dot = 0;
    let sqDiff = 0;

    for (let i = 0; i < FEATURE_DIM; i++) {
      const a = va[i];
      const b = vb[i];
      dot += a * b;
      const d = a - b;
      sqDiff += d * d;
    }

    const cosSim = Math.max(0, Math.min(1, dot / (featA.norm * featB.norm)));
    const cosDist = 1 - cosSim;
    const relL2 = Math.sqrt(sqDiff) / (featA.norm + featB.norm);
    return 0.55 * cosDist + 0.45 * relL2;
  }

  // ---------------------------------------------------------------------------
  // 2. Hungarian (Munkres) Optimal 1-to-1 Assignment Algorithm — O(N^3)
  // ---------------------------------------------------------------------------

  /**
   * Finds the minimum-cost 1-to-1 assignment for an N x N cost matrix.
   *
   * @param {number[][]} costMatrix
   * @returns {number[]} assignment where assignment[row] = col
   */
  function solveHungarian(costMatrix) {
    const n = costMatrix.length;
    if (n === 0) return [];

    const u = new Float64Array(n + 1);
    const v = new Float64Array(n + 1);
    const p = new Int32Array(n + 1);
    const way = new Int32Array(n + 1);

    for (let i = 1; i <= n; i++) {
      p[0] = i;
      let j0 = 0;
      const minv = new Float64Array(n + 1);
      minv.fill(Infinity);
      const used = new Uint8Array(n + 1);

      do {
        used[j0] = 1;
        const i0 = p[j0];
        let delta = Infinity;
        let j1 = 0;

        for (let j = 1; j <= n; j++) {
          if (!used[j]) {
            const cur = costMatrix[i0 - 1][j - 1] - u[i0] - v[j];
            if (cur < minv[j]) {
              minv[j] = cur;
              way[j] = j0;
            }
            if (minv[j] < delta) {
              delta = minv[j];
              j1 = j;
            }
          }
        }

        for (let j = 0; j <= n; j++) {
          if (used[j]) {
            u[p[j]] += delta;
            v[j] -= delta;
          } else {
            minv[j] -= delta;
          }
        }

        j0 = j1;
      } while (p[j0] !== 0);

      do {
        const j1 = way[j0];
        p[j0] = p[j1];
        j0 = j1;
      } while (j0 !== 0);
    }

    const assignment = new Array(n);
    for (let j = 1; j <= n; j++) {
      if (p[j] > 0) {
        assignment[p[j] - 1] = j - 1;
      }
    }
    return assignment;
  }

  function solveGroupMapping(alphabet, candidateFeatures, referenceFeatures) {
    const n = alphabet.length;
    const costMatrix = new Array(n);

    for (let i = 0; i < n; i++) {
      const row = new Array(n);
      for (let j = 0; j < n; j++) {
        row[j] = computeFeatureCost(candidateFeatures[i], referenceFeatures[j]);
      }
      costMatrix[i] = row;
    }

    const assignment = solveHungarian(costMatrix);

    let identityCount = 0;
    let sumIdentitySim = 0;
    let sumAssignedSim = 0;

    for (let i = 0; i < n; i++) {
      const assignedCol = assignment[i];
      if (assignedCol === i) {
        identityCount++;
      }
      sumIdentitySim += 1 - costMatrix[i][i];
      sumAssignedSim += 1 - costMatrix[i][assignedCol];
    }

    return {
      alphabet,
      assignment,
      identityCount,
      identityRatio: n > 0 ? identityCount / n : 1,
      avgIdentitySim: n > 0 ? sumIdentitySim / n : 1,
      avgAssignedSim: n > 0 ? sumAssignedSim / n : 1,
      simImprovement: n > 0 ? (sumAssignedSim - sumIdentitySim) / n : 0,
    };
  }

  function getReferenceFeaturesForSpec(fontWeight, fontStyle) {
    const refFont = getReferenceFontFamily();
    const refKey = makeFontKey(refFont, fontWeight, fontStyle);
    const cached = referenceFeatureCache.get(refKey);
    if (cached) {
      return cached;
    }

    const refFontSpec = `${fontStyle} ${fontWeight} ${FONT_SIZE_PX}px ${formatFontFamilyForCanvas(refFont)}`;
    const bundle = {
      lower: extractAlphabetFeatures(CYRILLIC_LOWER, refFontSpec),
      upper: extractAlphabetFeatures(CYRILLIC_UPPER, refFontSpec),
      digits: extractAlphabetFeatures(DIGITS, refFontSpec),
    };
    referenceFeatureCache.set(refKey, bundle);
    return bundle;
  }

  /**
   * Analyze a custom `@font-face` font and return a `Map<string, string>` mapping
   * obfuscated code points to standard UTF-8 characters.
   * Returns an empty `Map` when the font is already >90% standard Unicode.
   *
   * @param {string} fontFamily
   * @param {string|number} [fontWeight='400']
   * @param {string} [fontStyle='normal']
   * @returns {Promise<Map<string, string>>}
   */
  async function buildUnicodeMap(fontFamily, fontWeight = '400', fontStyle = 'normal') {
    const normFamily = String(fontFamily || '').trim();
    const normWeight = String(fontWeight || '400').trim() || '400';
    const normStyle = String(fontStyle || 'normal').trim() || 'normal';

    if (!normFamily) {
      return new Map();
    }

    const cacheKey = makeFontKey(normFamily, normWeight, normStyle);
    if (fontMapCache.has(cacheKey)) {
      return fontMapCache.get(cacheKey);
    }
    if (inFlightFontMaps.has(cacheKey)) {
      return inFlightFontMaps.get(cacheKey);
    }

    const taskPromise = (async () => {
      try {
        if (document.fonts && document.fonts.ready) {
          await document.fonts.ready;
        }

        const candidateFontSpec = `${normStyle} ${normWeight} ${FONT_SIZE_PX}px ${formatFontFamilyForCanvas(normFamily)}`;
        if (document.fonts && typeof document.fonts.load === 'function') {
          try {
            await Promise.race([
              document.fonts.load(candidateFontSpec, ALL_SAMPLE_CHARS),
              delay(FONT_LOAD_TIMEOUT_MS),
            ]);
          } catch {
            // Continue with whatever font faces are available
          }
        }

        const refFont = getReferenceFontFamily();
        if (normFamily.toLowerCase() === refFont.toLowerCase()) {
          const empty = new Map();
          fontMapCache.set(cacheKey, empty);
          return empty;
        }

        const refFeatures = getReferenceFeaturesForSpec(normWeight, normStyle);

        const candLower = extractAlphabetFeatures(CYRILLIC_LOWER, candidateFontSpec);
        const candUpper = extractAlphabetFeatures(CYRILLIC_UPPER, candidateFontSpec);
        const candDigits = extractAlphabetFeatures(DIGITS, candidateFontSpec);

        const lowerRes = solveGroupMapping(CYRILLIC_LOWER, candLower, refFeatures.lower);
        const upperRes = solveGroupMapping(CYRILLIC_UPPER, candUpper, refFeatures.upper);
        const digitRes = solveGroupMapping(DIGITS, candDigits, refFeatures.digits);

        const applyLower = lowerRes.identityRatio <= IDENTITY_SKIP_RATIO;
        const applyUpper = upperRes.identityRatio <= IDENTITY_SKIP_RATIO;
        const applyDigits =
          digitRes.identityRatio < 1 &&
          digitRes.simImprovement > DIGIT_SIMILARITY_IMPROVEMENT_THRESHOLD &&
          digitRes.avgAssignedSim >= DIGIT_MIN_ASSIGNED_SIMILARITY;

        const charMap = new Map();
        let totalMapped = 0;
        let totalIdentity = 0;

        const addGroup = (res, shouldApply) => {
          const len = res.alphabet.length;
          totalMapped += len;
          if (!shouldApply) {
            totalIdentity += len;
            for (let i = 0; i < len; i++) {
              charMap.set(res.alphabet[i], res.alphabet[i]);
            }
            return;
          }
          for (let i = 0; i < len; i++) {
            const src = res.alphabet[i];
            const dst = res.alphabet[res.assignment[i]];
            charMap.set(src, dst);
            if (src === dst) {
              totalIdentity++;
            }
          }
        };

        addGroup(lowerRes, applyLower);
        addGroup(upperRes, applyUpper);
        if (applyDigits) {
          addGroup(digitRes, true);
        }

        const overallIdentityRatio = totalMapped > 0 ? totalIdentity / totalMapped : 1;
        if (overallIdentityRatio > IDENTITY_SKIP_RATIO) {
          const empty = new Map();
          fontMapCache.set(cacheKey, empty);
          return empty;
        }

        fontMapCache.set(cacheKey, charMap);
        return charMap;
      } catch {
        const empty = new Map();
        fontMapCache.set(cacheKey, empty);
        return empty;
      } finally {
        inFlightFontMaps.delete(cacheKey);
      }
    })();

    inFlightFontMaps.set(cacheKey, taskPromise);
    return taskPromise;
  }

  function applyCharMap(text, charMap) {
    if (!text || !charMap || charMap.size === 0) {
      return text;
    }
    let out = '';
    let changed = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      const mapped = charMap.get(ch);
      if (mapped !== undefined && mapped !== ch) {
        out += mapped;
        changed = true;
      } else {
        out += ch;
      }
    }
    return changed ? out : text;
  }

  // ---------------------------------------------------------------------------
  // 3. Original Font Measurement (with Temporary Class Removal)
  // ---------------------------------------------------------------------------

  /**
   * Temporarily removes `NORMALIZED_HTML_CLASS` from `document.documentElement`
   * before calling `getComputedStyle(el)` so the original `@font-face` family is
   * measured rather than the normalized fallback font.
   */
  function measureOriginalFontSpecs(elements) {
    const specs = new Map();
    if (!elements || elements.length === 0) return specs;

    const docEl = document.documentElement;
    const hadClass = Boolean(docEl && docEl.classList.contains(NORMALIZED_HTML_CLASS));

    if (hadClass) {
      pauseObserver();
      docEl.classList.remove(NORMALIZED_HTML_CLASS);
    }

    try {
      for (const el of elements) {
        const cs = safeGetComputedStyle(el);
        if (!cs) continue;
        const fontFamily = (cs.fontFamily || '').trim();
        const fontWeight = (cs.fontWeight || '400').trim() || '400';
        const fontStyle = (cs.fontStyle || 'normal').trim() || 'normal';
        if (!fontFamily) continue;

        const key = makeFontKey(fontFamily, fontWeight, fontStyle);
        const spec = { fontFamily, fontWeight, fontStyle, key };
        specs.set(el, spec);
        elementFontKeyMap.set(el, key);
      }
    } finally {
      if (hadClass) {
        docEl.classList.add(NORMALIZED_HTML_CLASS);
        resumeObserver();
      }
    }

    return specs;
  }

  function measureOriginalFontSpec(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) return null;
    const specs = measureOriginalFontSpecs([el]);
    return specs.get(el) || null;
  }

  // ---------------------------------------------------------------------------
  // 4. DOM Normalization, Restoration & Synchronous Node Lookup
  // ---------------------------------------------------------------------------

  /**
   * Prepare font maps and raw text snapshots for all elements matching
   * `TARGET_FONT_SELECTORS` under `root`. Does NOT mutate DOM text, so
   * `extractor.js` can call it safely even when visual normalization is OFF.
   *
   * @param {Document | Element} [root=document]
   * @returns {Promise<void>}
   */
  async function ensureReady(root = document) {
    if (document.fonts && document.fonts.ready) {
      await document.fonts.ready;
    }

    const matchedElements = findMatchedElements(root);
    if (matchedElements.length === 0) {
      return;
    }

    // Collect every text node's parent element (and the matched container itself)
    const elementsToMeasure = new Set();
    for (const el of matchedElements) {
      elementsToMeasure.add(el);
      const textNodes = collectTextNodesInElement(el);
      for (const tn of textNodes) {
        recordRawNodeValue(tn);
        if (tn.parentElement) {
          elementsToMeasure.add(tn.parentElement);
        }
      }
    }

    const specsByEl = measureOriginalFontSpecs(Array.from(elementsToMeasure));
    const uniqueSpecs = new Map();
    for (const spec of specsByEl.values()) {
      if (!uniqueSpecs.has(spec.key)) {
        uniqueSpecs.set(spec.key, spec);
      }
    }

    if (uniqueSpecs.size === 0) {
      return;
    }

    await Promise.all(
      Array.from(uniqueSpecs.values()).map((spec) =>
        buildUnicodeMap(spec.fontFamily, spec.fontWeight, spec.fontStyle)
      )
    );
  }

  function resolveCharMapForTextNode(textNode) {
    const parentEl = textNode ? textNode.parentElement : null;
    if (!parentEl || isIgnoredOrMathElement(parentEl)) {
      return null;
    }

    let fontKey = elementFontKeyMap.get(parentEl);
    if (!fontKey) {
      const spec = measureOriginalFontSpec(parentEl);
      if (spec) {
        fontKey = spec.key;
      }
    }

    if (fontKey && fontMapCache.has(fontKey)) {
      return fontMapCache.get(fontKey);
    }

    // Fallback to nearest matched target container's cached font key
    const combined = getCombinedTargetSelector();
    if (combined) {
      const targetAncestor = safeClosest(parentEl, combined);
      if (targetAncestor) {
        const ancestorKey = elementFontKeyMap.get(targetAncestor);
        if (ancestorKey && fontMapCache.has(ancestorKey)) {
          return fontMapCache.get(ancestorKey);
        }
      }
    }

    return null;
  }

  /**
   * Synchronously returns clean UTF-8 text for a DOM Text node, regardless of
   * whether visual DOM normalization is currently toggled ON or OFF.
   *
   * @param {Node} textNode
   * @returns {string}
   */
  function getNormalizedTextForNode(textNode) {
    if (!textNode || textNode.nodeType !== Node.TEXT_NODE) {
      return '';
    }

    const parentEl = textNode.parentElement;
    if (!parentEl || isIgnoredOrMathElement(parentEl) || !isInsideTargetSelector(parentEl)) {
      return textNode.nodeValue || '';
    }

    const rawText = rawNodeMap.has(textNode) ? rawNodeMap.get(textNode) : textNode.nodeValue || '';
    if (!rawText) {
      return '';
    }

    const charMap = resolveCharMapForTextNode(textNode);
    if (!charMap || charMap.size === 0) {
      return rawText;
    }

    return applyCharMap(rawText, charMap);
  }

  function applyDomNormalization(root = document) {
    ensureOverrideStyleElement();
    const matchedElements = findMatchedElements(root);

    pauseObserver();
    try {
      const visitedNodes = new Set();
      for (const el of matchedElements) {
        const textNodes = collectTextNodesInElement(el);
        for (const tn of textNodes) {
          if (visitedNodes.has(tn)) continue;
          visitedNodes.add(tn);

          const rawText = recordRawNodeValue(tn);
          if (!rawText) continue;

          const charMap = resolveCharMapForTextNode(tn);
          if (!charMap || charMap.size === 0) continue;

          const normalized = applyCharMap(rawText, charMap);
          if (tn.nodeValue !== normalized) {
            tn.nodeValue = normalized;
          }
        }
      }

      if (document.documentElement) {
        document.documentElement.classList.add(NORMALIZED_HTML_CLASS);
      }
    } finally {
      resumeObserver();
    }
  }

  function restoreDomNormalization(root = document) {
    pauseObserver();
    try {
      const restored = new Set();

      // 1. Restore all text nodes currently under matched selectors
      const matchedElements = findMatchedElements(root);
      for (const el of matchedElements) {
        const textNodes = collectTextNodesInElement(el);
        for (const tn of textNodes) {
          if (restored.has(tn)) continue;
          if (rawNodeMap.has(tn)) {
            const raw = rawNodeMap.get(tn);
            if (tn.nodeValue !== raw) {
              tn.nodeValue = raw;
            }
            restored.add(tn);
          }
        }
      }

      // 2. Restore any previously processed nodes tracked via WeakRef (e.g. if classes changed)
      for (const ref of Array.from(trackedNodeRefs)) {
        const tn = ref.deref();
        if (!tn) {
          trackedNodeRefs.delete(ref);
          continue;
        }
        if (restored.has(tn)) continue;
        if (rawNodeMap.has(tn)) {
          const raw = rawNodeMap.get(tn);
          if (tn.nodeValue !== raw) {
            tn.nodeValue = raw;
          }
          restored.add(tn);
        }
      }

      if (document.documentElement) {
        document.documentElement.classList.remove(NORMALIZED_HTML_CLASS);
      }
    } finally {
      resumeObserver();
    }
  }

  async function persistEnabledState(enabled) {
    try {
      if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
        await chrome.storage.local.set({ [STORAGE_KEY]: Boolean(enabled) });
      }
    } catch {
      // Ignore storage failures in restricted contexts
    }
  }

  async function readPersistedEnabledState() {
    try {
      if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
        const data = await chrome.storage.local.get([STORAGE_KEY]);
        if (data && typeof data[STORAGE_KEY] === 'boolean') {
          return data[STORAGE_KEY];
        }
      }
    } catch {
      // Fall back to default `true`
    }
    return true;
  }

  /**
   * Toggle visual DOM normalization ON or OFF, persisting the preference in
   * `chrome.storage.local` under `qaNormalizeEnabled`.
   *
   * @param {boolean} enabled
   * @param {{ persist?: boolean }} [options]
   * @returns {Promise<boolean>}
   */
  async function setEnabled(enabled, options = {}) {
    const nextEnabled = Boolean(enabled);
    const shouldPersist = options.persist !== false;
    const myEpoch = ++stateEpoch;
    enabledState = nextEnabled;

    if (shouldPersist) {
      await persistEnabledState(nextEnabled);
    }

    if (myEpoch !== stateEpoch) {
      return enabledState;
    }

    if (nextEnabled) {
      await ensureReady(document);
      if (myEpoch !== stateEpoch || !enabledState) {
        return enabledState;
      }
      applyDomNormalization(document);
    } else {
      restoreDomNormalization(document);
    }

    return enabledState;
  }

  function isEnabled() {
    return enabledState;
  }

  // ---------------------------------------------------------------------------
  // 5. Clean Task Export Helpers (`#taskhtml`)
  // ---------------------------------------------------------------------------

  function resolveTaskExportRoot(root) {
    if (root && root.nodeType === Node.ELEMENT_NODE) {
      return root;
    }
    const taskHtml = document.getElementById('taskhtml');
    if (taskHtml) return taskHtml;

    if (window.__YK_QA__ && window.__YK_QA__.extractor && typeof window.__YK_QA__.extractor.findTaskContainer === 'function') {
      const found = window.__YK_QA__.extractor.findTaskContainer();
      if (found) return found;
    }

    return document.querySelector('.taskhtmlwrapper, .taskbody, form.taskForm') || null;
  }

  function buildNormalizedClone(targetEl) {
    if (!targetEl) return null;
    const clone = targetEl.cloneNode(true);

    // Walk live DOM and cloned DOM in exact parallel order to write clean UTF-8 text
    const liveStack = [targetEl];
    const cloneStack = [clone];

    while (liveStack.length > 0) {
      const liveNode = liveStack.pop();
      const cloneNode = cloneStack.pop();

      if (liveNode.nodeType === Node.TEXT_NODE && cloneNode.nodeType === Node.TEXT_NODE) {
        cloneNode.nodeValue = getNormalizedTextForNode(liveNode);
        continue;
      }

      const liveChildren = liveNode.childNodes;
      const cloneChildren = cloneNode.childNodes;
      const len = Math.min(liveChildren.length, cloneChildren.length);
      for (let i = len - 1; i >= 0; i--) {
        liveStack.push(liveChildren[i]);
        cloneStack.push(cloneChildren[i]);
      }
    }

    return clone;
  }

  /**
   * Returns clean UTF-8 plain text of `#taskhtml` (or optional `root`),
   * even when visual DOM normalization is toggled OFF.
   *
   * @param {Element} [root]
   * @returns {string}
   */
  function getCleanTaskText(root) {
    const target = resolveTaskExportRoot(root);
    if (!target) return '';

    const parts = [];

    function walk(node) {
      if (!node) return;
      if (node.nodeType === Node.TEXT_NODE) {
        parts.push(getNormalizedTextForNode(node));
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      if (SKIPPED_TAG_NAMES.has(node.tagName)) return;
      if (safeMatches(node, IGNORED_UI_SELECTOR)) return;

      if (node.hidden || node.getAttribute('aria-hidden') === 'true') {
        return;
      }
      const cs = safeGetComputedStyle(node);
      if (cs && (cs.display === 'none' || cs.visibility === 'hidden')) {
        return;
      }

      if (node.tagName === 'BR') {
        parts.push('\n');
        return;
      }

      const isBlock = BLOCK_TAG_NAMES.has(node.tagName);
      if (isBlock) parts.push('\n');
      for (const child of node.childNodes) {
        walk(child);
      }
      if (isBlock) parts.push('\n');
    }

    walk(target);

    const raw = parts
      .join('')
      .replace(/\u00A0/g, ' ')
      .replace(/[\u200B-\u200D\uFEFF]/g, '')
      .replace(/\r\n?/g, '\n');

    const lines = raw.split('\n').map((l) => l.replace(/[ \t]+/g, ' ').trim());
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

  /**
   * Returns clean UTF-8 `outerHTML` of `#taskhtml` (or optional `root`),
   * without mutating the live DOM.
   *
   * @param {Element} [root]
   * @returns {string}
   */
  function getCleanTaskHtml(root) {
    const target = resolveTaskExportRoot(root);
    if (!target) return '';

    const normalizedClone = buildNormalizedClone(target);
    return normalizedClone ? normalizedClone.outerHTML : '';
  }

  // ---------------------------------------------------------------------------
  // 6. Debounced MutationObserver (Ignoring Internal DOM Writes)
  // ---------------------------------------------------------------------------

  function pauseObserver() {
    observerPauseDepth++;
    if (observer && observerPauseDepth === 1) {
      try {
        observer.takeRecords();
        observer.disconnect();
      } catch {
        // Ignore
      }
    }
  }

  function resumeObserver() {
    if (observerPauseDepth <= 0) {
      observerPauseDepth = 0;
      return;
    }
    observerPauseDepth--;
    if (observerPauseDepth === 0 && observer) {
      const target = document.body || document.documentElement;
      if (target) {
        try {
          observer.observe(target, {
            childList: true,
            subtree: true,
            characterData: true,
          });
        } catch {
          // Ignore
        }
      }
    }
  }

  function mutationTouchesTargetSelector(mutation) {
    const combined = getCombinedTargetSelector();
    if (!combined) return false;

    if (mutation.type === 'characterData') {
      const target = mutation.target;
      if (target && target.nodeType === Node.TEXT_NODE && target.parentElement) {
        if (isIgnoredOrMathElement(target.parentElement)) return false;
        if (isInsideTargetSelector(target.parentElement)) {
          // External script updated text content; capture the new raw text
          rawNodeMap.set(target, target.nodeValue || '');
          if (typeof WeakRef === 'function') {
            trackedNodeRefs.add(new WeakRef(target));
          }
          return true;
        }
      }
      return false;
    }

    if (mutation.type === 'childList') {
      const containerEl =
        mutation.target && mutation.target.nodeType === Node.ELEMENT_NODE
          ? mutation.target
          : mutation.target && mutation.target.parentElement;

      if (containerEl && safeClosest(containerEl, IGNORED_UI_SELECTOR)) {
        return false;
      }

      if (containerEl && isInsideTargetSelector(containerEl)) {
        return mutation.addedNodes.length > 0;
      }

      for (const node of mutation.addedNodes) {
        if (node.nodeType === Node.ELEMENT_NODE) {
          if (node.id === STYLE_TAG_ID || safeMatches(node, IGNORED_UI_SELECTOR)) {
            continue;
          }
          if (safeMatches(node, combined)) {
            return true;
          }
          try {
            if (typeof node.querySelector === 'function' && node.querySelector(combined)) {
              return true;
            }
          } catch {
            // Invalid selector
          }
        } else if (node.nodeType === Node.TEXT_NODE && node.parentElement) {
          if (isInsideTargetSelector(node.parentElement)) {
            return true;
          }
        }
      }
    }

    return false;
  }

  function scheduleMutationSweep() {
    if (mutationTimer !== null) {
      clearTimeout(mutationTimer);
    }
    mutationTimer = setTimeout(async () => {
      mutationTimer = null;
      const sweepEpoch = stateEpoch;
      try {
        await ensureReady(document);
        if (sweepEpoch === stateEpoch && enabledState) {
          applyDomNormalization(document);
        }
      } catch {
        // Ignore transient mutation errors
      }
    }, MUTATION_DEBOUNCE_MS);
  }

  function startMutationObserver() {
    if (observer || typeof MutationObserver !== 'function') return;
    const observeTarget = document.body || document.documentElement;
    if (!observeTarget) return;

    observer = new MutationObserver((mutations) => {
      if (observerPauseDepth > 0) return;
      let relevant = false;
      for (const m of mutations) {
        if (mutationTouchesTargetSelector(m)) {
          relevant = true;
        }
      }
      if (relevant) {
        scheduleMutationSweep();
      }
    });

    observer.observe(observeTarget, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  }

  function listenForStorageChanges() {
    try {
      if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.onChanged) {
        chrome.storage.onChanged.addListener((changes, areaName) => {
          if (areaName !== 'local' || !changes[STORAGE_KEY]) return;
          const nextVal = Boolean(changes[STORAGE_KEY].newValue);
          if (nextVal !== enabledState) {
            setEnabled(nextVal, { persist: false });
          }
        });
      }
    } catch {
      // Ignore if chrome.storage.onChanged is unavailable
    }
  }

  // ---------------------------------------------------------------------------
  // 7. Bootstrap & Public API
  // ---------------------------------------------------------------------------

  async function init() {
    if (initPromise) return initPromise;

    initPromise = (async () => {
      ensureOverrideStyleElement();
      startMutationObserver();
      listenForStorageChanges();

      const storedEnabled = await readPersistedEnabledState();
      const myEpoch = stateEpoch;
      enabledState = storedEnabled;

      await ensureReady(document);

      if (myEpoch !== stateEpoch) {
        return;
      }

      if (enabledState) {
        applyDomNormalization(document);
      } else {
        restoreDomNormalization(document);
      }
    })();

    return initPromise;
  }

  function clearCache() {
    fontMapCache.clear();
    inFlightFontMaps.clear();
    referenceFeatureCache.clear();
    cachedReferenceFont = null;
  }

  const api = {
    version: VERSION,
    TARGET_FONT_SELECTORS,
    NORMALIZED_HTML_CLASS,
    STORAGE_KEY,
    buildUnicodeMap,
    ensureReady,
    setEnabled,
    isEnabled,
    getNormalizedTextForNode,
    getCleanTaskText,
    getCleanTaskHtml,
    clearCache,
  };

  ykNs.normalizer = api;

  // Auto-initialize once DOM is ready
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      init();
    }, { once: true });
  } else {
    init();
  }
})();
