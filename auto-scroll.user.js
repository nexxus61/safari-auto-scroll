// ==UserScript==
// @name         Auto-Scroll for Safari
// @namespace    https://github.com/nexxus61/safari-auto-scroll
// @version      2.0.0
// @description  Floating frosted-glass auto-scroll toolbar for Safari on iOS & iPadOS with per-site auto-open.
// @author       Nexxus
// @match        *://*/*
// @run-at       document-idle
// @grant        none
// @noframes
// @homepageURL  https://github.com/nexxus61/safari-auto-scroll
// @updateURL    https://raw.githubusercontent.com/nexxus61/safari-auto-scroll/main/auto-scroll.user.js
// @downloadURL  https://raw.githubusercontent.com/nexxus61/safari-auto-scroll/main/auto-scroll.user.js
// @license      MIT
// ==/UserScript==

// GENERATED FILE - do not edit. Built from auto-scroll.js by `npm run build`.

(() => {
  'use strict';

  // ---- Scenario A (whitelist): run only on sites where auto-open is enabled ----
  // Reads localStorage only. When auto-open is off, or storage is missing, blocked or invalid,
  // this returns before touching the DOM: no Shadow DOM, no event listeners, no mutations.
  // A record without a boolean `hasCustomized` is a v1.1 record, which never auto-opens.
  let autoOpen = false;
  try {
    const raw = window.localStorage.getItem("mwAutoScroll.v1");
    const saved = raw ? JSON.parse(raw) : null;
    autoOpen = !!saved && typeof saved === 'object' && saved.autoOpen === true && typeof saved.hasCustomized === 'boolean';
  } catch (_) {
    autoOpen = false;
  }
  if (!autoOpen) return;

  // ---- Existing-instance guard ----
  // The user may have opened the toolbar (bookmarklet / Shortcut) before document-idle:
  // leave it alone instead of toggling it closed. The host check covers other JS worlds.
  try {
    if (window.__mwAutoScrollInstance__) return;
    if (document.querySelector("mw-autoscroll-host")) return;
  } catch (_) {
    return;
  }

  // ---- Core: auto-scroll.js (launch mode 'auto') ----
(() => {
  'use strict';

  // ---- Launch mode (build hook) ----
  // 'manual': started by the Apple Shortcut or the bookmarklet. Toggles the toolbar open/closed (v1.1 behavior).
  // 'auto'  : started by the userscript (auto-open). Never closes an open toolbar and never calls completion(),
  //           always starts paused, and opens as a dimmed collapsed button (Silent Start) until the site is customized.
  // scripts/build.mjs rewrites this exact line for auto-scroll.user.js, so keep it on a single line.
  const LAUNCH_MODE = 'auto';

  const INSTANCE_KEY = '__mwAutoScrollInstance__';
  const HOST_TAG = 'mw-autoscroll-host';
  const DESTROY_EVENT = 'mwautoscroll:destroy';
  let instance = null;

  try {
    // ---- Toggle (single instance / singleton) ----
    const prev = window[INSTANCE_KEY];
    if (prev && typeof prev.destroy === 'function') {
      if (LAUNCH_MODE === 'manual') prev.destroy(); // An auto launch leaves an open toolbar untouched
      return;
    }
    // If an instance was created in a different JS context, close it via the DOM
    const orphan = document.querySelector(HOST_TAG);
    if (orphan) {
      if (LAUNCH_MODE === 'manual') {
        try { orphan.dispatchEvent(new CustomEvent(DESTROY_EVENT)); } catch (_) {}
        try { if (orphan.isConnected) orphan.remove(); } catch (_) {}
      }
      return;
    }
    instance = createAutoScroll({ launchMode: LAUNCH_MODE });
    window[INSTANCE_KEY] = instance;
  } catch (err) {
    try { if (instance) instance.destroy(); } catch (_) {}
    try { console.warn('[AutoScroll] failed to initialize:', err); } catch (_) {}
  } finally {
    // Apple Shortcuts: tells the "Run JavaScript on Webpage" action that the script finished.
    // scripts/build.mjs removes the next line from auto-scroll.user.js, so keep it on a single line.
    // (userscript build: the Apple Shortcuts completion call is omitted here)
  }

  function createAutoScroll(options) {
    // ================= SETTINGS =================
    const AUTO_START = false;              // Set to true to start scrolling as soon as the script runs (manual launch only)
    const SLOWDOWN_FACTOR = 1.75;          // All profiles (and manual speeds) are divided by this factor
    const BASE_PX_PER_SEC = 360 / SLOWDOWN_FACTOR; // 1.0x ≈ 205.7 px/s (previously 360 px/s)
    const MIN_SPEED = 0.1;
    const MAX_SPEED = 10.0;
    const SPEED_STEP = 0.1;
    const PROFILES = [
      { key: 'slow', label: 'Slow', value: 0.5 },
      { key: 'normal', label: 'Normal', value: 1.0 },
      { key: 'fast', label: 'Fast', value: 2.0 }
    ];
    const LAYOUTS = ['horizontal', 'vertical'];
    const STORAGE_KEY = 'mwAutoScroll.v1'; // Unchanged since v1.1 so saved per-site settings carry over
    const SCHEMA_VERSION = 2;              // v2 adds autoOpen + hasCustomized to the same record
    const MAX_DT = 0.05;
    const START_EASE_MS = 500;
    const CHANGE_EASE_MS = 400;
    const TOUCH_COOLDOWN_MS = 250;
    const DBL_TAP_MS = 300;
    const DBL_TAP_DIST = 30;
    const TAP_MOVE_TOLERANCE = 10;
    const TAP_MAX_HOLD_MS = 500;
    const DRAG_THRESHOLD = 6;
    const IDLE_MS = 3500;
    const EDGE = 8;
    const BOTTOM_TOLERANCE = 2;
    const BOTTOM_CONFIRM_MS = 500;
    const STUCK_CONFIRM_MS = 1200;
    const MIN_CONTAINER_RATIO = 0.6;
    const PEN_DEDUPE_MS = 700;
    const HOLD_DELAY_MS = 350;             // Press and hold + / - this long to start repeating
    const HOLD_INTERVAL_MS = 80;           // Repeat interval at first
    const HOLD_FAST_INTERVAL_MS = 45;      // Repeat interval after accelerating
    const HOLD_ACCEL_AFTER_MS = 1200;      // Holding time before the repeat starts to accelerate
    const HOLD_ACCEL_RAMP_MS = 800;        // The acceleration eases in over this time
    const HOLD_SLOP = 24;                  // While repeating, moving this far off the button stops the repeat
    const SCRUB_DEADZONE = 6;              // Movement on the speed label before scrubbing starts
    const SCRUB_PX_PER_STEP = 15;          // Scrub distance per 0.1x step
    const PROG_EASE_MS = 200;              // Lazy-load growth: time constant for easing the progress back
    const PROG_MAX_DT = 50;                // ...and the most time one progress update may ease over
    const RING_LEN = 2 * Math.PI * 23;     // Circumference of the collapsed button's progress ring (r = 23)
    const STATUS_MS = 1500;                // How long "Auto On" / "Auto Off" replaces the speed label
    const LONG_PRESS_MS = 650;             // Hold the close button this long to turn auto-open off
    const CLOSE_CONFIRM_MS = 650;          // ...then "Auto Off" shows this long before the toolbar closes
    const RESYNC_MS = 250;                 // Re-detect the scroll target this long after an SPA navigation / view swap
    const PASSIVE = { passive: true };

    // How this instance was started: 'manual' (Shortcut / bookmarklet) or 'auto' (userscript auto-open).
    const LAUNCH = options && options.launchMode === 'auto' ? 'auto' : 'manual';

    const now = () => performance.now();
    const noop = () => {};

    const CSS = `
:host { all: initial; }
*, *::before, *::after { box-sizing: border-box; }
.wrap {
  position: fixed; left: 0; top: 0;
  width: max-content;
  pointer-events: auto;
  touch-action: none;
  -webkit-user-select: none; user-select: none;
  -webkit-touch-callout: none;
  -webkit-tap-highlight-color: transparent;
  -webkit-text-size-adjust: 100%;
  font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Helvetica Neue", Arial, sans-serif;
  font-size: 14px; line-height: 1; color: #fff;
  opacity: 1;
  transition: opacity .5s ease;
}
.wrap.dim { opacity: .25; }
.wrap.dragging { opacity: 1; transition: none; }
.bar {
  display: flex; flex-wrap: wrap; align-items: center; gap: 4px;
  padding: 5px;
  max-width: calc(100vw - 16px);
  border-radius: 18px;
  background: rgba(24, 24, 28, .6);
  -webkit-backdrop-filter: blur(20px) saturate(170%);
  backdrop-filter: blur(20px) saturate(170%);
  border: 1px solid rgba(255, 255, 255, .14);
  box-shadow: 0 10px 30px rgba(0, 0, 0, .35), inset 0 1px 0 rgba(255, 255, 255, .08);
}
.wrap.collapsed .bar { display: none; }
.grip {
  flex: none; width: 24px; height: 38px;
  display: flex; align-items: center; justify-content: center;
  color: rgba(255, 255, 255, .42);
  cursor: grab;
}
.wrap.dragging .grip { cursor: grabbing; }
.sep { flex: none; width: 1px; height: 22px; margin: 0 2px; background: rgba(255, 255, 255, .16); }
svg { display: block; pointer-events: none; }
button {
  -webkit-appearance: none; appearance: none;
  flex: none; margin: 0; padding: 0 10px;
  min-width: 38px; height: 38px;
  border: 0; border-radius: 12px; outline: none;
  background: rgba(255, 255, 255, .09);
  color: #fff; font: inherit;
  display: inline-flex; align-items: center; justify-content: center;
  cursor: pointer;
  touch-action: none;
  -webkit-tap-highlight-color: transparent;
  transition: background-color .18s ease, transform .12s ease, box-shadow .25s ease, color .18s ease;
}
button:active { transform: scale(.94); background: rgba(255, 255, 255, .22); }
.play { min-width: 46px; background: #0a84ff; }
.play:active { background: #3d9bff; }
.wrap.is-playing .play { background: #ff9f0a; }
.wrap.is-playing .play:active { background: #ffb340; }
.i-pause { display: none; }
.wrap.is-playing .i-play { display: none; }
.wrap.is-playing .i-pause { display: block; }
.seg { flex: none; display: flex; gap: 2px; padding: 2px; border-radius: 13px; background: rgba(0, 0, 0, .25); }
.seg button {
  height: 34px; min-width: 34px; padding: 0 11px;
  border-radius: 10px; background: transparent;
  color: rgba(255, 255, 255, .78);
  font-size: 13px; font-weight: 600; letter-spacing: .1px;
}
.seg button.active { background: rgba(255, 255, 255, .95); color: #111; box-shadow: 0 1px 4px rgba(0, 0, 0, .3); }
.step { padding: 0; }
.layout { padding: 0; }
/* ---- Auto-open pin: tilted when off; upright, filled and tinted when on ---- */
.pin { padding: 0; }
.pin svg { transform: rotate(45deg); transition: transform .18s ease; }
.pin.on { background: rgba(10, 132, 255, .38); box-shadow: inset 0 0 0 1px rgba(10, 132, 255, .9); }
.pin.on:active { background: rgba(10, 132, 255, .55); }
.pin.on svg { transform: none; }
.pin.on path { fill: currentColor; }
.speed {
  flex: none; min-width: 56px; text-align: center;
  align-self: stretch;
  display: flex; align-items: center; justify-content: center;
  border-radius: 10px;
  font-size: 15px; font-weight: 600;
  font-variant-numeric: tabular-nums;
  font-feature-settings: "tnum" 1;
  white-space: nowrap;
  cursor: ew-resize;
  touch-action: none;
  transition: background-color .18s ease;
}
.speed.scrubbing { background: rgba(255, 255, 255, .18); }
.wrap.scrubbing { opacity: 1; transition: none; }
.close:active { background: rgba(255, 69, 58, .65); }
.fab {
  display: none;
  width: 50px; height: 50px; min-width: 50px; padding: 0;
  border-radius: 50%;
  background: rgba(24, 24, 28, .62);
  -webkit-backdrop-filter: blur(20px) saturate(170%);
  backdrop-filter: blur(20px) saturate(170%);
  border: 1px solid rgba(255, 255, 255, .16);
  box-shadow: 0 8px 24px rgba(0, 0, 0, .35);
  color: rgba(255, 255, 255, .92);
  position: relative;
}
.wrap.collapsed .fab { display: inline-flex; }
.wrap.is-playing .fab { color: #30d158; box-shadow: 0 0 0 2.5px #30d158, 0 8px 24px rgba(0, 0, 0, .35); }
.fab:active { transform: scale(.92); }

/* ---- Layout toggle icon: shows the layout it will switch TO ---- */
.i-layout-h { display: none; }
.wrap.is-vertical .i-layout-v { display: none; }
.wrap.is-vertical .i-layout-h { display: block; }

/* ---- Vertical layout ---- */
.wrap.is-vertical .bar {
  flex-direction: column;
  flex-wrap: nowrap;
  align-items: center;
  max-width: none;
  max-height: calc(100vh - 16px);
  overflow-y: auto;
  overflow-x: hidden;
}
.wrap.is-vertical .grip { width: 38px; height: 16px; }
.wrap.is-vertical .grip-icon { transform: rotate(90deg); }
.wrap.is-vertical .sep { width: 26px; height: 1px; margin: 2px 0; }
.wrap.is-vertical .seg { flex-direction: column; align-self: stretch; }
.wrap.is-vertical .seg button { width: 100%; padding: 0 7px; font-size: 12px; }
.wrap.is-vertical .speed { min-width: 0; padding: 5px 0; font-size: 14px; cursor: ns-resize; }
/* "Auto On" / "Auto Off": smaller text in the same box (line-height pinned), so the toolbar never resizes */
.wrap .speed.msg { font-size: 12px; line-height: 14px; }

/* ---- Reading progress: out of flow and pointer-events: none, so it never changes the toolbar's
   size or catches a tap, hold, drag or scrub. --p (0..1) is set on .prog by the script. ---- */
.prog {
  position: absolute; left: 1px; top: 1px; right: 1px; bottom: 1px;
  border-radius: 17px; overflow: hidden;
  pointer-events: none;
  box-shadow: inset 0 -2px rgba(255, 255, 255, .07);
}
.wrap.collapsed .prog { display: none; }
.pf {
  position: absolute; left: 0; bottom: 0;
  width: 100%; height: 2px;
  background: rgba(255, 255, 255, .55);
  transform-origin: 0 0;
  transform: scaleX(var(--p, 0));
  transition: transform .35s ease-out;
}
.pv { display: none; top: 0; width: 2px; height: 100%; transform: scaleY(var(--p, 0)); }
.wrap.is-vertical .prog { box-shadow: inset 2px 0 rgba(255, 255, 255, .07); }
.wrap.is-vertical .ph { display: none; }
.wrap.is-vertical .pv { display: block; }
.ring { position: absolute; left: -1px; top: -1px; transform: rotate(-90deg); }
.ring circle { fill: none; stroke-width: 2; }
.rt { stroke: rgba(255, 255, 255, .12); }
.ra { stroke: rgba(255, 255, 255, .8); transition: stroke-dashoffset .35s ease-out; }
`;

    const STROKE = { fill: 'none', stroke: 'currentColor', 'stroke-width': '2.2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' };
    const SHAPE = {
      play: [['path', { d: 'M8 5.2v13.6c0 .8.9 1.3 1.6.9l10.3-6.8c.6-.4.6-1.4 0-1.8L9.6 4.3C8.9 3.9 8 4.4 8 5.2z', fill: 'currentColor' }]],
      pause: [
        ['rect', { x: '6', y: '4.5', width: '4', height: '15', rx: '1.3', fill: 'currentColor' }],
        ['rect', { x: '14', y: '4.5', width: '4', height: '15', rx: '1.3', fill: 'currentColor' }]
      ],
      minus: [['path', Object.assign({ d: 'M5 12h14' }, STROKE)]],
      plus: [['path', Object.assign({ d: 'M12 5v14M5 12h14' }, STROKE)]],
      layoutH: [
        ['rect', Object.assign({ x: '2.5', y: '8', width: '19', height: '8', rx: '2.6' }, STROKE)],
        ['circle', { cx: '7.5', cy: '12', r: '1.2', fill: 'currentColor' }],
        ['circle', { cx: '12', cy: '12', r: '1.2', fill: 'currentColor' }],
        ['circle', { cx: '16.5', cy: '12', r: '1.2', fill: 'currentColor' }]
      ],
      layoutV: [
        ['rect', Object.assign({ x: '8', y: '2.5', width: '8', height: '19', rx: '2.6' }, STROKE)],
        ['circle', { cx: '12', cy: '7.5', r: '1.2', fill: 'currentColor' }],
        ['circle', { cx: '12', cy: '12', r: '1.2', fill: 'currentColor' }],
        ['circle', { cx: '12', cy: '16.5', r: '1.2', fill: 'currentColor' }]
      ],
      collapse: [['path', Object.assign({ d: 'M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5' }, STROKE)]],
      close: [['path', Object.assign({ d: 'M6.5 6.5l11 11M17.5 6.5l-11 11' }, STROKE)]],
      pin: [['path', Object.assign({ d: 'M8 3.5h8M9.5 3.5V9l-3 4.5h11l-3-4.5V3.5M12 13.5V21' }, STROKE)]],
      grip: [
        ['circle', { cx: '9', cy: '6', r: '1.6', fill: 'currentColor' }],
        ['circle', { cx: '15', cy: '6', r: '1.6', fill: 'currentColor' }],
        ['circle', { cx: '9', cy: '12', r: '1.6', fill: 'currentColor' }],
        ['circle', { cx: '15', cy: '12', r: '1.6', fill: 'currentColor' }],
        ['circle', { cx: '9', cy: '18', r: '1.6', fill: 'currentColor' }],
        ['circle', { cx: '15', cy: '18', r: '1.6', fill: 'currentColor' }]
      ]
    };

    // ================= STATE =================
    let destroyed = false;
    const listeners = [];
    const timers = new Set();
    const tempStyles = [];
    const actions = new Map();
    const stepDirs = new Map(); // + / - button -> +1 / -1 (hold-to-repeat)

    let host = null, root = null, wrap = null, btnPlay = null, btnLayout = null, btnPin = null, btnClose = null, fab = null, speedLabel = null;
    let progEl = null, ringArc = null, bar = null;
    const profileButtons = [];

    const state = loadSettings();
    // Silent Start: an auto launch on a site the user has not customized opens as a dimmed collapsed
    // button. Only the in-memory state changes; nothing is saved until the user interacts.
    const silent = LAUNCH === 'auto' && !state.hasCustomized;
    if (silent) state.collapsed = true;
    let playing = false;
    let target = null;
    let retargeted = false;
    let rafId = 0, lastTs = 0, accumulator = 0;
    let tween = { from: 0, to: 0, start: 0, dur: 0 };
    let touching = false, cooldownUntil = 0, wasBlocked = false;
    let bottomSince = 0, stuckSince = 0;
    let tap = null, lastTap = null;
    let drag = null, suppressClickUntil = 0;
    let penPress = null, penFiredBtn = null, penFiredAt = 0;
    let hold = null, holdBlock = null; // Hold-to-repeat on + / -, and the release click it swallows
    let scrub = null;                  // Speed scrubbing on the speed label
    let idleTimer = 0, resizeTimer = 0, orientTimer = 0, labelTimer = 0, navTimer = 0, closeConfirm = 0;
    let labelOverride = null, labelMsg = false; // labelMsg: the override is a status message ("Auto On" / "Auto Off")
    let closeHold = null;              // Long press on the close button
    let lastPath = curPath();          // SPA navigation: only a pathname change counts (not #hash / ?query)
    const histHooks = [];              // Our history.pushState / replaceState wrappers
    let wakeLock = null, wakePending = false;
    // Reading progress: progShown = displayed ratio, progKey = last value written to the DOM (x1000),
    // progEasing = easing back after lazy-loaded content made the page taller, progSnap = next update shows the raw ratio
    let progShown = 0, progTop = 0, progMax = 0, progTs = 0, progKey = -1, progEasing = false, progSnap = true;
    let progRaf = 0, scrollEl = null;   // Pending progress frame; container whose scroll listener is attached

    const api = {
      destroy,
      toggle: () => togglePlay(),
      launchMode: LAUNCH,
      getSettings: () => Object.assign({}, state) // Read-only snapshot of this site's settings
    };

    try {
      buildUI();
      bindEvents();
      prepareDocumentStyles();
      updateUI();          // Fills the speed label before updateOrientation() measures the bar
      updateOrientation();
      clampAndApply();
      setTarget(detectTarget(false));
      updateProgress();
      if (!silent) wake(); // Silent Start stays dimmed (no idle timer) until the user interacts
      if (AUTO_START && LAUNCH === 'manual') play(); // An auto launch always starts paused
    } catch (err) {
      destroy();
      throw err;
    }
    return api;

    // ================= HELPERS =================
    function on(t, type, fn, opts) {
      if (!t || typeof t.addEventListener !== 'function') return;
      t.addEventListener(type, fn, opts);
      listeners.push([t, type, fn, opts]);
    }

    function later(fn, ms) {
      const id = setTimeout(() => {
        timers.delete(id);
        if (!destroyed) fn();
      }, ms);
      timers.add(id);
      return id;
    }

    function cancel(id) {
      if (id) {
        clearTimeout(id);
        timers.delete(id);
      }
      return 0;
    }

    function setTempStyle(node, prop, value) {
      if (!node || !node.style) return;
      const known = tempStyles.some((s) => s.el === node && s.prop === prop);
      if (!known) {
        tempStyles.push({
          el: node,
          prop,
          value: node.style.getPropertyValue(prop),
          priority: node.style.getPropertyPriority(prop)
        });
      }
      node.style.setProperty(prop, value, 'important');
    }

    function restoreTempStyles() {
      for (let i = tempStyles.length - 1; i >= 0; i--) {
        const s = tempStyles[i];
        try {
          if (s.value) s.el.style.setProperty(s.prop, s.value, s.priority);
          else s.el.style.removeProperty(s.prop);
        } catch (_) {}
      }
      tempStyles.length = 0;
    }

    function setTouchActionIfAuto(node) {
      if (!node || !node.style) return;
      try {
        const ta = getComputedStyle(node).touchAction;
        if (!ta || ta === 'auto') setTempStyle(node, 'touch-action', 'manipulation');
      } catch (_) {}
    }

    function clampSpeed(v) {
      const c = Math.min(MAX_SPEED, Math.max(MIN_SPEED, v));
      return Math.round(c * 10) / 10;
    }

    function profileKeyFor(v) {
      const p = PROFILES.find((pr) => Math.abs(pr.value - v) < 0.001);
      return p ? p.key : null;
    }

    // ================= PERSISTENCE =================
    function defaultSettings() {
      // layout: null = automatic (follows screen orientation), 'horizontal' / 'vertical' = manual choice
      // autoOpen: open the toolbar automatically on this site (userscript whitelist)
      // hasCustomized: the user has changed a setting on this site
      return {
        speed: 1.0, profile: 'normal', x: null, y: null, collapsed: false, layout: null,
        autoOpen: false, hasCustomized: false
      };
    }

    function loadSettings() {
      const s = defaultSettings();
      try {
        const raw = window.localStorage.getItem(STORAGE_KEY);
        if (raw) {
          const o = JSON.parse(raw);
          if (o && typeof o === 'object' && !Array.isArray(o)) {
            if (typeof o.speed === 'number' && isFinite(o.speed)) s.speed = clampSpeed(o.speed);
            if (typeof o.x === 'number' && isFinite(o.x) && typeof o.y === 'number' && isFinite(o.y)) {
              s.x = o.x;
              s.y = o.y;
            }
            if (typeof o.collapsed === 'boolean') s.collapsed = o.collapsed;
            if (LAYOUTS.indexOf(o.layout) !== -1) s.layout = o.layout;
            if (typeof o.hasCustomized === 'boolean') {
              s.hasCustomized = o.hasCustomized;
              s.autoOpen = o.autoOpen === true;
            } else {
              // Legacy v1.1 record: the user already configured this site, and auto-open did not exist yet
              s.hasCustomized = true;
              s.autoOpen = false;
            }
          }
        }
      } catch (_) {
        return defaultSettings();
      }
      s.profile = profileKeyFor(s.speed);
      return s;
    }

    function saveSettings(options) {
      // Every save path (speed, layout, position, collapse) is a user change, so it marks the site as customized.
      // Pass { customized: false } for a save that must not do that (the auto-open pin).
      if (!(options && options.customized === false)) state.hasCustomized = true;
      // A site that is not customized stores the defaults plus autoOpen, so the Silent Start state
      // (collapsed) and the computed default position never end up in storage
      const s = state.hasCustomized ? state : Object.assign(defaultSettings(), { autoOpen: state.autoOpen });
      try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify({
          v: SCHEMA_VERSION,
          speed: s.speed,
          profile: s.profile,
          x: s.x,
          y: s.y,
          collapsed: s.collapsed,
          layout: s.layout,
          autoOpen: s.autoOpen,
          hasCustomized: s.hasCustomized
        }));
      } catch (_) {}
    }

    // ================= UI =================
    function el(tag, cls, attrs) {
      const e = document.createElement(tag);
      if (cls) e.className = cls;
      if (attrs) for (const k in attrs) e.setAttribute(k, attrs[k]);
      return e;
    }

    function icon(shapes, size, cls, box) {
      const NS = 'http://www.w3.org/2000/svg';
      const svg = document.createElementNS(NS, 'svg');
      svg.setAttribute('viewBox', box || '0 0 24 24');
      svg.setAttribute('width', String(size || 18));
      svg.setAttribute('height', String(size || 18));
      svg.setAttribute('aria-hidden', 'true');
      svg.setAttribute('focusable', 'false');
      if (cls) svg.setAttribute('class', cls);
      shapes.forEach(([tag, attrs]) => {
        const s = document.createElementNS(NS, tag);
        for (const k in attrs) s.setAttribute(k, attrs[k]);
        svg.appendChild(s);
      });
      return svg;
    }

    function applyStyles(r) {
      try {
        if ('adoptedStyleSheets' in r && typeof CSSStyleSheet === 'function' && 'replaceSync' in CSSStyleSheet.prototype) {
          const sheet = new CSSStyleSheet();
          sheet.replaceSync(CSS);
          r.adoptedStyleSheets = [sheet];
          return;
        }
      } catch (_) {}
      const st = document.createElement('style');
      st.textContent = CSS;
      r.appendChild(st);
    }

    function guard(fn) {
      return (e) => {
        e.preventDefault();
        e.stopPropagation();
        const btn = e.currentTarget;
        // If Apple Pencil already fired this action, ignore the click that follows (prevents double firing)
        if (penFiredBtn && btn === penFiredBtn && now() - penFiredAt < PEN_DEDUPE_MS) {
          penFiredBtn = null;
          return;
        }
        // A hold-to-repeat already stepped the speed: the click on release must not add one more step
        if (holdBlock && holdBlock.btn === btn) {
          const blocked = now() < holdBlock.until;
          holdBlock = null;
          if (blocked) return;
        }
        if (now() < suppressClickUntil) return;
        wake();
        fn();
      };
    }

    function bindAction(btn, fn) {
      actions.set(btn, fn);
      on(btn, 'click', guard(fn));
    }

    function firePenAction(btn) {
      const fn = actions.get(btn);
      if (!fn || destroyed) return;
      if (now() < suppressClickUntil) return;
      // After a hold-to-repeat, lifting the pencil fires nothing. The block is left in place for the
      // click Safari may still send, and the next pointerdown clears it.
      if (holdBlock && holdBlock.btn === btn && now() < holdBlock.until) return;
      penFiredBtn = btn;
      penFiredAt = now();
      wake();
      fn();
    }

    function sep() {
      return el('div', 'sep', { 'aria-hidden': 'true' });
    }

    function buildUI() {
      host = document.createElement(HOST_TAG);
      host.setAttribute('data-mw-autoscroll', '');
      host.style.cssText = [
        'all:initial!important',
        'position:fixed!important',
        'top:0!important',
        'left:0!important',
        'width:0!important',
        'height:0!important',
        'margin:0!important',
        'padding:0!important',
        'border:0!important',
        'overflow:visible!important',
        'display:block!important',
        'z-index:2147483647!important',
        'pointer-events:none!important',
        'transform:none!important',
        'filter:none!important',
        'contain:none!important'
      ].join(';');

      root = host.attachShadow({ mode: 'closed' });
      applyStyles(root);

      wrap = el('div', silent ? 'wrap dim' : 'wrap', { role: 'toolbar', 'aria-label': 'Auto-scroll' });
      bar = el('div', 'bar');

      const grip = el('div', 'grip', { 'aria-hidden': 'true' });
      grip.appendChild(icon(SHAPE.grip, 18, 'grip-icon'));

      btnPlay = el('button', 'play', { type: 'button', 'aria-label': 'Play' });
      btnPlay.appendChild(icon(SHAPE.play, 18, 'i-play'));
      btnPlay.appendChild(icon(SHAPE.pause, 18, 'i-pause'));
      bindAction(btnPlay, togglePlay);

      const seg = el('div', 'seg');
      PROFILES.forEach((p) => {
        const b = el('button', 'prof', { type: 'button', 'aria-label': p.label + ' (' + p.value.toFixed(1) + 'x)' });
        b.textContent = p.label;
        bindAction(b, () => setSpeed(p.value));
        profileButtons.push({ btn: b, profile: p });
        seg.appendChild(b);
      });

      const btnMinus = el('button', 'step', { type: 'button', 'aria-label': 'Decrease speed' });
      btnMinus.appendChild(icon(SHAPE.minus, 18));
      bindAction(btnMinus, () => setSpeed(state.speed - SPEED_STEP));
      stepDirs.set(btnMinus, -1);

      speedLabel = el('span', 'speed', { 'aria-live': 'polite' });

      const btnPlus = el('button', 'step', { type: 'button', 'aria-label': 'Increase speed' });
      btnPlus.appendChild(icon(SHAPE.plus, 18));
      bindAction(btnPlus, () => setSpeed(state.speed + SPEED_STEP));
      stepDirs.set(btnPlus, 1);

      btnPin = el('button', 'pin', { type: 'button', 'aria-label': 'Auto-open on this site', title: 'Auto-open on this site', 'aria-pressed': 'false' });
      btnPin.appendChild(icon(SHAPE.pin, 18));
      bindAction(btnPin, () => setAutoOpen(!state.autoOpen));

      btnLayout = el('button', 'layout', { type: 'button', 'aria-label': 'Switch to vertical layout' });
      btnLayout.appendChild(icon(SHAPE.layoutV, 18, 'i-layout-v'));
      btnLayout.appendChild(icon(SHAPE.layoutH, 18, 'i-layout-h'));
      bindAction(btnLayout, toggleLayout);

      const btnCollapse = el('button', 'collapse', { type: 'button', 'aria-label': 'Collapse' });
      btnCollapse.appendChild(icon(SHAPE.collapse, 18));
      bindAction(btnCollapse, () => setCollapsed(true));

      // Tap: close on this page only (v1.1). Long press: turn auto-open off, then close (onCloseLongPress).
      btnClose = el('button', 'close', { type: 'button', 'aria-label': 'Close', title: 'Close (hold to turn off auto-open)' });
      btnClose.appendChild(icon(SHAPE.close, 18));
      bindAction(btnClose, () => destroy());

      fab = el('button', 'fab', { type: 'button', 'aria-label': 'Expand controls' });
      fab.appendChild(icon(SHAPE.play, 22, 'i-play'));
      fab.appendChild(icon(SHAPE.pause, 22, 'i-pause'));
      // Progress ring: a track and an arc that starts at 12 o'clock (stroke-dashoffset is set by renderProgress)
      const ring = icon([
        ['circle', { class: 'rt', cx: '25', cy: '25', r: '23' }],
        ['circle', { class: 'ra', cx: '25', cy: '25', r: '23', 'stroke-dasharray': RING_LEN.toFixed(2) + ' 200' }]
      ], 50, 'ring', '0 0 50 50');
      ringArc = ring.childNodes[1];
      fab.appendChild(ring);
      bindAction(fab, () => setCollapsed(false));

      // Thin progress bar along the toolbar's bottom edge (left edge in the vertical layout)
      progEl = el('div', 'prog', { 'aria-hidden': 'true' });
      progEl.append(el('div', 'pf ph'), el('div', 'pf pv'));

      bar.append(grip, btnPlay, sep(), seg, sep(), btnMinus, speedLabel, btnPlus, sep(), btnPin, btnLayout, btnCollapse, btnClose);
      wrap.append(bar, progEl, fab);
      root.appendChild(wrap);

      (document.documentElement || document.body).appendChild(host);
    }

    function updateLayoutButton() {
      if (!wrap || !btnLayout) return;
      const vertical = wrap.classList.contains('is-vertical');
      btnLayout.setAttribute('aria-label', vertical ? 'Switch to horizontal layout' : 'Switch to vertical layout');
    }

    function updateUI() {
      if (!wrap) return;
      wrap.classList.toggle('is-playing', playing);
      wrap.classList.toggle('collapsed', !!state.collapsed);
      btnPlay.setAttribute('aria-label', playing ? 'Pause' : 'Play');
      btnPlay.setAttribute('aria-pressed', playing ? 'true' : 'false');
      fab.setAttribute('aria-label', (playing ? 'Playing' : 'Paused') + ', Expand controls');
      profileButtons.forEach(({ btn, profile }) => {
        const active = state.profile === profile.key;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
      btnPin.classList.toggle('on', state.autoOpen);
      btnPin.setAttribute('aria-pressed', state.autoOpen ? 'true' : 'false');
      speedLabel.textContent = labelOverride || (state.speed.toFixed(1) + 'x');
      speedLabel.classList.toggle('msg', labelMsg);
      updateLayoutButton();
    }

    function wake() {
      if (destroyed || !wrap) return;
      wrap.classList.remove('dim');
      idleTimer = cancel(idleTimer);
      idleTimer = later(() => {
        idleTimer = 0;
        if (!drag && !hold && !scrub && wrap) wrap.classList.add('dim');
      }, IDLE_MS);
    }

    // Shows `text` in place of the speed for `ms`, then the speed again. A newer label replaces an older one.
    function showLabel(text, ms, msg) {
      labelTimer = cancel(labelTimer);
      labelOverride = text;
      labelMsg = !!msg;
      labelTimer = later(clearLabel, ms);
      updateUI();
    }

    function clearLabel() {
      labelTimer = cancel(labelTimer);
      labelOverride = null;
      labelMsg = false;
      updateUI();
    }

    function showEndNotice() {
      showLabel('End', 1800);
    }

    // ================= AUTO-OPEN (pin + close long press) =================
    // Never marks the site as customized: pinning a new site keeps hasCustomized false, which the
    // userscript accepts (autoOpen === true && typeof hasCustomized === 'boolean') and opens in Silent Start.
    function setAutoOpen(on) {
      state.autoOpen = !!on;
      saveSettings({ customized: false });
      showLabel(state.autoOpen ? 'Auto On' : 'Auto Off', STATUS_MS, true);
    }

    function startCloseHold(e) {
      if (closeHold) return;
      closeHold = { id: e.pointerId, x: e.clientX, y: e.clientY, timer: later(onCloseLongPress, LONG_PRESS_MS) };
    }

    function stopCloseHold() {
      if (closeHold) cancel(closeHold.timer);
      closeHold = null;
    }

    function onCloseLongPress() {
      const c = closeHold;
      if (!c) return;
      closeHold = null;
      // The release click / Apple Pencil release of this press must not close at once (see guard / onControlEnd)
      holdBlock = { btn: btnClose, id: c.id, pending: true, until: Infinity };
      pause();
      setAutoOpen(false);
      wake();
      // A tap on the close button during this window closes at once (its click runs destroy())
      closeConfirm = later(destroy, CLOSE_CONFIRM_MS);
    }

    function setCollapsed(c) {
      state.collapsed = !!c;
      updateUI();
      updateOrientation(); // The expanded bar may not fit vertically any more
      clampAndApply();
      saveSettings();
      scheduleProgress();
      wake();
    }

    // ================= POSITION & ORIENTATION =================
    function viewportSize() {
      const de = document.documentElement;
      return {
        w: window.innerWidth || (de ? de.clientWidth : 0),
        h: window.innerHeight || (de ? de.clientHeight : 0)
      };
    }

    function autoVertical() {
      const vp = viewportSize();
      return vp.h > vp.w;
    }

    function updateOrientation() {
      if (!wrap) return false;
      // A manual choice (saved per site) wins; otherwise follow the screen orientation
      let vertical = state.layout ? state.layout === 'vertical' : autoVertical();
      const was = wrap.classList.contains('is-vertical');
      wrap.classList.toggle('is-vertical', vertical);
      // A vertical bar taller than the screen (small phone, phone in landscape) would hide its last buttons:
      // show the horizontal bar, which wraps to fit, until there is room again. The saved choice is kept.
      if (vertical && !state.collapsed && bar.scrollHeight > viewportSize().h - 2 * EDGE) {
        vertical = false;
        wrap.classList.remove('is-vertical');
      }
      updateLayoutButton();
      return was !== vertical;
    }

    function toggleLayout() {
      if (destroyed || !wrap) return;
      const vertical = wrap.classList.contains('is-vertical');
      // Remember where the layout button is, so it stays under the finger / pencil after the switch
      const before = btnLayout.getBoundingClientRect();
      state.layout = vertical ? 'horizontal' : 'vertical';
      updateOrientation();
      const after = btnLayout.getBoundingClientRect();
      if (state.x != null && state.y != null) {
        state.x += before.left - after.left;
        state.y += before.top - after.top;
      }
      clampAndApply(); // Keep the bar fully inside the screen edges
      saveSettings();
      scheduleProgress();
      wake();
    }

    function measure() {
      const r = wrap.getBoundingClientRect();
      return { w: r.width || 50, h: r.height || 50 };
    }

    function clampPos(x, y) {
      const s = measure();
      const vp = viewportSize();
      const maxX = Math.max(EDGE, vp.w - s.w - EDGE);
      const maxY = Math.max(EDGE, vp.h - s.h - EDGE);
      return {
        x: Math.round(Math.min(Math.max(x, EDGE), maxX)),
        y: Math.round(Math.min(Math.max(y, EDGE), maxY))
      };
    }

    function applyPos() {
      wrap.style.left = state.x + 'px';
      wrap.style.top = state.y + 'px';
    }

    function clampAndApply() {
      if (destroyed || !wrap) return;
      if (state.x == null || state.y == null) {
        const s = measure();
        const vp = viewportSize();
        state.x = (vp.w - s.w) / 2;
        state.y = vp.h - s.h - 28;
      }
      const p = clampPos(state.x, state.y);
      state.x = p.x;
      state.y = p.y;
      applyPos();
    }

    function onResize() {
      updateOrientation();
      clampAndApply();
      refreshProgress();
      resizeTimer = cancel(resizeTimer);
      resizeTimer = later(() => {
        resizeTimer = 0;
        updateOrientation();
        clampAndApply();
        if (!playing) setTarget(detectTarget(false)); // While playing, frame() keeps the target
        refreshProgress();
      }, 250);
    }

    function onOrientation() {
      updateOrientation();
      clampAndApply();
      refreshProgress();
      orientTimer = cancel(orientTimer);
      orientTimer = later(() => {
        orientTimer = 0;
        updateOrientation();
        clampAndApply();
        refreshProgress();
      }, 400);
    }

    // ================= DRAGGING + PENCIL =================
    function onPointerDown(e) {
      wake();
      syncPage();
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      const t = e.target;
      const btn = t && t.closest ? t.closest('button') : null;
      holdBlock = null; // A new press starts a new interaction

      // Apple Pencil: track button presses ourselves (click is unreliable with the pencil in Safari)
      if (e.pointerType === 'pen' && btn && actions.has(btn)) {
        penPress = { id: e.pointerId, btn, x: e.clientX, y: e.clientY, moved: false };
        if (btn !== fab) {
          try { btn.setPointerCapture(e.pointerId); } catch (_) {}
        }
      }

      if (btn && stepDirs.has(btn)) startHold(e, btn, stepDirs.get(btn));
      if (btn && btn === btnClose) startCloseHold(e);
      if (btn && btn !== fab) return; // No dragging from buttons (except the collapsed icon)
      if (isSpeedLabel(t)) {
        startScrub(e); // The speed label scrubs the speed: it never moves the toolbar
        return;
      }
      drag = { id: e.pointerId, sx: e.clientX, sy: e.clientY, ox: state.x, oy: state.y, moved: false, el: t };
      try { if (t && t.setPointerCapture) t.setPointerCapture(e.pointerId); } catch (_) {}
    }

    function onPointerMove(e) {
      if (penPress && e.pointerId === penPress.id && !penPress.moved &&
          Math.hypot(e.clientX - penPress.x, e.clientY - penPress.y) > DRAG_THRESHOLD) {
        penPress.moved = true;
      }

      if (hold && e.pointerId === hold.id) onHoldMove(e);
      // Moving off before the long press fires drops it; the release then behaves like v1.1
      if (closeHold && e.pointerId === closeHold.id &&
          Math.hypot(e.clientX - closeHold.x, e.clientY - closeHold.y) > TAP_MOVE_TOLERANCE) {
        stopCloseHold();
      }
      if (scrub && e.pointerId === scrub.id) {
        onScrubMove(e);
        return;
      }

      if (!drag || e.pointerId !== drag.id) return;
      const dx = e.clientX - drag.sx;
      const dy = e.clientY - drag.sy;
      if (!drag.moved) {
        if (Math.hypot(dx, dy) <= DRAG_THRESHOLD) return;
        drag.moved = true;
        wrap.classList.add('dragging');
        wrap.classList.remove('dim');
      }
      const p = clampPos(drag.ox + dx, drag.oy + dy);
      state.x = p.x;
      state.y = p.y;
      applyPos();
      if (e.cancelable) e.preventDefault();
    }

    function onPointerEnd(e) {
      if (!drag || e.pointerId !== drag.id) return;
      const moved = drag.moved;
      try { if (drag.el && drag.el.releasePointerCapture) drag.el.releasePointerCapture(drag.id); } catch (_) {}
      drag = null;
      wrap.classList.remove('dragging');
      if (moved) {
        suppressClickUntil = now() + 400; // Prevent an accidental click right after a drag
        clampAndApply();
        saveSettings();
      }
      wake();
    }

    function onPenUp(e) {
      if (!penPress || e.pointerId !== penPress.id) return;
      const p = penPress;
      penPress = null;
      try { p.btn.releasePointerCapture(e.pointerId); } catch (_) {}
      if (p.moved || destroyed) return;
      const r = p.btn.getBoundingClientRect();
      const inside = e.clientX >= r.left - 8 && e.clientX <= r.right + 8 &&
                     e.clientY >= r.top - 8 && e.clientY <= r.bottom + 8;
      if (!inside) return;
      firePenAction(p.btn);
    }

    function onPenCancel(e) {
      if (penPress && e.pointerId === penPress.id) penPress = null;
    }

    // Ends a hold, a close long press or a scrub on pointerup / pointercancel / lostpointercapture. It is
    // bound on window (capture) as well as on the toolbar, so a release outside the toolbar also stops it at once.
    function onControlEnd(e) {
      const released = e.type !== 'lostpointercapture';
      if (hold && e.pointerId === hold.id) stopHold(true, released);
      if (closeHold && e.pointerId === closeHold.id) stopCloseHold();
      // A hold that ended while the pointer was still down: its release click is due from now on
      if (released && holdBlock && holdBlock.id === e.pointerId && holdBlock.pending) {
        holdBlock.pending = false;
        holdBlock.until = now() + PEN_DEDUPE_MS;
      }
      if (scrub && e.pointerId === scrub.id) stopScrub(true);
    }

    // ================= HOLD-TO-REPEAT (+ / -) =================
    // A tap still steps once through the button's click (or the Apple Pencil path). Holding for
    // HOLD_DELAY_MS starts repeating; once it has stepped, the click / pencil release is swallowed.
    function startHold(e, btn, dir) {
      if (hold || scrub) return;
      hold = {
        id: e.pointerId, btn, dir, x: e.clientX, y: e.clientY, mouse: e.pointerType === 'mouse',
        t0: now(), timer: 0, steps: 0, startSpeed: state.speed
      };
      // Touch and pen are captured implicitly (and the pencil by penPress). A mouse is captured here,
      // so its pointerup still reaches the toolbar when it is released off the button.
      if (hold.mouse) {
        try { btn.setPointerCapture(e.pointerId); } catch (_) {}
      }
      hold.timer = later(holdTick, HOLD_DELAY_MS);
    }

    function holdInterval(elapsed) {
      const p = Math.min(1, Math.max(0, (elapsed - HOLD_ACCEL_AFTER_MS) / HOLD_ACCEL_RAMP_MS));
      const eased = p * p * (3 - 2 * p); // smoothstep
      return Math.round(HOLD_INTERVAL_MS - (HOLD_INTERVAL_MS - HOLD_FAST_INTERVAL_MS) * eased);
    }

    function holdTick() {
      const h = hold;
      if (!h || destroyed) return;
      h.timer = 0;
      h.steps++;
      const next = clampSpeed(state.speed + h.dir * SPEED_STEP);
      if (next !== state.speed) {
        setSpeed(next, false); // Saved once when the hold ends
        wake();
      }
      if (next === (h.dir > 0 ? MAX_SPEED : MIN_SPEED)) return; // At the limit: wait for the release
      h.timer = later(holdTick, holdInterval(now() - h.t0));
    }

    function onHoldMove(e) {
      const h = hold;
      if (h.steps === 0) {
        // Moved away before repeating started: drop the hold; the release behaves like v1.1
        if (Math.hypot(e.clientX - h.x, e.clientY - h.y) > TAP_MOVE_TOLERANCE) {
          if (h.mouse) {
            try { h.btn.releasePointerCapture(h.id); } catch (_) {}
          }
          stopHold(true);
        }
        return;
      }
      if (!h.timer) return;
      const r = h.btn.getBoundingClientRect();
      const outside = e.clientX < r.left - HOLD_SLOP || e.clientX > r.right + HOLD_SLOP ||
                      e.clientY < r.top - HOLD_SLOP || e.clientY > r.bottom + HOLD_SLOP;
      if (outside) h.timer = cancel(h.timer); // Slid off the button: stop stepping, the release stays swallowed
    }

    // released: the pointer is up (pointerup / pointercancel). Otherwise (lost capture, page hidden,
    // destroy) the release click is still to come, so the block waits for that pointer's release.
    function stopHold(commit, released) {
      const h = hold;
      if (!h) return;
      hold = null;
      h.timer = cancel(h.timer);
      if (h.steps > 0) {
        holdBlock = { btn: h.btn, id: h.id, pending: !released, until: released ? now() + PEN_DEDUPE_MS : Infinity };
      }
      if (commit && state.speed !== h.startSpeed) saveSettings();
      wake();
    }

    // ================= SPEED SCRUBBING (speed label) =================
    // Horizontal layout: right = faster. Vertical layout: up = faster.
    function isSpeedLabel(t) {
      if (!t || !speedLabel) return false;
      if (t === speedLabel) return true;
      try { return !!(t.closest && t.closest('.speed') === speedLabel); } catch (_) { return false; }
    }

    function startScrub(e) {
      if (scrub || hold) return;
      scrub = {
        id: e.pointerId, x: e.clientX, y: e.clientY,
        vertical: wrap.classList.contains('is-vertical'),
        base: state.speed, baseD: 0, startSpeed: state.speed, active: false
      };
      try { speedLabel.setPointerCapture(e.pointerId); } catch (_) {}
    }

    function onScrubMove(e) {
      const s = scrub;
      const d = s.vertical ? s.y - e.clientY : e.clientX - s.x;
      if (!s.active) {
        if (Math.abs(d) <= SCRUB_DEADZONE) return;
        s.active = true;
        wrap.classList.add('scrubbing');
        speedLabel.classList.add('scrubbing');
        if (labelMsg) clearLabel(); // Scrubbing shows the live speed at once
        wake();
      }
      if (e.cancelable) e.preventDefault();
      const steps = Math.trunc((d - s.baseD) / SCRUB_PX_PER_STEP);
      let next = Math.round(s.base * 10 + steps) / 10;
      // Re-anchor at the limits, so reversing direction responds at once
      if (next > MAX_SPEED) {
        next = MAX_SPEED;
        s.base = MAX_SPEED;
        s.baseD = d;
      } else if (next < MIN_SPEED) {
        next = MIN_SPEED;
        s.base = MIN_SPEED;
        s.baseD = d;
      }
      if (next !== state.speed) {
        setSpeed(next, false); // Saved once when the scrub ends
        wake();
      }
    }

    function stopScrub(commit) {
      const s = scrub;
      if (!s) return;
      scrub = null;
      try { speedLabel.releasePointerCapture(s.id); } catch (_) {}
      if (wrap) wrap.classList.remove('scrubbing');
      if (speedLabel) speedLabel.classList.remove('scrubbing');
      if (s.active) suppressClickUntil = now() + 400;
      if (commit && state.speed !== s.startSpeed) saveSettings();
      wake();
    }

    // ================= SCROLL TARGET =================
    function scrollingEl() {
      return document.scrollingElement || document.documentElement || document.body;
    }

    function viewportCanScroll() {
      const se = scrollingEl();
      if (!se || !(se.scrollHeight > se.clientHeight + 50)) return false;
      try {
        const h = getComputedStyle(document.documentElement).overflowY;
        const b = document.body ? getComputedStyle(document.body).overflowY : 'visible';
        const v = h !== 'visible' ? h : b;
        if (v === 'hidden' || v === 'clip') return false;
      } catch (_) {}
      return true;
    }

    function detectTarget(skipWindow) {
      if (!skipWindow && viewportCanScroll()) return { type: 'window' };
      const vp = viewportSize();
      let best = null;
      let bestArea = 0;
      const nodes = document.body ? [document.body].concat(Array.from(document.body.querySelectorAll('*'))) : [];
      for (const node of nodes) {
        if (node === host) continue;
        if (!(node.scrollHeight > node.clientHeight + 50)) continue;
        let cs;
        try { cs = getComputedStyle(node); } catch (_) { continue; }
        const oy = cs.overflowY;
        if (oy !== 'auto' && oy !== 'scroll' && oy !== 'overlay') continue;
        if (cs.display === 'none' || cs.visibility === 'hidden') continue;
        const r = node.getBoundingClientRect();
        const visH = Math.min(r.bottom, vp.h) - Math.max(r.top, 0);
        const visW = Math.min(r.right, vp.w) - Math.max(r.left, 0);
        if (visH < vp.h * MIN_CONTAINER_RATIO || visW <= 0) continue;
        const area = visH * visW;
        if (area > bestArea) {
          bestArea = area;
          best = node;
        }
      }
      if (best) return { type: 'element', el: best };
      return skipWindow ? null : { type: 'window' };
    }

    function sameTarget(a, b) {
      return !!(a && b && a.type === b.type && a.el === b.el);
    }

    function targetIsValid() {
      return !!(target && (target.type === 'window' || (target.el && target.el.isConnected)));
    }

    function prepareTarget(t) {
      if (!t) return;
      if (t.type === 'window') {
        setTempStyle(document.documentElement, 'scroll-behavior', 'auto');
        if (document.body) setTempStyle(document.body, 'scroll-behavior', 'auto');
      } else if (t.el) {
        setTempStyle(t.el, 'scroll-behavior', 'auto');
        setTouchActionIfAuto(t.el);
      }
    }

    function prepareDocumentStyles() {
      setTouchActionIfAuto(document.documentElement);
      setTouchActionIfAuto(document.body);
    }

    function getTop() {
      if (target && target.type === 'element') return target.el.scrollTop;
      const se = scrollingEl();
      return window.pageYOffset || (se ? se.scrollTop : 0) || 0;
    }

    function getViewHeight() {
      if (target && target.type === 'element') return target.el.clientHeight;
      const se = scrollingEl();
      return window.innerHeight || (se ? se.clientHeight : 0);
    }

    function getScrollHeight() {
      if (target && target.type === 'element') return target.el.scrollHeight;
      const se = scrollingEl();
      return se ? se.scrollHeight : 0;
    }

    function scrollStep(px) {
      if (target && target.type === 'element') target.el.scrollTop = target.el.scrollTop + px;
      else window.scrollBy(0, px);
    }

    function isAtBottom() {
      return getTop() + getViewHeight() >= getScrollHeight() - BOTTOM_TOLERANCE;
    }

    // ================= READING PROGRESS =================
    // Sets the scroll target and keeps the progress scroll listener on it: window always has one (bindEvents),
    // a scrollable container gets its own, and the old container's listener is removed on a switch.
    function setTarget(t) {
      if (!sameTarget(t, target)) progSnap = true; // Another scroller: show its progress at once
      target = t;
      const node = t && t.type === 'element' ? t.el : null;
      if (node === scrollEl) return;
      if (scrollEl) scrollEl.removeEventListener('scroll', scheduleProgress, PASSIVE);
      scrollEl = node;
      if (node) node.addEventListener('scroll', scheduleProgress, PASSIVE);
    }

    // Paused: one update per frame at most, and only after a scroll / resize (no idle loop).
    // Playing: frame() updates the progress, so no second animation frame loop is started.
    function scheduleProgress() {
      if (destroyed || rafId || progRaf) return;
      progRaf = requestAnimationFrame(() => {
        progRaf = 0;
        if (!checkPath()) updateProgress(); // A navigation schedules its own fresh measurement
      });
    }

    function refreshProgress() {
      progSnap = true; // The viewport changed: show the exact ratio, no easing
      scheduleProgress();
    }

    function cancelProgress() {
      if (progRaf) {
        try { cancelAnimationFrame(progRaf); } catch (_) {}
        progRaf = 0;
      }
    }

    function updateProgress() {
      if (destroyed || !wrap) return;
      checkTarget();
      const t = now();
      const top = getTop();
      const view = getViewHeight();
      const max = getScrollHeight() - view;
      let raw = 0; // A page that cannot scroll (or reports odd values) shows 0
      if (max > 0 && isFinite(max) && isFinite(top)) {
        raw = top > 0 && max - top <= BOTTOM_TOLERANCE ? 1 : Math.min(1, Math.max(0, top / max));
      }
      let v = raw;
      const moved = top - progTop;
      // Lazy-loaded images made the page taller while reading forward: the raw ratio drops at once
      // (e.g. 60% -> 35%). Ease the indicator back over a few hundred ms instead. Scrolling up (so also a
      // jump to the top), a jump of more than one screen, reaching the bottom (raw 1) and a viewport
      // change all show the raw ratio at once.
      if (!progSnap && raw < progShown && moved > -1 && moved < view &&
          (progEasing || max > progMax + 1)) {
        const dt = Math.min(PROG_MAX_DT, Math.max(0, t - progTs));
        v = raw + (progShown - raw) * Math.exp(-dt / PROG_EASE_MS);
        if (v - raw < 0.001) v = raw;
      }
      progEasing = v !== raw;
      progSnap = false;
      progShown = v;
      progTop = isFinite(top) ? top : 0;
      progMax = isFinite(max) ? max : 0;
      progTs = t;
      renderProgress(v);
      if (progEasing && !playing) scheduleProgress(); // Short, self-ending: stops once eased in
    }

    // Writes the ratio to the bar (--p) and the ring (stroke-dashoffset), only when it changed by 0.1%
    function renderProgress(v) {
      const key = Math.round((v > 0 ? Math.min(v, 1) : 0) * 1000);
      if (key === progKey || !progEl || !ringArc) return;
      progKey = key;
      progEl.style.setProperty('--p', String(key / 1000));
      ringArc.style.setProperty('stroke-dashoffset', (RING_LEN * (1 - key / 1000)).toFixed(2) + 'px');
    }

    // ================= SPA NAVIGATION =================
    // Single-page apps (readers, feeds) switch chapters with history.pushState / replaceState / popstate.
    // Only a pathname change counts: #hash and ?query updates (e.g. #panel-14, ?page=5 while reading)
    // never interrupt. The wrappers catch it at once; in a userscript's isolated world they cannot see the
    // page's own calls, so the pathname is also compared (a string compare) on frames, scrolls and touches.
    function curPath() {
      try { return String(window.location.pathname); } catch (_) { return ''; }
    }

    function checkPath() {
      if (destroyed) return false;
      const p = curPath();
      if (p === lastPath) return false;
      lastPath = p;
      handleSpaNavigation();
      return true;
    }

    // A custom scroll container that left the DOM (the page swapped its view / chapter): drop its scroll
    // listener (setTarget), re-detect the target, and measure once more after the page has settled.
    function checkTarget() {
      if (targetIsValid()) return;
      setTarget(detectTarget(false));
      if (playing) prepareTarget(target);
      scheduleResync();
    }

    function syncPage() {
      checkPath();
      checkTarget();
    }

    // One delayed re-detect + snap measurement, for pages that call pushState before swapping their DOM
    function scheduleResync() {
      navTimer = cancel(navTimer);
      navTimer = later(() => {
        navTimer = 0;
        if (!playing) setTarget(detectTarget(false)); // While playing, frame() keeps the target
        refreshProgress();
      }, RESYNC_MS);
    }

    // Silent reset: pause and start the new page clean. Speed, layout, position, collapsed state and
    // autoOpen stay as they are, and the toolbar is neither moved nor closed.
    function handleSpaNavigation() {
      pause(); // Also releases the wake lock
      if (labelOverride) clearLabel(); // "End" belonged to the previous page
      bottomSince = 0;
      stuckSince = 0;
      retargeted = false;
      wasBlocked = false;
      cooldownUntil = 0;
      accumulator = 0;
      setTarget(detectTarget(false)); // Moves the container scroll listener if the scroller changed
      refreshProgress();              // No easing tail from the previous page: the next update shows the raw ratio
      scheduleResync();
    }

    function hookHistory() {
      const h = window.history;
      if (!h) return;
      ['pushState', 'replaceState'].forEach((name) => {
        const orig = h[name];
        if (typeof orig !== 'function') return;
        const own = Object.prototype.hasOwnProperty.call(h, name);
        // After destroy() this is a plain passthrough (another script may have wrapped it after us)
        const wrapped = function (...args) {
          const r = orig.apply(this, args);
          if (!destroyed) {
            try { checkPath(); } catch (_) {}
          }
          return r;
        };
        try {
          h[name] = wrapped;
          histHooks.push({ h, name, orig, own, wrapped });
        } catch (_) {}
      });
    }

    // Puts the original methods back, unless another script wrapped ours since (then ours stays a passthrough)
    function unhookHistory() {
      histHooks.forEach((k) => {
        try {
          if (k.h[k.name] !== k.wrapped) return;
          if (k.own) k.h[k.name] = k.orig;
          else delete k.h[k.name];
        } catch (_) {}
      });
      histHooks.length = 0;
    }

    // ================= SPEED / EASING =================
    function targetVelocity() {
      return state.speed * BASE_PX_PER_SEC;
    }

    function startTween(from, to, dur, t) {
      tween = { from, to, start: t, dur };
    }

    function currentVelocity(t) {
      if (!playing) return 0;
      const p = tween.dur > 0 ? Math.min(1, Math.max(0, (t - tween.start) / tween.dur)) : 1;
      const eased = 1 - Math.pow(1 - p, 3); // ease-out cubic
      return tween.from + (tween.to - tween.from) * eased;
    }

    // persist === false: hold-to-repeat and scrubbing save once when they end, not on every step
    function setSpeed(v, persist) {
      const next = clampSpeed(v);
      if (playing) {
        const t = now();
        startTween(currentVelocity(t), next * BASE_PX_PER_SEC, CHANGE_EASE_MS, t);
      }
      state.speed = next;
      state.profile = profileKeyFor(next);
      if (persist !== false) saveSettings();
      if (labelMsg) clearLabel(); // A speed change cancels "Auto On" / "Auto Off" and shows the live speed
      else updateUI();
    }

    // ================= PLAYBACK =================
    function play() {
      if (destroyed || playing) return;
      checkPath(); // Catch up on a navigation the history hooks could not see before measuring
      cancelProgress(); // frame() takes over the progress updates
      setTarget(detectTarget(false));
      prepareTarget(target);
      playing = true;
      accumulator = 0;
      lastTs = 0;
      bottomSince = 0;
      stuckSince = 0;
      wasBlocked = false;
      retargeted = false;
      if (labelOverride) clearLabel();
      startTween(0, targetVelocity(), START_EASE_MS, now());
      acquireWakeLock();
      updateUI();
      if (!rafId) rafId = requestAnimationFrame(frame);
    }

    function pause() {
      if (!playing) return;
      playing = false;
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      accumulator = 0;
      releaseWakeLock();
      updateUI();
      updateProgress();
    }

    function togglePlay() {
      if (playing) pause();
      else play();
    }

    function autoStop() {
      pause();
      showEndNotice();
      wake();
    }

    function frame(ts) {
      rafId = 0;
      if (destroyed || !playing) return;
      if (checkPath()) return; // SPA navigation: paused

      let dt = lastTs ? (ts - lastTs) / 1000 : 0;
      if (dt < 0) dt = 0;
      if (dt > MAX_DT) dt = MAX_DT;
      lastTs = ts;

      checkTarget();

      const blocked = touching || ts < cooldownUntil;
      if (blocked) {
        wasBlocked = true;
        accumulator = 0;
        bottomSince = 0;
        stuckSince = 0;
      } else {
        if (wasBlocked) {
          wasBlocked = false;
          startTween(0, targetVelocity(), START_EASE_MS, ts);
        }

        accumulator += currentVelocity(ts) * dt;
        if (accumulator >= 1) {
          const px = Math.floor(accumulator);
          accumulator -= px;
          const before = getTop();
          scrollStep(px);
          const after = getTop();
          if (after - before < 0.5) {
            if (!stuckSince) stuckSince = ts;
          } else {
            stuckSince = 0;
          }
        }

        if (isAtBottom()) {
          if (!bottomSince) bottomSince = ts;
          else if (ts - bottomSince >= BOTTOM_CONFIRM_MS) {
            autoStop();
            return;
          }
        } else {
          bottomSince = 0;
        }

        if (stuckSince && ts - stuckSince >= STUCK_CONFIRM_MS) {
          if (!retargeted && !isAtBottom()) {
            retargeted = true;
            const alt = detectTarget(target && target.type === 'window');
            if (alt && !sameTarget(alt, target)) {
              setTarget(alt);
              prepareTarget(alt);
              stuckSince = 0;
              accumulator = 0;
            } else {
              autoStop();
              return;
            }
          } else {
            autoStop();
            return;
          }
        }
      }

      updateProgress();
      rafId = requestAnimationFrame(frame);
    }

    // ================= WAKE LOCK =================
    function acquireWakeLock() {
      if (destroyed || !playing || document.hidden || wakeLock || wakePending) return;
      const wl = navigator.wakeLock;
      if (!wl || typeof wl.request !== 'function') return;
      wakePending = true;
      let p;
      try {
        p = wl.request('screen');
      } catch (_) {
        wakePending = false;
        return;
      }
      Promise.resolve(p).then((sentinel) => {
        wakePending = false;
        if (!sentinel) return;
        if (destroyed || !playing || document.hidden) {
          try {
            const r = sentinel.release();
            if (r && r.catch) r.catch(noop);
          } catch (_) {}
          return;
        }
        wakeLock = sentinel;
        try {
          sentinel.addEventListener('release', () => {
            if (wakeLock === sentinel) wakeLock = null;
          });
        } catch (_) {}
      }, () => {
        wakePending = false;
      }).catch(noop);
    }

    function releaseWakeLock() {
      const s = wakeLock;
      wakeLock = null;
      if (!s) return;
      try {
        const r = s.release();
        if (r && r.catch) r.catch(noop);
      } catch (_) {}
    }

    function onVisibility() {
      if (document.hidden) {
        stopHold(true);
        stopCloseHold();
        stopScrub(true);
        releaseWakeLock();
        touching = false;
        tap = null;
        lastTap = null;
      } else {
        lastTs = 0;
        if (playing) acquireWakeLock();
        scheduleProgress();
      }
    }

    // ================= TOUCH (double tap + manual scrolling) =================
    function isFromHost(e) {
      if (!host) return false;
      if (e.target === host) return true;
      try {
        const path = e.composedPath ? e.composedPath() : null;
        return !!(path && path.indexOf(host) !== -1);
      } catch (_) {
        return false;
      }
    }

    function isTapTarget(node) {
      const elm = node && node.nodeType === 1 ? node : (node && node.parentElement);
      if (!elm) return true;
      if (elm === host) return false;
      try {
        if (elm.closest('a, button, input, textarea, select, option, label, summary, video, audio, iframe, [role="button"], [role="link"], [role="slider"], [contenteditable]:not([contenteditable="false"])')) {
          return false;
        }
      } catch (_) {}
      return true;
    }

    function onTouchStart(e) {
      if (isFromHost(e)) return;
      syncPage();
      touching = true;
      if (e.touches.length !== 1) {
        if (tap) tap.multi = true;
        else tap = { multi: true };
        lastTap = null;
        return;
      }
      const t = e.changedTouches[0];
      tap = {
        x: t.clientX,
        y: t.clientY,
        t: now(),
        moved: false,
        multi: false,
        ok: isTapTarget(e.target)
      };
    }

    function onTouchMove(e) {
      if (isFromHost(e)) return;
      touching = true;
      if (!tap || tap.multi) return;
      const t = e.touches[0];
      if (t && Math.hypot(t.clientX - tap.x, t.clientY - tap.y) > TAP_MOVE_TOLERANCE) {
        tap.moved = true;
        lastTap = null;
      }
    }

    function onTouchEnd(e) {
      if (isFromHost(e)) return;
      const t0 = now();
      const allUp = e.touches.length === 0;
      if (allUp) {
        touching = false;
        cooldownUntil = t0 + TOUCH_COOLDOWN_MS;
      }
      const cur = tap;
      if (allUp) tap = null;

      if (!cur || cur.multi || cur.moved || !cur.ok || !allUp || e.changedTouches.length !== 1) {
        lastTap = null;
        return;
      }
      if (t0 - cur.t > TAP_MAX_HOLD_MS) {
        lastTap = null;
        return;
      }

      const t = e.changedTouches[0];
      if (lastTap && t0 - lastTap.t < DBL_TAP_MS && Math.hypot(t.clientX - lastTap.x, t.clientY - lastTap.y) < DBL_TAP_DIST) {
        lastTap = null;
        if (e.cancelable) e.preventDefault(); // Block Safari's double-tap zoom
        togglePlay();
        wake();
        return;
      }
      lastTap = { x: t.clientX, y: t.clientY, t: t0 };
    }

    function onTouchCancel(e) {
      if (isFromHost(e)) return;
      if (e.touches.length === 0) {
        touching = false;
        cooldownUntil = now() + TOUCH_COOLDOWN_MS;
      }
      tap = null;
      lastTap = null;
    }

    function onWheel() {
      syncPage();
      cooldownUntil = now() + TOUCH_COOLDOWN_MS;
    }

    // ================= EVENTS =================
    function bindEvents() {
      const stopBubble = (e) => e.stopPropagation();

      on(host, DESTROY_EVENT, () => destroy());

      on(wrap, 'pointerdown', onPointerDown);
      on(wrap, 'pointermove', onPointerMove);
      // onControlEnd runs first, so a finished hold blocks the Apple Pencil release step (onPenUp)
      on(wrap, 'pointerup', onControlEnd);
      on(wrap, 'pointerup', onPointerEnd);
      on(wrap, 'pointerup', onPenUp);
      on(wrap, 'pointercancel', onControlEnd);
      on(wrap, 'pointercancel', onPointerEnd);
      on(wrap, 'pointercancel', onPenCancel);
      on(wrap, 'lostpointercapture', onControlEnd);
      // A mouse is not captured on the close button: leaving it drops the long press (touch / pen are captured)
      on(wrap, 'pointerout', (e) => {
        if (closeHold && e.pointerId === closeHold.id && e.target === btnClose) stopCloseHold();
      });
      on(window, 'pointerup', onControlEnd, { capture: true, passive: true });
      on(window, 'pointercancel', onControlEnd, { capture: true, passive: true });
      // touchmove is only blocked during an actual drag or scrub, so the pencil's micro-movements
      // don't cancel the tap and swallow the click (touch-action: none already prevents scrolling)
      on(wrap, 'touchmove', (e) => {
        if (((drag && drag.moved) || (scrub && scrub.active)) && e.cancelable) e.preventDefault();
        e.stopPropagation();
      }, { passive: false });
      on(wrap, 'contextmenu', (e) => {
        e.preventDefault();
        e.stopPropagation();
      });
      ['pointerdown', 'pointerup', 'touchstart', 'touchend', 'touchcancel', 'mousedown', 'mouseup', 'click', 'dblclick'].forEach((type) => {
        on(wrap, type, stopBubble);
      });

      on(window, 'touchstart', onTouchStart, { capture: true, passive: true });
      on(window, 'touchmove', onTouchMove, { capture: true, passive: true });
      on(window, 'touchend', onTouchEnd, { capture: true, passive: false });
      on(window, 'touchcancel', onTouchCancel, { capture: true, passive: true });
      on(window, 'wheel', onWheel, { capture: true, passive: true });

      on(document, 'visibilitychange', onVisibility);
      on(window, 'pagehide', () => releaseWakeLock());

      on(window, 'scroll', scheduleProgress, PASSIVE);
      on(window, 'resize', onResize);
      on(window, 'orientationchange', onOrientation);
      if (window.visualViewport) on(window.visualViewport, 'resize', onResize);

      on(window, 'popstate', checkPath); // No hashchange listener: a #hash change is never a navigation
      hookHistory();
    }

    // ================= CLEANUP =================
    function destroy() {
      if (destroyed) return;
      destroyed = true;
      playing = false;

      // Ends an active hold / scrub: cancels its repeat timer and saves a speed it changed (once)
      stopHold(true);
      stopScrub(true);

      if (rafId) {
        try { cancelAnimationFrame(rafId); } catch (_) {}
        rafId = 0;
      }
      cancelProgress();

      releaseWakeLock();

      timers.forEach((id) => clearTimeout(id)); // Includes the status, close-confirm and SPA re-sync timers
      timers.clear();
      idleTimer = resizeTimer = orientTimer = labelTimer = navTimer = closeConfirm = 0;

      for (let i = listeners.length - 1; i >= 0; i--) {
        const [t, type, fn, opts] = listeners[i];
        try { t.removeEventListener(type, fn, opts); } catch (_) {}
      }
      listeners.length = 0;
      unhookHistory();
      setTarget(null); // Removes the container's progress scroll listener
      actions.clear();
      stepDirs.clear();

      restoreTempStyles();

      try { if (host && host.parentNode) host.parentNode.removeChild(host); } catch (_) {}

      try { if (window[INSTANCE_KEY] === api) delete window[INSTANCE_KEY]; } catch (_) {}

      drag = null;
      penPress = null;
      penFiredBtn = null;
      hold = null;
      holdBlock = null;
      closeHold = null;
      scrub = null;
      tap = null;
      lastTap = null;
      labelOverride = null;
    }
  }
})();
})();
