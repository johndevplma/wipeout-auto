// Settings page — whitelist, advanced settings, and activity log.
// chrome.storage.local is the source of truth; we re-render on storage changes.

const Utils = self.WipeoutDomainUtils;
const Store = self.WipeoutStore;

const CATEGORY_LABELS = {
  cookies: "Cookies",
  localStorage: "Local storage",
  indexedDB: "IndexedDB",
  cacheStorage: "Cache storage",
  serviceWorkers: "Service workers",
  history: "History",
};
const SWEEP_LABELS = {
  cache: "HTTP cache",
  downloads: "Downloads list (not the files)",
  formData: "Form data",
  history: "History",
};

const LOG_PAGE = 200; // rows shown at a time
const MAX_IMPORT_BYTES = 1024 * 1024;

const els = {
  form: document.getElementById("add-form"),
  input: document.getElementById("add-input"),
  error: document.getElementById("add-error"),
  list: document.getElementById("whitelist"),
  empty: document.getElementById("whitelist-empty"),
  exportBtn: document.getElementById("export-whitelist"),
  importBtn: document.getElementById("import-whitelist"),
  importFile: document.getElementById("import-file"),
  importStatus: document.getElementById("import-status"),
  // advanced settings
  autoDelay: document.getElementById("auto-delay"),
  navigateDelay: document.getElementById("navigate-delay"),
  sweepCats: document.getElementById("sweep-categories"),
  catsNon: document.getElementById("cats-non-whitelisted"),
  catsWl: document.getElementById("cats-whitelisted"),
  fullSweepToggle: document.getElementById("full-sweep-toggle"),
  resetSettings: document.getElementById("reset-settings"),
  // theme
  themeRadios: document.querySelectorAll('input[name="theme"]'),
  // logs
  logsBody: document.getElementById("logs-body"),
  logsEmpty: document.getElementById("logs-empty"),
  logsMore: document.getElementById("logs-more"),
  logFilter: document.getElementById("log-filter"),
  clearLogs: document.getElementById("clear-logs"),
};

let logsFilter = "";
let logsShown = LOG_PAGE;

// ────────────────────────────────────────────────────────────────────────
// Helpers
// ────────────────────────────────────────────────────────────────────────

