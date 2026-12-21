#!/usr/bin/env node
// Verification for the three distributed files.
//
//   1. Syntax of auto-scroll.js, bookmarklet.js (without `javascript:`) and auto-scroll.user.js
//   2. bookmarklet.js format: `javascript:void(...);`, one line, no raw `#`, URL-safe
//   3. auto-scroll.user.js metadata block, whitelist guard and no completion() call
//   4. The generated files are up to date with auto-scroll.js (`npm run build`)
//   5. Runtime checks: each file is executed in a sandbox with a small fake DOM
//      (v1.1 toggle behavior, completion(), storage schema + v1.1 migration,
//       userscript guards with zero DOM access, identical toolbar in all three files)
//
// Usage: npm run verify   (Node built-ins + terser only)

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import { minify } from 'terser';
import { buildArtifacts, ROOT, SOURCE_FILE, BOOKMARKLET_FILE, USERSCRIPT_FILE } from './build.mjs';

const STORAGE_KEY = 'mwAutoScroll.v1';
const INSTANCE_KEY = '__mwAutoScrollInstance__';
const HOST_TAG = 'mw-autoscroll-host';
const BOOKMARKLET_PREFIX = 'javascript:';

let failures = 0;
let passes = 0;

async function check(name, fn) {
  try {
    await fn();
    passes++;
    console.log(`  \u2713 ${name}`);
  } catch (err) {
    failures++;
    console.log(`  \u2717 ${name}\n      ${(err && err.message) || err}`);
  }
}

function assert(cond, message) {
  if (!cond) throw new Error(message);
}

function assertEqual(actual, expected, what) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  assert(a === e, `${what}: expected ${e}, got ${a}`);
}

function section(title) {
  console.log(`\n${title}`);
}

const read = (file) => readFileSync(join(ROOT, file), 'utf8');

// ---------------------------------------------------------------------------
// Fake browser environment
// ---------------------------------------------------------------------------

const captureOf = (opts) => (typeof opts === 'boolean' ? opts : !!(opts && opts.capture));

class FakeEvent {
  constructor(type, init) {
    this.type = type;
    this.detail = init && init.detail;
    this.cancelable = true;
    this.defaultPrevented = false;
    this.target = null;
    this.currentTarget = null;
  }
  preventDefault() { this.defaultPrevented = true; }
  stopPropagation() {}
  composedPath() { return []; }
}

class FakeEventTarget {
  constructor(env) {
    this._env = env;
    this._listeners = [];
  }
  addEventListener(type, fn, opts) {
    if (!fn) return;
    const capture = captureOf(opts);
    if (this._listeners.some((l) => l.type === type && l.fn === fn && l.capture === capture)) return;
    this._listeners.push({ type, fn, capture });
    this._env.log.listenersAdded++;
  }
  removeEventListener(type, fn, opts) {
    const capture = captureOf(opts);
    const i = this._listeners.findIndex((l) => l.type === type && l.fn === fn && l.capture === capture);
    if (i !== -1) this._listeners.splice(i, 1);
  }
  dispatchEvent(evt) {
    this._env.log.dispatched.push(evt.type);
    if (!evt.target) evt.target = this;
    evt.currentTarget = this;
    for (const l of this._listeners.slice()) if (l.type === evt.type) l.fn.call(this, evt);
    return !evt.defaultPrevented;
  }
}

class FakeClassList {
  constructor() { this._set = new Set(); }
  add(...c) { c.forEach((x) => this._set.add(x)); }
  remove(...c) { c.forEach((x) => this._set.delete(x)); }
  contains(c) { return this._set.has(c); }
  toggle(c, force) {
    const on = force === undefined ? !this._set.has(c) : !!force;
    if (on) this._set.add(c);
    else this._set.delete(c);
    return on;
  }
}

class FakeStyle {
  constructor() {
    this._props = new Map();
    this.cssText = '';
  }
  setProperty(p, v, priority) { this._props.set(p, { v: String(v), priority: priority || '' }); }
  getPropertyValue(p) { return this._props.has(p) ? this._props.get(p).v : ''; }
  getPropertyPriority(p) { return this._props.has(p) ? this._props.get(p).priority : ''; }
  removeProperty(p) { this._props.delete(p); }
}

