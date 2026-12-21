#!/usr/bin/env node
// Verification for the three distributed files.
//
//   1. Syntax of auto-scroll.js, bookmarklet.js (without `javascript:`) and auto-scroll.user.js
//   2. bookmarklet.js format: `javascript:void(...);`, one line, no raw `#`, URL-safe
//   3. auto-scroll.user.js metadata block (incl. exact @updateURL / @downloadURL), whitelist guard
//      and no completion() call
//   4. The generated files are up to date with auto-scroll.js (`npm run build`)
//   5. Runtime checks: each file is executed in a sandbox with a small fake DOM
//      (v1.1 toggle behavior, completion(), storage schema + v1.1 migration,
//       userscript guards with zero DOM access, identical toolbar in all three files)
//   6. Phase 2 speed controls, run against all three files: + / - tap and hold-to-repeat (touch,
//      mouse, Apple Pencil), speed scrubbing on the speed label, toolbar dragging, destroy() mid-gesture
//   7. Phase 3 reading progress, run against all three files: collapsed-button ring + toolbar bar in sync,
//      window and container targets (listener moves on a target switch), non-scrollable / odd values,
//      lazy-load easing (paused and playing), no idle animation frames, destroy() cleanup
//   8. Phase 4, run against all three files: per-site auto-open pin ("Auto On" / "Auto Off" status),
//      bookmarklet pin -> userscript unlock, close tap vs long press, auto-launch Silent Start / last used
//      state, SPA navigation (pathname only, detached containers), history wrapper cleanup and chaining
//   9. v2.0.0 release readiness: versions in sync, auto-update URLs point at the published raw file,
//      no network APIs or remote URLs in the in-page JavaScript, settings stored in localStorage only,
//      README documents v2.0.0, all three install options and links that resolve
//
// Usage: npm run verify   (Node built-ins + terser only)

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import { minify } from 'terser';
import { buildArtifacts, ROOT, SOURCE_FILE, BOOKMARKLET_FILE, USERSCRIPT_FILE } from './build.mjs';

const STORAGE_KEY = 'mwAutoScroll.v1';
const INSTANCE_KEY = '__mwAutoScrollInstance__';
const HOST_TAG = 'mw-autoscroll-host';
const BOOKMARKLET_PREFIX = 'javascript:';
const RELEASE_VERSION = '2.0.0';
const USERSCRIPT_RAW_URL = 'https://raw.githubusercontent.com/nexxus61/safari-auto-scroll/main/auto-scroll.user.js';
const ROUTINEHUB_URL = 'https://routinehub.co/shortcut/27329/';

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
    this._listeners.push({ type, fn, capture, passive: !!(opts && typeof opts === 'object' && opts.passive) });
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
  setAttribute(k, v) {
    this.attributes.set(k, String(v));
    if (k === 'class') this.className = v; // like the DOM: the class attribute and classList are the same
  }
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
  getBoundingClientRect() { return this._rect || { left: 0, top: 0, right: 120, bottom: 44, width: 120, height: 44, x: 0, y: 0 }; }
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

// History methods live on the prototype like in a browser, so restoring them can be checked exactly
class FakeHistory {
  constructor(env) {
    this._env = env;
    this.state = null;
  }
  pushState(state, title, url) {
    if (url === 'throw') throw new Error('pushState blocked (test)');
    this._env.log.historyCalls++;
    this._env.setUrl(url);
    this.state = state;
  }
  replaceState(state, title, url) {
    this._env.log.historyCalls++;
    this._env.setUrl(url);
    this.state = state;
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
    rafs: new Map(), // Pending requestAnimationFrame callbacks; env.frame() runs them
    log: null
  };
  env.log = { documentAccess: 0, listenersAdded: 0, mutations: 0, created: 0, shadowRoots: 0, dispatched: [], warnings: [], completionCalls: 0, storageWrites: 0, historyCalls: 0 };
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
  const location = { pathname: '/', search: '', hash: '' };
  // Like history.pushState(): a relative or absolute URL, resolved against the current one; null keeps it
  env.setUrl = (url) => {
    if (url === undefined || url === null) return;
    const u = new URL(String(url), `https://example.test${location.pathname}${location.search}${location.hash}`);
    Object.assign(location, { pathname: u.pathname, search: u.search, hash: u.hash });
  };

  const sandbox = {
    innerWidth: 390,
    innerHeight: 844,
    pageYOffset: 0,
    navigator: {},
    location,
    history: new FakeHistory(env),
    performance: { now: () => (clock += 1) },
    console: { warn: (...a) => env.log.warnings.push(a.map(String).join(' ')), log() {}, error() {} },
    CustomEvent: FakeEvent,
    // A node's `_cs` overrides the defaults (e.g. overflowY: 'auto' for a scrollable container)
    getComputedStyle: (n) => Object.assign({ touchAction: 'auto', overflowY: 'visible', display: 'block', visibility: 'visible' }, n && n._cs),
    setTimeout: (fn, ms) => { const id = nextTimer++; env.timers.set(id, { fn, ms, due: clock + (ms || 0) }); return id; },
    clearTimeout: (id) => { env.timers.delete(id); },
    requestAnimationFrame: (fn) => { const id = nextTimer++; env.rafs.set(id, fn); return id; },
    cancelAnimationFrame: (id) => { env.rafs.delete(id); },
    // Scrolls the window like a browser: clamped to 0 .. scrollHeight - innerHeight
    scrollBy: (x, y) => {
      const max = Math.max(0, env.document.documentElement.scrollHeight - sandbox.innerHeight);
      sandbox.pageYOffset = Math.min(max, Math.max(0, (sandbox.pageYOffset || 0) + (y || 0)));
    },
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
  // One display frame: moves virtual time by `ms`, then runs the animation frame callbacks queued before it
  env.frame = (ms = 16) => {
    env.advance(ms);
    const due = [...env.rafs.values()];
    env.rafs.clear();
    for (const fn of due) fn(clock);
  };

  env.windowTarget = windowTarget;
  env.sandbox = sandbox;
  // Back / forward: the URL changes, then popstate fires on window
  env.popTo = (url) => {
    env.setUrl(url);
    dispatch(env, windowTarget, 'popstate', { bubbles: false });
  };
  // A fragment navigation (anchor link): hashchange and popstate fire, the pathname stays
  env.hashTo = (hash) => {
    env.setUrl(hash);
    dispatch(env, windowTarget, 'hashchange', { bubbles: false });
    dispatch(env, windowTarget, 'popstate', { bubbles: false });
  };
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

// Opens the toolbar from `artifact` with the given saved settings (autoOpen so the userscript opens too).
// `setup(env)` runs before the script, e.g. to give the page a scroll height.
function openToolbar(artifact, settings, setup) {
  const stored = JSON.stringify(Object.assign({
    v: 2, speed: 1, profile: 'normal', x: 100, y: 300, collapsed: false, layout: 'horizontal', autoOpen: true, hasCustomized: true
  }, settings));
  return openStored(artifact, stored, setup);
}

// Same, with the raw stored record (undefined = a site never seen before)
function openStored(artifact, stored, setup) {
  const env = createEnv({ stored });
  if (setup) setup(env);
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
    pin: findButton(env, 'Auto-open on this site'),
    close: findButton(env, 'Close'),
    fab: byClass('fab'),
    text: () => byClass('speed').textContent,
    playing: () => byClass('wrap').classList.contains('is-playing'),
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

// A complete tap: press, a short wait, release, and the click the browser sends (if it sends one)
function tap(tb, node, kind, ms = 80) {
  const p = press(tb, node, kind.type);
  tb.env.advance(ms);
  p.release();
  if (kind.click) p.click();
}

const oneDecimal = (v) => Math.round(v * 10) / 10 === v;
const stepsBetween = (from, to) => Math.round((to - from) * 10);

// ---- Phase 3: reading progress ----
// The fake window: innerHeight 844, so a scrollHeight of 5844 gives a maximum scroll of 5000 px
function windowPage(env, { scrollHeight = 5844, top = 0 } = {}) {
  const html = env.document.documentElement;
  html.scrollHeight = scrollHeight;
  html.clientHeight = env.sandbox.innerHeight;
  env.sandbox.pageYOffset = top;
}

// A scrollable container that detectTarget() picks when the window cannot scroll
function scrollBox(env, scrollHeight, clientHeight) {
  const box = env.document.createElement('div');
  Object.assign(box, {
    scrollHeight, clientHeight, scrollTop: 0,
    _cs: { overflowY: 'auto' },
    _rect: { left: 0, top: 0, right: 390, bottom: clientHeight, width: 390, height: clientHeight, x: 0, y: 0 }
  });
  env.document.body.appendChild(box);
  return box;
}

function scrollWindow(env, y) {
  if (y !== undefined) env.sandbox.pageYOffset = y;
  dispatch(env, env.windowTarget, 'scroll', { bubbles: false });
}

function scrollElement(env, node, top) {
  node.scrollTop = top;
  dispatch(env, node, 'scroll', { bubbles: false }); // scroll does not bubble
}

const scrollListeners = (node) => node._listeners.filter((l) => l.type === 'scroll');
const ratio = (top, max) => Math.round((top / max) * 1000) / 1000;

// Reads the displayed progress from the DOM: the toolbar bar (--p) and the collapsed button's ring
// (stroke-dashoffset). Both are always written, so they must agree whichever one is visible.
function progressOf(env) {
  const host = env.host();
  assert(host && host.shadow, 'toolbar not found');
  const nodes = descendants(host.shadow);
  const bar = nodes.find((n) => n.classList.contains('prog'));
  const arc = nodes.find((n) => n.classList.contains('ra'));
  assert(bar && arc, 'progress bar / ring not found');
  const p = bar.style.getPropertyValue('--p');
  const offset = arc.style.getPropertyValue('stroke-dashoffset');
  const length = parseFloat(arc.getAttribute('stroke-dasharray'));
  assert(/^(0|1|0\.\d{1,3})$/.test(p), `bad --p value ${JSON.stringify(p)}`);
  assert(/^\d+\.\d\dpx$/.test(offset), `bad stroke-dashoffset ${JSON.stringify(offset)}`);
  assert(length > 0 && isFinite(length), `bad stroke-dasharray ${arc.getAttribute('stroke-dasharray')}`);
  const barP = parseFloat(p);
  const ringP = 1 - parseFloat(offset) / length;
  assert(Math.abs(barP - ringP) < 0.001, `bar (${barP}) and ring (${ringP.toFixed(4)}) out of sync`);
  return barP;
}

// No attribute or inline style in the toolbar may hold NaN or Infinity
function assertNoBadValues(env) {
  const host = env.host();
  for (const n of [host, ...descendants(host.shadow)]) {
    const values = [...n.attributes.values(), ...[...n.style._props.values()].map((x) => x.v)];
    for (const [k, v] of Object.entries(n.style)) if (k !== '_props' && typeof v === 'string') values.push(v);
    for (const v of values) assert(!/NaN|Infinity|undefined/.test(v), `bad value ${JSON.stringify(v)} on <${n.localName} class="${n.className}">`);
  }
}

// Rules of the toolbar stylesheet: selector -> declarations (whitespace collapsed)
function cssRules(source) {
  const css = /const CSS = `([^`]*)`;/.exec(source)[1].replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = new Map();
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const sel = m[1].trim().replace(/\s+/g, ' ');
    rules.set(sel, (rules.get(sel) || '') + m[2].replace(/\s+/g, ' ') + ';');
  }
  return rules;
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
    updateURL: USERSCRIPT_RAW_URL,
    downloadURL: USERSCRIPT_RAW_URL,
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
  await check('has exact @updateURL and @downloadURL headers (auto-update from GitHub Raw)', () => {
    const lines = userscript.split('\n');
    const block = lines.slice(0, lines.indexOf('// ==/UserScript==') + 1);
    for (const key of ['updateURL', 'downloadURL']) {
      const expected = `// @${key.padEnd(12)} ${USERSCRIPT_RAW_URL}`;
      const inBlock = block.filter((line) => line === expected).length;
      const anywhere = lines.filter((line) => /^\/\/ @/.test(line) && line.startsWith(`// @${key} `)).length;
      assert(inBlock === 1, `expected the line ${JSON.stringify(expected)} once in the metadata block, found ${inBlock}`);
      assert(anywhere === 1, `@${key} must appear exactly once, found ${anywhere}`);
    }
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

