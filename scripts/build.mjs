#!/usr/bin/env node
// Single-source build for Auto-Scroll for Safari.
//
// auto-scroll.js is the only hand-edited file. This script generates:
//   - bookmarklet.js       one-line `javascript:void(...);` bookmarklet for Safari's Favorites Bar
//   - auto-scroll.user.js  userscript (Userscripts / Stay) that auto-opens only on whitelisted sites
//
// Usage: npm run build

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { minify } from 'terser';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const SOURCE_FILE = 'auto-scroll.js';
export const BOOKMARKLET_FILE = 'bookmarklet.js';
export const USERSCRIPT_FILE = 'auto-scroll.user.js';

const LAUNCH_LINE = /^([ \t]*)const LAUNCH_MODE = 'manual';[ \t]*$/gm;
const FLAG_LINE = /^([ \t]*)const IS_USERSCRIPT = false;[ \t]*$/gm;
const COMPLETION_LINE = /^([ \t]*)if \(LAUNCH_MODE === 'manual' && typeof completion === 'function'\) completion\(\);[ \t]*$/gm;
const CSS_BLOCK = /const CSS = `([^`]*)`;/g;

// Raw GitHub URL of the generated userscript on `main`: userscript managers (Userscripts, Stay)
// read @updateURL / @downloadURL to check for and install new versions.
export const USERSCRIPT_RAW_URL = `https://raw.githubusercontent.com/nexxus61/safari-auto-scroll/main/${USERSCRIPT_FILE}`;

export class BuildError extends Error {}

function fail(message) {
  throw new BuildError(message);
}

// Returns the single match of `re` in `text`, or fails with a clear message.
function matchOnce(text, re, what) {
  const matches = [...text.matchAll(re)];
  if (matches.length !== 1) fail(`${SOURCE_FILE}: expected exactly 1 ${what}, found ${matches.length}.`);
  return matches[0];
}

function replaceOnce(text, re, replacement, what) {
  matchOnce(text, re, what);
  return text.replace(re, replacement);
}

// Reads a `const NAME = '...';` string constant from the source.
function readConstant(source, name) {
  const re = new RegExp(`\\bconst ${name} = '([^'\\\\]*)';`, 'g');
  return matchOnce(source, re, `\`const ${name} = '...'\` declaration`)[1];
}

function context(text, index) {
  return JSON.stringify(text.slice(Math.max(0, index - 40), index + 40));
}

// ---------------- CSS (bookmarklet only) ----------------

function hexToRgb(hex) {
  const h = hex.length <= 4 ? hex.split('').map((c) => c + c).join('') : hex;
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
  if (h.length === 6) return `rgb(${r},${g},${b})`;
  const a = Math.round((parseInt(h.slice(6, 8), 16) / 255) * 1000) / 1000;
  return `rgba(${r},${g},${b},${String(a).replace(/^0\./, '.')})`;
}

// Whitespace/comment minifier for the toolbar's own stylesheet.
// It never touches quoted strings, keeps spaces that can be significant (e.g. `calc(a - b)`,
// descendant combinators) and turns hex colors inside declaration blocks into rgb()/rgba(),
// because a raw `#` breaks Safari bookmark URLs.
export function minifyCss(css) {
  let out = '';
  let depth = 0;
  let pendingSpace = false;
  const dropSpaceAfter = '{};,(>';
  const dropSpaceBefore = '{};,)>';

  for (let i = 0; i < css.length; i++) {
    const c = css[i];

    if (c === '"' || c === "'") {
      const end = css.indexOf(c, i + 1);
      if (end === -1) fail(`${SOURCE_FILE}: unterminated string in CSS near ${context(css, i)}.`);
      if (pendingSpace && out && !dropSpaceAfter.includes(out[out.length - 1]) && !(depth > 0 && out.endsWith(':'))) out += ' ';
      pendingSpace = false;
      out += css.slice(i, end + 1);
      i = end;
      continue;
    }
    if (c === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2);
      if (end === -1) fail(`${SOURCE_FILE}: unterminated comment in CSS near ${context(css, i)}.`);
      pendingSpace = true;
      i = end + 1;
      continue;
    }
    if (/\s/.test(c)) {
      pendingSpace = true;
      continue;
    }

    if (pendingSpace && out) {
      const prev = out[out.length - 1];
      const keep = !dropSpaceAfter.includes(prev) && !dropSpaceBefore.includes(c) && !(depth > 0 && prev === ':');
      if (keep) out += ' ';
    }
    pendingSpace = false;

    if (c === '#' && depth > 0) {
      const m = /^#([0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})(?![0-9a-zA-Z_-])/.exec(css.slice(i));
      if (m) {
        out += hexToRgb(m[1].toLowerCase());
        i += m[0].length - 1;
        continue;
      }
    }

    if (c === '{') depth++;
    if (c === '}') {
      depth = Math.max(0, depth - 1);
      if (out.endsWith(';')) out = out.slice(0, -1); // `a:b;}` -> `a:b}`
    }
    out += c;
  }
  return out.trim();
}

