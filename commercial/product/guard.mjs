/**
 * CoreGuard Agent Guard — the sellable façade (CG-AG/1).
 *
 * Composes three things without rebuilding any engine:
 *   1. license verification  (signed Ed25519 token, offline)
 *   2. plan metering        (local, deterministic, fail-closed at quota)
 *   3. the committed AC-FW/1 authorization firewall + CGCR/1 consent receipts
 *      in packages/agent-commerce (reused as-is)
 *
 * Precedence: a missing/invalid/expired license or an exceeded free quota
 * answers DENY with a named reason BEFORE the engine decides anything. The
 * license check is never skipped silently. Fail-closed end to end.
 *
 * Boundary (standing): Agent Guard REFUSES — it never signs, submits or
 * broadcasts; VERIFIED ≠ SAFE; actor is declared, never detected.
 */

import { createConsent } from "../../packages/agent-commerce/index.mjs";
import { authorizeRequest as engineAuthorizeRequest, reviewExecution as engineReviewExecution, createFirewall } from "../../packages/agent-commerce/firewall.mjs";
import { verifyLicense } from "./license.mjs";
import { admitUsage } from "./meter.mjs";

export const GUARD_VERSION = "CG-AG/1";
export const GUARD_BOUNDARY =
  "Agent Guard refuses — it never signs, submits or broadcasts; VERIFIED ≠ SAFE; delivery conformity (DDE/1) is never decided.";

function denial(code, detail, extra = {}) {
  return {
    decision: "DENY",
    reasons: [{ code, detail }],
    guard: { version: GUARD_VERSION, stage: "COMMERCIAL_GATE", ...extra },
  };
}

/**
 * Create a licensed guard bound to one license token and one meter file.
 * @param {object} opts
 * @param {string} opts.licenseToken
 * @param {string} opts.publicKeyPem
 * @param {string} [opts.statePath]  - JSON meter file; omit for in-memory (no persistence)
 * @param {number} opts.nowSeconds   - caller-pinned time (checked at each call)
 * @param {Set<string>} [opts.consumedSet] - firewall single-use ledger
 */
export function createGuard({ licenseToken, publicKeyPem, statePath, nowSeconds, consumedSet = null } = {}) {
  const firewall = createFirewall({ consumedSet });
  const pinnedNow = () => nowSeconds;

  function commercialGate(now) {
    const lic = verifyLicense(licenseToken, { publicKeyPem, nowSeconds: now });
    if (!lic.valid) return { ok: false, denial: denial(lic.code, lic.detail ?? "license refused") };
    const meter = admitUsage({
      statePath,
      licenseId: lic.licenseId,
      plan: lic.plan,
      nowSeconds: now,
    });
    if (!meter.allowed) {
      return { ok: false, denial: denial(meter.code, "monthly included receipts exhausted on the free plan", { meter }) };
    }
    return { ok: true, license: lic, meter };
  }

  async function approve({ intent, policy, declaredTrace, nowSeconds: callNow } = {}) {
    const now = callNow ?? pinnedNow();
    const gate = commercialGate(now);
    if (!gate.ok) return gate.denial;
    const consent = await createConsent({ intent, policy, declaredTrace, nowSeconds: now });
    return { decision: "ALLOW", consent, guard: { version: GUARD_VERSION, stage: "COMMERCIAL_GATE", license: gate.license, meter: gate.meter } };
  }

  async function authorizeRequest({ nowSeconds: callNow, ...args } = {}) {
    const now = callNow ?? pinnedNow();
    const gate = commercialGate(now);
    if (!gate.ok) return gate.denial;
    const res = await engineAuthorizeRequest({ ...args, nowSeconds: now });
    return { ...res, guard: { version: GUARD_VERSION, license: gate.license, meter: gate.meter } };
  }

  async function reviewExecution(args = {}) {
    const now = args.nowSeconds ?? pinnedNow();
    const gate = commercialGate(now);
    if (!gate.ok) return gate.denial;
    const { nowSeconds: _ignored, ...rest } = args;
    const res = await engineReviewExecution(rest);
    return { ...res, guard: { version: GUARD_VERSION, license: gate.license, meter: gate.meter } };
  }

  return { version: GUARD_VERSION, boundary: GUARD_BOUNDARY, approve, authorizeRequest, reviewExecution };
}
