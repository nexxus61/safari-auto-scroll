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
//   7. Phase 3 reading progress, run against all three files: mini pill ring + toolbar bar in sync,
//      window and container targets (listener moves on a target switch), non-scrollable / odd values,
//      lazy-load easing (paused and playing), no idle animation frames, destroy() cleanup
//   8. Phase 4, run against all three files: per-site Auto-Open switch ("Auto On" / "Auto Off" status),
//      bookmarklet -> userscript unlock, close tap vs long press, auto-launch Silent Start / last used
//      state, SPA navigation (pathname only, detached containers), history wrapper cleanup and chaining
//   9. v2.1.0, run against all three files: simplified toolbar and settings popover (open / close / auto-close,
//      indicator, positioning), autoNext persistence and v2.0.0 records, next-chapter detection and its safety
//      guards, 5-second countdown toast, single-use Auto-Resume flag (page loads and SPA transitions)
//  10. v2.1.1, run against all three files: collapsed mini pill (Play / Pause and Expand, dragging, edges, dimming),
//      scroll freeze while the UI is pressed, Apple Pencil taps at 2.0x-10.0x (jitter, lagging positions,
//      pointercancel, no double firing), no redundant progress writes
//  11. v2.1.2, Auto-Open without the userscript, run against the Shortcut and bookmarklet files: the presence check
//      (ping and pong on document; same and isolated JavaScript worlds, also when preventDefault() does not reach the
//      other world; no listener left behind), "Requires Userscript" row, setup guide card (unfolding, placement, reliable
//      link taps, USERSCRIPT.md), saved autoOpen kept, Auto-Next unaffected
//  12. v2.1.2 release readiness: versions in sync, auto-update URLs point at the published raw file,
//      no network APIs or remote URLs in the in-page JavaScript, settings stored in localStorage only
//      (sessionStorage: the Auto-Resume flag), README / PRIVACY / TERMS / CHANGELOG document v2.1.2, links resolve
//
// Usage: npm run verify     (Node built-ins + terser only)
//        npm run e2e        the same three files in real Chromium (scripts/e2e.mjs)
//        npm run mutation   checks that these tests notice when the code is broken (scripts/mutation.mjs)

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import { minify } from 'terser';
import { buildArtifacts, ROOT, SOURCE_FILE, BOOKMARKLET_FILE, USERSCRIPT_FILE } from './build.mjs';

const STORAGE_KEY = 'mwAutoScroll.v1';
const INSTANCE_KEY = '__mwAutoScrollInstance__';
const HOST_TAG = 'mw-autoscroll-host';
const BOOKMARKLET_PREFIX = 'javascript:';
const RESUME_KEY = 'mwAutoScroll.resume';
const PING_EVENT = 'safari-auto-scroll:ping';
const PONG_EVENT = 'safari-auto-scroll:pong';
const RELEASE_VERSION = '2.1.2';
const USERSCRIPT_RAW_URL = 'https://raw.githubusercontent.com/nexxus61/safari-auto-scroll/main/auto-scroll.user.js';
const GUIDE_FILE = 'USERSCRIPT.md';
const GUIDE_URL = 'https://github.com/nexxus61/safari-auto-scroll/blob/main/USERSCRIPT.md';
const ROUTINEHUB_URL = 'https://routinehub.co/shortcut/27329/';

// --sections=3,7,18 runs only these sections, for a quick look while working on one of them (and for mutation.mjs)
const only = (process.argv.find((arg) => arg.startsWith('--sections=')) || '').slice('--sections='.length).split(',').filter(Boolean);

let failures = 0;
let passes = 0;
let skipping = false;

async function check(name, fn) {
  if (skipping) return;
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
  skipping = only.length > 0 && !only.includes(title.split('.')[0]);
  if (!skipping) console.log(`\n${title}`);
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
    this._passive = false; // Set while a passive listener runs: it cannot prevent anything
  }
  preventDefault() { if (this.cancelable && !this._passive) this.defaultPrevented = true; }
  stopPropagation() { this._stopped = true; }
  composedPath() { return []; }
}

