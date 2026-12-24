# Wipeout Auto

A Chromium-based browser extension that automatically clears browsing data when you leave a site or restart your browser. Whitelist domains where you want to stay logged in.

> Inspired by [Cookie AutoDelete](https://github.com/Cookie-AutoDelete/Cookie-AutoDelete) (CAD), which is no longer maintained for Chromium MV3. Wipeout Auto keeps the parts of CAD I loved — auto-clean on tab close, whitelist to stay logged in, manual clean now, activity log — and adds per-category controls beyond cookies (localStorage, IndexedDB, cacheStorage, service workers, history), separate cleanup profiles for whitelisted vs non-whitelisted domains, and a browser-restart full sweep. It's MV3-native.

## What it does

- **Per-site cleanup on leave.** When the last tab on a site closes, Wipeout Auto clears its cookies, local storage, IndexedDB, cache storage, service workers, and history entries after 5 seconds. If the tab goes to another site instead, it waits 5 minutes, so signing in or paying elsewhere doesn't wipe the site you came from. Both delays are configurable.
- **Whitelist to stay logged in.** Whitelisted domains keep their cookies / localStorage / IndexedDB so you don't lose login state. Cache, service workers, and history are still cleared.
- **Wildcard whitelist entries.** Add `*.example.com` to cover the apex `example.com` and every subdomain (`mail.`, `accounts.`, etc.). The leading dot prevents lookalike matches like `evilexample.com`.
- **Shared cookies are safe.** Cleaning `blog.example.com` keeps the cookies that a whitelisted or still-open `mail.example.com` needs.
- **Full sweep on browser startup.** Optionally cleans all non-whitelisted sites, plus the browser's cache, downloads list, form data, and history (each can be turned off).
- **Pause.** Stop automatic cleaning from the popup and resume when you're ready.
- **Activity log.** Every cleanup is logged with the trigger, domain, whitelist status, categories cleared, and cookie count. Capped at 2000 entries; entries older than 30 days auto-purge.

## Install

### Chrome Web Store

**[Install Wipeout Auto](https://chromewebstore.google.com/detail/wipeout-auto/kblhjdaihhndeopjipabdacngnbglbmp)** — click **Add to Chrome** and confirm the permissions prompt.

### Unpacked (developer install)

1. Clone or download this repository.
2. Open `chrome://extensions/` in Chrome (or any Chromium browser — Edge, Brave, Arc).
3. Toggle **Developer mode** on (top right).
4. Click **Load unpacked**.
5. Select the `wipeout-auto/` folder.

The Wipeout Auto icon appears in the toolbar. Click it to whitelist the current site or run an immediate cleanup. Right-click the icon → **Options** for full settings.

## Using it

### Popup (toolbar icon)

- **Keep me logged in** whitelists the whole site in one click. **Choose exactly what to whitelist** offers the exact host and narrower or wider wildcards.
- **Clean Now** clears the current site immediately. If the site is whitelisted, you'll get a confirmation prompt — proceeding overrides the whitelist for that single cleanup.
- "Last cleaned for <site>" line shows the most recent cleanup timestamp.
- **Pause cleaning** stops automatic cleaning. Sites you close meanwhile are cleaned when you resume.
- **Open Settings** opens the full settings page.

### Settings page

- **Whitelist:** add, remove, or review whitelisted domains. Apex (`example.com`) and wildcard (`*.example.com`) are stored as separate entries. **Export** / **Import** buttons let you back up the whitelist as a plain JSON array of strings, e.g. `["*.google.com", "github.com"]`.
- **Advanced settings:**
  - **Auto-cleanup delay** (0–3600 seconds, default 5) after a site's last tab closes. Reopening the site in time cancels the cleanup.
  - **Delay when changing sites** (0–3600 seconds, default 300) after a tab goes to another site.
  - **Categories to clear**, separately for non-whitelisted vs whitelisted domains. Defaults: non-whitelisted clears everything; whitelisted preserves cookies / localStorage / IndexedDB.
  - **Browser startup full sweep** toggle, with separate toggles for the cache, downloads list, form data, and history.
  - **Reset to defaults** button restores the original advanced settings.
- **Activity log** with relative timestamps (hover for absolute), trigger, domain, whitelist status, categories cleared, and cookie count. Filter by domain.

## Known limitations

- **Cache, downloads, and form data are only cleared at startup**, for the whole browser.
- **Embedded sites' storage.** The startup sweep finds sites by their cookies and by the tabs you had open. Local storage left by an embedded third party that sets no cookies isn't found.
- **Shared-suffix detection is approximate.** Extensions can't read Chrome's Public Suffix List, so names like `co.uk` and `github.io` are recognized from a built-in list.
- **Incognito is ignored.** Chrome clears it when the window closes.
- Requires Chrome 120 or later.

## Files

- `manifest.json` — MV3 manifest.
- `background.js` — service worker. Handles event listeners, cleanup logic, message bus, full sweep, scheduling.
- `lib/domain-utils.js` — URL parsing, wildcard matching, input validation.
- `lib/store.js` — defaults, settings, whitelist, and pause state, with locking.
- `lib/cookies.js` — decides which cookies a site owns or shares, and deletes them.
- `welcome.html` / `welcome.js` — first-run setup.
- `popup.html` / `popup.js` / `popup.css` — toolbar popup.
- `settings.html` / `settings.js` / `settings.css` — full settings page.
- `icons/` — placeholder icons (16/48/128 px).

## Tests

Needs Node 20 or later; nothing to install.

- `npm test` runs the logic against a fake of Chrome's API.
- `npm run test:chrome` runs the extension in your installed Chrome with a throwaway profile (about 40 seconds). Set `CHROME_PATH` for another Chromium browser.

## Documentation

Full user docs live in the [GitHub Wiki](https://github.com/johndevplma/wipeout-auto/wiki) — installation, whitelist semantics (apex vs. wildcard, ccTLDs), category reference, settings, activity log, and FAQ. The source for the wiki is in [`wiki/`](wiki/).

## Privacy

Wipeout Auto runs entirely locally. No telemetry, no analytics, no network requests. All data (whitelist, settings, logs) lives in `chrome.storage.local` on your machine. See [PRIVACY.md](PRIVACY.md) for the full policy.

## Publishing to the Chrome Web Store

The repo is structured for direct upload — no build step.

1. **Bundle the extension.** `npm run zip` creates `wipeout-auto-<version>.zip` with only the files the extension needs.
2. **Create a developer account** at <https://chrome.google.com/webstore/devconsole> ($5 one-time fee).
3. **Upload the zip** as a new item.
4. **Fill in the listing:**
   - Detailed description (use this README as a starting point).
   - At least one 1280×800 or 640×400 screenshot of the popup or settings page.
   - 128×128 store icon (`icons/icon-128.png` works as a starting point — replace with a higher-fidelity version before launch).
   - Privacy policy URL — paste the URL where you host `PRIVACY.md` (GitHub raw URL works).
   - Single purpose: "Automatically clear browsing data when leaving a site, with a configurable whitelist."
   - Permission justifications — copy the table from `PRIVACY.md`.
5. **Submit for review.** First-time reviews can take several days.
