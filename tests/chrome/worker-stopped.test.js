const test = require("node:test");
const assert = require("node:assert/strict");
const { setup } = require("./setup.js");

const t = setup();

// Takes about 30 seconds: that's the shortest alarm Chrome allows.
test("a cleanup still happens when Chrome stops the worker first", async () => {
  await t.set({ settings: { autoDelaySeconds: 20 } });
  const page = await t.b.open(`${t.b.base}settings.html`);
  const tab = await t.b.open("http://late.test/");
  await t.setCookie({ url: "http://late.test/", name: "a" });
  await t.b.close(tab);
  await t.b.until(async () => (await t.get("sites"))["late.test"]?.dueAt, "schedule");
  await t.sleep(300);
  await t.b.close(t.sw);

  const logs = () => page.eval("chrome.storage.local.get('logs').then((r) => r.logs)");
  const cookies = () => page.eval("chrome.cookies.getAll({}).then((c) => c.length)");
  await t.sleep(23000);
  assert.deepEqual(await logs(), [], "the worker's own timer is gone");
  await t.b.until(async () => (await logs()).some((l) => l.domain === "late.test"), "alarm cleanup", 20000);
  assert.equal(await cookies(), 0);
});
