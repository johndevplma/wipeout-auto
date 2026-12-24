// Decides which cookies belong to a site and which must be kept, and deletes
// them one by one.
//
// chrome.browsingData can't be used for this: given an origin, it deletes the
// cookies of the whole registrable domain. Cleaning blog.example.com would log
// the user out of a whitelisted mail.example.com.

(function () {
  const Utils = self.WipeoutDomainUtils;

  function cookieHost(cookie) {
    return cookie.domain.replace(/^\./, "");
  }

  function isSameOrUnder(host, parent) {
    return host === parent || host.endsWith(`.${parent}`);
  }

  // Host of the top-level site a partitioned (CHIPS) cookie is tied to.
  function partitionHost(cookie) {
    const site = cookie.partitionKey?.topLevelSite;
    return site ? Utils.getHostnameFromUrl(site) : null;
  }

  // Does this cookie belong to `domain`? Includes subdomain cookies, parent
  // cookies the site shares (.example.com for blog.example.com), and cookies
  // that embedded third parties stored while on the site.
  function belongsTo(cookie, domain) {
    const host = cookieHost(cookie);
    if (isSameOrUnder(host, domain)) return true;
    if (!cookie.hostOnly && isSameOrUnder(domain, host)) return true;
    const top = partitionHost(cookie);
    return Boolean(top) && isSameOrUnder(domain, top);
  }

  // Would a page on `host` lose something if this cookie were deleted?
  function isUsedBy(cookie, host) {
    const top = partitionHost(cookie);
    if (top) return isSameOrUnder(host, top);
    const own = cookieHost(cookie);
    if (Utils.getCleanupDomain(own) === Utils.getCleanupDomain(host)) return true;
    return !cookie.hostOnly && isSameOrUnder(host, own);
  }

  // Returns a test for "must this cookie stay because of the whitelist?".
  // The answer only depends on where the cookie lives, so it's remembered per
  // host: a startup sweep checks thousands of cookies from far fewer hosts.
  function whitelistTest(whitelist) {
    const entryHosts = Object.keys(whitelist).map((e) => e.replace(/^\*\./, ""));
    const seen = new Map();
    const check = (cookie) => {
      const own = Utils.getCleanupDomain(cookieHost(cookie));
      if (Utils.getWhitelistMatch(own, whitelist).matched) return true;
      const top = partitionHost(cookie);
      if (top && Utils.getWhitelistMatch(top, whitelist).matched) return true;
      return entryHosts.some((host) => isUsedBy(cookie, host));
    };
    return (cookie) => {
      const site = cookie.partitionKey?.topLevelSite ?? "";
      const key = `${cookie.hostOnly} ${cookie.domain} ${site}`;
      if (!seen.has(key)) seen.set(key, check(cookie));
      return seen.get(key);
    };
  }

  function getAll() {
    // partitionKey: {} returns partitioned and unpartitioned cookies.
    return chrome.cookies.getAll({ partitionKey: {} });
  }

  function cookieUrl(cookie) {
    const scheme = cookie.secure ? "https" : "http";
    return `${scheme}://${cookieHost(cookie)}${cookie.path}`;
  }

  function cookieKey(c) {
    return JSON.stringify([
      c.storeId, c.name, c.domain, c.path,
      c.partitionKey?.topLevelSite ?? null,
      c.partitionKey?.hasCrossSiteAncestor ?? null,
    ]);
  }

  async function removeOne(cookie, keptWithSameName) {
    const target = {
      url: cookieUrl(cookie),
      name: cookie.name,
      storeId: cookie.storeId,
    };
    if (cookie.partitionKey) target.partitionKey = cookie.partitionKey;

    // cookies.remove deletes every cookie of that name the URL would receive,
    // including a parent domain's. When one of those must stay, overwrite just
    // this cookie with an already-expired copy instead.
    const host = cookieHost(cookie);
    const collides = keptWithSameName.some(
      (k) =>
        isSameOrUnder(host, cookieHost(k)) &&
        cookie.path.startsWith(k.path),
    );
    if (!collides) {
      await chrome.cookies.remove(target);
      return;
    }
    const expired = {
      ...target,
      value: "",
      path: cookie.path,
      secure: cookie.secure,
      httpOnly: cookie.httpOnly,
      sameSite: cookie.sameSite,
      expirationDate: 1,
    };
    if (!cookie.hostOnly) expired.domain = cookie.domain;
    await chrome.cookies.set(expired);
  }

  // Delete the `doomed` cookies out of `all` without touching the others.
  // Returns the ones that are really gone, checked against the browser.
  async function removeCookies(doomed, all) {
    if (doomed.length === 0) return [];
    const doomedKeys = new Set(doomed.map(cookieKey));
    const keptByName = new Map();
    for (const c of all) {
      if (doomedKeys.has(cookieKey(c))) continue;
      if (!keptByName.has(c.name)) keptByName.set(c.name, []);
      keptByName.get(c.name).push(c);
    }
    await Promise.allSettled(
      doomed.map((c) => removeOne(c, keptByName.get(c.name) ?? [])),
    );
    const left = new Set((await getAll()).map(cookieKey));
    return doomed.filter((c) => !left.has(cookieKey(c)));
  }

  self.WipeoutCookies = {
    cookieHost,
    belongsTo,
    isUsedBy,
    whitelistTest,
    getAll,
    removeCookies,
  };
})();
