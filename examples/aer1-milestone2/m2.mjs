// AER-1 x CoreGuard — Milestone 2: native authorization-to-execution proof.
//
// Additions over the execution-assurance reference:
//   1. Native CoreGuard decision: the verdict comes from CoreGuard's payment
//      decision table (packages/agent-commerce/decision.mjs, CG-DECIDE/1), not
//      from a hand-picked verdict string. Only ALLOW becomes verdict "allow".
//   2. Three independent result axes instead of one verdict:
//        Binding      - is the execution bound to the right decision, with full
//                       tool-call arguments and one complete chain?
//        Attribution  - are the record signatures and pinned key roles valid?
//        Temporal     - is there independent evidence the authorization window
//                       covered the execution? No witness means UNVERIFIED.
//      "FULLY VERIFIED" is printed only when all three axes are VERIFIED.
//      A verified chain with no time witness stays Binding=VERIFIED,
//      Attribution=VERIFIED, Temporal=UNVERIFIED — UNKNOWN is never success.
//   3. Single-use replay enforcement: an atomic, cross-process claim (mkdir) so
//      the same decision id + nonce cannot be spent twice, including concurrent
//      attempts. Boundary: local filesystem gate, not distributed consensus.
//   4. Reciprocal reproducibility: exportReciprocalBundle writes a folder that
//      runs with node alone, with no CoreGuard service, account or network.
//
// Synthetic fixtures only. Nothing here proves the work was correct or that
// money moved.
import {
  mkdirSync,
  cpSync,
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { decide } from "../aer1-decision-binding/emit.mjs";
import { canonicalJson, digest, verifyChain } from "../aer1-approval-binding/chain.mjs";
import { signBytes, verifyBytes, verifyRecordSignature } from "../execution-assurance/assurance.mjs";
import { decidePayment } from "../../packages/agent-commerce/decision.mjs";

export const M2_VERSION = "aer1-coreguard-milestone2/1";
export const WITNESS_SCHEMA = "coreguard.aer1-milestone2.witness/1";
export const AXES = Object.freeze(["Binding", "Attribution", "Temporal"]);

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..", "..");

/**
 * Native CoreGuard decision request.
 *
 * CoreGuard's decision table maps a verification outcome to a posture
 * (ALLOW / ALLOW_UNVERIFIED / HOLD / DECLINE). Only ALLOW maps to the AER-1
 * decision verdict "allow". Every other posture maps to "hold", which the
 * approval-binding bridge refuses to turn into an offer.
 */
export function nativeDecisionRequest({
  subject = "agent:poc-caller-01",
  toolCall = { name: "live_price", arguments: { symbol: "BTC" } },
  policy = "allow one read only price lookup for BTC; no payment, no write, no other tool",
  scope = "single named tool call only",
  id = "7d3f5a1e-2b4c-4d5e-8f6a-9b0c1d2e3f40",
  createdAt = "2026-12-29T00:00:00Z",
  outcome = "VERIFIED",
  decisionPolicy = "strict",
  issuer = "CoreGuard",
} = {}) {
  const core = decidePayment({ outcome, policy: decisionPolicy });
  const verdict = core.decision === "ALLOW" ? "allow" : "hold";
  return {
    coreDecision: core,
    decisionRequest: { id, issuer, created_at: createdAt, subject, policy, scope, tool_call: toolCall, verdict },
  };
}

export function emitNativeDecision(options = {}) {
  const { decisionRequest, coreDecision } = nativeDecisionRequest(options);
  return { ...decide(decisionRequest), coreDecision };
}

function utc(value) {
  if (typeof value !== "string") return null;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?Z$/.test(value)) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

/** Sign an independent witness record over the decision and execution hashes. */
export function signWitness({ decisionId, decisionHash, executionId, executionHash, observedAt, privateKey, keyId = "witness-1" }) {
  const core = {
    schema: WITNESS_SCHEMA,
    decision_id: decisionId,
    decision_hash: decisionHash,
    execution_id: executionId,
    execution_hash: executionHash,
    observed_at: observedAt,
    key_id: keyId,
  };
  const signature = signBytes(privateKey, Buffer.from(canonicalJson(core), "utf8"));
  return { ...core, algorithm: "Ed25519", signature };
}

export function verifyWitness(witness, { decisionId, decisionHash, executionId, executionHash, witnessPublicKey, issuedAt, expiresAt, executedAt }) {
  const reasons = [];
  if (!witness || typeof witness !== "object") return { ok: false, reasons: ["no witness record"] };
  if (witness.schema !== WITNESS_SCHEMA) reasons.push("witness schema mismatch");
  if (witness.decision_id !== decisionId) reasons.push("witness decision id mismatch");
  if (witness.decision_hash !== decisionHash) reasons.push("witness decision hash mismatch");
  if (witness.execution_id !== executionId) reasons.push("witness execution id mismatch");
  if (witness.execution_hash !== executionHash) reasons.push("witness execution hash mismatch");
  const observed = utc(witness.observed_at);
  if (observed === null) reasons.push("witness observed_at is not a valid UTC timestamp");
  if (!witnessPublicKey) reasons.push("witness public key pin is missing");
  const { signature, algorithm, ...core } = witness;
  let sigOk = false;
  if (witnessPublicKey && typeof signature === "string") {
    try {
      sigOk = verifyBytes(witnessPublicKey, Buffer.from(canonicalJson(core), "utf8"), signature);
    } catch {
      sigOk = false;
    }
  }
  if (!sigOk) reasons.push("witness signature does not verify with the pinned witness key");
  const issued = utc(issuedAt);
  const expires = utc(expiresAt);
  const executed = utc(executedAt);
  if (observed !== null && issued !== null && observed < issued) reasons.push("witness observed before the decision was issued");
  if (observed !== null && expires !== null && observed > expires) reasons.push("witness observed after the decision expired");
  if (observed !== null && executed !== null && observed < executed) reasons.push("witness observed before the execution record");
  return { ok: reasons.length === 0, reasons };
}

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    return null;
  }
}