class FakeElement extends FakeEventTarget {
  constructor(env, tag) {
    super(env);
    this.localName = String(tag).toLowerCase();
    this.tagName = this.localName.toUpperCase();
    this.nodeType = 1;
    this.childNodes = [];
    this.parentNode = null;
    this.attributes = new Map();
    this.classList = new FakeClassList();
    this.style = new FakeStyle();
    this.textContent = '';
    this.shadow = null;
    this.scrollTop = 0;
    this.scrollHeight = 0;
    this.clientHeight = 0;
  }
  get className() { return [...this.classList._set].join(' '); }
  set className(v) { this.classList._set = new Set(String(v).split(/\s+/).filter(Boolean)); }
  get parentElement() { return this.parentNode instanceof FakeElement ? this.parentNode : null; }
  get children() { return this.childNodes; }
  setAttribute(k, v) { this.attributes.set(k, String(v)); }
  getAttribute(k) { return this.attributes.has(k) ? this.attributes.get(k) : null; }
  appendChild(child) {
    this._env.log.mutations++;
    if (child.parentNode) child.parentNode._detach(child);
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }
  append(...children) { children.forEach((c) => this.appendChild(c)); }
  removeChild(child) {
    this._env.log.mutations++;
    this._detach(child);
    return child;
  }
  _detach(child) {
    const i = this.childNodes.indexOf(child);
    if (i !== -1) this.childNodes.splice(i, 1);
    child.parentNode = null;
  }
  remove() { if (this.parentNode) this.parentNode.removeChild(this); }
  get isConnected() {
    for (let n = this; n; n = n.parentNode || n.host) if (n === this._env.document) return true;
    return false;
  }
  attachShadow(init) {
    this._env.log.mutations++;
    this._env.log.shadowRoots++;
    this.shadow = new FakeShadowRoot(this._env, this, init);
    return this.shadow;
  }
  getBoundingClientRect() { return { left: 0, top: 0, right: 120, bottom: 44, width: 120, height: 44, x: 0, y: 0 }; }
  closest() { return null; }
  querySelectorAll() { return descendants(this); }
  setPointerCapture() {}
  releasePointerCapture() {}
}

class FakeShadowRoot extends FakeElement {
  constructor(env, host, init) {
    super(env, '#shadow-root');
    this.host = host;
    this.mode = init && init.mode;
  }
}

class FakeDocument extends FakeEventTarget {
  constructor(env) {
    super(env);
    this.hidden = false;
    this.documentElement = new FakeElement(env, 'html');
    this.documentElement.parentNode = this;
    this.body = new FakeElement(env, 'body');
    this.documentElement.appendChild(this.body);
  }
  get scrollingElement() { return this.documentElement; }
  createElement(tag) {
    if (this._env.failCreateElement) throw new Error('createElement blocked (test)');
    this._env.log.created++;
    return new FakeElement(this._env, tag);
  }
  createElementNS(ns, tag) {
    this._env.log.created++;
    return new FakeElement(this._env, tag);
  }
  querySelector(sel) {
    assert(/^[a-z][a-z0-9-]*$/.test(sel), `fake DOM only supports tag selectors, got ${sel}`);
    return descendants(this.documentElement).find((n) => n.localName === sel) || null;
  }
}

function descendants(node) {
  const out = [];
  (function walk(n) {
    for (const c of n.childNodes) {
      out.push(c);
      walk(c);
    }
  })(node);
  return out;
}

