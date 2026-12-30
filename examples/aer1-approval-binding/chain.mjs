// Node implementation of the AER-1 approval-binding chain check.
//
// Mirrors check_chain.py (outcome classes and exit codes 0 / 1 / 2) and adds
// a bridge that binds a CoreGuard authorization decision record
// (examples/aer1-decision-binding/decision.json) into the profile's offer
// citation. Node built-ins only; no network, no key, no account.
//
// Outcome classes, following draft-zambo-aer1-26 section 6:
//   CHAIN VERIFIED            exit 0
//   CHAIN VERIFICATION FAILED exit 1  (hash/citation/structure does not hold)
//   REJECTED: <reason>        exit 2  (records authentic, chain not covered)
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

export const PROFILE_ID = "aer1-approval-binding/profile-1";

// Thrown when the decision bridge refuses to build an AER-1 offer.
export class DecisionBridgeError extends Error {
  constructor(code, message) {
    super(message || code);
    this.name = "DecisionBridgeError";
    this.code = code;
  }
}

export function canonicalJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
  const keys = Object.keys(value).sort();
  return "{" + keys.map((k) => JSON.stringify(k) + ":" + canonicalJson(value[k])).join(",") + "}";
}

export function sha256Hex(data) {
  return createHash("sha256").update(data).digest("hex");
}

export function digest(data) {
  return "sha256:" + sha256Hex(data);
}

export function payloadOf(record) {
  return JSON.parse(Buffer.from(record.canonical_bytes, "base64").toString("utf8"));
}

export function makeRecord({ id, tool, createdAt, provenanceClass, payload, raw = null }) {
  const bytes = raw ?? Buffer.from(canonicalJson(payload), "utf8");
  const meta = { created_at: createdAt, id, provenance_class: provenanceClass, tool };
  return {
    id,
    receipt_schema_version: "0.4",
    receipt_type: "execution",
    tool,
    created_at: createdAt,
    provenance_class: provenanceClass,
    hash_algorithm: "sha256",
    canonical_bytes: bytes.toString("base64"),
    canonical_byte_length: bytes.length,
    output_hash: digest(bytes),
    input_hash: digest(Buffer.from(canonicalJson(payload.inputs), "utf8")),
    metadata_hash: digest(Buffer.from(canonicalJson(meta), "utf8")),
    metadata_layout: "canonical JSON (sorted keys, compact) of {created_at, id, provenance_class, tool}",
    verification_status: "not_verified",
  };
}

export function cite(record) {
  return { id: record.id, output_hash: record.output_hash };
}

export function loadChain(dir) {
  const out = {};
  for (const name of ["offer", "acceptance", "execution", "packet"]) {
    try {
      out[name] = JSON.parse(readFileSync(join(dir, `${name}.json`), "utf8"));
    } catch {
      // absent record
    }
  }
  return out;
}

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Verify one approval-binding chain. Returns { outcome, exitCode, checks,
 * failures, rejection } where outcome is CHAIN VERIFIED, CHAIN VERIFICATION
 * FAILED or REJECTED: <reason>.
 */
