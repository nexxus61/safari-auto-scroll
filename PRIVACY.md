# Privacy Policy

**Auto-Scroll for Safari**, version 2.1.1. Effective date: **December 25, 2026**.

This policy explains exactly what Auto-Scroll for Safari stores and which network requests it makes. It covers the three ways to run it: the core script (`auto-scroll.js` / `bookmarklet.js`), the Apple Shortcut on RoutineHub, and the Safari Userscript (`auto-scroll.user.js`).

**Short version:** The toolbar runs entirely on your device and collects nothing. The only network requests are (1) the Apple Shortcut's anonymous update check, at most once every 7 days, and (2) script updates that your userscript extension may fetch from GitHub, if you turned that on. If you turn on Auto-Next for a site, Safari also opens that site's next chapter for you, like a tap on its link. The toolbar's one link to GitHub, **`Setup Guide ↗`**, opens only when you tap it.

## At a Glance

| Component | Network requests | What it stores, and where |
| --- | --- | --- |
| Core script: [`auto-scroll.js`](./auto-scroll.js) and [`bookmarklet.js`](./bookmarklet.js) | **None** | Toolbar preferences in the website's `localStorage` (per site); a single-use, 15-second Auto-Resume flag in `sessionStorage` (only when Auto-Next changes chapters) |
| [Apple Shortcut (RoutineHub #27329)](https://routinehub.co/shortcut/27329/) | One anonymous `GET` to RoutineHub, **at most once every 7 days** | The date of the last update check in `iCloud Drive/Shortcuts/AutoScroll-LastCheck.txt` |
| Safari Userscript: [`auto-scroll.user.js`](./auto-scroll.user.js) | **None from the script itself.** Your extension may fetch updates from GitHub. | Same as the core script |

There is no server, account, cookie, analytics, telemetry, advertising, crash reporting, or fingerprinting in any component. The author receives no data from you.

## 1. Core Script (`auto-scroll.js` and `bookmarklet.js`)

The core script runs 100% locally in Safari, on the page you are reading. The Apple Shortcut runs this same script, and the Userscript contains it.

- **Zero network requests.** The script never calls `fetch`, `XMLHttpRequest`, `WebSocket`, `sendBeacon`, or any other network API. It doesn't load images, fonts, or other remote resources. Its code contains only two URLs: the SVG namespace identifier `http://www.w3.org/2000/svg`, which is a fixed name used to draw icons and is never requested, and the address of the setup guide described next. The repository's `npm run verify` checks automatically that the shipped files contain no network APIs and no other URLs.
- **One link, opened only by you.** If you tap **Auto-Open** while the Userscript isn't running on the page, the toolbar shows a short note with a **`Setup Guide ↗`** link to this project's setup guide on GitHub (`https://github.com/nexxus61/safari-auto-scroll/blob/main/USERSCRIPT.md`). Showing the note loads nothing. Only if you tap the link does Safari open that page in a new tab, like any other link. It is opened without a referrer, so GitHub isn't told which page you came from. **GitHub's privacy policy** applies to your visit there.
- **No analytics, telemetry, or personal data.** The script does not collect or transmit the page's content, your browsing history, or anything that identifies you or your device. What the optional Auto-Next feature looks at and keeps for a moment is described below, and it stays on your device.
- **Auto-Next opens the site's own link.** Auto-Next is off by default. If you turn it on for a site, then at the end of a chapter the script looks through the page's links and buttons, on your device, for the one that leads to the next chapter, and opens it after a 5-second countdown you can cancel. Safari then loads that page as if you had tapped the link yourself. Links to other websites are never followed, and nothing about the page is sent anywhere. The only thing kept is the short-lived flag described below.
- **Local preferences only.** Settings are saved in the browser's `localStorage` under a single key, `mwAutoScroll.v1`. `localStorage` is per origin, so each website has its own separate record. The record contains only:

  | Field | Meaning |
  | --- | --- |
  | `v` | Format version of the record |
  | `speed`, `profile` | Scroll speed and the selected preset (Slow / Normal / Fast) |
  | `x`, `y` | Position of the toolbar (or mini pill) on screen |
  | `collapsed` | Whether the toolbar is collapsed into the mini pill |
  | `layout` | Horizontal, vertical, or automatic layout |
  | `autoOpen` | Auto-Open switch for the site, used by the Userscript |
  | `autoNext` | Auto-Next switch for the site (added in v2.1.0; off by default) |
  | `hasCustomized` | Whether you have adjusted the toolbar on this site, used by Silent Start |

- **One short-lived Auto-Resume flag.** Right before Auto-Next opens the next chapter, the script writes one item to the browser's `sessionStorage` under the key `mwAutoScroll.resume`, so the next page knows it may continue scrolling. It contains only:

  | Field | Meaning |
  | --- | --- |
  | `ts` | The time of the automatic chapter change |
  | `from` | The path of the chapter that was just left (for example `/series/chapter-12`), so scrolling never resumes on the same page in a loop |

  The flag is used once: the next page's toolbar deletes it as soon as it reads it. It is valid for **15 seconds** and is ignored after that. If the toolbar doesn't open on the next page, the expired flag is deleted the next time the toolbar opens on that site in that tab, or by Safari when you close the tab. `sessionStorage` belongs to a single tab and website. The flag never leaves the browser, and it is not written at all unless Auto-Next changes chapters.
- **No cookies or IndexedDB** are used, and `sessionStorage` holds nothing but this flag.
- **Good to know:** Because `localStorage` belongs to the website you are on, that website's own scripts could technically read this key, and the Auto-Resume flag while it exists. They contain only the fields listed above: your toolbar preferences for that website, and the path of a page that the website itself served. In **Private Browsing**, Safari discards this data when you close your private tabs.

## 2. Apple Shortcut (RoutineHub #27329)

The Shortcut ([routinehub.co/shortcut/27329](https://routinehub.co/shortcut/27329/)) runs the core script on the current Safari page with the **Run JavaScript on Webpage** action. Everything in Section 1 applies. In addition, the Shortcut has a built-in weekly update check:

- **One local file.** The Shortcut stores one file in your iCloud Drive, `Shortcuts/AutoScroll-LastCheck.txt`. It contains only the date of the last update check in ISO 8601 format (for example `2026-12-21`). Like any file in iCloud Drive, Apple syncs it under Apple's own privacy policy.
- **At most one request every 7 days.** After launching the toolbar, the Shortcut reads that date. If 7 or more days have passed, or the file doesn't exist yet, it updates the date and sends one `GET` request to RoutineHub's public API:

  `https://routinehub.co/api/v1/shortcuts/27329/versions/latest`

  If the latest version reported by RoutineHub differs from `2.1.1`, the Shortcut shows the release notes and an **Install Update** option. That option opens `https://routinehub.co/download/[id]` only if you tap it, where `[id]` is the download ID returned by RoutineHub.
- **Nothing about you is sent.** The request contains no personal information, browsing history, page URLs, page content, settings, or device identifiers. Its URL is the same for every user. Like any HTTP request, it reaches RoutineHub's servers with standard network information, such as your IP address and the Shortcuts app's default user-agent string. **RoutineHub's own privacy policy** applies to how RoutineHub handles that request.
- **You stay in control.** You can open the Shortcut in the **Shortcuts** app at any time to inspect the update-check actions, or remove them. The toolbar works the same without them.

## 3. Safari Userscript (`auto-scroll.user.js`)

The Userscript is the core script plus a small guard, and it runs 100% locally.

- **Sites without Auto-Open:** On every page, the script reads only its own `mwAutoScroll.v1` key from `localStorage`. If Auto-Open isn't turned on for that site, it stops immediately, without looking at `sessionStorage`. It adds no UI, elements, or styles, stores nothing, and makes no changes to the page.
- **One presence signal:** On every page, the script also leaves one event listener on the page's `document`. It does nothing by itself. When you open the toolbar with the Shortcut or the bookmarklet, the toolbar asks "is the Userscript here?" with an event inside the page (`safari-auto-scroll:ping`). The listener answers by cancelling that event and sending one back (`safari-auto-scroll:pong`). That is how the toolbar knows whether **Auto-Open** can work. Both events carry no data, change nothing on the page, and never leave it. A website that knows these events could ask the same question, or notice the answer, and would learn only that the Userscript is installed.
- **Sites with Auto-Open:** It opens the toolbar exactly as described in Section 1. No network requests, the same local preferences, and the same Auto-Resume flag.
- **Script updates from GitHub:** The script's metadata contains `@updateURL` and `@downloadURL` headers pointing to
  `https://raw.githubusercontent.com/nexxus61/safari-auto-scroll/main/auto-scroll.user.js`.
  If auto-update is turned on in your Safari extension (for example **Userscripts** or **Stay**), the **extension** may periodically fetch the script from GitHub to check for a new version. Those requests are made by the extension, not by the toolbar. **GitHub's privacy policy** applies to them.
- **Extension permissions:** The Userscript must run on all websites to check whether Auto-Open is on for each one, so the extension asks for access to **All Websites**. That permission belongs to the extension, and the extension developer's privacy policy applies to the extension itself.

## Third-Party Services

Auto-Scroll for Safari is not affiliated with any of the services below. Each one handles data under its own privacy policy:

- **RoutineHub:** hosts the Shortcut and answers the weekly update check.
- **GitHub:** hosts this repository, including the setup guide that **`Setup Guide ↗`** opens, and serves the userscript file and its updates (`raw.githubusercontent.com`).
- **Apple:** Safari, the Shortcuts app, and iCloud Drive.
- **Userscripts / Stay:** third-party Safari extensions that run the Userscript.

## How to Delete Your Data

- **Turn off Auto-Open or Auto-Next only:** Tap **`⋯`** on the toolbar and switch it off. Long-pressing **✕** also turns Auto-Open off.
- **Auto-Resume flag:** Nothing to do. It is used once, expires after 15 seconds, and is gone at the latest when you close the tab.
- **Toolbar preferences (all sites):** Open **Settings → Apps → Safari → Clear History and Website Data**. This also clears your browsing history and all other website data.
- **Toolbar preferences (one site):** Open **Settings → Apps → Safari → Advanced → Website Data**, find the site, and delete it. This also removes that site's other stored data.
- **Update-check file:** In the **Files** app, open **iCloud Drive → Shortcuts** and delete `AutoScroll-LastCheck.txt`. The Shortcut creates it again on its next run unless you remove the update-check actions or the Shortcut.
- **Remove the software:** Delete the Shortcut in the Shortcuts app, remove the bookmark from your Favorites, and delete the Userscript in Userscripts or Stay.

On iOS/iPadOS 16–17, the Safari settings are under **Settings → Safari** instead of **Settings → Apps → Safari**.

## Children's Privacy

Auto-Scroll for Safari collects no personal information from anyone, including children.

## Changes to This Policy

If a future version changes what is stored or which requests are made, this policy will be updated in the same release and noted in the [Changelog](./CHANGELOG.md). The effective date at the top shows the latest revision. The full history is available in this repository's commit log.

## Contact

Questions or concerns? Open an issue at [github.com/nexxus61/safari-auto-scroll/issues](https://github.com/nexxus61/safari-auto-scroll/issues).
