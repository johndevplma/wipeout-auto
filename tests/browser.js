// Starts the installed Chrome with a throwaway profile, this extension loaded,
// and every http://*.test site served by a local page. Your own Chrome profile
// is not touched. Set CHROME_PATH to use another Chromium browser.

const { spawn } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");

const CHROME =
  process.env.CHROME_PATH ??
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function launch(extensionDir = path.join(__dirname, "..")) {
  const server = http.createServer((_req, res) => {
    res.setHeader("content-type", "text/html");
    res.end("<title>test</title>");
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "wipeout-test-"));
  const proc = spawn(
    CHROME,
    [
      "--headless=new", `--user-data-dir=${profile}`, "--no-first-run",
      "--no-default-browser-check", "--disable-background-networking",
      "--use-mock-keychain", "--remote-debugging-pipe",
      "--enable-unsafe-extension-debugging",
      `--host-resolver-rules=MAP *.test:80 127.0.0.1:${server.address().port}, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1`,
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] },
  );

  let nextId = 1;
  let buffer = "";
  const waiting = new Map();
  proc.stdio[4].on("data", (chunk) => {
    buffer += chunk;
    let end;
    while ((end = buffer.indexOf("\0")) >= 0) {
      const msg = JSON.parse(buffer.slice(0, end));
      buffer = buffer.slice(end + 1);
      const w = waiting.get(msg.id);
      if (!w) continue;
      waiting.delete(msg.id);
      if (msg.error) w.reject(new Error(JSON.stringify(msg.error)));
      else w.resolve(msg.result);
    }
  });
  const send = (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      waiting.set(id, { resolve, reject });
      // A reply can get lost when a page swaps processes; never wait forever.
      setTimeout(() => {
        if (waiting.delete(id)) reject(new Error(`${method}: no reply`));
      }, 20000).unref();
      proc.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + "\0");
    });

  async function until(fn, what, ms = 10000) {
    const end = Date.now() + ms;
    let error;
    for (;;) {
      // Give each try 2 seconds, so one lost reply only costs a retry.
      const value = await Promise.race([
        Promise.resolve(fn()).catch((e) => void (error = e)),
        sleep(2000),
      ]);
      if (value) return value;
      if (Date.now() > end) {
        throw new Error(`timed out waiting for ${what}`, { cause: error });
      }
      await sleep(100);
    }
  }
  async function attach(match, what) {
    const target = await until(async () => {
      const { targetInfos } = await send("Target.getTargets");
      return targetInfos.find(match);
    }, what);
    const { sessionId } = await send("Target.attachToTarget", {
      targetId: target.targetId, flatten: true,
    });
    return {
      targetId: target.targetId,
      send: (method, params) => send(method, params, sessionId),
      async eval(expression) {
        const r = await send(
          "Runtime.evaluate",
          { expression, awaitPromise: true, returnByValue: true, userGesture: true },
          sessionId,
        );
        if (r.exceptionDetails) {
          throw new Error(r.exceptionDetails.exception?.description ?? "eval failed");
        }
        return r.result.value;
      },
    };
  }

  const { id } = await send("Extensions.loadUnpacked", { path: extensionDir });
  const worker = await attach(
    (t) => t.type === "service_worker" && t.url.includes(id),
    "service worker",
  );
  return {
    worker, sleep, until, base: `chrome-extension://${id}/`,
    async open(url) {
      const { targetId } = await send("Target.createTarget", { url });
      const page = await attach((t) => t.targetId === targetId, url);
      await until(() => page.eval("document.readyState === 'complete' && location.href !== 'about:blank'"), url);
      return page;
    },
    attach,
    close: (page) => send("Target.closeTarget", { targetId: page.targetId }),
    async quit() {
      const gone = new Promise((r) => proc.on("exit", r));
      send("Browser.close").catch(() => {});
      await gone;
      server.close();
      fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
    },
  };
}

module.exports = { launch, sleep };
