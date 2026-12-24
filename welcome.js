// First-run page. Cleaning stays off (flags.setupComplete === false) until the
// user presses Start here.

const Utils = self.WipeoutDomainUtils;
const Store = self.WipeoutStore;

const sitesEl = document.getElementById("sites");
const inputEl = document.getElementById("add-input");
const errorEl = document.getElementById("add-error");
const sweepEl = document.getElementById("full-sweep");
const startBtn = document.getElementById("start");

const listed = new Map(); // entry value -> { type, checkbox }

function addSite({ value, type }, checked) {
  if (listed.has(value)) {
    listed.get(value).checkbox.checked ||= checked;
    return;
  }
  const checkbox = document.createElement("input");
  checkbox.type = "checkbox";
  checkbox.checked = checked;

  const name = document.createElement("span");
  name.className = "domain";
  name.textContent = value.replace(/^\*\./, "");

  const label = document.createElement("label");
  label.className = "toggle-row";
  label.append(checkbox, name);

  const li = document.createElement("li");
  li.appendChild(label);
  sitesEl.appendChild(li);
  listed.set(value, { type, checkbox });
}

// Read the text box into the list. Returns false if it holds something invalid.
function addTyped() {
  errorEl.textContent = "";
  const raw = inputEl.value.trim();
  if (!raw) return true;
  const result = Utils.validateWhitelistInput(raw);
  if (!result.ok) {
    errorEl.textContent = result.error;
    return false;
  }
  const isWildcard = result.type === "wildcard";
  addSite(isWildcard ? result : Utils.getSiteEntry(result.value), true);
  inputEl.value = "";
  return true;
}

document.getElementById("add-form").addEventListener("submit", (e) => {
  e.preventDefault();
  addTyped();
});

startBtn.addEventListener("click", async () => {
  if (!addTyped()) return;
  startBtn.disabled = true;
  await Store.updateWhitelist((whitelist) => {
    for (const [value, { type, checkbox }] of listed) {
      if (checkbox.checked) whitelist[value] ??= { type, addedAt: Date.now() };
      else delete whitelist[value];
    }
  });
  await Store.updateSettings((s) => {
    s.fullSweepEnabled = sweepEl.checked;
  });
  await Store.updateFlags({ setupComplete: true });
  showDone();
});

document.getElementById("open-settings").addEventListener("click", () => {
  chrome.runtime.openOptionsPage();
});

function showDone() {
  document.getElementById("setup").hidden = true;
  document.getElementById("done").hidden = false;
}

(async function init() {
  if ((await Store.getStatus()) !== "setup") {
    showDone();
    return;
  }
  for (const [value, { type }] of Object.entries(await Store.getWhitelist())) {
    addSite({ value, type }, true);
  }
  // Suggest the sites that are open right now, unticked.
  for (const tab of await chrome.tabs.query({})) {
    const host = tab.incognito ? null : Utils.getHostnameFromUrl(tab.url);
    if (host) addSite(Utils.getSiteEntry(host), false);
  }
})();
