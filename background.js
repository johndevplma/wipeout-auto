// Wipeout Auto — service worker
//
// MV3 service workers can stop at any time, so nothing durable lives in memory:
//   storage.local   `sites`   every site that still has something to clean, with
//                             the time its cleanup is due (see trackSite)
//   storage.session `tabMap`  which site each open tab is on
// A short setTimeout gives prompt cleanups; an alarm backs it up in case the
// worker is stopped first.

importScripts("lib/domain-utils.js", "lib/store.js", "lib/cookies.js");

const Utils = self.WipeoutDomainUtils;
const Store = self.WipeoutStore;
const Cookies = self.WipeoutCookies;

const LOG_CAP = 2000;
const LOG_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const STORAGE_CATEGORIES = [
  "localStorage",
  "indexedDB",
  "cacheStorage",
  "serviceWorkers",
];
const HISTORY_LIMIT = 100000;

const ALARM = "cleanup";
const MIN_ALARM_MS = 30 * 1000; // Chrome's minimum alarm delay
const MAX_TIMER_MS = 25 * 1000; // idle workers are stopped after 30s
const RETRY_MS = 5 * 60 * 1000;
const MAX_TRIES = 3;

// ────────────────────────────────────────────────────────────────────────
// Install / update
// ────────────────────────────────────────────────────────────────────────

async function prepareStorage(isNewInstall) {
  const existing = await chrome.storage.local.get([
    "whitelist", "logs", "flags", "settings",
  ]);
  if (!existing.logs) await chrome.storage.local.set({ logs: [] });
  if (!existing.settings) await Store.updateSettings(() => {});
  if (isNewInstall && !existing.flags) {
    await Store.updateFlags({ initialSweepComplete: false, setupComplete: false });
  }
  // 1.0.0 accepted "www." entries, which never matched anything.
  await Store.updateWhitelist((whitelist) => {
    for (const [entry, meta] of Object.entries(whitelist)) {
      const value = Utils.normalizeEntry(entry);
      if (value === entry) continue;
      delete whitelist[entry];
      whitelist[value] ??= {
        ...meta,
        type: value.startsWith("*.") ? "wildcard" : "apex",
      };
    }
  });
}

// ────────────────────────────────────────────────────────────────────────
// Activity log
// ────────────────────────────────────────────────────────────────────────

// Newest entries go first. Drops entries older than 30 days, then caps at 2000.
function appendLogs(entries) {
  return Store.withLock("logs", async () => {
    const { logs = [] } = await chrome.storage.local.get("logs");
    const now = Date.now();
    const fresh = logs.filter((l) => now - l.timestamp < LOG_MAX_AGE_MS);
    await chrome.storage.local.set({
      logs: [...entries, ...fresh].slice(0, LOG_CAP),
    });
  });
}

function makeLogEntry(fields) {
  const timestamp = Date.now();
  return {
    id: `log_${timestamp}_${Math.random().toString(36).slice(2, 8)}`,
    timestamp,
    ...fields,
  };
}

// ────────────────────────────────────────────────────────────────────────
// Cleanup core
// ────────────────────────────────────────────────────────────────────────

// Origins to clear for a site. browsingData matches origins exactly, so this
// covers http/https, the www variant, and any origin seen in a tab (which is
// how non-default ports such as localhost:3000 are caught).
function buildOrigins(domain, seenOrigins = []) {
  const origins = new Set([`https://${domain}`, `http://${domain}`]);
  if (!Utils.isIpAddress(domain) && domain.includes(".")) {
    origins.add(`https://www.${domain}`);
    origins.add(`http://www.${domain}`);
  }
  for (const origin of seenOrigins) origins.add(origin);
  return [...origins];
}

// Delete history entries whose site passes shouldDelete(cleanupDomain).
async function clearHistory(text, shouldDelete) {
  const results = await chrome.history.search({
    text,
    startTime: 0, // the default is only the last 24 hours
    maxResults: HISTORY_LIMIT,
  });
  const targets = results.filter((item) => {
    const host = Utils.getHostnameFromUrl(item.url);
    return host && shouldDelete(Utils.getCleanupDomain(host));
  });
  await Promise.all(
    targets.map((item) => chrome.history.deleteUrl({ url: item.url })),
  );
}

