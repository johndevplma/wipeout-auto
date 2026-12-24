const test = require("node:test");
const assert = require("node:assert/strict");
const { setup } = require("./setup.js");

const t = setup();

test("closing a site keeps what its whitelisted sibling needs", async () => {
  await t.set({ whitelist: { "mail.example.test": { addedAt: 1 } }, logs: [], settings: { autoDelaySeconds: 1, navigateDelaySeconds: 2 } });
  const mail = await t.b.open("http://mail.example.test/");
  const blog = await t.b.open("http://blog.example.test/");
  await mail.eval("localStorage.x = 1");
  await blog.eval("localStorage.x = 1");
  await t.setCookie({ url: "http://mail.example.test/", name: "sid" });
  await t.setCookie({ url: "http://blog.example.test/", name: "own" });
  await t.setCookie({ url: "http://example.test/", domain: "example.test", name: "sid" });
  // Same name as the shared cookie: must go without taking that one along.
  await t.setCookie({ url: "http://blog.example.test/", name: "sid" });
  await t.setCookie({ url: "https://cdn.test/", name: "p", secure: true, sameSite: "no_restriction", partitionKey: { topLevelSite: "http://other.test" } });
  await t.b.close(blog);

  const entry = await t.logged("blog.example.test");
  assert.equal(entry.failed, undefined);
  assert.deepEqual(entry.counts, { cookies: 2, kept: 1 });
  assert.deepEqual(await t.cookies(), ["p@cdn.test|http://other.test", "sid@.example.test", "sid@mail.example.test"]);
  assert.equal(await mail.eval("localStorage.x"), "1");
  const again = await t.b.open("http://blog.example.test/");
  assert.equal(await again.eval("localStorage.x ?? null"), null);
  await t.b.close(again);
  await t.b.close(mail);
});

test("history is cleared for the site only", async () => {
  await t.sw.eval(`Promise.all(["http://hist.test/a", "http://www.hist.test/b", "http://nothist.test/"].map((url) => chrome.history.addUrl({ url })))`);
  await t.sw.eval(`cleanDomain("hist.test", "t")`);
  const left = await t.sw.eval(`chrome.history.search({ text: "", startTime: 0, maxResults: 1000 }).then((r) => r.map((i) => i.url))`);
  assert.ok(left.includes("http://nothist.test/"));
  assert.ok(!left.some((u) => /\/\/(www\.)?hist\.test/.test(u)));
});
