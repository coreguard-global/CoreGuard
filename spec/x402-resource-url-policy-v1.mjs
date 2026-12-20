/**
 * x402-resource-url-policy-v1 — the single source for the resource.url
 * whitespace policy named in `x402-terms-canonicalization-v0.1` (§2, §3, §10).
 *
 * This file is the only place the set, the layer and the rule are decided.
 * Every other statement of the policy is derived:
 *
 *   - `scripts/x402-resource-url-check.mjs` imports `classify` and the sets from
 *     here instead of declaring its own;
 *   - §2's list, every §3 control row and the `WS` literal in §10 are compared
 *     against this module by `node scripts/x402-policy-sync.mjs`, which exits 1
 *     on any disagreement (it found U+001C–U+001F missing from this set, which is
 *     why they are named here);
 *   - `test/canonicalization/x402-policy-sync.test.mjs` runs that command on the
 *     committed spec and on mutated copies, so the guard is proven to bite.
 *
 * Changing a set here is a policy change: bump `POLICY_ID`, update the spec text
 * and the fixture, and the sync command plus the pinned report digest will tell
 * you every surface that has not followed.
 */

export const POLICY_ID = "x402-resource-url-policy-v1";

/**
 * Unicode White_Space, 25 code points. Named, not inherited: three runtimes
 * disagree at U+001C–U+001F (CPython adds them), U+FEFF (ECMAScript trims it)
 * and U+0085 (ECMAScript keeps it), so importing a host trim would import a
 * different spec in each language.
 */
export const TRIM_SET = [
  0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x20, 0x85, 0xa0, 0x1680,
  0x2000, 0x2001, 0x2002, 0x2003, 0x2004, 0x2005, 0x2006, 0x2007, 0x2008, 0x2009, 0x200a,
  0x2028, 0x2029, 0x202f, 0x205f, 0x3000,
];

/**
 * Kept by the binder, refused one layer down at host resolution. Named here so a
 * checker cannot silently promote them to a P0 veto (which would make it refuse
 * values the spec binds) or drop them entirely (which would make it accept a URL
 * no host resolves).
 *
 * U+001C–U+001F are in this set and not in the trim set: CPython's `str.isspace`
 * treats them as space, they are not Unicode White_Space, and no host resolves a
 * raw C0 separator in the authority — the same layer statement as U+200B and
 * U+FEFF, which are invisible but trim-kept. The §3 control table names this layer
 * for every row; if this set and that table disagree, `x402-policy-sync` fails.
 */
export const HOST_RESOLUTION_ONLY = [0x001c, 0x001d, 0x001e, 0x001f, 0x200b, 0xfeff];

export const TRIM_RULE = "leading and trailing only, at most once per end, no interior removal";

const TRIM = new Set(TRIM_SET);
const HOST_ONLY = new Set(HOST_RESOLUTION_ONLY);

/** The trim, exactly as the set defines it — no host `trim`, no locale. */
export function trimUrl(s) {
  const c = [...s];
  let i = 0, j = c.length;
  while (i < j && TRIM.has(c[i].codePointAt(0))) i++;
  while (j > i && TRIM.has(c[j - 1].codePointAt(0))) j--;
  return c.slice(i, j).join("");
}

/** The policy, in one place. Returns { outcome, identity?, code?, layer?, note? }. */
export function classify(resource) {
  if (resource === undefined || resource === null || !("url" in resource)) {
    return { outcome: "absent", identity: "" };
  }
  const url = resource.url;
  if (url === null) return { outcome: "absent", identity: "" };
  if (typeof url !== "string") return { outcome: "veto", code: "P0_VETO: resource_not_string" };
  const id = trimUrl(url);
  if (id.length === 0) return { outcome: "veto", code: "P0_VETO: url_empty_after_trim" };
  const invisible = [...id].some((ch) => HOST_ONLY.has(ch.codePointAt(0)));
  return invisible
    ? { outcome: "bind", identity: id, layer: "host_resolution", note: "kept by the binder; refusal belongs to host resolution" }
    : { outcome: "bind", identity: id };
}

const hex = (cp) => `U+${cp.toString(16).toUpperCase().padStart(4, "0")}`;

/** Canonical shape of the policy, so one digest covers the whole decision. */
export function policyShape() {
  return {
    policyId: POLICY_ID,
    trimRule: TRIM_RULE,
    trimSet: TRIM_SET.map(hex),
    hostResolutionOnly: HOST_RESOLUTION_ONLY.map(hex),
  };
}