// ---------------- Artifacts ----------------

function userscriptHeader(version) {
  const meta = [
    ['name', 'Auto-Scroll for Safari'],
    ['namespace', 'https://github.com/nexxus61/safari-auto-scroll'],
    ['version', version],
    ['description', 'Floating frosted-glass auto-scroll toolbar for Safari on iOS & iPadOS with per-site auto-open.'],
    ['author', 'Nexxus'],
    ['match', '*://*/*'],
    ['run-at', 'document-idle'],
    ['grant', 'none'],
    ['noframes', ''],
    ['homepageURL', 'https://github.com/nexxus61/safari-auto-scroll'],
    ['updateURL', USERSCRIPT_RAW_URL],
    ['downloadURL', USERSCRIPT_RAW_URL],
    ['license', 'MIT']
  ];
  const lines = meta.map(([k, v]) => `// @${k.padEnd(12)} ${v}`.trimEnd());
  return ['// ==UserScript==', ...lines, '// ==/UserScript=='].join('\n');
}

function buildUserscript(source, version) {
  const storageKey = readConstant(source, 'STORAGE_KEY');
  const instanceKey = readConstant(source, 'INSTANCE_KEY');
  const hostTag = readConstant(source, 'HOST_TAG');
  const pingEvent = readConstant(source, 'PING_EVENT');
  const pongEvent = readConstant(source, 'PONG_EVENT');
  if (!/^[A-Za-z_$][\w$]*$/.test(instanceKey)) fail(`${SOURCE_FILE}: INSTANCE_KEY must be a plain identifier.`);

  let core = replaceOnce(source, LAUNCH_LINE, "$1const LAUNCH_MODE = 'auto';", "`const LAUNCH_MODE = 'manual';` line");
  core = replaceOnce(core, FLAG_LINE, '$1const IS_USERSCRIPT = true;', '`const IS_USERSCRIPT = false;` line');
  core = replaceOnce(core, COMPLETION_LINE, '$1// (userscript build: the Apple Shortcuts completion call is omitted here)', 'completion() line');
  core = core.trim();

  return `${userscriptHeader(version)}

// GENERATED FILE - do not edit. Built from auto-scroll.js by \`npm run build\`.

(() => {
  'use strict';

  // ---- Presence signal (every page, also in standby) ----
  // A toolbar opened by the Shortcut or the bookmarklet asks with a ping event whether the userscript is installed
  // (hasUserscriptSupport in the core). The answer is given twice, and either one will do: the ping is cancelled, and a
  // pong event is sent back before the ping returns. Both go through \`document\`, the one object that all JavaScript
  // worlds of a page share, so it does not matter whether the extension runs this script in the page's world or in an
  // isolated one, nor whether a cancelled event is seen as cancelled in the other world.
  // One listener on document: no DOM changes, no elements, no styles, no storage, nothing that runs by itself.
  try {
    document.addEventListener(${JSON.stringify(pingEvent)}, (e) => {
      e.preventDefault();
      document.dispatchEvent(new Event(${JSON.stringify(pongEvent)}));
    });
  } catch (_) {}

  // ---- Scenario A (whitelist): run only on sites where auto-open is enabled ----
  // Reads localStorage only. When auto-open is off, or storage is missing, blocked or invalid,
  // this returns without touching the DOM: no Shadow DOM, no further event listeners, no mutations.
  // A record without a boolean \`hasCustomized\` is a v1.1 record, which never auto-opens.
  let autoOpen = false;
  try {
    const raw = window.localStorage.getItem(${JSON.stringify(storageKey)});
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
    if (window.${instanceKey}) return;
    if (document.querySelector(${JSON.stringify(hostTag)})) return;
  } catch (_) {
    return;
  }

  // ---- Core: auto-scroll.js (launch mode 'auto') ----
${core}
})();
`;
}

