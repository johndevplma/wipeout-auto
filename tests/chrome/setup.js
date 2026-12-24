// Shared helpers for the end-to-end tests: one Chrome per test file.

const test = require("node:test");
const { launch, sleep } = require("../browser.js");

function setup({ finishSetup = true } = {}) {
  const js = JSON.stringify;
  const t = { sleep };
  test.before(async () => {
    t.b = await launch();
    t.sw = t.b.worker;
    await t.b.until(async () => (await t.get("flags"))?.setupComplete === false, "install");
    if (finishSetup) await t.set({ flags: { setupComplete: true } });
  });
  test.after(() => t.b?.quit());

  t.set = (values) => t.sw.eval(`chrome.storage.local.set(${js(values)})`);
  t.get = (key) => t.sw.eval(`chrome.storage.local.get(${js(key)}).then((r) => r[${js(key)}])`);
  t.setCookie = (c) =>
    t.sw.eval(`chrome.cookies.set(${js({ expirationDate: Date.now() / 1000 + 9999, value: "1", ...c })})`);
  t.cookies = async () =>
    (await t.sw.eval("chrome.cookies.getAll({ partitionKey: {} })"))
      .map((c) => `${c.name}@${c.domain}${c.partitionKey ? `|${c.partitionKey.topLevelSite}` : ""}`)
      .sort();
  t.logged = (domain) =>
    t.b.until(async () => ((await t.get("logs")) ?? []).find((l) => l.domain === domain), `log for ${domain}`, 15000);
  return t;
}

module.exports = { setup };
