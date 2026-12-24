# Privacy Policy — Wipeout Auto

_Last updated: 2026-12-24_

Wipeout Auto is a browser extension that automatically clears local browsing data on your device. To do that, it handles some information about the sites you visit. **That information stays on your device: it is never transmitted, sold, or shared.** This document explains what the extension stores and reads, and why each browser permission is required.

## What Wipeout Auto stores

The extension stores the following data locally on your device, using `chrome.storage.local` and `chrome.storage.session`:

- **Whitelist** — the list of domains and wildcard patterns you have whitelisted.
- **Settings** — your auto-cleanup delay, category preferences, startup-sweep options, pause state, and theme preference.
- **Activity log** — up to 2,000 entries describing each cleanup action (timestamp, domain, what was cleared, cookie count). Entries older than 30 days are automatically purged.
- **Sites to clean** — the sites you have visited that haven't been cleaned yet, with their web origins and the time their cleanup is due. This lets a cleanup still happen after a browser restart. A site is removed from this list once it is cleaned; whitelisted sites stay on it. Incognito sites are never recorded.
- **Tab → domain map** — an in-memory map (not persisted across browser restarts) used to detect when a domain's last tab is closed.

This data never leaves your device. Wipeout Auto makes no network requests of its own, and its pages' security policy blocks them.

## What Wipeout Auto reads

- **Web history** — the addresses of your open tabs, to know when you leave a site, and your browser history, to find the entries to delete. Only site names and origins (such as `https://example.com`) are stored, as described above, never full page addresses.
- **Cookies** — which cookies a site has, to count them and to decide which to delete or keep. This includes login cookies. Chrome provides cookie values along with this information; the extension never uses, stores, or logs them.

## What Wipeout Auto does NOT do

- No analytics, telemetry, or advertising
- No reading of page content, passwords, or what you type into websites
- No sending of your data to the developer or anyone else
- No third-party services, SDKs, or tracking scripts

## Limited Use

Wipeout Auto's use of user data complies with the [Chrome Web Store User Data Policy](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq), including the Limited Use requirements. Data is used only to clear browsing data and show you what was cleared. It is not transferred to anyone, used for advertising, or read by any person other than you.

## Permissions used

Wipeout Auto requests the following browser permissions, each strictly required for its core functionality:

| Permission | Why it's needed |
|---|---|
| `storage` | Save your whitelist, settings, and activity log on your device. |
| `tabs` | Detect when the last tab on a domain is closed or navigates away, which is the trigger for per-domain cleanup. |
| `browsingData` | Clear local storage, IndexedDB, cache, service workers, form data, and the downloads list — the actual cleanup operation. |
| `cookies` | Count and delete a site's cookies individually, so cookies shared with a whitelisted site can be kept. |
| `history` | Find and delete history entries for the sites being cleaned. The extension does not read your history for any other purpose. |
| `alarms` | Run a cleanup when its delay ends, even if Chrome has put the extension to sleep. |
| `<all_urls>` (host permission) | Required by the APIs above to operate on any site you visit. The extension never injects code into web pages. |

## Local-only by design

Wipeout Auto is intentionally a fully local extension:

- No background server, no cloud sync, no account required
- No update telemetry beyond what Chrome itself sends to the Web Store
- The full source code is published; you can inspect or build it yourself

## Data deletion

To delete all data Wipeout Auto has stored, simply uninstall the extension from `chrome://extensions/`. Chrome removes all extension storage automatically.

You can also clear the activity log at any time from the settings page.

## Contact

For questions or issues, please open an issue on the project's GitHub repository.

## Changes to this policy

Any future changes to this policy will be reflected in this file. Significant changes will be noted in the extension's release notes on the Chrome Web Store.