  section('10. Runtime: Phase 3 reading progress (ring + bar, container targets, lazy-load easing, battery, cleanup)');
  await check('the progress bar and ring are out of flow and ignore pointer events (toolbar geometry unchanged)', () => {
    const rules = cssRules(source);
    const has = (sel, decl) => assert((rules.get(sel) || '').includes(decl), `CSS rule "${sel}" must contain "${decl}"`);
    has('.prog', 'position: absolute');
    has('.prog', 'pointer-events: none');
    has('.prog', 'overflow: hidden');
    has('.pf', 'position: absolute');
    has('.ring', 'position: absolute');
    has('svg', 'pointer-events: none');
    has('.fab', 'position: relative');
    has('.wrap.collapsed .prog', 'display: none');
    for (const [sel, decls] of rules) {
      if (/\.(prog|pf|ph|pv|ring|rt|ra)\b/.test(sel) && /position:/.test(decls)) {
        assert(/position: absolute/.test(decls), `"${sel}" must stay position: absolute`);
      }
    }
    // The in-flow toolbar is unchanged: the bar's controls, then the collapsed button. The progress
    // elements are the only additions, and they are all absolutely positioned overlays.
    const env = createEnv({ stored: enabled });
    runIn(env, source, SOURCE_FILE);
    const wrap = descendants(env.host().shadow).find((n) => n.classList.contains('wrap'));
    const classes = (n) => n.childNodes.map((c) => c.className);
    assertEqual(classes(wrap), ['bar', 'prog', 'fab'], 'toolbar children');
    // Phase 4 adds the auto-open pin ('on': this site has autoOpen) before the layout button
    assertEqual(classes(wrap.childNodes[0]), ['grip', 'play', 'sep', 'seg', 'sep', 'step', 'speed', 'step', 'sep', 'pin on', 'layout', 'collapse', 'close'], 'bar children');
    assertEqual(classes(wrap.childNodes[1]), ['pf ph', 'pf pv'], 'progress bar children');
    assertEqual(classes(wrap.childNodes[2]), ['i-play', 'i-pause', 'ring'], 'collapsed button children');
    assertEqual(wrap.childNodes[1].getAttribute('aria-hidden'), 'true', 'progress bar aria-hidden');
  });

