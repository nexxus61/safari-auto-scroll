# Changelog

All notable changes to Auto-Scroll for Safari are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [2.1.2] - 2026-12-25

### Added

- **Setup guide for Auto-Open:** Auto-Open only works with the Userscript. When the toolbar is opened by the Shortcut or the bookmarklet and the Userscript isn't running on the page, the **Auto-Open** row in **`⋯`** now reads **`Requires Userscript`** and its switch stays off. A tap unfolds a small card below it with a **`Setup Guide ↗`** link to the installation steps, and **`Got it`** to fold it again. The link opens in a new tab, and only when you tap it.
- **[`USERSCRIPT.md`](./USERSCRIPT.md):** a short, step-by-step guide to installing the Userscript and turning on Auto-Open, with notes for desktop browsers and troubleshooting. **`Setup Guide ↗`** opens this page directly.
- **Userscript detection:** the toolbar notices an installed Userscript even on sites where Auto-Open is off, and even if Safari (WebKit) runs the two in isolated JavaScript worlds. The toolbar sends a `safari-auto-scroll:ping` event on `document`, and the Userscript answers in two ways: it cancels the ping and sends back `safari-auto-scroll:pong`. Either answer is enough. While there is none, the toolbar asks again each time you open **`⋯`**, so it notices a Userscript that loads later.
- **No changes to the page:** for the detection, the Userscript leaves one silent event listener on each page. On sites without Auto-Open it still adds no elements or styles and stores nothing.
- **Tests:** `npm run verify` covers all of this, including isolated JavaScript worlds in which `preventDefault()` has no effect on the other side. `npm run e2e` (new) runs it in real Chromium on iPhone, iPad, and desktop screen sizes, and `npm run mutation` (new) checks that the tests notice when the code is broken.

### Changed

- **Without the Userscript, your choices are kept:** a saved Auto-Open choice stays as it is, and **Auto-Next** and **Vertical Layout** work as before. The dot on **`⋯`** then shows only Auto-Next, and a long press on **✕** only closes the toolbar.
- **The Userscript needs this update, too:** the toolbar can't detect versions older than 2.1.2. Extensions with auto-update turned on install it by themselves; otherwise, [install the script again](./USERSCRIPT.md).
- [`PRIVACY.md`](./PRIVACY.md) describes the link, the event listener, and both events.

## [2.1.1] - 2026-12-23

### Changed

- **Collapsed mini pill:** the round button is replaced by a single frosted-glass pill (52 × 86 px), vertical in both layouts. **Play / Pause** with the live progress ring is on top and now plays or pauses directly; before, a tap there only expanded the toolbar. A thin divider separates it from a compact **Expand** button, which leaves playback as it is.
- The whole pill moves as one piece when you drag it from either button. It dims as one, too.
- Collapsing the toolbar puts the pill back where it was before you expanded it, unless you moved the toolbar in between. A toolbar parked at the right edge collapses into a pill at the right edge.
- **One-row toolbar on iPhone:** on screens up to 500 px wide, the toolbar is a single row (about 330 × 46 px) that never wraps, instead of two uneven rows. **Slow / Normal / Fast** are at the top of the **`⋯`** popover there, the vertical layout is shorter, and the mini pill is 46 × 78 px. On wider screens (iPad, desktop) nothing changes.
- While you press a toolbar button, the page stands still and then eases back in. Holding **`-`** / **`+`** and scrubbing the speed label still scroll, so you can see the new speed.
- The progress indicator that isn't visible is no longer updated, and the ring is only redrawn when it moves by half a pixel or more.
- **Tests:** `npm run verify` now covers the mini pill, Apple Pencil input at `2.0x`, `5.0x`, and `10.0x`, and the toolbar's style on iPhone and iPad screen sizes, for all three files.

### Fixed

