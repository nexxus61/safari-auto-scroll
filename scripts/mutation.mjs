#!/usr/bin/env node
// Mutation tests for Auto-Open without the userscript: do the checks in verify.mjs notice when that code breaks?
//
// Each mutation below is one small, realistic mistake. It is made in a temporary copy of the repository, the copy is
// built, and the related sections of verify.mjs run there. At least one check must fail; a mutation that nobody
// notices ("survived") fails this run. The working tree is never changed.
//
// Usage: npm run mutation

import { spawn } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { join } from 'node:path';
import { ROOT, SOURCE_FILE } from './build.mjs';

const BUILD = 'scripts/build.mjs';
const FILES = [SOURCE_FILE, 'scripts', 'package.json', 'package-lock.json', 'README.md', 'USERSCRIPT.md', 'PRIVACY.md', 'TERMS.md', 'CHANGELOG.md', 'LICENSE'];
const SECTIONS = '3,7,18'; // The userscript's guards and presence signal; Auto-Open without the userscript
const WORKERS = Math.max(2, Math.min(8, availableParallelism()));

const PONG = `      document.dispatchEvent(new Event(\${JSON.stringify(pongEvent)}));
`;
const SIGNAL = `  try {
    document.addEventListener(\${JSON.stringify(pingEvent)}, (e) => {
      e.preventDefault();
${PONG}    });
  } catch (_) {}
`;
// Around the ping in hasUserscriptSupport()
const LISTEN = `        document.addEventListener(PONG_EVENT, onPong, { once: true });
`;
const CLEAN_UP = `        } finally {
          document.removeEventListener(PONG_EVENT, onPong);
        }
`;