export function verifyChain(records) {
  const checks = [];
  const failures = [];
  const rejection = [];
  const check = (name, ok, detail) => {
    checks.push({ name, ok: Boolean(ok), detail });
    return Boolean(ok);
  };

  const { offer, acceptance, execution, packet } = records ?? {};
  if (!isObject(offer) || !isObject(acceptance)) {
    check("chain files load", false, "offer.json and acceptance.json are required");
    return { outcome: "CHAIN VERIFICATION FAILED", exitCode: 1, checks, failures: ["offer.json and acceptance.json are required"], rejection };
  }

  // Step 1: every record verifies on its own bytes.
  for (const [name, record] of Object.entries({ offer, acceptance, execution, packet })) {
    if (!isObject(record)) continue;
    let ok = false;
    let detail = "";
    try {
      const raw = Buffer.from(record.canonical_bytes, "base64");
      const payload = JSON.parse(raw.toString("utf8"));
      const okHash = digest(raw) === record.output_hash;
      const okLen = raw.length === record.canonical_byte_length;
      const meta = { created_at: record.created_at, id: record.id, provenance_class: record.provenance_class, tool: record.tool };
      const okMeta = digest(Buffer.from(canonicalJson(meta), "utf8")) === record.metadata_hash;
      const okCanon = canonicalJson(payload) === raw.toString("utf8");
      const okInput = digest(Buffer.from(canonicalJson(payload.inputs), "utf8")) === record.input_hash;
      const tool = record.tool;
      const okTool = isObject(tool) && ["name", "version", "scope"].every((k) => typeof tool[k] === "string" && tool[k].length > 0) && payload.tool === tool.name;
      const okEnvelope = record.receipt_schema_version === "0.4" && record.receipt_type === "execution" && record.hash_algorithm === "sha256";
      ok = okHash && okLen && okMeta && okCanon && okInput && okTool && okEnvelope;
      detail = `output_hash ${okHash ? "recomputes" : "DOES NOT recompute"}, byte length ${okLen ? "matches" : "MISMATCH"}, metadata_hash ${okMeta ? "recomputes" : "DOES NOT recompute"}, canonical payload ${okCanon ? "ok" : "NOT canonical"}, input_hash ${okInput ? "recomputes" : "DOES NOT recompute"}, envelope ${okTool && okEnvelope ? "ok" : "INVALID"}`;
    } catch (error) {
      ok = false;
      detail = `${error?.name ?? "Error"}: ${error?.message ?? String(error)}`;
    }
    if (!check(`${name} record verifies on its own bytes`, ok, detail)) {
      failures.push(`${name} record does not verify on its own bytes`);
    }
  }
  if (failures.length > 0) {
    return { outcome: "CHAIN VERIFICATION FAILED", exitCode: 1, checks, failures, rejection };
  }

  const offerP = payloadOf(offer);
  const accP = payloadOf(acceptance);
  const offerCite = cite(offer);

  // Step 2: acceptance cites this exact offer.
  const citedIn = accP.inputs?.offer ?? {};
  const citedOut = accP.outputs?.offer ?? {};
  if (!check("acceptance cites the offer by id and output_hash", canonicalJson(citedIn) === canonicalJson(offerCite) && canonicalJson(citedOut) === canonicalJson(offerCite), `acceptance carries ${canonicalJson(citedOut)}, offer recomputes to ${canonicalJson(offerCite)}`)) {
    failures.push("acceptance citation does not match the offer record");
  }

  // Step 3a: responder is the counterparty the offer named.
  const namedTo = offerP.inputs?.to;
  const responder = accP.inputs?.responder;
  if (!check("acceptance responder is the counterparty the offer named", responder === namedTo, `offer names ${namedTo}, acceptance responder is ${responder}`)) {
    rejection.push(`acceptance responder ${responder} is not the counterparty the offer named (${namedTo})`);
  }

  // job_id agreement across present records.
  const jobId = offerP.inputs?.job_id;
  const jobSources = { offer: jobId, acceptance: accP.outputs?.job_id };
  if (isObject(execution)) jobSources.execution = payloadOf(execution).outputs?.job_id;
  if (isObject(packet)) {
    const pktP = payloadOf(packet);
    jobSources.packet = pktP.inputs?.job_id;
    jobSources["packet delivered"] = pktP.outputs?.delivered?.job_id;
  }
  const badJobs = Object.entries(jobSources).filter(([, value]) => value !== jobId);
  if (!check("every record names the same job_id", badJobs.length === 0, `offer job_id is ${JSON.stringify(jobId)}, differing members: ${JSON.stringify(Object.fromEntries(badJobs))}`)) {
    rejection.push("records name different job_id values");
  }

  // Step 4a: verdict.
  const verdict = accP.outputs?.verdict;
  const reason = accP.outputs?.reason ?? "";
  if (verdict === "refused") {
    const okReason = typeof reason === "string" && reason.trim() !== "";
    if (!check("refusal carries its recorded reason", okReason, okReason ? `reason recorded: ${JSON.stringify(reason)}` : "refusal has no non-empty reason")) {
      failures.push("refusal record carries no reason");
    }
    if (isObject(execution) || isObject(packet)) rejection.push("an execution or packet cites a refused acceptance; a refusal covers no work");
    else rejection.push(`offer refused by the counterparty: ${reason}`);
  } else if (verdict !== "accepted") {
    rejection.push(`acceptance verdict is ${JSON.stringify(verdict)}, not accepted`);
  }

  if (verdict === "accepted") {
    if (!isObject(execution) && isObject(packet)) {
      if (!check("packet cites an execution receipt that is present", false, "packet.json is present but execution.json is missing")) {
        failures.push("packet cites an execution receipt that is not present");
      }
    } else if (!isObject(execution)) {
      rejection.push("accepted offer has no execution receipt; the chain is incomplete");
    } else if (!isObject(packet)) {
      rejection.push("accepted chain has no handover packet; the chain is incomplete");
    }
  }

  if (isObject(execution) && verdict === "accepted") {
    const exeP = payloadOf(execution);
    const accCite = cite(acceptance);
    if (!check("execution cites the acceptance by id and output_hash", canonicalJson(exeP.inputs?.acceptance ?? {}) === canonicalJson(accCite), `execution carries ${canonicalJson(exeP.inputs?.acceptance ?? {})}, acceptance recomputes to ${canonicalJson(accCite)}`)) {
      failures.push("execution citation does not match the acceptance record");
    }
    const allowedExecutor = accP.outputs?.executor ?? namedTo;
    const executor = exeP.inputs?.executor;
    if (!check("executor is the accepting counterparty", executor === allowedExecutor, `executor is ${executor}, acceptance covers ${allowedExecutor}`)) {
      rejection.push(`executor ${executor} is not the party the acceptance covers (${allowedExecutor})`);
    }
    const proposed = offerP.inputs?.tool_call;
    const ran = exeP.inputs?.tool_call;
    if (!check("the executed tool call is the proposed tool call (coverage)", isObject(proposed) && isObject(ran) && canonicalJson(ran) === canonicalJson(proposed), `offer proposed ${canonicalJson(proposed)}, execution ran ${canonicalJson(ran)}`)) {
      rejection.push("the execution is for a job the acceptance never covered");
    }
    if (!check("execution tool matches the executed tool name", isObject(ran) && execution.tool?.name === ran.name && exeP.tool === ran.name, `record tool is ${execution.tool?.name}, executed tool call is ${ran?.name}`)) {
      failures.push("execution record tool does not match the executed tool call");
    }
  }

  if (isObject(packet) && isObject(execution) && verdict === "accepted") {
    const pktP = payloadOf(packet);
    const pins = pktP.inputs ?? {};
    const accCite = cite(acceptance);
    const exeCite = cite(execution);
    const okPins = canonicalJson(pins.offer ?? {}) === canonicalJson(offerCite) &&
      canonicalJson(pins.acceptance ?? {}) === canonicalJson(accCite) &&
      canonicalJson(pins.execution_receipt ?? {}) === canonicalJson(exeCite);
    if (!check("packet cites offer, acceptance and execution by id and output_hash", okPins, `packet inputs carry offer ${canonicalJson(pins.offer ?? {})}, acceptance ${canonicalJson(pins.acceptance ?? {})}, execution ${canonicalJson(pins.execution_receipt ?? {})}`)) {
      failures.push("packet citation does not match a chain record");
    }
    const delivered = pktP.outputs?.delivered?.result;
    const ranResult = payloadOf(execution).outputs?.result;
    if (!check("packet delivered result is the execution result", canonicalJson(delivered) === canonicalJson(ranResult), "delivered result in packet compared with the execution record's committed result")) {
      failures.push("packet delivered result differs from the execution record");
    }
    if (!check("packet declares the chain complete", pktP.outputs?.chain === "complete", `packet outputs.chain is ${JSON.stringify(pktP.outputs?.chain)}`)) {
      failures.push("packet does not declare a complete chain");
    }
  }

  // Step 5: created_at order (form and order only).
  const order = ["offer", "acceptance", "execution", "packet"].filter((n) => isObject(records[n])).map((n) => records[n].created_at);
  const sorted = [...order].sort();
  if (!check("created_at order along the chain", JSON.stringify(order) === JSON.stringify(sorted), `order is ${JSON.stringify(order)}`)) {
    rejection.push("records are out of order along the chain");
  }

  if (failures.length > 0) return { outcome: "CHAIN VERIFICATION FAILED", exitCode: 1, checks, failures, rejection };
  if (rejection.length > 0) return { outcome: `REJECTED: ${rejection[0]}`, exitCode: 2, checks, failures, rejection };
  return { outcome: "CHAIN VERIFIED", exitCode: 0, checks, failures, rejection };
}