  for (const a of artifacts) {
    await check(`${a.name}: window progress starts at 0 and follows scrolling to 1; bar and ring stay in sync across collapse / layout / resize`, () => {
      const tb = openToolbar(a, {}, (env) => windowPage(env));
      const { env } = tb;
      assertEqual(progressOf(env), 0, 'initial progress');
      assertEqual(env.rafs.size, 0, 'animation frames pending after opening');
      const ws = scrollListeners(env.windowTarget);
      assert(ws.length === 1 && ws[0].passive && !ws[0].capture, 'expected one passive window scroll listener');
      let last = 0;
      for (const y of [500, 1250, 2500, 3750, 4400, 5000]) {
        for (let i = 0; i < 3; i++) scrollWindow(env, y - 2 + i);
        assertEqual(env.rafs.size, 1, `scroll events at ${y} must share one animation frame`);
        env.frame();
        const p = progressOf(env);
        assertEqual(p, y === 5000 ? 1 : ratio(y, 5000), `progress at ${y} px`);
        assert(p >= last, `progress went backwards at ${y} px`);
        last = p;
        assertEqual(env.rafs.size, 0, `animation frames pending after the update at ${y} px`);
      }
      scrollWindow(env, 2500);
      env.frame();
      assertEqual(progressOf(env), 0.5, 'progress at 2500 px');
      click(env, 'Collapse');
      env.frame();
      assert(tb.wrap.classList.contains('collapsed'), 'not collapsed');
      assertEqual(progressOf(env), 0.5, 'progress after collapsing');
      scrollWindow(env, 1000);
      env.frame();
      assertEqual(progressOf(env), 0.2, 'progress while collapsed');
      click(env, 'Paused, Expand controls');
      env.frame();
      assert(!tb.wrap.classList.contains('collapsed'), 'not expanded');
      assertEqual(progressOf(env), 0.2, 'progress after expanding');
      click(env, 'Switch to vertical layout');
      env.frame();
      assert(tb.wrap.classList.contains('is-vertical'), 'not vertical');
      assertEqual(progressOf(env), 0.2, 'progress after switching to vertical');
      scrollWindow(env, 4000);
      env.frame();
      assertEqual(progressOf(env), 0.8, 'progress in the vertical layout');
      click(env, 'Switch to horizontal layout');
      env.frame();
      assertEqual(progressOf(env), 0.8, 'progress after switching back to horizontal');
      // Rotation / resize: the viewport grows by 200 px, so the maximum scroll shrinks to 4800 px
      env.sandbox.innerHeight = 1044;
      tb.fire(env.windowTarget, 'resize', { bubbles: false });
      env.frame();
      assertEqual(progressOf(env), ratio(4000, 4800), 'progress right after a resize');
      env.advance(500);
      env.frame();
      assertEqual(progressOf(env), ratio(4000, 4800), 'progress after the resize settled');
      tb.fire(env.windowTarget, 'orientationchange', { bubbles: false });
      env.advance(500);
      env.frame();
      assertEqual(progressOf(env), ratio(4000, 4800), 'progress after an orientation change');
      assertEqual([env.rafs.size, env.log.warnings], [0, []], '[pending animation frames, warnings]');
      assertNoBadValues(env);
    });

    await check(`${a.name}: tracks a scrollable container chosen by detectTarget() and moves its scroll listener when the target changes`, () => {
      let boxA = null;
      const tb = openToolbar(a, {}, (env) => {
        windowPage(env, { scrollHeight: 844 }); // the window itself cannot scroll
        boxA = scrollBox(env, 6000, 800); // max 5200
      });
      const { env } = tb;
      assertEqual(progressOf(env), 0, 'initial progress');
      const ls = scrollListeners(boxA);
      assert(ls.length === 1 && ls[0].passive, 'expected one passive scroll listener on the container');
      scrollElement(env, boxA, 2600);
      assertEqual(env.rafs.size, 1, 'animation frames after a container scroll');
      env.frame();
      assertEqual(progressOf(env), 0.5, 'container at 2600 / 5200');
      scrollWindow(env, 300); // a window scroll keeps reading the container
      env.frame();
      assertEqual(progressOf(env), 0.5, 'progress after a window scroll');

      // The page swaps its scroller (e.g. the next chapter): re-detection moves the listener
      boxA.remove();
      const boxB = scrollBox(env, 4000, 800); // max 3200
      boxB.scrollTop = 800;
      tb.fire(env.windowTarget, 'resize', { bubbles: false });
      env.advance(300);
      env.frame();
      assertEqual([scrollListeners(boxA).length, scrollListeners(boxB).length], [0, 1], '[old, new] container scroll listeners');
      assertEqual(progressOf(env), 0.25, 'new container at 800 / 3200');
      scrollElement(env, boxB, 3200);
      env.frame();
      assertEqual(progressOf(env), 1, 'new container at the bottom');

      // Playing: frame() updates the progress and re-targets when the container goes away
      scrollElement(env, boxB, 1600);
      env.frame();
      tb.inst.toggle();
      for (let i = 0; i < 40; i++) env.frame();
      assert(boxB.scrollTop > 1600, 'auto-scroll did not move the container');
      assertEqual(progressOf(env), ratio(boxB.scrollTop, 3200), 'progress while playing');
      boxB.remove();
      const boxC = scrollBox(env, 2400, 800); // max 1600
      boxC.scrollTop = 400;
      env.frame();
      assertEqual([scrollListeners(boxB).length, scrollListeners(boxC).length], [0, 1], '[old, new] listeners after re-targeting while playing');
      assertEqual(env.rafs.size, 1, 'animation frames while playing');
      tb.inst.toggle();
      assertEqual(progressOf(env), ratio(boxC.scrollTop, 1600), 'progress after re-targeting');

      // The container disappears while paused: the next scroll falls back to the window
      boxC.remove();
      scrollWindow(env);
      env.frame();
      assertEqual(scrollListeners(boxC).length, 0, 'listeners left on a removed container');
      assertEqual(progressOf(env), 0, 'window that cannot scroll');

      const boxD = scrollBox(env, 3000, 800);
      tb.fire(env.windowTarget, 'resize', { bubbles: false });
      env.advance(300);
      env.frame();
      assertEqual(scrollListeners(boxD).length, 1, 'listener on the next container');
      scrollElement(env, boxD, 100); // leaves an animation frame pending
      tb.inst.destroy();
      assertEqual([scrollListeners(boxD).length, env.activeListeners(), env.rafs.size, env.timers.size], [0, 0, 0, 0], '[container listeners, listeners, animation frames, timers] after destroy');
      assertEqual(env.log.warnings, [], 'warnings');
    });

    await check(`${a.name}: a page that cannot scroll (or reports odd values) shows 0, never NaN / Infinity; overscroll is clamped`, () => {
      const cases = [
        ['scrollHeight equals the viewport', { scrollHeight: 844, top: 0 }, 0],
        ['scrollHeight smaller than the viewport', { scrollHeight: 300, top: 0 }, 0],
        ['empty document, zero-height viewport', { scrollHeight: 0, top: 0, innerHeight: 0 }, 0],
        ['scroll offset NaN', { scrollHeight: 5844, top: NaN }, 0],
        ['scroll offset Infinity', { scrollHeight: 5844, top: Infinity }, 0],
        ['scrollHeight NaN', { scrollHeight: NaN, top: 100 }, 0],
        ['scrollHeight Infinity', { scrollHeight: Infinity, top: 100 }, 0],
        ['rubber-band above the top', { scrollHeight: 5844, top: -80 }, 0],
        ['rubber-band past the bottom', { scrollHeight: 5844, top: 5090 }, 1]
      ];
      for (const [name, page, expected] of cases) {
        const tb = openToolbar(a, {}, (env) => {
          windowPage(env, page);
          if (page.innerHeight !== undefined) env.sandbox.innerHeight = page.innerHeight;
        });
        const { env } = tb;
        assertEqual(progressOf(env), expected, `${name}: progress on open`);
        scrollWindow(env);
        env.frame();
        assertEqual(progressOf(env), expected, `${name}: progress after a scroll`);
        tb.inst.toggle(); // play / pause must not produce bad values either
        env.frame();
        tb.inst.toggle();
        env.frame();
        assertEqual(env.rafs.size, 0, `${name}: animation frames pending`);
        assertNoBadValues(env);
        assertEqual(env.log.warnings, [], `${name}: warnings`);
        tb.inst.destroy();
      }
    });

    await check(`${a.name}: lazy-load growth while paused eases back without a one-frame snap, then settles on the true ratio`, () => {
      const tb = openToolbar(a, {}, (env) => windowPage(env));
      const { env } = tb;
      const html = env.document.documentElement;
      scrollWindow(env, 3000);
      env.frame();
      assertEqual(progressOf(env), 0.6, 'progress before the images load');
      // Images below load: the page grows by 3570 px (max 8570), raw ratio 60% -> 35%
      html.scrollHeight += 3570;
      scrollWindow(env, 3010);
      env.frame();
      const target = ratio(3010, 8570);
      const first = progressOf(env);
      assert(first > 0.5 && first < 0.6, `expected an eased first frame between 0.5 and 0.6, got ${first} (true ratio ${target})`);
      let prev = first;
      let frames = 0;
      while (env.rafs.size && frames < 200) {
        env.frame();
        frames++;
        const p = progressOf(env);
        assert(p <= prev, `progress went up while easing back (${prev} -> ${p})`);
        assert(prev - p <= 0.08, `progress dropped ${(prev - p).toFixed(3)} in one frame`);
        prev = p;
      }
      assertEqual(progressOf(env), target, 'progress after easing');
      assert(frames >= 5 && frames <= 120, `easing took ${frames} frames`);
      assertEqual(env.rafs.size, 0, 'animation frames pending after easing');

      // Intentional jumps show the true ratio at once, even in the middle of easing
      html.scrollHeight += 4000; // max 12570
      scrollWindow(env, 3020);
      env.frame();
      assert(progressOf(env) > ratio(3020, 12570) + 0.05, 'expected easing after the second growth');
      scrollWindow(env, 0); // status bar tap
      env.frame();
      assertEqual([progressOf(env), env.rafs.size], [0, 0], '[progress, pending frames] after jumping to the top');
      scrollWindow(env, 6000); // more than a screen forward
      env.frame();
      assertEqual(progressOf(env), ratio(6000, 12570), 'progress after a long jump forward');
      html.scrollHeight += 6000; // max 18570
      scrollWindow(env, 6010);
      env.frame();
      assert(progressOf(env) > ratio(6010, 18570) + 0.05, 'expected easing after the third growth');
      scrollWindow(env, 18570); // scrollbar dragged to the bottom
      env.frame();
      assertEqual([progressOf(env), env.rafs.size], [1, 0], '[progress, pending frames] after jumping to the bottom');
      html.scrollHeight += 10000; // infinite feed at the bottom: max 28570
      scrollWindow(env, 18575);
      env.frame();
      const eased = progressOf(env);
      assert(eased > 0.9, `expected easing down from 100%, got ${eased}`);
      scrollWindow(env, 18375); // scrolling up shows the true ratio at once
      env.frame();
      assertEqual([progressOf(env), env.rafs.size], [ratio(18375, 28570), 0], '[progress, pending frames] after scrolling up');
      assertNoBadValues(env);
    });

    await check(`${a.name}: while playing, progress comes from the scroll loop (one animation frame loop) and eases through lazy-load growth`, () => {
      const tb = openToolbar(a, { speed: 2 }, (env) => windowPage(env, { top: 3000 }));
      const { env } = tb;
      const html = env.document.documentElement;
      assertEqual(progressOf(env), 0.6, 'initial progress');
      tb.inst.toggle();
      assertEqual(env.rafs.size, 1, 'animation frames after play');
      let prev = 0.6;
      for (let i = 0; i < 60; i++) {
        scrollWindow(env); // the browser's scroll event for the loop's own scrolling
        assertEqual(env.rafs.size, 1, 'a scroll event while playing must not add an animation frame');
        env.frame();
        const p = progressOf(env);
        assert(p >= prev, `progress went backwards while playing (${prev} -> ${p})`);
        prev = p;
      }
      assert(env.sandbox.pageYOffset > 3100, 'auto-scroll did not move the page');
      assertEqual(prev, ratio(env.sandbox.pageYOffset, 5000), 'progress while playing');
      html.scrollHeight += 3570;
      let frames = 0;
      for (; frames < 150; frames++) {
        env.frame();
        const p = progressOf(env);
        assert(prev - p <= 0.08, `progress dropped ${(prev - p).toFixed(3)} in one frame while playing`);
        prev = p;
        if (Math.abs(p - ratio(env.sandbox.pageYOffset, 8570)) <= 0.001) break;
      }
      assert(frames >= 5 && frames < 150, `easing while playing took ${frames} frames`);
      assertEqual(env.rafs.size, 1, 'animation frames while playing');
      tb.inst.toggle();
      assertEqual(env.rafs.size, 0, 'animation frames after pause');
      assertEqual(env.log.warnings, [], 'warnings');
    });

    await check(`${a.name}: no animation frame stays scheduled while paused once settled`, () => {
      const tb = openToolbar(a, {}, (env) => windowPage(env));
      const { env } = tb;
      assertEqual(env.rafs.size, 0, 'after opening');
      env.advance(5000); // idle long enough to dim
      assertEqual(env.rafs.size, 0, 'after idling');
      scrollWindow(env, 1000);
      env.frame();
      env.frame();
      assertEqual(env.rafs.size, 0, 'after a scroll');
      tb.inst.toggle();
      for (let i = 0; i < 20; i++) {
        env.frame();
        assertEqual(env.rafs.size, 1, 'exactly one animation frame loop while playing');
      }
      tb.inst.toggle();
      assertEqual(env.rafs.size, 0, 'after pause');
      for (let i = 0; i < 5; i++) env.frame();
      env.advance(5000);
      assertEqual(env.rafs.size, 0, 'paused and idle');
      env.document.hidden = true;
      tb.fire(env.document, 'visibilitychange', { bubbles: false });
      env.document.hidden = false;
      tb.fire(env.document, 'visibilitychange', { bubbles: false });
      env.frame();
      assertEqual(env.rafs.size, 0, 'after the page became visible again');
      click(env, 'Collapse');
      env.frame();
      click(env, 'Paused, Expand controls');
      env.frame();
      assertEqual(env.rafs.size, 0, 'after collapsing and expanding');
    });

    await check(`${a.name}: destroy() removes the progress listeners and cancels a pending progress frame`, () => {
      for (const when of ['frame pending', 'easing', 'playing']) {
        const tb = openToolbar(a, {}, (env) => windowPage(env));
        const { env } = tb;
        scrollWindow(env, 3000);
        env.frame();
        if (when === 'easing') {
          env.document.documentElement.scrollHeight += 3570;
          scrollWindow(env, 3010);
          env.frame();
        } else if (when === 'playing') {
          tb.inst.toggle();
          env.frame();
        } else {
          scrollWindow(env, 3100);
        }
        assertEqual(env.rafs.size, 1, `${when}: animation frames before destroy`);
        const pending = [...env.rafs.values()];
        tb.inst.destroy();
        assertEqual([env.rafs.size, env.activeListeners(), env.timers.size], [0, 0, 0], `${when}: [animation frames, listeners, timers] after destroy`);
        assert(!env.host(), `${when}: host still attached`);
        pending.forEach((fn) => fn(0)); // a frame the browser had already started must be harmless
        scrollWindow(env, 100);
        tb.fire(env.windowTarget, 'resize', { bubbles: false });
        env.advance(1000);
        assertEqual([env.rafs.size, env.timers.size], [0, 0], `${when}: [animation frames, timers] after later events`);
        assertEqual(env.log.warnings, [], `${when}: warnings`);
      }
    });
  }

