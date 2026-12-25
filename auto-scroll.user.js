// ==UserScript==
// @name         Auto-Scroll for Safari
// @namespace    https://github.com/nexxus61/safari-auto-scroll
// @version      2.1.2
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

  // ---- Presence signal (every page, also in standby) ----
  // A toolbar opened by the Shortcut or the bookmarklet asks with a ping event whether the userscript is installed
  // (hasUserscriptSupport in the core). The answer is given twice, and either one will do: the ping is cancelled, and a
  // pong event is sent back before the ping returns. Both go through `document`, the one object that all JavaScript
  // worlds of a page share, so it does not matter whether the extension runs this script in the page's world or in an
  // isolated one, nor whether a cancelled event is seen as cancelled in the other world.
  // One listener on document: no DOM changes, no elements, no styles, no storage, nothing that runs by itself.
  try {
    document.addEventListener("safari-auto-scroll:ping", (e) => {
      e.preventDefault();
      document.dispatchEvent(new Event("safari-auto-scroll:pong"));
    });
  } catch (_) {}

  // ---- Scenario A (whitelist): run only on sites where auto-open is enabled ----
  // Reads localStorage only. When auto-open is off, or storage is missing, blocked or invalid,
  // this returns without touching the DOM: no Shadow DOM, no further event listeners, no mutations.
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
  //           starts paused (unless Auto-Next just brought the reader here, see AUTO-RESUME), and opens as a dimmed
  //           collapsed mini pill (Silent Start) until the site is customized.
  // scripts/build.mjs rewrites this exact line for auto-scroll.user.js, so keep it on a single line.
  const LAUNCH_MODE = 'auto';
  // true only inside auto-scroll.user.js. Rewritten by scripts/build.mjs like the line above.
  const IS_USERSCRIPT = true;

  const VERSION = '2.1.2'; // Same as package.json (checked by `npm run verify`)
  const INSTANCE_KEY = '__mwAutoScrollInstance__';
  const HOST_TAG = 'mw-autoscroll-host';
  const DESTROY_EVENT = 'mwautoscroll:destroy';
  const PING_EVENT = 'safari-auto-scroll:ping'; // On document: "is the userscript here?" (see hasUserscriptSupport)...
  const PONG_EVENT = 'safari-auto-scroll:pong'; // ...and the userscript's answer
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
    // v2 adds autoOpen + hasCustomized to the same record. 2.1.0 adds autoNext without a new version number:
    // a missing field reads as false, and v2.0.0 ignores fields it does not know.
    const SCHEMA_VERSION = 2;
    const RESUME_KEY = 'mwAutoScroll.resume'; // sessionStorage: single-use Auto-Resume flag, { ts, from }
    const MAX_DT = 0.05;
    const START_EASE_MS = 500;
    const CHANGE_EASE_MS = 400;
    const TOUCH_COOLDOWN_MS = 250;
    const DBL_TAP_MS = 300;
    const DBL_TAP_DIST = 30;
    const TAP_MOVE_TOLERANCE = 10;
    const TAP_MAX_HOLD_MS = 500;
    const DRAG_THRESHOLD = 6;
    const PEN_DRAG_THRESHOLD = 12;         // Apple Pencil reports every tremble (120 / 240 Hz): allow more before it is a drag
    const PEN_HIT_SLOP = 14;               // Lifting the pencil this far outside its button still counts as a tap
    const PEN_CANCEL_TAP_MS = 400;         // An unmoved pencil press that Safari cancels this early still counts as a tap
    const PRESS_DRIFT_MS = 50;             // Pointer positions lag this far (about 3 frames) behind a scrolling page...
    const PRESS_SETTLE_MS = 100;           // ...and catch up this soon after a press stops it (see movedAway)
    const IDLE_MS = 3500;
    const EDGE = 8;
    const BOTTOM_TOLERANCE = 2;
    const BOTTOM_CONFIRM_MS = 500;
    const STUCK_CONFIRM_MS = 1200;
    const MIN_CONTAINER_RATIO = 0.6;
    const PEN_DEDUPE_MS = 700;
    const PEN_LINK_WAIT_MS = 400;          // Apple Pencil tap on a link: wait this long for Safari's own click (see bindLink)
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
    const RING_LEN = 2 * Math.PI * 22;     // Circumference of the mini pill's progress ring (r = 22)
    const RING_STEPS = 276;                // The ring moves in steps of half a pixel (one device pixel on a 2x screen)
    const STATUS_MS = 1500;                // How long "Auto On" / "Auto Off" replaces the speed label
    const LONG_PRESS_MS = 650;             // Hold the close button this long to turn auto-open off
    const CLOSE_CONFIRM_MS = 650;          // ...then "Auto Off" shows this long before the toolbar closes
    const RESYNC_MS = 250;                 // Re-detect the scroll target this long after an SPA navigation / view swap
    const POPUP_GAP = 8;                   // Space between the toolbar and the settings popover / countdown toast
    const TOAST_BOTTOM = 28;               // Countdown toast: distance from the bottom edge...
    const TOAST_TOP = 16;                  // ...or from the top edge when the toolbar is in the way
    const NEXT_COUNTDOWN_S = 5;            // Auto-Next: seconds before moving on to the next chapter
    const NEXT_CANCEL_UP_PX = 40;          // ...cancelled by scrolling up this far
    const NEXT_GROWTH_PX = 100;            // ...and the page grew this much (lazy loading): not the end yet
    const NEXT_CONTEXT_LEVELS = 3;         // Ancestors checked for carousels, comments and other unrelated "next" buttons
    const RESUME_TTL_MS = 15000;           // Auto-Resume flag: valid this long after an automatic transition
    const RESUME_SETTLE_MS = 1000;         // Wait for the new page's layout and images before scrolling
    const RESUME_POLL_MS = 500;            // Nothing to scroll yet (still loading): look again this often...
    const RESUME_LOAD_MS = 8000;           // ...for at most this long
    const RESUME_WATCH_MS = 300;           // Look for the new pathname this often after following the next link
    const RESUME_MIN_TRAVEL = 50;          // A resumed page must scroll this far before it can advance again
    const PASSIVE = { passive: true };
    // USERSCRIPT.md: the setup steps, never the raw .user.js file. A page of its own, because GitHub on phones and tablets
    // (and its app) does not reliably scroll to a heading inside README.md. `npm run verify` checks that the file exists.
    const GUIDE_URL = 'https://github.com/nexxus61/safari-auto-scroll/blob/main/USERSCRIPT.md';

    // ---- Auto-Next: what counts as a "next chapter" control ----
    // Matched against plainText(): lower case, no accents ("Sonraki Bölüm" -> "sonraki bolum"), no symbols around it.
    // Best first; the index is the rank. Write a "#" as \x23 (a raw one breaks the bookmarklet URL).
    const NEXT_TEXT = [
      // "Next Chapter", "Read next episode: Title", "Next chapter 13" / "Sonraki Bölüm", "Sonraki bölüme geç"
      /^(?:(?:go to|read|continue to) )?(?:the )?next (?:chapter|chap|ch|episode|ep|part|issue)\.?(?: ?[\d:(\x23\-\u2013\u2014].*)?$|^(?:bir )?(?:sonraki|siradaki) (?:bolume?|kisim|kisma|fasikule?)(?: (?:gec|git|oku))?(?: ?[\d:(\x23\-\u2013\u2014].*)?$/,
      // "Next Page" / "Sonraki Sayfa"
      /^(?:(?:go to|continue to) )?(?:the )?next page(?: ?[\d:(\-\u2013\u2014].*)?$|^(?:bir )?(?:sonraki|siradaki) sayfa(?:ya)?(?: (?:gec|git))?(?: ?[\d:(\-\u2013\u2014].*)?$/,
      // "Next", "Next: Title" / "Sonraki", "İleri"
      /^(?:next|sonraki|siradaki|ileri)(?: ?[:\-\u2013\u2014\u2192\u203a\u00bb].*)?$/
    ];
    const NEXT_ARROW = /^[\u2192\u21d2\u2794\u279c\u27a1\u27f6\u203a\u276f]+$/; // Arrows and single angle quotes
    const NEXT_CHEVRONS = /^(?:\u00bb+|>>+)$/;                                 // Often "last page", so ranked lower
    // One word of a class / id: next, nextchap, btnnext, chapternext, nextpagebtn... ("nextend" or "context" do not match)
    const NEXT_CLASS = /^(?:btn|nav|link|page|chapter|chap|ch|go)*next(?:chapter|chap|ch|page|episode|ep|btn|button|link|post)*$/;
    // An arrow or a class alone is not enough when the visible text or the label says it goes somewhere else
    const NOT_NEXT = /^(?:(?:go|back|return) to )?(?:the )?(?:prev|previous|back|last|first|home|log ?in|sign|register|subscribe|share|search|close|cancel|comments?|reply|onceki|geri|ilk|son|ana sayfa|giris|kapat|iptal|yorum)(?![a-z])/;
    // Class / id words of carousels, players, comments... whose "next" is not the next chapter
    const NEXT_UNRELATED = /^(?:slick|swiper|slides|slider|slideshow|carousel|splide|glide|owl|flickity|lightbox|fancybox|player|video|audio|calendar|datepicker|month|week|comments?|commentlist|repl(?:y|ies)|disqus|related|recommend(?:ed|ations?)?|tour|wizard|step|cookies?|consent|ads?|advert|sponsor(?:ed)?)$/;
    const NEXT_MAX_TEXT = 160;             // Longer texts are content blocks, not navigation

    // How this instance was started: 'manual' (Shortcut / bookmarklet) or 'auto' (userscript auto-open).
    const LAUNCH = options && options.launchMode === 'auto' ? 'auto' : 'manual';

    const now = () => performance.now();
    const noop = () => {};

    const CSS = `
:host { all: initial; }
*, *::before, *::after { box-sizing: border-box; }
.wrap, .pop, .toast {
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
}
.wrap { opacity: 1; transition: opacity .5s ease; }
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
svg, svg * { pointer-events: none; }
svg { display: block; }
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
/* ---- More button: highlighted while the popover is open; accent dot while Auto-Open or Auto-Next is on ---- */
.more { padding: 0; position: relative; }
.more.open { background: rgba(255, 255, 255, .24); }
.more::after {
  content: ""; position: absolute; right: 6px; top: 6px;
  width: 7px; height: 7px; border-radius: 50%;
  background: #0a84ff; box-shadow: 0 0 0 1.5px rgba(24, 24, 28, .7);
  opacity: 0; transition: opacity .18s ease;
}
.more.on::after { opacity: 1; }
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

/* ---- Collapsed: one frosted-glass mini pill, vertical in both layouts. Play / Pause with the progress ring on
   top, Expand below. The buttons touch each other and follow the pill's shape, so it has no dead spots. ---- */
.mini {
  display: none; position: relative;
  flex-direction: column;
  width: 52px;
  border-radius: 999px;
  background: rgba(24, 24, 28, .62);
  -webkit-backdrop-filter: blur(20px) saturate(170%);
  backdrop-filter: blur(20px) saturate(170%);
  border: 1px solid rgba(255, 255, 255, .16);
  box-shadow: 0 8px 24px rgba(0, 0, 0, .35), inset 0 1px 0 rgba(255, 255, 255, .08);
  touch-action: none;
  transition: border-color .25s ease;
}
.wrap.collapsed .mini { display: flex; }
.mini button { width: 50px; min-width: 0; padding: 0; background: transparent; touch-action: none; }
.mini button:active { transform: none; background: rgba(255, 255, 255, .12); }
.wrap.dragging .mini button { background: transparent; cursor: grabbing; }
.mini .mini-play { position: relative; height: 50px; border-radius: 25px 25px 0 0; }
.mini .mini-expand { height: 34px; padding-bottom: 4px; border-radius: 0 0 25px 25px; color: rgba(255, 255, 255, .72); }
/* Three classes: also overrides the vertical layout's .sep */
.wrap .mini .sep { position: absolute; left: 12px; top: 50px; width: 26px; height: 1px; margin: 0; pointer-events: none; }
.wrap.is-playing .mini { border-color: rgba(48, 209, 88, .5); }
.wrap.is-playing .mini-play { color: #30d158; }
.ring { position: absolute; left: 0; top: 0; transform: rotate(-90deg); }
.ring circle { fill: none; stroke-width: 2; }
.rt { stroke: rgba(255, 255, 255, .12); }
.ra { stroke: rgba(255, 255, 255, .8); transition: stroke-dashoffset .35s ease-out; }
.wrap.is-playing .ra { stroke: #30d158; }

/* ---- Settings popover and countdown toast: siblings of the toolbar, so they never change its size and are
   never dimmed with it. left / top are set by the script. When closed they stay hit-testable for a moment
   (visibility delay), so the tap that closed them cannot land on a link underneath. ---- */
.pop, .toast {
  max-width: calc(100vw - 16px);
  background: rgba(24, 24, 28, .74);
  -webkit-backdrop-filter: blur(20px) saturate(170%);
  backdrop-filter: blur(20px) saturate(170%);
  border: 1px solid rgba(255, 255, 255, .14);
  box-shadow: 0 10px 30px rgba(0, 0, 0, .35), inset 0 1px 0 rgba(255, 255, 255, .08);
  opacity: 0; visibility: hidden;
  transition: opacity .18s ease, visibility 0s linear .25s;
}
.pop.on, .toast.on { opacity: 1; visibility: visible; transition-delay: 0s; }
.pop { width: 264px; padding: 5px; border-radius: 18px; overflow-x: hidden; overflow-y: auto; }
.pop-title { padding: 7px 10px 6px; font-size: 11px; font-weight: 600; letter-spacing: .3px; color: rgba(255, 255, 255, .55); }
.opt {
  width: 100%; height: 46px; padding: 0 9px 0 10px; gap: 10px;
  justify-content: flex-start; text-align: left;
  background: transparent;
}
.opt:active { transform: none; background: rgba(255, 255, 255, .12); }
.opt svg { flex: none; color: rgba(255, 255, 255, .7); }
.opt.on svg { color: #64b1ff; }
.opt-text { flex: 1 1 auto; min-width: 0; }
.opt-name, .opt-hint { display: block; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.opt-name { font-size: 14px; line-height: 18px; font-weight: 600; }
.opt-hint { font-size: 11px; line-height: 14px; color: rgba(255, 255, 255, .6); }
.sw {
  flex: none; position: relative; width: 38px; height: 23px; border-radius: 12px;
  background: rgba(255, 255, 255, .2); transition: background-color .18s ease;
}
.sw::after {
  content: ""; position: absolute; left: 2px; top: 2px; width: 19px; height: 19px; border-radius: 50%;
  background: #fff; box-shadow: 0 1px 3px rgba(0, 0, 0, .35); transition: transform .18s ease;
}
.opt.on .sw { background: #0a84ff; }
.opt.on .sw::after { transform: translateX(15px); }
/* ---- Setup guide: a card that unfolds below Auto-Open while the userscript is missing. Folded, it takes no space and
   cannot be tapped. When the popover closes, it folds only once that is hidden (same delay as .pop). ---- */
.opt.locked .sw { opacity: .45; }
.guide {
  display: grid; grid-template-rows: 0fr; visibility: hidden;
  transition: grid-template-rows 0s linear .25s, visibility 0s linear .25s;
}
.pop.on .guide { transition: grid-template-rows .24s ease, visibility .24s ease; }
.guide.on { grid-template-rows: 1fr; visibility: inherit; }
.pop.on.sliding { transition: opacity .18s ease, left .24s ease, top .24s ease; }
.guide-clip { min-height: 0; overflow: hidden; }
.guide-card { padding: 10px; border-radius: 13px; background: rgba(255, 255, 255, .07); border: 1px solid rgba(255, 255, 255, .12); }
.guide-text { font-size: 12px; line-height: 16px; color: rgba(255, 255, 255, .82); }
.guide-row { display: flex; gap: 6px; margin-top: 9px; }
.guide-row button, .guide-link { flex: 1 1 auto; min-width: 0; height: 40px; padding: 0 10px; font-size: 13px; font-weight: 600; white-space: nowrap; }
.guide-link {
  display: inline-flex; align-items: center; justify-content: center;
  border-radius: 12px; outline: none;
  background: #0a84ff; color: #fff; text-decoration: none;
  cursor: pointer;
  touch-action: none;
  -webkit-user-drag: none;
  transition: background-color .18s ease, transform .12s ease;
}
.guide-link:active { transform: scale(.94); background: #3d9bff; }
.toast { display: flex; align-items: center; gap: 5px; padding: 5px 5px 5px 15px; border-radius: 24px; background: rgba(24, 24, 28, .62); }
.toast-text { margin-right: 7px; font-weight: 600; white-space: nowrap; font-variant-numeric: tabular-nums; }
.toast button { height: 36px; border-radius: 18px; }
.now { padding: 0 14px; background: #0a84ff; font-weight: 600; }
.now:active { background: #3d9bff; }
.cancel { min-width: 36px; padding: 0; }

/* ---- Compact mode: narrow screens only (iPhone in portrait). The presets move from the bar into the popover, so
   the bar stays one row that never wraps (329 x 46 px; on 320 px wide screens its buttons shrink a little), and the
   mini pill is slightly smaller. Wider screens (iPad, desktop) use nothing from here. ---- */
.pop-speed { display: none; }
@media (max-width: 500px) {
  .bar { flex-wrap: nowrap; gap: 3px; padding: 4px; }
  .bar .seg, .bar .seg + .sep { display: none; }
  .bar button { width: 34px; min-width: 0; height: 36px; padding: 0; }
  .bar .play { width: 44px; }
  .wrap:not(.is-vertical) .bar > :not(.sep) { flex-shrink: 1; }
  .grip { width: 18px; height: 36px; }
  /* Fixed width: a longer text ("10.0x", "Auto Off") never resizes the bar */
  .speed { width: 50px; min-width: 0; }
  .wrap .speed.msg { font-size: 11px; }
  .wrap.is-vertical .bar button { width: 42px; }
  .wrap.is-vertical .grip { width: 42px; height: 14px; }
  .wrap.is-vertical .speed { width: 42px; }
  .wrap.is-vertical .speed.msg { font-size: 10px; }

  .pop-speed { display: block; margin: 3px 5px 4px; padding-bottom: 8px; border-bottom: 1px solid rgba(255, 255, 255, .12); }
  .pop-speed button { flex: 1 1 0; height: 36px; }

  .mini { width: 46px; }
  .mini button { width: 44px; }
  .mini .mini-play { height: 44px; border-radius: 22px 22px 0 0; }
  .mini .mini-expand { height: 32px; border-radius: 0 0 22px 22px; }
  .wrap .mini .sep { left: 10px; top: 44px; width: 24px; }
  .mini .ring { width: 44px; height: 44px; }
  .mini .i-play, .mini .i-pause { width: 20px; height: 20px; }
}
/* Also short: a lower popover, so it always has room beside the More button and never covers it */
@media (max-width: 500px) and (max-height: 520px) {
  .pop-title { display: none; }
  .opt { height: 40px; }
}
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
      layout: [
        ['rect', Object.assign({ x: '8', y: '2.5', width: '8', height: '19', rx: '2.6' }, STROKE)],
        ['circle', { cx: '12', cy: '7.5', r: '1.2', fill: 'currentColor' }],
        ['circle', { cx: '12', cy: '12', r: '1.2', fill: 'currentColor' }],
        ['circle', { cx: '12', cy: '16.5', r: '1.2', fill: 'currentColor' }]
      ],
      collapse: [['path', Object.assign({ d: 'M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5' }, STROKE)]],
      expand: [['path', Object.assign({ d: 'M14 4h6v6M20 4l-6.5 6.5M10 20H4v-6M4 20l6.5-6.5' }, STROKE)]],
      close: [['path', Object.assign({ d: 'M6.5 6.5l11 11M17.5 6.5l-11 11' }, STROKE)]],
      pin: [['path', Object.assign({ d: 'M8 3.5h8M9.5 3.5V9l-3 4.5h11l-3-4.5V3.5M12 13.5V21' }, STROKE)]],
      next: [['path', Object.assign({ d: 'M5 5.5l9 6.5-9 6.5zM18.5 5.5v13' }, STROKE)]],
      more: [
        ['circle', { cx: '5', cy: '12', r: '2', fill: 'currentColor' }],
        ['circle', { cx: '12', cy: '12', r: '2', fill: 'currentColor' }],
        ['circle', { cx: '19', cy: '12', r: '2', fill: 'currentColor' }]
      ],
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

    let host = null, root = null, wrap = null, btnPlay = null, btnMore = null, btnClose = null, speedLabel = null;
    let miniPlay = null, miniExpand = null; // The two halves of the collapsed mini pill
    let progEl = null, ringArc = null, bar = null;
    let pop = null, optOpen = null, optNext = null, optLayout = null, popOpen = false; // Settings popover
    let openHint = null, guide = null, guideCard = null, guideOpen = false;            // ...and its setup guide card
    let userscriptFound = IS_USERSCRIPT;                                               // See hasUserscriptSupport
    let toast = null, toastText = null, btnNow = null;                                 // Countdown toast
    const profileButtons = [];

    const state = loadSettings();
    // Silent Start: an auto launch on a site the user has not customized opens as a dimmed mini pill
    // (collapsed). Only the in-memory state changes; nothing is saved until the user interacts.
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
    let uiPointerId = null;            // The pointer pressing the UI: frame() holds the page still until it is released
    let press = null;                  // ...and its press, while it can become a drag or an Apple Pencil tap
    let suppressClickUntil = 0;
    let penFiredBtn = null, penFiredAt = 0;
    let pillSpot = null;               // Where the mini pill was when it was expanded, and where that put the toolbar
    let hold = null, holdBlock = null; // Hold-to-repeat on + / -, and the release click it swallows
    let scrub = null;                  // Speed scrubbing on the speed label
    let idleTimer = 0, resizeTimer = 0, orientTimer = 0, labelTimer = 0, navTimer = 0, closeConfirm = 0;
    let labelOverride = null, labelMsg = false; // labelMsg: the override is a status message ("Auto On" / "Auto Off")
    let closeHold = null;              // Long press on the close button
    let lastPath = curPath();          // SPA navigation: only a pathname change counts (not #hash / ?query)
    const histHooks = [];              // Our history.pushState / replaceState wrappers
    let wakeLock = null, wakePending = false;
    // Reading progress: progShown = displayed ratio, progKey / ringKey = last step written to the bar / the ring,
    // progEasing = easing back after lazy-loaded content made the page taller, progSnap = next update shows the raw ratio
    let progShown = 0, progTop = 0, progMax = 0, progTs = 0, progKey = -1, ringKey = -1, progEasing = false, progSnap = true;
    let progRaf = 0, scrollEl = null;   // Pending progress frame; container whose scroll listener is attached
    let upNext = null;                  // Auto-Next countdown: { left, top, height, timer } while the toast is up
    let resumeTimer = 0, resumeBy = 0;  // Pending Auto-Resume (settle delay), and when to stop waiting for content
    let resumeFrom = null;              // ...and the pathname of the chapter that Auto-Next left
    let resumeWatch = 0, resumeAt = 0;  // The next link was followed here: waiting for the new pathname / page
    let resumed = false, travel = 0;    // This playback was started by Auto-Resume; how far it has scrolled

    const api = {
      destroy,
      toggle: () => togglePlay(),
      launchMode: LAUNCH,
      version: VERSION,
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
      if (AUTO_START && LAUNCH === 'manual') play(); // An auto launch starts paused...
      if (takeResumeFlag()) scheduleResume();        // ...unless Auto-Next opened this page a moment ago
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

    // Can Auto-Open work on this page? Only the userscript opens the toolbar on page load, so: this is the userscript, or
    // it runs next to this toolbar (Shortcut / bookmarklet) and answers our ping, which changes nothing on the page.
    // Safari may run the two in isolated JavaScript worlds, which share the DOM but no variables, and each have their own
    // `window` and event objects. So both sides talk on `document`, and there are two answers, of which either one will
    // do: a pong event, and the cancelled ping. Events are dispatched synchronously, so the answer is there right away
    // and our pong listener is gone again. Asked again until there is an answer: the userscript may load after us.
    function hasUserscriptSupport() {
      if (userscriptFound) return true;
      const onPong = () => { userscriptFound = true; };
      try {
        document.addEventListener(PONG_EVENT, onPong, { once: true });
        try {
          const ping = new Event(PING_EVENT, { cancelable: true });
          document.dispatchEvent(ping);
          if (ping.defaultPrevented) userscriptFound = true;
        } finally {
          document.removeEventListener(PONG_EVENT, onPong);
        }
      } catch (_) {}
      return userscriptFound;
    }

    // ================= PERSISTENCE =================
    function defaultSettings() {
      // layout: null = automatic (follows screen orientation), 'horizontal' / 'vertical' = manual choice
      // autoOpen: open the toolbar automatically on this site (userscript whitelist)
      // autoNext: move on to the next chapter at the end of the page
      // hasCustomized: the user has adjusted the toolbar (speed, layout, position, collapse) on this site
      return {
        speed: 1.0, profile: 'normal', x: null, y: null, collapsed: false, layout: null,
        autoOpen: false, autoNext: false, hasCustomized: false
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
              s.autoNext = o.autoNext === true; // Missing in v2.0.0 records: off
            } else {
              // Legacy v1.1 record: the user already configured this site, and these did not exist yet
              s.hasCustomized = true;
              s.autoOpen = false;
              s.autoNext = false;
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
      // Pass { customized: false } for a save that must not do that (the Auto-Open and Auto-Next switches).
      if (!(options && options.customized === false)) state.hasCustomized = true;
      // A site that is not customized stores the defaults plus these two switches, so the Silent Start state
      // (collapsed) and the computed default position never end up in storage
      const s = state.hasCustomized ? state
        : Object.assign(defaultSettings(), { autoOpen: state.autoOpen, autoNext: state.autoNext });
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
          autoNext: s.autoNext,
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
        // If Apple Pencil already fired an action, ignore the click that follows (prevents double firing). It may
        // even land on another button: expanding or collapsing puts new buttons under the pencil.
        if (penFiredBtn && now() - penFiredAt < PEN_DEDUPE_MS) {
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
        takeOver(btn); // For clicks without a pointerdown (VoiceOver, keyboard)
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
      takeOver(btn);
      wake();
      fn();
    }

    // A link is opened by the browser itself, from its own click: window.open() could be stopped by Safari's pop-up
    // blocker. If that click never comes after an Apple Pencil tap (see onPointerDown), it is made up for once.
    function bindLink(a) {
      let wait = 0;
      actions.set(a, () => { // Apple Pencil tap (firePenAction)
        penFiredBtn = null; // The click that follows is the one that opens the link
        cancel(wait);
        wait = later(() => {
          penFiredBtn = null;
          a.click();
          penFiredBtn = a; // Too late now: it must not open the link again
          penFiredAt = now();
        }, PEN_LINK_WAIT_MS);
      });
      on(a, 'click', (e) => {
        if (penFiredBtn && now() - penFiredAt < PEN_DEDUPE_MS) { // The late click of another tap (see guard)
          penFiredBtn = null;
          e.preventDefault();
          return;
        }
        wait = cancel(wait);
      });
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

      const btnMinus = el('button', 'step', { type: 'button', 'aria-label': 'Decrease speed' });
      btnMinus.appendChild(icon(SHAPE.minus, 18));
      bindAction(btnMinus, () => setSpeed(state.speed - SPEED_STEP));
      stepDirs.set(btnMinus, -1);

      speedLabel = el('span', 'speed', { 'aria-live': 'polite' });

      const btnPlus = el('button', 'step', { type: 'button', 'aria-label': 'Increase speed' });
      btnPlus.appendChild(icon(SHAPE.plus, 18));
      bindAction(btnPlus, () => setSpeed(state.speed + SPEED_STEP));
      stepDirs.set(btnPlus, 1);

      btnMore = el('button', 'more', { type: 'button', 'aria-label': 'More settings', title: 'More settings', 'aria-expanded': 'false' });
      btnMore.appendChild(icon(SHAPE.more, 18));
      bindAction(btnMore, () => setPopover(!popOpen));

      const btnCollapse = el('button', 'collapse', { type: 'button', 'aria-label': 'Collapse' });
      btnCollapse.appendChild(icon(SHAPE.collapse, 18));
      bindAction(btnCollapse, () => setCollapsed(true));

      // Tap: close on this page only (v1.1). Long press: turn auto-open off, then close (onCloseLongPress).
      btnClose = el('button', 'close', { type: 'button', 'aria-label': 'Close' });
      btnClose.appendChild(icon(SHAPE.close, 18));
      bindAction(btnClose, () => destroy());

      // Collapsed: a mini pill with two buttons. Both also drag the pill (see onPointerDown).
      const mini = el('div', 'mini');
      miniPlay = el('button', 'mini-play', { type: 'button', 'aria-label': 'Play' });
      miniPlay.append(icon(SHAPE.play, 22, 'i-play'), icon(SHAPE.pause, 22, 'i-pause'));
      // Progress ring: a track and an arc that starts at 12 o'clock (stroke-dashoffset is set by renderProgress)
      const ring = icon([
        ['circle', { class: 'rt', cx: '25', cy: '25', r: '22' }],
        ['circle', { class: 'ra', cx: '25', cy: '25', r: '22', 'stroke-dasharray': RING_LEN.toFixed(2) + ' 200' }]
      ], 50, 'ring', '0 0 50 50');
      ringArc = ring.childNodes[1];
      miniPlay.appendChild(ring);
      bindAction(miniPlay, togglePlay);
      miniExpand = el('button', 'mini-expand', { type: 'button', 'aria-label': 'Expand controls' });
      miniExpand.appendChild(icon(SHAPE.expand, 15));
      bindAction(miniExpand, () => setCollapsed(false));
      mini.append(miniPlay, miniExpand, sep());

      // Thin progress bar along the toolbar's bottom edge (left edge in the vertical layout)
      progEl = el('div', 'prog', { 'aria-hidden': 'true' });
      progEl.append(el('div', 'pf ph'), el('div', 'pf pv'));

      bar.append(grip, btnPlay, sep(), presets(), sep(), btnMinus, speedLabel, btnPlus, sep(), btnMore, btnCollapse, btnClose);
      wrap.append(bar, progEl, mini);

      // Settings popover: the speed presets (compact mode only, where the bar has no room for them) and the per-site switches
      pop = el('div', 'pop', { role: 'group', 'aria-label': 'Settings for this site' });
      const title = el('div', 'pop-title', { 'aria-hidden': 'true' });
      title.textContent = 'Settings for this site';
      optOpen = option('Auto-Open', 'Open on every visit', SHAPE.pin, tapAutoOpen);
      openHint = optOpen.childNodes[1].childNodes[1];
      optNext = option('Auto-Next', 'Next chapter at page end', SHAPE.next, () => setAutoNext(!state.autoNext));
      optLayout = option('Vertical Layout', 'Stack the toolbar', SHAPE.layout, toggleLayout);
      const popSpeed = el('div', 'pop-speed', { role: 'group', 'aria-label': 'Speed' });
      popSpeed.appendChild(presets());
      pop.append(popSpeed, title, optOpen, buildGuide(), optNext, optLayout);

      // Countdown toast (Auto-Next)
      toast = el('div', 'toast', { role: 'group', 'aria-label': 'Next chapter' });
      toastText = el('span', 'toast-text', { role: 'status' });
      btnNow = el('button', 'now', { type: 'button', 'aria-label': 'Now, go to the next chapter' });
      btnNow.textContent = 'Now';
      bindAction(btnNow, goNext);
      const btnCancel = el('button', 'cancel', { type: 'button', 'aria-label': 'Cancel' });
      btnCancel.appendChild(icon(SHAPE.close, 14));
      bindAction(btnCancel, stopCountdown);
      toast.append(toastText, btnNow, btnCancel);

      root.append(wrap, pop, toast);

      (document.documentElement || document.body).appendChild(host);
    }

    // Slow / Normal / Fast. The bar and the popover have one row each; the stylesheet shows only one of them.
    function presets() {
      const seg = el('div', 'seg');
      PROFILES.forEach((p) => {
        const b = el('button', 'prof', { type: 'button', 'aria-label': p.label + ' (' + p.value.toFixed(1) + 'x)' });
        b.textContent = p.label;
        bindAction(b, () => setSpeed(p.value));
        profileButtons.push({ btn: b, profile: p });
        seg.appendChild(b);
      });
      return seg;
    }

    // One row of the settings popover: icon, name + hint, switch
    function option(name, hint, shape, fn) {
      const b = el('button', 'opt', { type: 'button', role: 'switch', 'aria-label': name, title: hint, 'aria-checked': 'false' });
      const text = el('span', 'opt-text');
      const n = el('span', 'opt-name');
      n.textContent = name;
      const h = el('span', 'opt-hint');
      h.textContent = hint;
      text.append(n, h);
      b.append(icon(shape, 18), text, el('span', 'sw'));
      bindAction(b, fn);
      return b;
    }

    // The setup guide below the Auto-Open row: what is missing, a link to the installation steps, and a button to fold it
    function buildGuide() {
      guide = el('div', 'guide', { role: 'group', 'aria-label': 'Auto-Open setup' });
      const clip = el('div', 'guide-clip');
      guideCard = el('div', 'guide-card');
      const text = el('div', 'guide-text');
      text.textContent = 'Auto-Open needs the free Userscript to launch automatically on page load.';
      const link = el('a', 'guide-link', {
        href: GUIDE_URL, target: '_blank', rel: 'noopener noreferrer', draggable: 'false', 'aria-label': 'Setup Guide, opens in a new tab'
      });
      link.textContent = 'Setup Guide \u2197\ufe0e'; // An arrow; \ufe0e keeps iOS from drawing it as an emoji
      bindLink(link);
      const btnGot = el('button', 'got', { type: 'button', 'aria-label': 'Got it, close the guide' });
      btnGot.textContent = 'Got it';
      bindAction(btnGot, () => setGuide(false));
      const row = el('div', 'guide-row');
      row.append(link, btnGot);
      guideCard.append(text, row);
      clip.appendChild(guideCard);
      guide.appendChild(clip);
      return guide;
    }

    function setSwitch(btn, checked) {
      btn.classList.toggle('on', checked);
      btn.setAttribute('aria-checked', checked ? 'true' : 'false');
    }

    // The saved choice, or the layout on screen while the layout is automatic. They differ only when a vertical
    // bar does not fit (see updateOrientation), so the switch always shows and changes what is saved.
    function isVerticalChosen() {
      return state.layout ? state.layout === 'vertical' : wrap.classList.contains('is-vertical');
    }

    function updateSwitches() {
      if (!wrap || !optLayout) return;
      // Without the userscript Auto-Open has no effect: it reads as off, whatever is saved (and stays saved)
      const ready = hasUserscriptSupport();
      const autoOpen = ready && state.autoOpen;
      const hint = ready ? 'Open on every visit' : 'Requires Userscript';
      setSwitch(optOpen, autoOpen);
      optOpen.classList.toggle('locked', !ready);
      optOpen.setAttribute('title', hint);
      openHint.textContent = hint;
      if (ready) optOpen.removeAttribute('aria-expanded');
      else optOpen.setAttribute('aria-expanded', guideOpen ? 'true' : 'false');
      btnClose.setAttribute('title', ready ? 'Close (hold to turn off auto-open)' : 'Close');
      setSwitch(optNext, state.autoNext);
      setSwitch(optLayout, isVerticalChosen());
      btnMore.classList.toggle('on', autoOpen || state.autoNext);
    }

    function updateUI() {
      if (!wrap) return;
      wrap.classList.toggle('is-playing', playing);
      wrap.classList.toggle('collapsed', !!state.collapsed);
      [btnPlay, miniPlay].forEach((b) => {
        b.setAttribute('aria-label', playing ? 'Pause' : 'Play');
        b.setAttribute('aria-pressed', playing ? 'true' : 'false');
      });
      profileButtons.forEach(({ btn, profile }) => {
        const active = state.profile === profile.key;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
      speedLabel.textContent = labelOverride || (state.speed.toFixed(1) + 'x');
      speedLabel.classList.toggle('msg', labelMsg);
      updateSwitches();
    }

    function wake() {
      if (destroyed || !wrap) return;
      wrap.classList.remove('dim');
      idleTimer = cancel(idleTimer);
      idleTimer = later(() => {
        idleTimer = 0;
        if (!press && !hold && !scrub && !popOpen && wrap) wrap.classList.add('dim'); // Closing the popover calls wake()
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

    // ================= SETTINGS POPOVER =================
    function setPopover(open) {
      if (popOpen === open || !pop) return;
      popOpen = open;
      setGuide(false); // Folded again on the next visit
      if (open) updateSwitches(); // The userscript may have loaded in the meantime
      pop.classList.toggle('on', open);
      btnMore.classList.toggle('open', open);
      btnMore.setAttribute('aria-expanded', open ? 'true' : 'false');
      if (open) placePopover();
      wake();
    }

    // Unfolds or folds the setup guide. An open popover glides to where it fits once that is done.
    function setGuide(open) {
      if (guideOpen === open) return;
      guideOpen = open;
      guide.classList.toggle('on', open);
      updateSwitches();
      if (popOpen) placePopover(true);
    }

    // ================= AUTO-OPEN (switch + close long press) AND AUTO-NEXT (switch) =================
    // A tap on the Auto-Open row. Without the userscript it only shows or hides the setup guide and saves nothing.
    function tapAutoOpen() {
      if (!hasUserscriptSupport()) {
        setGuide(!guideOpen);
        return;
      }
      const turnOn = !optOpen.classList.contains('on'); // The opposite of what the switch shows
      setGuide(false);
      setAutoOpen(turnOn);
    }

    // Neither marks the site as customized: turning Auto-Open on for a new site keeps hasCustomized false, which
    // the userscript accepts (autoOpen === true && typeof hasCustomized === 'boolean') and opens in Silent Start.
    function setAutoOpen(on) {
      state.autoOpen = !!on;
      saveSettings({ customized: false });
      showLabel(state.autoOpen ? 'Auto On' : 'Auto Off', STATUS_MS, true);
    }

    function setAutoNext(on) {
      state.autoNext = !!on;
      saveSettings({ customized: false });
      showLabel(state.autoNext ? 'Next On' : 'Next Off', STATUS_MS, true);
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
      if (hasUserscriptSupport()) setAutoOpen(false); // Without it a saved choice stays as it is: just close
      wake();
      // A tap on the close button during this window closes at once (its click runs destroy())
      closeConfirm = later(destroy, CLOSE_CONFIRM_MS);
    }

    // Swaps the toolbar and the mini pill in place. A pill parked at the edge is pushed inwards by the wider toolbar,
    // so collapsing again puts it back, unless the toolbar was moved meanwhile. Else the right margin is kept.
    function setCollapsed(c) {
      setPopover(false);
      const box = wrap.getBoundingClientRect();
      const atRight = box.right >= viewportSize().w - EDGE - 1;
      const { x, y } = state;
      const back = c && pillSpot && pillSpot.toX === x && pillSpot.toY === y ? pillSpot : null;
      state.collapsed = !!c;
      updateUI();
      renderProgress(progShown); // Only the indicator on screen is kept up to date
      updateOrientation(); // The expanded bar may not fit vertically any more
      if (back) {
        state.x = back.x;
        state.y = back.y;
      } else if (atRight) {
        state.x = box.right - measure().w;
      }
      clampAndApply();
      pillSpot = c ? null : { x, y, toX: state.x, toY: state.y };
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
      // show the horizontal bar, which wraps to fit (compact: one row), until there is room again. The saved choice is kept.
      if (vertical && !state.collapsed && bar.scrollHeight > viewportSize().h - 2 * EDGE) {
        vertical = false;
        wrap.classList.remove('is-vertical');
      }
      updateSwitches();
      return was !== vertical;
    }

    function toggleLayout() {
      if (destroyed || !wrap) return;
      // Remember where the More button is, so the toolbar turns around it (the popover stays anchored to it)
      const before = btnMore.getBoundingClientRect();
      state.layout = isVerticalChosen() ? 'horizontal' : 'vertical';
      updateOrientation();
      const after = btnMore.getBoundingClientRect();
      if (state.x != null && state.y != null) {
        state.x += before.left - after.left;
        state.y += before.top - after.top;
      }
      clampAndApply(); // Keep the bar fully inside the screen edges, and move the popover along
      saveSettings();
      scheduleProgress();
      wake();
    }

    function measure(node) {
      const r = (node || wrap).getBoundingClientRect();
      return { w: r.width || 50, h: r.height || 50 };
    }

    // Keeps a box of size `s` (default: the toolbar) at x, y inside the screen edges
    function clampPos(x, y, s) {
      s = s || measure();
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
      if (popOpen) placePopover();
      if (upNext) placeToast();
    }

    // Puts the popover next to the toolbar, centered on the More button: above or below a horizontal bar, beside a
    // vertical one, or on whichever side has room. A toolbar that fills the screen is partly covered instead,
    // around the More button, so it stays free to close the popover. Always clamped to the screen.
    // slide: the setup guide is folding or unfolding, so move along with it.
    function placePopover(slide) {
      const vp = viewportSize();
      const maxH = Math.max(0, vp.h - 2 * EDGE);
      pop.classList.toggle('sliding', slide === true);
      pop.style.maxHeight = maxH + 'px';
      const s = measure(pop);
      // Its height once the guide has finished folding or unfolding (scrollHeight: also what does not fit right now)
      const folding = (guideOpen ? guideCard.getBoundingClientRect().height : 0) - guide.getBoundingClientRect().height;
      s.h = Math.min(maxH, s.h + pop.scrollHeight - pop.clientHeight + folding);
      const more = btnMore.getBoundingClientRect();
      const x = (more.left + more.right - s.w) / 2;
      const y = (more.top + more.bottom - s.h) / 2;
      const vertical = wrap.classList.contains('is-vertical');
      const gap = POPUP_GAP + EDGE;
      const sides = (r) => { // room: free space left over on that side of `r`
        const above = { x, y: r.top - POPUP_GAP - s.h, room: r.top - gap - s.h };
        const below = { x, y: r.bottom + POPUP_GAP, room: vp.h - r.bottom - gap - s.h };
        const left = { x: r.left - POPUP_GAP - s.w, y, room: r.left - gap - s.w };
        const right = { x: r.right + POPUP_GAP, y, room: vp.w - r.right - gap - s.w };
        const beside = left.room > right.room ? [left, right] : [right, left];
        return vertical ? beside.concat(above, below) : [above, below].concat(beside);
      };
      const all = sides(wrap.getBoundingClientRect()).concat(sides(more));
      const best = all.find((c) => c.room >= -POPUP_GAP / 2) || all.reduce((a, c) => (c.room > a.room ? c : a));
      const p = clampPos(best.x, best.y, s);
      pop.style.left = p.x + 'px';
      pop.style.top = p.y + 'px';
    }

    // Bottom center, or the next free spot along the bottom / top edge when the toolbar (or popover) is there
    function placeToast() {
      const vp = viewportSize();
      const s = measure(toast);
      const taken = (popOpen ? [wrap, pop] : [wrap]).map((n) => n.getBoundingClientRect());
      const spots = [];
      [(vp.w - s.w) / 2, EDGE, vp.w - s.w - EDGE].forEach((x) => {
        [vp.h - s.h - TOAST_BOTTOM, TOAST_TOP].forEach((y) => spots.push(clampPos(x, y, s)));
      });
      const free = spots.find((p) => taken.every((r) => (
        p.x >= r.right + POPUP_GAP || p.x + s.w <= r.left - POPUP_GAP ||
        p.y >= r.bottom + POPUP_GAP || p.y + s.h <= r.top - POPUP_GAP
      )));
      const p = free || spots[0];
      toast.style.left = p.x + 'px';
      toast.style.top = p.y + 'px';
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
    // The user takes over: any press except the toast's Now button stops the Auto-Next countdown and a pending
    // Auto-Resume.
    function takeOver(btn) {
      if (btn && btn === btnNow) return;
      stopCountdown();
      cancelResume();
    }

    // A press on the page itself (touch, pencil or mouse)
    function onPagePress() {
      takeOver();
      setPopover(false);
    }

    // Shared by the toolbar, the settings popover and the countdown toast (see bindSurface)
    function onPointerDown(e) {
      wake();
      syncPage();
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      const pen = e.pointerType === 'pen';
      const t = e.target;
      const btn = t && t.closest ? t.closest('button, a') : null; // a: the setup guide's link
      const onToolbar = e.currentTarget === wrap;
      takeOver(btn);
      if (onToolbar && btn !== btnMore) setPopover(false); // The More button toggles it itself
      // A new press starts a new interaction (a second finger ends the first one's press)
      endPress();
      holdBlock = null;
      suppressClickUntil = 0;
      if (e.pointerType === 'touch') penFiredBtn = null; // The pencil's own click never follows a finger press

      // Apple Pencil: track button presses ourselves (click is unreliable with the pencil in Safari)
      const penBtn = pen && btn && actions.has(btn) ? btn : null;
      // The toolbar moves from anywhere but its buttons and the speed label (which scrubs the speed). The mini pill
      // moves from anywhere, so there one press is a possible tap and a possible drag at once.
      const canDrag = onToolbar && (btn ? btn === miniPlay || btn === miniExpand : !isSpeedLabel(t));
      if (penBtn || canDrag) {
        const drift = playing && !wasBlocked && e.pointerType !== 'mouse' ? currentVelocity(now()) * PRESS_DRIFT_MS / 1000 : 0;
        press = {
          id: e.pointerId, btn: penBtn, drag: canDrag, moved: false,
          x: e.clientX, y: e.clientY, downY: e.clientY, lastX: e.clientX, lastY: e.clientY,
          ox: state.x, oy: state.y, t: now(),
          slop: pen ? PEN_DRAG_THRESHOLD : DRAG_THRESHOLD, drift, reach: PEN_HIT_SLOP + drift / 2
        };
        // The one place that captures this pointer. The browser releases it by itself on pointerup / pointercancel.
        try { (penBtn || t).setPointerCapture(e.pointerId); } catch (_) {}
      }
      uiPointerId = e.pointerId; // From here on frame() does not scroll

      if (!onToolbar) return; // The popover and the toast only have buttons: nothing to hold or scrub
      if (btn && stepDirs.has(btn)) startHold(e, btn, stepDirs.get(btn));
      else if (btn && btn === btnClose) startCloseHold(e);
      else if (isSpeedLabel(t)) startScrub(e);
    }

    // Has the pointer at x, y really left the spot where it went down? While the page scrolls, iPadOS can report positions
    // that are off by the last frames' scrolling, and the press stops the page: a pointer that keeps still then seems to
    // jump up or down by up to `drift` px (one frame is 6.9 px at 2.0x, 34 px at 10.0x). That jump moves the starting
    // point (p.y) along instead of counting as movement: the first one always, more only until the page has settled.
    // Trembling around the original point (p.downY) never counts.
    function movedAway(p, x, y) {
      const far = (y0) => Math.hypot(x - p.x, y - y0) > p.slop;
      const settled = now() - p.t >= PRESS_SETTLE_MS;
      if (p.drift && Math.abs(x - p.x) <= p.slop && (p.y === p.downY || (!settled && far(p.y)))) {
        const jump = Math.min(p.drift, Math.max(-p.drift, y - p.y));
        p.y += jump;
        p.drift -= Math.abs(jump);
      }
      if (settled) p.drift = 0;
      return far(p.y) && far(p.downY);
    }

    function onPointerMove(e) {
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

      const p = press;
      if (!p || e.pointerId !== p.id) return;
      p.lastX = e.clientX;
      p.lastY = e.clientY;
      if (!p.moved) {
        if (!movedAway(p, e.clientX, e.clientY)) return;
        p.moved = true;
        if (p.drag) {
          wrap.classList.add('dragging');
          wrap.classList.remove('dim');
        }
      }
      if (!p.drag) return;
      const pos = clampPos(p.ox + e.clientX - p.x, p.oy + e.clientY - p.y);
      state.x = pos.x;
      state.y = pos.y;
      applyPos();
      if (e.cancelable) e.preventDefault();
    }

    // pointerup / pointercancel. onControlEnd ran before (window, capture), so the page is already free to scroll
    // again when a pencil tap runs its action.
    function onPressEnd(e) {
      const p = press;
      if (!p || e.pointerId !== p.id) return;
      const tapped = isPenTap(p, e);
      endPress();
      if (tapped) firePenAction(p.btn);
    }

    // Did this press end as an Apple Pencil tap on its button? Never after a drag, or far away from the button.
    // Safari may cancel a quick press while the page is still coming to a stop: if nothing moved, that is a tap too.
    function isPenTap(p, e) {
      if (!p.btn || p.moved) return false;
      let x = e.clientX;
      let y = e.clientY;
      if (e.type === 'pointercancel') {
        if (now() - p.t > PEN_CANCEL_TAP_MS) return false;
        if (!x && !y) { // The browser may leave the position out (0, 0)
          x = p.lastX;
          y = p.lastY;
        }
      }
      if (movedAway(p, x, y)) return false;
      // Up and down, a position that is off by the scrolling (see movedAway) may lie further outside
      const r = p.btn.getBoundingClientRect();
      return x >= r.left - PEN_HIT_SLOP && x <= r.right + PEN_HIT_SLOP &&
             y >= r.top - p.reach && y <= r.bottom + p.reach;
    }

    // Forgets the press without tapping anything. A drag ends where it is and is saved.
    function endPress() {
      const p = press;
      if (!p) return;
      press = null;
      wrap.classList.remove('dragging');
      if (p.drag && p.moved) {
        suppressClickUntil = now() + 400; // Prevent an accidental click right after a drag
        clampAndApply();
        saveSettings();
      }
      wake();
    }

    // The release may never arrive (page hidden, window lost focus): the page must not stay frozen
    function dropPress() {
      uiPointerId = null;
      endPress();
    }

    // Ends the scroll freeze, a hold, a close long press or a scrub on pointerup / pointercancel / lostpointercapture.
    // It is bound on window (capture) as well as on the toolbar, so a release outside the toolbar also stops it at once.
    function onControlEnd(e) {
      const released = e.type !== 'lostpointercapture';
      if (released && e.pointerId === uiPointerId) uiPointerId = null; // First: a tap action may start scrolling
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
      // Touch and pen are captured implicitly (and the pencil by its press). A mouse is captured here,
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
      uiPointerId = null; // The page scrolls on, to show the changing speed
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
        uiPointerId = null; // The page scrolls on, to show the changing speed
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
      if (upNext && top < upNext.top - NEXT_CANCEL_UP_PX) stopCountdown(); // Scrolled back up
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

    // Writes the ratio to the indicator on screen: the toolbar's bar (--p, in steps of 0.1%) or, while collapsed, the
    // ring (stroke-dashoffset, RING_STEPS). A frame that does not move it by a full step writes nothing; the CSS
    // transitions smooth out the steps.
    function renderProgress(v) {
      if (!progEl || !ringArc) return;
      const p = v > 0 ? Math.min(v, 1) : 0;
      if (state.collapsed) {
        const key = Math.round(p * RING_STEPS);
        if (key === ringKey) return;
        ringKey = key;
        ringArc.style.setProperty('stroke-dashoffset', (RING_LEN * (1 - key / RING_STEPS)).toFixed(2) + 'px');
      } else {
        const key = Math.round(p * 1000);
        if (key === progKey) return;
        progKey = key;
        progEl.style.setProperty('--p', String(key / 1000));
      }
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

    // Silent reset: pause and start the new page clean. Speed, layout, position, collapsed state, autoOpen and
    // autoNext stay as they are, and the toolbar is neither moved nor closed. Only a transition made by Auto-Next
    // (it left the flag) starts scrolling again; if the site redirects meanwhile, the settle delay starts over.
    function handleSpaNavigation() {
      pause(); // Also releases the wake lock
      stopCountdown();
      if (takeResumeFlag() || resumeTimer) scheduleResume();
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

    // Back / forward to another page: never resume there
    function onPopState() {
      if (curPath() !== lastPath) cancelResume();
      checkPath();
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

    // ================= AUTO-NEXT: FINDING THE NEXT CHAPTER =================
    function plainText(v) {
      return String(v || '').slice(0, 4 * NEXT_MAX_TEXT).normalize('NFKD').toLowerCase()
        .replace(/[\u00ad\u0300-\u036f\u200b-\u200f\ufe0e\ufe0f]/g, '').replace(/\u0131/g, 'i')
        .replace(/\s+/g, ' ').trim();
    }

    // Without the arrows and punctuation around it: "next chapter »" -> "next chapter"
    function coreText(text) {
      return text.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
    }

    function phraseRank(text) {
      const core = coreText(text);
      return core ? NEXT_TEXT.findIndex((re) => re.test(core)) + 1 : 0;
    }

    function classWords(node) {
      return ((node.getAttribute('class') || '') + ' ' + (node.getAttribute('id') || ''))
        .replace(/([a-z\d])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z]+/);
    }

    function hasRel(node, name) {
      return (node.getAttribute('rel') || '').toLowerCase().split(/\s+/).indexOf(name) !== -1;
    }

    // Is this element, or a close ancestor, part of a carousel, player, comment section...?
    function inUnrelatedWidget(node) {
      let n = node;
      for (let i = 0; n && n !== document.body && i <= NEXT_CONTEXT_LEVELS; i++, n = n.parentElement) {
        if (classWords(n).some((w) => NEXT_UNRELATED.test(w))) return true;
      }
      return false;
    }

    // How clearly an <a> / <button> says "next chapter": 1 (best) to 6, or 0 when it does not
    function nextRank(node) {
      const raw = String(node.textContent || '');
      if (raw.length > 4 * NEXT_MAX_TEXT || hasRel(node, 'prev')) return 0;
      const text = plainText(raw);
      if (text.length > NEXT_MAX_TEXT) return 0;
      const label = plainText(node.getAttribute('aria-label') || node.getAttribute('title'));
      let rank = phraseRank(text) || phraseRank(label);
      if (!rank && text) {
        // A card such as <a><small>Next chapter</small><b>Chapter 13</b></a>: look at its innermost elements
        for (const n of node.querySelectorAll('*')) {
          if (!n.children.length) rank = phraseRank(plainText(n.textContent));
          if (rank) break;
        }
      }
      if (rank === 1) return 1;
      if (!rank && !NOT_NEXT.test(coreText(text)) && !NOT_NEXT.test(coreText(label))) {
        const symbol = text.replace(/ /g, '');
        if (NEXT_ARROW.test(symbol)) rank = 4;
        else if (NEXT_CHEVRONS.test(symbol)) rank = 5;
        else if (classWords(node).some((w) => NEXT_CLASS.test(w))) rank = 6;
      }
      return rank && !inUnrelatedWidget(node) ? rank : 0;
    }

    function cleanPath(p) {
      try { p = decodeURI(p); } catch (_) {}
      return p.replace(/\/+$/, '');
    }

    // The absolute URL a link leads to, or '' when it must not be followed: empty, "#...", javascript: and other
    // non-web links, other websites (ads), and links to this very page. The last one is the loop guard: only the
    // pathname counts, like in checkPath(), so the final chapter can never reload itself again and again.
    function nextUrl(node) {
      const raw = String(node.getAttribute('href') || '').trim();
      if (!raw || raw.charCodeAt(0) === 35) return ''; // 35: number sign
      const here = window.location;
      let u;
      try { u = new URL(raw, document.baseURI || here.href); } catch (_) { return ''; }
      const site = (h) => String(h).replace(/^www\./, '');
      if (!/^https?:$/.test(u.protocol) || site(u.hostname) !== site(here.hostname)) return '';
      return cleanPath(u.pathname) === cleanPath(curPath()) ? '' : u.href;
    }

    // The parent counts too: <li class="disabled"><a>Next</a></li>. Class names like "disabled:opacity-50" do not.
    function isDisabled(node) {
      return [node, node.parentElement].some((n) => !!n && (
        n.getAttribute('disabled') !== null || n.getAttribute('aria-disabled') === 'true' ||
        (n.getAttribute('class') || '').split(/\s+/).some((c) => /^(?:[a-z]+[-_]+)*disabled$/i.test(c))
      ));
    }

    function isShown(node) {
      const cs = getComputedStyle(node);
      if (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse' || cs.pointerEvents === 'none') return false;
      const r = node.getBoundingClientRect(); // Also empty inside a display: none parent
      return r.width > 0 && r.height > 0;
    }

    // Checks one candidate: { el, url } (el: click it, null: open url), or null if it cannot be used safely
    function nextTarget(node) {
      const button = node.localName === 'button';
      const url = button ? '' : nextUrl(node);
      if (button ? node.form : !url) return null; // Never submit a form
      if (node.localName === 'link') return { el: null, url };
      if (isDisabled(node) || !isShown(node) || node.getAttribute('download') !== null) return null;
      // A link that opens a new tab is opened in this one instead (Safari would block the new tab)
      const sameTab = button || /^(?:_self|_top|_parent)?$/i.test(node.getAttribute('target') || '');
      return { el: sameTab ? node : null, url };
    }

    // The next chapter of this page, or null. 1: <link rel="next">, then a[rel="next"]. 2: the visible link or
    // button that says so most clearly; of equals, the one closest to the middle of the screen.
    function findNext() {
      try {
        const links = Array.from(document.querySelectorAll('a'));
        const semantic = Array.from(document.querySelectorAll('link')).concat(links).filter((n) => hasRel(n, 'next'));
        for (const node of semantic) {
          const next = nextTarget(node);
          if (!next) continue;
          if (next.el) return next;
          // Prefer a visible link to the same URL: clicking it keeps a single-page site (and this toolbar) alive
          for (const a of links) {
            const twin = nextUrl(a) === next.url ? nextTarget(a) : null;
            if (twin && twin.el) return twin;
          }
          return next;
        }
        const middle = viewportSize().h / 2;
        let best = null, bestRank = 0, bestDist = 0;
        for (const node of document.querySelectorAll('a, button')) {
          const rank = nextRank(node);
          if (!rank || (best && rank > bestRank)) continue;
          const next = nextTarget(node);
          if (!next) continue;
          const r = node.getBoundingClientRect();
          const dist = Math.abs((r.top + r.bottom) / 2 - middle);
          if (best && rank === bestRank && dist >= bestDist) continue;
          best = next;
          bestRank = rank;
          bestDist = dist;
        }
        return best;
      } catch (_) {
        return null;
      }
    }

    // ================= AUTO-NEXT: COUNTDOWN =================
    function startCountdown() {
      stopCountdown();
      upNext = { left: NEXT_COUNTDOWN_S, top: getTop(), height: getScrollHeight(), timer: 0 };
      showCountdown();
      placeToast();
      toast.classList.add('on');
    }

    function showCountdown() {
      toastText.textContent = 'Next in ' + upNext.left + 's';
      upNext.timer = later(countdownTick, 1000);
    }

    function countdownTick() {
      if (!upNext || checkPath()) return; // checkPath: the site moved on by itself
      if (getScrollHeight() > upNext.height + NEXT_GROWTH_PX) {
        play(); // More of this page has loaded: keep reading (also closes the toast)
        return;
      }
      upNext.left--;
      if (upNext.left > 0) showCountdown();
      else goNext();
    }

    function stopCountdown() {
      if (!upNext) return;
      cancel(upNext.timer);
      upNext = null;
      toast.classList.remove('on');
    }

    // The countdown ended, or "Now" was tapped
    function goNext() {
      if (!upNext) return;
      stopCountdown();
      const next = findNext(); // Look again: the page may have changed during the countdown
      if (!next) {
        showEndNotice();
        return;
      }
      armResume();
      try {
        if (next.el) next.el.click();
        else window.location.assign(next.url);
      } catch (_) {
        cancelResume();
      }
    }

    // ================= AUTO-RESUME =================
    // The flag is written right before Auto-Next leaves and is read exactly once: by the next page's toolbar, or
    // here when a single-page site only changes the pathname. It holds a timestamp and the pathname that was left.
    function armResume() {
      try {
        window.sessionStorage.setItem(RESUME_KEY, JSON.stringify({ ts: Date.now(), from: curPath() }));
      } catch (_) {
        return; // Storage blocked: the next page just starts paused
      }
      resumeAt = Date.now();
      resumeWatch = later(watchNavigation, RESUME_WATCH_MS);
    }

    function dropResumeFlag() {
      try { window.sessionStorage.removeItem(RESUME_KEY); } catch (_) {}
    }

    // True once, if Auto-Next left less than 15 s ago. The flag is removed before anything else happens.
    function takeResumeFlag() {
      resumeWatch = cancel(resumeWatch);
      try {
        const raw = window.sessionStorage.getItem(RESUME_KEY);
        if (raw === null) return false;
        window.sessionStorage.removeItem(RESUME_KEY);
        const saved = JSON.parse(raw);
        resumeFrom = typeof saved.from === 'string' ? saved.from : null;
        const age = Date.now() - saved.ts;
        return typeof saved.ts === 'number' && age >= 0 && age <= RESUME_TTL_MS;
      } catch (_) {
        return false;
      }
    }

    // While paused nothing else looks at the pathname, and the history hooks cannot see the page's own calls from
    // a userscript's isolated world. Ends with the flag's lifetime: the link did not lead anywhere.
    function watchNavigation() {
      resumeWatch = 0;
      if (checkPath()) return;
      if (Date.now() - resumeAt >= RESUME_TTL_MS) dropResumeFlag();
      else resumeWatch = later(watchNavigation, RESUME_WATCH_MS);
    }

    function scheduleResume() {
      cancel(resumeTimer);
      resumeBy = now() + RESUME_SETTLE_MS + RESUME_LOAD_MS;
      resumeTimer = later(resumeTick, RESUME_SETTLE_MS);
    }

    function resumeTick() {
      resumeTimer = 0;
      if (document.hidden) return;
      // Back on the chapter that was left: a button or redirect that reloads the last chapter (nextUrl() cannot
      // see that), or Back / refresh before the next page opened. Resuming here could loop forever.
      if (resumeFrom !== null && cleanPath(resumeFrom) === cleanPath(curPath())) return;
      setTarget(detectTarget(false));
      // Nothing to scroll: the chapter is still loading (or the old one is still on screen)
      const left = getScrollHeight() - getViewHeight() - getTop();
      if (left <= RESUME_MIN_TRAVEL && now() < resumeBy) resumeTimer = later(resumeTick, RESUME_POLL_MS);
      else play(true);
    }

    // The user took over (touch, toolbar, Play, Back): also forget a flag that is still waiting for its page
    function cancelResume() {
      resumeTimer = cancel(resumeTimer);
      if (!resumeWatch) return;
      resumeWatch = cancel(resumeWatch);
      dropResumeFlag();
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
    function play(byResume) {
      if (destroyed || playing) return;
      checkPath(); // Catch up on a navigation the history hooks could not see before measuring
      stopCountdown();
      cancelResume();
      resumed = byResume === true;
      travel = 0;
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
      // A resumed page that never scrolled (still loading, or too short) was not read: do not skip ahead
      const read = !resumed || travel >= RESUME_MIN_TRAVEL;
      pause();
      if (state.autoNext && read && isAtBottom() && findNext()) startCountdown();
      else showEndNotice();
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

      const blocked = touching || uiPointerId !== null || ts < cooldownUntil;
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
            travel += after - before;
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

    // The user left (another tab, or away from this page): never navigate or start scrolling behind their back.
    // The Auto-Resume flag stays: this also runs while Auto-Next leaves for the next page.
    function onLeave() {
      dropPress();
      stopCountdown();
      resumeTimer = cancel(resumeTimer);
      releaseWakeLock();
    }

    function onVisibility() {
      if (document.hidden) {
        onLeave();
        stopHold(true);
        stopCloseHold();
        stopScrub(true);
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
      onPagePress();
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
      cancelResume(); // The touch may have started before this page's toolbar opened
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
        if (playing) acquireWakeLock(); // Safari may refuse it on a resumed page until the first touch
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
      cancelResume();
      cooldownUntil = now() + TOUCH_COOLDOWN_MS;
    }

    // ================= EVENTS =================
    // Pointer handling of one floating part (toolbar, settings popover, countdown toast)
    function bindSurface(node) {
      const stopBubble = (e) => e.stopPropagation();

      on(node, 'pointerdown', onPointerDown);
      on(node, 'pointermove', onPointerMove);
      // onControlEnd runs first, so a finished hold blocks the Apple Pencil release step (onPressEnd)
      on(node, 'pointerup', onControlEnd);
      on(node, 'pointerup', onPressEnd);
      on(node, 'pointercancel', onControlEnd);
      on(node, 'pointercancel', onPressEnd);
      // touchmove is only blocked during an actual drag or scrub, so the pencil's micro-movements
      // don't cancel the tap and swallow the click (touch-action: none already prevents scrolling)
      on(node, 'touchmove', (e) => {
        if (((press && press.drag && press.moved) || (scrub && scrub.active)) && e.cancelable) e.preventDefault();
        e.stopPropagation();
      }, { passive: false });
      on(node, 'contextmenu', (e) => {
        e.preventDefault();
        e.stopPropagation();
      });
      ['pointerdown', 'pointerup', 'touchstart', 'touchend', 'touchcancel', 'mousedown', 'mouseup', 'click', 'dblclick'].forEach((type) => {
        on(node, type, stopBubble);
      });
    }

    function bindEvents() {
      on(host, DESTROY_EVENT, () => destroy());

      [wrap, pop, toast].forEach(bindSurface);
      on(wrap, 'lostpointercapture', onControlEnd);
      // A mouse is not captured on the close button: leaving it drops the long press (touch / pen are captured)
      on(wrap, 'pointerout', (e) => {
        if (closeHold && e.pointerId === closeHold.id && e.target === btnClose) stopCloseHold();
      });
      on(window, 'pointerup', onControlEnd, { capture: true, passive: true });
      on(window, 'pointercancel', onControlEnd, { capture: true, passive: true });

      on(window, 'pointerdown', (e) => {
        if (!isFromHost(e)) onPagePress();
      }, { capture: true, passive: true });
      on(window, 'touchstart', onTouchStart, { capture: true, passive: true });
      on(window, 'touchmove', onTouchMove, { capture: true, passive: true });
      on(window, 'touchend', onTouchEnd, { capture: true, passive: false });
      on(window, 'touchcancel', onTouchCancel, { capture: true, passive: true });
      on(window, 'wheel', onWheel, { capture: true, passive: true });

      on(document, 'visibilitychange', onVisibility);
      on(window, 'pagehide', onLeave);
      on(window, 'blur', dropPress);

      on(window, 'scroll', scheduleProgress, PASSIVE);
      on(window, 'resize', onResize);
      on(window, 'orientationchange', onOrientation);
      if (window.visualViewport) on(window.visualViewport, 'resize', onResize);

      on(window, 'popstate', onPopState); // No hashchange listener: a #hash change is never a navigation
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
      stopCountdown();
      cancelResume();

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

      uiPointerId = null;
      press = null;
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
