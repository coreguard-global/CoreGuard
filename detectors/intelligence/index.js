// PROTOTYPE: deterministic claim-vs-proof source gate.
// A claim must cite at least `minPrimarySources` primary references on HTTPS
// hosts explicitly allowlisted by the caller. Lexical and structural only:
// it never browses, fetches, or certifies that a source says what is claimed.
// Fail-closed: missing, malformed, or unverified context -> NOT_VERIFIED.
const TIERS = new Set(["PRIMARY", "SECONDARY", "SOCIAL"]);
const HOST_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;

function nonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function hostAllowed(hostname, allowedHosts) {
  return allowedHosts.some((allowed) => hostname === allowed || hostname.endsWith(`.${allowed}`));
}

export function detectIntelligence(input = {}) {
  const unknown = () => ({
    status: "PROTOTYPE",
    verdict: "NOT_VERIFIED",
    not_verified: ["Missing, invalid, or untrusted claim context"],
    reasons: [],
  });
  if (!input || typeof input !== "object") return unknown();
  const { contextVerified, claim, allowedHosts, minPrimarySources } = input;
  if (
    contextVerified !== true ||
    !claim ||
    typeof claim !== "object" ||
    !nonEmptyString(claim.text) ||
    !Array.isArray(claim.sources) ||
    !Number.isSafeInteger(minPrimarySources) ||
    minPrimarySources < 1 ||
    !Array.isArray(allowedHosts) ||
    allowedHosts.length === 0 ||
    !allowedHosts.every((h) => typeof h === "string" && HOST_RE.test(h))
  ) {
    return unknown();
  }
  const parsed = [];
  for (const source of claim.sources) {
    if (!source || typeof source !== "object" || typeof source.url !== "string" || !TIERS.has(source.tier)) {
      return unknown();
    }
    let url;
    try {
      url = new URL(source.url);
    } catch {
      return unknown();
    }
    parsed.push({ url, tier: source.tier });
  }
  const reasons = [];
  if (parsed.length === 0) reasons.push("NO_SOURCES");
  if (parsed.some((s) => s.url.protocol !== "https:")) reasons.push("NON_HTTPS_SOURCE");
  if (parsed.some((s) => s.url.username || s.url.password)) reasons.push("URL_CREDENTIALS");
  if (parsed.some((s) => s.url.hostname.toLowerCase().includes("xn--"))) reasons.push("LOOKALIKE_HOST");
  else if (parsed.some((s) => !hostAllowed(s.url.hostname.toLowerCase(), allowedHosts))) {
    reasons.push("SOURCE_HOST_NOT_ALLOWED");
  }
  const primaryCount = parsed.filter((s) => s.tier === "PRIMARY").length;
  if (parsed.length > 0 && primaryCount < minPrimarySources) reasons.push("INSUFFICIENT_PRIMARY_SOURCES");
  return {
    status: "PROTOTYPE",
    verdict: reasons.length ? "REJECTED" : "VERIFIED",
    not_verified: [],
    reasons,
  };
}
