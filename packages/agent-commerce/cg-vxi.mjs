/**
 * CG-VXI/1 — CoreGuard Verified Execution Interoperability (proposal artifact).
 *
 * Binds one AER-1 receipt to one CoreGuard authorization evaluation as a
 * separate, domain-separated record. This module does NOT change AER-1
 * semantics and creates no authorization by itself: it only digests
 * already-measured facts into a tamper-evident binding whose verification
 * is independent of the producer's success response.
 *
 * BOUNDARY: a matching digest proves the binding record was not altered
 * after sealing. It does not prove the execution happened, that the
 * authorization was legitimate, or that anything is safe. UNKNOWN outcomes
 * seal as `reconcile_required` and can never seal as executed.
 */

import { createHash } from "node:crypto";

export const CG_VXI_VERSION = "CG-VXI/1";
const DOMAIN = "coreguard-cg-vxi/1";

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}
const sha256hex = (text) => createHash("sha256").update(text, "utf8").digest("hex");
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const nonEmpty = (v) => typeof v === "string" && v.length > 0;

/**
 * sealBinding({ aer1ReceiptId, aer1OutputHash, aer1ProvenanceClass,
 *               intentDigest, policyHash, decision, outcome })
 * decision: "ALLOW" | "DENY"
 * outcome:  "executed" | "not_executed" | "unknown"
 * Returns a frozen sealed record; throws on malformed input (fail closed).
 */
export function sealBinding(input = {}) {
  const { aer1ReceiptId, aer1OutputHash, aer1ProvenanceClass, intentDigest, policyHash, decision, outcome } = input;
  if (!nonEmpty(aer1ReceiptId) || !nonEmpty(aer1OutputHash) || !nonEmpty(aer1ProvenanceClass)) {
    throw new Error("CG-VXI: aer1ReceiptId, aer1OutputHash and aer1ProvenanceClass are required");
  }
  if (!/^sha256:[0-9a-f]{64}$/.test(aer1OutputHash) || !/^sha256:[0-9a-f]{64}$/.test(intentDigest ?? "") || !/^sha256:[0-9a-f]{64}$/.test(policyHash ?? "")) {
    throw new Error("CG-VXI: outputHash, intentDigest and policyHash must be sha256:<64 lowercase hex>");
  }
  if (!["ALLOW", "DENY"].includes(decision)) throw new Error("CG-VXI: decision must be ALLOW or DENY");
  if (!["executed", "not_executed", "unknown"].includes(outcome)) throw new Error("CG-VXI: outcome must be executed|not_executed|unknown");
  const state = outcome === "unknown" ? "reconcile_required" : decision === "ALLOW" && outcome === "executed" ? "executed_bound" : "not_executed_bound";
  const body = {
    v: 1,
    domain: DOMAIN,
    aer1ReceiptId, aer1OutputHash, aer1ProvenanceClass,
    intentDigest, policyHash, decision, outcome, state,
  };
  const bindingDigest = `sha256:${sha256hex(`${DOMAIN}\n${canonicalJson(body)}`)}`;
  return Object.freeze({ ...body, bindingDigest });
}

/**
 * verifyBinding(sealed, aer1Receipt) — independent recomputation.
 * aer1Receipt: { id, output_hash, provenance_class } as presented.
 * Returns { ok, problems[] }; ok=false on any mismatch. Never trusts the
 * sealed record's own claims without recomputing.
 */
export function verifyBinding(sealed, aer1Receipt) {
  const problems = [];
  if (!isObj(sealed)) return { ok: false, problems: ["sealed record is not an object"] };
  if (sealed.domain !== DOMAIN || sealed.v !== 1) problems.push("domain/version mismatch");
  if (!isObj(aer1Receipt)) return { ok: false, problems: [...problems, "aer1 receipt is not an object"] };
  if (sealed.aer1ReceiptId !== aer1Receipt.id) problems.push("receipt id mismatch");
  if (sealed.aer1OutputHash !== aer1Receipt.output_hash) problems.push("output_hash mismatch");
  if (sealed.aer1ProvenanceClass !== aer1Receipt.provenance_class) problems.push("provenance_class mismatch");
  const { bindingDigest, ...body } = sealed;
  const recomputed = `sha256:${sha256hex(`${DOMAIN}\n${canonicalJson(body)}`)}`;
  if (bindingDigest !== recomputed) problems.push("binding digest mismatch (record was altered after sealing)");
  if (sealed.outcome === "unknown" && sealed.state !== "reconcile_required") problems.push("unknown outcome must seal as reconcile_required");
  if (sealed.state === "executed_bound" && !(sealed.decision === "ALLOW" && sealed.outcome === "executed")) {
    problems.push("executed_bound requires ALLOW + executed");
  }
  return { ok: problems.length === 0, problems };
}

/** Self-check for callers that cannot run the test suite. */
export function selfCheck() {
  const h = (c) => `sha256:${sha256hex(c)}`;
  const receipt = { id: "11111111-1111-4111-8111-111111111111", output_hash: h("payload"), provenance_class: "EXECUTED BY ZAMBO" };
  const sealed = sealBinding({
    aer1ReceiptId: receipt.id, aer1OutputHash: receipt.output_hash, aer1ProvenanceClass: receipt.provenance_class,
    intentDigest: h("intent"), policyHash: h("policy"), decision: "ALLOW", outcome: "executed",
  });
  const unknown = sealBinding({
    aer1ReceiptId: receipt.id, aer1OutputHash: receipt.output_hash, aer1ProvenanceClass: receipt.provenance_class,
    intentDigest: h("intent"), policyHash: h("policy"), decision: "ALLOW", outcome: "unknown",
  });
  const tampered = { ...sealed, decision: "DENY" };
  const checks = [
    { name: "sealed binding verifies against its receipt", pass: verifyBinding(sealed, receipt).ok },
    { name: "unknown seals as reconcile_required, never executed", pass: unknown.state === "reconcile_required" },
    { name: "tampered decision is detected", pass: verifyBinding(tampered, receipt).ok === false },
    { name: "swapped receipt is detected", pass: verifyBinding(sealed, { ...receipt, id: "22222222-2222-4222-8222-222222222222" }).ok === false },
  ];
  return Object.freeze({ ok: checks.every((c) => c.pass), checks });
}
