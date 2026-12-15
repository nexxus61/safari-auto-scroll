# Auto-Scroll for Safari

A floating, frosted-glass auto-scroll toolbar for **Safari on iOS & iPadOS**. Built for vertical manhwa, webtoons, and long articles—100% local JavaScript with zero tracking or external requests.

> **Install via RoutineHub:** [Download Auto-Scroll Shortcut](https://routinehub.co/shortcut/27329/)

## Features

- **Smooth scrolling:** `requestAnimationFrame` + delta-time loop with gentle ease-in/out.
- **Calibrated speeds:** 3 presets (**Slow `0.5x`**, **Normal `1.0x`**, **Fast `2.0x`**) plus `0.1x`–`10.0x` fine control.
- **Adaptive & manual layouts:** Auto-adapts to screen orientation, with a **1-tap toggle button** to manually switch between horizontal and vertical layouts.
- **Touch & Apple Pencil ready:** Full touch and **Apple Pencil / Apple Pencil Pro** support.
- **Double-tap control:** Double-tap anywhere on the page to play or pause without triggering Safari zoom.
- **Smart manual override:** Pauses automatically while you touch or scroll manually, then smoothly resumes.
- **Unobtrusive UI:** Draggable frosted-glass bar that collapses into a compact floating button and auto-dims to 25% opacity after 3.5 seconds of inactivity.
- **Per-site memory:** Saves speed, layout, position, and collapsed state separately for each website.
- **Smart reader detection:** Auto-detects both standard pages and custom scrollable `div` containers.
- **Wake Lock & auto-stop:** Keeps your screen awake while scrolling and stops automatically at the bottom with a brief **"End"** notice.
- **Clean isolation:** Isolated Shadow DOM UI prevents CSS conflicts and cleanly restores page styles on close.

## Requirements

- iOS 16+ or iPadOS 16+
- Safari *(Reader View turned off)*
- **Allow Running Scripts** enabled *(for the Shortcut method)*

---

## Option 1: Apple Shortcuts (Share Sheet)

1. Open **Settings → Apps → Shortcuts → Advanced** and turn on **Allow Running Scripts** *(one-time setup)*.
2. Install the shortcut from **[RoutineHub](https://routinehub.co/shortcut/27329/)**.
3. Open any chapter or webpage in **Safari**, tap **Share**, and select **Auto-Scroll**.
4. Tap **Always Allow** on the first run per website.
5. Run it again *(or tap **✕**)* anytime to close the bar cleanly.

*Tip: Add **Auto-Scroll** to your Share Sheet **Favorites** (`Edit Actions`) for faster access.*

## Option 2: 1-Tap Bookmarklet (No Share Sheet)

1. Open **Settings → Apps → Safari** and turn on **Show Favorites Bar**.
2. Bookmark any webpage into **Favorites** and name it **Auto-Scroll**.
3. Open [`bookmarklet.js`](./bookmarklet.js) in this repository and click **Copy raw file** (top-right).
4. Long-press your **Auto-Scroll** bookmark *(or open Bookmarks → Favorites → Edit)*, clear the **URL** field, and paste the code.
5. Tap **Auto-Scroll** in your Favorites Bar on any page to open or close the toolbar in 1 tap.

*Note: A few sites with strict CSP rules may block bookmarklets. Use the Share Sheet shortcut on those sites.*

---

## Files

- [`auto-scroll.js`](./auto-scroll.js) — Full, readable source code used inside the Apple Shortcut.
- [`bookmarklet.js`](./bookmarklet.js) — Minified single-line bookmarklet ready for Safari's Favorites Bar.

## License

Released under the [MIT License](./LICENSE).
