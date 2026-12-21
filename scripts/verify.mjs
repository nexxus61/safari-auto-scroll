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
//   6. Phase 2 speed controls, run against all three files: + / - tap and hold-to-repeat (touch,
//      mouse, Apple Pencil), speed scrubbing on the speed label, toolbar dragging, destroy() mid-gesture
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
  stopPropagation() { this._stopped = true; }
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
  // Supports a single tag (`button`) or class (`.speed`) selector; anything else matches nothing
  closest(sel) {
    const m = /^(?:([a-z][a-z0-9-]*)|\.([\w-]+))$/.exec(sel);
    if (!m) return null;
    for (let n = this; n instanceof FakeElement && !(n instanceof FakeShadowRoot); n = n.parentNode) {
      if (m[1] ? n.localName === m[1] : n.classList.contains(m[2])) return n;
    }
    return null;
  }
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
  env.log = { documentAccess: 0, listenersAdded: 0, mutations: 0, created: 0, shadowRoots: 0, dispatched: [], warnings: [], completionCalls: 0, storageWrites: 0 };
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
      env.log.storageWrites++;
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
    setTimeout: (fn, ms) => { const id = nextTimer++; env.timers.set(id, { fn, ms, due: clock + (ms || 0) }); return id; },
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

  // Virtual time: runs due timers in order (earliest first, then creation order) and moves the clock
  env.advance = (ms) => {
    const end = clock + ms;
    for (;;) {
      let next = null;
      for (const [id, t] of env.timers) if (t.due <= end && (!next || t.due < next[1].due)) next = [id, t];
      if (!next) break;
      env.timers.delete(next[0]);
      if (next[1].due > clock) clock = next[1].due;
      next[1].fn();
    }
    if (end > clock) clock = end;
  };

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

// Propagation path of a composed event: target -> ... -> shadow root -> host -> ... -> document -> window
function eventPath(env, node) {
  const path = [];
  for (let n = node; n; n = n === env.document ? null : (n.parentNode || n.host || null)) path.push(n);
  if (path[path.length - 1] === env.document) path.push(env.windowTarget);
  return path;
}

// Dispatches a pointer-style event like a browser: capture phase from window down, the target,
// then the bubble phase, honouring stopPropagation() (the toolbar stops pointerdown/up from bubbling)
function dispatch(env, node, type, init) {
  const evt = new FakeEvent(type);
  Object.assign(evt, { bubbles: true, pointerId: 1, pointerType: 'touch', button: 0, clientX: 0, clientY: 0 }, init);
  evt.target = node;
  const path = eventPath(env, node);
  const run = (t, phase) => {
    evt.currentTarget = t;
    for (const l of t._listeners.slice()) {
      if (l.type !== type || !t._listeners.includes(l)) continue;
      if ((phase === 'capture' && !l.capture) || (phase === 'bubble' && l.capture)) continue;
      l.fn.call(t, evt);
    }
  };
  for (let i = path.length - 1; i > 0 && !evt._stopped; i--) run(path[i], 'capture');
  if (!evt._stopped) run(path[0], 'target');
  for (let i = 1; evt.bubbles && i < path.length && !evt._stopped; i++) run(path[i], 'bubble');
  return evt;
}

// Opens the toolbar from `artifact` with the given saved settings (autoOpen so the userscript opens too)
function openToolbar(artifact, settings) {
  const stored = JSON.stringify(Object.assign({
    v: 2, speed: 1, profile: 'normal', x: 100, y: 300, collapsed: false, layout: 'horizontal', autoOpen: true, hasCustomized: true
  }, settings));
  const env = createEnv({ stored });
  runIn(env, artifact.code, artifact.name);
  const host = env.host();
  assert(host && host.shadow, 'toolbar not opened');
  const byClass = (c) => {
    const n = descendants(host.shadow).find((x) => x.classList.contains(c));
    assert(n, `.${c} not found`);
    return n;
  };
  const inst = env.instance();
  return {
    env,
    inst,
    plus: findButton(env, 'Increase speed'),
    minus: findButton(env, 'Decrease speed'),
    label: byClass('speed'),
    grip: byClass('grip'),
    bar: byClass('bar'),
    wrap: byClass('wrap'),
    speed: () => inst.getSettings().speed,
    pos: () => [inst.getSettings().x, inst.getSettings().y],
    writes: () => env.log.storageWrites,
    fire: (node, type, init) => dispatch(env, node, type, init)
  };
}