// storage: 'ok' | 'absent' | 'getItemThrows' | 'accessThrows'
function createEnv({ stored, storage = 'ok', completion = false, failCreateElement = false } = {}) {
  const env = {
    failCreateElement,
    store: new Map(),
    timers: new Map(),
    log: null
  };
  env.log = { documentAccess: 0, listenersAdded: 0, mutations: 0, created: 0, shadowRoots: 0, dispatched: [], warnings: [], completionCalls: 0 };
  env.document = new FakeDocument(env);
  env.log.mutations = 0; // <html><body> setup is not a mutation by the script under test
  if (stored !== undefined) env.store.set(STORAGE_KEY, stored);

  const windowTarget = new FakeEventTarget(env);
  const localStorage = {
    getItem: (k) => {
      if (storage === 'getItemThrows') throw new Error('SecurityError (test)');
      return env.store.has(k) ? env.store.get(k) : null;
    },
    setItem: (k, v) => {
      if (storage === 'getItemThrows') throw new Error('SecurityError (test)');
      env.store.set(k, String(v));
    },
    removeItem: (k) => env.store.delete(k)
  };
  let clock = 1000;
  let nextTimer = 1;

  const sandbox = {
    innerWidth: 390,
    innerHeight: 844,
    pageYOffset: 0,
    navigator: {},
    performance: { now: () => (clock += 1) },
    console: { warn: (...a) => env.log.warnings.push(a.map(String).join(' ')), log() {}, error() {} },
    CustomEvent: FakeEvent,
    getComputedStyle: () => ({ touchAction: 'auto', overflowY: 'visible', display: 'block', visibility: 'visible' }),
    setTimeout: (fn, ms) => { const id = nextTimer++; env.timers.set(id, { fn, ms }); return id; },
    clearTimeout: (id) => { env.timers.delete(id); },
    requestAnimationFrame: () => nextTimer++,
    cancelAnimationFrame() {},
    scrollBy() {},
    addEventListener: (...a) => windowTarget.addEventListener(...a),
    removeEventListener: (...a) => windowTarget.removeEventListener(...a)
  };
  Object.defineProperty(sandbox, 'document', {
    enumerable: true,
    get() {
      env.log.documentAccess++;
      return env.document;
    }
  });
  Object.defineProperty(sandbox, 'localStorage', {
    enumerable: true,
    get() {
      if (storage === 'accessThrows') throw new Error('SecurityError (test)');
      return storage === 'absent' ? undefined : localStorage;
    }
  });
  if (completion) sandbox.completion = () => { env.log.completionCalls++; };
  sandbox.window = sandbox;
  sandbox.self = sandbox;

  env.windowTarget = windowTarget;
  env.sandbox = sandbox;
  env.context = vm.createContext(sandbox);

  // Total listeners currently attached anywhere (window, document, toolbar nodes)
  env.activeListeners = () => {
    let n = windowTarget._listeners.length + env.document._listeners.length;
    for (const node of allNodes(env)) n += node._listeners.length;
    return n;
  };
  env.host = () => env.document.querySelector(HOST_TAG);
  env.instance = () => sandbox[INSTANCE_KEY];
  env.saved = () => (env.store.has(STORAGE_KEY) ? JSON.parse(env.store.get(STORAGE_KEY)) : undefined);
  env.resetLog = () => {
    env.log.documentAccess = 0;
    env.log.listenersAdded = 0;
    env.log.mutations = 0;
    env.log.created = 0;
    env.log.shadowRoots = 0;
    env.log.dispatched = [];
  };
  return env;
}

function allNodes(env) {
  const out = [];
  (function walk(n) {
    for (const c of n.childNodes) {
      out.push(c);
      if (c.shadow) {
        out.push(c.shadow);
        walk(c.shadow);
      }
      walk(c);
    }
  })(env.document.documentElement);
  return out;
}

function runIn(env, code, filename) {
  vm.runInContext(code, env.context, { filename });
}

function findButton(env, label) {
  const host = env.host();
  assert(host && host.shadow, 'toolbar host / shadow root not found');
  const btn = descendants(host.shadow).find((n) => n.localName === 'button' && n.getAttribute('aria-label') === label);
  assert(btn, `button "${label}" not found`);
  return btn;
}

function click(env, label) {
  const btn = findButton(env, label);
  const evt = new FakeEvent('click');
  evt.target = btn;
  btn.dispatchEvent(evt);
}

// Structure of the toolbar (tags, classes, attributes), without the stylesheet text
function serializeToolbar(env) {
  const host = env.host();
  if (!host || !host.shadow) return null;
  const ser = (n) => ({
    tag: n.localName,
    cls: n.className,
    attrs: [...n.attributes.entries()].sort(),
    text: n.localName === 'style' ? '<css>' : n.textContent,
    children: n.childNodes.map(ser)
  });
  return { host: ser(host), shadowMode: host.shadow.mode, shadow: host.shadow.childNodes.map(ser) };
}

// ---------------------------------------------------------------------------
// Checks
// ---------------------------------------------------------------------------