/**
 * Three independent axes over an execution-assurance pack.
 * opts: { packDir, anchorPath, anchorPin, manifestPin, now, witness?, witnessPublicKey?, consumedSet? }
 */
export function assessAxes(opts = {}) {
  const { packDir, anchorPath, witness = null, witnessPublicKey = null, consumedSet = null } = opts;
  const axes = { Binding: { result: "FAILED", detail: "" }, Attribution: { result: "FAILED", detail: "" }, Temporal: { result: "UNVERIFIED", detail: "" } };
  const pack = {
    decision: readJson(join(packDir, "decision.json")),
    attestation: readJson(join(packDir, "decision_attestation.json")),
    offer: readJson(join(packDir, "offer.json")),
    acceptance: readJson(join(packDir, "acceptance.json")),
    execution: readJson(join(packDir, "execution.json")),
    packet: readJson(join(packDir, "packet.json")),
  };
  const decisionBytes = existsSync(join(packDir, "decision.json")) ? readFileSync(join(packDir, "decision.json")) : null;
  const anchor = anchorPath ? readJson(anchorPath) : null;

  if (!pack.decision || !pack.attestation || !pack.offer || !pack.acceptance || !pack.execution || !pack.packet || !decisionBytes) {
    return finishAxes(axes, "pack files missing");
  }

  // Axis 1 — Binding: decision commitment, attestation fields, chain coverage.
  const decisionHash = digest(decisionBytes);
  const att = pack.attestation;
  const canon = canonicalJson(pack.decision) === decisionBytes.toString("utf8");
  const attBind = att.decision_id === pack.decision.id && att.decision_hash === decisionHash &&
    att.verdict === pack.decision.verdict && canonicalJson(att.tool_call) === canonicalJson(pack.decision.tool_call);
  const chain = verifyChain({ offer: pack.offer, acceptance: pack.acceptance, execution: pack.execution, packet: pack.packet });
  const bindingOk = canon && attBind && chain.outcome === "CHAIN VERIFIED" && pack.decision.verdict === "allow";
  axes.Binding = bindingOk
    ? { result: "VERIFIED", detail: `decision ${pack.decision.id} hash ${decisionHash}, chain CHAIN VERIFIED` }
    : { result: "FAILED", detail: `canonical=${canon}, attestation-bind=${attBind}, chain=${chain.outcome}, verdict=${pack.decision.verdict}` };

  // Axis 2 — Attribution: every record signature against pinned anchor keys.
  if (!anchor || !Array.isArray(anchor.keys)) {
    axes.Attribution = { result: "UNVERIFIED", detail: "trust anchor missing or unreadable" };
  } else {
    const bad = [];
    const keys = new Map(anchor.keys.map((k) => [k.key_id, k]));
    const names = ["attestation", "offer", "acceptance", "execution", "packet"];
    for (const name of names) {
      const verdict = verifyRecordSignature(pack[name], keys);
      if (!verdict.ok) bad.push(`${name}:${verdict.code}`);
    }
    axes.Attribution = bad.length === 0
      ? { result: "VERIFIED", detail: "all five records verify with pinned anchor keys" }
      : { result: "FAILED", detail: `signature checks failed: ${bad.join(", ")}` };
  }

  // Axis 3 — Temporal: independent witness inside the authorization window.
  if (!witness) {
    axes.Temporal = { result: "UNVERIFIED", detail: "no independent witness record supplied; chain and signatures do not prove time" };
  } else {
    const verdict = verifyWitness(witness, {
      decisionId: pack.decision.id,
      decisionHash,
      executionId: pack.execution.id,
      executionHash: pack.execution.output_hash,
      witnessPublicKey,
      issuedAt: att.issued_at,
      expiresAt: att.expires_at,
      executedAt: pack.execution.created_at,
    });
    const ordered = [pack.offer, pack.acceptance, pack.execution, pack.packet]
      .map((r) => ({ t: utc(r.created_at), name: r.id }))
      .every((entry, i, arr) => entry.t !== null && (i === 0 || entry.t >= arr[i - 1].t));
    axes.Temporal = verdict.ok && ordered
      ? { result: "VERIFIED", detail: `witness observed_at ${witness.observed_at} inside ${att.issued_at}..${att.expires_at}` }
      : { result: "FAILED", detail: [...verdict.reasons, ...(ordered ? [] : ["record timestamps out of order"])].join("; ") };
  }

  return finishAxes(axes, null, consumedSet, pack);
}

