// Popup — shown when the toolbar icon is clicked.
// Reads the active tab's URL, derives whitelist candidates, lets the user
// toggle each one, and runs Clean Now on the cleanup-domain (apex form).

const Utils = self.WipeoutDomainUtils;
const Store = self.WipeoutStore;
const Cookies = self.WipeoutCookies;

const hostBlockEl = document.getElementById("host-block");
const hostInfoEl = document.getElementById("host-info");
const contentEl = document.getElementById("content");
const lastCleanedEl = document.getElementById("last-cleaned");
const statusEl = document.getElementById("status");
const cleanNowBtn = document.getElementById("clean-now");
const noticeEl = document.getElementById("notice");
const noticeTextEl = document.getElementById("notice-text");
const noticeActionBtn = document.getElementById("notice-action");
const pauseBtn = document.getElementById("pause");

// Tracks the cleanup target for the active tab. Set during render(); used by
// the Clean Now click handler. Null when the tab isn't cleanable.
let cleanupDomain = null;

document.getElementById("open-settings").addEventListener("click", () => {
  chrome.runtime.openOptionsPage();
});

pauseBtn.addEventListener("click", async () => {
  await chrome.storage.local.set({ paused: true });
  await renderNotice();
});

noticeActionBtn.addEventListener("click", async () => {
  if ((await Store.getStatus()) === "setup") {
    await chrome.tabs.create({ url: chrome.runtime.getURL("welcome.html") });
    window.close();
    return;
  }
  await chrome.storage.local.set({ paused: false });
  await renderNotice();
});

cleanNowBtn.addEventListener("click", async () => {
  if (!cleanupDomain) return;

  // If the cleanup target is whitelisted, confirm the override.
  const whitelist = await Store.getWhitelist();
  const match = Utils.getWhitelistMatch(cleanupDomain, whitelist);
  let overrideWhitelist = false;
  if (match.matched) {
    const proceed = confirm(
      `${cleanupDomain} is whitelisted.\n\n` +
        "Cleaning now will override the whitelist and clear cookies, local storage, " +
        "and other site data — you'll likely be logged out.\n\nContinue?",
    );
    if (!proceed) return;
    overrideWhitelist = true;
  }

  cleanNowBtn.disabled = true;
  showStatus("Cleaning…");
  try {
    const response = await chrome.runtime.sendMessage({
      action: "cleanDomain",
      domain: cleanupDomain,
      overrideWhitelist,
    });
    if (response?.ok) {
      const { counts, failed } = response.entry;
      const parts = [`${plural(counts.cookies, "cookie")} removed`];
      if (counts.kept > 0) {
        parts.push(`${counts.kept} kept for whitelisted sites`);
      }
      if (failed) parts.push(`couldn't fully clear ${failed.join(", ")}`);
      showStatus(`${cleanupDomain}: ${parts.join(", ")}`, Boolean(failed));
      // Refresh "Last cleaned" and cookie count to reflect the new state.
      await render();
    } else {
      showStatus(`Failed: ${response?.error || "unknown error"}`, true);
    }
  } catch (e) {
    showStatus(`Failed: ${String(e)}`, true);
  } finally {
    cleanNowBtn.disabled = false;
  }
});

function showStatus(message, isError = false) {
  statusEl.textContent = message;
  statusEl.hidden = false;
  statusEl.classList.toggle("status-error", isError);
}

async function getActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab || null;
}