- **Apple Pencil taps on the collapsed toolbar were lost at `2.0x` and faster.** While the page scrolls, Safari's pointer positions can be off by the last frames' scrolling. At `2.0x` that is about 7 px per frame, just over the 6 px drag threshold, so a tap was taken for a drag and ignored. Scrolling now stops the moment the UI is pressed, that offset no longer counts as movement, and the Apple Pencil has its own 12 px drag threshold.
- A quick Apple Pencil tap that Safari cancels (`pointercancel`) without any movement still counts as a tap. Drags, long presses, and lifting the pencil away from the button never do.
- An Apple Pencil tap could reach a second button when expanding or collapsing put a new one under the pencil. Its late click is now ignored on every button.
- A tap within 0.4 seconds after dragging the toolbar was ignored.

## [2.1.0] - 2026-12-23

### Added

- **Auto-Next Chapter:** a new per-site switch, off by default. When scrolling reaches the end of the page, the toolbar looks for the next chapter: `<link rel="next">` or `a[rel="next"]` first, then a visible link or button with a common text (`Next`, `Next Chapter`, `Next Page`, `Sonraki`, `Sonraki Bölüm`, `→`, `»`, ...) or class / ID (`next-chap`, `next_page`, `btn-next`, ...).
- **Safety guards for Auto-Next:** it never follows disabled, `aria-disabled`, or hidden elements, empty, `#`, or `javascript:` links, links to other websites, "next" controls of carousels, players, or comment sections, or any link whose path is the current page (no reload loops on the last chapter). Without a valid target, it stops with the usual **`End`** notice.
- **Countdown toast:** a small frosted-glass pill counts down 5 seconds (**`Next in 5s`**), with **`Now`** to go at once and **`✕`** to cancel. Touching the page, scrolling up, using any toolbar control, or leaving the tab also cancels it. If the page grows meanwhile (lazy-loaded images), scrolling continues instead.
- **Auto-Resume:** after an automatic chapter change, scrolling starts again about 1 second after the new page opens, both on full page loads (Userscript with Auto-Open) and on single-page sites. If the chapter is still loading, it waits up to 8 more seconds. A touch, a toolbar press, or going back cancels it. It relies on a single-use `sessionStorage` flag that is valid for 15 seconds, so refreshing or going back later never starts scrolling.
- **Settings popover:** the new **`⋯`** button opens a frosted-glass card with three labeled switches for the current site: **Auto-Open**, **Auto-Next**, and **Vertical Layout**. It opens above, below, or beside the toolbar, wherever there is room, and always stays on screen. It closes when you tap outside it, tap **`⋯`** again, drag the toolbar, or collapse it. An accent dot on **`⋯`** shows that Auto-Open or Auto-Next is on.
- **Tests:** `npm run verify` now covers the popover, the `autoNext` setting, next-chapter detection and its guards, the countdown, and Auto-Resume, for all three files.

### Changed

- **Simpler toolbar:** the **Pin** and **Layout** buttons moved into the **`⋯`** popover as **Auto-Open** and **Vertical Layout**. All v2.0.0 gestures work as before, including long-press **✕** (**`Auto Off`**).
- The per-site settings record gains an `autoNext` field. Settings saved by v2.0.0 (and v1.1) are kept as they are, with Auto-Next off.
- Auto-opened toolbars still start paused, except on a page that Auto-Next opened less than 15 seconds ago.
- While scrolling, a touch on the page requests the Wake Lock again if Safari refused it, which can happen on automatically opened pages.
- [`PRIVACY.md`](./PRIVACY.md) describes the `autoNext` field and the Auto-Resume flag.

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

[Unreleased]: https://github.com/nexxus61/safari-auto-scroll/compare/v2.1.2...main
[2.1.2]: https://github.com/nexxus61/safari-auto-scroll/compare/v2.1.1...v2.1.2
[2.1.1]: https://github.com/nexxus61/safari-auto-scroll/compare/a04a4b4...main
[2.1.0]: https://github.com/nexxus61/safari-auto-scroll/compare/8cf0b1a...a04a4b4
[2.0.0]: https://github.com/nexxus61/safari-auto-scroll/compare/1d9a96b...8cf0b1a
[1.1]: https://github.com/nexxus61/safari-auto-scroll/tree/1d9a96b