// [what goes wrong, file, code, broken code]. The code must occur exactly once in the file.
const MUTATIONS = [
  // ---- Presence check ----
  ['the toolbar never asks for the userscript', SOURCE_FILE, '          document.dispatchEvent(ping);\n', ''],
  ['the toolbar asks on window', SOURCE_FILE, 'document.dispatchEvent(ping);', 'window.dispatchEvent(ping);'],
  ['the toolbar asks only once', SOURCE_FILE, 'if (userscriptFound) return true;', 'if (userscriptFound !== false) return userscriptFound === true;\n      userscriptFound = null;'],
  ['the toolbar asks again although it knows', SOURCE_FILE, '      if (userscriptFound) return true;\n', ''],
  ['everything counts as yes', SOURCE_FILE, 'if (ping.defaultPrevented) userscriptFound = true;', 'userscriptFound = true;'],
  ['the cancelled ping is read the wrong way round', SOURCE_FILE, 'if (ping.defaultPrevented)', 'if (!ping.defaultPrevented)'],
  ['the cancelled ping is ignored', SOURCE_FILE, '          if (ping.defaultPrevented) userscriptFound = true;\n', ''],
  ['the cancelled ping overrules the pong', SOURCE_FILE, 'if (ping.defaultPrevented) userscriptFound = true;', 'userscriptFound = ping.defaultPrevented;'],
  ['the return value of dispatchEvent is trusted', SOURCE_FILE, 'document.dispatchEvent(ping);\n          if (ping.defaultPrevented)', 'if (!document.dispatchEvent(ping))'],
  ['the ping cannot be cancelled', SOURCE_FILE, '{ cancelable: true }', '{}'],
  ['the pong is ignored', SOURCE_FILE, 'const onPong = () => { userscriptFound = true; };', 'const onPong = () => {};'],
  ['the toolbar does not listen for the pong', SOURCE_FILE, LISTEN, ''],
  ['the toolbar listens for the pong on window', SOURCE_FILE, LISTEN, LISTEN.replace('document', 'window')],
  ['the pong listener stays when there is no answer', SOURCE_FILE, CLEAN_UP, '        } finally {}\n'],
  ['the pong listener stays when dispatchEvent throws', SOURCE_FILE, CLEAN_UP, '          document.removeEventListener(PONG_EVENT, onPong);\n        } finally {}\n'],
  ['the pong listener is not one-shot', SOURCE_FILE, ', { once: true });\n        try {', ');\n        try {'],
  ['the build flag is ignored', SOURCE_FILE, 'let userscriptFound = IS_USERSCRIPT;', 'let userscriptFound = false;'],
  ['a blocked event breaks the toolbar', SOURCE_FILE, `${CLEAN_UP}      } catch (_) {}`, `${CLEAN_UP}      } finally {}`],
  ['the flag stays false in the userscript', BUILD, "'$1const IS_USERSCRIPT = true;'", "'$1const IS_USERSCRIPT = false;'"],
  ['no presence signal', BUILD, SIGNAL, ''],
  ['no pong', BUILD, PONG, ''],
  ['the pong comes too late', BUILD, PONG, `      setTimeout(() => {\n${PONG}      }, 0);\n`],
  ['the pong goes to window', BUILD, PONG, PONG.replace('document', 'window')],
  ['the userscript does not cancel the ping', BUILD, '      e.preventDefault();\n', ''],
  ['a passive signal, which cannot cancel', BUILD, `${PONG}    });`, `${PONG}    }, { passive: true });`],
  ['the userscript answers only once', BUILD, `${PONG}    });`, `${PONG}    }, { once: true });`],
  ['the userscript listens on window', BUILD, 'document.addEventListener(${JSON', 'window.addEventListener(${JSON'],
  ['the signal comes after the standby exit', BUILD, '  if (!autoOpen) return;\n', `  if (!autoOpen) return;\n${SIGNAL}`, SIGNAL],
  ['the signal is a global variable as well', BUILD, SIGNAL, `${SIGNAL}  window.__autoScrollUserscript__ = true;\n`],
  ['standby leaves an attribute on <html>', BUILD, SIGNAL, `${SIGNAL}  document.documentElement.setAttribute('data-auto-scroll', '');\n`],
  ['standby writes to localStorage', BUILD, SIGNAL, `${SIGNAL}  try { window.localStorage.setItem('mwAutoScroll.userscript', '1'); } catch (_) {}\n`],

  // ---- The locked row and the dot ----
  ['the switch shows the saved value', SOURCE_FILE, 'setSwitch(optOpen, autoOpen);', 'setSwitch(optOpen, state.autoOpen);'],
  ['the subtitle never changes', SOURCE_FILE, "ready ? 'Open on every visit' : 'Requires Userscript'", "'Open on every visit'"],
  ['the subtitle is swapped', SOURCE_FILE, "ready ? 'Open on every visit' : 'Requires Userscript'", "ready ? 'Requires Userscript' : 'Open on every visit'"],
  ['the tooltip never changes', SOURCE_FILE, "optOpen.setAttribute('title', hint);", ''],
  ['the switch is not muted', SOURCE_FILE, "optOpen.classList.toggle('locked', !ready);", ''],
  ['the switch is always muted', SOURCE_FILE, "optOpen.classList.toggle('locked', !ready);", "optOpen.classList.toggle('locked', true);"],
  ['the dot ignores the missing userscript', SOURCE_FILE, "btnMore.classList.toggle('on', autoOpen || state.autoNext);", "btnMore.classList.toggle('on', state.autoOpen || state.autoNext);"],
  ['the dot ignores Auto-Next', SOURCE_FILE, "btnMore.classList.toggle('on', autoOpen || state.autoNext);", "btnMore.classList.toggle('on', autoOpen);"],
  ['the saved autoOpen is dropped in memory', SOURCE_FILE, 'const autoOpen = ready && state.autoOpen;', 'if (!ready) state.autoOpen = false;\n      const autoOpen = state.autoOpen;'],
  ['aria-expanded is missing', SOURCE_FILE, "else optOpen.setAttribute('aria-expanded', guideOpen ? 'true' : 'false');", ''],
  ['aria-expanded stays when the userscript is there', SOURCE_FILE, "if (ready) optOpen.removeAttribute('aria-expanded');\n      else optOpen", 'optOpen'],
  ['the Close button still offers to turn Auto-Open off', SOURCE_FILE, "ready ? 'Close (hold to turn off auto-open)' : 'Close'", "'Close (hold to turn off auto-open)'"],

  // ---- Taps ----
  ['a tap on the locked row also switches Auto-Open', SOURCE_FILE, 'setGuide(!guideOpen);\n        return;', 'setGuide(!guideOpen);'],
  ['a tap on the locked row only ever unfolds', SOURCE_FILE, 'setGuide(!guideOpen);', 'setGuide(true);'],
  ['the guide opens although the userscript is there', SOURCE_FILE, 'if (!hasUserscriptSupport()) {\n        setGuide', 'if (true) {\n        setGuide'],
  ['a late userscript: the tap flips the saved value', SOURCE_FILE, "const turnOn = !optOpen.classList.contains('on');", 'const turnOn = !state.autoOpen;'],
  ['a late userscript: the guide stays open', SOURCE_FILE, 'setGuide(false);\n      setAutoOpen(turnOn);', 'setAutoOpen(turnOn);'],
  ['a late userscript: the popover does not look again', SOURCE_FILE, 'if (open) updateSwitches();', ''],
  ['the guide stays open when the popover closes', SOURCE_FILE, 'setGuide(false); // Folded again on the next visit', ''],
  ['"Got it" does nothing', SOURCE_FILE, 'bindAction(btnGot, () => setGuide(false));', 'bindAction(btnGot, () => {});'],
  ['"Got it" closes the whole popover', SOURCE_FILE, 'bindAction(btnGot, () => setGuide(false));', 'bindAction(btnGot, () => setPopover(false));'],
  ['a long press on close overwrites the saved value', SOURCE_FILE, 'if (hasUserscriptSupport()) setAutoOpen(false);', 'setAutoOpen(false);'],
  ['Auto-Next is locked as well', SOURCE_FILE, '() => setAutoNext(!state.autoNext)', '() => { if (hasUserscriptSupport()) setAutoNext(!state.autoNext); }'],

  // ---- The link ----
  ['the link leads to the README', SOURCE_FILE, '/blob/main/USERSCRIPT.md', ''],
  ['the link leads to a file that does not exist', SOURCE_FILE, '/blob/main/USERSCRIPT.md', '/blob/main/USERSCRIPTS.md'],
  ['the link leads to an anchor again', SOURCE_FILE, "/blob/main/USERSCRIPT.md'", "/blob/main/USERSCRIPT.md' + String.fromCharCode(35) + 'install'"],
  ['the guide loses a setup step', 'USERSCRIPT.md', '4. **Install it.**', '**Install it.**'],
  ['the guide links another script', 'USERSCRIPT.md', '   https://raw.githubusercontent.com/nexxus61/safari-auto-scroll/main/auto-scroll.user.js\n', '   https://raw.githubusercontent.com/nexxus61/safari-auto-scroll/main/auto-scroll.js\n'],
  ['the guide links a missing README heading', 'USERSCRIPT.md', './README.md#troubleshooting', './README.md#help'],
  ['"Option 3" in the README no longer points to the guide', 'README.md', '[**Userscript Setup Guide**](./USERSCRIPT.md)', '**Userscript Setup Guide**'],
  ['the link opens in this tab', SOURCE_FILE, "target: '_blank'", "target: '_self'"],
  ['the link passes the opener', SOURCE_FILE, "rel: 'noopener noreferrer'", "rel: 'noreferrer'"],
  ['a press on the link is not recognized', SOURCE_FILE, "t.closest('button, a')", "t.closest('button')"],
  ['a lost pencil click is not made up for', SOURCE_FILE, '          a.click();\n', ''],
  ['the made-up click comes although Safari sent one', SOURCE_FILE, '        wait = cancel(wait);\n      });\n    }', '      });\n    }'],
  ['every pencil tap makes up its own click', SOURCE_FILE, '        cancel(wait);\n        wait = later', '        wait = later'],
  ["the pencil's own click is swallowed", SOURCE_FILE, '        penFiredBtn = null; // The click that follows is the one that opens the link\n', ''],
  ['another pencil tap swallows the made-up click', SOURCE_FILE, '          penFiredBtn = null;\n          a.click();', '          a.click();'],
  ['a click after the made-up one opens a second tab', SOURCE_FILE, '          penFiredBtn = a; // Too late now: it must not open the link again\n', ''],
  ['the late click of another tap opens the link', SOURCE_FILE, '          e.preventDefault();\n          return;\n        }\n        wait', '          return;\n        }\n        wait'],

  // ---- Placement and animation ----
  ['the popover does not move when the guide unfolds', SOURCE_FILE, 'if (popOpen) placePopover(true);', ''],
  ['the popover jumps', SOURCE_FILE, 'if (popOpen) placePopover(true);', 'if (popOpen) placePopover();'],
  ['the popover always slides', SOURCE_FILE, "pop.classList.toggle('sliding', slide === true);", "pop.classList.toggle('sliding', true);"],
  ['the popover is placed for its size at the start', SOURCE_FILE, 's.h + pop.scrollHeight - pop.clientHeight + folding', 's.h + pop.scrollHeight - pop.clientHeight'],
  ['what is cut off is forgotten', SOURCE_FILE, 's.h + pop.scrollHeight - pop.clientHeight + folding', 's.h + folding'],
  ['a guide that is halfway counts twice', SOURCE_FILE, ' - guide.getBoundingClientRect().height;', ';'],
  ['a folded guide keeps a height', SOURCE_FILE, 'display: grid; grid-template-rows: 0fr; visibility: hidden;', 'display: grid; grid-template-rows: 0fr; visibility: hidden; padding: 4px 0;'],
  ['a folded guide can be tapped', SOURCE_FILE, 'display: grid; grid-template-rows: 0fr; visibility: hidden;', 'display: grid; grid-template-rows: 0fr;'],
  ['the guide shows inside a hidden popover', SOURCE_FILE, '.guide.on { grid-template-rows: 1fr; visibility: inherit; }', '.guide.on { grid-template-rows: 1fr; visibility: visible; }'],
  ['a closing popover vanishes at once', SOURCE_FILE, '.pop.on.sliding {', '.pop.sliding {']
];

