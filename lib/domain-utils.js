// Shared utilities for parsing URLs and matching domains against the whitelist.
// Loaded by the popup, settings and welcome pages as a regular <script>.
// Loaded by background.js via importScripts() (MV3 service workers support it).

// Extract a hostname from a URL string. Returns null for non-http(s) schemes
// (chrome://, chrome-extension://, about:, file://, etc.) — those pages can't
// be cleaned via browsingData per-origin filters.
function getHostnameFromUrl(url) {
  if (!url) return null;
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  // Hostnames become object keys in storage; this one can't be a plain key.
  if (parsed.hostname === "__proto__") return null;
  return parsed.hostname || null;
}

// True if the hostname is a literal IP (v4 or bracketed v6).
function isIpAddress(hostname) {
  if (!hostname) return false;
  if (hostname.startsWith("[") && hostname.endsWith("]")) return true; // ipv6
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(hostname);
}

// Drop a cosmetic leading "www.". Keeps names like "www.com" intact, where
// "www" is the actual domain label rather than a prefix.
function stripWww(hostname) {
  if (!hostname.startsWith("www.")) return hostname;
  const rest = hostname.slice(4);
  return rest.includes(".") ? rest : hostname;
}

// Suffixes under which unrelated people register their own sites. Extensions
// have no access to Chrome's Public Suffix List, so this covers the common
// cases: "<generic>.<two-letter country>" plus popular shared hosts.
const GENERIC_SECOND_LEVEL = new Set([
  "ac", "co", "com", "edu", "go", "gob", "gov", "gouv", "ltd", "mil", "ne",
  "net", "nom", "or", "org", "plc", "sch",
]);
const SHARED_HOSTS = new Set([
  "appspot.com", "azurewebsites.net", "blogspot.com", "cloudfront.net",
  "firebaseapp.com", "fly.dev", "github.io", "gitlab.io", "herokuapp.com",
  "myshopify.com", "netlify.app", "onrender.com", "pages.dev", "vercel.app",
  "web.app", "wordpress.com", "workers.dev",
]);

function isPublicSuffix(host) {
  const labels = host.split(".");
  if (labels.length === 1) return host !== "localhost";
  if (SHARED_HOSTS.has(host)) return true;
  return (
    labels.length === 2 &&
    labels[1].length === 2 &&
    GENERIC_SECOND_LEVEL.has(labels[0])
  );
}

// The whitelist entry behind the popup's "Keep me logged in" button: the whole
// site (mail.google.com -> *.google.com), because sign-in often lives on a
// sibling subdomain. IPs and single-label hosts get an exact entry.
function getSiteEntry(hostname) {
  const host = getCleanupDomain(hostname);
  if (isIpAddress(host) || !host.includes(".")) {
    return { value: host, type: "apex" };
  }
  const labels = host.split(".");
  for (let i = labels.length - 2; i >= 0; i--) {
    const candidate = labels.slice(i).join(".");
    if (!isPublicSuffix(candidate)) {
      return { value: `*.${candidate}`, type: "wildcard" };
    }
  }
  return { value: host, type: "apex" };
}

// Given a hostname, produce the whitelist candidates the popup shows.
// `www.` is treated as a cosmetic prefix and stripped first — so
// www.youtube.com and youtube.com produce the same options. Order shown
// in the popup is broadest match first:
//   1. parent-wildcard (*.<working minus first label>) — only if 3+ labels
//   2. self-wildcard (*.<working-hostname>)
//   3. apex (the working hostname)
// IPs return only the apex (wildcards don't apply).
function getDomainOptions(hostname) {
  if (!hostname) return [];
  if (isIpAddress(hostname)) {
    return [{ value: hostname, type: "apex" }];
  }
  const working = stripWww(hostname);
  const labels = working.split(".");
  const options = [];
  options.push({ value: working, type: "apex" });
  if (!isPublicSuffix(working)) {
    options.push({ value: `*.${working}`, type: "wildcard" });
  }
  const parent = labels.slice(1).join(".");
  if (labels.length > 2 && !isPublicSuffix(parent)) {
    options.push({ value: `*.${parent}`, type: "wildcard" });
  }
  return options;
}

// The "site" hostname used as the cleanup target — same www-stripping rule
// as getDomainOptions, so cleanups match what the popup shows.
function getCleanupDomain(hostname) {
  if (!hostname || isIpAddress(hostname)) return hostname;
  return stripWww(hostname);
}

