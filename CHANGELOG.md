# Changelog

All notable changes to Auto-Scroll for Safari are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [2.0.0] - 2026-12-21

Implemented in pull requests [#1](https://github.com/nexxus61/safari-auto-scroll/pull/1) through [#5](https://github.com/nexxus61/safari-auto-scroll/pull/5) (Phases 1–5), plus the Apple Shortcut update on [RoutineHub #27329](https://routinehub.co/shortcut/27329/).

### Added

- **Safari Userscript** ([`auto-scroll.user.js`](./auto-scroll.user.js)) for the free **Userscripts** and **Stay** extensions, installable from `https://raw.githubusercontent.com/nexxus61/safari-auto-scroll/main/auto-scroll.user.js`. Its `@updateURL` and `@downloadURL` headers point to that file on `main` for updates through the extension. (#1, #5)
- **Per-site Auto-Open:** a new **Pin** button toggles automatic toolbar launch for the current site. The speed label briefly shows **`Auto On`** / **`Auto Off`** (1.5 s). Pinning is saved per site and works from the Shortcut, the bookmarklet, and the Userscript. (#4)
- **Close long-press:** long-press **✕** (~650 ms) to turn auto-open off (**`Auto Off`**) and close the toolbar. A short tap still closes it on the current page only. (#4)
- **Silent Start:** on sites without auto-open, the Userscript reads one `localStorage` key and exits without touching the page. Auto-opened toolbars always start paused. On a site that hasn't been adjusted yet, the toolbar appears as a dimmed, collapsed button. After that, it reopens in its last used state. (#4)
- **SPA tracking:** `history.pushState` / `replaceState` / `popstate` handling for single-page reader sites. A `pathname` change pauses scrolling, re-detects the scroll area, and resets reading progress. `#hash` and `?query` changes are ignored. (#4)
- **Press-and-hold speed buttons:** hold **`-`** / **`+`** to repeat continuously. The repeat starts after 350 ms at one step every 80 ms and speeds up to every 45 ms after 1.2 s. Works with touch, mouse, and Apple Pencil. (#2)
- **Speed scrubbing:** drag on the speed label to change the speed in `0.1x` steps (15 px per step, 6 px dead zone), within `0.1x`–`10.0x`. Horizontal layout: right = faster. Vertical layout: up = faster. Scrubbing never moves the toolbar. The toolbar stays fully visible during a hold or scrub, and the new speed is saved once, when the gesture ends. (#2)
- **Reading progress indicator:** a live progress bar along the edge of the expanded toolbar and a circular progress ring on the collapsed floating button. It follows the active scroll target (the page or a custom scroll container). It eases smoothly when lazy-loaded content makes the page longer, and it updates only when the page scrolls, with no idle animation frames. (#3)
- **Weekly update check in the Apple Shortcut:** after launching the toolbar, the Shortcut reads `iCloud Drive/Shortcuts/AutoScroll-LastCheck.txt` (ISO 8601 date). If 7+ days have passed, or the file doesn't exist yet, it updates the date and sends one anonymous `GET` request to `https://routinehub.co/api/v1/shortcuts/27329/versions/latest`. If the reported `Version` is not `2.0.0`, it shows a menu with the release `Notes` and a 1-tap **Install Update** option that opens `https://routinehub.co/download/[id]`.
- **Build and verification tooling:** `npm run build` generates `bookmarklet.js` and `auto-scroll.user.js` from `auto-scroll.js`. `npm run verify` checks syntax, bookmarklet URL safety, userscript headers, runtime behavior of all three files in a simulated DOM, and v2.0.0 release readiness. It also checks that the in-page code contains no network APIs. (#1–#5)
- **Documentation:** [`PRIVACY.md`](./PRIVACY.md), [`TERMS.md`](./TERMS.md), and this changelog. The [`README.md`](./README.md) was rewritten with an installation comparison and a controls guide.

### Changed

- `auto-scroll.js` is now the single hand-edited source. `bookmarklet.js` is generated from it as a minified one-line `javascript:void(...);` bookmarklet, with no raw `#` (hex colors are converted to `rgb()`). (#1)
- The per-site settings record (still under the `mwAutoScroll.v1` `localStorage` key) gains `autoOpen` and `hasCustomized` fields (schema version 2). Settings saved by v1.1 carry over automatically: speed, position, layout, and collapsed state are kept, and auto-open starts off. (#1)
- Launching from the Shortcut or the bookmarklet keeps the v1.1 toggle behavior: run it again to close the toolbar. An automatic launch from the Userscript never closes a toolbar that is already open. (#1)
- The privacy statement now describes the Apple Shortcut's update check and the Userscript extension's update requests, replacing the earlier blanket "zero external requests" claim. The in-page JavaScript itself still makes no network requests.

### Fixed

- A vertical toolbar taller than the screen (for example on small iPhones or in landscape) could hide its last buttons. It now temporarily shows the horizontal layout, which wraps to fit, without changing your saved layout choice. (#4)
- When a page removes or replaces its custom scroll container (for example a single-page reader switching views), the toolbar now re-detects it on scroll and touch as well as during playback, then re-syncs once the page has settled. Before, it was only re-detected while playing. (#4)

## [1.1] - 2026-12-15

First release published in this repository: the Apple Shortcut source ([`auto-scroll.js`](./auto-scroll.js)) and the 1-tap bookmarklet ([`bookmarklet.js`](./bookmarklet.js)), distributed through [RoutineHub #27329](https://routinehub.co/shortcut/27329/).

### Added

- Floating, frosted-glass auto-scroll toolbar for Safari on iOS 16+ / iPadOS 16+, isolated in a Shadow DOM, with page styles restored on close.
- Smooth `requestAnimationFrame` scrolling with a delta-time loop and ease-in/out.
- Speed presets **Slow `0.5x`**, **Normal `1.0x`**, **Fast `2.0x`**, plus `0.1x`–`10.0x` fine control with `-` / `+`.
- Automatic layout by screen orientation, with a 1-tap horizontal/vertical layout toggle.
- Full touch, Apple Pencil, and Apple Pencil Pro support.
- Double-tap anywhere to play or pause without triggering Safari zoom.
- Smart manual override: pauses while you touch or scroll, then smoothly resumes.
- Draggable toolbar that collapses into a floating button and auto-dims to 25% opacity after 3.5 seconds of inactivity.
- Per-site memory of speed, layout, position, and collapsed state in `localStorage`.
- Detection of standard pages and custom scrollable `div` containers.
- Screen Wake Lock while scrolling, and automatic stop at the bottom with a brief **"End"** notice.
- Toggle behavior: running the Shortcut or bookmarklet again closes the toolbar.

Versions before 1.1 predate this repository's history and are not recorded here.

[2.0.0]: https://github.com/nexxus61/safari-auto-scroll/compare/1d9a96b...main
[1.1]: https://github.com/nexxus61/safari-auto-scroll/tree/1d9a96b