  section('11. Runtime: Phase 4 auto-open pin, close long press, auto-launch start, SPA navigation');
  const PIN_LABEL = 'Auto-open on this site';
  const statusTimers = (env) => [...env.timers.values()].filter((t) => t.ms === 1500).length;
  const resyncTimers = (env) => [...env.timers.values()].filter((t) => t.ms === 250).length;
  const ownMethod = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  const guardAccepts = (raw) => {
    const s = JSON.parse(raw);
    return !!s && typeof s === 'object' && s.autoOpen === true && typeof s.hasCustomized === 'boolean';
  };
  // A pinned site the user never customized, as the pin writes it
  const pinnedFresh = JSON.stringify({ v: 2, speed: 1, profile: 'normal', x: null, y: null, collapsed: false, layout: null, autoOpen: true, hasCustomized: false });
  // Runs frames until the bottom-of-page "End" notice shows (or gives up)
  const runToEnd = (tb) => {
    for (let i = 0; i < 120 && tb.text() !== 'End'; i++) tb.env.frame();
    assertEqual(tb.text(), 'End', 'End notice');
    assert(!tb.playing(), 'still playing after End');
  };
  const fakeWakeLock = (env) => {
    const wl = { requests: 0, sentinels: [] };
    env.sandbox.navigator.wakeLock = {
      request() {
        wl.requests++;
        const s = { released: false, release() { this.released = true; return Promise.resolve(); }, addEventListener() {} };
        wl.sentinels.push(s);
        return Promise.resolve(s);
      }
    };
    return wl;
  };
  const flush = () => new Promise((r) => setImmediate(r));

