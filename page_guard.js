(function () {
  'use strict';

  // 1. Visibility & focus state
  try {
    Object.defineProperty(document, 'hidden', { get: () => false, configurable: true });
    Object.defineProperty(Document.prototype, 'hidden', { get: () => false, configurable: true });
    Object.defineProperty(document, 'visibilityState', { get: () => 'visible', configurable: true });
    Object.defineProperty(Document.prototype, 'visibilityState', { get: () => 'visible', configurable: true });
    Object.defineProperty(document, 'webkitVisibilityState', { get: () => 'visible', configurable: true });
    Object.defineProperty(Document.prototype, 'webkitVisibilityState', { get: () => 'visible', configurable: true });
    document.hasFocus = () => true;
    Document.prototype.hasFocus = () => true;
  } catch (e) {}

  // 2. Window size alignment (DevTools docking)
  try {
    Object.defineProperty(window, 'outerWidth', { get: () => window.innerWidth, configurable: true });
    Object.defineProperty(window, 'outerHeight', { get: () => window.innerHeight, configurable: true });
  } catch (e) {}

  // 3. Console anti-detection
  try {
    const methods = ['log', 'debug', 'info', 'warn', 'error', 'table', 'dir', 'trace'];
    for (const m of methods) {
      const orig = console[m];
      if (typeof orig !== 'function') continue;
      console[m] = function (...args) {
        for (const arg of args) {
          if (arg && (arg instanceof RegExp || arg instanceof Element || arg instanceof Date || typeof arg === 'function')) {
            return;
          }
        }
        return orig.apply(console, args);
      };
    }
    console.clear = function () {};
  } catch (e) {}

  // 4. Neutralize inline document/window handlers only
  const blockedProps = [
    'onblur', 'onfocusout', 'onvisibilitychange', 'onwebkitvisibilitychange',
    'onmouseleave', 'onpagehide', 'oncontextmenu', 'oncopy', 'oncut', 'onselectstart'
  ];
  for (const prop of blockedProps) {
    try {
      Object.defineProperty(window, prop, { get: () => null, set: () => {}, configurable: true });
      Object.defineProperty(document, prop, { get: () => null, set: () => {}, configurable: true });
    } catch (e) {}
  }

  // 5. Selective addEventListener guard (does NOT break .ykl-select or drag-and-drop)
  const originalAddEventListener = EventTarget.prototype.addEventListener;
  let metaPressed = false;
  let metaResetTimer = null;

  const isGlobalTarget = (target) =>
    target === window ||
    target === document ||
    target === document.documentElement ||
    target === document.body;

  const isBlockedKey = (e) => {
    if (
      e.metaKey || e.key === 'Meta' || e.key === 'OS' ||
      (e.code && e.code.startsWith('Meta')) ||
      e.keyCode === 91 || e.keyCode === 92 || e.keyCode === 93
    ) {
      metaPressed = true;
      clearTimeout(metaResetTimer);
      metaResetTimer = setTimeout(() => { metaPressed = false; }, 1500);
      return true;
    }
    if (metaPressed) return true;
    if (e.key === 'PrintScreen' || e.keyCode === 44) return true;
    if (e.key === 'F12' || e.keyCode === 123) return true;

    const k = (e.key || '').toLowerCase();
    if ((e.ctrlKey || e.metaKey) && e.shiftKey) {
      if (k === 'i' || k === 'j' || k === 'c' || e.keyCode === 73 || e.keyCode === 74 || e.keyCode === 67) {
        return true;
      }
    }
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey) {
      if (k === 'u' || k === 's' || k === 'p' || e.keyCode === 85 || e.keyCode === 83 || e.keyCode === 80) {
        return true;
      }
    }
    return false;
  };

  const isCopyCombo = (e) => {
    const k = (e.key || '').toLowerCase();
    return (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && (k === 'c' || e.keyCode === 67);
  };

  EventTarget.prototype.addEventListener = function (type, listener, options) {
    if (!listener) return;
    const lowerType = String(type).toLowerCase();

    if (['visibilitychange', 'webkitvisibilitychange', 'pagehide', 'copy', 'cut', 'selectstart'].includes(lowerType)) {
      if (isGlobalTarget(this)) return;
    }
    if (['blur', 'focusout', 'mouseleave'].includes(lowerType)) {
      if (isGlobalTarget(this)) return;
    }
    if (['keydown', 'keyup', 'keypress'].includes(lowerType) && isGlobalTarget(this)) {
      const wrapped = function (e) {
        if (isBlockedKey(e) || isCopyCombo(e)) return;
        return typeof listener === 'function' ? listener.apply(this, arguments) : listener.handleEvent(e);
      };
      return originalAddEventListener.call(this, type, wrapped, options);
    }

    return originalAddEventListener.call(this, type, listener, options);
  };

  const captureKeyHandler = (e) => {
    if (isCopyCombo(e)) {
      e.stopImmediatePropagation();
      return;
    }
    if (isBlockedKey(e)) {
      e.stopImmediatePropagation();
      e.preventDefault();
    }
    if (e.type === 'keyup' && !e.metaKey && e.key !== 'Meta') {
      metaPressed = false;
      clearTimeout(metaResetTimer);
    }
  };

  for (const type of ['keydown', 'keyup', 'keypress']) {
    originalAddEventListener.call(window, type, captureKeyHandler, true);
    originalAddEventListener.call(document, type, captureKeyHandler, true);
  }
  for (const type of ['contextmenu', 'cut', 'selectstart']) {
    originalAddEventListener.call(window, type, (e) => e.stopImmediatePropagation(), true);
    originalAddEventListener.call(document, type, (e) => e.stopImmediatePropagation(), true);
  }

  // 6. Strip debugger loops safely
  try {
    const OrigFunction = window.Function;
    window.Function = new Proxy(OrigFunction, {
      construct(target, args) {
        if (args.some((a) => typeof a === 'string' && a.includes('debugger'))) {
          return function () {};
        }
        return new target(...args);
      },
      apply(target, thisArg, args) {
        if (args.some((a) => typeof a === 'string' && a.includes('debugger'))) {
          return function () {};
        }
        return target.apply(thisArg, args);
      }
    });

    const origEval = window.eval;
    window.eval = function (code) {
      if (typeof code === 'string' && code.includes('debugger')) {
        code = code.replace(/debugger\s*;?/g, '');
      }
      return origEval.call(this, code);
    };
  } catch (e) {}
})();
