// Shared storage access: defaults, settings, whitelist and pause state.
// Loaded by the service worker and by every extension page.
//
// Reads-then-writes go through navigator.locks, which is shared between the
// service worker and the pages, so concurrent updates can't drop each other.

(function () {
  const DEFAULT_SETTINGS = {
    // Grace period after the last tab on a site closes.
    autoDelaySeconds: 5,
    // Longer grace period when a tab goes to another site, so a round trip to
    // a login or payment provider doesn't wipe the site you came from.
    navigateDelaySeconds: 300,
    fullSweepEnabled: true,
    categories: {
      nonWhitelisted: {
        cookies: true,
        localStorage: true,
        indexedDB: true,
        cacheStorage: true,
        serviceWorkers: true,
        history: true,
      },
      whitelisted: {
        cookies: false,
        localStorage: false,
        indexedDB: false,
        cacheStorage: true,
        serviceWorkers: true,
        history: true,
      },
    },
    // Browser-wide data cleared by the startup sweep.
    sweep: { cache: true, downloads: true, formData: true, history: true },
  };
  const MAX_DELAY_SECONDS = 3600;

  function withLock(name, fn) {
    return navigator.locks.request(`wipeout-${name}`, fn);
  }

  function clampDelay(value, fallback) {
    const n = Number(value ?? fallback);
    if (!Number.isFinite(n) || n < 0) return 0;
    return Math.min(n, MAX_DELAY_SECONDS);
  }

  // Fill in anything missing, so settings saved by older versions keep working.
  function normalizeSettings(stored = {}) {
    const d = DEFAULT_SETTINGS;
    const nonWhitelisted = {
      ...d.categories.nonWhitelisted,
      ...stored.categories?.nonWhitelisted,
    };
    return {
      ...d,
      ...stored,
      autoDelaySeconds: clampDelay(stored.autoDelaySeconds, d.autoDelaySeconds),
      navigateDelaySeconds: clampDelay(
        stored.navigateDelaySeconds,
        d.navigateDelaySeconds,
      ),
      categories: {
        nonWhitelisted,
        whitelisted: {
          ...d.categories.whitelisted,
          ...stored.categories?.whitelisted,
        },
      },
      // 1.0.0 had no sweep options: someone who turned History off there
      // shouldn't have it cleared at startup either.
      sweep: { ...d.sweep, history: nonWhitelisted.history, ...stored.sweep },
    };
  }

  async function getSettings() {
    const { settings } = await chrome.storage.local.get("settings");
    return normalizeSettings(settings);
  }

  // mutate(settings) edits the object in place.
  function updateSettings(mutate) {
    return withLock("settings", async () => {
      const settings = await getSettings();
      mutate(settings);
      await chrome.storage.local.set({ settings });
    });
  }

  async function getWhitelist() {
    const { whitelist = {} } = await chrome.storage.local.get("whitelist");
    return whitelist;
  }

  // mutate(whitelist) edits the object in place; its return value is passed on.
  function updateWhitelist(mutate) {
    return withLock("whitelist", async () => {
      const whitelist = await getWhitelist();
      const result = mutate(whitelist);
      await chrome.storage.local.set({ whitelist });
      return result;
    });
  }

  function updateFlags(patch) {
    return withLock("flags", async () => {
      const { flags = {} } = await chrome.storage.local.get("flags");
      await chrome.storage.local.set({ flags: { ...flags, ...patch } });
    });
  }

  // "setup" until a new user finishes the welcome page, "paused" when they
  // pressed Pause, otherwise "active". Installs from before the welcome page
  // existed have no setupComplete flag and count as set up.
  async function getStatus() {
    const { flags = {}, paused = false } = await chrome.storage.local.get([
      "flags",
      "paused",
    ]);
    if (flags.setupComplete === false) return "setup";
    return paused ? "paused" : "active";
  }

  self.WipeoutStore = {
    DEFAULT_SETTINGS,
    MAX_DELAY_SECONDS,
    withLock,
    clampDelay,
    normalizeSettings,
    getSettings,
    updateSettings,
    getWhitelist,
    updateWhitelist,
    updateFlags,
    getStatus,
  };
})();
