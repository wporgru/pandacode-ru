/*
 * PandaCode RU — runtime Russian translation overlay.
 *
 * Loaded as a classic script after the app's own bundle. It walks the DOM once,
 * then follows mutations, replacing exact English UI strings from ru.json with
 * Russian. User and agent content, code blocks, the transcript and inputs are
 * left alone.
 *
 * The dictionary is injected by src/inject.mjs as window.__PANDA_RU__.
 * This file has no network access, no dependencies and no telemetry.
 */
(function (root) {
  'use strict';

  const DICT = root.__PANDA_RU__ || { ui: {}, backend: {} };
  const UI = DICT.ui || {};
  const BACKEND = DICT.backend || {};
  const PATTERN_KEYS = root.__PANDA_RU_PATTERNS__ || [];
  const STORAGE_KEY = 'pandacode.ru';

  const ATTRS = [
    'title', 'aria-label', 'aria-description', 'placeholder', 'alt',
    'data-tip', 'data-tooltip', 'data-title',
  ];

  // Code, user content and form values stay in their original language. Exact
  // UI labels inside these containers are rare; leaving them English is safer
  // than translating someone's code or a project name.
  const SKIP_SELECTOR = [
    'pre', 'code', 'kbd', 'samp', 'textarea',
    'script', 'style', 'noscript',
    '.message', '.markdown', '.md',
    '.terminal', '.xterm', '.diff', '.code-block',
    '.task-title', '.task-name', '.project-name', '.session-title',
    '.thread-title', '.message-text', '.prompt-text',
    '[contenteditable="true"]', '[data-no-ru]',
  ].join(',');

  const CYRILLIC = /[А-Яа-яЁё]/;
  const LATIN = /[A-Za-z]/;

  function normalizeLookup(value) {
    return value.replace(/\s+/g, ' ').replace(/[\u2018\u2019]/g, "'");
  }

  let matcher = null;
  let observer = null;
  let running = false;
  const lastText = new WeakMap();
  const lastAttr = new WeakMap();
  const stats = { text: 0, attrs: 0, startedAt: 0, version: 1 };

  function escapeRegExp(value) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function compilePattern(key, value) {
    if (key.trim() !== key || !key.includes('{')) return null;
    if (key.length > 400 || value.length > 800) return null;
    if (!/\{\d+\}/.test(key)) return null;
    if (!/\{\d+\}/.test(value)) return null;

    const parts = key.split(/(\{\d+\})/);
    const valueParts = value.split(/(\{\d+\})/);
    const keyIndices = parts.filter(part => /^\{\d+\}$/.test(part)).map(part => Number(part.slice(1, -1)));
    const valueIndices = valueParts.filter(part => /^\{\d+\}$/.test(part)).map(part => Number(part.slice(1, -1)));
    if (!keyIndices.length || keyIndices.length > 4) return null;
    if (new Set(keyIndices).size !== keyIndices.length) return null;
    for (const index of valueIndices) if (!keyIndices.includes(index)) return null;
    for (const index of keyIndices) if (!valueIndices.includes(index)) return null;

    // A pattern that is almost all placeholder would match user text.
    const literal = parts.filter(part => !/^\{\d+\}$/.test(part)).join('');
    if (literal.trim().length < 4) return null;

    let source = '^';
    const order = [];
    for (const part of parts) {
      if (/^\{\d+\}$/.test(part)) {
        source += '(.+?)';
        order.push(Number(part.slice(1, -1)));
      } else {
        source += escapeRegExp(part);
      }
    }
    source += '$';

    let regex;
    try {
      regex = new RegExp(source, 'u');
    } catch {
      return null;
    }
    return { regex, order, valueParts, literal: literal.trim().length };
  }

  function buildMatcher(ui, backend, patternKeys) {
    const exact = new Map();
    for (const [key, value] of Object.entries(ui)) {
      // Fragment keys such as " and " are for source-level concatenation;
      // a whole DOM text node never needs them.
      if (key.trim() !== key || key.length < 2) continue;
      if (!LATIN.test(key)) continue;
      exact.set(key, value);
      const norm = normalizeLookup(key);
      if (norm !== key && !exact.has(norm)) exact.set(norm, value);
    }
    const backendExact = new Map();
    for (const [key, value] of Object.entries(backend)) {
      if (key.trim() !== key || key.length < 2) continue;
      if (!LATIN.test(key)) continue;
      backendExact.set(key, value);
      const norm = normalizeLookup(key);
      if (norm !== key && !backendExact.has(norm)) backendExact.set(norm, value);
    }
    const patterns = [];
    // Templates are opt-in. Auto-compiling every "{0}" key made phrases such
    // as "Filter tasks" match "{0} tasks"; a curated list keeps the chrome
    // predictable and leaves uncertain dynamic strings in English.
    for (const key of patternKeys) {
      const value = ui[key];
      if (typeof value !== 'string') continue;
      const compiled = compilePattern(normalizeLookup(key), value);
      if (compiled) patterns.push(compiled);
    }
    patterns.sort((a, b) => b.literal - a.literal);
    return { exact, backendExact, patterns, cache: new Map() };
  }

  function applyPattern(pattern, match) {
    let out = '';
    for (const part of pattern.valueParts) {
      const placeholder = /^\{(\d+)\}$/.exec(part);
      if (!placeholder) {
        out += part;
        continue;
      }
      const position = pattern.order.indexOf(Number(placeholder[1]));
      if (position < 0) {
        out += part;
        continue;
      }
      const raw = match[position + 1];
      const core = raw.trim();
      const known = matcher.exact.get(core);
      out += known ? raw.replace(core, known) : raw;
    }
    return out;
  }

  function translateCore(text, options) {
    if (!text || !LATIN.test(text)) return null;
    if (CYRILLIC.test(text)) return null;
    if (!matcher) matcher = buildMatcher(UI, BACKEND, PATTERN_KEYS);

    const usePatterns = options !== false;
    const cacheKey = (usePatterns ? 'u:' : 'e:') + text;
    if (matcher.cache.has(cacheKey)) return matcher.cache.get(cacheKey);

    const normText = normalizeLookup(text);
    let result = null;
    if (matcher.exact.has(text)) {
      result = matcher.exact.get(text);
    } else if (normText !== text && matcher.exact.has(normText)) {
      result = matcher.exact.get(normText);
    } else if (matcher.backendExact.has(text)) {
      // A stable Rust error is an exact key; never let a broader UI template
      // (for example "Could not read {0}.") rewrite half of it.
      result = matcher.backendExact.get(text);
    } else if (normText !== text && matcher.backendExact.has(normText)) {
      result = matcher.backendExact.get(normText);
    } else if (usePatterns && normText.length <= 800) {
      for (const pattern of matcher.patterns) {
        const match = pattern.regex.exec(normText);
        if (!match) continue;
        result = applyPattern(pattern, match);
        break;
      }
    }

    if (result === null && matcher.backendExact.has(text)) result = matcher.backendExact.get(text);
    if (matcher.cache.size > 20000) matcher.cache.clear();
    matcher.cache.set(cacheKey, result);
    return result;
  }

  /** Translate a complete string, preserving its leading and trailing whitespace. */
  function translateString(text, options) {
    if (typeof text !== 'string' || !text) return null;
    const parts = /^(\s*)([\s\S]*?)(\s*)$/.exec(text);
    if (!parts) return null;
    const core = parts[2];
    if (!core) return null;
    const translated = translateCore(core, options);
    return translated === null || translated === core ? null : parts[1] + translated + parts[3];
  }

  function skipped(element) {
    if (!element || element.nodeType !== 1) return false;
    if (element.closest(SKIP_SELECTOR)) return true;
    const tag = element.tagName;
    return tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT';
  }

  function translateTextNode(node) {
    const value = node && node.nodeValue;
    if (!value || !value.trim()) return;
    if (lastText.get(node) === value) return;
    const parent = node.parentElement;
    if (skipped(parent)) return;
    const exactOnly = Boolean(parent && parent.closest('select, option'));
    const translated = translateString(value, !exactOnly);
    if (translated && translated !== value) {
      lastText.set(node, translated);
      node.nodeValue = translated;
      stats.text++;
    }
  }

  function translateAttribute(element, name) {
    if (!element || element.nodeType !== 1 || !element.hasAttribute(name)) return;
    const value = element.getAttribute(name);
    if (!value || !value.trim()) return;
    const previous = lastAttr.get(element);
    if (previous && previous.get(name) === value) return;
    const translated = translateString(value);
    if (!translated || translated === value) return;
    if (!previous) lastAttr.set(element, new Map());
    lastAttr.get(element).set(name, translated);
    element.setAttribute(name, translated);
    stats.attrs++;
  }

  function translateElementAttributes(element) {
    for (const name of ATTRS) translateAttribute(element, name);
  }

  function translateTree(node) {
    if (!node) return;
    if (node.nodeType === 3) {
      translateTextNode(node);
      return;
    }
    if (node.nodeType !== 1 && node.nodeType !== 9) return;
    if (node.nodeType === 1) {
      translateElementAttributes(node);
      if (skipped(node)) return;
    }

    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    let current = walker.nextNode();
    while (current) {
      translateTextNode(current);
      current = walker.nextNode();
    }

    if (node.querySelectorAll) {
      for (const element of node.querySelectorAll('*')) translateElementAttributes(element);
    }
  }

  function flush(records) {
    for (const record of records) {
      if (record.type === 'childList') {
        for (const added of record.addedNodes) translateTree(added);
      } else if (record.type === 'characterData') {
        translateTextNode(record.target);
      } else if (record.type === 'attributes' && record.attributeName) {
        translateAttribute(record.target, record.attributeName);
      }
    }
  }

  function enabled() {
    try { return root.localStorage.getItem(STORAGE_KEY) !== 'off'; } catch { return true; }
  }

  function start() {
    if (running || typeof document === 'undefined') return;
    if (!document.body) {
      document.addEventListener('DOMContentLoaded', start, { once: true });
      return;
    }
    if (!enabled()) return;

    matcher = buildMatcher(UI, BACKEND, PATTERN_KEYS);
    running = true;
    stats.startedAt = Date.now();
    document.documentElement.lang = 'ru';
    translateTree(document.body);
    if (document.title) {
      const title = translateString(document.title);
      if (title) document.title = title;
    }

    observer = new MutationObserver(flush);
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ATTRS,
    });

    // Views mount in stages; catch what appears after the first paint.
    for (const delay of [250, 900, 2500]) root.setTimeout(() => translateTree(document.body), delay);
  }

  function stop() {
    if (observer) observer.disconnect();
    observer = null;
    running = false;
  }

  function setEnabled(value) {
    try { root.localStorage.setItem(STORAGE_KEY, value ? 'on' : 'off'); } catch { /* no storage */ }
    root.location.reload();
  }

  const api = {
    start,
    stop,
    translate: translateString,
    translateTree,
    setEnabled,
    stats,
    get running() { return running; },
  };
  root.PandaCodeRU = api;

  if (typeof module !== 'undefined' && module.exports) module.exports = api;

  // A manual escape hatch for comparing layouts: Alt+Shift+R.
  if (typeof document !== 'undefined') {
    document.addEventListener('keydown', event => {
      if (!event.altKey || !event.shiftKey || event.key.toLowerCase() !== 'r') return;
      event.preventDefault();
      setEnabled(!enabled());
    }, true);
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
    else start();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
