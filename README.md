# Auto-Scroll for Safari

[![Version v2.1.2](https://img.shields.io/badge/version-v2.1.2-0A84FF)](./CHANGELOG.md)
[![iOS 16+ and iPadOS 16+](https://img.shields.io/badge/iOS%20%7C%20iPadOS-16%2B-000000?logo=apple)](#requirements)
[![License: MIT](https://img.shields.io/badge/license-MIT-34C759)](./LICENSE)
[![RoutineHub #27329](https://img.shields.io/badge/RoutineHub-%2327329-FF9F0A)](https://routinehub.co/shortcut/27329/)

A floating, frosted-glass auto-scroll toolbar for **Safari on iOS & iPadOS**, built for vertical manhwa, webtoons, and long articles. The toolbar is 100% local JavaScript: no tracking, no analytics, and no network requests from the page. *(The optional Shortcut's weekly update check is the only network request. It is anonymous and is explained under [Privacy](#privacy).)*

> **Current version: v2.1.2** (December 25, 2026) · [What's new](#whats-new-in-v212) · [Install](#installation) · [Controls](#controls--gestures) · [Privacy](#privacy) · [Changelog](./CHANGELOG.md)
>
> **Get the Shortcut on RoutineHub:** [Auto-Scroll #27329](https://routinehub.co/shortcut/27329/)

## What's New in v2.1.2

- **Help with Auto-Open:** Auto-Open needs the Userscript. If you open the toolbar with the Shortcut or the Bookmarklet and the Userscript isn't running, the switch in **`⋯`** now reads **`Requires Userscript`**. Tap it for a short note with **`Setup Guide ↗`** and **`Got it`**.
- **New setup guide:** **`Setup Guide ↗`** opens [`USERSCRIPT.md`](./USERSCRIPT.md), a short step-by-step guide made for iPhone and iPad.
- **Userscript detection:** The toolbar notices the Userscript on every site it runs on, even when Safari keeps the two in separate JavaScript worlds. No elements or styles are added to the page for this.
- **Your choices stay:** Without the Userscript, a saved Auto-Open choice is kept, and **Auto-Next** works as before.

**Using the Userscript?** Update it to v2.1.2 as well: the toolbar can't detect older versions. With auto-update turned on, your extension does this for you. Otherwise, [install it again](./USERSCRIPT.md).

### Also new in v2.1

- **New mini pill:** The collapsed toolbar is now a slim, vertical frosted-glass pill with two buttons. **Play / Pause** with the live progress ring is on top and works right there, without opening the toolbar. A compact **Expand** button is below. Drag the pill from anywhere to move it.
- **One-row toolbar on iPhone:** On narrow screens the toolbar is now a single slim row that never wraps. **Slow / Normal / Fast** moved into the **`⋯`** popover there. The iPad toolbar is unchanged.
- **Apple Pencil fix:** Apple Pencil taps on the collapsed toolbar no longer get lost while the page scrolls at **Fast `2.0x`** or more. The page now also stands still while you press a toolbar button.
- **Simpler toolbar with a `⋯` settings popover:** The **Pin** and **Layout** buttons are gone from the toolbar. One **`⋯`** button opens a frosted-glass card with three switches for the current site: **Auto-Open** (formerly Pin), **Auto-Next**, and **Vertical Layout**. A small blue dot on **`⋯`** shows that Auto-Open or Auto-Next is on.
- **Auto-Next Chapter:** At the end of a chapter, the toolbar finds the site's own "next chapter" link and shows a 5-second countdown (**`Next in 5s`**). Tap **`Now`** to skip the wait, or **`✕`**, the page, or any toolbar button to cancel. Off by default.
- **Auto-Resume:** After an automatic chapter change, scrolling continues by itself once the new page has settled (about 1 second).

Your settings from earlier versions carry over unchanged.

See the full list in the [Changelog](./CHANGELOG.md).

## Features

**Scrolling**

- **Smooth scrolling:** `requestAnimationFrame` + delta-time loop with gentle ease-in/out.
- **Smart manual override:** Pauses while you touch or scroll the page yourself, then smoothly resumes.
- **Double-tap play/pause:** Double-tap anywhere on the page to play or pause, without triggering Safari's zoom.
- **Auto-stop at the end:** Stops at the bottom of the page with a brief **`End`** notice, or moves on to the next chapter if [Auto-Next](#auto-next--auto-resume) is on.
- **Wake Lock:** Keeps your screen awake while scrolling.
- **Smart reader detection:** Works on standard pages and on custom scrollable `div` containers used by many reader sites.

**Speed**

- **3 presets:** **Slow `0.5x`**, **Normal `1.0x`**, **Fast `2.0x`**. On iPhone in portrait they are at the top of the **`⋯`** popover.
- **Fine control:** `0.1x`–`10.0x` in `0.1x` steps with **`-`** / **`+`**.
- **Press-and-hold repeat:** Hold **`-`** / **`+`** to keep changing the speed. The repeat speeds up the longer you hold.
- **Drag-to-scrub:** Drag horizontally on the speed label (right = faster, left = slower) to change the speed. In the vertical layout, drag up (faster) or down (slower).

**Toolbar**

- **Reading progress:** Live progress bar along the edge of the expanded toolbar and a progress ring on the mini pill. It only updates when the page actually scrolls, so it uses no battery while idle, and lazy-loaded images don't make it jump.
- **Settings popover (`⋯`):** Three switches for the current site: **Auto-Open** (needs the Userscript), **Auto-Next**, and **Vertical Layout**. It opens on whichever side of the toolbar has room, and closes when you tap outside it, tap **`⋯`** again, drag the toolbar, or collapse it.
- **Adaptive layout:** On screens up to 500 px wide (iPhone in portrait), the toolbar is one compact row. It also follows your screen orientation automatically. Use the **Vertical Layout** switch to choose a layout yourself.
- **Mini pill:** Collapse the toolbar into a slim, vertical pill (52 × 86 px, or 46 × 78 px on iPhone in portrait) that hugs the edge of the screen. Its top half plays and pauses and shows the progress ring; its bottom half expands the toolbar again without changing playback.
- **Touch & Apple Pencil:** Full touch, **Apple Pencil**, and **Apple Pencil Pro** support at every speed. Scrolling holds still while you press a button, so your target doesn't move.
- **Unobtrusive:** The frosted-glass toolbar and the mini pill can be dragged anywhere and auto-dim to **25%** opacity after **3.5 seconds** of inactivity.
- **Clean isolation:** The UI lives in a **Shadow DOM**, so it can't clash with the page's CSS, and the page's styles are restored when you close it.
- **Per-site memory:** Speed, layout, position, collapsed state, Auto-Open, and Auto-Next are saved separately for each website.

**Auto-Open (Userscript)**

- **Auto-Open switch (`Auto On`):** Opens the toolbar automatically on future visits to that site.
- **Built-in setup help:** Without the Userscript, the switch stays off and reads **`Requires Userscript`**. Tap it for a short note with a **`Setup Guide ↗`** link to the [installation steps](./USERSCRIPT.md).
- **Long-press ✕ (`Auto Off`):** Turns Auto-Open off for the site and closes the toolbar.
- **Silent Start:** On sites without Auto-Open, the userscript changes nothing on the page: no UI, no styles, no storage. Auto-opened toolbars start **paused**, except right after an automatic chapter change ([Auto-Resume](#auto-next--auto-resume)). On an Auto-Open site you haven't adjusted yet, the toolbar appears as a dimmed mini pill.
- **SPA tracking:** Detects `pathname` changes on single-page apps and resets reading progress between chapters. `#hash` and `?query` changes are ignored.

**Auto-Next (all versions)**

- **Smart next-chapter detection:** Uses the page's `rel="next"` link first, then a visible link or button that says **Next**, **Next Chapter**, **Next Page**, **Sonraki**, **Sonraki Bölüm**, **→**, **»**, and similar, or has a typical name such as `next-chap` or `btn-next`.
- **Loop-safe:** Never follows a disabled, hidden, or empty link, a link to another website, or a link back to the page you are on, so the last chapter simply ends with **`End`**.

## Requirements

- **iOS 16+ or iPadOS 16+** with **Safari**. Turn Reader View off, since the toolbar runs on the regular page.
- **Wake Lock** needs iOS/iPadOS **16.4 or later**. On older versions everything else works, but the screen may still auto-lock.
- **Option 1 (Shortcut):** the Apple **Shortcuts** app with **Allow Running Scripts** turned on.
- **Option 3 (Userscript):** a free userscript extension for Safari, **Userscripts** or **Stay**.

---

## Installation

| | [Option 1: Apple Shortcut](#option-1-apple-shortcut-recommended) | [Option 2: 1-Tap Bookmarklet](#option-2-1-tap-bookmarklet) | [Option 3: Safari Userscript](#option-3-safari-userscript-auto-open-per-site) |
| --- | --- | --- | --- |
| **Best for** | Most users; sites with strict CSP | 1-tap access without the Share Sheet | Frequent readers of the same sites |
| **Opens** | On demand, from the Share Sheet | On demand, from Favorites | **Automatically** on sites with Auto-Open |
| **Hands-free Auto-Next** | Single-page (SPA) sites only ([details](#auto-next--auto-resume)) | Single-page (SPA) sites only | Also on sites that **load a new page** for each chapter |
| **Updates** | Built-in weekly check (RoutineHub) | Manual: copy the new code again | Through your extension (`@updateURL`) |
| **Setup** | Allow Running Scripts | One bookmark | Userscripts or Stay extension |

All three options share the same per-site settings, so you can mix them freely. For example, once the Userscript is installed, use the Shortcut or Bookmarklet to turn on **Auto-Open** for a site, and let the Userscript open it from then on.

### Option 1: Apple Shortcut (Recommended)

Recommended for most users. Install it from **[RoutineHub #27329](https://routinehub.co/shortcut/27329/)**.

1. Open **Settings → Apps → Shortcuts → Advanced** and turn on **Allow Running Scripts** *(one-time setup; on iOS/iPadOS 16–17: **Settings → Shortcuts → Advanced**)*.
2. Open **[routinehub.co/shortcut/27329](https://routinehub.co/shortcut/27329/)**, tap **Get Shortcut**, and add it to the Shortcuts app.
3. Open any chapter or webpage in **Safari**, tap **Share**, and choose **Auto-Scroll**.
4. Tap **Always Allow** the first time you run it on each website.
5. Run it again *(or tap **✕**)* to close the toolbar cleanly.

*Tip: Add **Auto-Scroll** to your Share Sheet **Favorites** (**Edit Actions**) for faster access.*

**Built-in weekly update check.** After the toolbar launches, the Shortcut checks whether 7 days have passed since its last check. It keeps the date of that check in `iCloud Drive/Shortcuts/AutoScroll-LastCheck.txt`. If 7+ days have passed, or the file doesn't exist yet, it saves today's date and sends one anonymous request to RoutineHub's public API. If a version other than `2.1.2` is available, you'll see the release notes and a 1-tap **Install Update** button. Nothing about you, your device, or the pages you read is sent. The Shortcuts app may ask you once to allow the connection to `routinehub.co`. Details are in [`PRIVACY.md`](./PRIVACY.md).

### Option 2: 1-Tap Bookmarklet

1. In Safari, open any webpage, tap **Share → Add to Favorites**, and name it **Auto-Scroll**.
2. Open [`bookmarklet.js`](./bookmarklet.js) in this repository and copy its contents with **Copy raw file** (top-right of the file view). It's a single line starting with `javascript:`.
3. Open **Bookmarks → Favorites → Edit**, tap **Auto-Scroll**, replace the address with the copied code, and tap **Done**.
4. On any page, tap **Auto-Scroll** in your Favorites to open the toolbar. Tap it again to close.
   - **iPad:** turn on **Settings → Apps → Safari → Show Favorites Bar** for true 1-tap access.
   - **iPhone:** tap the address bar and your Favorites appear right below it.

*Note: A few websites use a strict Content Security Policy (CSP) that blocks bookmarklets. On those sites, use the [Apple Shortcut](#option-1-apple-shortcut-recommended).*

### Option 3: Safari Userscript (Auto-Open per Site)

Best for frequent readers. The toolbar opens by itself on the reading sites you choose, and stays completely invisible everywhere else.

> **On your iPhone or iPad right now?** Follow the short, step-by-step [**Userscript Setup Guide**](./USERSCRIPT.md). **`Setup Guide ↗`** in the toolbar opens the same page.

**Setup (one time):**

1. Install a free userscript extension from the App Store: **Userscripts** or **Stay**. Open the app once and finish its setup.
2. Open **Settings → Apps → Safari → Extensions** *(iOS/iPadOS 16–17: **Settings → Safari → Extensions**)*, turn the extension on, and allow it on **All Websites**. The script must be able to check whether Auto-Open is on for each site.
3. In Safari, open the raw script URL:
   `https://raw.githubusercontent.com/nexxus61/safari-auto-scroll/main/auto-scroll.user.js`
4. Tap the extensions icon in Safari's address bar, choose **Userscripts** or **Stay**, and confirm **Install**.
5. Reload the pages you already have open. The Userscript only runs on pages that are loaded after it was installed.

**Turn Auto-Open on or off for a site:**

1. Open the toolbar on that site once with the **Shortcut** or the **Bookmarklet**. The userscript stays silent on sites without Auto-Open.
2. Tap **`⋯`** and turn on **Auto-Open**. The speed label briefly shows **`Auto On`**. *(If it reads **`Requires Userscript`**, the Userscript isn't running on this page: see [Troubleshooting](#troubleshooting).)*
3. From now on, the toolbar opens automatically every time you visit that site or move to another chapter.
4. To turn it off, switch **Auto-Open** off again (**`Auto Off`**), or **long-press ✕** (about 0.65 s) to turn it off and close in one step. A normal tap on **✕** only closes the toolbar on the current page.

**Silent Start:**

- **Sites without Auto-Open:** The userscript reads the saved setting for the site and exits right away, without adding any UI or styles or changing the page. All it leaves behind is one silent listener, which only answers when a toolbar opened by the Shortcut or Bookmarklet asks whether the Userscript is installed.
- **Sites with Auto-Open:** The toolbar starts **paused**, so it never scrolls until you press play. The only exception is a page that Auto-Next itself opened less than 15 seconds ago ([Auto-Resume](#auto-next--auto-resume)). If you haven't adjusted anything on that site yet, it appears as a dimmed mini pill. After that, it reopens exactly as you left it (expanded or collapsed, position, speed, layout).

**SPA tracking:** Many reader sites switch chapters without reloading the page. The toolbar detects real page changes (`pathname`) and then pauses, finds the new scroll area, and resets reading progress. `#hash` and `?query` changes are ignored.

**Updates:** The script's `@updateURL` and `@downloadURL` headers point to the raw file above on the `main` branch. Your extension uses them to check for and install new versions, automatically or on request depending on its settings.

---

## Auto-Next & Auto-Resume

Read a whole series hands-free. Tap **`⋯`** and turn on **Auto-Next** for the site (**`Next On`**). It is off by default and saved per site.

**At the end of a chapter:**

1. The toolbar looks for the next chapter: `rel="next"` links first, then the visible link or button that most clearly says so (English and Turkish texts, arrows, and common class / ID names).
2. If it finds one, a small toast counts down from **`Next in 5s`**. Tap **`Now`** to go at once.
3. To stay on the page, tap **`✕`**, touch the page, scroll up, or use any toolbar button. Leaving the tab cancels the countdown too.
4. When the countdown ends, the site's own link is opened in the same tab, as if you had tapped it. If the page grows during the countdown (late-loading images), scrolling continues instead.
5. If there is no safe next link, for example on the last chapter, nothing is clicked and you see the usual **`End`**.

**Auto-Resume:** After an automatic chapter change, scrolling starts again once the new page has had about 1 second to settle. Touch the page, use the toolbar, or go back during that second and it stays paused. Pages you open, refresh, or go back to yourself never start on their own.

**Which version do I need?** It depends on how the site changes chapters:

| The site's chapters open as... | Userscript (with Auto-Open) | Shortcut / Bookmarklet |
| --- | --- | --- |
| **A new page** (full reload; most manhwa sites) | Opens the next chapter, the toolbar reopens by itself, and scrolling resumes | Opens the next chapter, but the toolbar closes with the old page. Open it again to keep reading (within 15 seconds, scrolling resumes by itself) |
| **The same page** (single-page app / SPA) | The toolbar stays open and scrolling resumes | The toolbar stays open and scrolling resumes |

For a fully hands-free series on a normal site, install the [Userscript](#option-3-safari-userscript-auto-open-per-site) and turn on both **Auto-Open** and **Auto-Next**.

**Good to know:** Chapters are told apart by the address path (`/chapter-12`). Sites where only the `?query` or `#hash` part changes end with **`End`**, because such a link can't be safely distinguished from the page you are already on.

---

## Controls & Gestures

| Control | What it does |
| --- | --- |
| **▶ / ❚❚** | Play or pause scrolling. |
| **Double-tap the page** | Play or pause from anywhere, without zooming. |
| **Touch or scroll the page** | Pauses while you scroll manually, then resumes. |
| **Slow · Normal · Fast** | Speed presets: `0.5x`, `1.0x`, `2.0x`. On iPhone in portrait, open **`⋯`** to find them. |
| **`-` / `+` (tap)** | Change the speed by `0.1x` (range `0.1x`–`10.0x`). |
| **`-` / `+` (press and hold)** | Repeat continuously; the repeat speeds up the longer you hold. |
| **Drag the speed label** | Scrub the speed: right = faster, left = slower (vertical layout: up = faster, down = slower). |
| **`⋯`** | Open or close the settings for this site. A blue dot means Auto-Open or Auto-Next is on. |
| **`⋯` → Auto-Open** | Open the toolbar automatically on this site (`Auto On` / `Auto Off`). Without the Userscript it reads `Requires Userscript`, and a tap shows or hides a short setup guide. |
| **`⋯` → Auto-Next** | Go to the next chapter at the end of the page (`Next On` / `Next Off`). |
| **`⋯` → Vertical Layout** | Switch between the vertical and horizontal layouts. |
| **Collapse** | Shrink the toolbar into the mini pill. |
| **Mini pill: ▶ / ❚❚** (top) | Play or pause without opening the toolbar. The progress ring around it shows how far you have read. |
| **Mini pill: expand** (bottom) | Open the full toolbar again. Scrolling continues or stays paused, as it was. |
| **Drag the toolbar's handle / the mini pill** | Move it anywhere on screen. The mini pill can be dragged from either button. |
| **✕ (tap)** | Close the toolbar on this page. |
| **✕ (long-press, ~0.65 s)** | Turn Auto-Open off for this site (`Auto Off`) and close. Without the Userscript it only closes, and your saved choice is kept. |
| **Countdown toast: `Now` / ✕** | Go to the next chapter at once / stay on this page. |

The toolbar and the mini pill dim to 25% after 3.5 seconds of inactivity (not while the settings are open). Touch to bring them back; a tap on a dimmed button works right away.

---

## Privacy

- **No network requests from the page:** The in-page JavaScript ([`auto-scroll.js`](./auto-scroll.js), [`bookmarklet.js`](./bookmarklet.js), and [`auto-scroll.user.js`](./auto-scroll.user.js)) makes **zero** network requests of its own. There are no analytics, telemetry, ads, or cookies. If you turn on Auto-Next, it opens the site's own next-chapter link, like a tap on it would. The **`Setup Guide ↗`** link to [`USERSCRIPT.md`](./USERSCRIPT.md) on GitHub opens only when you tap it.
- **Local settings only:** Preferences (speed, layout, position, collapsed state, Auto-Open, Auto-Next) are stored in the browser's `localStorage`, separately for each website, and never leave your device.
- **Auto-Resume flag:** An automatic chapter change leaves a single-use note in the tab's `sessionStorage`. It is ignored after 15 seconds and never leaves the browser.
- **Apple Shortcut update check:** At most once every 7 days, the Shortcut sends one anonymous `GET` request to RoutineHub's public API to check for a new version. It sends no personal data, browsing history, page URLs, or device identifiers.
- **Userscript updates:** If auto-update is turned on in Userscripts or Stay, the extension may fetch the script from GitHub (`raw.githubusercontent.com`).

Read the full, precise policy, including how to delete all stored data, in **[`PRIVACY.md`](./PRIVACY.md)**.

## Troubleshooting

- **Nothing happens:** Turn off Reader View and make sure JavaScript is on (**Settings → Apps → Safari → Advanced → JavaScript**). For the Shortcut, check that **Allow Running Scripts** is on.
- **Bookmarklet does nothing on one site:** The site probably blocks bookmarklets with a strict CSP. Use the [Apple Shortcut](#option-1-apple-shortcut-recommended) there.
- **Userscript doesn't open the toolbar:** It only opens on sites with Auto-Open. Open the toolbar there once with the Shortcut or Bookmarklet, tap **`⋯`**, turn on **Auto-Open** (`Auto On`), then reload. Also check that the extension is allowed on **All Websites**.
- **Auto-Open says `Requires Userscript`:** The toolbar can't find the Userscript on this page. Follow the [setup guide](./USERSCRIPT.md), then reload the page. If it is already installed, check that the extension is on and allowed on **All Websites**, and install the script again: versions older than 2.1.2 can't be detected. A choice you saved earlier is kept.
- **Where did Pin and Layout go?** Both are in the **`⋯`** settings now, as **Auto-Open** and **Vertical Layout**. Your saved choices are kept.
- **Auto-Next only shows `End`:** The page has no next link the toolbar can safely follow (see [Auto-Next & Auto-Resume](#auto-next--auto-resume)). On the last chapter, this is expected.
- **The next chapter opens, but the toolbar is gone:** The site reloads the page for each chapter. Use the [Userscript](#option-3-safari-userscript-auto-open-per-site) with **Auto-Open** turned on.
- **The screen locks after an automatic chapter change:** Safari may not allow Wake Lock on a new page until you have touched it. Touch the page once and the toolbar asks again.

## Files

- [`auto-scroll.js`](./auto-scroll.js): Full, readable source code, also used inside the Apple Shortcut. This is the only hand-edited source file.
- [`bookmarklet.js`](./bookmarklet.js): Minified single-line bookmarklet for Safari Favorites *(generated)*.
- [`auto-scroll.user.js`](./auto-scroll.user.js): Userscript for **Userscripts** / **Stay** with per-site Auto-Open *(generated)*.
- [`USERSCRIPT.md`](./USERSCRIPT.md): Step-by-step setup guide for the Userscript, opened by **`Setup Guide ↗`**.
- [`scripts/`](./scripts): Build ([`build.mjs`](./scripts/build.mjs)) and test ([`verify.mjs`](./scripts/verify.mjs), [`e2e.mjs`](./scripts/e2e.mjs), [`mutation.mjs`](./scripts/mutation.mjs)) scripts.

## Development

Requires Node.js 18+ (20+ for `npm run e2e`).

```sh
npm install
npm run build    # regenerates bookmarklet.js and auto-scroll.user.js from auto-scroll.js
npm run verify   # syntax, bookmarklet URL safety, userscript headers, runtime and release checks
npm run e2e      # Auto-Open and its setup guide in real Chromium (once before: npx playwright install chromium)
npm run mutation # breaks the Auto-Open code in many small ways and checks that the tests notice each one
```

Edit `auto-scroll.js` only, then run `npm run build` and commit the regenerated files together with it. `npm run verify` fails if they are out of date.

## Legal

- [Privacy Policy](./PRIVACY.md)
- [Terms of Use](./TERMS.md)
- [Changelog](./CHANGELOG.md)
- [MIT License](./LICENSE)

Auto-Scroll for Safari is an independent open-source project and is not affiliated with or endorsed by Apple, RoutineHub, GitHub, Userscripts, or Stay.
