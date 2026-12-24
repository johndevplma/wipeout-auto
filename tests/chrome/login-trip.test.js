const test = require("node:test");
const assert = require("node:assert/strict");
const { setup } = require("./setup.js");

const t = setup();

test("going to another site and back in time keeps the first one", async () => {
  await t.set({ logs: [], settings: { autoDelaySeconds: 1, navigateDelaySeconds: 4 } });
  const tab = await t.b.open("http://shop.test/");
  await t.setCookie({ url: "http://shop.test/", name: "cart" });
  await tab.send("Page.navigate", { url: "http://login.test/" });
  await t.sleep(2000);
  await tab.send("Page.navigate", { url: "http://shop.test/back" });
  await t.logged("login.test");
  await t.sleep(1000);
  assert.ok((await t.cookies()).includes("cart@shop.test"));
  await t.b.close(tab);
  await t.logged("shop.test");
  assert.ok(!(await t.cookies()).includes("cart@shop.test"));
});