// An Event or CustomEvent that a script creates itself: not cancelable unless it says so, like in a browser
class FakeScriptEvent extends FakeEvent {
  constructor(type, init) {
    super(type, init);
    this.cancelable = !!(init && init.cancelable);
  }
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
    const flag = (name) => !!(opts && typeof opts === 'object' && opts[name]);
    this._listeners.push({ type, fn, capture, passive: flag('passive'), once: flag('once') });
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
    for (const l of this._listeners.slice()) {
      if (l.type !== evt.type || !this._listeners.includes(l)) continue;
      if (l.once) this.removeEventListener(l.type, l.fn, l.capture);
      evt._passive = l.passive;
      l.fn.call(this, evt);
    }
    evt._passive = false;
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
  get disabled() { return this.attributes.has('disabled'); }
  setAttribute(k, v) {
    this.attributes.set(k, String(v));
    if (k === 'class') this.className = v; // like the DOM: the class attribute and classList are the same
  }
  getAttribute(k) { return this.attributes.has(k) ? this.attributes.get(k) : null; }
  removeAttribute(k) { this.attributes.delete(k); }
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
  // `_rect` fixes one node's box; env.layout(node) can compute boxes from the start (see pillAt)
  getBoundingClientRect() { return this._rect || (this._env.layout && this._env.layout(this)) || { left: 0, top: 0, right: 120, bottom: 44, width: 120, height: 44, x: 0, y: 0 }; }
  // Supports tag (`button`) and class (`.speed`) selectors, and lists of them; anything else matches nothing
  closest(sel) {
    const any = sel.split(',').map((part) => /^(?:([a-z][a-z0-9-]*)|\.([\w-]+))$/.exec(part.trim())).filter(Boolean);
    for (let n = this; n instanceof FakeElement && !(n instanceof FakeShadowRoot); n = n.parentNode) {
      if (any.some((m) => (m[1] ? n.localName === m[1] : n.classList.contains(m[2])))) return n;
    }
    return null;
  }
  querySelectorAll(sel) { return selectTags(this, sel); }
  // element.click(): a disabled button does nothing; an <a> follows its href unless a handler prevents it.
  // `_action` stands in for the page's own click handler (e.g. a router calling history.pushState)
  click() {
    if (this.disabled) return;
    this._env.log.clicks.push(this);
    const evt = dispatch(this._env, this, 'click');
    if (this._action) this._action();
    else if (this.localName === 'a' && !evt.defaultPrevented) this._env.navigate('click', this.getAttribute('href'));
  }
  setPointerCapture(id) { this._env.log.captures.push(['set', id, this]); }
  releasePointerCapture(id) { this._env.log.captures.push(['release', id, this]); }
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
  querySelectorAll(sel) { return selectTags(this.documentElement, sel); }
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

// '*' or a list of tag names ("a, button"), in document order. Shadow roots are not searched, like in a browser.
function selectTags(node, sel) {
  if (sel === '*') return descendants(node);
  const tags = sel.split(',').map((t) => t.trim());
  assert(tags.every((t) => /^[a-z][a-z0-9-]*$/.test(t)), `fake DOM only supports tag selectors, got ${sel}`);
  return descendants(node).filter((n) => tags.includes(n.localName));
}

const EPOCH = 1.7e12; // Date.now() of virtual time 0

// storage: 'ok' | 'absent' | 'getItemThrows' | 'accessThrows' (localStorage and sessionStorage alike)
// session / clock: the sessionStorage map and virtual time to continue with (the next page in the same tab)
// userscript: the userscript is installed and in standby on this page. Only its presence signal is simulated here;
// section 18 runs the real one.
function createEnv({ stored, storage = 'ok', completion = false, failCreateElement = false, session = new Map(), clock = 1000, url = '/', userscript = false } = {}) {
  const env = {
    failCreateElement,
    store: new Map(),
    session,
    timers: new Map(),
    rafs: new Map(), // Pending requestAnimationFrame callbacks; env.frame() runs them
    log: null
  };
  env.log = { documentAccess: 0, listenersAdded: 0, mutations: 0, created: 0, shadowRoots: 0, dispatched: [], warnings: [], completionCalls: 0, storageWrites: 0, historyCalls: 0, sessionAccess: 0, clicks: [], navigations: [], captures: [] };
  env.document = new FakeDocument(env);
  env.log.mutations = 0; // <html><body> setup is not a mutation by the script under test
  if (stored !== undefined) env.store.set(STORAGE_KEY, stored);

  const windowTarget = new FakeEventTarget(env);
  if (userscript) env.document.addEventListener(PING_EVENT, (e) => { e.preventDefault(); env.document.dispatchEvent(new FakeScriptEvent(PONG_EVENT)); });
  env.log.listenersAdded = 0;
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
  const sessionStorage = {
    getItem: (k) => {
      if (storage === 'getItemThrows') throw new Error('SecurityError (test)');
      return session.has(k) ? session.get(k) : null;
    },
    setItem: (k, v) => {
      if (storage === 'getItemThrows') throw new Error('SecurityError (test)');
      session.set(k, String(v));
    },
    removeItem: (k) => session.delete(k)
  };
  let nextTimer = 1;
  const location = {
    pathname: '/', search: '', hash: '', hostname: 'example.test',
    get href() { return `https://example.test${this.pathname}${this.search}${this.hash}`; },
    assign: (to) => env.navigate('assign', to)
  };
  // Full-page navigations are only recorded (absolute URL); a test opens the next page itself (see nextPage)
  env.navigate = (how, to) => {
    env.log.navigations.push({ how, url: new URL(String(to), location.href).href, flag: session.get(RESUME_KEY) });
  };
  env.clock = () => clock;
  env.dateNow = () => EPOCH + clock;
  // Like history.pushState(): a relative or absolute URL, resolved against the current one; null keeps it
  env.setUrl = (url) => {
    if (url === undefined || url === null) return;
    const u = new URL(String(url), location.href);
    Object.assign(location, { pathname: u.pathname, search: u.search, hash: u.hash });
  };
  env.setUrl(url);

  const sandbox = {
    innerWidth: 390,
    innerHeight: 844,
    pageYOffset: 0,
    navigator: {},
    location,
    history: new FakeHistory(env),
    performance: { now: () => (clock += 1) },
    console: { warn: (...a) => env.log.warnings.push(a.map(String).join(' ')), log() {}, error() {} },
    Event: FakeScriptEvent,
    CustomEvent: FakeScriptEvent,
    URL,
    Date: { now: () => EPOCH + clock },
    // A node's `_cs` overrides the defaults (e.g. overflowY: 'auto' for a scrollable container)
    getComputedStyle: (n) => Object.assign({ touchAction: 'auto', overflowY: 'visible', display: 'block', visibility: 'visible', pointerEvents: 'auto' }, n && n._cs),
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
    removeEventListener: (...a) => windowTarget.removeEventListener(...a),
    dispatchEvent: (evt) => windowTarget.dispatchEvent(evt)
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
  Object.defineProperty(sandbox, 'sessionStorage', {
    enumerable: true,
    get() {
      env.log.sessionAccess++;
      if (storage === 'accessThrows') throw new Error('SecurityError (test)');
      return storage === 'absent' ? undefined : sessionStorage;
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

  // Another JavaScript world on the same page (a userscript or Shortcut in isolation): its own globals, the same DOM,
  // window events and storage.
  // `strict`: the worst case to expect from Safari. The world wraps `window` and all event objects for itself, so what it
  // hears and sends on `window` stays inside, and preventDefault() in one world leaves defaultPrevented false in the
  // other. Only the DOM is shared: an event dispatched on `document` still reaches the listeners of every world.
  const otherWindows = [];
  env.otherWorld = ({ strict = false } = {}) => {
    const world = {};
    for (const [k, d] of Object.entries(Object.getOwnPropertyDescriptors(sandbox))) {
      if (!['window', 'self', INSTANCE_KEY, strict && 'document'].includes(k)) Object.defineProperty(world, k, d);
    }
    world.window = world;
    world.self = world;
    if (strict) {
      const ownWindow = new FakeEventTarget(env);
      otherWindows.push(ownWindow);
      for (const k of ['addEventListener', 'removeEventListener', 'dispatchEvent']) world[k] = (...a) => ownWindow[k](...a);
      // The same event, as another world sees it: what is done to this object does not change the original
      const wrapper = (evt) => Object.create(evt, {
        defaultPrevented: { value: false, writable: true },
        preventDefault: { value() { if (this.cancelable && !this._passive) this.defaultPrevented = true; } }
      });
      const wrapped = new Map(); // The world's listener -> the one that is really attached
      const listener = (fn) => {
        if (!wrapped.has(fn)) wrapped.set(fn, (evt) => fn.call(ownDocument, wrapper(evt)));
        return wrapped.get(fn);
      };
      const own = {
        addEventListener: (type, fn, opts) => env.document.addEventListener(type, listener(fn), opts),
        removeEventListener: (type, fn, opts) => env.document.removeEventListener(type, listener(fn), opts),
        dispatchEvent: (evt) => { env.document.dispatchEvent(wrapper(evt)); return !evt.defaultPrevented; }
      };
      const ownDocument = new Proxy(env.document, {
        get: (doc, k) => {
          if (Object.hasOwn(own, k)) return own[k];
          const v = Reflect.get(doc, k);
          return typeof v === 'function' ? v.bind(doc) : v;
        }
      });
      Object.defineProperty(world, 'document', { enumerable: true, get() { env.log.documentAccess++; return ownDocument; } });
    }
    const context = vm.createContext(world);
    return { sandbox: world, run: (code, filename) => vm.runInContext(code, context, { filename }) };
  };

  // Total listeners currently attached anywhere (window, document, toolbar nodes), except the userscript's presence
  // signal: that one belongs to the page, not to a toolbar, and stays on purpose
  env.activeListeners = () => {
    let n = windowTarget._listeners.length + env.document._listeners.length - env.presenceListeners();
    for (const w of otherWindows) n += w._listeners.length;
    for (const node of allNodes(env)) n += node._listeners.length;
    return n;
  };
  env.presenceListeners = () => env.document._listeners.filter((l) => l.type === PING_EVENT).length;
  // The toolbar's own listener for the answer: attached only while it asks
  env.pongListeners = () => [env.document, windowTarget, ...otherWindows].reduce((n, t) => n + t._listeners.filter((l) => l.type === PONG_EVENT).length, 0);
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

function shadowRootOf(node) {
  for (let n = node; n; n = n.parentNode) if (n instanceof FakeShadowRoot) return n;
  return null;
}

// Dispatches a pointer-style event like a browser: capture phase from window down, the target,
// then the bubble phase, honouring stopPropagation() (the toolbar stops pointerdown/up from bubbling).
// Outside the toolbar's closed shadow root, listeners see its host as the target (retargeting).
function dispatch(env, node, type, init) {
  const evt = new FakeEvent(type);
  Object.assign(evt, { bubbles: true, pointerId: 1, pointerType: 'touch', button: 0, clientX: 0, clientY: 0 }, init);
  const path = eventPath(env, node);
  const shadow = shadowRootOf(node);
  const run = (t, phase) => {
    const inside = !shadow || shadowRootOf(t) === shadow;
    evt.target = inside ? node : shadow.host;
    evt.composedPath = () => (inside ? path.slice() : path.slice(path.indexOf(shadow.host)));
    evt.currentTarget = t;
    for (const l of t._listeners.slice()) {
      if (l.type !== type || !t._listeners.includes(l)) continue;
      if ((phase === 'capture' && !l.capture) || (phase === 'bubble' && l.capture)) continue;
      if (l.once) t.removeEventListener(l.type, l.fn, l.capture);
      evt._passive = l.passive;
      l.fn.call(t, evt);
      evt._passive = false;
    }
  };
  for (let i = path.length - 1; i > 0 && !evt._stopped; i--) run(path[i], 'capture');
  if (!evt._stopped) run(path[0], 'target');
  for (let i = 1; evt.bubbles && i < path.length && !evt._stopped; i++) run(path[i], 'bubble');
  return evt;
}

// Opens the toolbar from `artifact` with the given saved settings (autoOpen so the userscript opens too).
// `setup(env)` runs before the script, e.g. to give the page a scroll height.
function openToolbar(artifact, settings, setup, envOptions) {
  const stored = JSON.stringify(Object.assign({
    v: 2, speed: 1, profile: 'normal', x: 100, y: 300, collapsed: false, layout: 'horizontal', autoOpen: true, hasCustomized: true
  }, settings));
  return openStored(artifact, stored, setup, envOptions);
}

const GUIDE_HEIGHT = 103; // The setup guide card, as Chromium lays it out (see scripts/e2e.mjs)

// Same, with the raw stored record (undefined = a site never seen before). The userscript is installed, so Auto-Open
// works in all three files; `envOptions.userscript: false` opens the toolbar without it (section 18).
function openStored(artifact, stored, setup, envOptions) {
  const env = createEnv(Object.assign({ stored, userscript: artifact.mode === 'manual' }, envOptions));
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
  // Nothing is animated here: the setup guide is folded flat, or as tall as its card
  const [guide, guideCard] = [byClass('guide'), byClass('guide-card')];
  guideCard._rect = { left: 0, top: 0, right: 252, bottom: GUIDE_HEIGHT, width: 252, height: GUIDE_HEIGHT, x: 0, y: 0 };
  guide.getBoundingClientRect = () => guide._rect || Object.assign({}, guideCard._rect, guide.classList.contains('on') ? {} : { bottom: 0, height: 0 });
  return {
    env,
    inst,
    plus: findButton(env, 'Increase speed'),
    minus: findButton(env, 'Decrease speed'),
    label: byClass('speed'),
    grip: byClass('grip'),
    bar: byClass('bar'),
    wrap: byClass('wrap'),
    more: findButton(env, 'More settings'),
    pop: byClass('pop'),
    autoOpen: findButton(env, 'Auto-Open'),
    openHint: () => byClass('opt-hint').textContent, // Auto-Open is the first row
    guide,
    guideCard,
    guideOpen: () => guide.classList.contains('on'),
    guideLink: byClass('guide-link'),
    gotIt: byClass('got'),
    autoNext: findButton(env, 'Auto-Next'),
    vertical: findButton(env, 'Vertical Layout'),
    toast: byClass('toast'),
    now: findButton(env, 'Now, go to the next chapter'),
    cancel: findButton(env, 'Cancel'),
    close: findButton(env, 'Close'),
    mini: byClass('mini'),
    miniPlay: byClass('mini-play'),
    miniExpand: byClass('mini-expand'),
    popOpen: () => byClass('pop').classList.contains('on'),
    // The countdown text while the toast is up, otherwise null
    countdown: () => (byClass('toast').classList.contains('on') ? byClass('toast-text').textContent : null),
    text: () => byClass('speed').textContent,
    playing: () => byClass('wrap').classList.contains('is-playing'),
    collapsed: () => byClass('wrap').classList.contains('collapsed'),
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

// Reads the progress shown on screen from the DOM: the toolbar bar (--p) or, while collapsed, the mini pill's ring
// (stroke-dashoffset). Only the visible one is written, so it must be up to date right after a switch.
function progressOf(env) {
  const host = env.host();
  assert(host && host.shadow, 'toolbar not found');
  const nodes = descendants(host.shadow);
  const byClass = (c) => nodes.find((n) => n.classList.contains(c));
  assert(byClass('prog') && byClass('ra'), 'progress bar / ring not found');
  if (byClass('wrap').classList.contains('collapsed')) {
    const arc = byClass('ra');
    const offset = arc.style.getPropertyValue('stroke-dashoffset');
    const length = parseFloat(arc.getAttribute('stroke-dasharray'));
    assert(/^\d+\.\d\dpx$/.test(offset), `bad stroke-dashoffset ${JSON.stringify(offset)}`);
    assert(length > 0 && isFinite(length), `bad stroke-dasharray ${arc.getAttribute('stroke-dasharray')}`);
    return 1 - parseFloat(offset) / length;
  }
  const p = byClass('prog').style.getPropertyValue('--p');
  assert(/^(0|1|0\.\d{1,3})$/.test(p), `bad --p value ${JSON.stringify(p)}`);
  return parseFloat(p);
}

// The ring moves in half-pixel steps: right to a quarter pixel (its circumference is about 138 px)
function assertRing(env, expected, what) {
  const p = progressOf(env);
  assert(Math.abs(p - expected) <= 0.25 / 138 + 0.0001, `${what}: expected about ${expected}, got ${p}`);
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

// The toolbar stylesheet as a list of rules in source order: { media, selectors, decls }. Works for the source and for
// the minified CSS of the bookmarklet. `media` is the condition of the @media block around a rule, or null.
function parseCss(text) {
  const css = text.replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = [];
  const tidy = (v) => v.trim().replace(/\s+/g, ' ');
  (function block(from, to, media) {
    let i = from;
    while (i < to) {
      const open = css.indexOf('{', i);
      if (open === -1 || open >= to) break;
      let close = open + 1;
      for (let depth = 1; depth > 0; close++) {
        assert(close < to, 'unbalanced braces in the stylesheet');
        if (css[close] === '{') depth++;
        if (css[close] === '}') depth--;
      }
      const head = tidy(css.slice(i, open));
      if (head.startsWith('@media')) block(open + 1, close - 1, tidy(head.slice(6)));
      else rules.push({ media, selectors: head.split(',').map(tidy), decls: tidy(css.slice(open + 1, close - 1)) });
      i = close;
    }
  })(0, css.length, null);
  return rules;
}

// Rules outside of @media blocks: selector -> declarations (whitespace collapsed)
function cssRules(source) {
  const rules = new Map();
  for (const r of parseCss(/const CSS = `([^`]*)`;/.exec(source)[1])) {
    if (r.media) continue;
    const sel = r.selectors.join(', ');
    rules.set(sel, (rules.get(sel) || '') + ' ' + r.decls + ';');
  }
  return rules;
}

// Does `sel` match `node`? Supports tags, classes, *, :not(.x) and the descendant, > and + combinators.
// Anything else (:active, ::after, :host...) never matches: that is a state or a box the fake DOM does not have.
const selectors = new Map(); // Parsed once: selector -> [combinator or { tag, classes, not }] (null = unsupported)
function parseSelector(sel) {
  if (!selectors.has(sel)) {
    const parts = sel.replace(/\s*([>+])\s*/g, ' $1 ').split(' ').map((part) => {
      if (part === '>' || part === '+') return part;
      const m = /^(\*|[a-z][a-z0-9-]*)?((?:\.[\w-]+|:not\(\.[\w-]+\))*)$/.exec(part);
      return m && {
        tag: m[1] === '*' ? undefined : m[1],
        not: [...m[2].matchAll(/:not\(\.([\w-]+)\)/g)].map((c) => c[1]),
        classes: [...m[2].replace(/:not\([^)]*\)/g, '').matchAll(/\.([\w-]+)/g)].map((c) => c[1])
      };
    });
    selectors.set(sel, parts.includes(null) ? null : parts);
  }
  return selectors.get(sel);
}
function matchesSelector(node, sel) {
  const parts = parseSelector(sel);
  if (!parts) return false;
  const walk = (n, i) => {
    if (!(n instanceof FakeElement) || n instanceof FakeShadowRoot) return false;
    const { tag, classes, not } = parts[i];
    if ((tag && tag !== n.localName) || !classes.every((c) => n.classList.contains(c)) || not.some((c) => n.classList.contains(c))) return false;
    if (i === 0) return true;
    if (parts[i - 1] === '>') return walk(n.parentNode, i - 2);
    if (parts[i - 1] === '+') return walk(n.parentNode.childNodes[n.parentNode.childNodes.indexOf(n) - 1], i - 2);
    for (let up = n.parentNode; up; up = up.parentNode) if (walk(up, i - 1)) return true;
    return false;
  };
  return walk(node, parts.length - 1);
}

// The declarations that apply to `node` on a screen of [width, height] px: media queries, specificity, source order.
// No inheritance, and shorthands stay as written, except that `flex` also sets flex-shrink.
function styleOf(rules, node, [width, height]) {
  const won = new Map();
  rules.forEach((r, order) => {
    if (r.media) {
      const all = r.media.split(' and ').every((c) => {
        const m = /^\(max-(width|height): ?([\d.]+)px\)$/.exec(c);
        assert(m, `unsupported media query ${r.media}`);
        return (m[1] === 'width' ? width : height) <= parseFloat(m[2]);
      });
      if (!all) return;
    }
    const weights = r.selectors.filter((sel) => matchesSelector(node, sel))
      .map((sel) => (sel.match(/\./g) || []).length * 1000 + (sel.match(/(^|[ >+])[a-z]/g) || []).length);
    if (!weights.length) return;
    const weight = Math.max(...weights) * 1e6 + order;
    const set = (prop, value) => { if (!won.has(prop) || won.get(prop).weight <= weight) won.set(prop, { value, weight }); };
    for (const d of r.decls.split(';').filter((x) => x.trim())) {
      const at = d.indexOf(':');
      const [prop, value] = [d.slice(0, at).trim(), d.slice(at + 1).trim()];
      set(prop, value);
      if (prop === 'flex') set('flex-shrink', value === 'none' ? '0' : value.split(' ')[1] || '1');
    }
  });
  return Object.fromEntries([...won].sort(([x], [y]) => (x < y ? -1 : 1)).map(([prop, { value }]) => [prop, value]));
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
    version: RELEASE_VERSION,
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
  await check(`IS_USERSCRIPT is true in ${USERSCRIPT_FILE} only, and its presence signal comes before every early return`, () => {
    const flags = (code) => code.match(/const IS_USERSCRIPT = \w+;/g);
    assertEqual([flags(source), flags(userscript)], [['const IS_USERSCRIPT = false;'], ['const IS_USERSCRIPT = true;']], '[source, userscript]');
    assert(source.includes(`const PING_EVENT = '${PING_EVENT}';`) && source.includes(`const PONG_EVENT = '${PONG_EVENT}';`), 'PING_EVENT or PONG_EVENT changed');
    const signal = userscript.indexOf(`document.addEventListener("${PING_EVENT}", (e) => {\n      e.preventDefault();\n      document.dispatchEvent(new Event("${PONG_EVENT}"));\n    });`);
    assert(signal !== -1, 'presence signal not found');
    assert(signal < userscript.search(/\breturn;/) && signal < userscript.indexOf('window.localStorage'), 'the signal must be registered first');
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
        assertEqual(keys, ['autoNext', 'autoOpen', 'collapsed', 'hasCustomized', 'layout', 'profile', 'speed', 'v', 'x', 'y'], 'saved fields');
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
  // The userscript in standby: one listener on document that only answers its own event. Nothing else at all.
  // `document` is used for that listener, and to send a pong for each of the `pings` it got.
  const assertStandby = (env, { pings = 0 } = {}) => {
    assertEqual([env.log.documentAccess, env.log.created, env.log.mutations, env.log.shadowRoots], [1 + pings, 0, 0, 0], '[document accesses, elements created, DOM mutations, shadow roots]');
    assertEqual([env.log.listenersAdded, env.presenceListeners(), env.activeListeners()], [1, 1, 0], '[listeners added, presence signal, other listeners]');
    assertEqual([env.timers.size, env.rafs.size, env.log.dispatched], [0, 0, Array(pings).fill([PING_EVENT, PONG_EVENT]).flat()], '[timers, animation frames, dispatched events]');
    const { documentElement: html, body } = env.document;
    assertEqual([html, body].map((n) => [n.attributes.size, n.style._props.size, n.style.cssText, n.className]), [[0, 0, '', ''], [0, 0, '', '']], '<html> and <body> [attributes, inline styles, cssText, classes]');
    assert(!(INSTANCE_KEY in env.sandbox), 'instance created');
  };
  for (const [name, opts] of offCases) {
    await check(`exits with zero DOM mutations, elements and styles, leaving only its presence signal on document, when: ${name}`, () => {
      const env = createEnv({ ...opts, completion: true });
      const globals = Object.keys(env.sandbox).sort();
      runIn(env, userscript, USERSCRIPT_FILE);
      assertStandby(env);
      assertEqual(Object.keys(env.sandbox).sort(), globals, 'globals on window');
      assertEqual(env.log.completionCalls, 0, 'completion() calls');
      assertEqual(env.log.warnings, [], 'warnings');
      assertEqual([env.store.get(STORAGE_KEY), env.log.storageWrites, env.log.sessionAccess], [opts.stored, 0, 0], '[stored record, writes, sessionStorage accesses]');
    });
  }
  await check('in standby it answers every ping before dispatchEvent() returns, by cancelling it and with one pong, and changes nothing', () => {
    for (const stored of [undefined, JSON.stringify({ autoOpen: false, hasCustomized: true })]) {
      const env = createEnv({ stored });
      let ping = null;
      const got = [];
      const hear = (e) => got.push([e.type, e.cancelable, e.detail === undefined, ping.defaultPrevented]);
      env.document.addEventListener(PONG_EVENT, hear);
      env.resetLog();
      runIn(env, userscript, USERSCRIPT_FILE);
      const pings = 5;
      for (let i = 0; i < pings; i++) {
        got.length = 0;
        ping = new FakeScriptEvent(PING_EVENT, { cancelable: true });
        env.document.dispatchEvent(ping);
        assertEqual([ping.defaultPrevented, got], [true, [[PONG_EVENT, false, true, true]]], `ping ${i + 1}: [cancelled, pongs [type, cancelable, no data, ping already cancelled]]`);
      }
      env.document.removeEventListener(PONG_EVENT, hear);
      assertStandby(env, { pings });
      assertEqual([env.store.get(STORAGE_KEY), env.log.storageWrites, env.log.sessionAccess, env.log.warnings], [stored, 0, 0, []], '[stored record, writes, sessionStorage accesses, warnings]');
      // Nothing else is answered: not on window, and no pong
      env.windowTarget.dispatchEvent(new FakeScriptEvent(PING_EVENT, { cancelable: true }));
      env.document.dispatchEvent(new FakeScriptEvent(PONG_EVENT));
      assertEqual(env.log.dispatched.slice(2 * pings), [PING_EVENT, PONG_EVENT], 'events after a ping on window and a stray pong');
    }
  });
  await check('leaves an existing instance alone (no toggle, no DOM access)', () => {
    const env = createEnv({ stored: enabled, completion: true });
    let destroyed = 0;
    env.sandbox[INSTANCE_KEY] = { destroy: () => { destroyed++; }, toggle() {} };
    runIn(env, userscript, USERSCRIPT_FILE);
    assertEqual(destroyed, 0, 'destroy() calls');
    assertEqual(env.log.documentAccess, 1, 'document accesses (its presence signal)');
    assertEqual([env.log.listenersAdded, env.presenceListeners()], [1, 1], '[listeners added, presence signal]');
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
    assertEqual([env.log.listenersAdded, env.presenceListeners()], [1, 1], '[listeners added, presence signal]');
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
      // Same saved settings, so the userscript opens too; it also counts as installed for the other two files
      const env = createEnv({ stored: enabled, userscript: a.mode === 'manual' });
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
    has('svg, svg *', 'pointer-events: none');
    has('.mini .mini-play', 'position: relative');
    has('.wrap.collapsed .prog', 'display: none');
    for (const [sel, decls] of rules) {
      if (/\.(prog|pf|ph|pv|ring|rt|ra)\b/.test(sel) && /position:/.test(decls)) {
        assert(/position: absolute/.test(decls), `"${sel}" must stay position: absolute`);
      }
    }
    // The in-flow toolbar is unchanged: the bar's controls, then the collapsed mini pill. The progress
    // elements are the only additions, and they are all absolutely positioned overlays.
    const env = createEnv({ stored: enabled, userscript: true });
    runIn(env, source, SOURCE_FILE);
    const wrap = descendants(env.host().shadow).find((n) => n.classList.contains('wrap'));
    const classes = (n) => n.childNodes.map((c) => c.className);
    assertEqual(classes(wrap), ['bar', 'prog', 'mini'], 'toolbar children');
    // v2.1.0: one More button ('on': this site has autoOpen) replaces the pin and layout buttons
    assertEqual(classes(wrap.childNodes[0]), ['grip', 'play', 'sep', 'seg', 'sep', 'step', 'speed', 'step', 'sep', 'more on', 'collapse', 'close'], 'bar children');
    assertEqual(classes(wrap.parentNode).filter((c) => c).map((c) => c.split(' ')[0]), ['wrap', 'pop', 'toast'], 'popover and toast are siblings of the toolbar');
    assertEqual(classes(wrap.childNodes[1]), ['pf ph', 'pf pv'], 'progress bar children');
    assertEqual(classes(wrap.childNodes[2].childNodes[0]), ['i-play', 'i-pause', 'ring'], 'mini pill Play button children');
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
      assertRing(env, 0.5, 'progress after collapsing');
      scrollWindow(env, 1000);
      env.frame();
      assertRing(env, 0.2, 'progress while collapsed');
      click(env, 'Expand controls');
      assertEqual(progressOf(env), 0.2, 'progress right after expanding, before the next frame');
      env.frame();
      assert(!tb.wrap.classList.contains('collapsed'), 'not expanded');
      assertEqual(progressOf(env), 0.2, 'progress after expanding');
      click(env, 'Vertical Layout');
      env.frame();
      assert(tb.wrap.classList.contains('is-vertical'), 'not vertical');
      assertEqual(progressOf(env), 0.2, 'progress after switching to vertical');
      scrollWindow(env, 4000);
      env.frame();
      assertEqual(progressOf(env), 0.8, 'progress in the vertical layout');
      click(env, 'Vertical Layout');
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
      click(env, 'Expand controls');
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

  section('11. Runtime: Phase 4 Auto-Open switch, close long press, auto-launch start, SPA navigation');
  const AUTO_OPEN = 'Auto-Open';
  const statusTimers = (env) => [...env.timers.values()].filter((t) => t.ms === 1500).length;
  const resyncTimers = (env) => [...env.timers.values()].filter((t) => t.ms === 250).length;
  const ownMethod = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  const guardAccepts = (raw) => {
    const s = JSON.parse(raw);
    return !!s && typeof s === 'object' && s.autoOpen === true && typeof s.hasCustomized === 'boolean';
  };
  // A site with Auto-Open on that the user never customized, as the switch writes it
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
  await check('"Auto On" / "Auto Off" / "Next On" / "Next Off" keep the speed label box: nowrap, smaller text with a pinned line-height, after the vertical rule', () => {
    const rules = cssRules(source);
    const has = (sel, decl) => assert((rules.get(sel) || '').includes(decl), `CSS rule "${sel}" must contain "${decl}"`);
    has('.speed', 'white-space: nowrap');
    has('.speed', 'min-width: 56px');
    has('.wrap .speed.msg', 'font-size: 12px');
    has('.wrap .speed.msg', 'line-height: 14px');
    has('.wrap.is-vertical .speed', 'font-size: 14px');
    const css = /const CSS = `([^`]*)`;/.exec(source)[1];
    // Same specificity (0,3,0): the .msg rule wins in the vertical layout only because it comes later
    assert(css.indexOf('.wrap .speed.msg') > css.indexOf('.wrap.is-vertical .speed {'), '.wrap .speed.msg must follow .wrap.is-vertical .speed');
    // Rough width of "Auto Off" in 12px semibold (SF Pro advance widths, em): must fit the 56px label
    const em = { A: 0.66, N: 0.74, e: 0.57, x: 0.55, u: 0.58, t: 0.36, o: 0.6, ' ': 0.27, O: 0.76, f: 0.33, n: 0.58 };
    for (const msg of ['Auto On', 'Auto Off', 'Next On', 'Next Off']) {
      const w = [...msg].reduce((sum, c) => sum + em[c], 0) * 12;
      assert(w < 50, `"${msg}" is about ${w.toFixed(1)}px wide, too close to the 56px speed label`);
    }
  });

  for (const a of artifacts) {
    // ---- Auto-Open switch ----
    await check(`${a.name}: the Auto-Open switch toggles autoOpen (finger, mouse, Apple Pencil, no double firing) with aria-checked and "Auto On" / "Auto Off" for ~1.5 s`, () => {
      for (const kind of POINTERS) {
        // Manual files: a site never seen before. Userscript: a customized site with Auto-Open on.
        const fresh = a.mode === 'manual';
        const tb = fresh ? openStored(a, undefined) : openToolbar(a);
        const start = tb.inst.getSettings();
        const customized = start.hasCustomized;
        assertEqual([start.autoOpen, customized], fresh ? [false, false] : [true, true], `${kind.name}: start [autoOpen, hasCustomized]`);
        let on = start.autoOpen;
        for (let n = 1; n <= 2; n++) {
          tap(tb, tb.autoOpen, kind);
          on = !on;
          const msg = on ? 'Auto On' : 'Auto Off';
          const saved = tb.env.saved();
          assertEqual([tb.inst.getSettings().autoOpen, saved.autoOpen], [on, on], `${kind.name}: tap ${n} [autoOpen, saved autoOpen]`);
          assertEqual([saved.hasCustomized, tb.inst.getSettings().hasCustomized], [customized, customized], `${kind.name}: tap ${n} hasCustomized`);
          assertEqual(tb.writes(), n, `${kind.name}: tap ${n} storage writes`);
          assertEqual(tb.autoOpen.getAttribute('aria-checked'), String(on), `${kind.name}: tap ${n} aria-checked`);
          assertEqual(tb.autoOpen.classList.contains('on'), on, `${kind.name}: tap ${n} active class`);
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
        tap(tb, tb.autoOpen, POINTERS[0]);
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
      tap(tb, tb.autoOpen, POINTERS[0]);
      assertEqual([tb.text(), tb.label.classList.contains('msg')], ['Auto Off', true], 'status over End');
      tb.env.advance(1600);
      assertEqual([tb.text(), tb.label.classList.contains('msg')], ['1.0x', false], 'label after the status (not End again)');

      tb = openToolbar(a, {}, (env) => windowPage(env, { top: 5000 }));
      tap(tb, tb.autoOpen, POINTERS[0]);
      tb.inst.toggle(); // play clears the status (like it clears End)
      assertEqual([tb.text(), tb.label.classList.contains('msg')], ['1.0x', false], 'label after play');
      runToEnd(tb);
      assert(!tb.label.classList.contains('msg'), 'End must keep the regular label style');
      tb.env.advance(1900);
      assertEqual(tb.text(), '1.0x', 'label after End');
      assertEqual(tb.env.log.warnings, [], 'warnings');
    });

    await check(`${a.name}: toggling Auto-Open resets the inactivity dim timer`, () => {
      const tb = openToolbar(a);
      tb.env.advance(3000);
      assert(!tb.wrap.classList.contains('dim'), 'dimmed too early');
      tap(tb, tb.autoOpen, POINTERS[3]); // Apple Pencil without a click
      tb.env.advance(3300);
      assert(!tb.wrap.classList.contains('dim'), 'dim timer was not reset by the switch');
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
      assertEqual(tb.vertical.getAttribute('aria-checked'), 'true', 'the switch shows the saved choice');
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
      click(env, 'Expand controls');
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
        assertEqual(tb.autoOpen.getAttribute('aria-checked'), 'false', `${kind.name}: Auto-Open aria-checked`);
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
      // Manual files: a fresh site with Auto-Open turned on (hasCustomized false). Userscript: a customized site.
      const tb = a.mode === 'manual' ? openStored(a, undefined) : openToolbar(a);
      const customized = tb.inst.getSettings().hasCustomized;
      if (a.mode === 'manual') {
        tap(tb, tb.autoOpen, POINTERS[0]); // on
        tb.env.advance(1600);
      }
      tap(tb, tb.autoOpen, POINTERS[0]); // off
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

  // ---- bookmarklet -> userscript ----
  for (const a of manualArtifacts) {
    await check(`${a.name} -> ${USERSCRIPT_FILE}: pinning a fresh site unlocks the userscript on the next load (Silent Start); unpinning locks it again`, () => {
      const env = createEnv({ completion: true });
      runIn(env, userscript, USERSCRIPT_FILE); // Installed, in standby on this site
      runIn(env, a.code, a.name);
      click(env, AUTO_OPEN);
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

      click(env, AUTO_OPEN); // unpin
      const off = env.store.get(STORAGE_KEY);
      assert(!guardAccepts(off), 'the guard still accepts the unpinned record');
      const third = createEnv({ stored: off });
      runIn(third, userscript, USERSCRIPT_FILE);
      assertStandby(third);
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
      assert(Number.isFinite(s.x) && Number.isFinite(s.y), 'the mini pill has no position');
      for (let i = 0; i < 30; i++) env.frame();
      env.advance(10000);
      tb.fire(env.windowTarget, 'resize', { bubbles: false });
      env.advance(1000);
      env.frame();
      assertEqual([env.sandbox.pageYOffset, env.rafs.size, tb.writes(), env.store.get(STORAGE_KEY)], [0, 0, 0, stored], '[scroll, frames, writes, stored] while idle');
      assert(tb.wrap.classList.contains('dim'), 'undimmed without an interaction');
      // Expanding is the first interaction: the site is now customized, and the toolbar wakes up
      tap(tb, tb.miniExpand, POINTERS[0]);
      assert(!tb.wrap.classList.contains('collapsed') && !tb.wrap.classList.contains('dim'), 'expected expanded + undimmed');
      const saved = env.saved();
      assertEqual([saved.collapsed, saved.hasCustomized, saved.autoOpen, tb.writes()], [false, true, true, 1], 'saved [collapsed, hasCustomized, autoOpen], writes');
      assert(!tb.playing(), 'expanding started playback');
    }
    // Dragging the mini pill is an interaction too: next time it opens there (last used state)
    const tb = openStored({ name: USERSCRIPT_FILE, code: userscript }, pinnedFresh);
    const p = press(tb, tb.miniPlay, 'touch', 20, 20);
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
      const env = createEnv({ stored: pinnedFresh, completion: true, userscript: true });
      runIn(env, a.code, a.name);
      const wrap = descendants(env.host().shadow).find((n) => n.classList.contains('wrap'));
      assert(!wrap.classList.contains('collapsed') && !wrap.classList.contains('dim'), 'manual launch must open expanded and undimmed');
      assertEqual([env.instance().launchMode, env.log.completionCalls, env.log.storageWrites], ['manual', 1, 0], '[launchMode, completion() calls, writes]');
      assertEqual(findButton(env, AUTO_OPEN).getAttribute('aria-checked'), 'true', 'Auto-Open aria-checked');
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
      tap(tb, tb.autoOpen, POINTERS[0]);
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
      tap(tb, tb.autoOpen, POINTERS[0]); // status timer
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
      assertEqual([env.windowTarget, env.document].map((t) => t._listeners.map((l) => l.type)), [[], [PING_EVENT]], '[window, document] listeners');
    }
  });

  // =========================================================================
  // v2.1.0
  // =========================================================================
  const TITLE = 'Now, go to the next chapter';
  const userscriptArtifact = artifacts.find((a) => a.mode === 'auto');
  const classesOf = (n) => n.childNodes.map((c) => c.classList._set.values().next().value);
  const at = (left, top, width, height) => ({ left, top, right: left + width, bottom: top + height, width, height, x: left, y: top });
  const px = (node) => [parseFloat(node.style.left), parseFloat(node.style.top)];
  const overlaps = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

  // Adds a page element (default: a visible 120x44 box). attrs.href etc. are set as attributes, like in HTML.
  function addTo(env, tag, attrs = {}, text = '', { parent, rect, cs, action } = {}) {
    const n = env.document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    n.textContent = text;
    if (rect) n._rect = rect;
    if (cs) n._cs = cs;
    if (action) n._action = action;
    (parent || env.document.body).appendChild(n);
    return n;
  }

  // Opens the toolbar at the bottom of /read/chapter-1 with autoNext on; `build(env)` adds the page's links
  const atTheEnd = (a, build, settings, envOptions) => openToolbar(a, Object.assign({ autoNext: true }, settings), (env) => {
    windowPage(env, { top: 5000 });
    env.setUrl('/read/chapter-1');
    if (build) build(env);
  }, envOptions);
  const nextLink = (env, opts) => addTo(env, 'a', { href: '/read/chapter-2' }, 'Next Chapter', opts);

  // Plays until the end of the page is confirmed (paused again): 'End', or the countdown text
  function playToEnd(tb) {
    if (!tb.playing()) tb.inst.toggle();
    for (let i = 0; i < 200 && tb.playing(); i++) tb.env.frame();
    assert(!tb.playing(), 'still playing at the end of the page');
    return tb.countdown() || tb.text();
  }

  // Runs animation frames for about `ms` and reports when (if) playback started
  function runFor(tb, ms) {
    const t0 = tb.env.clock();
    let startedAfter = null;
    while (tb.env.clock() - t0 < ms) {
      tb.env.frame();
      if (startedAfter === null && tb.playing()) startedAfter = tb.env.clock() - t0;
    }
    return startedAfter;
  }

  const touchPage = (tb, type = 'touchstart') => {
    const t = [{ clientX: 10, clientY: 10 }];
    tb.fire(tb.env.document.body, type, { touches: type === 'touchend' ? [] : t, changedTouches: t });
  };

  // The next page in the same tab: same sessionStorage and localStorage, `later` ms after `prev`
  function nextPage(prev, a, { later = 400, url = '/read/chapter-2', top = 0, scrollHeight = 5844, build } = {}) {
    const env = createEnv({ stored: prev.store.get(STORAGE_KEY), session: prev.session, clock: prev.clock() + later, url });
    windowPage(env, { scrollHeight, top });
    if (build) build(env);
    runIn(env, a.code, a.name);
    if (!env.host()) return { env };
    const wrap = descendants(env.host().shadow).find((n) => n.classList.contains('wrap'));
    return {
      env, wrap, inst: env.instance(),
      playing: () => wrap.classList.contains('is-playing'),
      fire: (node, type, init) => dispatch(env, node, type, init)
    };
  }
  const flagOf = (env) => env.session.get(RESUME_KEY);

  section('12. Runtime: v2.1.0 toolbar, More button and settings popover');
  await check('the toolbar has a single More button instead of Pin and Layout; the popover has three labeled switches', () => {
    const env = createEnv({ stored: undefined });
    runIn(env, source, SOURCE_FILE);
    const nodes = descendants(env.host().shadow);
    const byClass = (c) => nodes.find((n) => n.classList.contains(c));
    const labels = descendants(byClass('bar')).filter((n) => n.localName === 'button').map((n) => n.getAttribute('aria-label'));
    // v2.0.0 had 10 buttons here: Pin and Layout are gone (-2), More is new (+1)
    assertEqual(labels, ['Play', 'Slow (0.5x)', 'Normal (1.0x)', 'Fast (2.0x)', 'Decrease speed', 'Increase speed', 'More settings', 'Collapse', 'Close'], 'toolbar buttons');
    const more = byClass('more');
    assertEqual([more.getAttribute('aria-expanded'), more.childNodes[0].childNodes.map((n) => n.localName)], ['false', ['circle', 'circle', 'circle']], 'More button [aria-expanded, icon]');
    const pop = byClass('pop');
    assertEqual([pop.getAttribute('role'), pop.getAttribute('aria-label'), pop.classList.contains('on')], ['group', 'Settings for this site', false], 'popover [role, label, open]');
    const rows = pop.childNodes.filter((n) => n.localName === 'button');
    assertEqual(rows.map((r) => [r.getAttribute('role'), r.getAttribute('aria-label'), r.childNodes[1].childNodes[0].textContent]),
      [['switch', 'Auto-Open', 'Auto-Open'], ['switch', 'Auto-Next', 'Auto-Next'], ['switch', 'Vertical Layout', 'Vertical Layout']], 'switches [role, label, visible text]');
    for (const r of rows) assertEqual([r.childNodes[0].localName, r.childNodes[2].className, r.childNodes[1].childNodes[1].textContent.length > 0], ['svg', 'sw', true], 'row [icon, switch, hint]');
    assertEqual(rows.slice(0, 2).map((r) => r.getAttribute('aria-checked')), ['false', 'false'], 'Auto-Open and Auto-Next default to off');
    assertEqual(classesOf(byClass('toast')), ['toast-text', 'now', 'cancel'], 'toast children');
    assertEqual(byClass('now').textContent, 'Now', 'Now button text');
  });
  await check('popover and toast share the frosted-glass look, are separate from the dimming toolbar, and are inert when closed', () => {
    const rules = cssRules(source);
    const has = (sel, decl) => assert((rules.get(sel) || '').includes(decl), `CSS rule "${sel}" must contain "${decl}"`);
    has('.wrap, .pop, .toast', 'position: fixed');
    has('.wrap, .pop, .toast', 'touch-action: none');
    for (const decl of ['-webkit-backdrop-filter: blur(20px)', 'backdrop-filter: blur(20px)', 'opacity: 0', 'visibility: hidden']) has('.pop, .toast', decl);
    has('.pop.on, .toast.on', 'visibility: visible');
    has('.more::after', 'opacity: 0');
    has('.more.on::after', 'opacity: 1');
    has('.wrap.dim', 'opacity: .25');
  });

  for (const a of artifacts) {
    await check(`${a.name}: More opens and closes the popover, once per tap (finger, mouse, Apple Pencil)`, () => {
      for (const kind of POINTERS) {
        const tb = openToolbar(a);
        for (const open of [true, false, true, false]) {
          tap(tb, tb.more, kind);
          assertEqual([tb.popOpen(), tb.more.getAttribute('aria-expanded'), tb.more.classList.contains('open')], [open, String(open), open], `${kind.name}: [open, aria-expanded, highlight]`);
          tb.env.advance(900);
        }
        assertEqual([tb.writes(), tb.env.log.warnings], [0, []], `${kind.name}: [writes, warnings]`);
      }
      // VoiceOver and keyboard send a click without any pointer event
      const tb = openToolbar(a);
      click(tb.env, 'More settings');
      assert(tb.popOpen(), 'click only: not opened');
      click(tb.env, 'More settings');
      assert(!tb.popOpen(), 'click only: not closed');
    });

    await check(`${a.name}: every switch works by finger, mouse and Apple Pencil, saves once and keeps the popover open`, () => {
      for (const kind of POINTERS) {
        for (const [key, node, read] of [
          ['autoOpen', 'autoOpen', (r) => r.autoOpen],
          ['autoNext', 'autoNext', (r) => r.autoNext],
          ['layout', 'vertical', (r) => r.layout === 'vertical']
        ]) {
          const tb = openToolbar(a);
          tap(tb, tb.more, kind);
          tb.env.advance(900);
          const start = read(tb.inst.getSettings());
          for (let n = 1; n <= 2; n++) {
            tap(tb, tb[node], kind);
            const want = n === 1 ? !start : start;
            assertEqual([read(tb.env.saved()), tb[node].getAttribute('aria-checked'), tb[node].classList.contains('on')], [want, String(want), want], `${kind.name}, ${key}, tap ${n}: [saved, aria-checked, on]`);
            assertEqual([tb.writes(), tb.popOpen()], [n, true], `${kind.name}, ${key}, tap ${n}: [writes, popover open]`);
            tb.env.advance(900);
          }
          assertEqual(tb.env.log.warnings, [], `${kind.name}, ${key}: warnings`);
        }
      }
    });

    await check(`${a.name}: the popover closes on a tap outside, a toolbar drag, collapsing and other toolbar buttons`, () => {
      const open = () => {
        const tb = openToolbar(a);
        tap(tb, tb.more, POINTERS[0]);
        assert(tb.popOpen(), 'not opened');
        return tb;
      };
      for (const how of ['touch', 'mouse', 'pen', 'touch event only']) {
        const tb = open();
        if (how === 'touch event only') touchPage(tb);
        else tb.fire(tb.env.document.body, 'pointerdown', { pointerType: how });
        assertEqual([tb.popOpen(), tb.more.getAttribute('aria-expanded')], [false, 'false'], `page ${how}: [open, aria-expanded]`);
      }
      for (const part of ['grip', 'bar']) {
        const tb = open();
        const p = press(tb, tb[part], 'touch', 60, 20);
        p.move(110, 0);
        assertEqual([tb.popOpen(), tb.wrap.classList.contains('dragging'), tb.pos()], [false, true, [150, 280]], `dragging the ${part}: [open, dragging, position]`);
        p.release();
        assert(!tb.popOpen(), `${part}: open again after the drag`);
      }
      let tb = open();
      tap(tb, findButton(tb.env, 'Collapse'), POINTERS[0]);
      assertEqual([tb.popOpen(), tb.wrap.classList.contains('collapsed')], [false, true], 'collapse: [open, collapsed]');
      tb = open();
      click(tb.env, 'Collapse'); // without a pointerdown
      assert(!tb.popOpen(), 'collapse by VoiceOver: still open');
      tb = open();
      tap(tb, tb.plus, POINTERS[0]);
      assertEqual([tb.popOpen(), tb.speed()], [false, 1.1], 'speed button: [open, speed]');
      // Pressing the popover itself neither closes it nor drags the toolbar, and page gestures stay out of it
      tb = open();
      const p = press(tb, tb.pop, 'touch', 60, 20);
      p.move(160, 90);
      p.release();
      assertEqual([tb.popOpen(), tb.pos(), tb.wrap.classList.contains('dragging')], [true, [100, 300], false], 'pressing the popover: [open, toolbar position, dragging]');
    });

    await check(`${a.name}: the toolbar does not dim while the popover is open, and dims 3.5 s after it closes`, () => {
      const tb = openToolbar(a);
      tap(tb, tb.more, POINTERS[0]);
      tb.env.advance(9000);
      assert(!tb.wrap.classList.contains('dim'), 'dimmed behind the open popover');
      touchPage(tb);
      tb.env.advance(3300);
      assert(!tb.wrap.classList.contains('dim'), 'dimmed too early');
      tb.env.advance(400);
      assert(tb.wrap.classList.contains('dim'), 'never dims after the popover was open');
    });

    await check(`${a.name}: the More button shows its accent dot whenever Auto-Open or Auto-Next is on, and only then`, () => {
      const tb = openToolbar(a); // autoOpen on, autoNext off
      const dot = () => tb.more.classList.contains('on');
      assert(dot(), 'Auto-Open on: no indicator after opening');
      tap(tb, tb.autoNext, POINTERS[0]);
      assert(dot(), 'both on');
      tap(tb, tb.autoOpen, POINTERS[0]);
      assert(dot(), 'only Auto-Next on');
      tap(tb, tb.autoNext, POINTERS[0]);
      assert(!dot(), 'both off: indicator still shown');
      tap(tb, tb.vertical, POINTERS[0]);
      assert(!dot(), 'the layout switch must not light the indicator');
      tap(tb, tb.autoOpen, POINTERS[0]);
      const p = press(tb, tb.close, 'touch');
      assert(dot(), 'Auto-Open on again');
      tb.env.advance(660); // long press: Auto Off
      assert(!dot(), 'the long press on close must clear the indicator');
      p.release();
    });

    await check(`${a.name}: the popover opens above / below a horizontal bar and beside a vertical one, never off screen, and never covers More`, () => {
      const W = 390;
      const H = 844;
      const place = (layout, wrapRect, moreRect, popSize = [264, 174]) => {
        const tb = openToolbar(a, { layout, x: wrapRect.left, y: wrapRect.top });
        tb.wrap._rect = wrapRect;
        tb.more._rect = moreRect;
        tb.pop._rect = at(0, 0, ...popSize);
        tap(tb, tb.more, POINTERS[0]);
        const [x, y] = px(tb.pop);
        return Object.assign(at(x, y, ...popSize), { tb });
      };
      // Horizontal, bottom of the screen: above it, centered on the More button
      let r = place('horizontal', at(8, 700, 374, 50), at(200, 706, 38, 38));
      assertEqual([r.left, r.top], [87, 518], 'horizontal, bottom');
      // Horizontal, top of the screen: below it
      r = place('horizontal', at(8, 8, 374, 50), at(200, 14, 38, 38));
      assertEqual([r.left, r.top], [87, 66], 'horizontal, top');
      // More button near an edge: clamped to the 8 px margin
      r = place('horizontal', at(8, 700, 374, 92), at(344, 748, 38, 38));
      assertEqual(r.left, W - 264 - 8, 'horizontal, right edge');
      r = place('horizontal', at(8, 700, 374, 92), at(10, 748, 38, 38));
      assertEqual(r.left, 8, 'horizontal, left edge');
      // Vertical, at the left / right edge: beside it
      r = place('vertical', at(8, 200, 73, 450), at(25, 520, 38, 38));
      assertEqual([r.left, r.top], [89, 452], 'vertical, left edge');
      r = place('vertical', at(309, 200, 73, 450), at(326, 520, 38, 38));
      assertEqual([r.left, r.top], [37, 452], 'vertical, right edge');
      // Vertical, bottom right corner: beside it, clamped to the bottom
      r = place('vertical', at(309, 386, 73, 450), at(326, 790, 38, 38));
      assertEqual(r.top, H - 174 - 8, 'vertical, bottom right corner');
      // Sweep: always inside the screen, and the More button always stays free to close it
      for (const layout of ['horizontal', 'vertical']) {
        const [w, h] = layout === 'horizontal' ? [374, 92] : [73, 450];
        for (let fx = 0; fx <= 1; fx += 0.25) {
          for (let fy = 0; fy <= 1; fy += 0.25) {
            const bar = at(8 + fx * (W - 16 - w), 8 + fy * (H - 16 - h), w, h);
            const more = layout === 'horizontal' ? at(bar.left + 118, bar.top + 48, 38, 38) : at(bar.left + 17, bar.top + 320, 38, 38);
            const q = place(layout, bar, more);
            const where = `${layout} at ${bar.left},${bar.top}`;
            assert(q.left >= 8 && q.top >= 8 && q.right <= W - 8 && q.bottom <= H - 8, `${where}: popover off screen (${q.left},${q.top})`);
            assert(!overlaps(q, more), `${where}: popover covers the More button`);
            if (layout === 'horizontal') assert(!overlaps(q, bar), `${where}: popover covers the bar although there is room`);
          }
        }
      }
      // A screen smaller than the popover: pinned to the top left margin, height limited
      const tiny = openToolbar(a);
      Object.assign(tiny.env.sandbox, { innerWidth: 240, innerHeight: 150 });
      tiny.pop._rect = at(0, 0, 224, 134);
      tap(tiny, tiny.more, POINTERS[0]);
      assertEqual([px(tiny.pop), tiny.pop.style.maxHeight], [[8, 8], '134px'], 'tiny screen [position, max height]');
      // Rotating the device while it is open puts it back on screen
      const { tb } = place('horizontal', at(8, 780, 374, 50), at(200, 786, 38, 38));
      Object.assign(tb.env.sandbox, { innerWidth: 844, innerHeight: 390 });
      tb.wrap._rect = at(8, 332, 565, 50);
      tb.more._rect = at(445, 338, 38, 38);
      tb.fire(tb.env.windowTarget, 'resize', { bubbles: false });
      assertEqual([px(tb.pop), tb.popOpen()], [[332, 150], true], 'after rotating: [position, open]');
      assertNoBadValues(tb.env);
    });

    await check(`${a.name}: Vertical Layout keeps the More button in place, moves the popover along and saves the choice`, () => {
      const tb = openToolbar(a, { layout: 'horizontal', x: 100, y: 500 });
      const vertical = () => tb.wrap.classList.contains('is-vertical');
      const box = (dx, dy, w, h) => { const [x, y] = [parseFloat(tb.wrap.style.left), parseFloat(tb.wrap.style.top)]; return at(x + dx, y + dy, w, h); };
      tb.wrap.getBoundingClientRect = () => (vertical() ? box(0, 0, 73, 450) : box(0, 0, 280, 92));
      tb.more.getBoundingClientRect = () => (vertical() ? box(17, 320, 38, 38) : box(118, 48, 38, 38));
      tb.pop._rect = at(0, 0, 264, 174);
      tap(tb, tb.more, POINTERS[0]);
      const before = tb.more.getBoundingClientRect();
      const popBefore = px(tb.pop);
      tap(tb, tb.vertical, POINTERS[0]);
      const after = tb.more.getBoundingClientRect();
      assertEqual([after.left, after.top], [before.left, before.top], 'More button position after switching');
      assert(vertical() && tb.popOpen(), 'expected the vertical layout with the popover still open');
      assert(JSON.stringify(px(tb.pop)) !== JSON.stringify(popBefore), 'the popover did not follow the toolbar');
      const saved = tb.env.saved();
      assertEqual([saved.layout, saved.x, saved.y, saved.hasCustomized], ['vertical', 201, 228, true], 'saved [layout, x, y, hasCustomized]');
      tap(tb, tb.vertical, POINTERS[0]);
      assertEqual([tb.env.saved().layout, tb.pos()], ['horizontal', [100, 500]], 'switched back [layout, position]');
    });

    await check(`${a.name}: destroy() with the popover open or the countdown running leaves nothing behind`, () => {
      const tb = atTheEnd(a, (env) => nextLink(env));
      playToEnd(tb);
      assertEqual(tb.countdown(), 'Next in 5s', 'countdown');
      click(tb.env, 'More settings');
      const tb2 = atTheEnd(a, (env) => nextLink(env));
      playToEnd(tb2);
      for (const t of [tb, tb2]) {
        t.inst.destroy();
        assertEqual([t.env.timers.size, t.env.rafs.size, t.env.activeListeners(), !!t.env.host()], [0, 0, 0, false], '[timers, frames, listeners, toolbar]');
        t.env.advance(8000);
        assertEqual([t.env.log.navigations, t.env.session.size, t.env.log.warnings], [[], 0, []], '[navigations, session keys, warnings] later');
      }
    });
  }

  section('13. Runtime: v2.1.0 autoNext setting (per site, compatible with v2.0.0)');
  const sorted = (o) => Object.entries(o).sort(([x], [y]) => (x < y ? -1 : 1));
  const v200 = { v: 2, speed: 2.5, profile: null, x: 40, y: 60, collapsed: false, layout: 'vertical', autoOpen: true, hasCustomized: true };
  for (const a of artifacts) {
    await check(`${a.name}: a v2.0.0 record loads unchanged with autoNext off, and is not rewritten until something changes`, () => {
      const stored = JSON.stringify(v200);
      const tb = openStored(a, stored, (env) => windowPage(env));
      const s = tb.inst.getSettings();
      for (const [k, v] of Object.entries(v200)) if (k !== 'v') assertEqual(s[k], v, `loaded.${k}`);
      assertEqual([s.autoNext, tb.autoNext.getAttribute('aria-checked'), tb.env.store.get(STORAGE_KEY)], [false, 'false', stored], '[autoNext, switch, stored record]');
      tap(tb, tb.autoNext, POINTERS[0]);
      assertEqual(sorted(tb.env.saved()), sorted(Object.assign({}, v200, { autoNext: true })), 'record after turning Auto-Next on (nothing else changes)');
      assertEqual([tb.text(), tb.label.classList.contains('msg')], ['Next On', true], '[status, msg class]');
      tap(tb, tb.autoNext, POINTERS[0]);
      assertEqual([sorted(tb.env.saved()), tb.text()], [sorted(Object.assign({}, v200, { autoNext: false })), 'Next Off'], '[record, status] after turning it off');
      tb.env.advance(1600);
      assertEqual(tb.text(), '2.5x', 'label after the status');
    });
    await check(`${a.name}: autoNext survives other changes and reloads; only a real true counts`, () => {
      const tb = openToolbar(a, { autoNext: true });
      assertEqual([tb.inst.getSettings().autoNext, tb.autoNext.classList.contains('on')], [true, true], '[loaded, switch]');
      tap(tb, tb.plus, POINTERS[0]);
      tap(tb, tb.vertical, POINTERS[0]);
      click(tb.env, 'Collapse');
      assertEqual([tb.env.saved().autoNext, tb.env.saved().autoOpen], [true, true], 'saved [autoNext, autoOpen] after other changes');
      const again = openStored(a, tb.env.store.get(STORAGE_KEY));
      assertEqual(again.inst.getSettings().autoNext, true, 'autoNext after reopening');
      for (const bad of ['true', 1, null, {}]) {
        assertEqual(openToolbar(a, { autoNext: bad }).inst.getSettings().autoNext, false, `autoNext ${JSON.stringify(bad)}`);
      }
    });
  }
  for (const a of manualArtifacts) {
    await check(`${a.name}: turning Auto-Next on for a new site stores defaults, does not mark it customized, and never unlocks the userscript by itself`, () => {
      const tb = openStored(a, undefined);
      tap(tb, tb.autoNext, POINTERS[0]);
      assertEqual(tb.env.saved(), { v: 2, speed: 1, profile: 'normal', x: null, y: null, collapsed: false, layout: null, autoOpen: false, autoNext: true, hasCustomized: false }, 'record');
      assert(!guardAccepts(tb.env.store.get(STORAGE_KEY)), 'the userscript guard accepts a site without Auto-Open');
      tap(tb, tb.autoOpen, POINTERS[0]);
      assertEqual([tb.env.saved().autoOpen, tb.env.saved().autoNext, tb.env.saved().hasCustomized], [true, true, false], '[autoOpen, autoNext, hasCustomized]');
      // A legacy v1.1 record never carries it
      assertEqual(openStored(a, JSON.stringify({ v: 1, speed: 2, autoNext: true })).inst.getSettings().autoNext, false, 'legacy record');
    });
  }

  section('14. Runtime: v2.1.0 Auto-Next: next-chapter detection and safety guards');
  // [name, build(env) -> the element (or '/path' for location.assign) that must be used, or null for "End"]
  const L = (attrs, text, opts) => (env) => addTo(env, 'a', attrs, text, opts);
  const B = (attrs, text, opts) => (env) => addTo(env, 'button', attrs, text, opts);
  const C2 = '/read/chapter-2';
  const wrapIn = (cls, make) => (env) => make(env, addTo(env, 'div', { class: cls }));
  const none = (make) => (env) => { make(env); return null; };
  const detection = [
    // ---- priority 1: semantic links ----
    ['<link rel="next">: opened with location.assign', (env) => { addTo(env, 'link', { rel: 'next', href: C2 }); return C2; }],
    ['<link rel="next"> beats text and class matches', (env) => { L({ href: '/read/chapter-9' }, 'Next Chapter')(env); addTo(env, 'link', { rel: 'next', href: C2 }); return C2; }],
    ['<link rel="next">: a visible link to the same URL is clicked instead (keeps a single-page site alive)', (env) => { addTo(env, 'link', { rel: 'next', href: C2 }); L({ href: '/read/chapter-9' }, 'Next Chapter')(env); return L({ href: 'https://example.test/read/chapter-2' }, 'Chapter 2')(env); }],
    ['a[rel="next"] beats text matches', (env) => { L({ href: '/read/chapter-9' }, 'Next Chapter')(env); return L({ rel: 'nofollow NEXT', href: C2 }, 'Chapter 2')(env); }],
    ['stale <link rel="next"> to this page falls through to a[rel="next"]', (env) => { addTo(env, 'link', { rel: 'next', href: '/read/chapter-1' }); return L({ rel: 'next', href: C2 }, 'x')(env); }],
    ['hidden a[rel="next"] falls through to a visible text match', (env) => { L({ rel: 'next', href: '/read/chapter-9' }, 'Next', { cs: { display: 'none' } })(env); return nextLink(env); }],
    ['other <link> tags are ignored', none((env) => { addTo(env, 'link', { rel: 'stylesheet', href: '/next.css' }); addTo(env, 'link', { rel: 'prev', href: '/read/chapter-0' }); })],
    // ---- priority 2: text ----
    ...['Next', '  next  ', 'NEXT', 'Next Chapter', 'next chapter \u00bb', 'Next Page', 'Next \u2192', 'Next Episode', 'Next Chapter: The Way Back Home', 'Next chapter 13',
      'Next: Chapter 13', 'Read next chapter', 'Sonraki', 'Sonraki B\u00f6l\u00fcm', 'SONRAK\u0130 B\u00d6L\u00dcM', 'SONRAKI BOLUM \u00bb', 'sonraki b\u00f6l\u00fcme ge\u00e7', 'Sonraki Sayfa',
      'S\u0131radaki B\u00f6l\u00fcm', '\u0130leri', '\u2192', '\u203a', '\u00bb', '>>'
    ].map((t) => [`link text ${JSON.stringify(t)}`, L({ href: C2 }, t)]),
    ['button text "Next Chapter"', B({}, 'Next Chapter')],
    ['icon link with aria-label "Next chapter"', L({ href: C2, 'aria-label': 'Next chapter' }, '')],
    ['arrow link titled with the chapter name', L({ href: C2, title: 'Chapter 2' }, '\u2192')],
    ['card link: <a><small>Next chapter</small><b>...</b></a>', (env) => { const n = L({ href: C2 }, 'Next chapterThe Storm')(env); addTo(env, 'small', {}, 'Next chapter', { parent: n }); addTo(env, 'b', {}, 'The Storm', { parent: n }); return n; }],
    ['relative link', L({ href: 'chapter-2' }, 'Next')],
    ['the www. host of the same site', L({ href: 'https://www.example.test/read/chapter-2' }, 'Next')],
    // ---- priority 2: class / id ----
    ...[{ class: 'next-chap' }, { id: 'next_chap' }, { class: 'btn next_page' }, { class: 'btn-next' }, { class: 'ch-next-btn' }, { class: 'nextchap' }, { class: 'chapterNext' }, { class: 'Reader_nextBtn__x1Y2z' }, { class: 'nav-next' }
    ].map((c) => [`class / id ${JSON.stringify(c)}`, L(Object.assign({ href: C2 }, c), 'Chapter 2: Title')]),
    // ---- ranking ----
    ['"Next Chapter" beats a bare arrow, "Next" and a class match', (env) => { L({ href: '/a' }, '\u00bb')(env); L({ href: '/b' }, 'Next')(env); L({ href: '/c', class: 'next' }, 'x')(env); return nextLink(env); }],
    ['"\u203a" (next) beats "\u00bb" (often last page)', (env) => { L({ href: '/read/chapter-99' }, '\u00bb')(env); return L({ href: C2 }, '\u203a')(env); }],
    ['of equals, the one closest to the middle of the screen', (env) => { L({ href: '/top' }, 'Next', { rect: at(0, -4000, 80, 40) })(env); const n = L({ href: C2 }, 'Next', { rect: at(0, 700, 80, 40) })(env); L({ href: '/below' }, 'Next', { rect: at(0, 2000, 80, 40) })(env); return n; }],
    ['an unusable better match falls through to the next best', (env) => { L({ href: '#' }, 'Next Chapter')(env); return L({ href: C2, class: 'btn-next' }, 'Chapter 2')(env); }],
    // ---- guards: nothing to follow ----
    ['no links at all', () => null],
    ['only a previous link', none((env) => { L({ href: '/read/chapter-0', rel: 'prev' }, 'Previous')(env); L({ href: '/read/chapter-0', class: 'prev' }, '\u2190 Prev')(env); L({ href: '/read/chapter-0' }, '\u00d6nceki B\u00f6l\u00fcm')(env); })],
    ...['#', '#next', '', '   ', 'javascript:void(0)', 'javascript:void(0);', 'javascript:;', 'JavaScript:void(0)', ' javascript:next()', 'mailto:a@example.test', 'http://'
    ].map((href) => [`dummy href ${JSON.stringify(href)}`, none(L({ href, class: 'next' }, 'Next Chapter'))]),
    ['no href attribute', none(L({ class: 'next' }, 'Next Chapter'))],
    ['a non-web link to the same host', none(L({ href: 'ftp://example.test/read/chapter-2' }, 'Next Chapter'))],
    ...['#', '#next', ''].map((href) => [`dummy href ${JSON.stringify(href)} on a page with <base href="/other/">`, none((env) => { env.document.baseURI = 'https://example.test/other/'; L({ href }, 'Next Chapter')(env); })]),
    ['a relative link follows <base href>', (env) => { env.document.baseURI = 'https://example.test/series/'; addTo(env, 'link', { rel: 'next', href: 'chapter-2' }); return '/series/chapter-2'; }],
    // ---- guards: same page (infinite loop on the last chapter) ----
    ...['/read/chapter-1', '/read/chapter-1/', '/read/chapter-1#top', '/read/chapter-1?next=1', '?page=2', 'https://example.test/read/chapter-1', 'https://www.example.test/read/chapter-1/', '/read/ch%61pter-1', './chapter-1'
    ].map((href) => [`same page ${JSON.stringify(href)}`, none((env) => { L({ href, rel: 'next' }, 'Next Chapter')(env); addTo(env, 'link', { rel: 'next', href }); })]),
    ['another website (ad)', none((env) => { L({ href: 'https://ads.test/next', rel: 'next' }, 'Next Chapter')(env); L({ href: '//ads.test/x' }, 'Next')(env); })],
    // ---- guards: disabled / hidden ----
    ['disabled button', none(B({ disabled: '' }, 'Next Chapter'))],
    ['aria-disabled button', none(B({ 'aria-disabled': 'true' }, 'Next Chapter'))],
    ['aria-disabled link', none(L({ href: C2, 'aria-disabled': 'true' }, 'Next Chapter'))],
    ['aria-disabled a[rel="next"]', none(L({ href: C2, rel: 'next', 'aria-disabled': 'true' }, 'Next'))],
    ['class "disabled"', none(L({ href: C2, class: 'btn next_page disabled' }, 'Next'))],
    ['<li class="disabled"> around the link', none((env) => L({ href: C2 }, 'Next', { parent: addTo(env, 'li', { class: 'page-item disabled' }) })(env))],
    ['class "disabled:opacity-50" (Tailwind) is not disabled', B({ class: 'disabled:opacity-50' }, 'Next Chapter')],
    ['aria-disabled="false" is not disabled', B({ 'aria-disabled': 'false' }, 'Next Chapter')],
    ['display: none', none(L({ href: C2 }, 'Next Chapter', { cs: { display: 'none' } }))],
    ['visibility: hidden', none(B({}, 'Next Chapter', { cs: { visibility: 'hidden' } }))],
    ['zero bounding box (hidden parent)', none(L({ href: C2 }, 'Next Chapter', { rect: at(0, 0, 0, 0) }))],
    ['pointer-events: none', none(L({ href: C2 }, 'Next Chapter', { cs: { pointerEvents: 'none' } }))],
    // ---- guards: unrelated "next" controls ----
    ...['slick-next slick-arrow', 'swiper-button-next', 'carousel-control-next', 'owl-next', 'video-next'].map((c) => [`button class ${JSON.stringify(c)}`, none(B({ class: c }, 'Next'))]),
    ['"Next" inside a carousel', none(wrapIn('related swiper', (env, p) => B({}, 'Next', { parent: p })(env)))],
    ['"\u00bb" inside comment pagination', none(wrapIn('comments-pagination', (env, p) => L({ href: '/read/chapter-1/comment-page-2' }, '\u00bb', { parent: p })(env)))],
    ['"Next Chapter" inside a slider-based reader still counts', wrapIn('swiper', (env, p) => L({ href: C2 }, 'Next Chapter', { parent: p })(env))],
    ['class "next" but the text says something else', none((env) => { L({ href: '/', class: 'next' }, 'Home')(env); L({ href: '/read/chapter-99', class: 'next' }, 'Last')(env); L({ href: '/read/chapter-0', class: 'btn-next' }, 'Previous Chapter')(env); })],
    ['"\u00bb" labeled "Last page"', none(L({ href: '/read/chapter-99', 'aria-label': 'Last page' }, '\u00bb'))],
    ['words that only contain "next"', none((env) => { L({ href: '/ctx', class: 'context nextend-login' }, 'Sign in with Next')(env); L({ href: '/n' }, 'Nextcloud setup')(env); L({ href: '/x' }, 'Next chapter release dates and news')(env); })],
    ['a long text block that starts with "Next"', none(L({ href: '/blog', class: 'next' }, `Next: ${'word '.repeat(60)}`))],
    ['a button inside a form (never submitted)', none((env) => { const b = B({ class: 'next' }, 'Next')(env); b.form = addTo(env, 'form'); })],
    ['a download link', none(L({ href: '/read/chapter-2.zip', download: '' }, 'Next Chapter'))],
    ['a link that opens a new tab is opened in this tab', (env) => { L({ href: C2, target: '_blank' }, 'Next Chapter')(env); return C2; }]
  ];
  for (const a of artifacts) {
    await check(`${a.name}: ${detection.length} pages: finds the right next link or button, or stops with "End" and clicks nothing`, () => {
      for (const [name, build] of detection) {
        let expected;
        const tb = atTheEnd(a, (env) => { expected = build(env); });
        const { env } = tb;
        const result = playToEnd(tb);
        if (expected === null) {
          assertEqual([result, tb.countdown()], ['End', null], `${name}: [label, countdown]`);
          env.advance(7000);
          assertEqual([env.log.clicks.length, env.log.navigations, env.session.size, tb.playing()], [0, [], 0, false], `${name}: [clicks, navigations, session keys, playing]`);
          assertEqual(tb.text(), '1.0x', `${name}: label after the notice`);
        } else {
          assertEqual(result, 'Next in 5s', `${name}: countdown`);
          env.advance(5100);
          if (typeof expected === 'string') {
            assertEqual([env.log.clicks.length, env.log.navigations.map((n) => [n.how, n.url])], [0, [['assign', `https://example.test${expected}`]]], `${name}: [clicks, navigations]`);
          } else {
            assert(env.log.clicks.length === 1 && env.log.clicks[0] === expected, `${name}: clicked ${env.log.clicks.map((n) => JSON.stringify(n.textContent)).join(', ') || 'nothing'}`);
            assertEqual(env.log.navigations.length, expected.localName === 'a' ? 1 : 0, `${name}: navigations`);
          }
        }
        assertEqual(env.log.warnings, [], `${name}: warnings`);
        tb.inst.destroy();
      }
    });
    await check(`${a.name}: with Auto-Next off, or when scrolling stops before the end, nothing is ever followed`, () => {
      const tb = atTheEnd(a, (env) => nextLink(env), { autoNext: false });
      assertEqual([playToEnd(tb), tb.countdown()], ['End', null], 'Auto-Next off: [label, countdown]');
      tb.env.advance(7000);
      assertEqual([tb.env.log.clicks.length, tb.env.session.size], [0, 0], 'Auto-Next off: [clicks, session keys]');
      // Stuck half way (a dialog blocks scrolling): that is not the end of the chapter
      const stuck = atTheEnd(a, (env) => nextLink(env));
      stuck.env.sandbox.pageYOffset = 2000;
      stuck.env.sandbox.scrollBy = () => {};
      assertEqual([playToEnd(stuck), stuck.countdown()], ['End', null], 'stuck: [label, countdown]');
      // Scrolling to the bottom by hand while paused starts nothing
      const manual = atTheEnd(a, (env) => nextLink(env));
      scrollWindow(manual.env, 4000);
      manual.env.frame();
      scrollWindow(manual.env, 5000);
      runFor(manual, 2000);
      assertEqual([manual.countdown(), manual.env.log.clicks.length], [null, 0], 'manual scroll: [countdown, clicks]');
      // A page that throws while being inspected falls back to End
      const broken = atTheEnd(a, (env) => nextLink(env));
      broken.env.document.querySelectorAll = () => { throw new Error('blocked (test)'); };
      assertEqual(playToEnd(broken), 'End', 'broken page');
    });
    await check(`${a.name}: works at the end of a custom scroll container too`, () => {
      let link = null;
      const tb = openToolbar(a, { autoNext: true }, (env) => {
        windowPage(env, { scrollHeight: 844 });
        env.setUrl('/read/chapter-1');
        scrollBox(env, 1500, 800).scrollTop = 600;
        link = nextLink(env);
      });
      assertEqual(playToEnd(tb), 'Next in 5s', 'countdown');
      tb.env.advance(5100);
      assert(tb.env.log.clicks[0] === link, 'next link not clicked');
    });
  }

  section('15. Runtime: v2.1.0 countdown toast and Auto-Resume');
  for (const a of artifacts) {
    await check(`${a.name}: the toast counts 5s -> 1s, then writes the flag and clicks the next link exactly once`, () => {
      const tb = atTheEnd(a, (env) => nextLink(env));
      const { env } = tb;
      assertEqual(playToEnd(tb), 'Next in 5s', 'toast');
      assert(tb.text() !== 'End', 'the End notice must not show together with the countdown');
      env.advance(100);
      for (const s of [5, 4, 3, 2, 1]) {
        assertEqual([tb.countdown(), env.log.clicks.length, env.session.size], [`Next in ${s}s`, 0, 0], `with ${s} s left: [toast, clicks, session keys]`);
        env.advance(1000);
      }
      assertEqual([tb.countdown(), env.log.clicks.length], [null, 1], 'at 0: [toast, clicks]');
      const nav = env.log.navigations[0];
      assertEqual(nav.url, 'https://example.test/read/chapter-2', 'navigation');
      assert(nav.flag, 'the flag must be written before the click');
      const flag = JSON.parse(nav.flag);
      assertEqual([Object.keys(flag), flag.from], [['ts', 'from'], '/read/chapter-1'], 'flag [fields, page that was left] (nothing else)');
      assert(Math.abs(flag.ts - env.dateNow()) < 200, `flag timestamp ${flag.ts} is not the current time ${env.dateNow()}`);
      assertEqual([[...env.session.keys()], tb.writes()], [[RESUME_KEY], 0], '[session keys, localStorage writes]');
      env.advance(20000);
      assertEqual([env.log.clicks.length, env.log.navigations.length, env.log.warnings], [1, 1, []], '[clicks, navigations, warnings] later');
    });

    await check(`${a.name}: "Now" moves on at once and "\u2715" cancels, by finger, mouse and Apple Pencil, without double firing`, () => {
      for (const kind of POINTERS) {
        let tb = atTheEnd(a, (env) => nextLink(env));
        playToEnd(tb);
        tb.env.advance(1500);
        tap(tb, tb.now, kind);
        assertEqual([tb.countdown(), tb.env.log.clicks.length, !!flagOf(tb.env)], [null, 1, true], `${kind.name}, Now: [toast, clicks, flag]`);
        tap(tb, tb.now, kind, 40); // a quick second tap while the toast fades out
        tb.env.advance(6000);
        assertEqual([tb.env.log.clicks.length, !!flagOf(tb.env)], [1, true], `${kind.name}, Now twice: [clicks, flag]`);

        tb = atTheEnd(a, (env) => nextLink(env));
        playToEnd(tb);
        tb.env.advance(4900);
        const p = press(tb, tb.cancel, kind.type); // pressing it stops the clock, even just before 0
        tb.env.advance(300);
        assertEqual([tb.countdown(), tb.env.log.clicks.length], [null, 0], `${kind.name}, cancel pressed: [toast, clicks]`);
        p.release();
        if (kind.click) p.click();
        tb.env.advance(9000);
        assertEqual([tb.countdown(), tb.env.log.clicks.length, tb.env.session.size, tb.playing()], [null, 0, 0, false], `${kind.name}, cancel: [toast, clicks, session keys, playing]`);
      }
      const tb = atTheEnd(a, (env) => nextLink(env));
      playToEnd(tb);
      click(tb.env, 'Cancel'); // VoiceOver
      assertEqual(tb.countdown(), null, 'click only: cancel');
      playToEnd(tb);
      click(tb.env, TITLE);
      assertEqual(tb.env.log.clicks.length, 1, 'click only: Now');
    });

    await check(`${a.name}: touching the page or the toast, any toolbar control, scrolling up, leaving or playing cancels the countdown`, () => {
      const ways = {
        'page touch': (tb) => touchPage(tb),
        'page mouse click': (tb) => tb.fire(tb.env.document.body, 'pointerdown', { pointerType: 'mouse' }),
        'toast text': (tb) => tap(tb, tb.toast.childNodes[0], POINTERS[0]),
        'speed +': (tb) => tap(tb, tb.plus, POINTERS[0]),
        'speed preset (VoiceOver)': (tb) => click(tb.env, 'Fast (2.0x)'),
        More: (tb) => tap(tb, tb.more, POINTERS[0]),
        'Auto-Next switch': (tb) => tap(tb, tb.autoNext, POINTERS[0]),
        Collapse: (tb) => tap(tb, findButton(tb.env, 'Collapse'), POINTERS[0]),
        'speed label': (tb) => tap(tb, tb.label, POINTERS[0]),
        grip: (tb) => tap(tb, tb.grip, POINTERS[0]),
        'pencil on the bar': (tb) => tap(tb, tb.bar, POINTERS[3]),
        'scroll up 60 px': (tb) => { scrollWindow(tb.env, 4940); tb.env.frame(); },
        'page hidden': (tb) => { tb.env.document.hidden = true; tb.fire(tb.env.document, 'visibilitychange', { bubbles: false }); },
        pagehide: (tb) => tb.fire(tb.env.windowTarget, 'pagehide', { bubbles: false }),
        'navigation elsewhere': (tb) => tb.env.sandbox.history.pushState(null, '', '/other')
      };
      for (const [how, act] of Object.entries(ways)) {
        const tb = atTheEnd(a, (env) => nextLink(env));
        playToEnd(tb);
        tb.env.advance(2500);
        assert(tb.countdown(), `${how}: no countdown`);
        act(tb);
        assertEqual(tb.countdown(), null, `${how}: toast`);
        runFor(tb, 8000);
        assertEqual([tb.env.log.clicks.length, tb.env.log.navigations, tb.env.session.size, tb.playing()], [0, [], 0, false], `${how}: [clicks, navigations, session keys, playing]`);
        assertEqual(tb.env.log.warnings, [], `${how}: warnings`);
      }
      // Playing again closes the toast; a tiny upward jitter does not
      const tb = atTheEnd(a, (env) => nextLink(env));
      playToEnd(tb);
      tb.inst.toggle();
      assertEqual([tb.playing(), tb.countdown()], [true, null], 'play: [playing, toast]');
      playToEnd(tb);
      scrollWindow(tb.env, 4980);
      tb.env.frame();
      assertEqual(tb.countdown(), 'Next in 5s', 'toast after a 20 px jitter');
    });

    await check(`${a.name}: a page that changes during the countdown is looked at again (late images, a removed or disabled link)`, () => {
      // Lazy-loaded images make the page longer: this was not the end, so keep reading
      let tb = atTheEnd(a, (env) => nextLink(env));
      playToEnd(tb);
      tb.env.advance(1500);
      tb.env.document.documentElement.scrollHeight += 3000;
      tb.env.advance(1000);
      assertEqual([tb.countdown(), tb.playing(), tb.env.log.clicks.length], [null, true, 0], 'page grew: [toast, playing, clicks]');
      tb.inst.toggle();
      // The link was disabled meanwhile: End, no click
      let link = null;
      tb = atTheEnd(a, (env) => { link = nextLink(env); });
      playToEnd(tb);
      link.setAttribute('aria-disabled', 'true');
      tb.env.advance(5100);
      assertEqual([tb.text(), tb.env.log.clicks.length, tb.env.session.size], ['End', 0, 0], 'disabled: [label, clicks, session keys]');
      // A re-rendered link: the new element is clicked
      tb = atTheEnd(a, (env) => { link = nextLink(env); });
      playToEnd(tb);
      link.remove();
      const fresh = nextLink(tb.env);
      tb.env.advance(5100);
      assert(tb.env.log.clicks.length === 1 && tb.env.log.clicks[0] === fresh, 're-rendered: stale element clicked');
    });

    await check(`${a.name}: the toast sits at the bottom, or in the next free spot when the toolbar is there, and always on screen`, () => {
      const place = (bar, size = [198, 44], screen = [390, 844]) => {
        const tb = atTheEnd(a, (env) => {
          nextLink(env);
          Object.assign(env.sandbox, { innerWidth: screen[0], innerHeight: screen[1], pageYOffset: 5844 - screen[1] });
        });
        tb.wrap._rect = bar;
        tb.toast._rect = at(0, 0, ...size);
        playToEnd(tb);
        assert(tb.countdown(), 'no countdown');
        return at(...px(tb.toast), ...size);
      };
      assertEqual([place(at(8, 8, 374, 50)).left, place(at(8, 8, 374, 50)).top], [96, 772], 'toolbar at the top');
      const top = place(at(8, 766, 374, 50));
      assertEqual([top.left, top.top], [96, 16], 'toolbar at the bottom');
      const tall = at(158, 8, 73, 828);
      const beside = place(tall, [140, 44]);
      assertEqual([beside.left, beside.top, overlaps(beside, tall)], [8, 772, false], 'toolbar down the middle');
      const small = place(at(4, 4, 232, 142), [198, 44], [240, 150]);
      assert(small.left >= 8 && small.right <= 232 && small.top >= 8 && small.bottom <= 142, `tiny screen: off screen (${small.left},${small.top})`);
      // Collapsed toolbar: same countdown
      const tb = atTheEnd(a, (env) => nextLink(env), { collapsed: true });
      assertEqual(playToEnd(tb), 'Next in 5s', 'collapsed toolbar');
      assertNoBadValues(tb.env);
    });
  }

  // ---- Auto-Resume across page loads ----
  const armed = (env) => env.session.set(RESUME_KEY, JSON.stringify({ ts: env.dateNow() }));
  for (const a of artifacts) {
    // A page opened with the given raw flag already in sessionStorage
    const openWith = (flag, setup, settings) => openToolbar(a, settings, (env) => {
      windowPage(env);
      env.setUrl('/read/chapter-2');
      if (flag !== undefined) env.session.set(RESUME_KEY, typeof flag === 'function' ? flag(env) : flag);
      if (setup) setup(env);
    });
    const fresh = (env) => JSON.stringify({ ts: env.dateNow() });

    await check(`${a.name}: a valid flag is removed at once and starts smooth scrolling after about 1 second`, () => {
      const tb = openWith(fresh);
      const { env } = tb;
      assertEqual([env.session.size, tb.playing()], [0, false], '[session keys, playing] right after opening');
      env.advance(900);
      env.frame();
      assertEqual([tb.playing(), env.sandbox.pageYOffset], [false, 0], '[playing, scroll] during the settle delay');
      for (let i = 0; i < 12 && !tb.playing(); i++) env.frame();
      assert(tb.playing(), 'did not resume about 1 s after opening');
      // Eases in like Play does: the first frames are slower than the later ones
      const travel = (frames) => {
        const y = env.sandbox.pageYOffset;
        for (let i = 0; i < frames; i++) env.frame();
        return env.sandbox.pageYOffset - y;
      };
      const first = travel(8);
      travel(60);
      const later = travel(8);
      assert(first > 0 && later > first * 1.3, `no ease-in: ${first} px, then ${later} px`);
      assert(tb.playing(), 'stopped again');
      assertEqual([tb.writes(), env.log.warnings], [0, []], '[localStorage writes, warnings]');
      // Used up: opening the next page (or refreshing) does not start again
      const again = nextPage(env, a, { later: 1000 });
      assertEqual(runFor(again, 3000), null, 'resumed twice from one flag');
    });

    await check(`${a.name}: no flag, an expired flag, or an invalid one never starts scrolling and is cleaned up`, () => {
      const cases = [
        ['no flag', undefined],
        ['15.1 s old', (env) => JSON.stringify({ ts: env.dateNow() - 15100 })],
        ['an hour old', (env) => JSON.stringify({ ts: env.dateNow() - 3600000 })],
        ['from the future', (env) => JSON.stringify({ ts: env.dateNow() + 60000 })],
        ['no timestamp', '{}'], ['string timestamp', (env) => JSON.stringify({ ts: String(env.dateNow()) })],
        ['null', 'null'], ['number', '5'], ['empty', ''], ['invalid JSON', '{oops']
      ];
      for (const [name, flag] of cases) {
        const tb = openWith(flag);
        assertEqual(tb.env.session.size, 0, `${name}: flag left behind`);
        assertEqual(runFor(tb, 3000), null, `${name}: started scrolling`);
        assertEqual([tb.env.sandbox.pageYOffset, tb.env.log.warnings], [0, []], `${name}: [scroll, warnings]`);
      }
      const almost = openWith((env) => JSON.stringify({ ts: env.dateNow() - 14500 }));
      assert(runFor(almost, 1500) !== null, '14.5 s old: still valid, but did not resume');
    });

    await check(`${a.name}: a touch, a toolbar press, Play, the wheel or a hidden page during the settle delay cancels Auto-Resume`, () => {
      const ways = {
        'page touch': (tb) => { touchPage(tb); touchPage(tb, 'touchend'); },
        'a touch that began before the toolbar opened': (tb) => { touchPage(tb, 'touchmove'); touchPage(tb, 'touchend'); },
        'page mouse press': (tb) => tb.fire(tb.env.document.body, 'pointerdown', { pointerType: 'mouse' }),
        wheel: (tb) => tb.fire(tb.env.windowTarget, 'wheel', { bubbles: false }),
        'toolbar button': (tb) => tap(tb, tb.plus, POINTERS[0]),
        'toolbar button (VoiceOver)': (tb) => click(tb.env, 'More settings'),
        'pencil on the grip': (tb) => tap(tb, tb.grip, POINTERS[3]),
        'Play, then Pause': (tb) => { tb.inst.toggle(); tb.inst.toggle(); },
        'page hidden': (tb) => {
          tb.env.document.hidden = true;
          tb.fire(tb.env.document, 'visibilitychange', { bubbles: false });
          tb.env.document.hidden = false;
          tb.fire(tb.env.document, 'visibilitychange', { bubbles: false });
        }
      };
      for (const [how, act] of Object.entries(ways)) {
        const tb = openWith(fresh);
        tb.env.advance(500);
        act(tb);
        assertEqual([runFor(tb, 12000), tb.env.session.size], [null, 0], `${how}: [started after, session keys]`);
      }
    });

    await check(`${a.name}: a page that is still loading is waited for; a page too short to scroll is not skipped`, () => {
      let tb = openWith(fresh, (env) => windowPage(env, { scrollHeight: 844 }));
      assertEqual(runFor(tb, 4000), null, 'started before there was anything to scroll');
      tb.env.document.documentElement.scrollHeight = 5844; // the images arrive after 4 s
      const started = runFor(tb, 1000);
      assert(started !== null && started <= 600, `started ${started} ms after the content arrived`);
      runFor(tb, 500);
      assert(tb.env.sandbox.pageYOffset > 0, 'not scrolling');
      // Never gets longer: a normal End, and Auto-Next must not run through short or empty pages
      tb = openWith(fresh, (env) => {
        windowPage(env, { scrollHeight: 844 });
        addTo(env, 'a', { href: '/read/chapter-3' }, 'Next Chapter');
      }, { autoNext: true });
      assert(runFor(tb, 9800) !== null, 'gave up without trying');
      assertEqual([tb.playing(), tb.text(), tb.countdown()], [false, 'End', null], 'short page: [playing, label, countdown]');
      tb.env.advance(7000);
      assertEqual(tb.env.log.clicks.length, 0, 'short page: clicks');
      // Asking for it with Play works
      assertEqual(playToEnd(tb), 'Next in 5s', 'short page, Play pressed');
    });

    await check(`${a.name}: blocked storage: Auto-Next still navigates, nothing resumes and nothing breaks`, () => {
      for (const storage of ['getItemThrows', 'accessThrows', 'absent']) {
        if (a.mode === 'auto') continue; // the userscript never opens without localStorage
        const env = createEnv({ storage, url: '/read/chapter-1' });
        windowPage(env, { top: 5000 });
        const link = nextLink(env);
        runIn(env, a.code, a.name);
        click(env, 'Auto-Next'); // in memory only
        env.instance().toggle();
        for (let i = 0; i < 60; i++) env.frame();
        env.advance(5100);
        assert(env.log.clicks[0] === link, `${storage}: next link not clicked`);
        env.sandbox.history.pushState(null, '', '/read/chapter-2');
        env.advance(3000);
        assertEqual(env.log.warnings, [], `${storage}: warnings`);
      }
    });

    // ---- Auto-Resume within a single-page app ----
    await check(`${a.name}: SPA: after an automatic transition the next chapter resumes by itself, again and again`, () => {
      for (const how of ['pushState in the click', 'pushState 800 ms later', 'page world (unseen by the history hooks)', '<button>', 'Now']) {
        let chapter = 1;
        const tb = openToolbar(a, { autoNext: true, speed: 10 }, (env) => {
          windowPage(env, { top: 4500 });
          env.setUrl('/read/chapter-1');
          const go = () => {
            chapter++;
            const url = `/read/chapter-${chapter}`;
            node.setAttribute('href', `/read/chapter-${chapter + 1}`);
            if (how.startsWith('page world')) env.setUrl(url);
            else env.sandbox.history.pushState(null, '', url);
            env.sandbox.pageYOffset = 0;
          };
          const node = addTo(env, how === '<button>' ? 'button' : 'a', { href: '/read/chapter-2' }, 'Next Chapter',
            { action: () => (how === 'pushState 800 ms later' ? env.sandbox.setTimeout(go, 800) : go()) });
        });
        const { env } = tb;
        for (let n = 1; n <= 3; n++) {
          assertEqual(playToEnd(tb), 'Next in 5s', `${how}: chapter ${n} countdown`);
          if (how === 'Now') tap(tb, tb.now, POINTERS[n % POINTERS.length]);
          else env.advance(5050);
          assertEqual(env.log.clicks.length, n, `${how}: clicks after chapter ${n}`);
          const started = runFor(tb, 2600);
          assertEqual([chapter, env.sandbox.location.pathname], [n + 1, `/read/chapter-${n + 1}`], `${how}: chapter`);
          assert(started !== null && started >= 900, `${how}: chapter ${n + 1} resumed after ${started} ms`);
          assertEqual(env.session.size, 0, `${how}: flag left behind`);
          assert(env.sandbox.pageYOffset > 0, `${how}: chapter ${n + 1} is not scrolling`);
        }
        assertEqual([tb.writes(), env.log.warnings], [0, []], `${how}: [writes, warnings]`);
        tb.inst.destroy();
        assertEqual([env.timers.size, env.rafs.size, env.activeListeners()], [0, 0, 0], `${how}: [timers, frames, listeners] after destroy`);
      }
    });

    await check(`${a.name}: SPA: own navigation, Back, a touch while waiting, or a link that leads nowhere never resumes`, () => {
      const start = () => {
        const tb = atTheEnd(a, (env) => addTo(env, 'button', {}, 'Next Chapter'));
        playToEnd(tb);
        tb.env.advance(5050);
        assertEqual([tb.env.log.clicks.length, tb.env.session.size], [1, 1], '[clicks, session keys] after the countdown');
        return tb;
      };
      const arrive = (tb, url = '/read/chapter-2') => {
        tb.env.sandbox.pageYOffset = 0;
        tb.env.sandbox.history.pushState(null, '', url);
      };
      // The user opens another chapter without Auto-Next
      let tb = atTheEnd(a);
      arrive(tb);
      assertEqual(runFor(tb, 3000), null, 'own navigation');
      // Touching the page (or toolbar) while the next chapter loads takes over
      for (const [how, act] of [['touch', (t) => touchPage(t)], ['toolbar', (t) => tap(t, t.minus, POINTERS[0])], ['close', (t) => t.inst.destroy()]]) {
        tb = start();
        act(tb);
        assertEqual(tb.env.session.size, 0, `${how} while loading: flag left behind`);
        if (how !== 'close') {
          touchPage(tb, 'touchend');
          arrive(tb);
          assertEqual(runFor(tb, 3000), null, `${how} while loading`);
        }
      }
      // Back to an earlier chapter while the next one loads (the page is at its top, so it could scroll)
      tb = start();
      tb.env.sandbox.pageYOffset = 0;
      tb.env.popTo('/read/chapter-0');
      assertEqual([runFor(tb, 12000), tb.env.session.size], [null, 0], 'Back while loading: [started after, session keys]');
      // ...or during the settle delay, to the chapter that was left or one before it
      for (const url of ['/read/chapter-1', '/read/chapter-0']) {
        tb = start();
        arrive(tb);
        tb.env.advance(400);
        tb.env.popTo(url);
        assertEqual(runFor(tb, 12000), null, `Back to ${url} during the settle delay`);
      }
      // The site redirects right after the transition: resume once the final address has settled
      tb = start();
      arrive(tb);
      tb.env.advance(600);
      tb.env.sandbox.history.replaceState(null, '', '/read/chapter-2/part-1');
      const started = runFor(tb, 2000);
      assert(started !== null && started >= 900, `redirect: resumed after ${started} ms`);
      // ...but not when the redirect leads back to the same chapter (it was the last one)
      tb = start();
      arrive(tb);
      tb.env.advance(300);
      tb.env.sandbox.history.replaceState(null, '', '/read/chapter-1/');
      assertEqual(runFor(tb, 12000), null, 'redirected back to the same chapter');
      // Nothing happens after the click: the flag expires here and is removed
      tb = start();
      tb.env.advance(14000);
      assertEqual(tb.env.session.size, 1, 'flag removed too early');
      tb.env.advance(1500);
      assertEqual([tb.env.session.size, tb.playing()], [0, false], 'dead link: [session keys, playing] after 15 s');
      arrive(tb);
      assertEqual(runFor(tb, 3000), null, 'dead link, own navigation later');
    });

    await check(`${a.name}: SPA: while the old chapter is still on screen nothing is skipped, then the new one resumes`, () => {
      const tb = atTheEnd(a, (env) => addTo(env, 'button', {}, 'Next Chapter'));
      const { env } = tb;
      playToEnd(tb);
      env.advance(5050);
      env.sandbox.history.pushState(null, '', '/read/chapter-2'); // the page swaps its content only 3 s later
      assertEqual(runFor(tb, 3000), null, 'started on the old chapter');
      env.sandbox.pageYOffset = 0;
      scrollWindow(env);
      assert(runFor(tb, 1000) !== null, 'did not resume on the new chapter');
      assertEqual([env.log.clicks.length, tb.countdown()], [1, null], '[clicks, countdown]');
    });

    await check(`${a.name}: Safari refusing Wake Lock on a resumed page is harmless; the next touch asks again`, async () => {
      const tb = openWith(fresh);
      let allowed = false;
      let requests = 0;
      tb.env.sandbox.navigator.wakeLock = {
        request() {
          requests++;
          return allowed ? Promise.resolve({ release: () => Promise.resolve(), addEventListener() {} }) : Promise.reject(new Error('NotAllowedError (test)'));
        }
      };
      runFor(tb, 1300);
      await flush();
      assert(tb.playing() && requests === 1, `not playing with one request (${requests})`);
      allowed = true;
      for (let i = 0; i < 2; i++) {
        touchPage(tb);
        touchPage(tb, 'touchend');
        await flush();
        tb.env.advance(400); // not a double tap
      }
      assertEqual([requests, tb.playing(), tb.env.log.warnings], [2, true, []], '[requests, playing, warnings]');
      tb.inst.toggle();
    });
  }

  await check(`${USERSCRIPT_FILE}: full-page chain: chapter 1 -> 2 -> last chapter, resuming on each page and stopping at the end`, () => {
    const a = userscriptArtifact;
    const tb = atTheEnd(a, (env) => nextLink(env));
    playToEnd(tb);
    tb.env.advance(5050);
    // Leaving the page hides it: that must not take the flag away
    tb.fire(tb.env.windowTarget, 'pagehide', { bubbles: false });
    tb.env.document.hidden = true;
    tb.fire(tb.env.document, 'visibilitychange', { bubbles: false });
    assert(flagOf(tb.env), 'flag lost while leaving the page');

    const two = nextPage(tb.env, a, { later: 1200, build: (env) => addTo(env, 'a', { href: '/read/chapter-3', class: 'btn next_page' }, 'Next') });
    assertEqual([two.env.session.size, two.playing()], [0, false], 'chapter 2: [session keys, playing] on load');
    const started = runFor(two, 1500);
    assert(started >= 950 && started <= 1200, `chapter 2 resumed after ${started} ms`);
    two.env.sandbox.pageYOffset = 4950;
    for (let i = 0; i < 200 && two.playing(); i++) two.env.frame();
    two.env.advance(5100);
    assertEqual(two.env.log.navigations.map((n) => n.url), ['https://example.test/read/chapter-3'], 'chapter 2 navigations');

    // The last chapter's Next link points to itself
    const three = nextPage(two.env, a, { url: '/read/chapter-3', build: (env) => addTo(env, 'a', { href: '/read/chapter-3/', class: 'btn next_page' }, 'Next') });
    assert(runFor(three, 1500) !== null, 'last chapter did not resume');
    three.env.sandbox.pageYOffset = 4950;
    for (let i = 0; i < 200 && three.playing(); i++) three.env.frame();
    three.env.advance(8000);
    assertEqual([three.playing(), three.env.log.clicks.length, three.env.session.size], [false, 0, 0], 'last chapter: [playing, clicks, session keys]');
    // Refresh and Back later: paused
    for (const url of ['/read/chapter-3', '/read/chapter-2']) {
      assertEqual(runFor(nextPage(three.env, a, { url, later: 3000 }), 3000), null, `reopening ${url}`);
    }
  });
  await check(`${USERSCRIPT_FILE}: no reload loop when a last-chapter button or a redirect reloads the same page, or on Back / refresh before the next page opened`, () => {
    for (const url of ['/read/chapter-1', '/read/chapter-1/', '/read/chapter-1?retry=1']) {
      const tb = atTheEnd(userscriptArtifact, (env) => addTo(env, 'button', {}, 'Next Chapter'));
      playToEnd(tb);
      tb.env.advance(5050);
      assert(flagOf(tb.env), 'no flag written');
      const again = nextPage(tb.env, userscriptArtifact, { url, build: (env) => addTo(env, 'button', {}, 'Next Chapter') });
      assertEqual([runFor(again, 12000), again.env.session.size, again.env.log.clicks.length], [null, 0, 0], `${url}: [started after, session keys, clicks]`);
    }
  });
  await check(`${USERSCRIPT_FILE}: Silent Start still applies to a resumed page (dimmed, collapsed), and nothing is saved`, () => {
    const stored = JSON.stringify(Object.assign(JSON.parse(pinnedFresh), { autoNext: true }));
    const tb = openStored(userscriptArtifact, stored, (env) => { windowPage(env); armed(env); });
    assert(runFor(tb, 1500) !== null, 'did not resume');
    assertEqual([tb.wrap.classList.contains('collapsed'), tb.wrap.classList.contains('dim'), tb.writes()], [true, true, 0], '[collapsed, dim, writes]');
  });
  await check(`${USERSCRIPT_FILE}: on a site without Auto-Open it does not even look at sessionStorage`, () => {
    for (const stored of [undefined, JSON.stringify(Object.assign({}, v200, { autoOpen: false, autoNext: true }))]) {
      const env = createEnv({ stored });
      armed(env);
      runIn(env, userscript, USERSCRIPT_FILE);
      assertEqual([env.log.sessionAccess, env.log.documentAccess, env.session.size, !!env.host()], [0, 1, 1, false], '[sessionStorage accesses, document accesses (its presence signal), session keys, toolbar]');
    }
  });

  // =========================================================================
  // v2.1.1
  // =========================================================================
  const FAST = [2, 5, 10];
  const ONE_FRAME = (speed) => 360 / 1.75 * speed / 60; // Distance scrolled in one 60 Hz frame: 6.9 px at 2.0x
  const PEN = POINTERS[2];
  const HALVES = [['Play / Pause', 'miniPlay'], ['Expand', 'miniExpand']];
  const PILL = [52, 86];

  // A collapsed toolbar on a long page, with the real geometry: a 52x86 pill (Play 50x50 above Expand 50x34) or the
  // expanded bar, wherever the script puts it. `play` scrolls until the start easing is over.
  function pillAt(a, { x = 100, y = 300, speed = 2, play = false, bar = [280, 92], screen, collapsed = true, layout } = {}) {
    const tb = openToolbar(a, { x, y, speed, collapsed, layout: layout || 'horizontal' }, (env) => {
      if (screen) Object.assign(env.sandbox, { innerWidth: screen[0], innerHeight: screen[1] });
      windowPage(env, { scrollHeight: 500000, top: 1000 });
      env.layout = (node) => {
        const wrap = node.closest('.wrap');
        if (!wrap) return null;
        const small = wrap.classList.contains('collapsed');
        const box = (dx, dy, w, h) => at((parseFloat(wrap.style.left) || 0) + dx, (parseFloat(wrap.style.top) || 0) + dy, w, h);
        if (node === wrap) return box(0, 0, ...(small ? PILL : bar));
        if (node.classList.contains('mini-play')) return small ? box(1, 1, 50, 50) : at(0, 0, 0, 0);
        if (node.classList.contains('mini-expand')) return small ? box(1, 51, 50, 34) : at(0, 0, 0, 0);
        return null;
      };
    });
    tb.center = (node) => {
      const r = node.getBoundingClientRect();
      return [r.left + r.width / 2, r.top + r.height / 2];
    };
    // How far the page scrolls during `n` frames
    tb.scrolls = (n = 10) => {
      const from = tb.env.sandbox.pageYOffset;
      for (let i = 0; i < n; i++) tb.env.frame();
      return tb.env.sandbox.pageYOffset - from;
    };
    tb.press = (node, type) => press(tb, node, type, ...tb.center(node));
    tb.tap = (node, kind) => { // Like tap(), in the middle of the node
      const p = tb.press(node, kind.type);
      tb.env.advance(80);
      p.release();
      if (kind.click) p.click();
    };
    if (play) {
      tb.inst.toggle();
      tb.scrolls(50);
      assert(tb.scrolls() > 0, 'not scrolling');
    }
    return tb;
  }
  // The tap of `node` had its effect, exactly once
  const tapped = (tb, node, before, what) => {
    const play = node === tb.miniPlay;
    assertEqual([tb.playing(), tb.collapsed()], play ? [!before, true] : [before, false], `${what}: [playing, collapsed]`);
  };

  section('16. Runtime: v2.1.1 mini pill and Apple Pencil taps at high speed');
  await check('the mini pill is one frosted-glass capsule, vertical in both layouts: Play / Pause with the ring, a divider, Expand', () => {
    const rules = cssRules(source);
    const has = (sel, ...decls) => decls.forEach((d) => assert((rules.get(sel) || '').includes(d), `CSS rule "${sel}" must contain "${d}"`));
    const size = (sel, prop) => parseFloat((new RegExp(`(?:^|[ ;])${prop}: ([\\d.]+)px`).exec(rules.get(sel) || '') || [])[1]);
    has('.mini', 'display: none', 'flex-direction: column', 'border-radius: 999px', 'rgba(24, 24, 28,', '-webkit-backdrop-filter: blur(20px) saturate(170%)', '; backdrop-filter: blur(20px) saturate(170%)', 'touch-action: none');
    has('.wrap.collapsed .mini', 'display: flex');
    has('.wrap.collapsed .bar', 'display: none');
    has('.mini button', 'touch-action: none', 'background: transparent');
    has('.mini button:active', 'transform: none'); // The pill stays one piece: its halves do not shrink when pressed
    const height = size('.mini .mini-play', 'height') + size('.mini .mini-expand', 'height') + 2;
    assert(size('.mini', 'width') >= 50 && size('.mini', 'width') <= 54, `pill width ${size('.mini', 'width')}px`);
    assert(height >= 82 && height <= 90, `pill height ${height}px`);
    assertEqual(size('.mini button', 'width'), size('.mini', 'width') - 2, 'button width: the full pill inside its border');
    assertEqual([size('.wrap .mini .sep', 'top'), size('.wrap .mini .sep', 'height')], [size('.mini .mini-play', 'height'), 1], 'divider [top, height]');
    has('.wrap .mini .sep', 'position: absolute', 'margin: 0', 'pointer-events: none'); // No dead spot between the halves
    for (const sel of rules.keys()) assert(!/is-vertical.*mini/.test(sel), `"${sel}": the pill must look the same in both layouts`);
    has('.wrap.is-playing .mini-play', '#30d158');
    has('.wrap.is-playing .ra', '#30d158');
    has('.wrap.dim', 'opacity: .25');
    for (const sel of ['.ring', '.rt', '.ra', '.i-play', '.i-pause']) assert(!/pointer-events: (?!none)/.test(rules.get(sel) || ''), `"${sel}" must not take pointer events`);

    const env = createEnv({ stored: enabled });
    runIn(env, source, SOURCE_FILE);
    const nodes = descendants(env.host().shadow);
    const mini = nodes.find((n) => n.classList.contains('mini'));
    assertEqual(classesOf(mini), ['mini-play', 'mini-expand', 'sep'], 'pill children');
    const [play, expand] = mini.childNodes;
    assertEqual([play, expand].map((b) => [b.localName, b.getAttribute('type'), b.getAttribute('aria-label'), b.getAttribute('aria-pressed')]),
      [['button', 'button', 'Play', 'false'], ['button', 'button', 'Expand controls', null]], 'buttons [tag, type, label, pressed]');
    const pathOf = (b) => b.childNodes[0].childNodes[0].getAttribute('d');
    const collapse = nodes.find((n) => n.classList.contains('collapse'));
    assert(pathOf(expand) && pathOf(expand) !== pathOf(collapse), 'the Expand icon must differ from the Collapse icon');
    const [track, arc] = play.childNodes[2].childNodes;
    const r = parseFloat(arc.getAttribute('r'));
    assertEqual([track.getAttribute('r'), arc.getAttribute('cx'), arc.getAttribute('cy')], [String(r), '25', '25'], 'ring [track radius, center]');
    assert(r + 1 <= 24, `the ring (r = ${r}) touches the border of the pill`);
    assert(Math.abs(parseFloat(arc.getAttribute('stroke-dasharray')) - 2 * Math.PI * r) < 0.01, 'the dash length is not the circumference');
  });

  for (const a of artifacts) {
    // ---- the two buttons ----
    await check(`${a.name}: Play / Pause on the pill toggles playback at once, once per tap, without expanding or saving (finger, mouse, Apple Pencil)`, () => {
      for (const kind of POINTERS) {
        for (const wait of kind.click ? [0, 60, 300, 600] : [0]) { // Safari may send the click late
          const tb = pillAt(a);
          for (let n = 1; n <= 4; n++) {
            const on = n % 2 === 1;
            const what = `${kind.name}, click after ${wait} ms, tap ${n}`;
            const p = tb.press(tb.miniPlay, kind.type);
            tb.env.advance(70);
            p.release();
            if (kind.type === 'pen') assertEqual(tb.playing(), on, `${what}: playing right on release`);
            tb.env.advance(wait);
            if (kind.click) p.click();
            assertEqual([tb.playing(), tb.collapsed()], [on, true], `${what}: [playing, collapsed]`);
            assertEqual([tb.miniPlay.getAttribute('aria-label'), tb.miniPlay.getAttribute('aria-pressed')], [on ? 'Pause' : 'Play', String(on)], `${what}: [aria-label, aria-pressed]`);
            assertEqual(tb.scrolls() > 0, on, `${what}: page scrolls`);
            tb.env.advance(200);
          }
          assertEqual([tb.writes(), tb.env.log.warnings], [0, []], `${kind.name}: [writes, warnings]`);
        }
      }
    });

    await check(`${a.name}: Expand on the pill opens the toolbar and leaves playback as it is (finger, mouse, Apple Pencil)`, () => {
      for (const kind of POINTERS) {
        for (const play of [false, true]) {
          const what = `${kind.name}, ${play ? 'playing' : 'paused'}`;
          const tb = pillAt(a, { play });
          tb.tap(tb.miniExpand, kind);
          tapped(tb, tb.miniExpand, play, what);
          assertEqual([tb.env.saved().collapsed, tb.writes(), tb.speed()], [false, 1, 2], `${what}: [saved collapsed, writes, speed]`);
          assertEqual(tb.scrolls(20) > 0, play, `${what}: page scrolls`);
          assertEqual(tb.miniExpand.getAttribute('aria-label'), 'Expand controls', `${what}: aria-label`);
        }
      }
    });

    await check(`${a.name}: VoiceOver / keyboard clicks work on both halves; a double tap on the page still plays and pauses`, () => {
      const tb = pillAt(a);
      const only = (node) => tb.fire(node, 'click', {});
      only(tb.miniPlay);
      assertEqual([tb.playing(), tb.collapsed(), tb.scrolls() > 0], [true, true, true], 'Play: [playing, collapsed, scrolls]');
      only(tb.miniPlay);
      assertEqual([tb.playing(), tb.collapsed()], [false, true], 'Pause: [playing, collapsed]');
      for (const on of [true, false]) {
        for (let i = 0; i < 2; i++) {
          touchPage(tb);
          tb.env.advance(40);
          touchPage(tb, 'touchend');
          tb.env.advance(80);
        }
        assertEqual([tb.playing(), tb.collapsed()], [on, true], 'double tap: [playing, collapsed]');
        tb.env.advance(500);
      }
      only(tb.miniExpand);
      assertEqual([tb.playing(), tb.collapsed()], [false, false], 'Expand: [playing, collapsed]');
    });

    // ---- dragging ----
    await check(`${a.name}: dragging either half (or the pill's edge) moves the pill as one, never taps, and freezes then eases scrolling`, () => {
      for (const kind of POINTERS) {
        for (const part of ['miniPlay', 'miniExpand', 'mini', 'wrap']) {
          for (const play of [false, true]) {
            const what = `${kind.name}, ${part}, ${play ? 'playing' : 'paused'}`;
            const tb = pillAt(a, { play });
            const cruise = play ? tb.scrolls(10) : 0;
            const [x, y] = tb.center(tb.miniPlay);
            const p = press(tb, tb[part], kind.type, x, y);
            tb.env.advance(120); // the page has come to rest
            p.move(x, y);
            p.move(x + 30, y - 40);
            assertEqual([tb.pos(), tb.wrap.classList.contains('dragging')], [[130, 260], true], `${what}: [position, dragging]`);
            assert(tb.fire(tb[part], 'touchmove', {}).defaultPrevented, `${what}: touchmove not blocked`);
            assertEqual(tb.scrolls(20), 0, `${what}: scrolled while dragging`);
            p.move(x + 60, y - 80);
            p.release();
            if (kind.click) p.click();
            tb.env.advance(30);
            if (kind.click) p.click(); // a late one, too
            assertEqual([tb.playing(), tb.collapsed(), tb.wrap.classList.contains('dragging')], [play, true, false], `${what}: [playing, collapsed, dragging] after the drag`);
            const saved = tb.env.saved();
            assertEqual([saved.x, saved.y, saved.collapsed, tb.writes()], [160, 220, true, 1], `${what}: saved [x, y, collapsed], writes`);
            const first = tb.scrolls(5);
            const later = tb.scrolls(40) && tb.scrolls(10);
            if (play) assert(first < cruise / 2 && Math.abs(later - cruise) <= 3, `${what}: scrolling must ease back in (cruise ${cruise}, first 5 frames ${first}, later ${later})`);
            else assertEqual([first, later], [0, 0], `${what}: scrolled while paused`);
            // A tap right after the drag is a new press: it must work
            const q = pillAt(a, { play });
            const d = q.press(q[part], kind.type);
            d.move(x + 60, y - 80);
            d.release();
            q.env.advance(100);
            q.tap(q.miniPlay, kind);
            assertEqual(q.playing(), !play, `${what}: a tap 100 ms after a drag`);
          }
        }
      }
    });

    await check(`${a.name}: a drag stays inside the screen edges`, () => {
      const tb = pillAt(a, { play: true });
      const p = tb.press(tb.miniExpand, 'pen');
      for (const [dx, dy, x, y] of [[2000, 2000, 390 - 52 - 8, 844 - 86 - 8], [-2000, -2000, 8, 8]]) {
        p.move(100 + dx, 300 + dy);
        assertEqual(tb.pos(), [x, y], 'position');
      }
      p.release();
      assertEqual([tb.env.saved().x, tb.env.saved().y], [8, 8], 'saved position');
    });

    // ---- scroll freeze ----
    await check(`${a.name}: at 2.0x, 5.0x and 10.0x, an Apple Pencil press on either half stops the page at once and the release frees it before the action`, () => {
      for (const speed of [0.5, 1, ...FAST]) {
        for (const kind of POINTERS) {
          for (const [name, key] of HALVES) {
            const what = `${speed}x, ${kind.name}, ${name}`;
            const tb = pillAt(a, { speed, play: true });
            const p = tb.press(tb[key], kind.type);
            assertEqual(tb.scrolls(8), 0, `${what}: scrolled during the press`);
            // The freeze ends on window (capture phase), before any button sees the release
            const stop = (e) => { e._stopped = true; };
            tb.env.windowTarget.addEventListener('pointerup', stop, true);
            p.release();
            assert(tb.playing() && tb.scrolls(12) > 0, `${what}: still frozen when the release reaches the button`);
            tb.env.windowTarget.removeEventListener('pointerup', stop, true);

            const tb2 = pillAt(a, { speed, play: true });
            tb2.tap(tb2[key], kind);
            tapped(tb2, tb2[key], true, what);
            assertEqual(tb2.scrolls(20) > 0, key === 'miniExpand', `${what}: page scrolls after the tap`);
          }
          // Paused: a tap on Play scrolls from the next frames on
          const tb = pillAt(a, { speed });
          tb.tap(tb.miniPlay, kind);
          assert(tb.scrolls(20) > 0, `${speed}x, ${kind.name}: Play did not start scrolling`);
        }
      }
    });

    await check(`${a.name}: the freeze works for a custom scroll container too`, () => {
      let box = null;
      const tb = openToolbar(a, { collapsed: true, speed: 5 }, (env) => {
        windowPage(env, { scrollHeight: 844 });
        box = scrollBox(env, 90000, 800);
      });
      tb.inst.toggle();
      for (let i = 0; i < 40; i++) tb.env.frame();
      const p = press(tb, tb.miniPlay, 'pen');
      const top = box.scrollTop;
      assert(top > 0, 'not scrolling');
      for (let i = 0; i < 20; i++) tb.env.frame();
      assertEqual(box.scrollTop, top, 'container position during the press');
      p.release();
      assert(!tb.playing(), 'tap lost');
    });

    await check(`${a.name}: the page never stays frozen: release elsewhere, pointercancel, hidden page, pagehide, window blur, destroy()`, () => {
      const hide = (tb, hidden) => {
        tb.env.document.hidden = hidden;
        tb.fire(tb.env.document, 'visibilitychange', { bubbles: false });
      };
      const ways = {
        'release outside': (tb, ev) => tb.fire(tb.env.windowTarget, 'pointerup', Object.assign({}, ev, { clientX: 380, clientY: 800 })),
        'cancel outside': (tb, ev) => tb.fire(tb.env.windowTarget, 'pointercancel', ev),
        pointercancel: (tb, ev, node) => tb.fire(node, 'pointercancel', ev),
        'page hidden': (tb) => { hide(tb, true); hide(tb, false); },
        pagehide: (tb) => tb.fire(tb.env.windowTarget, 'pagehide', { bubbles: false }),
        blur: (tb) => tb.fire(tb.env.windowTarget, 'blur', { bubbles: false })
      };
      for (const [how, act] of Object.entries(ways)) {
        for (const type of ['pen', 'touch', 'mouse']) {
          for (const [name, key] of HALVES) {
            for (const drag of [false, true]) {
              const what = `${how}, ${type}, ${name}${drag ? ', dragging' : ''}`;
              const tb = pillAt(a, { speed: 5, play: true });
              const [x, y] = tb.center(tb[key]);
              const p = tb.press(tb[key], type);
              if (drag) p.move(x + 50, y);
              tb.env.advance(500); // too long for a cancelled press to count as a tap
              assertEqual(tb.scrolls(5), 0, `${what}: not frozen`);
              act(tb, { pointerId: p.id, pointerType: type, clientX: x, clientY: y }, tb[key]);
              assert(tb.scrolls(20) > 0, `${what}: page stays frozen`);
              assertEqual([tb.playing(), tb.collapsed()], [true, true], `${what}: [playing, collapsed]`);
              if (how.endsWith('outside')) continue;
              // The press is over: a late release does nothing, the position is kept, and the pill dims again
              assertEqual([tb.pos()[0], tb.wrap.classList.contains('dragging')], [drag ? 150 : 100, false], `${what}: [x, dragging]`);
              if (type === 'pen') p.release();
              assertEqual([tb.playing(), tb.collapsed()], [true, true], `${what}: a late release tapped: [playing, collapsed]`);
              tb.env.advance(3600);
              assert(tb.wrap.classList.contains('dim'), `${what}: never dims again`);
            }
          }
        }
      }
      for (const drag of [false, true]) {
        const tb = pillAt(a, { speed: 5, play: true });
        const p = tb.press(tb.miniPlay, 'pen');
        if (drag) p.move(300, 400);
        tb.inst.destroy();
        assertEqual([tb.env.timers.size, tb.env.rafs.size, tb.env.activeListeners(), !!tb.env.host()], [0, 0, 0, false], 'after destroy(): [timers, frames, listeners, toolbar]');
        p.move(200, 200);
        p.release();
        p.click();
        tb.env.advance(2000);
        assertEqual([tb.env.timers.size, tb.env.rafs.size, tb.env.log.warnings], [0, 0, []], 'later: [timers, frames, warnings]');
      }
    });

    await check(`${a.name}: the expanded toolbar freezes the page too, but + / - repeat and speed scrubbing keep it scrolling to show the new speed`, () => {
      for (const kind of POINTERS) {
        const open = () => pillAt(a, { speed: 5, play: true, collapsed: false });
        for (const part of ['grip', 'bar', 'plus', 'more', 'close', 'label', 'autoNext']) {
          const tb = open();
          const p = press(tb, tb[part], kind.type);
          assertEqual(tb.scrolls(8), 0, `${kind.name}, ${part}: scrolled during the press`);
          tb.fire(tb.env.windowTarget, 'pointerup', { pointerId: 999, pointerType: 'touch' }); // another finger, on the page
          assertEqual(tb.scrolls(4), 0, `${kind.name}, ${part}: freed by another pointer`);
          p.release();
          if (part === 'close' && kind.type === 'pen') continue; // the pencil closed the toolbar
          assert(tb.scrolls(12) > 0, `${kind.name}, ${part}: still frozen after the release`);
        }
        let tb = open();
        press(tb, tb.plus, kind.type);
        tb.env.advance(500);
        assert(tb.speed() > 5 && tb.scrolls(20) > 0, `${kind.name}: the page must scroll while + repeats`);
        tb = open();
        const p = press(tb, tb.label, kind.type, 60, 20);
        p.move(64, 20);
        assertEqual(tb.scrolls(5), 0, `${kind.name}: scrolled before scrubbing started`);
        p.move(110, 20);
        assert(tb.speed() > 5 && tb.scrolls(20) > 0, `${kind.name}: the page must scroll while scrubbing`);
      }
    });

    // ---- Apple Pencil: tap or drag ----
    await check(`${a.name}: Apple Pencil jitter up to 12 px still taps at any speed and leaves the pill in place; more is a drag that never taps`, () => {
      for (const speed of FAST) {
        for (const kind of POINTERS.slice(2)) {
          for (const [name, key] of HALVES) {
            for (const play of [true, false]) {
              const what = `${speed}x, ${kind.name}, ${name}, ${play ? 'playing' : 'paused'}`;
              const tb = pillAt(a, { speed, play });
              const [x, y] = tb.center(tb[key]);
              const p = tb.press(tb[key], 'pen');
              for (const [dx, dy] of [[3, 0], [-7, 2], [0, 9], [11, -3], [-8, -8], [6, 5], [-11, 4]]) {
                p.move(x + dx, y + dy);
                tb.env.advance(8);
              }
              assertEqual([tb.pos(), tb.wrap.classList.contains('dragging')], [[100, 300], false], `${what}: [position, dragging] while trembling`);
              p.release();
              if (kind.click) p.click();
              tapped(tb, tb[key], play, what);

              const tb2 = pillAt(a, { speed, play });
              const q = tb2.press(tb2[key], 'pen');
              q.move(x + 9, y);
              assertEqual(tb2.pos(), [100, 300], `${what}: moved within the threshold`);
              q.move(x + 13, y);
              assertEqual([tb2.pos(), tb2.wrap.classList.contains('dragging')], [[113, 300], true], `${what}: [position, dragging] past the threshold`);
              q.move(x, y); // even back at the start it stays a drag
              q.release();
              if (kind.click) q.click();
              assertEqual([tb2.playing(), tb2.collapsed()], [play, true], `${what}: a drag tapped: [playing, collapsed]`);
            }
          }
        }
      }
      // Finger and mouse keep the 6 px threshold
      for (const type of ['touch', 'mouse']) {
        const tb = pillAt(a);
        const [x, y] = tb.center(tb.miniPlay);
        const p = tb.press(tb.miniPlay, type);
        p.move(x + 6, y);
        assertEqual(tb.pos(), [100, 300], `${type}: 6 px`);
        p.move(x + 7, y);
        assertEqual(tb.pos(), [107, 300], `${type}: 7 px`);
      }
    });

    await check(`${a.name}: positions that lag behind a fast page (one or two frames of scrolling) are neither a drag nor a missed tap`, () => {
      for (const speed of FAST) {
        for (const frames of [1, 2, -1]) {
          const lag = ONE_FRAME(speed) * frames;
          for (const type of ['pen', 'touch']) {
            for (const [name, key] of HALVES) {
              for (const late of [false, true]) { // the first event may also come long after the page stopped
                const what = `${speed}x, ${type}, ${name}, ${lag.toFixed(1)} px${late ? ', late' : ''}`;
                const tb = pillAt(a, { speed, play: true });
                const [x, y] = tb.center(tb[key]);
                const p = press(tb, tb[key], type, x, y - lag); // reported too high by the lag...
                tb.env.advance(late ? 250 : 16);
                p.move(x, y); // ...then right, although the pencil did not move
                tb.env.advance(16);
                for (const [dx, dy] of [[3, -4], [-4, 4], [1, 1]]) p.move(x + dx, y + dy); // trembling on top of it
                assertEqual(tb.pos(), [100, 300], `${what}: the pill moved`);
                p.release();
                p.click();
                tapped(tb, tb[key], true, what);

                // Dragging after that: the pill follows the pointer without jumping by the lag
                const tb2 = pillAt(a, { speed, play: true });
                const q = press(tb2, tb2[key], type, x, y - lag);
                tb2.env.advance(late ? 250 : 16);
                q.move(x, y);
                tb2.env.advance(150);
                q.move(x, y);
                q.move(x + 20, y - 50);
                assertEqual(tb2.pos(), [120, 250], `${what}: position while dragging`);
                q.release();
              }
            }
          }
        }
        // The other way round: right when it went down, then off by the lag, up to the release (and right again if it is late)
        for (const frames of [1, 2, -1, -2]) {
          const lag = ONE_FRAME(speed) * frames;
          for (const [name, key] of HALVES) {
            for (const back of [false, true]) {
              const what = `${speed}x, ${name}, then ${lag.toFixed(1)} px off${back ? ' and back' : ''}`;
              const tb = pillAt(a, { speed, play: true });
              const [x, y] = tb.center(tb[key]);
              const p = tb.press(tb[key], 'pen');
              tb.env.advance(16);
              p.move(x, y + lag);
              tb.env.advance(back ? 120 : 16);
              if (back) p.move(x, y);
              assertEqual([tb.pos(), tb.wrap.classList.contains('dragging')], [[100, 300], false], `${what}: [position, dragging]`);
              p.release(); // no click follows: the pencil path alone must do it
              tapped(tb, tb[key], true, what);
            }
          }
        }
        // It never applies sideways: a quick, slanted first move is a drag, and the pill stays under the pointer
        for (const type of ['pen', 'touch']) {
          const tb = pillAt(a, { speed, play: true });
          const [x, y] = tb.center(tb.miniPlay);
          const p = press(tb, tb.miniPlay, type, x, y);
          tb.env.advance(16);
          p.move(x + 40, y + 30);
          assertEqual(tb.pos(), [140, 330], `${speed}x, ${type}: a quick, slanted drag`);
        }
        // The allowance is only for that jump: vertical dragging starts normally once the page has settled...
        const tb = pillAt(a, { speed, play: true });
        const [x, y] = tb.center(tb.miniPlay);
        const p = tb.press(tb.miniPlay, 'pen');
        tb.env.advance(120);
        p.move(x, y);
        p.move(x, y + 13);
        assertEqual(tb.pos(), [100, 313], `${speed}x: a slow vertical drag`);
        // ...and a paused page has none
        const still = pillAt(a, { speed });
        const q = still.press(still.miniPlay, 'pen');
        q.move(x, y + 13);
        assertEqual(still.pos(), [100, 313], `${speed}x, paused: position`);
      }
    });

    await check(`${a.name}: lifting the pencil far from the button never taps, with or without a move before it`, () => {
      for (const speed of FAST) {
        for (const [name, key] of HALVES) {
          for (const [dx, dy] of [[60, 0], [-60, 0], [0, 200], [0, -200], [200, 300]]) {
            for (const move of [false, true]) {
              const what = `${speed}x, ${name}, ${dx},${dy}${move ? ' after a move' : ''}`;
              const tb = pillAt(a, { speed, play: true });
              const [x, y] = tb.center(tb[key]);
              const p = tb.press(tb[key], 'pen');
              tb.env.advance(60);
              if (move) p.move(x + dx, y + dy);
              tb.fire(tb[key], 'pointerup', { pointerId: p.id, pointerType: 'pen', clientX: x + dx, clientY: y + dy });
              assertEqual([tb.playing(), tb.collapsed()], [true, true], `${what}: [playing, collapsed]`);
              if (!move) assertEqual([tb.pos(), tb.writes()], [[100, 300], 0], `${what}: [position, writes]`);
              assert(tb.scrolls(12) > 0, `${what}: page stays frozen`);
            }
          }
        }
      }
    });

    await check(`${a.name}: a quick pencil flick up or down from a fast page is no tap, nor is a pencil that left a toolbar button and came back`, () => {
      for (const [name, key] of HALVES) {
        for (const dy of [95, -95]) { // at 10.0x this is within three frames of scrolling, but too far from the button
          const tb = pillAt(a, { speed: 10, play: true });
          const [x, y] = tb.center(tb[key]);
          const p = tb.press(tb[key], 'pen');
          tb.env.advance(16);
          tb.fire(tb[key], 'pointerup', { pointerId: p.id, pointerType: 'pen', clientX: x, clientY: y + dy });
          assertEqual([tb.playing(), tb.collapsed()], [true, true], `${name}, ${dy} px: [playing, collapsed]`);
        }
      }
      const tb = pillAt(a, { collapsed: false });
      const btn = findButton(tb.env, 'Collapse');
      const [x, y] = tb.center(btn);
      const p = press(tb, btn, 'pen', x, y);
      p.move(x + 40, y);
      p.move(x, y);
      p.release();
      assertEqual([tb.collapsed(), tb.pos()], [false, [100, 300]], 'toolbar button: [collapsed, position]');
    });

    await check(`${a.name}: a quick, unmoved pencil press that Safari cancels counts as one tap; a drag, a slow press, a far cancel, a finger or a mouse never does`, () => {
      const cancelAt = (tb, p, node, type, pos) => tb.fire(node, 'pointercancel', Object.assign({ pointerId: p.id, pointerType: type }, pos));
      for (const speed of FAST) {
        for (const [name, key] of HALVES) {
          for (const [how, pos] of [['without a position', {}], ['with a position', null]]) {
            for (const click of [null, 0, 300]) {
              const what = `${speed}x, ${name}, ${how}, click ${click}`;
              const tb = pillAt(a, { speed, play: true });
              const [x, y] = tb.center(tb[key]);
              const p = tb.press(tb[key], 'pen');
              tb.env.advance(150);
              p.move(x + 4, y + 3);
              tb.env.advance(200);
              cancelAt(tb, p, tb[key], 'pen', pos || { clientX: x + 4, clientY: y + 3 });
              if (click !== null) {
                tb.env.advance(click);
                p.click();
              }
              p.release(); // a stray release after the cancel
              tapped(tb, tb[key], true, what);
              assertEqual(tb.scrolls(20) > 0, key === 'miniExpand', `${what}: page scrolls`);
            }
          }
          const never = {
            'after a drag': (tb, p, x, y) => { p.move(x + 40, y); cancelAt(tb, p, tb[key], 'pen', {}); },
            'after a drag back to the start': (tb, p, x, y) => { p.move(x + 40, y); p.move(x, y); cancelAt(tb, p, tb[key], 'pen', { clientX: x, clientY: y }); },
            'after 450 ms': (tb, p, x, y) => { tb.env.advance(450); cancelAt(tb, p, tb[key], 'pen', { clientX: x, clientY: y }); },
            'cancelled 20 px away, still on the button': (tb, p, x, y) => { cancelAt(tb, p, tb[key], 'pen', { clientX: x + 20, clientY: y }); },
            'far outside': (tb, p) => cancelAt(tb, p, tb[key], 'pen', { clientX: 300, clientY: 780 })
          };
          for (const [how, act] of Object.entries(never)) {
            const tb = pillAt(a, { speed, play: true });
            const p = tb.press(tb[key], 'pen');
            act(tb, p, ...tb.center(tb[key]));
            tb.env.advance(50);
            assertEqual([tb.playing(), tb.collapsed(), tb.wrap.classList.contains('dragging')], [true, true, false], `${speed}x, ${name}, ${how}: [playing, collapsed, dragging]`);
            assertEqual(tb.pos(), [how.endsWith('a drag') ? 140 : 100, 300], `${speed}x, ${name}, ${how}: position`);
            assert(tb.scrolls(12) > 0, `${speed}x, ${name}, ${how}: page stays frozen`);
          }
          for (const type of ['touch', 'mouse']) {
            const tb = pillAt(a, { speed, play: true });
            const p = tb.press(tb[key], type);
            tb.env.advance(50);
            cancelAt(tb, p, tb[key], type, {});
            assertEqual([tb.playing(), tb.collapsed(), tb.scrolls(12) > 0], [true, true, true], `${speed}x, ${name}, ${type}: [playing, collapsed, scrolls]`);
          }
        }
      }
    });

    await check(`${a.name}: the pencil's click never fires a second action, not even on the button that is under it after expanding or collapsing`, () => {
      const fast = (tb) => findButton(tb.env, 'Fast (2.0x)');
      let tb = pillAt(a, { speed: 5 });
      let p = tb.press(tb.miniExpand, 'pen');
      p.release();
      assert(!tb.collapsed(), 'not expanded');
      tb.env.advance(300);
      tb.fire(fast(tb), 'click', {}); // the toolbar is under the pencil now
      assertEqual([tb.speed(), tb.playing(), tb.collapsed()], [5, false, false], 'expand: [speed, playing, collapsed]');
      tap(tb, fast(tb), PEN); // the next real tap works
      assertEqual(tb.speed(), 2, 'speed after the next tap');

      tb = pillAt(a, { collapsed: false });
      p = press(tb, findButton(tb.env, 'Collapse'), 'pen');
      p.release();
      tb.fire(tb.miniPlay, 'click', {});
      assertEqual([tb.collapsed(), tb.playing()], [true, false], 'collapse: [collapsed, playing]');

      // The pencil sent no click: a finger right after it is not ignored; neither is a click later on
      tb = pillAt(a);
      tb.tap(tb.miniPlay, POINTERS[3]);
      tb.env.advance(100);
      tb.tap(tb.miniPlay, POINTERS[0]);
      assertEqual(tb.playing(), false, 'finger 100 ms after the pencil');
      tb.tap(tb.miniPlay, POINTERS[3]);
      tb.env.advance(800);
      tb.fire(tb.miniPlay, 'click', {});
      assertEqual(tb.playing(), false, 'VoiceOver click 800 ms after the pencil');

      // Quick pencil taps with late clicks: tap 1's click arrives while tap 2 is down
      tb = pillAt(a);
      tb.press(tb.miniPlay, 'pen').release();
      tb.env.advance(120);
      p = tb.press(tb.miniPlay, 'pen');
      p.click();
      assertEqual(tb.playing(), true, 'playing after the first late click');
      p.release();
      p.click();
      assertEqual(tb.playing(), false, 'playing after the second tap');
    });

    await check(`${a.name}: each press captures its pointer once, on one element, and leaves the release to the browser`, () => {
      for (const kind of POINTERS.slice(0, 3)) {
        for (const [part, node] of [['miniPlay'], ['miniExpand'], ['grip'], ['bar'], ['autoNext', 'autoNext']]) {
          const button = part !== 'grip' && part !== 'bar';
          if (node && kind.type !== 'pen') continue; // popover buttons: only the pencil is tracked
          const tb = pillAt(a, { collapsed: part.startsWith('mini') });
          const p = press(tb, tb[part], kind.type);
          p.move(200, 200);
          p.move(210, 220);
          p.release();
          assertEqual(tb.env.log.captures.map(([what, id, n]) => [what, id === p.id, n === tb[part]]), [['set', true, true]], `${kind.name}, ${part}${button ? '' : ' (no button)'}: captures [what, same pointer, same element]`);
        }
      }
    });

    await check(`${a.name}: a second finger takes the press over cleanly`, () => {
      const tb = pillAt(a, { play: true });
      const [x, y] = tb.center(tb.miniPlay);
      const one = tb.press(tb.miniPlay, 'touch');
      one.move(x + 40, y);
      const two = tb.press(tb.miniExpand, 'touch');
      assertEqual([tb.wrap.classList.contains('dragging'), tb.env.saved().x], [false, 140], 'first drag ended [dragging, saved x]');
      one.move(x + 90, y);
      assertEqual(tb.pos(), [140, 300], 'the first finger still drags');
      one.release();
      assertEqual(tb.scrolls(5), 0, 'freed while the second finger is down');
      two.release();
      two.click();
      assertEqual([tb.collapsed(), tb.playing(), tb.scrolls(20) > 0], [false, true, true], '[collapsed, playing, scrolls]');
    });

    // ---- progress ring ----
    await check(`${a.name}: scrolling writes only the visible indicator, and only when it moves by a visible step`, () => {
      const spy = (tb) => {
        const n = { ring: 0, bar: 0 };
        const nodes = descendants(tb.env.host().shadow);
        for (const [key, cls] of [['ring', 'ra'], ['bar', 'prog']]) {
          const style = nodes.find((x) => x.classList.contains(cls)).style;
          const set = style.setProperty;
          style.setProperty = function (...args) { n[key]++; return set.apply(this, args); };
        }
        return n;
      };
      for (const collapsed of [true, false]) {
        const tb = openToolbar(a, { collapsed, speed: 2 }, (env) => windowPage(env, { scrollHeight: 20844 }));
        const n = spy(tb);
        tb.inst.toggle();
        for (let i = 0; i < 600; i++) tb.env.frame();
        const p = tb.env.sandbox.pageYOffset / 20000;
        assert(p > 0.15, `scrolled only ${p}`);
        const steps = p * (collapsed ? 276 : 1000);
        const written = collapsed ? n.ring : n.bar;
        assertEqual(collapsed ? n.bar : n.ring, 0, `collapsed ${collapsed}: writes to the hidden indicator`);
        assert(Math.abs(written - steps) <= 1, `collapsed ${collapsed}: ${written} writes for ${steps.toFixed(1)} steps in 600 frames`);
        if (collapsed) assertRing(tb.env, p, 'ring');
        else assertEqual(progressOf(tb.env), Math.round(p * 1000) / 1000, 'bar');
        // Pressed: the page stands still, so nothing is written at all
        const q = press(tb, collapsed ? tb.miniPlay : tb.grip, 'pen');
        const before = n.ring + n.bar;
        for (let i = 0; i < 60; i++) tb.env.frame();
        assertEqual(n.ring + n.bar, before, `collapsed ${collapsed}: writes during a press`);
        q.release();
      }
      // Switching while playing: the other indicator is right at once, before the next frame
      const tb = openToolbar(a, { collapsed: true, speed: 10 }, (env) => windowPage(env, { scrollHeight: 10844, top: 2000 }));
      tb.inst.toggle();
      for (let i = 0; i < 60; i++) tb.env.frame();
      const p = tb.env.sandbox.pageYOffset / 10000;
      click(tb.env, 'Expand controls');
      assert(Math.abs(progressOf(tb.env) - p) <= 0.001, `bar after expanding: ${progressOf(tb.env)}, page at ${p}`);
      for (let i = 0; i < 40; i++) tb.env.frame();
      click(tb.env, 'Collapse');
      assertRing(tb.env, tb.env.sandbox.pageYOffset / 10000, 'ring after collapsing');
      assertNoBadValues(tb.env);
    });

    // ---- edges ----
    await check(`${a.name}: expanding and collapsing near the edges stays on screen, and the pill returns to where it was parked`, () => {
      const screens = [
        { screen: [1180, 820], bar: [565, 50], layout: 'horizontal' }, // iPad, landscape
        { screen: [820, 1180], bar: [73, 450], layout: 'vertical' },   // iPad, portrait
        { screen: [390, 844], bar: [73, 450], layout: 'vertical' },    // iPhone
        { screen: [390, 844], bar: [374, 92], layout: 'horizontal' }   // iPhone, bar as wide as the screen
      ];
      const inside = (tb, [W, H], what) => {
        const r = tb.wrap.getBoundingClientRect();
        assert(r.left >= 8 && r.top >= 8 && r.right <= W - 8 && r.bottom <= H - 8, `${what}: off screen (${r.left},${r.top} - ${r.right},${r.bottom})`);
      };
      for (const s of screens) {
        const [W, H] = s.screen;
        for (const x of [8, Math.round(W / 2), W - 52 - 8]) {
          for (const y of [8, Math.round(H / 2), H - 86 - 8]) {
            const what = `${W}x${H} ${s.layout}, pill at ${x},${y}`;
            const tb = pillAt(a, Object.assign({ x, y }, s));
            for (let i = 0; i < 2; i++) {
              click(tb.env, 'Expand controls');
              inside(tb, s.screen, `${what}, expanded`);
              click(tb.env, 'Collapse');
              inside(tb, s.screen, `${what}, collapsed`);
              assertEqual([tb.pos(), [tb.env.saved().x, tb.env.saved().y]], [[x, y], [x, y]], `${what}: [position, saved] after expanding and collapsing`);
            }
          }
        }
        // A pill saved by v2.1.0 (a 50x50 button in the corner) is moved up to fit
        const old = pillAt(a, Object.assign({ x: W - 58, y: H - 58 }, s));
        inside(old, s.screen, `${W}x${H}: v2.1.0 position`);

        // The toolbar was dragged meanwhile: the pill appears there, on the right margin if the toolbar is on it
        const tb = pillAt(a, Object.assign({ x: 8, y: 8 }, s));
        click(tb.env, 'Expand controls');
        const p = press(tb, tb.grip, 'touch', 20, 20);
        p.move(20 + 5000, 20 + 200);
        p.release();
        tb.env.advance(500);
        const y = tb.pos()[1];
        click(tb.env, 'Collapse');
        assertEqual(tb.pos(), [W - 52 - 8, y], `${W}x${H} ${s.layout}: pill after dragging the toolbar to the right`);
      }
      // Away from the edges the top left corner stays, as before
      const tb = pillAt(a, { screen: [1180, 820], bar: [565, 50], collapsed: false, x: 300, y: 400 });
      click(tb.env, 'Collapse');
      assertEqual(tb.pos(), [300, 400], 'collapsing in the middle');
      click(tb.env, 'Expand controls');
      assertEqual(tb.pos(), [300, 400], 'expanding in the middle');
      // Rotated while expanded: never off screen
      const r = pillAt(a, { screen: [1180, 820], bar: [565, 50], x: 1120, y: 726 });
      click(r.env, 'Expand controls');
      Object.assign(r.env.sandbox, { innerWidth: 820, innerHeight: 600 });
      r.fire(r.env.windowTarget, 'orientationchange', { bubbles: false });
      r.env.advance(500);
      click(r.env, 'Collapse');
      inside(r, [820, 600], 'collapsed after rotating');
    });

    // ---- dimming ----
    await check(`${a.name}: the pill dims after 3.5 s, playing or not; pressing it wakes it at once and holding it keeps it awake`, () => {
      for (const play of [false, true]) {
        for (const type of ['touch', 'pen']) {
          const tb = pillAt(a, { play });
          const dim = () => tb.wrap.classList.contains('dim');
          tb.env.advance(3600);
          assert(dim(), 'not dimmed');
          const p = tb.press(tb.miniExpand, type);
          assert(!dim(), `${type}: a press did not wake it`);
          tb.env.advance(4000);
          assert(!dim(), `${type}: dimmed while held`);
          p.move(300, 200);
          p.release();
          tb.env.advance(3300);
          assert(!dim(), `${type}: dimmed too early`);
          tb.env.advance(300);
          assert(dim(), `${type}: not dimmed again after the drag`);
        }
      }
    });
  }

  // =========================================================================
  // v2.1.1 compact layout (iPhone in portrait)
  // =========================================================================
  section('17. Runtime: v2.1.1 compact one-row toolbar on narrow screens (iPhone), and the unchanged iPad / desktop one');
  const PHONES = [[320, 454], [320, 568], [375, 553], [375, 667], [390, 844], [430, 932], [440, 956], [500, 700]];
  const WIDE = [[501, 900], [667, 375], [744, 1133], [820, 1180], [844, 390], [1024, 768], [1180, 820], [1440, 900]];
  const SPEEDS = [['Slow (0.5x)', 0.5, 'slow'], ['Normal (1.0x)', 1, 'normal'], ['Fast (2.0x)', 2, 'fast']];
  // The toolbar of `a` with its own stylesheet applied for a screen size (see styleOf)
  const styled = (a, settings) => {
    const tb = openToolbar(a, settings);
    const nodes = descendants(tb.env.host().shadow);
    const css = parseCss(nodes.find((n) => n.localName === 'style').textContent);
    const style = (node, size) => styleOf(css, node, size);
    const shown = (node, size) => {
      for (let n = node; n && !(n instanceof FakeShadowRoot); n = n.parentNode) if (style(n, size).display === 'none') return false;
      return true;
    };
    const len = (node, size, prop) => {
      const v = style(node, size)[prop];
      assert(/^-?[\d.]+(px)?$/.test(v || ''), `.${node.className} at ${size}: ${prop} is ${JSON.stringify(v)}, expected a fixed length`);
      return parseFloat(v);
    };
    const presets = (box) => descendants(box).filter((n) => n.classList.contains('prof'));
    return Object.assign(tb, { css, nodes, style, shown, len, inBar: presets(tb.bar), inPop: presets(tb.pop) });
  };
  const first = (n) => n.classList._set.values().next().value; // "more on" -> "more"
  // [width, height] of the one-row bar, from the fixed sizes of what is shown in it
  const rowSize = (tb, size) => {
    const kids = tb.bar.childNodes.filter((n) => tb.shown(n, size));
    const sideways = (n) => { // margin: 0 | 0 2px
      const m = (tb.style(n, size).margin || '0').split(' ');
      return 2 * parseFloat(m[1] || m[0]);
    };
    const pad = 2 * tb.len(tb.bar, size, 'padding') + 2; // + the 1 px border
    return [
      kids.reduce((sum, n) => sum + tb.len(n, size, 'width') + sideways(n), 0) + (kids.length - 1) * tb.len(tb.bar, size, 'gap') + pad,
      Math.max(...kids.filter((n) => n !== tb.label).map((n) => tb.len(n, size, 'height'))) + pad
    ];
  };
  const popHeight = (tb, size) => {
    const part = (n) => {
      if (!tb.shown(n, size) || n === tb.guide) return 0; // The setup guide: folded
      if (n.classList.contains('opt')) return tb.len(n, size, 'height');
      const s = tb.style(n, size);
      const px4 = (v) => { const p = (v || '0').split(' ').map(parseFloat); return p[0] + (p[2] === undefined ? p[0] : p[2]); }; // top + bottom
      if (n.classList.contains('pop-title')) return px4(s.padding) + parseFloat(s['font-size']); // line-height: 1
      const seg = n.childNodes[0];
      return px4(s.margin) + parseFloat(s['padding-bottom']) + 1 + 2 * tb.len(seg, size, 'padding') + tb.len(seg.childNodes[0], size, 'height');
    };
    return tb.pop.childNodes.reduce((sum, n) => sum + part(n), 0) + 2 * tb.len(tb.pop, size, 'padding') + 2;
  };

  for (const a of artifacts) {
    await check(`${a.name}: at 320 to 500 px the bar is a single row that cannot wrap, without the presets, about 300 to 330 x 46 px`, () => {
      const tb = styled(a);
      for (const size of PHONES) {
        const what = size.join('x');
        assertEqual([tb.style(tb.bar, size)['flex-wrap'], tb.style(tb.bar, size)['max-width']], ['nowrap', 'calc(100vw - 16px)'], `${what}: bar [flex-wrap, max-width]`);
        const row = tb.bar.childNodes.filter((n) => tb.shown(n, size));
        assertEqual(row.map(first), ['grip', 'play', 'sep', 'step', 'speed', 'step', 'sep', 'more', 'collapse', 'close'], `${what}: the row`);
        assertEqual(tb.inBar.map((n) => tb.shown(n, size)), [false, false, false], `${what}: presets in the bar`);
        const [w, h] = rowSize(tb, size);
        assert(w >= 300 && w <= 330, `${what}: the bar is ${w}px wide`);
        assert(h >= 44 && h <= 46, `${what}: the bar is ${h}px tall`);
        if (size[0] >= 375) assert(w <= size[0] - 40, `${what}: ${w}px leaves less than 20 px on each side`);
        // Below that (320 px) everything but the dividers gives way evenly, so nothing overflows
        for (const n of row) assertEqual(tb.style(n, size)['flex-shrink'] === '1', n.className !== 'sep', `${what}: .${n.className} may shrink`);
        const need = row.filter((n) => n.className !== 'sep').reduce((sum, n) => sum + tb.len(n, size, 'width'), 0);
        const lack = Math.max(0, w - (size[0] - 16));
        assert(34 * (1 - lack / need) >= 30, `${what}: the buttons shrink to ${(34 * (1 - lack / need)).toFixed(1)}px`);
        // The speed label keeps its size whatever it says, so "Auto Off" or "10.0x" cannot resize the bar
        assertEqual(tb.style(tb.label, size)['min-width'], '0', `${what}: speed label min-width`);
        tb.label.classList.add('msg');
        assertEqual(rowSize(tb, size), [w, h], `${what}: bar size while a message is shown`);
        assert(tb.len(tb.label, size, 'font-size') <= 11, `${what}: message font size`);
        tb.label.classList.remove('msg');
      }
    });

    await check(`${a.name}: the compact vertical bar is slim and short, and still gives way to the row when a screen is too short for it`, () => {
      const tb = styled(a, { layout: 'vertical' });
      for (const size of PHONES) {
        const what = size.join('x');
        const col = tb.bar.childNodes.filter((n) => tb.shown(n, size));
        assertEqual(col.map(first), ['grip', 'play', 'sep', 'step', 'speed', 'step', 'sep', 'more', 'collapse', 'close'], `${what}: the column`);
        assertEqual(tb.style(tb.bar, size)['flex-direction'], 'column', `${what}: direction`);
        const widths = col.filter((n) => n.className !== 'sep').map((n) => tb.len(n, size, 'width'));
        assertEqual([...new Set(widths)], [42], `${what}: widths in the column`);
        const tall = col.reduce((sum, n) => sum + (n === tb.label ? 24 : tb.len(n, size, 'height') + (n.className === 'sep' ? 4 : 0)), 0) + (col.length - 1) * tb.len(tb.bar, size, 'gap') + 2 * tb.len(tb.bar, size, 'padding') + 2;
        assert(tall <= 310, `${what}: ${tall}px tall`);
        // If the column could shrink, bar.scrollHeight would never tell that it does not fit
        for (const n of col) assert(tb.style(n, size)['flex-shrink'] !== '1', `${what}: .${n.className} shrinks in the column`);
        tb.label.classList.add('msg');
        assertEqual([tb.len(tb.label, size, 'width'), tb.len(tb.label, size, 'font-size')], [42, 10], `${what}: message [width, font size]`);
        tb.label.classList.remove('msg');
      }
    });

    await check(`${a.name}: at 320 to 500 px the popover starts with Slow | Normal | Fast and a divider, above the three switches`, () => {
      const tb = styled(a);
      const [group, title, ...rows] = tb.pop.childNodes.filter((n) => n !== tb.guide);
      assertEqual([group.className, group.getAttribute('role'), group.getAttribute('aria-label'), title.className, rows.map((n) => n.getAttribute('aria-label'))],
        ['pop-speed', 'group', 'Speed', 'pop-title', ['Auto-Open', 'Auto-Next', 'Vertical Layout']], 'popover children');
      assertEqual(tb.inPop.map((n) => [n.textContent, n.getAttribute('aria-label')]), [['Slow', 'Slow (0.5x)'], ['Normal', 'Normal (1.0x)'], ['Fast', 'Fast (2.0x)']], 'presets [text, label]');
      for (const size of PHONES) {
        const what = size.join('x');
        assertEqual(tb.inPop.map((n) => tb.shown(n, size)), [true, true, true], `${what}: presets in the popover`);
        assertEqual([...new Set(tb.inPop.map((n) => tb.style(n, size).flex))], ['1 1 0'], `${what}: three equal segments`);
        assert(tb.inPop.every((n) => tb.len(n, size, 'height') >= 34), `${what}: presets too low to tap`);
        assert(/^1px solid /.test(tb.style(group, size)['border-bottom'] || ''), `${what}: no divider`);
        assert(rows.every((n) => tb.shown(n, size) && tb.len(n, size, 'height') >= 40), `${what}: switches`);
        assert(tb.len(tb.pop, size, 'width') <= size[0] - 16, `${what}: popover too wide`);
      }
    });

    await check(`${a.name}: the popover, with its presets, stays on screen and never covers the More button, wherever the compact toolbar is`, () => {
      for (const layout of ['horizontal', 'vertical']) {
        const sized = styled(a, { layout });
        for (const [W, H] of PHONES) {
          const popSize = [sized.len(sized.pop, [W, H], 'width'), popHeight(sized, [W, H])];
          const [w, h] = layout === 'horizontal' ? [Math.min(329, W - 16), 46] : [52, 301];
          const tb = openToolbar(a, { layout }, (env) => Object.assign(env.sandbox, { innerWidth: W, innerHeight: H }));
          tb.pop._rect = at(0, 0, ...popSize);
          for (const fx of [0, 0.5, 1]) {
            for (let fy = 0; fy <= 1; fy += 0.125) {
              const box = at(8 + fx * (W - 16 - w), 8 + fy * (H - 16 - h), w, h);
              const more = layout === 'horizontal' ? at(box.left + w - 116, box.top + 5, 34, 36) : at(box.left + 5, box.top + 182, 42, 36);
              tb.wrap._rect = box;
              tb.more._rect = more;
              tap(tb, tb.more, POINTERS[0]);
              const q = at(...px(tb.pop), ...popSize);
              const what = `${W}x${H}, ${layout} at ${box.left},${box.top}, popover ${popSize.join('x')} at ${q.left},${q.top}`;
              assert(tb.popOpen(), `${what}: not open`);
              assert(q.left >= 8 && q.top >= 8 && q.right <= W - 8 && q.bottom <= H - 8, `${what}: off screen`);
              assert(!overlaps(q, more), `${what}: covers the More button`);
              if (layout === 'horizontal') assert(!overlaps(q, box), `${what}: covers the bar`);
              tap(tb, tb.more, POINTERS[0]);
              assert(!tb.popOpen(), `${what}: not closed`);
            }
          }
        }
      }
    });

    await check(`${a.name}: the presets in the popover work once per tap (finger, mouse, Apple Pencil), save, and keep the popover open`, () => {
      for (const kind of POINTERS) {
        for (const late of kind.click ? [0, 300, 600] : [0]) { // Safari may send the click late
          const tb = styled(a, { speed: 3.3, profile: null });
          let calls = 0;
          const label = tb.label;
          let text = label.textContent;
          Object.defineProperty(label, 'textContent', { get: () => text, set(v) { if (v !== text) calls++; text = v; } });
          tap(tb, tb.more, kind);
          tb.env.advance(900);
          SPEEDS.forEach(([name, speed, key], i) => {
            const what = `${kind.name}, ${name}, click after ${late} ms`;
            const p = press(tb, tb.inPop[i], kind.type);
            tb.env.advance(80);
            p.release();
            if (kind.type === 'pen') assertEqual(tb.speed(), speed, `${what}: speed right on release`);
            tb.env.advance(late);
            if (kind.click) p.click();
            assertEqual([tb.speed(), tb.text(), tb.popOpen(), tb.playing()], [speed, `${speed.toFixed(1)}x`, true, false], `${what}: [speed, label, popover open, playing]`);
            assertEqual([tb.env.saved().speed, tb.env.saved().profile, tb.writes(), calls], [speed, key, i + 1, i + 1], `${what}: [saved speed, saved profile, writes, label changes]`);
            tb.env.advance(900);
          });
          assertEqual([tb.pos(), tb.env.log.warnings], [[100, 300], []], `${kind.name}: [position, warnings]`);
        }
      }
    });

    await check(`${a.name}: both preset rows always show the current speed: after a preset, - / +, holding, scrubbing, and when the toolbar opens`, () => {
      const tb = styled(a, { speed: 1, profile: 'normal' });
      const active = (want, what) => {
        for (const [where, row] of [['bar', tb.inBar], ['popover', tb.inPop]]) {
          assertEqual(row.map((n) => [n.classList.contains('active'), n.getAttribute('aria-pressed')]), SPEEDS.map(([, v]) => [v === want, String(v === want)]), `${what}, ${where}: [active, aria-pressed]`);
        }
      };
      active(1, 'opened at 1.0x');
      tap(tb, tb.inPop[2], POINTERS[0]);
      active(2, 'Fast in the popover');
      tap(tb, tb.inBar[0], POINTERS[0]);
      active(0.5, 'Slow in the bar');
      tap(tb, tb.plus, POINTERS[0]);
      active(null, '+ to 0.6x');
      tap(tb, tb.minus, POINTERS[0]);
      active(0.5, '- to 0.5x');
      let p = press(tb, tb.plus, 'touch');
      tb.env.advance(3000);
      p.release();
      p.click();
      active([0.5, 1, 2].includes(tb.speed()) ? tb.speed() : null, 'holding +');
      const from = tb.speed();
      tb.env.advance(900);
      p = press(tb, tb.label, 'touch', 200, 20);
      p.move(200 - Math.round((from - 1) * 150), 20); // 15 px per 0.1x
      p.release();
      assert(Math.abs(tb.speed() - 1) < 0.35, `scrubbed to ${tb.speed()}`);
      while (tb.speed() !== 1) {
        tb.env.advance(900);
        tap(tb, tb.speed() > 1 ? tb.minus : tb.plus, POINTERS[0]);
        active([0.5, 1, 2].includes(tb.speed()) ? tb.speed() : null, `at ${tb.speed()}x`);
      }
      const reopened = styled(a, { speed: 2, profile: 'fast' });
      assertEqual([reopened.inBar, reopened.inPop].map((row) => row.map((n) => n.classList.contains('active'))), [[false, false, true], [false, false, true]], 'opened at 2.0x');
    });

    await check(`${a.name}: at 320 to 500 px the mini pill is 46 x 78 px with everything in proportion; both halves stay easy to tap`, () => {
      const tb = styled(a, { collapsed: true });
      const ring = tb.miniPlay.childNodes[2];
      const line = tb.mini.childNodes[2];
      const pill = (size) => ({
        width: tb.len(tb.mini, size, 'width'),
        height: tb.len(tb.miniPlay, size, 'height') + tb.len(tb.miniExpand, size, 'height') + 2,
        buttons: [tb.len(tb.miniPlay, size, 'width'), tb.len(tb.miniExpand, size, 'width')],
        play: tb.len(tb.miniPlay, size, 'height'),
        divider: [tb.len(line, size, 'left') * 2 + tb.len(line, size, 'width'), tb.len(line, size, 'top')],
        corners: [tb.style(tb.miniPlay, size)['border-radius'], tb.style(tb.miniExpand, size)['border-radius']]
      });
      for (const size of PHONES) {
        assertEqual(pill(size), { width: 46, height: 78, buttons: [44, 44], play: 44, divider: [44, 44], corners: ['22px 22px 0 0', '0 0 22px 22px'] }, `${size.join('x')}: pill`);
        assertEqual([tb.len(ring, size, 'width'), tb.len(ring, size, 'height')], [44, 44], `${size.join('x')}: ring`);
        assertEqual(ring.getAttribute('viewBox'), '0 0 50 50', 'the ring must scale');
      }
      for (const size of WIDE) {
        assertEqual(pill(size), { width: 52, height: 86, buttons: [50, 50], play: 50, divider: [50, 50], corners: ['25px 25px 0 0', '0 0 25px 25px'] }, `${size.join('x')}: pill`);
        assertEqual([tb.style(ring, size).width, ring.getAttribute('width')], [undefined, '50'], `${size.join('x')}: ring`);
      }
    });

    await check(`${a.name}: wider than 500 px (iPad, desktop, iPhone in landscape) nothing changes: presets in the bar, none in the popover`, () => {
      for (const settings of [{ layout: 'horizontal' }, { layout: 'vertical' }, { collapsed: true }]) {
        const tb = styled(a, settings);
        tap(tb, tb.more, POINTERS[0]);
        const compact = tb.css.filter((r) => r.media);
        assert(compact.length > 20, 'no compact rules found');
        for (const r of compact) assert(/^\(max-width: ?500px\)( and \(max-height: ?520px\))?$/.test(r.media), `unexpected media query ${r.media}`);
        // Without the compact rules, every element looks the same; only the popover's preset row is new, and hidden
        const base = tb.css.filter((r) => !r.media);
        for (const size of WIDE) {
          const what = `${size.join('x')}, ${JSON.stringify(settings)}`;
          if (size[0] === 501 || size[0] === 820) {
            for (const n of tb.nodes) assertEqual(tb.style(n, size), styleOf(base, n, size), `${what}: <${n.localName} class="${n.className}">`);
          }
          assertEqual(tb.style(tb.pop.childNodes[0], size), { 'box-sizing': 'border-box', display: 'none' }, `${what}: preset row in the popover`);
          assertEqual([tb.inPop.map((n) => tb.shown(n, size)), tb.shown(tb.pop.childNodes[1], size)], [[false, false, false], true], `${what}: popover [presets, title]`);
          if (settings.collapsed) continue;
          assertEqual(tb.inBar.map((n) => tb.shown(n, size)), [true, true, true], `${what}: presets in the bar`);
          assertEqual(tb.bar.childNodes.filter((n) => tb.shown(n, size)).map(first), ['grip', 'play', 'sep', 'seg', 'sep', 'step', 'speed', 'step', 'sep', 'more', 'collapse', 'close'], `${what}: the bar`);
          assertEqual([tb.style(tb.bar, size)['flex-wrap'], tb.style(tb.bar, size).gap, tb.style(tb.bar, size).padding], [settings.layout === 'vertical' ? 'nowrap' : 'wrap', '4px', '5px'], `${what}: bar [flex-wrap, gap, padding]`);
          assertEqual([tb.plus, tb.more, tb.close].map((n) => [tb.style(n, size)['min-width'], tb.style(n, size).height, tb.style(n, size).width]), Array(3).fill(['38px', '38px', undefined]), `${what}: buttons [min-width, height, width]`);
        }
      }
    });
  }

  section('18. Runtime: v2.1.2 Auto-Open without the userscript (Shortcut / bookmarklet only): presence check and setup guide');
  const ALONE = { userscript: false };
  // What the Auto-Open row shows, and whether the More button has its dot
  const row = (tb) => ({
    hint: tb.openHint(), title: tb.autoOpen.getAttribute('title'), checked: tb.autoOpen.getAttribute('aria-checked'), on: tb.autoOpen.classList.contains('on'),
    locked: tb.autoOpen.classList.contains('locked'), expanded: tb.autoOpen.getAttribute('aria-expanded'), dot: tb.more.classList.contains('on')
  });
  const LOCKED = { hint: 'Requires Userscript', title: 'Requires Userscript', checked: 'false', on: false, locked: true, expanded: 'false', dot: false };
  const READY = { hint: 'Open on every visit', title: 'Open on every visit', checked: 'false', on: false, locked: false, expanded: null, dot: false };
  const ON = { checked: 'true', on: true, dot: true };
  const autoOpenOff = JSON.stringify({ v: 2, speed: 1, profile: 'normal', x: 100, y: 300, collapsed: false, layout: 'horizontal', autoOpen: false, autoNext: false, hasCustomized: true });
  // A toolbar without the userscript, with its popover open
  const openAlone = (a, settings, setup) => {
    const tb = openToolbar(a, settings, setup, ALONE);
    tap(tb, tb.more, POINTERS[0]);
    tb.env.advance(900);
    assert(tb.popOpen(), 'popover not open');
    return tb;
  };

  // The helper on its own. `ask` calls it twice, with `between(env)` in between, on a page where `setup(env)` has added
  // whatever answers (or does not). Returns both answers and the events that were sent. Each call must clean up.
  const ask = (flag, setup, between) => {
    const fn = /\n( {4}function hasUserscriptSupport\(\) \{[\s\S]*?\n {4}\})\n/.exec(source);
    assert(fn, 'helper not found');
    const env = createEnv();
    if (setup) setup(env);
    runIn(env, `const PING_EVENT = '${PING_EVENT}', PONG_EVENT = '${PONG_EVENT}'; let userscriptFound = ${flag};\n${fn[1]}\nhelper = hasUserscriptSupport;`, 'helper');
    const listeners = () => [env.document, env.windowTarget].map((t) => t._listeners.map((l) => l.type));
    const call = () => {
      const before = listeners();
      const answer = env.sandbox.helper();
      assertEqual([listeners(), env.pongListeners()], [before, 0], 'left behind: [listeners on document and window, pong listeners]');
      return answer;
    };
    const first = call();
    if (between) between(env);
    const answers = [first, call()];
    assertEqual([env.log.created, env.log.mutations, env.log.storageWrites], [0, 0, 0], 'the check itself: [elements, mutations, writes]');
    return [...answers, env.log.dispatched.map((type) => type.replace('safari-auto-scroll:', '')).join(' ')];
  };
  const onPing = (fn, opts) => (env) => env.document.addEventListener(PING_EVENT, (e) => fn(e, env), opts);
  const pong = (env) => env.document.dispatchEvent(new FakeScriptEvent(PONG_EVENT));
  const both = onPing((e, env) => { e.preventDefault(); pong(env); });

  await check('hasUserscriptSupport(): a pong or a cancelled ping is a yes, each on its own; nothing else is', () => {
    assert(source.includes('let userscriptFound = IS_USERSCRIPT;'), 'the helper must start from the build flag');
    assertEqual(['PING_EVENT', 'PONG_EVENT'].map((name) => (source.match(new RegExp(name, 'g')) || []).length), [2, 3], 'uses of [PING_EVENT, PONG_EVENT] (their declarations and the helper)');
    assertEqual(ask(true), [true, true, ''], 'IS_USERSCRIPT, nobody answers (nor is asked)');
    assertEqual(ask(true, both), [true, true, ''], 'IS_USERSCRIPT, and it would answer');
    assertEqual(ask(false, both), [true, true, 'ping pong'], 'other builds, userscript present (asked once, then remembered)');
    assertEqual(ask(false), [false, false, 'ping ping'], 'other builds, no userscript (asked again each time)');
    assertEqual(ask(false, undefined, both), [false, true, 'ping ping pong'], 'a userscript that loads between the two questions');
    // Either answer is enough
    assertEqual(ask(false, onPing((e, env) => pong(env))), [true, true, 'ping pong'], 'pong only (preventDefault() got lost between the worlds)');
    assertEqual(ask(false, onPing((e, env) => pong(env), { passive: true })), [true, true, 'ping pong'], 'pong from a passive listener');
    assertEqual(ask(false, onPing((e) => e.preventDefault())), [true, true, 'ping'], 'cancelled ping only (the pong got lost)');
    // Somebody else listening without answering, or an answer that cannot arrive, is not a yes
    assertEqual(ask(false, onPing(() => {})), [false, false, 'ping ping'], 'a silent listener');
    assertEqual(ask(false, onPing((e) => e.preventDefault(), { passive: true })), [false, false, 'ping ping'], 'a passive listener that cancels');
    assertEqual(ask(false, onPing((e, env) => env.windowTarget.dispatchEvent(new FakeScriptEvent(PONG_EVENT)))), [false, false, 'ping pong ping pong'], 'a pong on window');
    assertEqual(ask(false, (env) => env.windowTarget.addEventListener(PING_EVENT, (e) => e.preventDefault())), [false, false, 'ping ping'], 'a listener on window (a world may keep its window events to itself)');
    // A pong counts only while the toolbar asks
    assertEqual(ask(false, undefined, pong), [false, false, 'ping pong ping'], 'a stray pong between two questions');
    assertEqual(ask(false, onPing((e, env) => env.sandbox.setTimeout(() => pong(env), 0)), (env) => env.advance(10)), [false, false, 'ping pong ping'], 'a pong that comes later');
  });

  await check('hasUserscriptSupport(): its pong listener exists only while it asks, once, and is removed even when something breaks', () => {
    const seen = [];
    const count = onPing((e, env) => seen.push([env.pongListeners(), env.document._listeners.find((l) => l.type === PONG_EVENT).once]));
    assertEqual([ask(false, count), seen], [[false, false, 'ping ping'], [[1, true], [1, true]]], '[answers, pong listeners during each ping [number, once]]');
    // `ask` checks after each call that nothing is left. A page that broke dispatchEvent is not an answer, nor an error:
    const broken = (fn) => (env) => { const real = env.document.dispatchEvent; env.document.dispatchEvent = (evt) => fn(real.bind(env.document), evt, env); };
    const blocked = () => { throw new Error('blocked (test)'); };
    assertEqual(ask(false, broken(() => undefined)), [false, false, ''], 'dispatchEvent returns undefined');
    assertEqual(ask(false, broken(blocked)), [false, false, ''], 'dispatchEvent throws');
    assertEqual(ask(false, (env) => { env.sandbox.Event = blocked; }), [false, false, ''], 'no Event constructor');
    assertEqual(ask(false, (env) => { env.document.addEventListener = blocked; }), [false, false, ''], 'addEventListener throws');
    // ...but an answer that did arrive counts, whatever happens after it
    assertEqual(ask(false, (env) => { both(env); broken((real, evt) => { real(evt); if (evt.type === PING_EVENT) blocked(); })(env); }), [true, true, 'ping pong'], 'dispatchEvent throws after the answer');
  });

  await check(`${USERSCRIPT_FILE}: its own toolbar never needs to ask, and keeps the regular Auto-Open row`, () => {
    const tb = openToolbar(userscriptArtifact);
    tap(tb, tb.more, POINTERS[0]);
    assertEqual([row(tb), tb.env.log.dispatched], [Object.assign({}, READY, ON), []], '[row, dispatched events]');
    tap(tb, tb.autoOpen, POINTERS[0]);
    assertEqual([row(tb), tb.guideOpen(), tb.env.saved().autoOpen], [READY, false, false], '[row, guide, saved autoOpen] after a tap');
  });

  for (const a of manualArtifacts) {
    await check(`${a.name}: finds the real userscript in standby, in the same JavaScript world and in isolated ones (even if neither window events nor preventDefault() cross), and works as usual`, () => {
      for (const stored of [undefined, autoOpenOff]) {
        for (const [where, first, second] of [
          ['same world', 'main', 'main'],
          ['userscript isolated', 'isolated', 'main'],
          ['toolbar isolated (Shortcut)', 'main', 'isolated'],
          ['both isolated, separately', 'isolated', 'isolated'],
          ['userscript strictly isolated', 'strict', 'main'],
          ['toolbar strictly isolated (Shortcut)', 'main', 'strict'],
          ['both strictly isolated, separately', 'strict', 'strict']
        ]) {
          const env = createEnv({ stored });
          const open = (world) => (world === 'main' ? { sandbox: env.sandbox, run: (c, f) => runIn(env, c, f) } : env.otherWorld({ strict: world === 'strict' }));
          open(first).run(userscript, USERSCRIPT_FILE);
          assertStandby(env);
          const toolbarWorld = open(second);
          const world = toolbarWorld.sandbox;
          // What the toolbar's world gets back: always a pong; the cancelled ping only if the worlds are not strict
          const crosses = first !== 'strict' && second !== 'strict';
          toolbarWorld.run(`(() => {
            let pongs = 0;
            const hear = () => { pongs++; };
            const ping = new Event('${PING_EVENT}', { cancelable: true });
            document.addEventListener('${PONG_EVENT}', hear);
            document.dispatchEvent(ping);
            document.removeEventListener('${PONG_EVENT}', hear);
            answer = [ping.defaultPrevented, pongs];
          })()`, 'probe');
          assertEqual([world.answer, env.pongListeners()], [[crosses, 1], 0], `${where}: [[ping cancelled, pongs], pong listeners left]`);
          toolbarWorld.run(a.code, a.name);
          assert(env.host() && world[INSTANCE_KEY], `${where}: toolbar not opened`);
          if (second !== 'main') assert(!env.instance(), `${where}: the worlds are not separate`);
          const nodes = descendants(env.host().shadow);
          const sw = findButton(env, 'Auto-Open');
          const hint = () => nodes.find((n) => n.classList.contains('opt-hint')).textContent;
          assertEqual([hint(), sw.classList.contains('locked')], ['Open on every visit', false], `${where}: [subtitle, locked]`);
          click(env, 'Auto-Open');
          assertEqual([env.saved().autoOpen, sw.getAttribute('aria-checked'), findButton(env, 'More settings').classList.contains('on')], [true, 'true', true], `${where}: [saved autoOpen, aria-checked, dot]`);
          assertEqual(nodes.find((n) => n.classList.contains('guide')).classList.contains('on'), false, `${where}: guide opened`);
          world[INSTANCE_KEY].destroy();
          assertEqual([env.activeListeners(), env.presenceListeners(), env.timers.size], [0, 1, 0], `${where}: [toolbar listeners, presence signal, timers] after closing`);
        }
      }
    });

    await check(`${a.name}: asking for the userscript never leaves a listener behind, however often, with and without an answer`, () => {
      for (const userscriptHere of [true, false]) {
        const tb = openToolbar(a, { autoOpen: false }, undefined, { userscript: userscriptHere });
        const { env } = tb;
        const pings = () => env.log.dispatched.filter((type) => type === PING_EVENT).length;
        assertEqual(env.pongListeners(), 0, 'pong listeners after opening');
        assert(pings() >= 1, 'never asked');
        const [listeners, asked] = [env.activeListeners(), pings()];
        for (let i = 0; i < 20; i++) {
          tap(tb, tb.more, POINTERS[0]); // Opens the popover
          tb.env.advance(900);
          tap(tb, tb.plus, POINTERS[0]); // Closes it
          tb.env.advance(900);
          assertEqual([env.pongListeners(), env.activeListeners(), env.presenceListeners()], [0, listeners, userscriptHere ? 1 : 0], `visit ${i + 1}: [pong listeners, toolbar listeners, presence signal]`);
        }
        // Asked again on every visit until there is an answer, then never again
        if (userscriptHere) assertEqual([asked, pings()], [1, 1], 'pings [after opening, in the end]');
        else assert(pings() >= asked + 20, `asked only ${pings() - asked} times on 20 visits`);
        tb.inst.destroy();
        assertEqual([env.pongListeners(), env.activeListeners()], [0, 0], '[pong listeners, toolbar listeners] after closing');
      }
    });

    await check(`${a.name}: finds a userscript that has already opened (and closed) its own toolbar here`, () => {
      const env = createEnv({ stored: enabled });
      runIn(env, userscript, USERSCRIPT_FILE);
      env.instance().destroy();
      runIn(env, a.code, a.name);
      assertEqual([env.instance().launchMode, findButton(env, 'Auto-Open').getAttribute('aria-checked')], ['manual', 'true'], '[launchMode, aria-checked]');
    });

    await check(`${a.name}: a userscript that loads after the toolbar is noticed when the popover opens, or on the next tap`, () => {
      // Opened before document-idle: locked at first
      let tb = openToolbar(a, { autoOpen: true }, undefined, ALONE);
      assertEqual(row(tb), LOCKED, 'before it loads');
      runIn(tb.env, userscript, USERSCRIPT_FILE);
      assert(tb.env.instance() === tb.inst, 'the userscript replaced the open toolbar');
      tap(tb, tb.more, POINTERS[0]);
      assertEqual(row(tb), Object.assign({}, READY, ON), 'after opening the popover');
      // ...while the setup guide is on screen: the tap switches what the row shows (off) to on, whatever was saved
      for (const autoOpen of [true, false]) {
        tb = openAlone(a, { autoOpen });
        tap(tb, tb.autoOpen, POINTERS[0]);
        assert(tb.guideOpen(), 'guide not open');
        runIn(tb.env, userscript, USERSCRIPT_FILE);
        tb.env.advance(900);
        tap(tb, tb.autoOpen, POINTERS[0]);
        assertEqual([row(tb), tb.guideOpen(), tb.env.saved().autoOpen, tb.text()], [Object.assign({}, READY, ON), false, true, 'Auto On'], `saved ${autoOpen}: [row, guide, saved autoOpen, label]`);
      }
    });

    await check(`${a.name}: without the userscript the row reads "Requires Userscript" with its switch off, whatever is saved, and saves nothing`, () => {
      for (const stored of [undefined, autoOpenOff, enabled, pinnedFresh, JSON.stringify({ v: 1, speed: 2, x: 1, y: 2 }), '{oops']) {
        const tb = openStored(a, stored, undefined, ALONE);
        assertEqual(row(tb), LOCKED, `${stored}: row`);
        tap(tb, tb.more, POINTERS[0]);
        assertEqual([row(tb), tb.guideOpen(), tb.writes(), tb.env.store.get(STORAGE_KEY)], [LOCKED, false, 0, stored], `${stored}: popover open [row, guide, writes, stored record]`);
        assertEqual(tb.close.getAttribute('title'), 'Close', 'Close button title');
      }
      assertEqual(openToolbar(a).close.getAttribute('title'), 'Close (hold to turn off auto-open)', 'Close button title with the userscript');
    });

    await check(`${a.name}: a tap on the locked row unfolds the setup guide, a second one folds it (finger, mouse, Apple Pencil); Auto-Open never turns on`, () => {
      for (const kind of POINTERS) {
        for (const autoOpen of [false, true]) {
          const tb = openAlone(a, { autoOpen });
          const before = tb.env.store.get(STORAGE_KEY);
          for (const open of [true, false, true, false]) {
            tap(tb, tb.autoOpen, kind);
            const what = `${kind.name}, saved ${autoOpen}, ${open ? 'unfold' : 'fold'}`;
            assertEqual([tb.guideOpen(), row(tb)], [open, Object.assign({}, LOCKED, { expanded: String(open) })], `${what}: [guide, row]`);
            assertEqual([tb.popOpen(), tb.text(), tb.label.classList.contains('msg'), tb.playing()], [true, '1.0x', false, false], `${what}: [popover open, label, message, playing]`);
            assertEqual([tb.writes(), tb.env.store.get(STORAGE_KEY), tb.inst.getSettings().autoOpen], [0, before, autoOpen], `${what}: [writes, stored record, autoOpen in memory]`);
            tb.env.advance(900);
          }
          // "Got it" folds it, too
          tap(tb, tb.autoOpen, kind);
          tb.env.advance(900);
          tap(tb, tb.gotIt, kind);
          assertEqual([tb.guideOpen(), tb.popOpen(), row(tb), tb.writes()], [false, true, LOCKED, 0], `${kind.name}: "Got it" [guide, popover, row, writes]`);
          tb.env.advance(900);
          tap(tb, tb.autoOpen, kind);
          assert(tb.guideOpen(), `${kind.name}: does not unfold again after "Got it"`);
          assertEqual(tb.env.log.warnings, [], `${kind.name}: warnings`);
        }
      }
    });

    await check(`${a.name}: the guide is folded again whenever the popover was closed`, () => {
      for (const [how, close] of [
        ['More', (tb) => tap(tb, tb.more, POINTERS[0])],
        ['a tap on the page', (tb) => touchPage(tb)],
        ['a toolbar button', (tb) => tap(tb, tb.plus, POINTERS[0])],
        ['dragging the toolbar', (tb) => { const p = press(tb, tb.grip, 'touch', 60, 20); p.move(90, 20); p.release(); }],
        ['collapsing', (tb) => { click(tb.env, 'Collapse'); click(tb.env, 'Expand controls'); }]
      ]) {
        const tb = openAlone(a);
        tap(tb, tb.autoOpen, POINTERS[0]);
        assert(tb.guideOpen(), `${how}: guide not open`);
        close(tb);
        assertEqual([tb.popOpen(), tb.guideOpen(), row(tb).expanded], [false, false, 'false'], `${how}: [popover, guide, aria-expanded]`);
        tb.env.advance(900);
        tap(tb, tb.more, POINTERS[0]);
        assertEqual([tb.popOpen(), tb.guideOpen()], [true, false], `${how}: [popover, guide] on the next visit`);
      }
    });

    await check(`${a.name}: without the userscript a saved autoOpen survives every other change, and a long press on close`, () => {
      for (const autoOpen of [true, false]) {
        for (const hasCustomized of [true, false]) {
          const tb = openAlone(a, { autoOpen, hasCustomized });
          const kept = (what) => assertEqual([tb.env.saved().autoOpen, tb.inst.getSettings().autoOpen], [autoOpen, autoOpen], `${what}: autoOpen [saved, in memory]`);
          tap(tb, tb.autoNext, POINTERS[0]);
          kept('Auto-Next');
          tap(tb, tb.vertical, POINTERS[0]);
          kept('Vertical Layout');
          tap(tb, tb.plus, POINTERS[0]);
          kept('+');
          click(tb.env, 'Collapse');
          click(tb.env, 'Expand controls');
          kept('collapse and expand');
          assert(tb.writes() >= 5, `only ${tb.writes()} writes`);
        }
        for (const kind of POINTERS) {
          const tb = openToolbar(a, { autoOpen }, (env) => windowPage(env), ALONE);
          const before = tb.env.store.get(STORAGE_KEY);
          tb.inst.toggle();
          const p = press(tb, tb.close, kind.type);
          tb.env.advance(660);
          assertEqual([tb.playing(), tb.text(), tb.writes()], [false, '1.0x', 0], `${kind.name}: long press [playing, label, writes]`);
          p.release();
          if (kind.click) p.click();
          assert(tb.env.host(), `${kind.name}: the release closed at once`);
          tb.env.advance(700);
          assertEqual([!!tb.env.host(), tb.writes(), tb.env.store.get(STORAGE_KEY), tb.env.timers.size, tb.env.activeListeners()], [false, 0, before, 0, 0], `${kind.name}: [toolbar, writes, stored record, timers, listeners] after closing`);
        }
      }
    });

    await check(`${a.name}: without the userscript the dot on More follows Auto-Next only`, () => {
      for (const autoOpen of [true, false]) {
        const tb = openAlone(a, { autoOpen });
        const dot = () => tb.more.classList.contains('on');
        assertEqual(dot(), false, `saved autoOpen ${autoOpen}`);
        tap(tb, tb.autoNext, POINTERS[0]);
        assertEqual(dot(), true, 'Auto-Next on');
        tap(tb, tb.autoOpen, POINTERS[0]);
        assertEqual(dot(), true, 'Auto-Next on, guide open');
        tap(tb, tb.autoNext, POINTERS[0]);
        assertEqual(dot(), false, 'Auto-Next off');
        assertEqual(openToolbar(a, { autoOpen, autoNext: true }, undefined, ALONE).more.classList.contains('on'), true, 'Auto-Next saved as on');
      }
    });

    await check(`${a.name}: Auto-Next stays unlocked without the userscript: switch, countdown, navigation and Auto-Resume (SPA)`, () => {
      for (const kind of POINTERS) {
        const tb = openAlone(a);
        const next = tb.autoNext;
        for (const on of [true, false]) {
          tap(tb, next, kind);
          assertEqual([tb.env.saved().autoNext, next.getAttribute('aria-checked'), next.classList.contains('on'), next.classList.contains('locked'), tb.text()], [on, String(on), on, false, on ? 'Next On' : 'Next Off'], `${kind.name}: [saved, aria-checked, on, locked, label]`);
          tb.env.advance(900);
        }
        assertEqual([next.childNodes[1].childNodes[1].textContent, tb.guideOpen()], ['Next chapter at page end', false], '[subtitle, guide]');
      }
      let tb = atTheEnd(a, (env) => nextLink(env), {}, ALONE);
      assertEqual(playToEnd(tb), 'Next in 5s', 'countdown');
      tb.env.advance(5050);
      assertEqual(tb.env.log.navigations.map((n) => n.url), ['https://example.test/read/chapter-2'], 'navigations');
      tb = atTheEnd(a, (env) => addTo(env, 'button', {}, 'Next Chapter', { action: () => env.sandbox.history.pushState(null, '', '/read/chapter-2') }), {}, ALONE);
      playToEnd(tb);
      tb.env.advance(5050);
      tb.env.sandbox.pageYOffset = 0;
      scrollWindow(tb.env);
      assert(runFor(tb, 1500) !== null, 'did not resume on the next chapter (SPA)');
    });

    await check(`${a.name}: "Setup Guide" is a real link to ${GUIDE_FILE}, which exists and explains the setup, in a new tab, without any window.open`, () => {
      const tb = openAlone(a);
      const { guideLink: link, gotIt, guide, guideCard } = tb;
      assertEqual(['href', 'target', 'rel', 'draggable'].map((k) => link.getAttribute(k)), [GUIDE_URL, '_blank', 'noopener noreferrer', 'false'], 'link [href, target, rel, draggable]');
      assertEqual([link.localName, link.textContent.replace('\ufe0e', ''), gotIt.localName, gotIt.textContent], ['a', 'Setup Guide \u2197', 'button', 'Got it'], '[link, its text, button, its text]');
      assert(link.getAttribute('aria-label').startsWith('Setup Guide') && gotIt.getAttribute('aria-label').startsWith('Got it'), 'the labels must start with the visible text');
      const text = guideCard.childNodes[0].textContent;
      assertEqual(text, 'Auto-Open needs the free Userscript to launch automatically on page load.', 'copy');
      assertEqual(tb.pop.childNodes.indexOf(guide), tb.pop.childNodes.indexOf(tb.autoOpen) + 1, 'the card must follow the Auto-Open row');
      // The page, from what is really rendered: a file on the main branch of this repository, without any #anchor, that
      // starts with the guide
      const href = link.getAttribute('href');
      assert(!/[#?]/.test(href), `the link must lead to the top of the page: ${href}`);
      assert(href.startsWith(`${pkg.homepage}/blob/main/`), `not a page of this repository: ${href}`);
      const file = href.slice(`${pkg.homepage}/blob/main/`.length);
      assertEqual([file, existsSync(join(ROOT, file))], [GUIDE_FILE, true], '[file behind the link, exists]');
      assert(/^# .*Userscript.*Setup/.test(read(file)), `${file} must start with its title`);
    });

    await check(`${a.name}: "Setup Guide" opens exactly once per tap: finger, mouse, Apple Pencil, late clicks and clicks Safari never sends`, () => {
      // Counts what a browser would open: clicks on the link that nobody prevented (its own, or the script's click())
      const open = () => {
        const tb = openAlone(a);
        tap(tb, tb.autoOpen, POINTERS[0]);
        tb.env.advance(900);
        let sent = 0;
        tb.nativeClick = (node = tb.guideLink) => {
          const e = tb.fire(node, 'click', {});
          if (node === tb.guideLink && !e.defaultPrevented) sent++;
        };
        tb.opened = () => sent + tb.env.log.navigations.length;
        return tb;
      };
      for (const type of ['touch', 'mouse']) {
        const tb = open();
        const timers = tb.env.timers.size;
        const p = press(tb, tb.guideLink, type);
        assertEqual(tb.env.log.captures.filter((c) => c[2] === tb.guideLink), [], `${type}: pointer captured`);
        tb.env.advance(80);
        p.release();
        tb.nativeClick();
        assertEqual([tb.opened(), tb.env.timers.size <= timers], [1, true], `${type}: [opened, no fallback timer]`);
        tb.env.advance(3000);
        assertEqual([tb.opened(), tb.popOpen(), tb.guideOpen(), tb.pos(), tb.playing(), tb.writes()], [1, true, true, [100, 300], false, 0], `${type}: [opened, popover, guide, toolbar position, playing, writes] later`);
      }
      // Apple Pencil: Safari's click right away, late, or never
      for (const late of [0, 200, 390]) {
        const tb = open();
        const p = press(tb, tb.guideLink, 'pen');
        tb.env.advance(80);
        p.release();
        assertEqual(tb.opened(), 0, 'opened without a click');
        tb.env.advance(late);
        tb.nativeClick();
        assertEqual(tb.opened(), 1, `pen, click after ${late} ms: swallowed`);
        tb.env.advance(3000);
        assertEqual([tb.opened(), tb.env.log.clicks.length], [1, 0], `pen, click after ${late} ms: [opened, made-up clicks] later`);
      }
      let tb = open();
      let p = press(tb, tb.guideLink, 'pen');
      tb.env.advance(80);
      p.move(64, 25); // Trembling
      p.release();
      tb.env.advance(390);
      assertEqual(tb.opened(), 0, 'pen, no click: made up too early');
      tb.env.advance(20);
      assertEqual([tb.opened(), tb.env.log.navigations.map((n) => n.url), tb.env.log.clicks.length], [1, [GUIDE_URL], 1], 'pen, no click: [opened, URL, made-up clicks]');
      tb.env.advance(200);
      tb.nativeClick(); // ...and the click comes after all
      assertEqual(tb.opened(), 1, 'pen, click after the made-up one: opened twice');
      tb.env.advance(900);
      tb.nativeClick();
      assertEqual(tb.opened(), 2, 'a new click later must work again');
      // Two quick pencil taps, without any click or with one for the second tap only: one tab
      for (const clicks of [false, true]) {
        tb = open();
        for (let i = 0; i < 2; i++) {
          p = press(tb, tb.guideLink, 'pen');
          tb.env.advance(80);
          p.release();
          if (clicks && i === 1) tb.nativeClick();
          tb.env.advance(100);
        }
        tb.env.advance(3000);
        assertEqual(tb.opened(), 1, `two quick pencil taps (${clicks ? 'click for the second' : 'no clicks'})`);
      }
      // Sliding off the link is not a tap
      tb = open();
      p = press(tb, tb.guideLink, 'pen');
      p.move(60, 60);
      p.release();
      tb.env.advance(3000);
      assertEqual([tb.opened(), tb.pos()], [0, [100, 300]], 'pen drag: [opened, toolbar position]');
      // The row's own late click may land on the link, which has moved under the pencil: not a tap on the link
      tb = openAlone(a);
      press(tb, tb.autoOpen, 'pen').release();
      assert(tb.guideOpen(), 'guide not open');
      tb.env.advance(300);
      assertEqual(tb.fire(tb.guideLink, 'click', {}).defaultPrevented, true, "the row's late click opened the link");
      assertEqual(tb.fire(tb.guideLink, 'click', {}).defaultPrevented, false, 'only one click may be ignored');
      // A quick tap on the link right after the row, whose click never came, must open it (with or without a click)
      for (const clicks of [true, false]) {
        tb = open();
        press(tb, tb.autoOpen, 'pen').release();
        tb.env.advance(250);
        p = press(tb, tb.guideLink, 'pen');
        tb.env.advance(60);
        p.release();
        if (clicks) tb.nativeClick();
        tb.env.advance(3000);
        assertEqual(tb.opened(), 1, `pen on the row, then on the link (${clicks ? 'click' : 'no click'})`);
      }
      // "Got it" right after the link does not cancel the link
      tb = open();
      press(tb, tb.guideLink, 'pen').release();
      tb.env.advance(200);
      press(tb, tb.gotIt, 'pen').release();
      assert(!tb.guideOpen(), '"Got it" did not fold the guide');
      tb.env.advance(3000);
      assertEqual(tb.opened(), 1, 'pen on the link, then on "Got it"');
      // Closing the toolbar drops a click that was still due
      tb = open();
      press(tb, tb.guideLink, 'pen').release();
      tb.inst.destroy();
      tb.env.advance(3000);
      assertEqual([tb.opened(), tb.env.timers.size, tb.env.activeListeners()], [0, 0, 0], 'destroyed: [opened, timers, listeners]');
    });

    await check(`${a.name}: taps on the guide never reach the page (double-tap play / pause), nor scroll it, nor drag the toolbar`, () => {
      const tb = openAlone(a, {}, (env) => windowPage(env));
      tap(tb, tb.autoOpen, POINTERS[0]);
      tb.inst.toggle();
      for (const node of [tb.guideLink, tb.guideCard, tb.gotIt]) {
        for (let i = 0; i < 2; i++) {
          const t = [{ clientX: 60, clientY: 20 }];
          const p = press(tb, node, 'touch');
          const start = tb.fire(node, 'touchstart', { touches: t, changedTouches: t });
          const move = tb.fire(node, 'touchmove', { touches: t, changedTouches: t });
          p.move(150, 90);
          const end = tb.fire(node, 'touchend', { touches: [], changedTouches: t });
          p.release();
          assertEqual([start, move, end].map((e) => e.defaultPrevented), [false, false, false], `.${node.className}: touch events prevented (that would swallow the click)`);
          tb.env.advance(60);
        }
        assertEqual([tb.playing(), tb.pos(), tb.popOpen(), tb.wrap.classList.contains('dragging')], [true, [100, 300], true, false], `.${node.className}: [playing, toolbar position, popover, dragging]`);
      }
    });

    await check(`${a.name}: the popover with the guide open fits on every screen, in both layouts, and glides there only while the guide moves`, () => {
      for (const layout of ['horizontal', 'vertical']) {
        const sized = styled(a, { layout });
        const card = (size) => { // The card's height, from the stylesheet: border + padding + two lines of text + the buttons
          const s = sized.len(sized.guideCard, size, 'padding');
          return 2 + 2 * s + 2 * sized.len(sized.guideCard.childNodes[0], size, 'line-height') + sized.len(sized.guideCard.childNodes[1], size, 'margin-top') + sized.len(sized.guideLink, size, 'height');
        };
        for (const size of [...PHONES, ...WIDE, [844, 325]]) {
          const [W, H] = size;
          assertEqual(card(size), GUIDE_HEIGHT, 'card height');
          const folded = [sized.len(sized.pop, size, 'width'), popHeight(sized, size)];
          const compact = W <= 500;
          const [w, h] = layout === 'horizontal' ? [compact ? Math.min(329, W - 16) : 565, compact ? 46 : 50] : [compact ? 52 : 73, compact ? 301 : 449];
          if (h > H - 16) continue; // The toolbar itself does not fit: it uses the other layout (see updateOrientation)
          const tb = openToolbar(a, { layout }, (env) => Object.assign(env.sandbox, { innerWidth: W, innerHeight: H }), ALONE);
          tb.pop.getBoundingClientRect = () => at(0, 0, folded[0], folded[1] + tb.guide.getBoundingClientRect().height);
          for (const fx of [0, 0.5, 1]) {
            for (let fy = 0; fy <= 1; fy += 0.125) {
              const box = at(8 + fx * (W - 16 - w), 8 + fy * (H - 16 - h), w, h);
              const more = layout === 'horizontal' ? at(box.left + w - 116, box.top + 5, 34, 36) : at(box.left + 5, box.top + h - 119, 42, 36);
              tb.wrap._rect = box;
              tb.more._rect = more;
              const what = `${W}x${H}, ${layout} at ${box.left},${box.top}`;
              const inside = (height, state) => {
                const [x, y] = px(tb.pop);
                assert(x >= 8 && y >= 8 && x + folded[0] <= W - 8 && y + height <= H - 8, `${what}: ${state}: ${folded[0]}x${height} at ${x},${y} is off screen`);
              };
              const slides = () => tb.pop.classList.contains('sliding');
              tap(tb, tb.more, POINTERS[0]);
              const start = px(tb.pop);
              assert(!slides(), `${what}: slides in when it opens`);
              tap(tb, tb.autoOpen, POINTERS[0]);
              inside(folded[1] + GUIDE_HEIGHT, 'guide open');
              assert(slides(), `${what}: jumps when the guide opens`);
              // Where there was room before and still is, it stays on the same side, as close to the toolbar
              const [, y] = px(tb.pop);
              if (layout === 'horizontal' && box.top - 16 >= folded[1] + GUIDE_HEIGHT) assertEqual(y + folded[1] + GUIDE_HEIGHT, start[1] + folded[1], `${what}: bottom edge`);
              // Placed for the finished animation, whatever its progress: same spot halfway through
              const settled = px(tb.pop);
              tb.guide._rect = at(0, 0, 252, 40);
              tb.fire(tb.env.windowTarget, 'resize', { bubbles: false });
              assertEqual([px(tb.pop), slides()], [settled, false], `${what}: resize halfway through [position, sliding]`);
              tb.guide._rect = null;
              tap(tb, tb.gotIt, POINTERS[0]);
              assertEqual([px(tb.pop), slides()], [start, true], `${what}: folded again [position, sliding]`);
              tap(tb, tb.more, POINTERS[0]);
              assert(!tb.popOpen(), `${what}: not closed`);
              tb.env.advance(300);
            }
          }
          tb.inst.destroy();
        }
      }
      // A screen too low for it: as tall as the screen allows, and what is cut off counts when it folds again
      const tb = openAlone(a, {}, (env) => Object.assign(env.sandbox, { innerWidth: 844, innerHeight: 260 }));
      tb.pop.getBoundingClientRect = () => at(0, 0, 264, tb.guideOpen() ? 244 : 174);
      tap(tb, tb.autoOpen, POINTERS[0]);
      assertEqual([px(tb.pop)[1], tb.pop.style.maxHeight], [8, '244px'], 'low screen [top, max height]');
      tb.pop.getBoundingClientRect = () => at(0, 0, 264, 244); // Still unfolded when it starts to fold: 277 px of content
      Object.assign(tb.pop, { scrollHeight: 275, clientHeight: 242 });
      tb.guide._rect = at(0, 0, 252, GUIDE_HEIGHT);
      tb.wrap._rect = at(100, 202, 565, 50);
      tb.more._rect = at(400, 207, 38, 38);
      tap(tb, tb.gotIt, POINTERS[0]);
      assertEqual(px(tb.pop), [287, 20], 'low screen, folding: 174 px tall, above the toolbar');
      assertNoBadValues(tb.env);
    });
  }

  // The sections of a Markdown file whose heading matches `heading`
  const sectionsOf = (file, heading) => read(file).split(/^(?=#{1,6} )/m).filter((s) => heading.test(s.split('\n')[0]));
  const SETUP = [
    ['Install', '**Userscripts**', '**Stay**', 'App Store'],
    ['**Settings \u2192 Apps \u2192 Safari \u2192 Extensions**', '**Settings \u2192 Safari \u2192 Extensions**', 'turn', '**All Websites**'],
    ['Safari', 'script'],
    ['extensions icon', '**Userscripts**', '**Stay**', '**Install**'],
    ['Reload', 'loaded after it was installed']
  ];
  await check(`${GUIDE_FILE} and "Option 3" of README.md explain the same setup, step by step, with the same script URL`, () => {
    for (const [file, heading] of [[GUIDE_FILE, /^## .*Install the Userscript/], ['README.md', /^### Option 3: Safari Userscript/]]) {
      const found = sectionsOf(file, heading);
      assertEqual(found.length, 1, `${file}: sections for ${heading}`);
      const steps = found[0].match(/^\d+\. .+/gm) || [];
      SETUP.forEach((words, n) => {
        assert((steps[n] || '').startsWith(`${n + 1}. `), `${file}: step ${n + 1} of the setup is missing`);
        for (const w of words) assert(steps[n].includes(w), `${file}: step ${n + 1} of the setup must mention ${w}: ${JSON.stringify(steps[n])}`);
      });
      assert(found[0].includes(USERSCRIPT_RAW_URL), `${file}: the section must give the script URL`);
    }
    assert(sectionsOf('README.md', /^### Option 3: /)[0].includes(`](./${GUIDE_FILE})`), `README.md: "Option 3" must link to ${GUIDE_FILE}`);
  });
  await check(`${GUIDE_FILE} covers Auto-Open and Auto-Next, computers and "Requires Userscript", and all its links are known and work`, () => {
    const guideText = read(GUIDE_FILE);
    for (const [heading, words] of [
      [/^## .*Turn on Auto-Open/, ['`\u22ef`', '**Auto-Open**', '`Auto On`', '**Auto-Next**', 'Shortcut', 'Bookmarklet']],
      [/^## .*`Requires Userscript`/, ['Reload the page', '**All Websites**', 'Install the script again']],
      [/^## On a computer/, ['**Tampermonkey**', '**Violentmonkey**', USERSCRIPT_RAW_URL]]
    ]) {
      const found = sectionsOf(GUIDE_FILE, heading);
      assertEqual(found.length, 1, `sections for ${heading}`);
      for (const w of words) assert(found[0].includes(w), `"${found[0].split('\n')[0]}" must mention ${w}`);
    }
    // The only address outside of the repository is the script itself
    const urls = [...new Set(guideText.match(/\bhttps?:\/\/[^\s)`]+/g) || [])];
    assertEqual(urls, [USERSCRIPT_RAW_URL], 'URLs');
    const slug = (h) => h.trim().toLowerCase().replace(/[^\p{L}\p{N} _-]/gu, '').replace(/ /g, '-'); // GitHub's rule
    const links = [...guideText.matchAll(/\]\(([^)\s]+)\)/g)].map((m) => m[1]).filter((l) => l !== USERSCRIPT_RAW_URL);
    assert(links.length > 0, 'no links to the rest of the documentation');
    for (const l of links) {
      const m = /^\.\/([^#]+)(?:#(.+))?$/.exec(l);
      assert(m && existsSync(join(ROOT, m[1])), `broken link: ${l}`);
      if (m[2]) assert([...read(m[1]).matchAll(/^#{1,6} (.+)$/gm)].some((h) => slug(h[1]) === m[2]), `no such heading: ${l}`);
    }
  });

  await check('the guide card: folded it takes no space and cannot be tapped, it unfolds smoothly, and its controls are easy to hit', () => {
    const rules = cssRules(source);
    const has = (sel, decl) => assert((rules.get(sel) || '').includes(decl), `CSS rule "${sel}" must contain "${decl}"`);
    has('.guide', 'grid-template-rows: 0fr');
    has('.guide', 'visibility: hidden');
    assert(!/padding|margin|border/.test(rules.get('.guide') + rules.get('.guide-clip')), 'a folded guide must have no height of its own');
    has('.guide.on', 'grid-template-rows: 1fr');
    has('.guide.on', 'visibility: inherit'); // Not "visible": it would show inside a hidden popover
    has('.guide-clip', 'min-height: 0');
    has('.guide-clip', 'overflow: hidden');
    has('.pop.on .guide', 'transition: grid-template-rows .24s ease');
    has('.pop.on.sliding', 'left .24s ease, top .24s ease'); // In step with the guide
    assert(!rules.has('.pop.sliding'), 'a closing popover must keep its own fade');
    has('.opt.locked .sw', 'opacity: .45');
    has('.guide-row button, .guide-link', 'height: 40px');
    has('.guide-link', 'touch-action: none');
    has('.guide-link', '-webkit-user-drag: none');
    has('.guide-link', 'text-decoration: none');
  });

  section(`19. v${RELEASE_VERSION} release readiness`);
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
      assertEqual(urls.sort(), ['http://www.w3.org/2000/svg', GUIDE_URL], 'URLs in code (only the SVG namespace, and the Setup Guide link)');
      // The page only appears in the href of that one link: nothing requests it, the browser opens it on a tap
      assertEqual([code.split(pkg.homepage).length - 1, (code.match(/(?<!\.)\bhref:/g) || []).length], [1, 1], '[uses of the URL, href attributes set]');
      assert(!code.includes('githubusercontent') && !/window\.open|\bopen\(/.test(code), 'must not link the raw userscript or call window.open()');
    });
    await check(`${a.name}: settings are stored in localStorage only; sessionStorage holds nothing but the Auto-Resume flag (no cookies or IndexedDB)`, async () => {
      const code = (await minify(a.code, { compress: false, mangle: false, format: { comments: false } })).code;
      const other = /\b(cookie|cookieStore|indexedDB|caches)\b/.exec(code);
      assert(!other, `found ${other && other[0]}`);
      assert(code.includes('localStorage'), 'localStorage not used');
      const uses = [...code.matchAll(/\bsessionStorage\b\.?(\w*)/g)].map((m) => m[1]);
      assertEqual([...new Set(uses)].sort(), ['getItem', 'removeItem', 'setItem'], 'sessionStorage members used');
      const keys = [...new Set(code.match(/mwAutoScroll\.\w+/g))].sort();
      assertEqual(keys, [RESUME_KEY, STORAGE_KEY], 'storage keys in the code');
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
    const badge = readme.match(/img\.shields\.io\/badge\/version-v([\d.]+)-/g);
    assertEqual(badge, [`img.shields.io/badge/version-v${RELEASE_VERSION}-`], 'version badge');
    assert(readme.includes(`**Current version: v${RELEASE_VERSION}**`), 'the "Current version" line is out of date');
  });
  await check('README.md and CHANGELOG.md describe the one-row toolbar on iPhone and where its presets are', () => {
    for (const [file, text] of [['README.md', readme], ['CHANGELOG.md', read('CHANGELOG.md')]]) {
      const line = text.split('\n').find((l) => l.includes('**One-row toolbar on iPhone:**')) || '';
      const missing = ['**Slow / Normal / Fast**', '**`⋯`** popover', 'iPad'].filter((part) => !line.includes(part));
      assert(!missing.length, `${file} is missing: ${missing.join(', ')}`);
    }
  });
  await check('README.md describes the mini pill, and nothing still expands on a tap on the progress ring', () => {
    const missing = ['mini pill', '**Mini pill: ▶ / ❚❚**', '**Mini pill: expand**', 'progress ring'].filter((text) => !readme.includes(text));
    assert(!missing.length, `missing: ${missing.join(', ')}`);
    const stale = /floating button|collapsed button|tap the button to expand/.exec(readme);
    assert(!stale, `still describes the old collapsed button: ${stale && stale[0]}`);
  });
  await check('README.md relative links resolve to files in the repository', () => {
    const links = [...readme.matchAll(/\]\(\.\/([^)#?\s]+)\)/g)].map((m) => m[1]);
    assert(links.length > 0, 'no relative links found');
    for (const file of [SOURCE_FILE, BOOKMARKLET_FILE, USERSCRIPT_FILE, GUIDE_FILE, 'LICENSE']) {
      assert(links.includes(file), `README.md does not link ./${file}`);
    }
    const broken = links.filter((file) => !existsSync(join(ROOT, file)));
    assert(!broken.length, `broken links: ${broken.join(', ')}`);
  });
  await check('README.md in-page links (#...) point at existing headings', () => {
    // GitHub's rule: lower case, punctuation removed, spaces -> "-"
    const slug = (heading) => heading.trim().toLowerCase().replace(/[^\p{L}\p{N} _-]/gu, '').replace(/ /g, '-');
    const headings = new Set([...readme.matchAll(/^#{1,6} (.+)$/gm)].map((m) => slug(m[1])));
    const anchors = [...new Set([...readme.matchAll(/\]\(#([^)\s]+)\)/g)].map((m) => m[1]))];
    assert(anchors.length > 0, 'no in-page links found');
    const broken = anchors.filter((anchor) => !headings.has(anchor));
    assert(!broken.length, `broken in-page links: ${broken.map((a) => `#${a}`).join(', ')}`);
  });
  await check('README.md describes the More button, its three switches, Auto-Next, Auto-Resume and the two kinds of sites', () => {
    const required = ['`⋯`', '**Auto-Open**', '**Auto-Next**', '**Vertical Layout**', '**Auto-Resume:**', '`Next in 5s`', '`Now`', 'Userscript (with Auto-Open)', 'Shortcut / Bookmarklet', 'full reload', 'SPA'];
    const missing = required.filter((text) => !readme.includes(text));
    assert(!missing.length, `missing: ${missing.join(', ')}`);
    // Instructions must not send people to the buttons that v2.1.0 removed
    const stale = readme.match(/[Tt]ap (?:the )?\*\*(?:Pin|Layout)\*\*.*/g);
    assert(!stale, `still mentions a removed button: ${stale && stale[0]}`);
  });
  await check('PRIVACY.md documents every stored field, both storage keys and the 15-second lifetime of the flag', () => {
    const privacy = read('PRIVACY.md');
    // The fields come from what the script really writes, not from a list kept here
    const tb = openStored(manualArtifacts[0], undefined);
    tap(tb, tb.autoNext, POINTERS[0]);
    const fields = Object.keys(tb.env.saved());
    const required = [`version ${RELEASE_VERSION}`, ...fields.map((f) => `\`${f}\``), `\`${STORAGE_KEY}\``, `\`${RESUME_KEY}\``, '`sessionStorage`', '`ts`', '`from`', '15 seconds', 'never leaves the browser'];
    const missing = required.filter((text) => !privacy.includes(text));
    assert(fields.includes('autoNext'), `record without autoNext: ${fields}`);
    assert(!missing.length, `missing: ${missing.join(', ')}`);
  });
  await check(`README.md and PRIVACY.md describe the Shortcut's update check for version ${RELEASE_VERSION}`, () => {
    assert(readme.includes(`If a version other than \`${RELEASE_VERSION}\` is available`), 'README.md names another version');
    assert(read('PRIVACY.md').includes(`reported by RoutineHub differs from \`${RELEASE_VERSION}\``), 'PRIVACY.md names another version');
  });
  await check(`TERMS.md and PRIVACY.md name version ${RELEASE_VERSION} in their header`, () => {
    for (const file of ['TERMS.md', 'PRIVACY.md']) {
      const header = read(file).split('\n').slice(0, 4).join('\n');
      assert(header.includes(`**Auto-Scroll for Safari**, version ${RELEASE_VERSION}.`), `${file}: ${JSON.stringify(header)}`);
    }
  });
  await check('README.md, PRIVACY.md and CHANGELOG.md describe the locked Auto-Open row, its setup guide and the presence signal', () => {
    for (const [file, required] of [
      ['README.md', ['`Requires Userscript`', '`Setup Guide ↗`', 'opens only when you tap it', 'one silent listener']],
      ['PRIVACY.md', ['`Setup Guide ↗`', 'opens only when you tap it', `\`${GUIDE_URL}\``, "one event listener on the page's `document`", `\`${PING_EVENT}\``, `\`${PONG_EVENT}\``, 'without a referrer']],
      ['CHANGELOG.md', ['`Requires Userscript`', '`Setup Guide ↗`', '`Got it`', 'one silent event listener', `](./${GUIDE_FILE})`, `\`${PING_EVENT}\``, `\`${PONG_EVENT}\``]]
    ]) {
      const text = read(file);
      const missing = required.filter((part) => !text.includes(part));
      assert(!missing.length, `${file} is missing: ${missing.join(', ')}`);
      // The userscript does add a listener on every page now
      const stale = /without adding any UI, listeners|no UI or event listeners/.exec(text);
      assert(!stale, `${file} is out of date: ${stale && stale[0]}`);
    }
  });
  await check(`CHANGELOG.md has a dated ${RELEASE_VERSION} entry on top (after [Unreleased]) with Added and Changed, and links for both`, () => {
    const changelog = read('CHANGELOG.md');
    const entries = changelog.split(/^## (?=\[)/m).slice(1).filter((entry, i) => i > 0 || !entry.startsWith('[Unreleased]\n'));
    const latest = entries[0] || '';
    assert(new RegExp(`^\\[${RELEASE_VERSION.replace(/\./g, '\\.')}\\] - \\d{4}-\\d{2}-\\d{2}\\n`).test(latest), `the first entry is ${JSON.stringify(latest.split('\n')[0])}`);
    for (const heading of ['### Added', '### Changed']) assert(latest.includes(`\n${heading}\n`), `${heading} is missing`);
    for (const link of [`[Unreleased]: ${pkg.homepage}/compare/v${RELEASE_VERSION}...main`, `[${RELEASE_VERSION}]: ${pkg.homepage}/compare/`]) {
      assert(changelog.includes(`\n${link}`), `no link reference ${link}`);
    }
  });

  console.log(`\n${failures ? 'FAILED' : 'OK'}: ${passes} passed, ${failures} failed${only.length ? ` (only sections ${only.join(', ')})` : ''}`);
  process.exit(failures ? 1 : 0);
}

main().catch((err) => {
  console.error(`verify crashed: ${(err && err.stack) || err}`);
  process.exit(1);
});