async function buildBookmarklet(source) {
  matchOnce(source, LAUNCH_LINE, "`const LAUNCH_MODE = 'manual';` line");
  matchOnce(source, FLAG_LINE, '`const IS_USERSCRIPT = false;` line');
  matchOnce(source, COMPLETION_LINE, 'completion() line');

  const cssMatch = matchOnce(source, CSS_BLOCK, 'CSS template literal (`const CSS = `...`;`)');
  const css = cssMatch[1];
  if (/\$\{|\\/.test(css)) fail(`${SOURCE_FILE}: the CSS template must not contain \${...} or backslashes.`);
  const prepared = source.replace(CSS_BLOCK, () => `const CSS = \`${minifyCss(css)}\`;`);

  const result = await minify(prepared, {
    ecma: 2020,
    compress: { passes: 2 },
    mangle: true,
    safari10: true,
    format: { ascii_only: true, comments: false }
  });
  let code = (result.code || '').trim();
  if (code.endsWith(';')) code = code.slice(0, -1);
  const out = `javascript:void(${code});`;

  // Safari bookmark URL safety
  const nl = out.search(/[\r\n]/);
  if (nl !== -1) fail(`${BOOKMARKLET_FILE} must be a single line, found a line break near ${context(out, nl)}.`);
  const hash = out.indexOf('#');
  if (hash !== -1) {
    fail(`${BOOKMARKLET_FILE} contains a raw "#" near ${context(out, hash)}. ` +
      'A "#" starts the URL fragment and breaks Safari bookmarklets: remove it from auto-scroll.js ' +
      '(hex colors inside the CSS block are converted automatically).');
  }
  const pct = out.search(/%[0-9A-Fa-f]{2}/);
  if (pct !== -1) fail(`${BOOKMARKLET_FILE} contains "%" followed by two hex digits near ${context(out, pct)}; Safari would percent-decode it.`);
  const nonAscii = out.search(/[^\x20-\x7E]/);
  if (nonAscii !== -1) fail(`${BOOKMARKLET_FILE} contains a non-printable or non-ASCII character near ${context(out, nonAscii)}.`);
  return out;
}

export async function buildArtifacts(root = ROOT) {
  const source = readFileSync(join(root, SOURCE_FILE), 'utf8');
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  if (!/^\d+\.\d+\.\d+$/.test(pkg.version || '')) fail('package.json: "version" must be MAJOR.MINOR.PATCH.');
  return {
    [BOOKMARKLET_FILE]: await buildBookmarklet(source),
    [USERSCRIPT_FILE]: buildUserscript(source, pkg.version)
  };
}

async function main() {
  const artifacts = await buildArtifacts();
  for (const [file, content] of Object.entries(artifacts)) {
    writeFileSync(join(ROOT, file), content); // written as-is: bookmarklet.js has no trailing newline
    console.log(`built ${file} (${Buffer.byteLength(content)} bytes)`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(`build failed: ${err instanceof BuildError ? err.message : (err && err.stack) || err}`);
    process.exit(1);
  });
}