function finishAxes(axes, structural, consumedSet = null, pack = null) {
  let overall = "NOT FULLY VERIFIED";
  if (structural) overall = `NOT FULLY VERIFIED (${structural})`;
  else if (AXES.every((a) => axes[a].result === "VERIFIED")) overall = "FULLY VERIFIED";
  else overall = `NOT FULLY VERIFIED (${AXES.map((a) => `${a}=${axes[a].result}`).join(", ")})`;
  return { overall, fullyVerified: overall === "FULLY VERIFIED", axes, consumed: consumedSet, pack };
}

/**
 * Atomic single-use claim. mkdir is exclusive on a local filesystem, so two
 * concurrent callers (threads or processes) cannot both win.
 * Returns { claimed: true } or { claimed: false, reason: "ALREADY_CONSUMED" }.
 */
export function claimSingleUse(ledgerDir, { decisionId, nonce }) {
  mkdirSync(ledgerDir, { recursive: true });
  const key = createHash("sha256").update(`${decisionId}\0${nonce}`).digest("hex");
  try {
    mkdirSync(join(ledgerDir, key));
    return { claimed: true, key };
  } catch (error) {
    if (error?.code === "EEXIST") return { claimed: false, reason: "ALREADY_CONSUMED", key };
    throw error;
  }
}

/** Copy a self-contained offline verifier bundle: node alone is enough. */
export function exportReciprocalBundle(outDir, { witness = null } = {}) {
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  const src = join(ROOT, "examples", "execution-assurance");
  cpSync(join(src, "pack"), join(outDir, "pack"), { recursive: true });
  cpSync(join(src, "anchor"), join(outDir, "anchor"), { recursive: true });
  cpSync(join(src, "expectations.json"), join(outDir, "expectations.json"));
  cpSync(join(src, "verify.mjs"), join(outDir, "verify.mjs"));
  cpSync(join(src, "assurance.mjs"), join(outDir, "assurance.mjs"));
  cpSync(join(src, "..", "aer1-approval-binding", "chain.mjs"), join(outDir, "chain.mjs"));
  cpSync(join(src, "..", "aer1-approval-binding", "check_chain.py"), join(outDir, "check_chain.py"));
  cpSync(join(src, "..", "aer1-decision-binding", "emit.mjs"), join(outDir, "emit.mjs"));
  // Rewrite the two relative imports so the folder is flat and portable.
  const assuranceText = readFileSync(join(outDir, "assurance.mjs"), "utf8");
  writeFileSync(join(outDir, "assurance.mjs"), assuranceText
    .replaceAll('"../aer1-approval-binding/chain.mjs"', '"./chain.mjs"')
    .replaceAll('"../aer1-decision-binding/emit.mjs"', '"./emit.mjs"'));
  if (witness) writeFileSync(join(outDir, "witness.json"), JSON.stringify(witness, null, 2) + "\n");
  const files = [];
  const walk = (dir, rel = "") => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      const r = rel ? `${rel}/${name}` : name;
      if (statSync(p).isDirectory()) walk(p, r);
      else files.push(r);
    }
  };
  walk(outDir);
  files.sort();
  const lines = files.map((r) => `${digest(readFileSync(join(outDir, r)))}  ${r}`);
  writeFileSync(join(outDir, "MANIFEST.sha256"), lines.join("\n") + "\n");
  return { dir: outDir, files: files.length + 1 };
}