let nextPointerId = 1;

// Presses `node` with one pointer and returns controls for that pointer
function press(tb, node, pointerType, x = 60, y = 20) {
  const id = nextPointerId++;
  const ev = (cx, cy) => ({ pointerId: id, pointerType, clientX: cx, clientY: cy });
  let last = [x, y];
  tb.fire(node, 'pointerdown', ev(x, y));
  return {
    id,
    move(mx, my) {
      last = [mx, my];
      return tb.fire(node, 'pointermove', ev(mx, my));
    },
    // A browser sends pointerup, then lostpointercapture to the (implicitly) capturing element
    release() {
      tb.fire(node, 'pointerup', ev(...last));
      tb.fire(node, 'lostpointercapture', ev(...last));
    },
    click() {
      tb.fire(node, 'click', ev(...last));
    }
  };
}

// The pointers a toolbar button sees on iPad / desktop Safari
const POINTERS = [
  { name: 'finger', type: 'touch', click: true },
  { name: 'mouse', type: 'mouse', click: true },
  { name: 'Apple Pencil', type: 'pen', click: true },
  { name: 'Apple Pencil, Safari sends no click', type: 'pen', click: false }
];

const oneDecimal = (v) => Math.round(v * 10) / 10 === v;
const stepsBetween = (from, to) => Math.round((to - from) * 10);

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

  section('9. Runtime: Phase 2 speed controls (hold-to-repeat, speed scrubbing)');
  for (const a of artifacts) {
    // ---- + / - single tap ----
    await check(`${a.name}: a single tap on + / - steps exactly 0.1x and saves once (finger, mouse, Apple Pencil)`, () => {
      for (const kind of POINTERS) {
        const tb = openToolbar(a);
        const plus = press(tb, tb.plus, kind.type);
        tb.env.advance(120);
        plus.release();
        if (kind.click) plus.click();
        assertEqual(tb.speed(), 1.1, `${kind.name}: speed after tapping +`);
        assertEqual(tb.writes(), 1, `${kind.name}: storage writes after tapping +`);
        tb.env.advance(1000);
        const minus = press(tb, tb.minus, kind.type);
        tb.env.advance(120);
        minus.release();
        if (kind.click) minus.click();
        assertEqual(tb.speed(), 1, `${kind.name}: speed after tapping -`);
        assertEqual(tb.writes(), 2, `${kind.name}: storage writes after tapping -`);
        assertEqual(tb.env.saved().speed, 1, `${kind.name}: saved speed`);
        assertEqual(tb.env.log.warnings, [], `${kind.name}: warnings`);
      }
    });
    await check(`${a.name}: quick repeated taps still step once each`, () => {
      const tb = openToolbar(a);
      for (let i = 0; i < 5; i++) {
        const p = press(tb, tb.plus, 'touch');
        tb.env.advance(80);
        p.release();
        p.click();
        tb.env.advance(40);
      }
      assertEqual(tb.speed(), 1.5, 'speed after 5 taps');
    });

    // ---- hold-to-repeat ----
    await check(`${a.name}: holding + repeats every ~80 ms after 350 ms, with no extra step on release`, () => {
      for (const kind of POINTERS) {
        const tb = openToolbar(a);
        const p = press(tb, tb.plus, kind.type);
        tb.env.advance(340);
        assertEqual(tb.speed(), 1, `${kind.name}: speed before 350 ms`);
        tb.env.advance(660); // 1 s held: steps at ~350, 430, ..., 990 ms
        const held = tb.speed();
        const steps = stepsBetween(1, held);
        assert(steps >= 7 && steps <= 10, `${kind.name}: expected ~9 steps after holding 1 s, got ${steps}`);
        assertEqual(tb.writes(), 0, `${kind.name}: storage writes while holding`);
        assert(!tb.wrap.classList.contains('dim'), `${kind.name}: toolbar dimmed while holding`);
        p.release();
        if (kind.click) p.click();
        assertEqual(tb.speed(), held, `${kind.name}: speed after release (extra step on release)`);
        assertEqual(tb.writes(), 1, `${kind.name}: storage writes after release`);
        assertEqual(tb.env.saved().speed, held, `${kind.name}: saved speed`);
        tb.env.advance(1000);
        assertEqual(tb.speed(), held, `${kind.name}: speed kept changing after release`);
        assertEqual(tb.env.log.warnings, [], `${kind.name}: warnings`);
      }
    });
    await check(`${a.name}: holding - steps down the same way`, () => {
      for (const kind of POINTERS) {
        const tb = openToolbar(a, { speed: 3 });
        const p = press(tb, tb.minus, kind.type);
        tb.env.advance(1000);
        const held = tb.speed();
        const steps = stepsBetween(held, 3);
        assert(steps >= 7 && steps <= 10, `${kind.name}: expected ~9 steps down, got ${steps}`);
        p.release();
        if (kind.click) p.click();
        assertEqual(tb.speed(), held, `${kind.name}: speed after release`);
        assertEqual(tb.writes(), 1, `${kind.name}: storage writes`);
      }
    });
    await check(`${a.name}: the repeat accelerates smoothly towards ~45 ms after 1.2 s and never goes faster`, () => {
      const tb = openToolbar(a, { speed: 0.1 });
      const p = press(tb, tb.plus, 'touch');
      tb.env.advance(700);
      const a0 = tb.speed();
      tb.env.advance(500); // 700..1200 ms: 80 ms interval
      const early = stepsBetween(a0, tb.speed());
      tb.env.advance(1400);
      const b0 = tb.speed();
      tb.env.advance(500); // 2600..3100 ms: 45 ms interval
      const late = stepsBetween(b0, tb.speed());
      assert(early >= 5 && early <= 7, `expected ~6 steps per 500 ms at first, got ${early}`);
      assert(late >= 9 && late <= 12, `expected ~11 steps per 500 ms after accelerating, got ${late}`);
      assert(oneDecimal(tb.speed()), `speed ${tb.speed()} is not rounded to 0.1`);
      p.release();
      p.click();
      assertEqual(tb.writes(), 1, 'storage writes');
    });
    await check(`${a.name}: holding stops cleanly at the 0.1x / 10.0x limits`, () => {
      let tb = openToolbar(a, { speed: 0.5 });
      let p = press(tb, tb.minus, 'touch');
      tb.env.advance(2000);
      assertEqual(tb.speed(), 0.1, 'speed held at the minimum');
      p.release();
      p.click();
      assertEqual([tb.speed(), tb.env.saved().speed, tb.writes()], [0.1, 0.1, 1], '[speed, saved speed, writes]');

      tb = openToolbar(a, { speed: 9.6 });
      p = press(tb, tb.plus, 'mouse');
      tb.env.advance(2000);
      assertEqual(tb.speed(), 10, 'speed held at the maximum');
      p.release();
      p.click();
      assertEqual([tb.speed(), tb.env.saved().speed, tb.writes()], [10, 10, 1], '[speed, saved speed, writes]');

      // Already at the limit: nothing changes, so nothing is saved, and the release click is swallowed
      tb = openToolbar(a, { speed: 10 });
      p = press(tb, tb.plus, 'touch');
      tb.env.advance(1000);
      p.release();
      p.click();
      assertEqual([tb.speed(), tb.writes()], [10, 0], '[speed, writes] when holding + at 10.0x');
    });
    await check(`${a.name}: the repeat stops at once on pointercancel, lostpointercapture, a release outside the toolbar or a hidden page`, () => {
      for (const how of ['pointercancel', 'window pointerup', 'lostpointercapture', 'page hidden']) {
        const tb = openToolbar(a);
        const p = press(tb, tb.plus, 'touch');
        tb.env.advance(600);
        const s0 = tb.speed();
        assert(s0 > 1, `${how}: repeat did not start`);
        const ev = { pointerId: p.id, pointerType: 'touch', clientX: 60, clientY: 20 };
        if (how === 'window pointerup') tb.fire(tb.env.windowTarget, 'pointerup', Object.assign({}, ev, { clientX: 300, clientY: 700 }));
        else if (how === 'page hidden') {
          tb.env.document.hidden = true;
          tb.fire(tb.env.document, 'visibilitychange', { bubbles: false });
        } else tb.fire(tb.plus, how, ev);
        const released = how === 'pointercancel' || how === 'window pointerup';
        if (released) p.click(); // a click right after the release must not add a step
        tb.env.advance(1500);
        assertEqual(tb.speed(), s0, `${how}: speed kept changing`);
        assertEqual(tb.writes(), 1, `${how}: storage writes`);
        if (!released) {
          // The finger is still down: lifting it later must not add a step either
          p.release();
          p.click();
        }
        assertEqual(tb.speed(), s0, `${how}: the release click added a step`);
        assertEqual(tb.writes(), 1, `${how}: storage writes after the release`);
        tb.env.advance(50);
        const t = press(tb, tb.plus, 'touch'); // the next tap steps normally again
        t.release();
        t.click();
        assertEqual(tb.speed(), Math.round((s0 + 0.1) * 10) / 10, `${how}: next tap`);
      }
    });
    await check(`${a.name}: moving off before 350 ms drops the hold; sliding off while repeating stops it`, () => {
      let tb = openToolbar(a);
      let p = press(tb, tb.plus, 'touch');
      tb.env.advance(100);
      p.move(90, 20);
      tb.env.advance(900);
      assertEqual([tb.speed(), tb.writes()], [1, 0], '[speed, writes] after moving off early');
      p.release();
      p.click(); // v1.1: the browser's click (if any) still steps once
      assertEqual(tb.speed(), 1.1, 'speed after the click');

      tb = openToolbar(a);
      p = press(tb, tb.plus, 'touch');
      tb.env.advance(600);
      const s0 = tb.speed();
      p.move(60, 200);
      tb.env.advance(1000);
      assertEqual(tb.speed(), s0, 'speed kept changing after sliding off');
      p.release();
      p.click();
      assertEqual([tb.speed(), tb.writes()], [s0, 1], '[speed, writes] after release');
    });
    await check(`${a.name}: a tap right after a hold steps normally; holding while playing keeps working`, () => {
      const tb = openToolbar(a);
      const p = press(tb, tb.plus, 'pen');
      tb.env.advance(500);
      p.release();
      p.click();
      const s0 = tb.speed();
      tb.env.advance(50);
      const t = press(tb, tb.plus, 'pen');
      tb.env.advance(60);
      t.release();
      t.click();
      assertEqual(tb.speed(), Math.round((s0 + 0.1) * 10) / 10, 'speed after the tap');

      const tb2 = openToolbar(a);
      tb2.inst.toggle(); // play
      const q = press(tb2, tb2.plus, 'touch');
      tb2.env.advance(800);
      q.release();
      q.click();
      assert(tb2.speed() > 1, 'speed did not change while playing');
      assert(tb2.wrap.classList.contains('is-playing'), 'playback stopped');
      tb2.inst.toggle();
      assertEqual(tb2.env.log.warnings, [], 'warnings');
    });

    // ---- speed scrubbing ----
    await check(`${a.name}: scrubbing the speed label, horizontal layout (right = faster)`, () => {
      const tb = openToolbar(a, { layout: 'horizontal' });
      assert(!tb.wrap.classList.contains('is-vertical'), 'expected the horizontal layout');
      const p = press(tb, tb.label, 'touch', 60, 20);
      p.move(66, 20); // inside the 6 px deadzone
      assertEqual(tb.speed(), 1, 'speed inside the deadzone');
      assert(!tb.label.classList.contains('scrubbing'), 'scrub started inside the deadzone');
      p.move(105, 20); // +45 px
      assertEqual(tb.speed(), 1.3, 'speed after +45 px');
      assert(tb.label.classList.contains('scrubbing') && tb.wrap.classList.contains('scrubbing'), 'no scrubbing feedback');
      p.move(104, 20); // +44 px
      assertEqual(tb.speed(), 1.2, 'speed after +44 px');
      p.move(30, 20); // -30 px
      assertEqual(tb.speed(), 0.8, 'speed after -30 px');
      p.move(30, 220); // vertical movement is ignored in the horizontal layout
      assertEqual(tb.speed(), 0.8, 'speed after moving across the axis');
      assertEqual(tb.writes(), 0, 'storage writes while scrubbing');
      assertEqual(tb.pos(), [100, 300], 'toolbar position while scrubbing');
      assert(!tb.wrap.classList.contains('dragging'), 'toolbar is being dragged');
      p.release();
      assertEqual(tb.writes(), 1, 'storage writes after release');
      const saved = tb.env.saved();
      assertEqual([saved.speed, saved.x, saved.y], [0.8, 100, 300], 'saved [speed, x, y]');
      assert(!tb.label.classList.contains('scrubbing') && !tb.wrap.classList.contains('scrubbing'), 'scrubbing feedback left on');
    });
    await check(`${a.name}: scrubbing the speed label, vertical layout (up = faster)`, () => {
      const tb = openToolbar(a, { layout: 'vertical' });
      assert(tb.wrap.classList.contains('is-vertical'), 'expected the vertical layout');
      const p = press(tb, tb.label, 'pen', 60, 20);
      p.move(60, 14); // 6 px up: deadzone
      assertEqual(tb.speed(), 1, 'speed inside the deadzone');
      p.move(60, -25); // 45 px up
      assertEqual(tb.speed(), 1.3, 'speed after 45 px up');
      p.move(60, 50); // 30 px down
      assertEqual(tb.speed(), 0.8, 'speed after 30 px down');
      p.move(320, 50); // horizontal movement is ignored in the vertical layout
      assertEqual(tb.speed(), 0.8, 'speed after moving across the axis');
      assertEqual(tb.pos(), [100, 300], 'toolbar position while scrubbing');
      p.release();
      assertEqual([tb.env.saved().speed, tb.pos()], [0.8, [100, 300]], '[saved speed, position]');
    });
    await check(`${a.name}: scrubbing clamps to 0.1x-10.0x, rounds to 0.1 and reverses at once at a limit`, () => {
      let tb = openToolbar(a, { speed: 9.8 });
      let p = press(tb, tb.label, 'touch', 60, 20);
      p.move(360, 20);
      assertEqual(tb.speed(), 10, 'speed past the maximum');
      p.move(345, 20);
      assertEqual(tb.speed(), 9.9, 'speed 15 px back from the maximum');
      p.release();
      assertEqual(tb.env.saved().speed, 9.9, 'saved speed');

      tb = openToolbar(a, { speed: 0.3 });
      p = press(tb, tb.label, 'mouse', 60, 20);
      p.move(-540, 20);
      assertEqual(tb.speed(), 0.1, 'speed past the minimum');
      p.move(-525, 20);
      assertEqual(tb.speed(), 0.2, 'speed 15 px back from the minimum');
      p.release();

      tb = openToolbar(a);
      p = press(tb, tb.label, 'touch', 60, 20);
      for (let x = 60; x >= -1600; x -= 7) {
        p.move(x, 20);
        const v = tb.speed();
        assert(v >= 0.1 && v <= 10 && oneDecimal(v), `bad speed ${v} at x=${x}`);
      }
      for (let x = -1600; x <= 1600; x += 7) {
        p.move(x, 20);
        const v = tb.speed();
        assert(v >= 0.1 && v <= 10 && oneDecimal(v), `bad speed ${v} at x=${x}`);
      }
      assertEqual(tb.speed(), 10, 'speed after sweeping right');
      assertEqual(tb.writes(), 0, 'storage writes while scrubbing');
      p.release();
      assertEqual(tb.writes(), 1, 'storage writes after release');
    });
    await check(`${a.name}: scrubbing saves only when the speed changed and blocks page scrolling only while active`, () => {
      const tb = openToolbar(a);
      let p = press(tb, tb.label, 'touch', 60, 20); // tap: no change
      p.release();
      assertEqual([tb.speed(), tb.writes(), tb.pos()], [1, 0, [100, 300]], '[speed, writes, position] after a tap');

      p = press(tb, tb.label, 'touch', 60, 20);
      assert(!tb.fire(tb.label, 'touchmove', {}).defaultPrevented, 'touchmove blocked before scrubbing');
      p.move(105, 20);
      assert(tb.fire(tb.label, 'touchmove', {}).defaultPrevented, 'touchmove not blocked while scrubbing');
      p.move(60, 20); // back to the start: 1.0x again
      p.release();
      assertEqual([tb.speed(), tb.writes()], [1, 0], '[speed, writes] after scrubbing back to the start');

      p = press(tb, tb.label, 'touch', 60, 20);
      p.move(105, 20);
      tb.fire(tb.label, 'pointercancel', { pointerId: p.id, pointerType: 'touch' });
      assertEqual([tb.speed(), tb.writes(), tb.env.saved().speed], [1.3, 1, 1.3], '[speed, writes, saved] after pointercancel');
      p.move(200, 20);
      assertEqual(tb.speed(), 1.3, 'scrub continued after pointercancel');
      assertEqual(tb.env.log.warnings, [], 'warnings');
    });

    // ---- toolbar dragging ----
    await check(`${a.name}: dragging from the grip or the bar still moves the toolbar`, () => {
      for (const part of ['grip', 'bar']) {
        const tb = openToolbar(a);
        const p = press(tb, tb[part], 'touch', 60, 20);
        p.move(110, 0);
        assertEqual(tb.pos(), [150, 280], `${part}: position while dragging`);
        assert(tb.wrap.classList.contains('dragging'), `${part}: no dragging state`);
        p.release();
        const saved = tb.env.saved();
        assertEqual([saved.x, saved.y, saved.speed], [150, 280, 1], `${part}: saved [x, y, speed]`);
        assert(!tb.wrap.classList.contains('dragging'), `${part}: dragging state left on`);
      }
    });

    // ---- destroy() mid-gesture ----
    await check(`${a.name}: destroy() mid-hold or mid-scrub leaves no timers, listeners or errors`, () => {
      // Mid-hold, while repeating: the changed speed is saved once
      let tb = openToolbar(a);
      let p = press(tb, tb.plus, 'touch');
      tb.env.advance(600);
      const s0 = tb.speed();
      tb.inst.destroy();
      assertEqual(tb.env.timers.size, 0, 'timers after destroy (repeating)');
      assertEqual(tb.env.activeListeners(), 0, 'listeners after destroy (repeating)');
      assert(!tb.env.host(), 'host still attached');
      assertEqual([tb.env.saved().speed, tb.writes()], [s0, 1], '[saved speed, writes]');
      tb.env.advance(2000);
      p.release();
      p.click();
      assertEqual(tb.speed(), s0, 'speed changed after destroy');

      // Mid-hold, before the repeat started
      tb = openToolbar(a);
      p = press(tb, tb.minus, 'pen');
      tb.env.advance(100);
      tb.inst.destroy();
      assertEqual([tb.env.timers.size, tb.env.activeListeners(), tb.writes()], [0, 0, 0], '[timers, listeners, writes] (pending hold)');
      tb.env.advance(1000);
      assertEqual(tb.speed(), 1, 'speed changed after destroy (pending hold)');

      // Mid-scrub
      tb = openToolbar(a);
      p = press(tb, tb.label, 'touch', 60, 20);
      p.move(105, 20);
      tb.inst.destroy();
      assertEqual([tb.env.timers.size, tb.env.activeListeners()], [0, 0], '[timers, listeners] (scrub)');
      assertEqual([tb.env.saved().speed, tb.writes()], [1.3, 1], '[saved speed, writes] (scrub)');
      p.move(200, 20);
      p.release();
      assertEqual(tb.speed(), 1.3, 'speed changed after destroy (scrub)');
      assertEqual(tb.env.log.warnings, [], 'warnings');
    });
  }

  console.log(`\n${failures ? 'FAILED' : 'OK'}: ${passes} passed, ${failures} failed`);
  process.exit(failures ? 1 : 0);
}

main().catch((err) => {
  console.error(`verify crashed: ${(err && err.stack) || err}`);
  process.exit(1);
});