// Clean one site and log it. Options:
//   overrideWhitelist  use the non-whitelisted profile even if whitelisted
//   seenOrigins        extra origins to clear
//   inUseHosts         other sites whose shared cookies must survive
async function cleanDomain(domain, trigger, opts = {}) {
  const { overrideWhitelist = false, seenOrigins = [], inUseHosts = [] } = opts;
  const whitelist = await Store.getWhitelist();
  const { categories } = await Store.getSettings();

  const match = Utils.getWhitelistMatch(domain, whitelist);
  const forced = overrideWhitelist && match.matched;
  const enabled =
    match.matched && !forced
      ? categories.whitelisted
      : categories.nonWhitelisted;

  const cleared = [];
  const failed = [];
  const counts = { cookies: 0, kept: 0 };

  const attempt = async (names, fn) => {
    try {
      await fn();
      cleared.push(...names);
    } catch (e) {
      console.error(`clearing ${names.join(", ")} failed for`, domain, e);
      failed.push(...names);
    }
  };

  if (enabled.cookies) {
    await attempt(["cookies"], async () => {
      const all = await Cookies.getAll();
      const isWhitelisted = Cookies.whitelistTest(whitelist);
      const own = all.filter((c) => Cookies.belongsTo(c, domain));
      const doomed = own.filter((c) => {
        if (forced && Cookies.isUsedBy(c, domain)) return true;
        if (!categories.whitelisted.cookies && isWhitelisted(c)) return false;
        return !inUseHosts.some((host) => Cookies.isUsedBy(c, host));
      });
      const removed = await Cookies.removeCookies(doomed, all);
      counts.cookies = removed.length;
      counts.kept = own.length - doomed.length;
      if (removed.length < doomed.length) {
        throw new Error(`${doomed.length - removed.length} cookies remain`);
      }
    });
  }

  const storage = STORAGE_CATEGORIES.filter((c) => enabled[c]);
  if (storage.length > 0) {
    await attempt(storage, () =>
      chrome.browsingData.remove(
        { origins: buildOrigins(domain, seenOrigins) },
        Object.fromEntries(storage.map((c) => [c, true])),
      ),
    );
  }

  if (enabled.history) {
    // History search doesn't reliably match punycode names, so list everything.
    const text = domain.includes("xn--") ? "" : domain;
    await attempt(["history"], () => clearHistory(text, (d) => d === domain));
  }

  const entry = makeLogEntry({
    trigger,
    domain,
    whitelistStatus: match.reason,
    categoriesCleared: cleared,
    counts,
  });
  if (forced) entry.override = true;
  if (failed.length > 0) entry.failed = failed;
  await appendLogs([entry]);
  return entry;
}

// ────────────────────────────────────────────────────────────────────────
// Tabs and tracked sites
//
// sites[domain] = {
//   origins,        origins seen in tabs
//   dueAt,          when to clean it, or null while it's open
//   windowClosing,  its last tab went away together with its window
//   cleaned,        whitelisted site already cleaned; kept so that the startup
//                   sweep still knows about it if it leaves the whitelist
//   tries,          failed attempts so far
// }
// ────────────────────────────────────────────────────────────────────────

// Run fn(state) with exclusive access to { tabMap, sites }, then save both.
function withState(fn) {
  return Store.withLock("state", async () => {
    const [{ tabMap = {} }, { sites = {} }] = await Promise.all([
      chrome.storage.session.get("tabMap"),
      chrome.storage.local.get("sites"),
    ]);
    const state = { tabMap, sites };
    const result = await fn(state);
    await Promise.all([
      chrome.storage.session.set({ tabMap: state.tabMap }),
      chrome.storage.local.set({ sites: state.sites }),
    ]);
    return result;
  });
}

// Incognito tabs are ignored everywhere: their data disappears with the window,
// and their sites must not end up in our storage or log.
async function getOpenHosts(excludeTabId) {
  const tabs = await chrome.tabs.query({});
  const hosts = new Set();
  for (const tab of tabs) {
    if (tab.incognito || tab.id === excludeTabId) continue;
    for (const url of [tab.url, tab.pendingUrl]) {
      const host = Utils.getHostnameFromUrl(url);
      if (host) hosts.add(host);
    }
  }
  return [...hosts];
}

function isOpen(domain, openHosts) {
  return openHosts.some((h) => Utils.getCleanupDomain(h) === domain);
}

