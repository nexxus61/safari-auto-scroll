# Userscript Setup Guide

With the free **Userscript**, the Auto-Scroll toolbar opens by itself on the reading sites you choose (**Auto-Open**). It also keeps scrolling after a chapter change on sites that load a new page for each chapter (**Auto-Resume**). You only set it up once.

## 1. Install the Userscript (iPhone & iPad)

1. **Get the extension.** Install **Userscripts** or **Stay** from the App Store. Both are free. Open the app once and finish its setup.
2. **Turn it on.** Open **Settings → Apps → Safari → Extensions** *(iOS/iPadOS 16–17: **Settings → Safari → Extensions**)*, choose the extension, turn it on, and allow it on **All Websites**.
3. **Open the script in Safari:** [**auto-scroll.user.js**](https://raw.githubusercontent.com/nexxus61/safari-auto-scroll/main/auto-scroll.user.js)

   Reading this in the GitHub app? Copy the address and paste it into Safari:

   ```text
   https://raw.githubusercontent.com/nexxus61/safari-auto-scroll/main/auto-scroll.user.js
   ```

4. **Install it.** Tap the extensions icon in Safari's address bar, choose **Userscripts** or **Stay**, and confirm **Install**.
5. **Reload the pages you already have open.** The Userscript only runs on pages that are loaded after it was installed.

## 2. Turn on Auto-Open for a site

1. Open the site in Safari and open the toolbar once with the [Shortcut](./README.md#option-1-apple-shortcut-recommended) or the [Bookmarklet](./README.md#option-2-1-tap-bookmarklet).
2. Tap **`⋯`** and turn on **Auto-Open**. The speed label briefly shows **`Auto On`**.
3. Reading a series? Turn on **Auto-Next** as well. At the end of a chapter, the next one opens, the toolbar comes back by itself, and scrolling continues.

That's it. From now on the toolbar opens on every visit to that site. It starts paused, so press play when you are ready. To stop this, turn **Auto-Open** off again, or long-press **✕**.

## If it still says `Requires Userscript`

- **Reload the page.** Pages that were open before you installed or turned on the Userscript don't have it yet.
- **Check the extension.** It must be turned on and allowed on **All Websites** (section 1, step 2).
- **Install the script again** (section 1, steps 3–5). The toolbar can't detect a Userscript older than version 2.1.2.

## On a computer

The toolbar is made for iPhone and iPad, but the Userscript also runs in desktop browsers:

1. Install **Tampermonkey** or **Violentmonkey** from your browser's extension store.
2. Open [**auto-scroll.user.js**](https://raw.githubusercontent.com/nexxus61/safari-auto-scroll/main/auto-scroll.user.js) and confirm **Install**.
3. Reload the page, open the toolbar once with the [Bookmarklet](./README.md#option-2-1-tap-bookmarklet), and turn on **Auto-Open** in **`⋯`**.

If the script doesn't run in Chrome or Edge, open the extension's details page and turn on **Allow User Scripts**.

---

More: [README](./README.md) · [Auto-Next & Auto-Resume](./README.md#auto-next--auto-resume) · [Troubleshooting](./README.md#troubleshooting) · [Privacy](./PRIVACY.md)
