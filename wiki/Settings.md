# Settings

Open the settings page from the popup (**Open Settings**) or by right-clicking the toolbar icon → **Options**.

## Appearance

Theme picker: **System**, **Light**, **Dark**. "System" follows your operating system's appearance.

## Auto-cleanup delay

The grace period between a site's last tab closing and its cleanup. Reopening the site in time cancels it. Pending cleanups survive a browser restart.

- Range: **0–3600 seconds**, default **5 seconds**

## Delay when changing sites

The grace period when a tab goes from one site to another. It's longer so you can sign in or pay on another site and come back.

- Range: **0–3600 seconds**, default **300 seconds**

## Categories to clear

Two columns, each with toggles for the six [storage categories](Categories):

- **Non-whitelisted domains** — applied to any domain not on the whitelist.
- **Whitelisted domains** — applied to domains that match a whitelist entry.

Defaults are described in [Categories](Categories).

## Browser startup full sweep

When enabled, every browser startup triggers a sweep:

1. Find every site you have cookies for or have visited since it was last cleaned.
2. Clean each one that isn't whitelisted, using the **non-whitelisted** category profile.
3. Clear the browser-wide data you left ticked: HTTP cache, downloads list, form data, and history.

The first sweep after install writes one summary entry to the activity log.

With the toggle off, sites that were open when you quit the browser are left alone.

Disable this toggle if you only want per-tab cleanups and no startup pass.

## Pausing

**Pause cleaning** in the popup stops all automatic cleaning, and the icon shows **II**. Sites you close meanwhile are cleaned when you resume. **Clean Now** still works.

## Reset to defaults

Restores the delays, startup-sweep options, and category toggles to their defaults. **Theme is not reset** (it's stored separately) and the **whitelist is not touched**.

## Where settings are stored

All settings live in `chrome.storage.local`:

- `whitelist` — your whitelisted domains
- `settings` — delays, startup-sweep options, category toggles
- `theme` — appearance preference
- `logs` — the activity log
- `sites` — sites waiting to be cleaned
- `paused` — whether automatic cleaning is paused
- `flags` — first-run state

Uninstalling the extension deletes all of this. Use the [whitelist export](Whitelist#import--export-json) before uninstalling if you want to keep your list.
