#!/usr/bin/env node
// End-to-end checks of the three distributed files in real Chromium (Playwright): Auto-Open with and without the
// userscript, on iPhone, iPad and desktop screen sizes, in both toolbar layouts.
//
// What the fake DOM of verify.mjs cannot show is checked here: real layout and animation (nothing off screen in any
// frame), real touch, mouse and pen input, real tabs opened by the Setup Guide link, a real `javascript:` bookmarklet,
// and real isolated JavaScript worlds, like the ones Safari may use for userscripts and Shortcuts, also when
// preventDefault() in one of them has no effect in the other.
//
// All pages are answered by this script. Nothing is loaded from the network, and any request that the toolbar makes
// by itself fails the run.
//
// Usage: npm run e2e   (once: npx playwright install chromium)

import { existsSync, readFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { ROOT, SOURCE_FILE, BOOKMARKLET_FILE, USERSCRIPT_FILE } from './build.mjs';

const STORAGE_KEY = 'mwAutoScroll.v1';
const PAGE_URL = 'https://reader.test/read/chapter-1';
const GUIDE_FILE = 'USERSCRIPT.md';
const GUIDE_URL = `https://github.com/nexxus61/safari-auto-scroll/blob/main/${GUIDE_FILE}`;
const PING_EVENT = 'safari-auto-scroll:ping';
const PONG_EVENT = 'safari-auto-scroll:pong';
const GUIDE_HEIGHT = 103;
const GUIDE_MS = 240; // How long the setup guide takes to fold or unfold
const EDGE = 8;
const BLUE = 'rgb(10, 132, 255)';

const read = (file) => readFileSync(join(ROOT, file), 'utf8');
const code = { [SOURCE_FILE]: read(SOURCE_FILE), [BOOKMARKLET_FILE]: read(BOOKMARKLET_FILE), [USERSCRIPT_FILE]: read(USERSCRIPT_FILE) };

const SCREENS = [
  { name: 'iPhone', width: 390, height: 844, mobile: true },
  { name: 'iPhone SE, Safari bars visible', width: 375, height: 553, mobile: true },
  { name: 'narrowest iPhone', width: 320, height: 568, mobile: true },
  { name: '500 px, the last compact width', width: 500, height: 800, mobile: true },
  { name: 'iPhone in landscape', width: 844, height: 342, mobile: true },
  { name: 'iPad', width: 820, height: 1180, mobile: true },
  { name: 'iPad in landscape', width: 1180, height: 820, mobile: true },
  { name: 'desktop', width: 1440, height: 900, mobile: false }
];
const LAYOUTS = ['horizontal', 'vertical'];

// Every check has a browser context of its own, so they run side by side, printed in order. They mostly wait for
// animations and timers, so two per CPU core is no strain.
const WORKERS = Math.max(2, Math.min(8, 2 * availableParallelism()));
const queue = []; // { title } or { name, fn }
let browser = null;

function check(name, fn) {
  queue.push({ name, fn });
}

function section(title) {
  queue.push({ title });
}

async function runAll() {
  let passes = 0;
  let failures = 0;
  let next = 0;
  let printed = 0;
  const report = () => {
    for (; printed < queue.length && (queue[printed].title || queue[printed].done); printed++) {
      const { title, name, error } = queue[printed];
      if (title) console.log(`\n${title}`);
      else if (error) console.log(`  \u2717 ${name}\n      ${error.message || error}`);
      else console.log(`  \u2713 ${name}`);
    }
  };
  await Promise.all(Array.from({ length: WORKERS }, async () => {
    while (next < queue.length) {
      const job = queue[next++];
      if (!job.title) {
        try {
          await job.fn();
          passes++;
        } catch (err) {
          job.error = err || new Error('unknown error');
          failures++;
        }
        job.done = true;
      }
      report();
    }
  }));
  return { passes, failures };
}

function assert(cond, message) {
  if (!cond) throw new Error(message);
}

function assertEqual(actual, expected, what) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  assert(a === e, `${what}: expected ${e}, got ${a}`);
}

// Keeps the toolbar's closed shadow root open, so that it can be inspected. Runs in each world before our code.
const OPEN_SHADOW = `(() => {
  const attach = Element.prototype.attachShadow;
  Element.prototype.attachShadow = function (init) { return attach.call(this, Object.assign({}, init, { mode: 'open' })); };
})()`;