// Record that a tab is on `url`, which also cancels any pending cleanup.
function trackSite(state, tabId, url) {
  const domain = Utils.getCleanupDomain(Utils.getHostnameFromUrl(url));
  const origins = new Set(state.sites[domain]?.origins);
  origins.add(new URL(url).origin);
  state.sites[domain] = { origins: [...origins], dueAt: null };
  state.tabMap[tabId] = domain;
  return domain;
}

async function rebuildTabMap() {
  await withState(async (state) => {
    state.tabMap = {};
    for (const tab of await chrome.tabs.query({})) {
      if (!tab.incognito && Utils.getHostnameFromUrl(tab.url)) {
        trackSite(state, tab.id, tab.url);
      }
    }
  });
}

// Single-page apps change their URL constantly without leaving the site.
async function isAlreadyTracked(tabId, url) {
  const host = Utils.getHostnameFromUrl(url);
  if (!host) return false;
  const domain = Utils.getCleanupDomain(host);
  const { tabMap = {} } = await chrome.storage.session.get("tabMap");
  if (tabMap[tabId] !== domain) return false;
  const { sites = {} } = await chrome.storage.local.get("sites");
  const site = sites[domain];
  return (
    site?.dueAt === null &&
    !site.cleaned &&
    site.origins.includes(new URL(url).origin)
  );
}

async function onTabUrl(tabId, url) {
  if (await isAlreadyTracked(tabId, url)) return;
  const settings = await Store.getSettings();
  await withState(async (state) => {
    const oldDomain = state.tabMap[tabId];
    const isSite = Boolean(Utils.getHostnameFromUrl(url));
    const newDomain = isSite ? trackSite(state, tabId, url) : null;
    if (!isSite) delete state.tabMap[tabId];

    if (!oldDomain || oldDomain === newDomain) return;
    if (isOpen(oldDomain, await getOpenHosts(tabId))) return;
    // Another site may be a login round trip; a blank page is just leaving.
    const delay = isSite
      ? settings.navigateDelaySeconds
      : settings.autoDelaySeconds;
    schedule(state, oldDomain, delay);
  });
  await armTimer();
}

async function onTabClosed(tabId, windowClosing) {
  const { autoDelaySeconds } = await Store.getSettings();
  await withState(async (state) => {
    const domain = state.tabMap[tabId];
    delete state.tabMap[tabId];
    if (!domain || isOpen(domain, await getOpenHosts(tabId))) return;
    schedule(state, domain, autoDelaySeconds);
    if (windowClosing) state.sites[domain].windowClosing = true;
  });
  await armTimer();
}

function schedule(state, domain, delaySeconds) {
  state.sites[domain] = {
    origins: state.sites[domain]?.origins ?? [],
    dueAt: Date.now() + delaySeconds * 1000,
  };
}

// ────────────────────────────────────────────────────────────────────────
// Running scheduled cleanups
// ────────────────────────────────────────────────────────────────────────

let timer = null;

// Wake up when the next cleanup is due.
async function armTimer() {
  const { sites = {} } = await chrome.storage.local.get("sites");
  const active = (await Store.getStatus()) === "active";
  const due = Object.values(sites)
    .map((s) => s.dueAt)
    .filter((t) => typeof t === "number");

  clearTimeout(timer);
  if (!active || due.length === 0) {
    await chrome.alarms.clear(ALARM);
    return;
  }
  const now = Date.now();
  const next = Math.min(...due);
  const wait = Math.max(0, next - now);
  if (wait <= MAX_TIMER_MS) timer = setTimeout(runDueCleanups, wait);
  await chrome.alarms.create(ALARM, { when: Math.max(next, now + MIN_ALARM_MS) });
}

async function runDueCleanups() {
  await Store.withLock("clean", async () => {
    while ((await Store.getStatus()) === "active") {
      const job = await nextDueSite();
      if (!job) break;
      let ok = false;
      try {
        const entry = await cleanDomain(job.domain, "tab-cleanup", job);
        ok = !entry.failed;
      } catch (e) {
        console.error("cleanup failed for", job.domain, e);
      }
      await finishSite(job, ok);
    }
  });
  await armTimer();
}

