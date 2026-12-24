// Logic tests: the service worker running against a small fake of Chrome's API.
// Run with `npm test`.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.join(__dirname, "..");
const plain = (v) => JSON.parse(JSON.stringify(v));

function fakeLocks() {
  const tails = new Map();
  return {
    request(name, fn) {
      const run = (tails.get(name) ?? Promise.resolve()).then(() => fn());
      tails.set(name, run.catch(() => {}));
      return run;
    },
  };
}

function cookie(domain, name = "sid", extra = {}) {
  return {
    domain, name, path: "/", storeId: "0", secure: true, httpOnly: false,
    sameSite: "lax", hostOnly: !domain.startsWith("."), ...extra,
  };
}

// Load background.js. `clock.now` can be moved to make cleanups due.
function load({ local = {}, tabs = [], cookies = [], history = [] } = {}) {
  const clock = { now: Date.now() };
  const calls = { browsingData: [], writes: 0 };
  const on = {};
  const tick = () => new Promise((r) => setImmediate(r));
  const listener = (name) => ({ addListener: (fn) => (on[name] = fn) });
  const area = (data) => ({
    async get(keys) {
      await tick();
      const out = {};
      for (const k of [keys].flat()) if (k in data) out[k] = plain(data[k]);
      return out;
    },
    async set(values) {
      await tick();
      calls.writes++;
      Object.assign(data, plain(values));
    },
  });
  const session = {};
  const hostOf = (c) => c.domain.replace(/^\./, "");
  const jar = { list: cookies };
  const ctx = {
    console: { log() {}, warn() {}, error() {} },
    URL, clearTimeout() {}, setTimeout: () => 1,
    navigator: { locks: fakeLocks() },
    Date: class extends Date { static now() { return clock.now; } },
    chrome: {
      storage: { local: area(local), session: area(session), onChanged: listener("changed") },
      tabs: {
        query: async () => tabs, create: async () => {},
        onUpdated: listener("updated"), onRemoved: listener("removed"),
      },
      runtime: {
        id: "self", onInstalled: listener("installed"),
        onStartup: listener("startup"), onMessage: listener("message"),
      },
      alarms: { create: async () => {}, clear: async () => {}, onAlarm: listener("alarm") },
      action: {
        setBadgeText: async () => {}, setTitle: async () => {},
        setBadgeBackgroundColor: async () => {},
      },
      cookies: {
        getAll: async () => [...jar.list],
        // Like Chrome: removes every cookie of that name the URL would receive.
        remove: async ({ url, name }) => {
          const host = new URL(url).hostname;
          jar.list = jar.list.filter((c) => {
            const h = hostOf(c);
            const sent = h === host || (!c.hostOnly && host.endsWith(`.${h}`));
            return !(c.name === name && sent);
          });
        },
        set: async ({ url, name, domain, expirationDate }) => {
          assert.equal(expirationDate, 1);
          const d = domain ?? new URL(url).hostname;
          jar.list = jar.list.filter((c) => !(c.name === name && c.domain === d));
        },
      },
      history: {
        search: async ({ startTime }) => {
          assert.equal(startTime, 0);
          return history;
        },
        deleteUrl: async ({ url }) => {
          history.splice(history.findIndex((h) => h.url === url), 1);
        },
      },
      browsingData: {
        remove: async (options, types) => {
          await tick();
          calls.browsingData.push(plain({ options, types }));
        },
      },
    },
  };
  ctx.self = ctx;
  vm.createContext(ctx);
  const run = (f) => vm.runInContext(fs.readFileSync(path.join(ROOT, f), "utf8"), ctx);
  ctx.importScripts = (...files) => files.forEach(run);
  run("background.js");
  const names = () => jar.list.map((c) => `${c.name}@${c.domain}`).sort();
  return { ctx, on, local, session, tabs, history, clock, calls, names };
}