async function main() {
  const source = read(SOURCE_FILE);
  const bookmarklet = read(BOOKMARKLET_FILE);
  const userscript = read(USERSCRIPT_FILE);
  const pkg = JSON.parse(read('package.json'));
  const bookmarkletCode = bookmarklet.startsWith(BOOKMARKLET_PREFIX) ? bookmarklet.slice(BOOKMARKLET_PREFIX.length) : bookmarklet;

  const artifacts = [
    { name: SOURCE_FILE, code: source, mode: 'manual' },
    { name: BOOKMARKLET_FILE, code: bookmarkletCode, mode: 'manual' },
    { name: USERSCRIPT_FILE, code: userscript, mode: 'auto' }
  ];
  const manualArtifacts = artifacts.filter((a) => a.mode === 'manual');

  section('1. Syntax');
  for (const a of artifacts) {
    await check(`${a.name} is valid JavaScript`, () => {
      try {
        new vm.Script(a.code, { filename: a.name });
      } catch (err) {
        throw new Error(`syntax error: ${err.message}`);
      }
    });
  }

  section(`2. ${BOOKMARKLET_FILE} format`);
  await check('uses the Safari `javascript:void(...);` format', () => {
    assert(bookmarklet.startsWith('javascript:void('), 'must start with "javascript:void("');
    assert(bookmarklet.endsWith(');'), 'must end with ");"');
  });
  await check('is a single line (no \\r or \\n, not even a trailing newline)', () => {
    const i = bookmarklet.search(/[\r\n]/);
    assert(i === -1, `line break at index ${i}`);
  });
  await check('contains no raw "#"', () => {
    const i = bookmarklet.indexOf('#');
    assert(i === -1, `"#" at index ${i}: ${JSON.stringify(bookmarklet.slice(Math.max(0, i - 30), i + 30))}`);
  });
  await check('contains no "%XX" sequence that Safari would percent-decode', () => {
    const m = /%[0-9A-Fa-f]{2}/.exec(bookmarklet);
    assert(!m, `found ${m && m[0]} at index ${m && m.index}`);
  });
  await check('is printable ASCII only', () => {
    const i = bookmarklet.search(/[^\x20-\x7E]/);
    assert(i === -1, `non-ASCII or control character at index ${i}`);
  });
  await check('guards completion() with typeof', () => {
    assert(/typeof completion/.test(bookmarklet), 'no `typeof completion` guard found');
    const calls = bookmarklet.match(/\bcompletion\(/g) || [];
    assert(calls.length === 1, `expected 1 completion() call, found ${calls.length}`);
  });

  section(`3. ${USERSCRIPT_FILE} metadata and guards`);
  const expectedMeta = {
    name: 'Auto-Scroll for Safari',
    namespace: 'https://github.com/nexxus61/safari-auto-scroll',
    version: '2.0.0',
    description: 'Floating frosted-glass auto-scroll toolbar for Safari on iOS & iPadOS with per-site auto-open.',
    author: 'Nexxus',
    match: '*://*/*',
    'run-at': 'document-idle',
    grant: 'none',
    noframes: '',
    homepageURL: 'https://github.com/nexxus61/safari-auto-scroll',
    license: 'MIT'
  };
  await check('starts with a complete ==UserScript== metadata block', () => {
    const lines = userscript.split('\n');
    assert(lines[0] === '// ==UserScript==', 'first line must be "// ==UserScript=="');
    const end = lines.indexOf('// ==/UserScript==');
    assert(end > 0, 'missing "// ==/UserScript=="');
    const meta = {};
    for (const line of lines.slice(1, end)) {
      const m = /^\/\/ @(\S+)(?:\s+(.*))?$/.exec(line);
      assert(m, `unexpected line in metadata block: ${JSON.stringify(line)}`);
      assert(!(m[1] in meta), `duplicate @${m[1]}`);
      meta[m[1]] = (m[2] || '').trim();
    }
    for (const [k, v] of Object.entries(expectedMeta)) {
      assert(k in meta, `missing @${k}`);
      assert(meta[k] === v, `@${k} is ${JSON.stringify(meta[k])}, expected ${JSON.stringify(v)}`);
    }
    assert(meta.version === pkg.version, `@version ${meta.version} does not match package.json ${pkg.version}`);
  });
  await check('whitelist guard reads localStorage "mwAutoScroll.v1" before the core runs', () => {
    const guard = userscript.indexOf(`window.localStorage.getItem("${STORAGE_KEY}")`);
    const core = userscript.indexOf("const LAUNCH_MODE = 'auto';");
    assert(guard !== -1, 'guard not found');
    assert(core !== -1, "core with `const LAUNCH_MODE = 'auto';` not found");
    assert(guard < core, 'guard must come before the core');
    assert(/saved\.autoOpen === true/.test(userscript), 'guard must require autoOpen === true');
    assert(userscript.indexOf(`if (window.${INSTANCE_KEY}) return;`) !== -1, 'existing-instance guard not found');
    assert((userscript.match(/const LAUNCH_MODE = /g) || []).length === 1, 'LAUNCH_MODE must be declared exactly once');
  });
  await check('never calls completion() (comments ignored)', async () => {
    const stripped = (await minify(userscript, { compress: false, mangle: false, format: { comments: false } })).code;
    assert(!/\bcompletion\b/.test(stripped), 'the userscript code references completion');
  });

  section(`4. ${SOURCE_FILE} and generated files`);
  await check(`${SOURCE_FILE} keeps STORAGE_KEY "${STORAGE_KEY}" and the manual launch mode`, () => {
    assert(source.includes(`const STORAGE_KEY = '${STORAGE_KEY}';`), 'STORAGE_KEY changed');
    assert(source.includes("const LAUNCH_MODE = 'manual';"), "missing `const LAUNCH_MODE = 'manual';`");
  });
  await check('generated files are up to date (run `npm run build`)', async () => {
    const built = await buildArtifacts();
    for (const [file, content] of Object.entries(built)) {
      assert(read(file) === content, `${file} is out of date with ${SOURCE_FILE}`);
    }
  });

  section('5. Runtime: manual launch (Apple Shortcut / bookmarklet), v1.1 behavior');
  for (const a of manualArtifacts) {
    await check(`${a.name}: opens the toolbar in a closed Shadow DOM and calls completion() once`, () => {
      const env = createEnv({ completion: true });
      runIn(env, a.code, a.name);
      const host = env.host();
      assert(host, 'toolbar host not attached');
      assert(host.parentNode === env.document.documentElement, 'host must be attached to <html>');
      assert(host.shadow && host.shadow.mode === 'closed', 'closed shadow root expected');
      const inst = env.instance();
      assert(inst && typeof inst.destroy === 'function' && typeof inst.toggle === 'function' && typeof inst.getSettings === 'function', 'instance API missing');
      assertEqual(inst.launchMode, 'manual', 'launchMode');
      assertEqual(env.log.completionCalls, 1, 'completion() calls');
      assertEqual(env.log.warnings, [], 'warnings');
      assert(env.saved() === undefined, 'opening must not write settings');
    });
    await check(`${a.name}: running again closes it and cleans up everything`, () => {
      const env = createEnv({ completion: true });
      runIn(env, a.code, a.name);
      const html = env.document.documentElement;
      assertEqual(html.style.getPropertyValue('touch-action'), 'manipulation', 'temporary touch-action');
      runIn(env, a.code, a.name);
      assert(!env.host(), 'host still attached');
      assert(!(INSTANCE_KEY in env.sandbox), 'instance still on window');
      assertEqual(env.activeListeners(), 0, 'listeners left attached');
      assertEqual(env.timers.size, 0, 'timers left pending');
      assertEqual(html.style.getPropertyValue('touch-action'), '', 'page style not restored');
      assertEqual(env.log.completionCalls, 2, 'completion() calls');
    });
    await check(`${a.name}: works without completion defined (Safari bookmarklet)`, () => {
      const env = createEnv({ completion: false });
      runIn(env, a.code, a.name);
      assert(env.host(), 'toolbar not opened');
      runIn(env, a.code, a.name);
      assert(!env.host(), 'toolbar not closed');
      assertEqual(env.log.warnings, [], 'warnings');
    });
    await check(`${a.name}: init failure is contained and still calls completion()`, () => {
      const env = createEnv({ completion: true, failCreateElement: true });
      runIn(env, a.code, a.name);
      assert(!env.host() && !(INSTANCE_KEY in env.sandbox), 'nothing should be left behind');
      assertEqual(env.activeListeners(), 0, 'listeners left attached');
      assertEqual(env.log.completionCalls, 1, 'completion() calls');
      assert(env.log.warnings.length === 1 && env.log.warnings[0].includes('[AutoScroll] failed to initialize'), 'expected one init warning');
    });
    await check(`${a.name}: closes a toolbar from another JS world via the DOM`, () => {
      const env = createEnv({ completion: true });
      const orphan = env.document.createElement(HOST_TAG);
      env.document.documentElement.appendChild(orphan);
      runIn(env, a.code, a.name);
      assert(!env.host(), 'orphan host not removed');
      assertEqual(env.log.dispatched, ['mwautoscroll:destroy'], 'dispatched events');
      assert(!(INSTANCE_KEY in env.sandbox), 'no new toolbar expected');
      assertEqual(env.log.completionCalls, 1, 'completion() calls');
    });
  }

  section('6. Runtime: storage schema and v1.1 migration');
  const cases = [
    {
      name: 'new site: defaults, saved on first change with hasCustomized=true, autoOpen=false',
      stored: undefined,
      loaded: { speed: 1, profile: 'normal', collapsed: false, layout: null, autoOpen: false, hasCustomized: false },
      expect: { v: 2, speed: 1.1, profile: null, collapsed: false, layout: null, autoOpen: false, hasCustomized: true }
    },
    {
      name: 'legacy v1.1 record keeps speed/position/layout/collapsed, becomes hasCustomized=true, autoOpen=false',
      stored: JSON.stringify({ v: 1, speed: 2.5, profile: null, x: 10, y: 20, collapsed: true, layout: 'vertical' }),
      loaded: { speed: 2.5, profile: null, x: 10, y: 20, collapsed: true, layout: 'vertical', autoOpen: false, hasCustomized: true },
      expect: { v: 2, speed: 2.6, profile: null, x: 10, y: 20, collapsed: true, layout: 'vertical', autoOpen: false, hasCustomized: true }
    },
    {
      name: 'record without hasCustomized never keeps autoOpen',
      stored: JSON.stringify({ v: 1, speed: 0.5, autoOpen: true }),
      loaded: { speed: 0.5, profile: 'slow', autoOpen: false, hasCustomized: true },
      expect: { v: 2, speed: 0.6, profile: null, autoOpen: false, hasCustomized: true }
    },
    {
      name: 'v2 record keeps autoOpen=true and marks hasCustomized on change',
      stored: JSON.stringify({ v: 2, speed: 0.5, profile: 'slow', x: 30, y: 40, collapsed: false, layout: 'horizontal', autoOpen: true, hasCustomized: false }),
      loaded: { speed: 0.5, profile: 'slow', x: 30, y: 40, collapsed: false, layout: 'horizontal', autoOpen: true, hasCustomized: false },
      expect: { v: 2, speed: 0.6, profile: null, x: 30, y: 40, collapsed: false, layout: 'horizontal', autoOpen: true, hasCustomized: true }
    },
    {
      name: 'invalid JSON falls back to defaults',
      stored: '{not json',
      loaded: { speed: 1, profile: 'normal', collapsed: false, layout: null, autoOpen: false, hasCustomized: false },
      expect: { v: 2, speed: 1.1, profile: null, collapsed: false, layout: null, autoOpen: false, hasCustomized: true }
    }
  ];
  for (const a of manualArtifacts) {
    for (const c of cases) {
      await check(`${a.name}: ${c.name}`, () => {
        const env = createEnv({ stored: c.stored });
        runIn(env, a.code, a.name);
        assert(env.host(), 'toolbar not opened');
        assertEqual(env.store.get(STORAGE_KEY), c.stored, 'opening must not rewrite settings');
        const loaded = env.instance().getSettings();
        for (const [k, v] of Object.entries(c.loaded)) assertEqual(loaded[k], v, `loaded.${k}`);
        click(env, 'Increase speed');
        const saved = env.saved();
        assert(saved, 'settings not saved');
        for (const [k, v] of Object.entries(c.expect)) assertEqual(saved[k], v, `saved.${k}`);
        const keys = Object.keys(saved).sort();
        assertEqual(keys, ['autoOpen', 'collapsed', 'hasCustomized', 'layout', 'profile', 'speed', 'v', 'x', 'y'], 'saved fields');
      });
    }
    await check(`${a.name}: blocked storage still opens the toolbar`, () => {
      for (const storage of ['getItemThrows', 'accessThrows', 'absent']) {
        const env = createEnv({ storage });
        runIn(env, a.code, a.name);
        assert(env.host(), `toolbar not opened (${storage})`);
        click(env, 'Increase speed');
        assertEqual(env.log.warnings, [], `warnings (${storage})`);
      }
    });
  }

  section(`7. Runtime: ${USERSCRIPT_FILE} (auto launch)`);
  const enabled = JSON.stringify({ v: 2, speed: 2, profile: 'fast', x: 12, y: 34, collapsed: false, layout: null, autoOpen: true, hasCustomized: true });
  const offCases = [
    ['no saved settings', { stored: undefined }],
    ['invalid JSON', { stored: '{oops' }],
    ['getItem throws', { stored: enabled, storage: 'getItemThrows' }],
    ['localStorage access throws', { stored: enabled, storage: 'accessThrows' }],
    ['localStorage missing', { stored: enabled, storage: 'absent' }],
    ['JSON null', { stored: 'null' }],
    ['JSON array', { stored: '[]' }],
    ['JSON number', { stored: '5' }],
    ['JSON string', { stored: '"autoOpen"' }],
    ['autoOpen false', { stored: JSON.stringify({ autoOpen: false, hasCustomized: true }) }],
    ['autoOpen "true" (string)', { stored: JSON.stringify({ autoOpen: 'true', hasCustomized: true }) }],
    ['autoOpen 1', { stored: JSON.stringify({ autoOpen: 1, hasCustomized: true }) }],
    ['legacy v1.1 record', { stored: JSON.stringify({ v: 1, speed: 2, x: 1, y: 2, collapsed: false, layout: null }) }],
    ['autoOpen true without hasCustomized (legacy shape)', { stored: JSON.stringify({ v: 1, autoOpen: true }) }]
  ];
  for (const [name, opts] of offCases) {
    await check(`exits with zero DOM access / listeners when: ${name}`, () => {
      const env = createEnv({ ...opts, completion: true });
      runIn(env, userscript, USERSCRIPT_FILE);
      assertEqual(env.log.documentAccess, 0, 'document accesses');
      assertEqual(env.log.listenersAdded, 0, 'listeners added');
      assertEqual(env.log.shadowRoots, 0, 'shadow roots');
      assertEqual(env.timers.size, 0, 'timers');
      assert(!(INSTANCE_KEY in env.sandbox), 'instance created');
      assertEqual(env.log.completionCalls, 0, 'completion() calls');
      assertEqual(env.log.warnings, [], 'warnings');
      assertEqual(env.store.get(STORAGE_KEY), opts.stored, 'storage changed');
    });
  }
  await check('leaves an existing instance alone (no toggle, no DOM access)', () => {
    const env = createEnv({ stored: enabled, completion: true });
    let destroyed = 0;
    env.sandbox[INSTANCE_KEY] = { destroy: () => { destroyed++; }, toggle() {} };
    runIn(env, userscript, USERSCRIPT_FILE);
    assertEqual(destroyed, 0, 'destroy() calls');
    assertEqual(env.log.documentAccess, 0, 'document accesses');
    assertEqual(env.log.listenersAdded, 0, 'listeners added');
    assertEqual(env.log.completionCalls, 0, 'completion() calls');
  });
  await check('leaves a toolbar from another JS world alone (no destroy event, no removal)', () => {
    const env = createEnv({ stored: enabled, completion: true });
    const orphan = env.document.createElement(HOST_TAG);
    env.document.documentElement.appendChild(orphan);
    env.resetLog();
    runIn(env, userscript, USERSCRIPT_FILE);
    assert(orphan.isConnected, 'existing host was removed');
    assertEqual(env.log.dispatched, [], 'dispatched events');
    assertEqual(env.log.mutations, 0, 'DOM mutations');
    assertEqual(env.log.listenersAdded, 0, 'listeners added');
    assert(!(INSTANCE_KEY in env.sandbox), 'instance created');
  });
  await check('auto-opens when autoOpen=true, never calls completion(), keeps settings', () => {
    const env = createEnv({ stored: enabled, completion: true });
    runIn(env, userscript, USERSCRIPT_FILE);
    assert(env.host() && env.host().shadow.mode === 'closed', 'toolbar not opened');
    assertEqual(env.instance().launchMode, 'auto', 'launchMode');
    assertEqual(env.log.completionCalls, 0, 'completion() calls');
    assertEqual(env.store.get(STORAGE_KEY), enabled, 'opening must not rewrite settings');
    const loaded = env.instance().getSettings();
    assertEqual([loaded.speed, loaded.profile, loaded.x, loaded.y, loaded.autoOpen, loaded.hasCustomized], [2, 'fast', 12, 34, true, true], 'loaded [speed, profile, x, y, autoOpen, hasCustomized]');
    click(env, 'Decrease speed');
    const saved = env.saved();
    assertEqual([saved.speed, saved.x, saved.y, saved.autoOpen, saved.hasCustomized], [1.9, 12, 34, true, true], 'saved [speed, x, y, autoOpen, hasCustomized]');
  });
  await check('a second userscript run is a no-op; a manual run still closes the toolbar', () => {
    const env = createEnv({ stored: enabled, completion: true });
    runIn(env, userscript, USERSCRIPT_FILE);
    const inst = env.instance();
    const host = env.host();
    runIn(env, userscript, USERSCRIPT_FILE);
    assert(env.instance() === inst && env.host() === host && host.isConnected, 'userscript re-run changed the toolbar');
    runIn(env, bookmarkletCode, BOOKMARKLET_FILE);
    assert(!env.host() && !(INSTANCE_KEY in env.sandbox), 'bookmarklet did not close the auto-opened toolbar');
    assertEqual(env.activeListeners(), 0, 'listeners left attached');
    assertEqual(env.log.completionCalls, 1, 'completion() calls (bookmarklet only)');
  });

  await check("the core in 'auto' mode itself never closes an open toolbar (defense in depth)", () => {
    const marker = "// ---- Core: auto-scroll.js (launch mode 'auto') ----\n";
    const start = userscript.indexOf(marker);
    assert(start !== -1, 'core marker not found');
    const core = userscript.slice(start + marker.length).replace(/\n\}\)\(\);\n$/, '\n');
    for (const withInstance of [true, false]) {
      const env = createEnv({ completion: true });
      let destroyed = 0;
      let orphan = null;
      if (withInstance) {
        env.sandbox[INSTANCE_KEY] = { destroy: () => { destroyed++; } };
      } else {
        orphan = env.document.createElement(HOST_TAG);
        env.document.documentElement.appendChild(orphan);
      }
      runIn(env, core, `${USERSCRIPT_FILE} (core)`);
      assertEqual(destroyed, 0, 'destroy() calls');
      if (orphan) assert(orphan.isConnected, 'existing host was removed');
      assertEqual(env.log.dispatched, [], 'dispatched events');
      assertEqual(env.log.shadowRoots, 0, 'shadow roots');
      assertEqual(env.log.completionCalls, 0, 'completion() calls');
    }
  });

  section('8. Runtime: identical toolbar in all three files');
  await check('same Shadow DOM structure and listener count', () => {
    const shots = artifacts.map((a) => {
      const env = createEnv({ stored: enabled }); // same saved settings, so the userscript opens too
      runIn(env, a.code, a.name);
      return { name: a.name, dom: JSON.stringify(serializeToolbar(env)), listeners: env.activeListeners() };
    });
    assert(shots[0].dom !== 'null', 'no toolbar rendered');
    for (const s of shots.slice(1)) {
      assert(s.dom === shots[0].dom, `${s.name} renders a different toolbar than ${shots[0].name}`);
      assertEqual(s.listeners, shots[0].listeners, `${s.name} listener count`);
    }
  });

  console.log(`\n${failures ? 'FAILED' : 'OK'}: ${passes} passed, ${failures} failed`);
  process.exit(failures ? 1 : 0);
}

main().catch((err) => {
  console.error(`verify crashed: ${(err && err.stack) || err}`);
  process.exit(1);
});
