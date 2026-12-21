# Auto-Scroll for Safari

A floating, frosted-glass auto-scroll toolbar for **Safari on iOS & iPadOS**. Built for vertical manhwa, webtoons, and long articles: 100% local JavaScript with zero tracking and no network requests from the page.

> **Current version: v2.0.0**: [What's new](#whats-new-in-v200) · [Install](#installation) · [Privacy](#privacy)
>
> **Install via RoutineHub:** [Download Auto-Scroll Shortcut](https://routinehub.co/shortcut/27329/)

## What's New in v2.0.0

- **Hold-to-repeat speed buttons:** Press and hold **`+`** / **`-`** to keep changing the speed. It speeds up the longer you hold.
- **Drag-to-scrub speed:** Drag directly on the speed label (e.g. **`1.0x`**) to dial in a speed. The label follows the toolbar's axis: drag right/left in the horizontal layout, up/down in the vertical layout.
- **Reading progress indicator:** A thin circular ring around the collapsed floating button and a subtle progress bar along the edge of the expanded toolbar. Lazy-loaded images don't make it jump, and it uses zero battery while idle because it only updates when the page actually scrolls.
- **Per-site Auto-Open (Pin):** Tap the **Pin** button to toggle auto-open for the current website. The speed label briefly shows **`Auto On`** / **`Auto Off`**. Works with the [Userscript](#option-3-safari-userscript-auto-open-per-site--new-in-v20) install.
- **Close long-press:** Tap **✕** to close as usual, or **long-press ✕ (~650 ms)** to turn auto-open off for the site (**`Auto Off`**) and close.
- **Silent Start:** When the toolbar auto-opens on a site you haven't adjusted yet, it appears as a dimmed, collapsed button so it stays out of your way. Once you interact with it, it remembers your last state (expanded or collapsed, position, speed, layout).
- **SPA chapter navigation tracking:** On single-page reader sites, the toolbar follows chapter changes (it re-detects the scroll area and resets progress). Only real page changes (`pathname`) count. `#hash` and `?query` updates are ignored.

## Features

- **Smooth scrolling:** `requestAnimationFrame` + delta-time loop with gentle ease-in/out.
- **Calibrated speeds:** 3 presets (**Slow `0.5x`**, **Normal `1.0x`**, **Fast `2.0x`**) plus `0.1x`–`10.0x` fine control.
- **Adaptive & manual layouts:** Auto-adapts to screen orientation, with a **1-tap toggle button** to manually switch between horizontal and vertical layouts.
- **Touch & Apple Pencil ready:** Full touch and **Apple Pencil / Apple Pencil Pro** support.
- **Double-tap control:** Double-tap anywhere on the page to play or pause without triggering Safari zoom.
- **Smart manual override:** Pauses automatically while you touch or scroll manually, then smoothly resumes.
- **Unobtrusive UI:** Draggable frosted-glass bar that collapses into a compact floating button and auto-dims to 25% opacity after 3.5 seconds of inactivity.
- **Per-site memory:** Saves speed, layout, position, collapsed state, and auto-open separately for each website.
- **Smart reader detection:** Auto-detects both standard pages and custom scrollable `div` containers.
- **Wake Lock & auto-stop:** Keeps your screen awake while scrolling and stops automatically at the bottom with a brief **"End"** notice.
- **Clean isolation:** Isolated Shadow DOM UI prevents CSS conflicts and cleanly restores page styles on close.

## Requirements

- iOS 16+ or iPadOS 16+
- Safari *(Reader View turned off)*
- **Allow Running Scripts** enabled *(for the Shortcut method)*
- A free userscript extension, **Userscripts** or **Stay** *(for the Userscript method only)*

---

## Installation

| Option | Best for | Opens |
| --- | --- | --- |
| [1. Apple Shortcut](#option-1-apple-shortcut-routinehub) | Share Sheet users, sites with strict CSP | On demand |
| [2. Safari Bookmarklet](#option-2-safari-bookmarklet-1-tap) | 1-tap access from the Favorites Bar | On demand |
| [3. Safari Userscript](#option-3-safari-userscript-auto-open-per-site--new-in-v20) | Your regular reading sites | Automatically, only on sites you pin |

All three options share the same per-site settings, so you can mix them freely.

### Option 1: Apple Shortcut (RoutineHub)

1. Open **Settings → Apps → Shortcuts → Advanced** and turn on **Allow Running Scripts** *(one-time setup)*.
2. Install the shortcut from **[RoutineHub](https://routinehub.co/shortcut/27329/)**.
3. Open any chapter or webpage in **Safari**, tap **Share**, and select **Auto-Scroll**.
4. Tap **Always Allow** on the first run per website.
5. Run it again *(or tap **✕**)* anytime to close the bar cleanly.

*Tip: Add **Auto-Scroll** to your Share Sheet **Favorites** (`Edit Actions`) for faster access.*

### Option 2: Safari Bookmarklet (1-Tap)

1. Open **Settings → Apps → Safari** and turn on **Show Favorites Bar**.
2. Bookmark any webpage into **Favorites** and name it **Auto-Scroll**.
3. Open [`bookmarklet.js`](./bookmarklet.js) in this repository and click **Copy raw file** (top-right).
4. Long-press your **Auto-Scroll** bookmark *(or open Bookmarks → Favorites → Edit)*, clear the **URL** field, and paste the code.
5. Tap **Auto-Scroll** in your Favorites Bar on any page to open or close the toolbar in 1 tap.

*Note: A few sites with strict CSP rules may block bookmarklets. Use the Share Sheet shortcut on those sites.*

### Option 3: Safari Userscript (Auto-Open per Site — New in v2.0)

Let the toolbar open by itself on your favorite reading sites, and stay completely invisible everywhere else.

**Setup (one time):**

1. Install a free userscript extension from the App Store: **Userscripts** or **Stay**. Open the app once and finish its setup.
2. Open **Settings → Apps → Safari → Extensions**, turn the extension on, and allow it on **All Websites**.
3. In Safari, open the raw script URL:
   `https://raw.githubusercontent.com/nexxus61/safari-auto-scroll/main/auto-scroll.user.js`
4. Tap the extensions icon in Safari's address bar, choose **Userscripts** / **Stay**, and confirm **Install**.

**How it works (Scenario A: Whitelist):**

- By default, the userscript is **100% invisible on every site**. It only checks the saved settings for the current website and exits without touching the page.
- To enable a site, open the toolbar there once *(via the Bookmarklet or the Shortcut)* and tap the **Pin** button. The label shows **`Auto On`**.
- From then on, the toolbar opens automatically whenever you visit that site or switch chapters. If you haven't adjusted it on that site yet, it opens dimmed and collapsed *(Silent Start)*. After that, it remembers your last state.
- To stop it on a site, tap **Pin** again (**`Auto Off`**), or **long-press ✕** to turn auto-open off and close in one step.

**Automatic updates:** The script's `@updateURL` / `@downloadURL` headers point to the raw file above, so your extension can update it automatically when a new version is released.

---

## Privacy

- **No network requests from the page:** The in-page JavaScript ([`auto-scroll.js`](./auto-scroll.js), [`bookmarklet.js`](./bookmarklet.js), and [`auto-scroll.user.js`](./auto-scroll.user.js)) makes **zero external network requests**.
- **No tracking:** No analytics, telemetry, ads, or cookies.
- **Local storage only:** All settings (speed, layout, position, collapsed state, auto-open) are stored locally in your browser's `localStorage`, separately for each website, and never leave your device.
- **Updates, transparently:** The optional Apple Shortcut may periodically check RoutineHub for new versions, and userscript managers (Userscripts / Stay) check GitHub Raw for script updates. These checks are made by those apps, not by the toolbar running on your pages.

## Files

- [`auto-scroll.js`](./auto-scroll.js): Full, readable source code used inside the Apple Shortcut. This is the only hand-edited file.
- [`bookmarklet.js`](./bookmarklet.js): Minified single-line bookmarklet ready for Safari's Favorites Bar *(generated)*.
- [`auto-scroll.user.js`](./auto-scroll.user.js): Userscript for **Userscripts** / **Stay** with per-site auto-open *(generated)*.
- [`scripts/`](./scripts): Build and verification scripts.

## Development

Requires Node.js 18+.

```sh
npm install
npm run build    # regenerates bookmarklet.js and auto-scroll.user.js from auto-scroll.js
npm run verify   # syntax, bookmarklet URL safety, userscript headers, and runtime checks
```

## License

Released under the [MIT License](./LICENSE).