// Cancelling the ping has no effect outside of the world this runs in, as if preventDefault() got lost on the way
const LOSE_CANCEL = `(() => {
  const cancel = Event.prototype.preventDefault;
  Event.prototype.preventDefault = function () { if (this.type !== '${PING_EVENT}') cancel.call(this); };
})()`;
// Asks like the toolbar does, and tells both answers apart: [the ping is cancelled, number of pongs]
const PROBE = `(() => {
  let pongs = 0;
  const hear = () => { pongs++; };
  const ping = new Event('${PING_EVENT}', { cancelable: true });
  document.addEventListener('${PONG_EVENT}', hear);
  document.dispatchEvent(ping);
  document.removeEventListener('${PONG_EVENT}', hear);
  return [ping.defaultPrevented, pongs];
})()`;

const READER_PAGE = `<!doctype html><html lang="en"><head><title>Chapter 1</title>
<meta name="viewport" content="width=device-width, initial-scale=1"></head>
<body style="margin:0;height:6000px;background:linear-gradient(#a55,#55a 50%,#5a5)"><p>Reader page</p></body></html>`;

// ---------------------------------------------------------------------------
// One tab on the reader page, with helpers to run our files and to read the toolbar
// ---------------------------------------------------------------------------

async function openPage(screen, stored) {
  const context = await browser.newContext({
    viewport: { width: screen.width, height: screen.height }, isMobile: screen.mobile, hasTouch: true, deviceScaleFactor: 1
  });
  const requests = [];
  await context.route('**/*', (route) => {
    const url = route.request().url();
    requests.push(url);
    if (url.startsWith('https://reader.test/')) return route.fulfill({ contentType: 'text/html', body: READER_PAGE });
    // The setup guide: answered like GitHub would, from the file in this repository, or not at all
    const file = /^https:\/\/github\.com\/nexxus61\/safari-auto-scroll\/blob\/main\/([\w.-]+)$/.exec(url);
    if (!file || !existsSync(join(ROOT, file[1]))) return route.fulfill({ status: 404, contentType: 'text/html', body: '<!doctype html><title>Not found</title>' });
    return route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<!doctype html><title>${file[1]}</title><plaintext>${read(file[1])}` });
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (err) => errors.push(String(err)));
  page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) errors.push(m.text()); });
  await page.addInitScript(OPEN_SHADOW);
  await page.goto(PAGE_URL);
  if (stored !== undefined) await page.evaluate(([k, v]) => localStorage.setItem(k, v), [STORAGE_KEY, JSON.stringify(stored)]);
  requests.length = 0;
  const cdp = await context.newCDPSession(page);

  // Runs one of our files. 'main': the page's own world; 'isolated': a new world of its own that shares only the DOM.
  // The bookmarklet runs as what it is: a javascript: URL. `before`: code to run first in that world.
  const contexts = [undefined]; // The page's own world, and the isolated ones created on this page
  const run = async (file, world = 'main', before = '') => {
    if (world === 'main') {
      if (before) await page.evaluate(before);
      if (file === BOOKMARKLET_FILE) {
        await page.evaluate((href) => {
          const a = document.createElement('a');
          a.href = href;
          a.click(); // Works without being in the document, so the page is not changed
        }, code[file]);
        await page.waitForFunction(() => document.querySelector('mw-autoscroll-host'));
      } else {
        await page.evaluate(code[file]);
      }
      return null;
    }
    const { frameTree } = await cdp.send('Page.getFrameTree');
    const { executionContextId: contextId } = await cdp.send('Page.createIsolatedWorld', { frameId: frameTree.frame.id, worldName: `world-${Math.random()}` });
    const evaluate = async (expression) => {
      const r = await cdp.send('Runtime.evaluate', { expression, contextId, returnByValue: true });
      assert(!r.exceptionDetails, `error in the isolated world: ${JSON.stringify(r.exceptionDetails)}`);
      return r.result.value;
    };
    contexts.push(contextId);
    await evaluate(OPEN_SHADOW);
    if (before) await evaluate(before);
    await evaluate(file === BOOKMARKLET_FILE ? code[file].slice('javascript:'.length) : code[file]);
    return evaluate;
  };

  // How many listeners for our two events are attached to document and window, in all worlds of the page together
  const signals = async () => {
    const types = [];
    for (const contextId of contexts) {
      for (const expression of ['document', 'window']) {
        const { result } = await cdp.send('Runtime.evaluate', { expression, contextId });
        const { listeners } = await cdp.send('DOMDebugger.getEventListeners', { objectId: result.objectId });
        types.push(...listeners.map((l) => `${expression} ${l.type}`));
      }
    }
    return types.filter((t) => t.includes('safari-auto-scroll:')).sort();
  };

  const ui = (sel) => page.locator(`mw-autoscroll-host ${sel}`);
  // Everything the checks need to know about the toolbar, in one go
  const look = () => page.evaluate(() => {
    const root = document.querySelector('mw-autoscroll-host').shadowRoot;
    const $ = (s) => root.querySelector(s);
    const box = (n) => { const r = n.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }; };
    const row = $('[aria-label="Auto-Open"]');
    const pop = $('.pop');
    const shown = (n) => n.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && n.getBoundingClientRect().height > 0;
    return {
      hint: row.querySelector('.opt-hint').innerText,
      checked: row.getAttribute('aria-checked'),
      expanded: row.getAttribute('aria-expanded'),
      switchColor: getComputedStyle(row.querySelector('.sw')).backgroundColor,
      switchOpacity: getComputedStyle(row.querySelector('.sw')).opacity,
      dot: getComputedStyle($('.more'), '::after').opacity,
      popOpen: getComputedStyle(pop).visibility === 'visible' && getComputedStyle(pop).opacity === '1',
      guideShown: shown($('.guide-link')) && shown($('.got')) && $('.guide').getBoundingClientRect().height > 0,
      guideHeight: $('.guide').getBoundingClientRect().height,
      presetsInPopover: shown($('.pop-speed')),
      vertical: $('.wrap').classList.contains('is-vertical'),
      cutOff: pop.scrollHeight - pop.clientHeight,
      pop: box(pop), bar: box($('.wrap')), more: box($('.more')), row: box(row), guide: box($('.guide')), link: box($('.guide-link')), got: box($('.got')), next: box($('[aria-label="Auto-Next"]')),
      label: $('.speed').innerText
    };
  });
  // Until the last tap has arrived (its click comes a moment later) and every transition of the toolbar is over
  const settle = async () => {
    await page.waitForTimeout(80);
    await page.waitForFunction(() => {
      const host = document.querySelector('mw-autoscroll-host');
      return !host || host.shadowRoot.getAnimations().length === 0;
    });
  };
  const saved = () => page.evaluate((k) => localStorage.getItem(k), STORAGE_KEY);

  // Records the popover's box, the guide's height and the time in every frame while `act` runs, until everything has settled
  const film = async (act) => {
    await page.evaluate(() => {
      const root = document.querySelector('mw-autoscroll-host').shadowRoot;
      window.__film = [];
      const shoot = () => {
        if (!window.__film) return;
        const r = root.querySelector('.pop').getBoundingClientRect();
        window.__film.push([r.left, r.top, r.right, r.bottom, root.querySelector('.guide').getBoundingClientRect().height, performance.now()]);
        requestAnimationFrame(shoot);
      };
      requestAnimationFrame(shoot);
    });
    await act();
    await settle();
    return page.evaluate(() => { const f = window.__film; window.__film = null; delete window.__film; return f; });
  };

  // A tap in the middle of `sel` (or of a box) by finger, mouse or Apple Pencil, as the browser reports them
  const tap = async (target, pointer = 'touch') => {
    const b = typeof target === 'string' ? await ui(target).boundingBox() : { x: target.left, y: target.top, width: target.width, height: target.height };
    const [x, y] = [b.x + b.width / 2, b.y + b.height / 2];
    if (pointer === 'touch') await page.touchscreen.tap(x, y);
    else {
      for (const type of ['mousePressed', 'mouseReleased']) {
        await cdp.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1, pointerType: pointer });
      }
    }
  };

  return { context, page, run, signals, ui, look, tap, film, settle, saved, requests, errors, close: () => context.close() };
}

const record = (more) => Object.assign({
  v: 2, speed: 1, profile: 'normal', x: null, y: null, collapsed: false, layout: 'horizontal', autoOpen: false, autoNext: false, hasCustomized: true
}, more);

// The two ways to start the toolbar without the userscript. Shortcuts may run its script in a world of its own.
const MANUAL = [
  { name: 'bookmarklet', file: BOOKMARKLET_FILE, world: 'main' },
  { name: 'Shortcut', file: SOURCE_FILE, world: 'isolated' }
];

const onScreen = (b, screen, margin = 0) => b.left >= margin && b.top >= margin && b.right <= screen.width - margin && b.bottom <= screen.height - margin;
// A point on the page that neither the popover nor the toolbar covers
function freeSpot(s, screen) {
  for (let y = 20; y < screen.height; y += 20) {
    for (const x of [15, screen.width - 15, screen.width / 2]) {
      if ([s.pop, s.bar].every((b) => x < b.left - 5 || x > b.right + 5 || y < b.top - 5 || y > b.bottom + 5)) return [x, y];
    }
  }
  throw new Error('no free spot on the page');
}
const boxText = (b) => [b.left, b.top, b.right, b.bottom].map((v) => Math.round(v * 10) / 10).join(',');

// ---------------------------------------------------------------------------
// Checks
// ---------------------------------------------------------------------------

async function main() {
  browser = await chromium.launch();
  console.log(`Chromium ${browser.version()}, ${WORKERS} checks at a time`);

  section('1. Without the userscript: "Requires Userscript" and the setup guide, on every screen and in both layouts');
  for (const screen of SCREENS) {
    for (const layout of LAYOUTS) {
      for (const how of MANUAL) {
        check(`${screen.name} (${screen.width}x${screen.height}), ${layout}, ${how.name}: locked row, guide unfolds / folds, resets, stays on screen`, async () => {
          const stored = record({ layout, autoOpen: true });
          const t = await openPage(screen, stored);
          const { page, look, tap, film, settle } = t;
          await t.run(how.file, how.world);
          await tap('.more');
          await settle();

          // The row: visible, off, muted, no dot although autoOpen is saved as on
          const start = await look();
          assertEqual([start.popOpen, start.hint, start.checked, start.expanded, start.switchOpacity, start.dot], [true, 'Requires Userscript', 'false', 'false', '0.45', '0'], '[popover, subtitle, aria-checked, aria-expanded, switch opacity, dot]');
          assert(start.switchColor !== BLUE, 'the switch is blue');
          assertEqual([start.guideShown, start.guideHeight], [false, 0], 'guide before the tap [shown, height]');
          assertEqual(start.presetsInPopover, screen.width <= 500, 'speed presets in the popover');
          assert(onScreen(start.pop, screen, EDGE), `popover off screen: ${boxText(start.pop)}`);
          if (screen.height > 500) assertEqual(start.vertical, layout === 'vertical', 'vertical');

          // Tap on the row: it unfolds step by step, and no frame of that leaves the screen
          const moves = async (act, from, to, what) => {
            const frames = await film(act);
            const heights = frames.map((f) => f[4]);
            const between = heights.filter((h) => h > 1 && h < GUIDE_HEIGHT - 1);
            // At least 3 steps on the way, or as many as a busy computer had time to draw. A jump has none at all.
            const slowest = Math.max(...frames.slice(1).map((f, i) => f[5] - frames[i][5]));
            const steps = Math.max(1, Math.min(3, Math.floor(GUIDE_MS / slowest)));
            assert(between.length >= steps, `${what}: not animated: ${heights.join(' ')} (slowest frame: ${Math.round(slowest)} ms)`);
            const sign = Math.sign(to - from);
            heights.forEach((h, i) => assert(i === 0 || (h - heights[i - 1]) * sign >= -0.01, `${what}: heights go back and forth: ${heights.join(' ')}`));
            for (const [left, top, right, bottom] of frames) {
              assert(onScreen({ left, top, right, bottom }, screen, EDGE - 1), `${what}: off screen on the way: ${boxText({ left, top, right, bottom })}`);
            }
            const s = await look();
            assertEqual([s.guideHeight, s.guideShown, s.expanded], [to, to > 0, String(to > 0)], `${what}: guide [height, shown, aria-expanded]`);
            assert(onScreen(s.pop, screen, EDGE), `${what}: popover off screen: ${boxText(s.pop)}`);
            assertEqual(s.cutOff, 0, `${what}: px cut off inside the popover`);
            return s;
          };
          const open = await moves(() => tap('[aria-label="Auto-Open"] .opt-name'), 0, GUIDE_HEIGHT, 'tap on the row');
          assertEqual([open.hint, open.checked, open.dot, open.label], ['Requires Userscript', 'false', '0', '1.0x'], '[subtitle, aria-checked, dot, speed label] with the guide open');
          assert(open.switchColor !== BLUE, 'the switch turned blue');
          assertEqual(open.presetsInPopover, screen.width <= 500, 'speed presets above the open guide');
          assert(open.guide.top >= open.row.bottom - 0.5 && open.guide.bottom <= open.next.top + 0.5, 'the card is not between Auto-Open and Auto-Next');
          for (const [name, b] of [['Setup Guide', open.link], ['Got it', open.got]]) {
            assert(b.height >= 40 && b.width >= 60, `${name}: only ${b.width}x${b.height} px`);
            assert(b.left >= open.guide.left && b.right <= open.guide.right && b.bottom <= open.guide.bottom, `${name} sticks out of the card`);
          }
          assertEqual(await t.ui('.guide-text').innerText(), 'Auto-Open needs the free Userscript to launch automatically on page load.', 'copy');

          // Second tap, this time on the switch; then "Got it"; then closing the popover
          const folded = await moves(() => tap('[aria-label="Auto-Open"] .sw'), GUIDE_HEIGHT, 0, 'second tap');
          assertEqual(boxText(folded.pop), boxText(start.pop), 'popover position after folding');
          await moves(() => tap('[aria-label="Auto-Open"] .sw'), 0, GUIDE_HEIGHT, 'tap on the switch');
          await moves(() => tap('.got'), GUIDE_HEIGHT, 0, '"Got it"');
          await moves(() => tap('[aria-label="Auto-Open"]'), 0, GUIDE_HEIGHT, 'tap after "Got it"');
          await page.touchscreen.tap(...freeSpot(open, screen));
          await settle();
          assertEqual([(await look()).popOpen, (await look()).guideHeight], [false, 0], 'after a tap on the page [popover, guide height]');
          await tap('.more');
          await settle();
          const again = await look();
          assertEqual([again.popOpen, again.guideShown, again.guideHeight, again.expanded], [true, false, 0, 'false'], 'next visit [popover, guide shown, guide height, aria-expanded]');

          assertEqual(JSON.parse(await t.saved()), stored, 'stored record');
          assertEqual([t.requests, t.errors, t.context.pages().length], [[], [], 1], '[requests, errors, tabs]');
          assertEqual(await t.signals(), [], 'ping / pong listeners left behind');
          await t.close();
        });
      }
    }
  }

  section('2. Without the userscript: wherever the toolbar is, the unfolded popover stays on screen');
  for (const screen of SCREENS) {
    for (const layout of LAYOUTS) {
      check(`${screen.name} (${screen.width}x${screen.height}), ${layout}: 15 toolbar positions, then rotating the device`, async () => {
        const t = await openPage(screen);
        for (const fx of [0, 0.5, 1]) {
          for (const fy of [0, 0.25, 0.5, 0.75, 1]) {
            await t.page.evaluate(([k, v]) => localStorage.setItem(k, v), [STORAGE_KEY, JSON.stringify(record({ layout, x: Math.round(fx * screen.width), y: Math.round(fy * screen.height) }))]);
            await t.run(BOOKMARKLET_FILE);
            await t.tap('.more');
            await t.settle();
            const frames = await t.film(() => t.tap('[aria-label="Auto-Open"]'));
            const s = await t.look();
            const what = `toolbar at ${boxText(s.bar)}`;
            for (const [left, top, right, bottom] of frames) assert(onScreen({ left, top, right, bottom }, screen, EDGE - 1), `${what}: off screen on the way: ${boxText({ left, top, right, bottom })}`);
            assertEqual([s.guideHeight, s.cutOff], [GUIDE_HEIGHT, 0], `${what}: [guide height, px cut off]`);
            assert(onScreen(s.pop, screen, EDGE), `${what}: popover off screen: ${boxText(s.pop)}`);
            assert(onScreen(s.link, screen, EDGE) && onScreen(s.got, screen, EDGE), `${what}: the guide's controls are off screen`);
            await t.page.evaluate(() => document.querySelector('mw-autoscroll-host').dispatchEvent(new CustomEvent('mwautoscroll:destroy')));
          }
        }
        // Rotated while the guide is open
        await t.run(BOOKMARKLET_FILE);
        await t.tap('.more');
        await t.settle();
        await t.tap('[aria-label="Auto-Open"]');
        const turned = { width: screen.height, height: screen.width };
        if (turned.height >= 310) {
          await t.page.setViewportSize(turned);
          await t.page.waitForTimeout(600);
          const s = await t.look();
          assert(s.guideShown && onScreen(s.pop, turned, EDGE), `rotated: ${boxText(s.pop)}`);
        }
        assertEqual([t.requests, t.errors], [[], []], '[requests, errors]');
        await t.close();
      });
    }
  }

  section('3. Setup Guide: a real link to USERSCRIPT.md, opened once by every kind of tap');
  for (const screen of [SCREENS[0], SCREENS[5]]) {
    for (const how of MANUAL) {
      check(`${screen.name}, ${how.name}: <a> to ${GUIDE_FILE}, which exists, with target="_blank" and rel="noopener noreferrer"`, async () => {
        const t = await openPage(screen, record());
        await t.run(how.file, how.world);
        await t.tap('.more');
        await t.settle();
        await t.tap('[aria-label="Auto-Open"]');
        await t.settle();
        const link = await t.ui('.guide-link').evaluate((n) => ({ tag: n.tagName, type: n instanceof HTMLAnchorElement, href: n.getAttribute('href'), resolved: n.href, target: n.target, rel: n.rel, text: n.innerText.replace('\ufe0e', '') }));
        assertEqual(link, { tag: 'A', type: true, href: GUIDE_URL, resolved: GUIDE_URL, target: '_blank', rel: 'noopener noreferrer', text: 'Setup Guide \u2197' }, 'link');
        assert(existsSync(join(ROOT, GUIDE_FILE)), `${GUIDE_FILE} does not exist`);
        await t.close();
      });
      for (const pointer of ['touch', 'mouse', 'pen']) {
        check(`${screen.name}, ${how.name}, ${pointer}: one tap opens one tab with the guide and leaves everything else alone; "Got it" folds the card`, async () => {
          const t = await openPage(screen, record());
          await t.run(how.file, how.world);
          await t.tap('.more', pointer);
          await t.settle();
          await t.tap('[aria-label="Auto-Open"]', pointer);
          await t.page.waitForTimeout(800);
          assertEqual([t.requests, t.context.pages().length], [[], 1], 'before the tap on the link [requests, tabs]');
          const [tab] = await Promise.all([t.context.waitForEvent('page', { timeout: 5000 }), t.tap('.guide-link', pointer)]);
          await tab.waitForLoadState();
          await t.page.waitForTimeout(1300); // Longer than any made-up or late click
          assertEqual([t.context.pages().length, tab.url(), await tab.evaluate(() => [window.opener, document.referrer])], [2, GUIDE_URL, [null, '']], '[tabs, URL, [opener, referrer]]');
          assertEqual(t.requests, [GUIDE_URL], 'requests');
          // The page starts with the guide: nothing to scroll to
          const shown = await tab.evaluate(() => [document.title, scrollY, document.querySelector('plaintext').textContent]);
          assertEqual([shown[0], shown[1], shown[2] === read(GUIDE_FILE)], [GUIDE_FILE, 0, true], '[title, scroll position, shows the guide]');
          await tab.close();
          const s = await t.look();
          assertEqual([t.page.url(), s.popOpen, s.guideShown], [PAGE_URL, true, true], 'the reader page [URL, popover, guide]');
          await t.tap('.got', pointer);
          await t.settle();
          assertEqual([(await t.look()).guideHeight, (await t.look()).popOpen, JSON.parse(await t.saved())], [0, true, record()], '"Got it" [guide height, popover, stored record]');
          assertEqual(t.errors, [], 'errors');
          await t.close();
        });
      }
      check(`${screen.name}, ${how.name}, pen: a tap whose click the browser loses still opens the guide, once`, async () => {
        const t = await openPage(screen, record());
        await t.run(how.file, how.world);
        await t.tap('.more', 'pen');
        await t.settle();
        await t.tap('[aria-label="Auto-Open"]', 'pen');
        await t.page.waitForTimeout(800);
        await t.page.evaluate(() => window.addEventListener('click', (e) => { // Only the browser's own clicks get lost
          if (e.isTrusted) { e.preventDefault(); e.stopImmediatePropagation(); }
        }, true));
        const [tab] = await Promise.all([t.context.waitForEvent('page', { timeout: 5000 }), t.tap('.guide-link', 'pen')]);
        await tab.waitForLoadState();
        await t.page.waitForTimeout(1300);
        assertEqual([t.context.pages().length, tab.url()], [2, GUIDE_URL], '[tabs, URL]');
        await t.close();
      });
    }
  }

  section('4. Without the userscript: Auto-Next, the dot and double-tap play / pause work as before');
  for (const screen of [SCREENS[0], SCREENS[5]]) {
    for (const layout of LAYOUTS) {
      check(`${screen.name}, ${layout}: Auto-Next switches on (blue, saved, dot) and off; the saved autoOpen stays`, async () => {
        const t = await openPage(screen, record({ layout, autoOpen: true }));
        await t.run(BOOKMARKLET_FILE);
        await t.tap('.more');
        await t.settle();
        for (const on of [true, false]) {
          await t.tap('[aria-label="Auto-Next"]');
          await t.settle();
          const sw = await t.ui('[aria-label="Auto-Next"]').evaluate((n) => [n.getAttribute('aria-checked'), getComputedStyle(n.querySelector('.sw')).backgroundColor, getComputedStyle(n.querySelector('.sw')).opacity]);
          assertEqual([sw[0], sw[1] === BLUE, sw[2], (await t.look()).dot], [String(on), on, '1', on ? '1' : '0'], `${on ? 'on' : 'off'}: [aria-checked, blue, opacity, dot]`);
          const s = JSON.parse(await t.saved());
          assertEqual([s.autoNext, s.autoOpen], [on, true], `${on ? 'on' : 'off'}: saved [autoNext, autoOpen]`);
        }
        await t.close();
      });
    }
    check(`${screen.name}: a double tap on the guide does not play; one on the page does`, async () => {
      const t = await openPage(screen, record());
      await t.run(BOOKMARKLET_FILE);
      const playing = () => t.ui('.wrap').evaluate((n) => n.classList.contains('is-playing'));
      await t.tap('.more');
      await t.settle();
      await t.tap('[aria-label="Auto-Open"]');
      await t.settle();
      for (let i = 0; i < 2; i++) await t.tap('.guide-text');
      assertEqual([await playing(), (await t.look()).guideShown], [false, true], 'double tap on the card [playing, guide]');
      for (let i = 0; i < 2; i++) await t.page.touchscreen.tap(20, 200);
      assertEqual(await playing(), true, 'double tap on the page');
      await t.close();
    });
  }

  section('5. With the userscript: Auto-Open works as before');
  for (const screen of [SCREENS[0], SCREENS[5]]) {
    for (const layout of LAYOUTS) {
      for (const [name, userscriptWorld, how, lost] of [
        ['bookmarklet, userscript in the same world', 'main', MANUAL[0]],
        ['bookmarklet, userscript isolated', 'isolated', MANUAL[0]],
        ['Shortcut isolated, userscript in the page', 'main', MANUAL[1]],
        ['Shortcut and userscript isolated from each other', 'isolated', MANUAL[1]],
        ['bookmarklet, userscript isolated, preventDefault() lost', 'isolated', MANUAL[0], LOSE_CANCEL],
        ['Shortcut isolated, userscript in the page, preventDefault() lost', 'main', MANUAL[1], LOSE_CANCEL],
        ['Shortcut and userscript isolated from each other, preventDefault() lost', 'isolated', MANUAL[1], LOSE_CANCEL]
      ]) {
        check(`${screen.name}, ${layout}, ${name}: found; the switch turns blue, is saved, lights the dot, and the site opens by itself after a reload`, async () => {
          const t = await openPage(screen, record({ layout }));
          const inUserscript = await t.run(USERSCRIPT_FILE, userscriptWorld, lost);
          assertEqual(await t.page.evaluate(() => !!document.querySelector('mw-autoscroll-host')), false, 'toolbar opened in standby');
          const inToolbar = await t.run(how.file, how.world);
          // The worlds really are separate: a variable of one does not exist in the other
          const evaluators = [inUserscript, inToolbar, (x) => t.page.evaluate(x)].filter(Boolean);
          await evaluators[0]('window.__probe = 1; 0');
          for (const other of evaluators.slice(1)) assertEqual(await other('typeof window.__probe'), 'undefined', 'a variable of the other world');
          // What the toolbar's world gets back: always one pong, and the cancelled ping unless that gets lost
          assertEqual(await (inToolbar || ((x) => t.page.evaluate(x)))(PROBE), [!lost, 1], "in the toolbar's world [ping cancelled, pongs]");
          assertEqual(await t.signals(), [`document ${PING_EVENT}`], "ping / pong listeners (the userscript's own only)");

          await t.tap('.more');
          await t.settle();
          const off = await t.look();
          assertEqual([off.hint, off.checked, off.expanded, off.switchOpacity, off.dot], ['Open on every visit', 'false', null, '1', '0'], 'off [subtitle, aria-checked, aria-expanded, switch opacity, dot]');
          await t.tap('[aria-label="Auto-Open"]');
          await t.settle();
          const on = await t.look();
          assertEqual([on.checked, on.switchColor, on.dot, on.label, on.guideHeight], ['true', BLUE, '1', 'Auto On', 0], 'on [aria-checked, switch color, dot, label, guide height]');
          const { x, y } = JSON.parse(await t.saved()); // A customized site also saves where the toolbar is
          assertEqual([JSON.parse(await t.saved()), x > 0 && y > 0], [record({ layout, autoOpen: true, x, y }), true], '[stored record, position]');

          // The next visit: the userscript opens its own toolbar, with the same switch
          assertEqual(await t.signals(), [`document ${PING_EVENT}`], 'ping / pong listeners after using the popover');
          await t.page.reload();
          await t.run(USERSCRIPT_FILE, userscriptWorld, lost);
          await t.tap('.more');
          await t.settle();
          const auto = await t.look();
          assertEqual([auto.hint, auto.checked, auto.switchColor, auto.dot], ['Open on every visit', 'true', BLUE, '1'], 'auto-opened [subtitle, aria-checked, switch color, dot]');
          await t.tap('[aria-label="Auto-Open"]');
          await t.settle();
          const last = await t.look();
          assertEqual([last.checked, last.dot, last.guideHeight, JSON.parse(await t.saved()).autoOpen], ['false', '0', 0, false], 'switched off [aria-checked, dot, guide height, saved autoOpen]');
          assertEqual(t.errors, [], 'errors');
          await t.close();
        });
      }
    }
  }

  for (const how of MANUAL) {
    for (const lost of ['', LOSE_CANCEL]) {
      check(`${how.name}: a userscript that loads after the toolbar${lost ? ', preventDefault() lost,' : ''} is found the next time the popover opens`, async () => {
        const t = await openPage(SCREENS[5], record({ autoOpen: true }));
        await t.run(how.file, how.world);
        for (const [hint, checked, dot, listeners] of [['Requires Userscript', 'false', '0', []], ['Open on every visit', 'true', '1', [`document ${PING_EVENT}`]]]) {
          await t.tap('.more');
          await t.settle();
          const s = await t.look();
          assertEqual([s.popOpen, s.hint, s.checked, s.dot, await t.signals()], [true, hint, checked, dot, listeners], '[popover, subtitle, aria-checked, dot, ping / pong listeners]');
          await t.page.waitForTimeout(400);
          await t.tap('.more');
          await t.settle();
          assertEqual((await t.look()).popOpen, false, 'popover after the second tap');
          await t.page.waitForTimeout(400);
          if (!listeners.length) await t.run(USERSCRIPT_FILE, 'isolated', lost);
        }
        assertEqual(t.errors, [], 'errors');
        await t.close();
      });
    }
  }

  section('6. The userscript in standby leaves the page untouched, also when it is asked');
  for (const world of ['main', 'isolated']) {
    check(`${world} world: no DOM mutations, no styles, no storage, no globals, no requests`, async () => {
      for (const stored of [undefined, record()]) {
        const t = await openPage(SCREENS[0], stored);
        const snapshot = () => t.page.evaluate(() => JSON.stringify({
          html: document.documentElement.outerHTML,
          sheets: [document.styleSheets.length, document.adoptedStyleSheets.length],
          styles: [document.documentElement, document.body].map((n) => Array.from(getComputedStyle(n)).map((p) => getComputedStyle(n).getPropertyValue(p)).join('|')),
          storage: [JSON.stringify(localStorage), JSON.stringify(sessionStorage)],
          globals: Object.getOwnPropertyNames(window).sort(),
          history: [Object.hasOwn(history, 'pushState'), Object.hasOwn(history, 'replaceState'), history.length]
        }));
        await t.page.evaluate(() => {
          const seen = [];
          const watch = new MutationObserver((list) => seen.push(...list.map((m) => m.type)));
          watch.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
          window.__mutations = () => seen.concat(watch.takeRecords().map((m) => m.type));
        });
        const before = await snapshot();
        const inside = await t.run(USERSCRIPT_FILE, world);
        for (const ask of [(x) => t.page.evaluate(x), inside].filter(Boolean)) {
          for (let i = 0; i < 3; i++) assertEqual(await ask(PROBE), [true, 1], 'answer [ping cancelled, pongs]');
        }
        assertEqual(await t.signals(), [`document ${PING_EVENT}`], 'ping / pong listeners');
        await t.page.touchscreen.tap(100, 300);
        await t.page.mouse.wheel(0, 200);
        await t.page.waitForTimeout(500);
        assertEqual(await t.page.evaluate(() => window.__mutations()), [], 'mutations');
        assert(await snapshot() === before, 'the page, its styles, storage or globals changed');
        assertEqual([t.requests, t.errors], [[], []], '[requests, errors]');
        await t.close();
      }
    });
  }

  const { passes, failures } = await runAll();
  await browser.close();
  console.log(`\n${failures ? 'FAILED' : 'OK'}: ${passes} passed, ${failures} failed`);
  process.exit(failures ? 1 : 0);
}

main().catch(async (err) => {
  console.error(`e2e crashed: ${(err && err.stack) || err}`);
  if (browser) await browser.close().catch(() => {});
  process.exit(1);
});