function nextDueSite() {
  return withState(async ({ sites }) => {
    const openHosts = await getOpenHosts();
    for (const [domain, site] of Object.entries(sites)) {
      if (typeof site.dueAt !== "number" || site.dueAt > Date.now()) continue;
      if (isOpen(domain, openHosts)) {
        site.dueAt = null;
        continue;
      }
      // Sites still in their grace period keep the cookies they share with
      // this one; whichever is cleaned last removes them.
      const waiting = Object.keys(sites).filter(
        (d) => d !== domain && typeof sites[d].dueAt === "number",
      );
      return {
        domain,
        dueAt: site.dueAt,
        seenOrigins: site.origins,
        inUseHosts: [...openHosts, ...waiting],
      };
    }
    return null;
  });
}

async function finishSite({ domain, dueAt }, ok) {
  const whitelist = await Store.getWhitelist();
  await withState(({ sites }) => {
    const site = sites[domain];
    // If the site was opened again meanwhile, it's tracked afresh: leave it.
    if (!site || site.dueAt !== dueAt) return;
    if (!ok) {
      const tries = (site.tries ?? 0) + 1;
      site.tries = tries;
      site.dueAt = tries < MAX_TRIES ? Date.now() + RETRY_MS : null;
    } else if (Utils.getWhitelistMatch(domain, whitelist).matched) {
      sites[domain] = { origins: site.origins, dueAt: null, cleaned: true };
    } else {
      delete sites[domain];
    }
  });
}

// ────────────────────────────────────────────────────────────────────────
// Startup full sweep
// ────────────────────────────────────────────────────────────────────────

// Cleans every site we know of (from its cookies or from a past visit) that
// isn't whitelisted, then the browser-wide data chosen in settings.
async function fullSweep() {
  const whitelist = await Store.getWhitelist();
  const { categories, sweep } = await Store.getSettings();
  const { flags = {}, sites = {} } = await chrome.storage.local.get([
    "flags",
    "sites",
  ]);
  const enabled = categories.nonWhitelisted;
  const isListed = (d) => Utils.getWhitelistMatch(d, whitelist).matched;

  const cookieCounts = new Map();
  for (const domain of Object.keys(sites)) {
    if (!isListed(domain)) cookieCounts.set(domain, 0);
  }

  const cleared = [];
  const failed = [];
  const attempt = async (names, fn) => {
    try {
      await fn();
      cleared.push(...names);
    } catch (e) {
      console.error(`startup sweep: ${names.join(", ")} failed`, e);
      failed.push(...names);
    }
  };

  // Always list cookies: they also reveal sites with other data to clear.
  await attempt(enabled.cookies ? ["cookies"] : [], async () => {
    const all = await Cookies.getAll();
    const isWhitelisted = Cookies.whitelistTest(whitelist);
    const doomed = all.filter((c) => !isWhitelisted(c));
    const siteOf = (c) => Utils.getCleanupDomain(Cookies.cookieHost(c));
    for (const c of doomed) {
      if (!isListed(siteOf(c))) cookieCounts.set(siteOf(c), 0);
    }
    if (!enabled.cookies) return;
    const removed = await Cookies.removeCookies(doomed, all);
    for (const c of removed) {
      cookieCounts.set(siteOf(c), (cookieCounts.get(siteOf(c)) ?? 0) + 1);
    }
    if (removed.length < doomed.length) {
      throw new Error(`${doomed.length - removed.length} cookies remain`);
    }
  });

  const domains = [...cookieCounts.keys()];
  const storage = STORAGE_CATEGORIES.filter((c) => enabled[c]);
  if (domains.length > 0 && storage.length > 0) {
    await attempt(storage, () =>
      chrome.browsingData.remove(
        {
          origins: domains.flatMap((d) => buildOrigins(d, sites[d]?.origins)),
        },
        Object.fromEntries(storage.map((c) => [c, true])),
      ),
    );
  }

  const siteFields = { categoriesCleared: [...cleared] };
  if (failed.length > 0) siteFields.failed = [...failed];
  const entries = [];
  if (flags.initialSweepComplete === false) {
    // The first sweep can touch hundreds of sites: log one summary line.
    const total = [...cookieCounts.values()].reduce((a, b) => a + b, 0);
    entries.push(
      makeLogEntry({
        trigger: "startup-initial",
        domain: "<full-sweep>",
        whitelistStatus: "n/a",
        counts: { cookies: total },
        ...siteFields,
      }),
    );
  } else {
    for (const [domain, cookies] of cookieCounts) {
      entries.push(
        makeLogEntry({
          trigger: "startup-sweep",
          domain,
          whitelistStatus: "not-whitelisted",
          counts: { cookies },
          ...siteFields,
        }),
      );
    }
  }
  const sitesOk = failed.length === 0;

  // Browser-wide data.
  cleared.length = 0;
  failed.length = 0;
  const global = ["cache", "downloads", "formData"].filter((c) => sweep[c]);
  const keepListedHistory = !categories.whitelisted.history;
  if (sweep.history && !keepListedHistory) global.push("history");
  if (global.length > 0) {
    await attempt(global, () =>
      chrome.browsingData.remove(
        {},
        Object.fromEntries(global.map((c) => [c, true])),
      ),
    );
  }
  if (sweep.history && keepListedHistory) {
    await attempt(["history"], () => clearHistory("", (d) => !isListed(d)));
  }
  if (cleared.length + failed.length > 0) {
    const entry = makeLogEntry({
      trigger: "startup-sweep",
      domain: "<global>",
      whitelistStatus: "n/a",
      categoriesCleared: [...cleared],
      counts: { cookies: 0 },
    });
    if (failed.length > 0) entry.failed = [...failed];
    entries.push(entry);
  }
  await appendLogs(entries);

  if (!sitesOk) return;
  await Store.updateFlags({ initialSweepComplete: true });
  const swept = new Set(domains);
  await withState(async (state) => {
    const openHosts = await getOpenHosts();
    for (const domain of Object.keys(state.sites)) {
      if (swept.has(domain) && !isOpen(domain, openHosts)) {
        delete state.sites[domain];
      }
    }
  });
}