// Decide whether a hostname is whitelisted by the stored whitelist object.
// Wildcard entries like *.google.com match any host ending in ".google.com"
// (the leading dot prevents evilgoogle.com from matching) AND the apex
// google.com itself. Apex coverage matters because shared-auth cookies
// (e.g. .google.com SID/HSID) are scoped to the apex; cleaning google.com
// would log the user out of every *.google.com subdomain.
// Returns: { matched: boolean, reason: "apex-match" | "wildcard-match:<entry>" | "not-whitelisted" }
function getWhitelistMatch(hostname, whitelist) {
  if (!hostname || !whitelist)
    return { matched: false, reason: "not-whitelisted" };
  if (Object.prototype.hasOwnProperty.call(whitelist, hostname)) {
    return { matched: true, reason: "apex-match" };
  }
  for (const entry of Object.keys(whitelist)) {
    if (!entry.startsWith("*.")) continue;
    const suffix = entry.slice(1); // ".google.com"
    const apex = suffix.slice(1); // "google.com"
    if (hostname === apex || hostname.endsWith(suffix)) {
      return { matched: true, reason: `wildcard-match:${entry}` };
    }
  }
  return { matched: false, reason: "not-whitelisted" };
}

// Cleanup targets never carry "www.", so an entry that does could never match.
// "*.www.example.com" becomes the exact entry rather than "*.example.com", so
// normalizing never makes an entry cover more sites than were asked for.
function normalizeEntry(entry) {
  const wildcard = entry.startsWith("*.");
  const host = wildcard ? entry.slice(2) : entry;
  const stripped = stripWww(host);
  if (stripped !== host) return stripped;
  return entry;
}

// Validate a user-typed whitelist entry. Returns { ok: true, value, type } or
// { ok: false, error }. Lowercases the value. Rejects schemes, paths, spaces.
// allowSingleLabel accepts intranet names like "nas" (the popup can add those,
// so importing an exported whitelist has to take them back).
function validateWhitelistInput(raw, { allowSingleLabel = false } = {}) {
  if (typeof raw !== "string") return { ok: false, error: "Invalid input." };
  const value = raw.trim().toLowerCase();
  if (!value) return { ok: false, error: "Enter a domain." };
  if (/\s/.test(value)) return { ok: false, error: "No spaces allowed." };
  if (value.includes("://") || value.includes("/")) {
    return { ok: false, error: "Enter a domain only, not a URL." };
  }

  let type = "apex";
  let host = value;
  if (value.startsWith("*.")) {
    type = "wildcard";
    host = value.slice(2);
    if (!host)
      return { ok: false, error: "Wildcard needs a domain after '*.'." };
  } else if (value.includes("*")) {
    return { ok: false, error: "Wildcards must be of the form *.example.com." };
  }

  // Tabs report international names in punycode, so store them that way.
  if (/[^\x00-\x7f]/.test(host)) {
    try {
      host = new URL(`http://${host}`).hostname;
    } catch {
      return { ok: false, error: "That isn't a valid domain." };
    }
  }

  // IPs are allowed only as apex entries.
  if (isIpAddress(host)) {
    if (type === "wildcard")
      return { ok: false, error: "Wildcards don't apply to IPs." };
    return { ok: true, value: host, type: "apex" };
  }

  // Plausible-domain check: at least one dot, labels of [a-z0-9-], no leading/trailing hyphens.
  const labelRe = /^[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?$/;
  const labels = host.split(".");
  if (labels.length < 2 && host !== "localhost" && !allowSingleLabel)
    return { ok: false, error: "Use a full domain like example.com." };
  if (host === "__proto__") return { ok: false, error: "Invalid domain." };
  for (const label of labels) {
    if (!labelRe.test(label))
      return { ok: false, error: `Invalid domain label: "${label}".` };
  }
  if (type === "wildcard" && isPublicSuffix(host)) {
    return {
      ok: false,
      error: `*.${host} would cover many unrelated sites. Add the specific site instead.`,
    };
  }
  const normalized = normalizeEntry(type === "wildcard" ? `*.${host}` : host);
  return {
    ok: true,
    value: normalized,
    type: normalized.startsWith("*.") ? "wildcard" : "apex",
  };
}

// Expose for both classic <script> and importScripts() in service worker.
if (typeof self !== "undefined") {
  self.WipeoutDomainUtils = {
    getHostnameFromUrl,
    isIpAddress,
    getDomainOptions,
    getCleanupDomain,
    getSiteEntry,
    isPublicSuffix,
    normalizeEntry,
    getWhitelistMatch,
    validateWhitelistInput,
  };
}
