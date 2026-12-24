const test = require("node:test");
const assert = require("node:assert/strict");
const { setup } = require("./setup.js");

const t = setup({ finishSetup: false });

test("first run: nothing is cleaned until setup is finished", async () => {
  const page = await t.b.attach((target) => target.url === `${t.b.base}welcome.html`, "welcome page");
  await t.b.until(() => page.eval("document.readyState === 'complete'"), "welcome page");
  assert.equal(await t.sw.eval("chrome.action.getBadgeText({})"), "!");

  const tab = await t.b.open("http://early.test/");
  await t.setCookie({ url: "http://early.test/", name: "a" });
  await t.b.close(tab);
  await t.sleep(6500);
  assert.deepEqual(await t.cookies(), ["a@early.test"]);

  await page.eval(`document.getElementById("add-input").value = "mail.example.test"; document.getElementById("start").click()`);
  await t.b.until(async () => (await t.get("flags")).setupComplete, "setup");
  assert.deepEqual(Object.keys(await t.get("whitelist")), ["*.example.test"]);
  await t.logged("early.test");
  assert.deepEqual(await t.cookies(), []);
  assert.equal(await t.sw.eval("chrome.action.getBadgeText({})"), "");
});