function run(cwd, args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, { cwd });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    child.on('close', (status) => resolve({ status, out }));
  });
}

function copyRepo(parent, name) {
  const dir = join(parent, name);
  for (const file of FILES) cpSync(join(ROOT, file), join(dir, file), { recursive: true });
  symlinkSync(join(ROOT, 'node_modules'), join(dir, 'node_modules'), 'dir');
  return dir;
}

// Builds and checks one copy. Returns the first failing check, or null when everything passes.
async function firstFailure(dir) {
  const built = await run(dir, [BUILD]);
  if (built.status !== 0) return `build: ${built.out.trim().split('\n')[0]}`;
  const verified = await run(dir, ['scripts/verify.mjs', `--sections=${SECTIONS}`]);
  if (verified.status === 0) return null;
  const failed = /\u2717 (.+)/.exec(verified.out);
  if (!failed) throw new Error(`verify.mjs crashed:\n${verified.out}`);
  return failed[1];
}

async function main() {
  const parent = mkdtempSync(join(tmpdir(), 'auto-scroll-mutation-'));
  let survived = 0;
  try {
    const clean = await firstFailure(copyRepo(parent, 'clean'));
    if (clean) throw new Error(`the unchanged code already fails: ${clean}`);

    const results = [];
    let next = 0;
    await Promise.all(Array.from({ length: WORKERS }, async () => {
      while (next < MUTATIONS.length) {
        const i = next++;
        const [what, file, from, to, remove] = MUTATIONS[i];
        const dir = copyRepo(parent, String(i));
        let text = readFileSync(join(dir, file), 'utf8');
        if (remove) text = text.replace(remove, () => ''); // Moves code: `remove` is where it was before
        const count = text.split(from).length - 1;
        if (count !== 1) throw new Error(`"${what}": expected its code once in ${file}, found it ${count} times. Update scripts/mutation.mjs.`);
        writeFileSync(join(dir, file), text.replace(from, () => to));
        results[i] = await firstFailure(dir);
        rmSync(dir, { recursive: true, force: true });
      }
    }));
    results.forEach((failure, i) => {
      if (!failure) survived++;
      console.log(failure ? `  \u2713 ${MUTATIONS[i][0]}\n      noticed by: ${failure}` : `  \u2717 ${MUTATIONS[i][0]}\n      SURVIVED: no check noticed it`);
    });
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
  console.log(`\n${survived ? 'FAILED' : 'OK'}: ${MUTATIONS.length - survived} of ${MUTATIONS.length} mutations noticed, ${survived} survived`);
  process.exit(survived ? 1 : 0);
}

main().catch((err) => {
  console.error(`mutation tests crashed: ${(err && err.stack) || err}`);
  process.exit(1);
});