function plural(count, noun) {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

async function getCookieCountForDomain(domain) {
  try {
    const cookies = await Cookies.getAll();
    return cookies.filter((c) => Cookies.belongsTo(c, domain)).length;
  } catch {
    return null;
  }
}

async function getLastCleanedFor(domain) {
  const { logs = [] } = await chrome.storage.local.get("logs");
  return logs.find((l) => l.domain === domain) || null;
}

function formatRelative(ts) {
  const sec = Math.floor((Date.now() - ts) / 1000);
  if (sec < 60) return `${sec}s ago`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const day = Math.floor(hr / 24);
  if (day < 30) return `${day}d ago`;
  return new Date(ts).toLocaleDateString();
}

// ── Renderers ────────────────────────────────────────────

function renderUnsupported(message) {
  hostBlockEl.hidden = true;
  hostInfoEl.innerHTML = "";
  lastCleanedEl.hidden = true;
  lastCleanedEl.innerHTML = "";
  cleanupDomain = null;
  cleanNowBtn.hidden = true;

  contentEl.innerHTML = "";
  const p = document.createElement("p");
  p.className = "unsupported";
  p.textContent = message;
  contentEl.appendChild(p);
}

function renderHostInfo(hostname, cookieCount) {
  hostInfoEl.innerHTML = "";

  const host = document.createElement("p");
  host.className = "host";
  host.textContent = hostname;

  const meta = document.createElement("p");
  meta.className = "host-meta";
  if (cookieCount === null) {
    meta.textContent = "Cookie count unavailable";
  } else {
    meta.textContent = plural(cookieCount, "cookie");
  }

  hostInfoEl.append(host, meta);
  hostBlockEl.hidden = false;
  cleanNowBtn.hidden = false;
}

// The main control: one button that keeps the whole site signed in, or drops
// every entry that currently does.
function renderKeep(hostname, whitelist) {
  const matches = Object.keys(whitelist).filter(
    (entry) =>
      Utils.getWhitelistMatch(cleanupDomain, { [entry]: true }).matched,
  );
  const kept = matches.length > 0;
  const entry = Utils.getSiteEntry(hostname);

  const button = document.createElement("button");
  button.type = "button";
  button.id = "keep";
  button.className = `btn btn-keep ${kept ? "btn-secondary" : "btn-primary"}`;
  button.textContent = kept ? "Stop keeping me logged in" : "Keep me logged in";
  button.addEventListener("click", async () => {
    await Store.updateWhitelist((list) => {
      if (kept) for (const m of matches) delete list[m];
      else list[entry.value] = { type: entry.type, addedAt: Date.now() };
    });
    await render();
  });

  const detail = document.createElement("p");
  detail.className = "keep-detail";
  detail.textContent = kept
    ? `Whitelisted by ${matches.join(", ")}`
    : `Adds ${entry.value} to your whitelist`;

  const wrap = document.createElement("div");
  wrap.className = "keep";
  wrap.append(button, detail);
  return wrap;
}

function renderOptions(hostname, options, whitelist) {
  const wasOpen = contentEl.querySelector("details")?.open ?? false;
  contentEl.innerHTML = "";
  contentEl.appendChild(renderKeep(hostname, whitelist));

  const details = document.createElement("details");
  details.className = "advanced";
  details.open = wasOpen;
  const summary = document.createElement("summary");
  summary.textContent = "Choose exactly what to whitelist";
  details.appendChild(summary);

  const list = document.createElement("ul");
  list.className = "options";

  for (const opt of options) {
    const li = document.createElement("li");
    li.className = "option";

    const label = document.createElement("span");
    label.className = "option-label";
    label.textContent = opt.value;

    const button = document.createElement("button");
    button.type = "button";
    const inWhitelist = Object.hasOwn(whitelist, opt.value);
    button.textContent = inWhitelist ? "Remove" : "Whitelist";
    button.className = inWhitelist ? "btn btn-secondary" : "btn btn-primary";
    button.addEventListener("click", () => toggleWhitelist(opt));

    li.append(label, button);
    list.appendChild(li);
  }

  details.appendChild(list);
  contentEl.appendChild(details);
}

function renderLastCleaned(domain, entry) {
  lastCleanedEl.innerHTML = "";

  const label = document.createElement("span");
  label.className = "lc-label";
  label.textContent = `Last cleaned for ${domain}:`;

  const detail = document.createElement("span");
  detail.className = "lc-detail";
  if (!entry) {
    detail.textContent = "Never";
  } else {
    const cookies = entry.counts?.cookies ?? 0;
    detail.textContent = `${formatRelative(entry.timestamp)}, ${plural(cookies, "cookie")} removed`;
    detail.title = new Date(entry.timestamp).toLocaleString();
  }

  lastCleanedEl.append(label, detail);
  lastCleanedEl.hidden = false;
}

async function toggleWhitelist(opt) {
  await Store.updateWhitelist((whitelist) => {
    if (Object.hasOwn(whitelist, opt.value)) delete whitelist[opt.value];
    else whitelist[opt.value] = { type: opt.type, addedAt: Date.now() };
  });
  await render();
}

async function renderNotice() {
  const status = await Store.getStatus();
  noticeEl.hidden = status === "active";
  pauseBtn.hidden = status !== "active";
  if (status === "setup") {
    noticeTextEl.textContent = "Nothing is cleaned automatically until you finish setup.";
    noticeActionBtn.textContent = "Finish setup";
  } else if (status === "paused") {
    noticeTextEl.textContent =
      "Cleaning is paused. Sites you've closed will be cleaned when you resume.";
    noticeActionBtn.textContent = "Resume";
  }
}

async function render() {
  const tab = await getActiveTab();
  if (!tab || !tab.url) {
    renderUnsupported("No active tab.");
    return;
  }
  if (tab.incognito) {
    renderUnsupported(
      "Wipeout Auto ignores Incognito. Chrome clears it when you close the window.",
    );
    return;
  }
  const hostname = Utils.getHostnameFromUrl(tab.url);
  if (!hostname) {
    renderUnsupported("Wipeout Auto can't clean this kind of page.");
    return;
  }

  cleanupDomain = Utils.getCleanupDomain(hostname);
  const options = Utils.getDomainOptions(hostname);

  const [whitelist, cookieCount, lastCleaned] = await Promise.all([
    Store.getWhitelist(),
    getCookieCountForDomain(cleanupDomain),
    getLastCleanedFor(cleanupDomain),
  ]);

  renderHostInfo(hostname, cookieCount);
  renderOptions(hostname, options, whitelist);
  renderLastCleaned(cleanupDomain, lastCleaned);
}

renderNotice();
render();
