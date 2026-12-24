const test = require("node:test");
const assert = require("node:assert/strict");
const { setup } = require("./setup.js");

const t = setup();

test("the startup sweep keeps whitelisted sites and finds storage-only ones", async () => {
  await t.set({ whitelist: { "*.keep.test": { addedAt: 1 } }, logs: [], settings: { autoDelaySeconds: 600 }, flags: { setupComplete: true, initialSweepComplete: false } });
  for (const host of ["app.keep.test", "storage-only.test"]) {
    const page = await t.b.open(`http://${host}/`);
    await page.eval("localStorage.x = 1");
    await t.b.close(page);
  }
  await t.setCookie({ url: "http://app.keep.test/", name: "k" });
  await t.setCookie({ url: "http://drop.test/", name: "d" });
  await t.sw.eval("onBrowserStartup()");
  assert.deepEqual(await t.cookies(), ["k@app.keep.test"]);
  const kept = await t.b.open("http://app.keep.test/");
  const gone = await t.b.open("http://storage-only.test/");
  assert.equal(await kept.eval("localStorage.x"), "1");
  assert.equal(await gone.eval("localStorage.x ?? null"), null);
  await t.b.close(kept);
  await t.b.close(gone);
});

test("settings and popup work, and can't reach the network", async () => {
  await t.set({ paused: true });
  const settings = await t.b.open(`${t.b.base}settings.html`);
  await t.b.until(() => settings.eval("document.querySelectorAll('#sweep-categories input').length === 4"), "toggles");
  await settings.eval("document.querySelector('#sweep-categories [data-key=history]').click()");
  await t.b.until(async () => (await t.get("settings")).sweep?.history === false, "sweep setting");
  assert.equal(await settings.eval("fetch('http://a.test/').then(() => 'sent', () => 'blocked')"), "blocked");

  const popup = await t.b.open(`${t.b.base}popup.html`);
  await t.b.until(() => popup.eval("!document.getElementById('notice').hidden"), "paused notice");
  await popup.eval("document.getElementById('notice-action').click()");
  await t.b.until(async () => (await t.get("paused")) === false, "resume");

  // The popup acts on the active tab, so pretend that's a normal site.
  await popup.eval("getActiveTab = async () => ({ url: 'http://www.site.test/' }); render()");
  await popup.eval("document.getElementById('keep').click()");
  await t.b.until(async () => (await t.get("whitelist"))["*.site.test"], "whitelist entry");
  await t.b.until(() => popup.eval("document.getElementById('keep').textContent.startsWith('Stop')"), "kept state");
  await popup.eval("document.getElementById('keep').click()");
  await t.b.until(async () => !(await t.get("whitelist"))["*.site.test"], "entry removed");

  await t.setCookie({ url: "http://site.test/", name: "c" });
  await popup.eval("document.getElementById('clean-now').click()");
  await t.b.until(() => popup.eval("document.getElementById('status').textContent.includes('1 cookie removed')"), "clean now");
  assert.equal(await popup.eval("document.getElementById('clean-now').hidden"), false);
});