function formatDate(ts) {
  return new Date(ts).toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

function formatRelative(ts) {
  const diff = Date.now() - ts;
  const sec = Math.floor(diff / 1000);
  if (sec < 60) return `${sec}s ago`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const day = Math.floor(hr / 24);
  if (day < 30) return `${day}d ago`;
  return new Date(ts).toLocaleDateString();
}

function formatAbsolute(ts) {
  return new Date(ts).toLocaleString();
}

async function getLogs() {
  const { logs = [] } = await chrome.storage.local.get("logs");
  return logs;
}

// ────────────────────────────────────────────────────────────────────────
// Whitelist
// ────────────────────────────────────────────────────────────────────────

function renderWhitelist(whitelist) {
  const entries = Object.entries(whitelist).sort(
    (a, b) => (b[1].addedAt || 0) - (a[1].addedAt || 0),
  );

  els.list.innerHTML = "";
  els.empty.hidden = entries.length > 0;

  for (const [domain, meta] of entries) {
    const li = document.createElement("li");
    li.className = "whitelist-item";

    const left = document.createElement("div");
    left.className = "whitelist-left";

    const name = document.createElement("span");
    name.className = "domain";
    name.textContent = domain;

    const added = document.createElement("span");
    added.className = "added";
    added.textContent = `added ${formatDate(meta.addedAt)}`;

    left.append(name, added);

    const remove = document.createElement("button");
    remove.className = "remove";
    remove.type = "button";
    remove.textContent = "Remove";
    remove.addEventListener("click", () => removeEntry(domain));

    li.append(left, remove);
    els.list.appendChild(li);
  }
}

async function addEntry(rawValue) {
  els.error.textContent = "";
  const result = Utils.validateWhitelistInput(rawValue);
  if (!result.ok) {
    els.error.textContent = result.error;
    return;
  }
  const added = await Store.updateWhitelist((whitelist) => {
    if (Object.hasOwn(whitelist, result.value)) return false;
    whitelist[result.value] = { type: result.type, addedAt: Date.now() };
    return true;
  });
  if (added) els.input.value = "";
  else els.error.textContent = `${result.value} is already in the whitelist.`;
}

async function removeEntry(domain) {
  await Store.updateWhitelist((whitelist) => {
    delete whitelist[domain];
  });
}

// ── Whitelist import/export ───────────────────────────────
// Format: a flat JSON array of domain strings.
// e.g. ["*.google.com", "github.com", "192.168.1.1"]
// `addedAt` and `type` aren't preserved across export/import — `type` is
// re-derived from the string and `addedAt` is set to import-time.

function showImportStatus(message, isError = false) {
  els.importStatus.textContent = message;
  els.importStatus.hidden = false;
  els.importStatus.style.color = isError
    ? "var(--danger)"
    : "var(--text-secondary)";
}

function todayStamp() {
  const d = new Date();
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

async function exportWhitelist() {
  const whitelist = await Store.getWhitelist();
  const entries = Object.keys(whitelist).sort();
  const blob = new Blob([JSON.stringify(entries, null, 2) + "\n"], {
    type: "application/json",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `wipeout-auto-whitelist-${todayStamp()}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  showImportStatus(`Exported ${entries.length} entr${entries.length === 1 ? "y" : "ies"}.`);
}

async function importWhitelistFile(file) {
  if (file.size > MAX_IMPORT_BYTES) {
    showImportStatus("That file is too large to be a whitelist export.", true);
    return;
  }
  let text;
  try {
    text = await file.text();
  } catch (e) {
    showImportStatus(`Failed to read file: ${e}`, true);
    return;
  }

  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    showImportStatus(`Invalid JSON: ${e.message}`, true);
    return;
  }

  if (!Array.isArray(parsed)) {
    showImportStatus("Expected a JSON array of domain strings.", true);
    return;
  }

  const entries = [];
  let invalid = 0;
  for (const raw of parsed) {
    const result = Utils.validateWhitelistInput(raw, { allowSingleLabel: true });
    if (result.ok) entries.push(result);
    else invalid++;
  }

  let added = 0;
  let duplicates = 0;
  const now = Date.now();
  await Store.updateWhitelist((whitelist) => {
    for (const { value, type } of entries) {
      if (Object.hasOwn(whitelist, value)) {
        duplicates++;
        continue;
      }
      whitelist[value] = { type, addedAt: now };
      added++;
    }
  });

  const parts = [`Imported ${added}`];
  if (duplicates) parts.push(`${duplicates} duplicate${duplicates === 1 ? "" : "s"} skipped`);
  if (invalid) parts.push(`${invalid} invalid skipped`);
  showImportStatus(parts.join(", ") + ".", invalid > 0 && added === 0);
}

// ────────────────────────────────────────────────────────────────────────
// Advanced settings
// ────────────────────────────────────────────────────────────────────────

// Render a list of checkboxes; onToggle(key, checked) saves a change.
function renderToggles(ulEl, labels, values, onToggle) {
  ulEl.innerHTML = "";
  for (const [key, text] of Object.entries(labels)) {
    const li = document.createElement("li");
    const label = document.createElement("label");
    label.className = "toggle-row";

    const input = document.createElement("input");
    input.type = "checkbox";
    input.checked = Boolean(values[key]);
    input.dataset.key = key;
    input.addEventListener("change", () => onToggle(key, input.checked));

    const span = document.createElement("span");
    span.textContent = text;

    label.append(input, span);
    li.appendChild(label);
    ulEl.appendChild(li);
  }
}

function renderAdvanced(settings) {
  // Re-rendering replaces the checkboxes; keep keyboard focus where it was.
  const focused = document.activeElement;
  const list = focused?.closest?.("ul");
  const key = focused?.dataset?.key;

  els.autoDelay.value = String(settings.autoDelaySeconds);
  els.navigateDelay.value = String(settings.navigateDelaySeconds);
  els.fullSweepToggle.checked = settings.fullSweepEnabled;
  els.sweepCats.hidden = !settings.fullSweepEnabled;
  renderToggles(els.sweepCats, SWEEP_LABELS, settings.sweep, (k, on) =>
    Store.updateSettings((s) => {
      s.sweep[k] = on;
    }),
  );
  for (const [ul, profile] of [
    [els.catsNon, "nonWhitelisted"],
    [els.catsWl, "whitelisted"],
  ]) {
    renderToggles(ul, CATEGORY_LABELS, settings.categories[profile], (k, on) =>
      Store.updateSettings((s) => {
        s.categories[profile][k] = on;
      }),
    );
  }

  if (list && key) list.querySelector(`[data-key="${key}"]`)?.focus();
}

async function onDelayChange(input, name) {
  const value = Math.round(Store.clampDelay(input.value, 0));
  input.value = String(value);
  await Store.updateSettings((s) => {
    s[name] = value;
  });
}

async function onFullSweepToggle() {
  await Store.updateSettings((s) => {
    s.fullSweepEnabled = els.fullSweepToggle.checked;
  });
}

async function resetSettings() {
  if (!confirm("Reset all advanced settings to defaults?")) return;
  // Theme is stored top-level, not in `settings`, so it stays as-is.
  await chrome.storage.local.set({ settings: Store.DEFAULT_SETTINGS });
}

// ────────────────────────────────────────────────────────────────────────
// Theme
// ────────────────────────────────────────────────────────────────────────

function renderTheme(theme) {
  const value = theme === "light" || theme === "dark" ? theme : "system";
  for (const r of els.themeRadios) {
    r.checked = r.value === value;
  }
}

async function onThemeChange(e) {
  if (!e.target.checked) return;
  await chrome.storage.local.set({ theme: e.target.value });
}

// ────────────────────────────────────────────────────────────────────────
// Logs
// ────────────────────────────────────────────────────────────────────────

function renderLogs(logs) {
  const filter = logsFilter.trim().toLowerCase();
  const filtered = filter
    ? logs.filter((l) => (l.domain || "").toLowerCase().includes(filter))
    : logs;

  els.logsBody.innerHTML = "";
  els.logsEmpty.hidden = filtered.length > 0;
  els.logsMore.hidden = filtered.length <= logsShown;
  if (filtered.length === 0) {
    els.logsEmpty.textContent = filter
      ? "No matching entries."
      : "No activity yet.";
    return;
  }

  for (const entry of filtered.slice(0, logsShown)) {
    const tr = document.createElement("tr");

    const when = document.createElement("td");
    when.textContent = formatRelative(entry.timestamp);
    when.title = formatAbsolute(entry.timestamp);

    const trigger = document.createElement("td");
    trigger.textContent = entry.trigger || "";

    const domain = document.createElement("td");
    domain.className = "mono";
    domain.textContent = entry.domain || "";

    const status = document.createElement("td");
    const statusText = entry.whitelistStatus || "";
    status.textContent = entry.override ? `${statusText} (forced)` : statusText;

    const cleared = document.createElement("td");
    cleared.className = "mono small";
    cleared.textContent = (entry.categoriesCleared || []).join(", ");
    if (entry.failed) {
      const failed = document.createElement("div");
      failed.className = "log-failed";
      failed.textContent = `Not fully cleared: ${entry.failed.join(", ")}`;
      cleared.appendChild(failed);
    }

    const cookies = document.createElement("td");
    cookies.className = "num";
    cookies.textContent = entry.counts?.cookies ?? "";
    if (entry.counts?.kept) {
      cookies.textContent += ` (${entry.counts.kept} kept)`;
      cookies.title = "Kept because a whitelisted or still-open site uses them";
    }

    tr.append(when, trigger, domain, status, cleared, cookies);
    els.logsBody.appendChild(tr);
  }
}

async function clearAllLogs() {
  if (!confirm("Clear all activity log entries? This can't be undone.")) return;
  await Store.withLock("logs", () => chrome.storage.local.set({ logs: [] }));
}

// ────────────────────────────────────────────────────────────────────────
// Wiring
// ────────────────────────────────────────────────────────────────────────

els.form.addEventListener("submit", (e) => {
  e.preventDefault();
  addEntry(els.input.value);
});

els.exportBtn.addEventListener("click", exportWhitelist);
els.importBtn.addEventListener("click", () => els.importFile.click());
els.importFile.addEventListener("change", async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  await importWhitelistFile(file);
  // reset so picking the same file twice still fires `change`
  e.target.value = "";
});

els.autoDelay.addEventListener("change", () =>
  onDelayChange(els.autoDelay, "autoDelaySeconds"),
);
els.navigateDelay.addEventListener("change", () =>
  onDelayChange(els.navigateDelay, "navigateDelaySeconds"),
);
els.fullSweepToggle.addEventListener("change", onFullSweepToggle);
els.resetSettings.addEventListener("click", resetSettings);
els.themeRadios.forEach((r) => r.addEventListener("change", onThemeChange));

els.logFilter.addEventListener("input", async () => {
  logsFilter = els.logFilter.value;
  logsShown = LOG_PAGE;
  renderLogs(await getLogs());
});

els.logsMore.addEventListener("click", async () => {
  logsShown += LOG_PAGE;
  renderLogs(await getLogs());
});

els.clearLogs.addEventListener("click", clearAllLogs);

chrome.storage.onChanged.addListener(async (changes, area) => {
  if (area !== "local") return;
  if (changes.whitelist) renderWhitelist(changes.whitelist.newValue || {});
  if (changes.logs) renderLogs(changes.logs.newValue || []);
  if (changes.settings)
    renderAdvanced(Store.normalizeSettings(changes.settings.newValue));
  if (changes.theme) renderTheme(changes.theme.newValue || "system");
});

(async function init() {
  const { whitelist = {}, settings, theme = "system", logs = [] } =
    await chrome.storage.local.get(["whitelist", "settings", "theme", "logs"]);
  renderWhitelist(whitelist);
  renderAdvanced(Store.normalizeSettings(settings));
  renderTheme(theme);
  renderLogs(logs);
})();