export function expectedClass(expectedOutcome) {
  if (expectedOutcome === "CHAIN VERIFIED") return "CHAIN VERIFIED";
  if (expectedOutcome === "CHAIN VERIFICATION FAILED") return "CHAIN VERIFICATION FAILED";
  if (expectedOutcome === "REJECTED") return "REJECTED";
  return "UNKNOWN";
}

export function outcomeClass(verdict) {
  if (verdict.outcome === "CHAIN VERIFIED") return "CHAIN VERIFIED";
  if (verdict.outcome === "CHAIN VERIFICATION FAILED") return "CHAIN VERIFICATION FAILED";
  if (verdict.outcome.startsWith("REJECTED")) return "REJECTED";
  return "UNKNOWN";
}

export function listVectorDirs(vectorsRoot) {
  return readdirSync(vectorsRoot)
    .filter((name) => statSync(join(vectorsRoot, name)).isDirectory())
    .sort()
    .map((name) => ({ name, dir: join(vectorsRoot, name) }));
}

/**
 * Build a complete approval-binding chain whose offer commits a CoreGuard
 * authorization decision record by id and hash. The decision record is the
 * emitted CoreGuard record (synthetic fixture in this repository); the
 * execution result is synthetic and labelled as such.
 */
export function buildDecisionBoundChain({ decisionBytes, decision, result, createdAt = "2026-12-29T19:00:00Z", to = "agent:bravo", jobId = "job-coreguard-decision-1" }) {
  if (!isObject(decision) || typeof decision.id !== "string" || decision.id.length === 0) {
    throw new DecisionBridgeError("INVALID_DECISION", "INVALID_DECISION: bridge needs a CoreGuard decision record with an id (synthetic fixture only)");
  }
  if (decision.verdict !== "allow") {
    throw new DecisionBridgeError("DECISION_NOT_ALLOW", `DECISION_NOT_ALLOW: bridge refuses to build an AER-1 offer from a decision with verdict ${JSON.stringify(decision.verdict)}; only allow permits an offer (synthetic fixture policy)`);
  }
  if (!isObject(decision.tool_call) || typeof decision.tool_call.name !== "string" || decision.tool_call.name.length === 0 || !isObject(decision.tool_call.arguments)) {
    throw new DecisionBridgeError("INVALID_DECISION", "INVALID_DECISION: bridge needs a tool_call with name and arguments (synthetic fixture only)");
  }
  const decisionHash = digest(decisionBytes);
  const base = Date.parse(createdAt);
  const ts = (minutes) => new Date(base + minutes * 60_000).toISOString().replace(".000Z", "Z");
  const toolCall = decision.tool_call;
  const offerPayload = {
    tool: "propose_handover",
    inputs: {
      to,
      job_id: jobId,
      tool_call: toolCall,
      terms: { expires_at: "2026-12-30T18:00:00Z" },
      decision: { id: decision.id, output_hash: decisionHash },
    },
    outputs: { state: "offered", job_id: jobId },
  };
  const offer = makeRecord({
    id: "20000000-0000-4000-8000-000000000001",
    tool: { name: "propose_handover", version: "profile-1", scope: "handover" },
    createdAt: ts(0),
    provenanceClass: "CORE-GUARD DECISION OFFER (SYNTHETIC)",
    payload: offerPayload,
  });
  const accPayload = {
    tool: "respond_handover",
    inputs: { offer: cite(offer), responder: to },
    outputs: { verdict: "accepted", offer: cite(offer), job_id: jobId },
  };
  const acceptance = makeRecord({
    id: "20000000-0000-4000-8000-000000000002",
    tool: { name: "respond_handover", version: "profile-1", scope: "handover" },
    createdAt: ts(1),
    provenanceClass: "EXECUTED BY BRAVO (SYNTHETIC)",
    payload: accPayload,
  });
  const exePayload = {
    tool: toolCall.name,
    inputs: { acceptance: cite(acceptance), executor: to, tool_call: toolCall },
    outputs: { result, job_id: jobId },
  };
  const execution = makeRecord({
    id: "20000000-0000-4000-8000-000000000003",
    tool: { name: toolCall.name, version: "synthetic-1", scope: "work" },
    createdAt: ts(2),
    provenanceClass: "EXECUTED BY BRAVO (SYNTHETIC)",
    payload: exePayload,
  });
  const pktPayload = {
    tool: "handover",
    inputs: { offer: cite(offer), acceptance: cite(acceptance), execution_receipt: cite(execution), job_id: jobId },
    outputs: { delivered: { job_id: jobId, result }, chain: "complete" },
  };
  const packet = makeRecord({
    id: "20000000-0000-4000-8000-000000000004",
    tool: { name: "handover", version: "profile-1", scope: "handover" },
    createdAt: ts(3),
    provenanceClass: "EXECUTED BY BRAVO (SYNTHETIC)",
    payload: pktPayload,
  });
  return { offer, acceptance, execution, packet };
}

/**
 * Check that the offer's committed decision citation matches the decision
 * record, that the decision allows the offered tool call, and that the
 * decision's verdict is allow. Returns { ok, checks }.
 */
export function verifyDecisionBinding({ decisionBytes, decision, offer }) {
  const checks = [];
  const offerP = payloadOf(offer);
  const cited = offerP.inputs?.decision ?? {};
  const expected = { id: decision.id, output_hash: digest(decisionBytes) };
  checks.push({
    name: "offer cites the CoreGuard decision by id and output_hash",
    ok: canonicalJson(cited) === canonicalJson(expected),
    detail: `offer carries ${canonicalJson(cited)}, decision recomputes to ${canonicalJson(expected)}`,
  });
  checks.push({
    name: "decision allows the offered tool call",
    ok: decision?.verdict === "allow" && canonicalJson(decision?.tool_call) === canonicalJson(offerP.inputs?.tool_call),
    detail: `decision verdict ${decision.verdict}, decision tool_call ${canonicalJson(decision.tool_call)}, offer tool_call ${canonicalJson(offerP.inputs?.tool_call)}`,
  });
  return { ok: checks.every((c) => c.ok), checks };
}