const listed = (...entries) => Object.fromEntries(entries.map((e) => [e, { addedAt: 1 }]));
const { WipeoutDomainUtils: U } = load().ctx;

test("www entries are stored in the form that matches", () => {
  assert.equal(U.validateWhitelistInput("www.github.com").value, "github.com");
  assert.equal(U.validateWhitelistInput("*.www.github.com").value, "github.com");
  assert.equal(U.getCleanupDomain("www.com"), "www.com");
});

test("wildcards match the site and its subdomains only", () => {
  const w = listed("*.example.com");
  for (const h of ["example.com", "a.example.com", "a.b.example.com"]) {
    assert.ok(U.getWhitelistMatch(h, w).matched, h);
  }
  assert.ok(!U.getWhitelistMatch("evilexample.com", w).matched);
});

test("wildcards over unrelated sites are neither offered nor accepted", () => {
  const offered = U.getDomainOptions("bbc.co.uk").map((o) => o.value);
  assert.deepEqual(plain(offered), ["bbc.co.uk", "*.bbc.co.uk"]);
  assert.ok(!U.validateWhitelistInput("*.co.uk").ok);
  assert.ok(!U.validateWhitelistInput("*.com").ok);
  assert.ok(!U.validateWhitelistInput("*.com", { allowSingleLabel: true }).ok);
});

test("the one-button entry covers the whole site", () => {
  const entry = (h) => U.getSiteEntry(h).value;
  assert.equal(entry("mail.google.com"), "*.google.com");
  assert.equal(entry("news.bbc.co.uk"), "*.bbc.co.uk");
  assert.equal(entry("me.github.io"), "*.me.github.io");
  assert.equal(entry("192.168.1.1"), "192.168.1.1");
  assert.equal(entry("localhost"), "localhost");
});

test("hostile or odd whitelist input is rejected", () => {
  const opts = { allowSingleLabel: true };
  for (const bad of ["__proto__", "https://a.com", "a.com/x", "a b.com", "a.*.com", "", null, {}, "<img>.com"]) {
    assert.ok(!U.validateWhitelistInput(bad, opts).ok, String(bad));
  }
  assert.ok(U.validateWhitelistInput("nas", opts).ok);
  assert.equal(U.validateWhitelistInput("bücher.de").value, "xn--bcher-kva.de");
  assert.equal(U.getHostnameFromUrl("http://__proto__/"), null);
});

test("cleaning a site keeps cookies its whitelisted sibling needs", async () => {
  const e = load({
    local: { whitelist: listed("mail.example.com") },
    cookies: [
      cookie("blog.example.com", "own"), cookie("mail.example.com"),
      cookie(".example.com"), cookie("other.com"),
      cookie("blog.example.com"), // same name as the shared cookie
    ],
  });
  const entry = await e.ctx.cleanDomain("blog.example.com", "t");
  assert.deepEqual(e.names(), ["sid@.example.com", "sid@mail.example.com", "sid@other.com"]);
  assert.deepEqual(plain(entry.counts), { cookies: 2, kept: 1 });
  assert.ok(e.calls.browsingData.every((c) => !c.types.cookies));
});

test("overriding the whitelist really logs the site out", async () => {
  const e = load({
    local: { whitelist: listed("*.example.com") },
    cookies: [cookie(".example.com"), cookie("mail.example.com", "m"), cookie("docs.example.com", "d")],
  });
  await e.ctx.cleanDomain("mail.example.com", "t", { overrideWhitelist: true });
  assert.deepEqual(e.names(), ["d@docs.example.com"]);
});

test("partitioned cookies follow the site they're embedded in", async () => {
  const at = (site) => ({ partitionKey: { topLevelSite: site } });
  const e = load({
    local: { whitelist: listed("*.keep.com") },
    cookies: [cookie("cdn.com", "a", at("https://keep.com")), cookie("cdn.com", "b", at("https://drop.com"))],
  });
  await e.ctx.cleanDomain("drop.com", "t");
  assert.deepEqual(e.names(), ["a@cdn.com"]);
  await e.ctx.cleanDomain("cdn.com", "t");
  assert.deepEqual(e.names(), ["a@cdn.com"]);
});