  // ---- structure / CSS ----
  await check('Pin button: inline currentColor SVG (no emoji), aria-pressed + label + title, placed before the layout button', () => {
    const env = createEnv({ stored: enabled });
    runIn(env, source, SOURCE_FILE);
    const pin = findButton(env, PIN_LABEL);
    assertEqual([pin.getAttribute('type'), pin.getAttribute('title'), pin.getAttribute('aria-pressed')], ['button', PIN_LABEL, 'true'], '[type, title, aria-pressed]');
    assert(pin.classList.contains('pin') && pin.classList.contains('on'), 'pin must have the "pin on" classes for an enabled site');
    assertEqual(pin.textContent, '', 'pin text (no emoji)');
    assertEqual(pin.childNodes.length, 1, 'pin children');
    const svg = pin.childNodes[0];
    assertEqual([svg.localName, svg.getAttribute('aria-hidden'), svg.getAttribute('viewBox')], ['svg', 'true', '0 0 24 24'], 'pin icon');
    const path = svg.childNodes[0];
    assertEqual([path.localName, path.getAttribute('stroke'), path.getAttribute('fill')], ['path', 'currentColor', 'none'], 'pin path');
    assert(!/[^\x20-\x7E]/.test(path.getAttribute('d')), 'pin path must be ASCII');
    const bar = pin.parentNode;
    const i = bar.childNodes.indexOf(pin);
    assertEqual([bar.childNodes[i - 1].className, bar.childNodes[i + 1].className], ['sep', 'layout'], 'pin neighbours');
    assertEqual(findButton(env, 'Close').getAttribute('title'), 'Close (hold to turn off auto-open)', 'close title');
  });
  await check('"Auto On" / "Auto Off" keep the speed label box: nowrap, smaller text with a pinned line-height, after the vertical rule', () => {
    const rules = cssRules(source);
    const has = (sel, decl) => assert((rules.get(sel) || '').includes(decl), `CSS rule "${sel}" must contain "${decl}"`);
    has('.speed', 'white-space: nowrap');
    has('.speed', 'min-width: 56px');
    has('.wrap .speed.msg', 'font-size: 12px');
    has('.wrap .speed.msg', 'line-height: 14px');
    has('.wrap.is-vertical .speed', 'font-size: 14px');
    has('.pin', 'padding: 0');
    has('.pin.on path', 'fill: currentColor');
    const css = /const CSS = `([^`]*)`;/.exec(source)[1];
    // Same specificity (0,3,0): the .msg rule wins in the vertical layout only because it comes later
    assert(css.indexOf('.wrap .speed.msg') > css.indexOf('.wrap.is-vertical .speed {'), '.wrap .speed.msg must follow .wrap.is-vertical .speed');
    // Rough width of "Auto Off" in 12px semibold (SF Pro advance widths, em): must fit the 56px label
    const em = { A: 0.66, u: 0.58, t: 0.36, o: 0.6, ' ': 0.27, O: 0.76, f: 0.33, n: 0.58 };
    for (const msg of ['Auto On', 'Auto Off']) {
      const w = [...msg].reduce((sum, c) => sum + em[c], 0) * 12;
      assert(w < 50, `"${msg}" is about ${w.toFixed(1)}px wide, too close to the 56px speed label`);
    }
  });

  for (const a of artifacts) {
    // ---- pin toggle ----
    await check(`${a.name}: Pin toggles autoOpen (finger, mouse, Apple Pencil, no double firing) with aria-pressed and "Auto On" / "Auto Off" for ~1.5 s`, () => {
      for (const kind of POINTERS) {
        // Manual files: a site never seen before. Userscript: a pinned site the user customized.
        const fresh = a.mode === 'manual';
        const tb = fresh ? openStored(a, undefined) : openToolbar(a);
        const start = tb.inst.getSettings();
        const customized = start.hasCustomized;
        assertEqual([start.autoOpen, customized], fresh ? [false, false] : [true, true], `${kind.name}: start [autoOpen, hasCustomized]`);
        let on = start.autoOpen;
        for (let n = 1; n <= 2; n++) {
          tap(tb, tb.pin, kind);
          on = !on;
          const msg = on ? 'Auto On' : 'Auto Off';
          const saved = tb.env.saved();
          assertEqual([tb.inst.getSettings().autoOpen, saved.autoOpen], [on, on], `${kind.name}: tap ${n} [autoOpen, saved autoOpen]`);
          assertEqual([saved.hasCustomized, tb.inst.getSettings().hasCustomized], [customized, customized], `${kind.name}: tap ${n} hasCustomized`);
          assertEqual(tb.writes(), n, `${kind.name}: tap ${n} storage writes`);
          assertEqual(tb.pin.getAttribute('aria-pressed'), String(on), `${kind.name}: tap ${n} aria-pressed`);
          assertEqual(tb.pin.classList.contains('on'), on, `${kind.name}: tap ${n} active class`);
          assertEqual([tb.text(), tb.label.classList.contains('msg')], [msg, true], `${kind.name}: tap ${n} [label, msg class]`);
          if (fresh) {
            // A site that is not customized stores the defaults (plus autoOpen), not the computed position
            assertEqual([saved.speed, saved.profile, saved.x, saved.y, saved.collapsed, saved.layout], [1, 'normal', null, null, false, null], `${kind.name}: saved defaults`);
          }
          tb.env.advance(1400);
          assertEqual(tb.text(), msg, `${kind.name}: tap ${n} label after 1.4 s`);
          tb.env.advance(150);
          assertEqual([tb.text(), tb.label.classList.contains('msg')], ['1.0x', false], `${kind.name}: tap ${n} label after 1.55 s`);
        }
        assertEqual(tb.env.log.warnings, [], `${kind.name}: warnings`);
      }
    });

    await check(`${a.name}: a speed change (+, -, preset, hold, scrub start) cancels the status at once`, () => {
      for (const how of ['+', '-', 'preset', 'hold', 'scrub']) {
        const tb = openToolbar(a);
        tap(tb, tb.pin, POINTERS[0]);
        assertEqual(tb.text(), 'Auto Off', `${how}: status`);
        assertEqual(statusTimers(tb.env), 1, `${how}: status timers`);
        let expected;
        if (how === '+' || how === '-') {
          tap(tb, how === '+' ? tb.plus : tb.minus, POINTERS[0]);
          expected = how === '+' ? '1.1x' : '0.9x';
        } else if (how === 'preset') {
          click(tb.env, 'Fast (2.0x)');
          expected = '2.0x';
        } else if (how === 'hold') {
          const p = press(tb, tb.minus, 'touch');
          tb.env.advance(360);
          assertEqual(tb.text(), '0.9x', 'hold: label while holding');
          p.release();
          p.click();
          expected = '0.9x';
        } else {
          // Past the 6 px deadzone but short of one 15 px step: scrubbing started, the speed is still 1.0x
          const p = press(tb, tb.label, 'touch', 60, 20);
          p.move(70, 20);
          assertEqual([tb.speed(), tb.text()], [1, '1.0x'], 'scrub: [speed, label] once scrubbing started');
          p.release();
          expected = '1.0x';
        }
        assertEqual([tb.text(), tb.label.classList.contains('msg')], [expected, false], `${how}: [label, msg class] right after`);
        assertEqual(statusTimers(tb.env), 0, `${how}: status timer not cancelled`);
        tb.env.advance(2000);
        assertEqual(tb.text(), expected, `${how}: label later`);
        assertEqual(tb.inst.getSettings().autoOpen, false, `${how}: autoOpen`);
      }
    });

    await check(`${a.name}: status vs "End": each replaces the other and the label always returns to the speed`, () => {
      let tb = openToolbar(a, {}, (env) => windowPage(env, { top: 5000 }));
      tb.inst.toggle();
      runToEnd(tb);
      tap(tb, tb.pin, POINTERS[0]);
      assertEqual([tb.text(), tb.label.classList.contains('msg')], ['Auto Off', true], 'status over End');
      tb.env.advance(1600);
      assertEqual([tb.text(), tb.label.classList.contains('msg')], ['1.0x', false], 'label after the status (not End again)');

      tb = openToolbar(a, {}, (env) => windowPage(env, { top: 5000 }));
      tap(tb, tb.pin, POINTERS[0]);
      tb.inst.toggle(); // play clears the status (like it clears End)
      assertEqual([tb.text(), tb.label.classList.contains('msg')], ['1.0x', false], 'label after play');
      runToEnd(tb);
      assert(!tb.label.classList.contains('msg'), 'End must keep the regular label style');
      tb.env.advance(1900);
      assertEqual(tb.text(), '1.0x', 'label after End');
      assertEqual(tb.env.log.warnings, [], 'warnings');
    });

    await check(`${a.name}: toggling Pin resets the inactivity dim timer`, () => {
      const tb = openToolbar(a);
      tb.env.advance(3000);
      assert(!tb.wrap.classList.contains('dim'), 'dimmed too early');
      tap(tb, tb.pin, POINTERS[3]); // Apple Pencil without a click
      tb.env.advance(3300);
      assert(!tb.wrap.classList.contains('dim'), 'dim timer was not reset by the pin');
      tb.env.advance(400);
      assert(tb.wrap.classList.contains('dim'), 'not dimmed after 3.5 s idle');
    });

    await check(`${a.name}: a vertical bar taller than the screen shows the horizontal bar instead (nothing clipped), without saving`, () => {
      const tb = openToolbar(a, { layout: 'vertical' });
      const { env } = tb;
      const vertical = () => tb.wrap.classList.contains('is-vertical');
      assert(vertical(), 'expected the vertical layout');
      tb.bar.scrollHeight = 900; // taller than innerHeight 844 - 2 * 8 px edges
      tb.fire(env.windowTarget, 'resize', { bubbles: false });
      assert(!vertical(), 'vertical bar kept although it does not fit');
      assertEqual(findButton(env, 'Switch to vertical layout').getAttribute('aria-label'), 'Switch to vertical layout', 'layout button label');
      // The speed label scrubs along the bar that is shown: right = faster
      const p = press(tb, tb.label, 'touch', 60, 20);
      p.move(105, 20);
      p.release();
      assertEqual(tb.speed(), 1.3, 'scrub axis in the fallback');
      const writes = tb.writes();
      tb.bar.scrollHeight = 500;
      env.advance(500); // past the click suppression that follows a scrub
      tb.fire(env.windowTarget, 'resize', { bubbles: false });
      assert(vertical(), 'vertical layout not restored once it fits');
      // Collapsed: nothing to measure; expanding measures again
      click(env, 'Collapse');
      tb.bar.scrollHeight = 900;
      click(env, 'Paused, Expand controls');
      assert(!vertical(), 'expanding into a bar that does not fit');
      assertEqual([tb.inst.getSettings().layout, tb.env.saved().layout, tb.writes()], ['vertical', 'vertical', writes + 2], '[layout, saved layout, writes] (only collapse / expand saved)');
    });

    // ---- close: short tap vs long press ----
    await check(`${a.name}: a short tap on close closes this page only, autoOpen / hasCustomized untouched (finger, mouse, Apple Pencil)`, () => {
      for (const kind of POINTERS) {
        const tb = openToolbar(a);
        const before = tb.env.store.get(STORAGE_KEY);
        tap(tb, tb.close, kind, 200);
        assert(!tb.env.host() && !(INSTANCE_KEY in tb.env.sandbox), `${kind.name}: toolbar not closed`);
        assertEqual([tb.writes(), tb.env.store.get(STORAGE_KEY)], [0, before], `${kind.name}: [writes, stored record]`);
        assertEqual([tb.env.timers.size, tb.env.activeListeners(), tb.env.rafs.size], [0, 0, 0], `${kind.name}: [timers, listeners, frames]`);
        assertEqual(tb.env.log.warnings, [], `${kind.name}: warnings`);
      }
    });

    await check(`${a.name}: a ~650 ms long press on close turns autoOpen off, pauses, shows "Auto Off", swallows the release and closes after ~650 ms`, () => {
      for (const kind of POINTERS) {
        const tb = openToolbar(a, {}, (env) => windowPage(env));
        tb.inst.toggle();
        for (let i = 0; i < 5; i++) tb.env.frame();
        assert(tb.playing() && tb.env.sandbox.pageYOffset > 0, `${kind.name}: not playing`);
        const p = press(tb, tb.close, kind.type);
        tb.env.advance(620);
        assert(tb.env.host() && tb.playing(), `${kind.name}: fired too early`);
        assertEqual([tb.writes(), tb.inst.getSettings().autoOpen], [0, true], `${kind.name}: [writes, autoOpen] before 650 ms`);
        tb.env.advance(40);
        assert(tb.env.host(), `${kind.name}: closed without the confirmation window`);
        assert(!tb.playing(), `${kind.name}: still playing`);
        const saved = tb.env.saved();
        assertEqual([saved.autoOpen, saved.hasCustomized, tb.writes()], [false, true, 1], `${kind.name}: saved [autoOpen, hasCustomized], writes`);
        assertEqual([tb.text(), tb.label.classList.contains('msg')], ['Auto Off', true], `${kind.name}: [label, msg class]`);
        assertEqual(tb.pin.getAttribute('aria-pressed'), 'false', `${kind.name}: pin aria-pressed`);
        assert(!tb.wrap.classList.contains('dim'), `${kind.name}: dimmed`);
        p.release();
        if (kind.click) p.click();
        assert(tb.env.host(), `${kind.name}: the release closed at once (click not swallowed)`);
        tb.env.advance(560);
        assert(tb.env.host(), `${kind.name}: closed before ~650 ms`);
        tb.env.advance(120);
        assert(!tb.env.host() && !(INSTANCE_KEY in tb.env.sandbox), `${kind.name}: not closed after the confirmation window`);
        assertEqual([tb.env.timers.size, tb.env.activeListeners(), tb.env.rafs.size, tb.writes()], [0, 0, 0, 1], `${kind.name}: [timers, listeners, frames, writes] after closing`);
        assertEqual(tb.env.log.warnings, [], `${kind.name}: warnings`);
      }
    });

    await check(`${a.name}: long press when autoOpen is already off still confirms "Auto Off" and closes, without marking the site customized`, () => {
      // Manual files: a fresh site that was pinned (hasCustomized false). Userscript: a customized site.
      const tb = a.mode === 'manual' ? openStored(a, undefined) : openToolbar(a);
      const customized = tb.inst.getSettings().hasCustomized;
      if (a.mode === 'manual') {
        tap(tb, tb.pin, POINTERS[0]); // on
        tb.env.advance(1600);
      }
      tap(tb, tb.pin, POINTERS[0]); // off
      tb.env.advance(1600);
      assertEqual([tb.inst.getSettings().autoOpen, tb.text()], [false, '1.0x'], '[autoOpen, label] before the long press');
      const writes = tb.writes();
      const p = press(tb, tb.close, 'touch');
      tb.env.advance(660);
      assertEqual(tb.text(), 'Auto Off', 'label');
      const saved = tb.env.saved();
      assertEqual([saved.autoOpen, saved.hasCustomized, tb.writes()], [false, customized, writes + 1], 'saved [autoOpen, hasCustomized], writes');
      p.release();
      p.click();
      tb.env.advance(700);
      assert(!tb.env.host(), 'not closed');
      assertEqual(tb.env.timers.size, 0, 'timers');
    });

    await check(`${a.name}: the long press is dropped by moving > 10 px, leaving the button (mouse), release, cancel, lost capture or a hidden page`, () => {
      for (const how of ['move 15 px', 'mouse leaves', 'release', 'pointercancel', 'lostpointercapture', 'window pointerup', 'page hidden']) {
        const tb = openToolbar(a);
        const p = press(tb, tb.close, how === 'mouse leaves' ? 'mouse' : 'touch', 60, 20);
        tb.env.advance(300);
        const ev = { pointerId: p.id, pointerType: 'touch', clientX: 60, clientY: 20 };
        if (how === 'move 15 px') p.move(75, 20);
        else if (how === 'mouse leaves') tb.fire(tb.close, 'pointerout', Object.assign({}, ev, { pointerType: 'mouse' }));
        else if (how === 'release') p.release();
        else if (how === 'window pointerup') tb.fire(tb.env.windowTarget, 'pointerup', Object.assign({}, ev, { clientX: 300, clientY: 700 }));
        else if (how === 'page hidden') {
          tb.env.document.hidden = true;
          tb.fire(tb.env.document, 'visibilitychange', { bubbles: false });
          tb.env.document.hidden = false;
        } else tb.fire(tb.close, how, ev);
        tb.env.advance(1500);
        assert(tb.env.host(), `${how}: toolbar closed`);
        assertEqual([tb.writes(), tb.inst.getSettings().autoOpen, tb.text()], [0, true, '1.0x'], `${how}: [writes, autoOpen, label]`);
        if (how !== 'release') p.release(); // no click: the toolbar stays open
        assert(tb.env.host(), `${how}: closed on release`);
        tb.inst.destroy();
        assertEqual(tb.env.timers.size, 0, `${how}: timers`);
      }
      // Jitter within 10 px still fires
      const tb = openToolbar(a);
      const p = press(tb, tb.close, 'pen', 60, 20);
      tb.env.advance(300);
      p.move(66, 26);
      tb.env.advance(400);
      assertEqual([tb.inst.getSettings().autoOpen, tb.text()], [false, 'Auto Off'], 'jitter: [autoOpen, label]');
      p.release();
      tb.env.advance(700);
      assert(!tb.env.host(), 'jitter: not closed');
    });

    await check(`${a.name}: tapping close again during the confirmation window closes at once; destroy() mid-press leaves nothing behind`, () => {
      for (const kind of POINTERS) {
        const tb = openToolbar(a);
        const p = press(tb, tb.close, kind.type);
        tb.env.advance(660);
        p.release(); // Safari may send no click after a long press
        tb.env.advance(100);
        assert(tb.env.host(), `${kind.name}: closed too early`);
        tap(tb, tb.close, kind, 60);
        assert(!tb.env.host(), `${kind.name}: the second tap did not close at once`);
        assertEqual([tb.env.timers.size, tb.writes(), tb.env.saved().autoOpen], [0, 1, false], `${kind.name}: [timers, writes, saved autoOpen]`);
      }
      const tb = openToolbar(a);
      const p = press(tb, tb.close, 'touch');
      tb.env.advance(300);
      tb.inst.destroy();
      assertEqual([tb.env.timers.size, tb.env.activeListeners(), tb.writes()], [0, 0, 0], '[timers, listeners, writes] after destroy mid-press');
      tb.env.advance(2000);
      p.release();
      p.click();
      assertEqual([tb.writes(), tb.inst.getSettings().autoOpen], [0, true], '[writes, autoOpen] after a late release');
      assertEqual(tb.env.log.warnings, [], 'warnings');
    });
  }

  // ---- bookmarklet pin -> userscript ----
  for (const a of manualArtifacts) {
    await check(`${a.name} -> ${USERSCRIPT_FILE}: pinning a fresh site unlocks the userscript on the next load (Silent Start); unpinning locks it again`, () => {
      const env = createEnv({ completion: true });
      runIn(env, a.code, a.name);
      click(env, PIN_LABEL);
      const record = env.store.get(STORAGE_KEY);
      const saved = JSON.parse(record);
      assertEqual([saved.autoOpen, saved.hasCustomized], [true, false], 'pinned record [autoOpen, hasCustomized]');
      assert(guardAccepts(record), 'the userscript guard rejects the pinned record');

      const next = createEnv({ stored: record, completion: true });
      runIn(next, userscript, USERSCRIPT_FILE);
      assert(next.host(), 'the userscript did not open on the pinned site');
      const wrap = descendants(next.host().shadow).find((n) => n.classList.contains('wrap'));
      assertEqual(next.instance().launchMode, 'auto', 'launchMode');
      assert(wrap.classList.contains('collapsed') && wrap.classList.contains('dim') && !wrap.classList.contains('is-playing'), 'expected Silent Start: collapsed, dimmed, paused');
      assertEqual([next.log.storageWrites, next.store.get(STORAGE_KEY), next.log.completionCalls], [0, record, 0], '[writes, stored record, completion() calls]');

      click(env, PIN_LABEL); // unpin
      const off = env.store.get(STORAGE_KEY);
      assert(!guardAccepts(off), 'the guard still accepts the unpinned record');
      const third = createEnv({ stored: off });
      runIn(third, userscript, USERSCRIPT_FILE);
      assertEqual([third.log.documentAccess, third.log.listenersAdded, !!third.host()], [0, 0, false], '[document accesses, listeners, toolbar] after unpinning');
    });
  }

  // ---- auto launch start rules ----
  await check(`${USERSCRIPT_FILE}: Silent Start (hasCustomized false) opens collapsed, dimmed and paused, and writes nothing until the user interacts`, () => {
    for (const stored of [pinnedFresh, JSON.stringify(Object.assign(JSON.parse(pinnedFresh), { speed: 2, profile: 'fast' }))]) {
      const tb = openStored({ name: USERSCRIPT_FILE, code: userscript }, stored, (env) => windowPage(env));
      const { env } = tb;
      assert(tb.wrap.classList.contains('collapsed') && tb.wrap.classList.contains('dim'), 'expected collapsed + dim');
      assert(!tb.playing(), 'playing on load');
      const s = tb.inst.getSettings();
      assertEqual([s.hasCustomized, s.autoOpen, s.collapsed, s.speed], [false, true, true, JSON.parse(stored).speed], 'settings [hasCustomized, autoOpen, collapsed, speed]');
      assert(Number.isFinite(s.x) && Number.isFinite(s.y), 'collapsed button has no position');
      for (let i = 0; i < 30; i++) env.frame();
      env.advance(10000);
      tb.fire(env.windowTarget, 'resize', { bubbles: false });
      env.advance(1000);
      env.frame();
      assertEqual([env.sandbox.pageYOffset, env.rafs.size, tb.writes(), env.store.get(STORAGE_KEY)], [0, 0, 0, stored], '[scroll, frames, writes, stored] while idle');
      assert(tb.wrap.classList.contains('dim'), 'undimmed without an interaction');
      // Expanding is the first interaction: the site is now customized, and the toolbar wakes up
      tap(tb, tb.fab, POINTERS[0]);
      assert(!tb.wrap.classList.contains('collapsed') && !tb.wrap.classList.contains('dim'), 'expected expanded + undimmed');
      const saved = env.saved();
      assertEqual([saved.collapsed, saved.hasCustomized, saved.autoOpen, tb.writes()], [false, true, true, 1], 'saved [collapsed, hasCustomized, autoOpen], writes');
      assert(!tb.playing(), 'expanding started playback');
    }
    // Dragging the collapsed button is an interaction too: next time it opens there (last used state)
    const tb = openStored({ name: USERSCRIPT_FILE, code: userscript }, pinnedFresh);
    const p = press(tb, tb.fab, 'touch', 20, 20);
    p.move(80, 0);
    p.release();
    const saved = tb.env.saved();
    assertEqual([saved.collapsed, saved.hasCustomized, typeof saved.x, typeof saved.y], [true, true, 'number', 'number'], 'saved after a drag [collapsed, hasCustomized, x, y]');
  });
  await check(`${USERSCRIPT_FILE}: hasCustomized true opens in the last used state (collapsed / layout / position / speed), always paused`, () => {
    const cases = [
      { collapsed: true, layout: 'vertical', x: 40, y: 50, speed: 2.5, profile: null },
      { collapsed: false, layout: 'vertical', x: 30, y: 70, speed: 0.5, profile: 'slow' },
      { collapsed: false, layout: 'horizontal', x: 12, y: 34, speed: 2, profile: 'fast' }
    ];
    for (const c of cases) {
      const tb = openToolbar({ name: USERSCRIPT_FILE, code: userscript }, c, (env) => windowPage(env));
      const s = tb.inst.getSettings();
      assertEqual([s.collapsed, s.layout, s.x, s.y, s.speed, s.profile, s.hasCustomized], [c.collapsed, c.layout, c.x, c.y, c.speed, c.profile, true], 'loaded settings');
      assertEqual([tb.wrap.classList.contains('collapsed'), tb.wrap.classList.contains('is-vertical')], [c.collapsed, c.layout === 'vertical'], '[collapsed, vertical] classes');
      assert(!tb.wrap.classList.contains('dim'), 'a customized site must not open dimmed');
      assertEqual(tb.text(), c.speed.toFixed(1) + 'x', 'speed label');
      for (let i = 0; i < 20; i++) tb.env.frame();
      assertEqual([tb.playing(), tb.env.sandbox.pageYOffset, tb.env.rafs.size, tb.writes()], [false, 0, 0, 0], '[playing, scroll, frames, writes]');
    }
  });
  for (const a of manualArtifacts) {
    await check(`${a.name}: a manual launch on a pinned, not customized site opens the full toolbar as before (no Silent Start)`, () => {
      const env = createEnv({ stored: pinnedFresh, completion: true });
      runIn(env, a.code, a.name);
      const wrap = descendants(env.host().shadow).find((n) => n.classList.contains('wrap'));
      assert(!wrap.classList.contains('collapsed') && !wrap.classList.contains('dim'), 'manual launch must open expanded and undimmed');
      assertEqual([env.instance().launchMode, env.log.completionCalls, env.log.storageWrites], ['manual', 1, 0], '[launchMode, completion() calls, writes]');
      assertEqual(findButton(env, PIN_LABEL).getAttribute('aria-pressed'), 'true', 'pin aria-pressed');
    });
  }

  for (const a of artifacts) {
    // ---- SPA navigation ----
    await check(`${a.name}: a pathname change (pushState, replaceState, popstate, or unseen by the hooks) pauses, releases the wake lock and keeps the toolbar settings`, async () => {
      const ways = ['pushState', 'replaceState', 'popstate', 'page world, while playing', 'page world, while paused'];
      for (const how of ways) {
        const tb = openToolbar(a, { speed: 2, profile: 'fast', layout: 'vertical', x: 40, y: 60 }, (env) => {
          windowPage(env);
          env.setUrl('/read/chapter-1?lang=en');
        });
        const { env } = tb;
        const wl = fakeWakeLock(env);
        const host = env.host();
        const before = JSON.stringify(tb.inst.getSettings());
        if (how !== 'page world, while paused') {
          tb.inst.toggle();
          for (let i = 0; i < 10; i++) env.frame();
          await flush();
          assert(tb.playing() && env.sandbox.pageYOffset > 0 && wl.requests === 1 && !wl.sentinels[0].released, `${how}: not playing with a wake lock`);
        }
        // The next chapter is in place at the top
        env.document.documentElement.scrollHeight = 9844;
        env.sandbox.pageYOffset = 0;
        const H = env.sandbox.history;
        if (how === 'pushState') H.pushState({ n: 2 }, '', '/read/chapter-2');
        else if (how === 'replaceState') H.replaceState(null, '', '/read/chapter-2?lang=en');
        else if (how === 'popstate') env.popTo('/read/chapter-0');
        else {
          // The page's own pushState in another JS world (userscript isolated world): only the URL changes
          env.setUrl('/read/chapter-2');
          if (how === 'page world, while paused') scrollWindow(env);
          env.frame();
        }
        assert(!tb.playing(), `${how}: still playing`);
        assertEqual(resyncTimers(env), 1, `${how}: navigation not handled (no re-sync scheduled)`);
        if (wl.sentinels.length) assert(wl.sentinels[0].released, `${how}: wake lock not released`);
        env.frame();
        assertEqual([progressOf(env), env.rafs.size], [0, 0], `${how}: [progress, frames] on the new page`);
        env.advance(300);
        env.frame();
        assertEqual([progressOf(env), env.rafs.size], [0, 0], `${how}: [progress, frames] after the re-sync`);
        assertEqual(JSON.stringify(tb.inst.getSettings()), before, `${how}: settings changed`);
        assert(env.host() === host && host.isConnected, `${how}: toolbar replaced or closed`);
        assertEqual([tb.writes(), tb.wrap.classList.contains('is-vertical'), tb.text()], [0, true, '2.0x'], `${how}: [writes, vertical, label]`);
        // Playing again on the new page works normally
        tb.inst.toggle();
        for (let i = 0; i < 60; i++) env.frame();
        assert(tb.playing() && env.sandbox.pageYOffset > 0, `${how}: cannot play on the new page`);
        tb.inst.toggle();
        assertEqual(env.log.warnings, [], `${how}: warnings`);
      }
    });

    await check(`${a.name}: navigation clears "End" and the progress smoothing tail (pushState before or after the DOM swap)`, () => {
      for (const order of ['DOM swap with a scroll event', 'DOM swap 100 ms later, no scroll event']) {
        const tb = openToolbar(a, {}, (env) => windowPage(env, { top: 5000 }));
        const { env } = tb;
        const html = env.document.documentElement;
        tb.inst.toggle();
        runToEnd(tb);
        assertEqual(progressOf(env), 1, `${order}: progress at the end`);
        env.sandbox.history.pushState(null, '', '/chapter-2');
        assertEqual([tb.text(), tb.label.classList.contains('msg')], ['1.0x', false], `${order}: label after navigating`);
        // The new chapter is longer and the page keeps its scroll offset: raw ratio 0.5, no easing down from 1
        if (order === 'DOM swap with a scroll event') {
          html.scrollHeight = 10844;
          scrollWindow(env);
          env.frame();
        } else {
          env.frame(); // still the old DOM
          env.advance(100);
          html.scrollHeight = 10844;
          env.advance(200); // the re-sync
          env.frame();
        }
        assertEqual([progressOf(env), env.rafs.size], [0.5, 0], `${order}: [progress, frames]`);
        // Not at the bottom any more: playing again does not stop at once
        tb.inst.toggle();
        for (let i = 0; i < 60; i++) env.frame();
        assert(tb.playing() && tb.text() === '1.0x', `${order}: stopped right after playing on the new page`);
        tb.inst.toggle();
      }
    });

    await check(`${a.name}: a navigation the history hooks could not see never undoes the next Play`, () => {
      for (const how of ['api toggle', 'Play click (no pointerdown)', 'Play tap']) {
        const tb = openToolbar(a, {}, (env) => windowPage(env));
        const { env } = tb;
        env.setUrl('/elsewhere'); // the page's own pushState in another JS world
        if (how === 'api toggle') tb.inst.toggle();
        else if (how === 'Play tap') tap(tb, findButton(env, 'Play'), POINTERS[0]);
        else click(env, 'Play');
        for (let i = 0; i < 30; i++) env.frame();
        assert(tb.playing() && env.sandbox.pageYOffset > 0, `${how}: playback was undone by a late navigation check`);
        tb.inst.toggle();
      }
    });

    await check(`${a.name}: #hash-only and ?query-only updates never pause or reset`, () => {
      const tb = openToolbar(a, {}, (env) => {
        windowPage(env);
        env.setUrl('/novel/12');
      });
      const { env } = tb;
      const H = env.sandbox.history;
      tb.inst.toggle();
      for (let i = 0; i < 10; i++) env.frame();
      const steps = [
        () => H.pushState(null, '', '#panel-14'),
        () => H.replaceState(null, '', '?page=5'),
        () => H.pushState({}, '', '/novel/12?page=6#p3'),
        () => H.replaceState({ y: 1 }, ''),
        () => H.pushState(null, '', 'https://example.test/novel/12?page=7'),
        () => env.hashTo('#panel-15'),
        () => env.popTo('?page=4')
      ];
      for (const [i, step] of steps.entries()) {
        const y0 = env.sandbox.pageYOffset;
        step();
        for (let f = 0; f < 5; f++) env.frame();
        assert(tb.playing() && env.rafs.size === 1, `step ${i}: playback interrupted`);
        assert(env.sandbox.pageYOffset > y0, `step ${i}: scrolling stopped`);
        assertEqual(resyncTimers(env), 0, `step ${i}: re-sync scheduled`);
      }
      assertEqual(env.sandbox.location.pathname, '/novel/12', 'pathname');
      tb.inst.toggle();
      // While paused, a status message is not cleared by a hash change either
      tap(tb, tb.pin, POINTERS[0]);
      env.hashTo('#panel-16');
      assertEqual(tb.text(), 'Auto Off', 'status after a hash change');
      assertEqual(env.log.warnings, [], 'warnings');
    });

    await check(`${a.name}: a detached custom container is re-detected on interaction / navigation and its listener moves`, () => {
      let boxA = null;
      const tb = openToolbar(a, {}, (env) => {
        windowPage(env, { scrollHeight: 844 });
        boxA = scrollBox(env, 6000, 800); // max 5200
      });
      const { env } = tb;
      scrollElement(env, boxA, 2600);
      env.frame();
      assertEqual(progressOf(env), 0.5, 'container A');
      // The reader swaps its view (no URL change, no window scroll): the next wheel re-binds
      boxA.remove();
      const boxB = scrollBox(env, 4000, 800); // max 3200
      tb.fire(env.windowTarget, 'wheel', { bubbles: false });
      assertEqual([scrollListeners(boxA).length, scrollListeners(boxB).length], [0, 1], 'wheel: [old, new] listeners');
      scrollElement(env, boxB, 1600);
      env.frame();
      assertEqual(progressOf(env), 0.5, 'container B');
      // ...and the next touch
      boxB.remove();
      const boxC = scrollBox(env, 2400, 800); // max 1600
      boxC.scrollTop = 400;
      const touch = { touches: [{ clientX: 10, clientY: 10 }], changedTouches: [{ clientX: 10, clientY: 10 }] };
      tb.fire(env.document.body, 'touchstart', touch);
      tb.fire(env.document.body, 'touchend', { touches: [], changedTouches: touch.changedTouches });
      assertEqual([scrollListeners(boxB).length, scrollListeners(boxC).length], [0, 1], 'touch: [old, new] listeners');
      env.advance(300);
      env.frame();
      assertEqual([progressOf(env), env.rafs.size], [ratio(400, 1600), 0], 'container C [progress, frames]');

      // SPA navigation that swaps the container 100 ms after pushState (React / Vue)
      tb.inst.toggle();
      for (let i = 0; i < 10; i++) env.frame();
      assert(boxC.scrollTop > 400, 'auto-scroll did not move container C');
      env.sandbox.history.pushState(null, '', '/chapter-9');
      assert(!tb.playing(), 'still playing after navigating');
      env.advance(100);
      boxC.remove();
      const boxD = scrollBox(env, 4000, 800); // max 3200
      boxD.scrollTop = 800;
      env.advance(200);
      env.frame();
      assertEqual([scrollListeners(boxC).length, scrollListeners(boxD).length], [0, 1], 'navigation: [old, new] listeners');
      assertEqual([progressOf(env), env.rafs.size], [0.25, 0], 'container D [progress, frames]');
      tb.inst.destroy();
      assertEqual([scrollListeners(boxD).length, env.activeListeners(), env.timers.size, env.rafs.size], [0, 0, 0, 0], '[container listeners, listeners, timers, frames] after destroy');
      assertEqual(env.log.warnings, [], 'warnings');
    });

    // ---- history cleanup / chaining ----
    await check(`${a.name}: destroy() restores history.pushState / replaceState and removes popstate`, () => {
      const env = createEnv({ stored: enabled });
      const H = env.sandbox.history;
      const proto = Object.getPrototypeOf(H);
      runIn(env, a.code, a.name);
      for (const k of ['pushState', 'replaceState']) assert(ownMethod(H, k) && H[k] !== proto[k], `${k} not wrapped`);
      const popstate = () => env.windowTarget._listeners.filter((l) => l.type === 'popstate').length;
      assertEqual(popstate(), 1, 'popstate listeners while open');
      assertEqual(env.windowTarget._listeners.filter((l) => l.type === 'hashchange').length, 0, 'hashchange listeners');
      H.pushState(null, '', '/a'); // also leaves a re-sync timer pending
      env.instance().destroy();
      for (const k of ['pushState', 'replaceState']) assert(!ownMethod(H, k) && H[k] === proto[k], `${k} not restored`);
      assertEqual([popstate(), env.activeListeners(), env.timers.size, env.rafs.size], [0, 0, 0, 0], '[popstate listeners, listeners, timers, frames]');
      H.pushState(null, '', '/b');
      env.popTo('/c');
      assertEqual([env.sandbox.location.pathname, env.timers.size, env.rafs.size], ['/c', 0, 0], '[pathname, timers, frames] after destroy');
      // A page that had its own wrapper (an own property) gets exactly that back
      const env2 = createEnv({ stored: enabled });
      const pageWrap = function (...args) { return proto.pushState.apply(this, args); };
      env2.sandbox.history.pushState = pageWrap;
      runIn(env2, a.code, a.name);
      assert(env2.sandbox.history.pushState !== pageWrap, 'page wrapper not wrapped');
      env2.instance().destroy();
      assert(env2.sandbox.history.pushState === pageWrap, 'page wrapper not restored');
      assert(!ownMethod(env2.sandbox.history, 'replaceState'), 'replaceState left as an own property');
    });

    await check(`${a.name}: a wrapper added on top of ours keeps working; after destroy() ours is a side-effect-free passthrough`, () => {
      const tb = openToolbar(a, {}, (env) => windowPage(env));
      const { env } = tb;
      const H = env.sandbox.history;
      const proto = Object.getPrototypeOf(H);
      const ours = H.pushState;
      let ext = 0;
      const external = function (...args) { ext++; return ours.apply(this, args); };
      H.pushState = external;
      tb.inst.toggle();
      env.frame();
      H.pushState(null, '', '/two');
      assert(!tb.playing() && ext === 1, 'navigation through the outer wrapper not handled');
      // Errors and return values pass straight through
      let thrown = null;
      try { H.pushState(null, '', 'throw'); } catch (err) { thrown = err; }
      assert(thrown && thrown.message === 'pushState blocked (test)', 'the original error must propagate');
      tb.inst.destroy();
      assert(H.pushState === external, 'destroy() clobbered the outer wrapper');
      assert(!ownMethod(H, 'replaceState') && H.replaceState === proto.replaceState, 'replaceState not restored');
      const calls = env.log.historyCalls;
      const ret = H.pushState({ s: 3 }, '', '/three');
      assertEqual([ret, ext, env.log.historyCalls, env.sandbox.location.pathname, H.state], [undefined, 3, calls + 1, '/three', { s: 3 }], '[return, outer calls, original calls, pathname, state]');
      assertEqual([env.timers.size, env.rafs.size, env.activeListeners(), !!env.host()], [0, 0, 0, false], '[timers, frames, listeners, toolbar] after passthrough');
      assertEqual(env.log.warnings, [], 'warnings');
    });

    await check(`${a.name}: destroy() with the status, close-confirm and SPA re-sync timers pending leaves nothing behind`, () => {
      const tb = openToolbar(a, {}, (env) => windowPage(env));
      const { env } = tb;
      tap(tb, tb.pin, POINTERS[0]); // status timer
      env.sandbox.history.pushState(null, '', '/next'); // re-sync timer + progress frame
      const p = press(tb, tb.close, 'touch');
      env.advance(660); // long press fired: close-confirm timer
      assert(env.host() && tb.text() === 'Auto Off', 'long press did not fire');
      assert(env.timers.size >= 3, `expected pending timers, found ${env.timers.size}`);
      tb.inst.destroy();
      assertEqual([env.timers.size, env.rafs.size, env.activeListeners(), !!env.host()], [0, 0, 0, false], '[timers, frames, listeners, toolbar]');
      p.release();
      p.click();
      env.advance(3000);
      env.frame();
      assertEqual([env.timers.size, env.rafs.size, env.log.warnings], [0, 0, []], '[timers, frames, warnings] later');
    });
  }

  for (const a of manualArtifacts) {
    await check(`${a.name}: running it again (toggle close) also restores history`, () => {
      const env = createEnv({ completion: true });
      const H = env.sandbox.history;
      runIn(env, a.code, a.name);
      assert(ownMethod(H, 'pushState'), 'not wrapped');
      runIn(env, a.code, a.name);
      assert(!env.host() && !ownMethod(H, 'pushState') && !ownMethod(H, 'replaceState'), 'history not restored');
      runIn(env, a.code, a.name); // open again: one wrapper, not two
      H.pushState(null, '', '/x');
      assertEqual(env.timers.size >= 1, true, 'navigation not seen after reopening');
      runIn(env, a.code, a.name);
      assert(!ownMethod(H, 'pushState'), 'history not restored after reopening');
    });
  }
  await check(`${USERSCRIPT_FILE}: when it does not open, history and popstate are untouched`, () => {
    for (const stored of [undefined, JSON.stringify({ autoOpen: false, hasCustomized: false })]) {
      const env = createEnv({ stored });
      runIn(env, userscript, USERSCRIPT_FILE);
      assert(!ownMethod(env.sandbox.history, 'pushState') && !ownMethod(env.sandbox.history, 'replaceState'), 'history wrapped');
      assertEqual(env.windowTarget._listeners.length, 0, 'window listeners');
    }
  });

  section(`12. v${RELEASE_VERSION} release readiness`);
  await check(`package.json, package-lock.json and @version are all ${RELEASE_VERSION}`, () => {
    const lock = JSON.parse(read('package-lock.json'));
    const metaVersion = (/^\/\/ @version\s+(\S+)$/m.exec(userscript) || [])[1];
    assertEqual(
      [pkg.version, lock.version, lock.packages && lock.packages[''] && lock.packages[''].version, metaVersion],
      [RELEASE_VERSION, RELEASE_VERSION, RELEASE_VERSION, RELEASE_VERSION],
      '[package.json, package-lock.json, lock packages[""], @version]'
    );
  });
  await check(`auto-update URLs point at ${USERSCRIPT_FILE} on the repository's main branch`, () => {
    const repo = /github\.com\/([^/]+\/[^/.]+)(?:\.git)?$/.exec((pkg.repository && pkg.repository.url) || '');
    assert(repo, `cannot read owner/repo from package.json repository.url ${JSON.stringify(pkg.repository)}`);
    assertEqual(USERSCRIPT_RAW_URL, `https://raw.githubusercontent.com/${repo[1]}/main/${USERSCRIPT_FILE}`, 'raw URL');
    assertEqual(pkg.homepage, `https://github.com/${repo[1]}`, 'package.json homepage');
  });
  for (const a of artifacts) {
    await check(`${a.name}: no network APIs or remote URLs in the code (comments ignored)`, async () => {
      const code = (await minify(a.code, { compress: false, mangle: false, format: { comments: false } })).code;
      const network = /\b(fetch|XMLHttpRequest|WebSocket|EventSource|sendBeacon|importScripts|RTCPeerConnection|Worker|SharedWorker|Image)\b|\.src\b|\bimport\s*\(|\bwindow\.open\b|\.(href|action)\s*=/.exec(code);
      assert(!network, `network-capable code found: ${network && JSON.stringify(code.slice(Math.max(0, network.index - 30), network.index + 30))}`);
      const urls = [...new Set(code.match(/\b(?:https?|wss?):\/\/[^\s'"`)\\]+/g) || [])];
      assertEqual(urls, ['http://www.w3.org/2000/svg'], 'URLs in code (only the SVG namespace is allowed)');
    });
    await check(`${a.name}: settings are stored in localStorage only (no cookies, sessionStorage or IndexedDB)`, async () => {
      const code = (await minify(a.code, { compress: false, mangle: false, format: { comments: false } })).code;
      const other = /\b(cookie|sessionStorage|indexedDB|caches)\b/.exec(code);
      assert(!other, `found ${other && other[0]}`);
      assert(code.includes('localStorage'), 'localStorage not used');
    });
  }
  const readme = read('README.md');
  await check(`README.md documents v${RELEASE_VERSION} and the three install options`, () => {
    const required = [
      `v${RELEASE_VERSION}`,
      ROUTINEHUB_URL,
      `(./${BOOKMARKLET_FILE})`,
      USERSCRIPT_RAW_URL,
      '@updateURL',
      '@downloadURL',
      'Option 1',
      'Option 2',
      'Option 3',
      'localStorage'
    ];
    const missing = required.filter((text) => !readme.includes(text));
    assert(!missing.length, `missing: ${missing.join(', ')}`);
  });
  await check('README.md relative links resolve to files in the repository', () => {
    const links = [...readme.matchAll(/\]\(\.\/([^)#?\s]+)\)/g)].map((m) => m[1]);
    assert(links.length > 0, 'no relative links found');
    for (const file of [SOURCE_FILE, BOOKMARKLET_FILE, USERSCRIPT_FILE, 'LICENSE']) {
      assert(links.includes(file), `README.md does not link ./${file}`);
    }
    const broken = links.filter((file) => !existsSync(join(ROOT, file)));
    assert(!broken.length, `broken links: ${broken.join(', ')}`);
  });

  console.log(`\n${failures ? 'FAILED' : 'OK'}: ${passes} passed, ${failures} failed`);
  process.exit(failures ? 1 : 0);
}

main().catch((err) => {
  console.error(`verify crashed: ${(err && err.stack) || err}`);
  process.exit(1);
});