async function onBrowserStartup() {
  await rebuildTabMap();
  await updateBadge();
  if ((await Store.getStatus()) !== "active") return;

  const { fullSweepEnabled } = await Store.getSettings();
  if (fullSweepEnabled) {
    await Store.withLock("clean", fullSweep);
  } else {
    // Quitting the browser closes its windows. Without the sweep, sites that
    // were open at that moment are meant to survive the restart.
    await withState(({ sites }) => {
      for (const site of Object.values(sites)) {
        if (!site.windowClosing) continue;
        site.dueAt = null;
        delete site.windowClosing;
      }
    });
  }
  await armTimer();
}

// ────────────────────────────────────────────────────────────────────────
// Toolbar badge
// ────────────────────────────────────────────────────────────────────────

async function updateBadge() {
  const status = await Store.getStatus();
  const text = { setup: "!", paused: "II", active: "" }[status];
  const title = {
    setup: "Wipeout Auto — finish setup to start cleaning",
    paused: "Wipeout Auto — paused",
    active: "Wipeout Auto",
  }[status];
  await chrome.action.setBadgeBackgroundColor({ color: "#603cfc" });
  await chrome.action.setBadgeText({ text });
  await chrome.action.setTitle({ title });
}

// ────────────────────────────────────────────────────────────────────────
// Listeners
// ────────────────────────────────────────────────────────────────────────

chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  await prepareStorage(reason === "install");
  await rebuildTabMap();
  await updateBadge();
  await armTimer();
  if (reason === "install" && (await Store.getStatus()) === "setup") {
    await chrome.tabs.create({ url: "welcome.html" });
  }
});

chrome.runtime.onStartup.addListener(onBrowserStartup);

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id || msg?.action !== "cleanDomain") return;
  // Accept a bare hostname only.
  if (Utils.getHostnameFromUrl(`http://${msg.domain}/`) !== msg.domain) return;
  Store.withLock("clean", async () => {
    const { sites = {} } = await chrome.storage.local.get("sites");
    return cleanDomain(msg.domain, "manual-clean", {
      overrideWhitelist: Boolean(msg.overrideWhitelist),
      seenOrigins: sites[msg.domain]?.origins,
    });
  })
    .then((entry) => sendResponse({ ok: true, entry }))
    .catch((err) => sendResponse({ ok: false, error: String(err) }));
  return true; // keep the message channel open for the async response
});

chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  if (!changeInfo.url || tab.incognito) return;
  await onTabUrl(tabId, changeInfo.url);
});

chrome.tabs.onRemoved.addListener((tabId, info) =>
  onTabClosed(tabId, info.isWindowClosing),
);

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === ALARM) await runDueCleanups();
});

// Pausing, resuming or finishing setup changes whether cleanups may run.
chrome.storage.onChanged.addListener(async (changes, area) => {
  if (area !== "local" || !(changes.paused || changes.flags)) return;
  await updateBadge();
  await armTimer();
});