test("closing several tabs at once cleans and logs every site", async () => {
  const e = load();
  const sites = ["a.com", "b.com", "c.com", "d.com", "e.com"];
  await Promise.all(sites.map((s, i) => e.on.updated(i, { url: `https://${s}/` }, {})));
  await Promise.all(sites.map((_, i) => e.on.removed(i, {})));
  assert.equal(e.local.logs, undefined, "nothing runs before the delay");
  e.clock.now += 6000;
  await e.on.alarm({ name: "cleanup" });
  assert.deepEqual(e.local.logs.map((l) => l.domain).sort(), sites);
  assert.deepEqual(e.local.sites, {});
  assert.deepEqual(e.session.tabMap, {});
});

test("a login round trip doesn't clean the original site", async () => {
  const e = load();
  await e.on.updated(1, { url: "https://shop.com/" }, {});
  await e.on.updated(1, { url: "https://login.com/" }, {});
  e.clock.now += 60_000;
  await e.on.alarm({ name: "cleanup" });
  await e.on.updated(1, { url: "https://shop.com/back" }, {});
  assert.equal(e.local.sites["shop.com"].dueAt, null);
  e.clock.now += 400_000;
  await e.on.alarm({ name: "cleanup" });
  assert.deepEqual(e.local.logs.map((l) => l.domain), ["login.com"]);
});

test("a site that is open again is not cleaned", async () => {
  const e = load();
  await e.on.updated(1, { url: "https://a.com/" }, {});
  await e.on.removed(1, {});
  e.tabs.push({ id: 2, pendingUrl: "https://www.a.com/" });
  e.clock.now += 6000;
  await e.on.alarm({ name: "cleanup" });
  assert.equal(e.local.logs, undefined);
});

test("nothing is cleaned while paused; resuming catches up", async () => {
  const e = load({ local: { paused: true } });
  await e.on.updated(1, { url: "https://a.com/" }, {});
  await e.on.removed(1, {});
  e.clock.now += 60_000;
  await e.on.alarm({ name: "cleanup" });
  await e.on.startup();
  assert.equal(e.calls.browsingData.length, 0);
  e.local.paused = false;
  await e.on.alarm({ name: "cleanup" });
  assert.equal(e.local.logs[0].domain, "a.com");
});

test("a new install cleans nothing until setup is finished", async () => {
  const e = load({ cookies: [cookie("a.com")] });
  await e.on.installed({ reason: "install" });
  await e.on.startup();
  assert.deepEqual(e.names(), ["sid@a.com"]);
  assert.equal(e.calls.browsingData.length, 0);
});

test("updating from 1.0.0 repairs www entries and keeps cleaning", async () => {
  const e = load({
    local: {
      whitelist: listed("www.github.com", "*.google.com"),
      flags: { initialSweepComplete: true }, logs: [],
      settings: { autoDelaySeconds: 9, fullSweepEnabled: true, categories: { nonWhitelisted: { history: false } } },
    },
  });
  await e.on.installed({ reason: "update" });
  assert.deepEqual(Object.keys(e.local.whitelist).sort(), ["*.google.com", "github.com"]);
  assert.equal(await e.ctx.WipeoutStore.getStatus(), "active");
  const s = await e.ctx.WipeoutStore.getSettings();
  assert.equal(s.autoDelaySeconds, 9);
  assert.equal(s.sweep.history, false, "history stays off at startup too");
});

test("the first startup sweep respects the whitelist", async () => {
  const e = load({
    local: {
      whitelist: listed("*.keep.com"), flags: { initialSweepComplete: false },
      sites: { "storage-only.com": { origins: ["https://storage-only.com:8443"], dueAt: null } },
    },
    cookies: [cookie("keep.com"), cookie(".tracker.com")],
  });
  await e.on.startup();
  assert.deepEqual(e.names(), ["sid@keep.com"]);
  const { origins } = e.calls.browsingData[0].options;
  assert.ok(origins.includes("https://storage-only.com:8443"));
  assert.ok(!origins.some((o) => o.includes("keep.com")));
  assert.equal(e.local.flags.initialSweepComplete, true);
});

test("the sweep keeps whitelisted history when asked to", async () => {
  const e = load({
    local: {
      whitelist: listed("*.keep.com"),
      settings: { categories: { whitelisted: { history: false } } },
    },
    history: [{ url: "https://keep.com/1" }, { url: "https://drop.com/1" }],
  });
  await e.on.startup();
  assert.deepEqual(e.history, [{ url: "https://keep.com/1" }]);
  assert.ok(e.calls.browsingData.every((c) => !c.types.history));
});

test("a failed cleanup is reported and retried", async () => {
  const e = load();
  await e.on.updated(1, { url: "https://a.com/" }, {});
  await e.on.removed(1, {});
  const { remove } = e.ctx.chrome.browsingData;
  e.ctx.chrome.browsingData.remove = async () => { throw new Error("no"); };
  e.clock.now += 6000;
  await e.on.alarm({ name: "cleanup" });
  assert.ok(e.local.logs[0].failed.includes("localStorage"));
  e.ctx.chrome.browsingData.remove = remove;
  e.clock.now += 6 * 60_000;
  await e.on.alarm({ name: "cleanup" });
  assert.equal(e.local.logs[0].failed, undefined);
  assert.deepEqual(e.local.sites, {});
});

test("without the sweep, sites open at quit survive the restart", async () => {
  const e = load({ local: { settings: { fullSweepEnabled: false } } });
  await e.on.updated(1, { url: "https://closed.com/" }, {});
  await e.on.updated(2, { url: "https://open.com/" }, {});
  await e.on.removed(1, { isWindowClosing: false });
  await e.on.removed(2, { isWindowClosing: true });
  e.clock.now += 60_000;
  await e.on.startup();
  await e.on.alarm({ name: "cleanup" });
  assert.deepEqual(e.local.logs.map((l) => l.domain), ["closed.com"]);
});

test("incognito sites are never recorded", async () => {
  const e = load();
  await e.on.updated(1, { url: "https://secret.com/" }, { incognito: true });
  await e.on.removed(1, {});
  assert.ok(!JSON.stringify([e.local, e.session]).includes("secret.com"));
});

test("messages from elsewhere or with a bad domain are ignored", () => {
  const e = load();
  const send = (msg, id = "self") => e.on.message(msg, { id }, () => {});
  assert.equal(send({ action: "cleanDomain", domain: "a.com" }, "other"), undefined);
  assert.equal(send({ action: "cleanDomain", domain: "a.com/x@b" }), undefined);
  assert.equal(send({ action: "cleanDomain", domain: "a.com" }), true);
});

test("moving around within a site writes nothing", async () => {
  const e = load();
  await e.on.updated(1, { url: "https://app.com/" }, {});
  const before = e.calls.writes;
  for (let i = 0; i < 20; i++) await e.on.updated(1, { url: `https://app.com/${i}` }, {});
  assert.equal(e.calls.writes, before);
});

test("sweeping 5,000 cookies with 200 whitelist entries stays quick", async () => {
  const cookies = [];
  for (let i = 0; i < 5000; i++) cookies.push(cookie(`s${i % 1000}.com`, `c${i}`));
  const e = load({
    cookies, local: { whitelist: listed(...Array.from({ length: 200 }, (_, i) => `*.s${i}.com`)) },
  });
  // Time our own work, not the fake cookie jar's.
  e.ctx.chrome.cookies.remove = async () => {};
  const start = performance.now();
  await e.on.startup();
  assert.ok(performance.now() - start < 5000);
});
