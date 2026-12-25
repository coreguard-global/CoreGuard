#!/usr/bin/env node
/**
 * resign-evidence.mjs — CG-X402-RESIGN-EVIDENCE/1.
 *
 * A deterministic client-side rule for x402 issue #4253: before re-signing a
 * payment whose first attempt ended in a ghost failure, dropped response or
 * timeout, the client must classify the first attempt from money-side evidence
 * (balance delta or rail lookup with explicit coverage), never from a result
 * message. `unknown` holds the reservation; only an absent rail entry past the
 * authorization validity end, or a landed failure, permits a fresh signature.
 *
 * What this is NOT: a signer, facilitator, chain client, mirror-node caller,
 * durable ledger, finality oracle or safety proof. Evidence is caller-supplied.
 * It makes no network call and stores nothing. VERIFIED != SAFE.
 *
 * Usage:
 *   node packages/x402/resign-evidence.mjs --packet spec/x402-resign-evidence-v0.2.json
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const SPEC = "CG-X402-RESIGN-EVIDENCE/1";
export const PACKET_ID = "x402-resign-evidence-v0.2";
export const BOUNDARY =
  "Caller-supplied money-side evidence only. No network, no signer, no facilitator, no mirror-node call, no settlement and no finality claim. A result message is never evidence. VERIFIED != SAFE; PASS != SAFE.";

const NS_PER_SECOND = 1000000000n;
const INT_RE = /^-?\d+$/;
const POS_INT_RE = /^[1-9]\d*$/;
const TS_RE = /^(\d{1,19})(?:\.(\d{1,9}))?$/;
const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})Z$/;

function sha256Hex(text) {
  return createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex");
}

export function canonicalJson(value) {
  if (value === null || typeof value !== "object") {
    if (value === undefined) return "null";
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
  const keys = Object.keys(value).sort();
  return "{" + keys.map((k) => JSON.stringify(k) + ":" + canonicalJson(value[k])).join(",") + "}";
}

function isObject(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function nonEmpty(v) {
  return typeof v === "string" && v.length > 0;
}

function parseTs(text) {
  if (typeof text !== "string") return null;
  const m = TS_RE.exec(text);
  if (!m) return null;
  const seconds = BigInt(m[1]);
  const frac = (m[2] ?? "").padEnd(9, "0");
  return seconds * NS_PER_SECOND + BigInt(frac);
}

function formatNs(ns) {
  const negative = ns < 0n;
  const abs = negative ? -ns : ns;
  const seconds = abs / NS_PER_SECOND;
  const frac = String(abs % NS_PER_SECOND).padStart(9, "0");
  return (negative ? "-" : "") + seconds.toString() + "." + frac;
}

function parseIsoSeconds(text) {
  if (typeof text !== "string") return null;
  const m = ISO_RE.exec(text);
  if (!m) return null;
  const ms = Date.parse(text);
  if (!Number.isFinite(ms)) return null;
  const d = new Date(text);
  if (
    d.getUTCFullYear() !== Number(m[1]) ||
    d.getUTCMonth() + 1 !== Number(m[2]) ||
    d.getUTCDate() !== Number(m[3]) ||
    d.getUTCHours() !== Number(m[4]) ||
    d.getUTCMinutes() !== Number(m[5]) ||
    d.getUTCSeconds() !== Number(m[6])
  ) {
    return null;
  }
  return Math.floor(ms / 1000);
}

function emptyResult(caseId) {
  return {
    caseId,
    verdict: "invalid_attempt",
    action: "reject_input",
    reason: "invalid_attempt",
    settlementOutcome: "unknown",
    resignPermitted: false,
    newAuthorizationRequired: false,
    recommendedNextStep: "fix_input_no_retry",
    proposedRetry: null,
    resultTextIgnored: false,
    balanceStatus: "not_supplied",
    balanceDelta: null,
    balanceMatchesAmount: null,
    railStatus: "not_supplied",
    railMatchedEntries: 0,
    railTransactionId: null,
    railResultCode: null,
    validUntil: null,
    coveredThrough: null,
    coverageMinusValidUntilSeconds: null,
    conflicts: [],
    waitCount: 0,
    waitStatusCounts: {},
    waitFirstAt: null,
    waitLastAt: null,
    waitSpanSeconds: null,
    waitMaxRetryAfterSeconds: null,
    waitPolicy: null,
  };
}

function summarizeWait(input, out) {
  const list = input.waitObservations;
  if (list === undefined) return;
  if (!Array.isArray(list)) return;
  const parsed = [];
  for (const item of list) {
    if (!isObject(item)) return;
    const at = parseIsoSeconds(item.at);
    if (at === null || !Number.isInteger(item.status)) return;
    let retry = null;
    if (item.retryAfterSeconds !== undefined) {
      if (!Number.isInteger(item.retryAfterSeconds) || item.retryAfterSeconds < 0) return;
      retry = item.retryAfterSeconds;
    }
    parsed.push({ status: item.status, at, atText: item.at, retry });
  }
  const statusCounts = {};
  for (const row of parsed) {
    const key = String(row.status);
    statusCounts[key] = (statusCounts[key] ?? 0) + 1;
  }
  const sorted = [...parsed].sort((a, b) => a.at - b.at);
  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  const retries = parsed.filter((r) => r.retry !== null).map((r) => r.retry);
  out.waitCount = parsed.length;
  out.waitStatusCounts = statusCounts;
  out.waitFirstAt = first.atText;
  out.waitLastAt = last.atText;
  out.waitSpanSeconds = last.at - first.at;
  out.waitMaxRetryAfterSeconds = retries.length > 0 ? Math.max(...retries) : null;
}

function summarizePolicy(input, out) {
  const p = input.waitPolicy;
  if (p === undefined) return;
  if (
    isObject(p) &&
    Number.isInteger(p.pollIntervalSeconds) &&
    p.pollIntervalSeconds > 0 &&
    Number.isInteger(p.holdMaxSeconds) &&
    p.holdMaxSeconds >= 0 &&
    nonEmpty(p.source)
  ) {
    out.waitPolicy = {
      pollIntervalSeconds: p.pollIntervalSeconds,
      holdMaxSeconds: p.holdMaxSeconds,
      source: p.source,
    };
  }
}

export function evaluateResignEvidence(input, caseId = null) {
  const out = emptyResult(caseId);
  if (!isObject(input)) return out;

  if (typeof input.resultText === "string") out.resultTextIgnored = true;
  if (input.proposedRetry === "same_payload" || input.proposedRetry === "fresh_signature") {
    out.proposedRetry = input.proposedRetry;
  }
  summarizeWait(input, out);
  summarizePolicy(input, out);

  const attempt = input.attempt;
  if (
    !isObject(attempt) ||
    !nonEmpty(attempt.purchaseId) ||
    !nonEmpty(attempt.network) ||
    !nonEmpty(attempt.asset) ||
    !nonEmpty(attempt.payer) ||
    !POS_INT_RE.test(attempt.amount ?? "") ||
    !nonEmpty(attempt.transactionId)
  ) {
    return out;
  }
  if (
    typeof attempt.validDurationSeconds !== "string" ||
    !POS_INT_RE.test(attempt.validDurationSeconds) ||
    Number(attempt.validDurationSeconds) > 180
  ) {
    out.reason = "invalid_attempt";
    return out;
  }
  const validStart = parseTs(attempt.validStartTimestamp);
  if (validStart === null) return out;
  const durationSeconds = BigInt(attempt.validDurationSeconds);
  const validUntilNs = validStart + durationSeconds * NS_PER_SECOND;
  const amount = BigInt(attempt.amount);
  out.validUntil = formatNs(validUntilNs);

  // ---- balance evidence ---------------------------------------------------
  let balanceStatus = "not_supplied";
  let balanceDelta = null;
  let balanceMatches = null;
  const balance = input.balance;
  if (balance !== undefined) {
    balanceStatus = "malformed";
    if (isObject(balance)) {
      const beforeOk = typeof balance.before === "string" && INT_RE.test(balance.before);
      const afterOk = typeof balance.after === "string" && INT_RE.test(balance.after);
      const bound =
        balance.asset === attempt.asset &&
        balance.payer === attempt.payer;
      if (beforeOk && afterOk && bound && BigInt(balance.before) >= 0n && BigInt(balance.after) >= 0n) {
        const delta = BigInt(balance.before) - BigInt(balance.after);
        balanceDelta = delta.toString();
        balanceMatches = delta === amount;
        balanceStatus = balanceMatches ? "settled" : "not_observed";
      }
    }
  }
  out.balanceStatus = balanceStatus;
  out.balanceDelta = balanceDelta;
  out.balanceMatchesAmount = balanceMatches;

  // ---- rail evidence ------------------------------------------------------
  let railStatus = "not_supplied";
  let matchedEntries = 0;
  let matched = [];
  let railResultCode = null;
  let coveredThrough = null;
  let coverageMinus = null;
  const rail = input.rail;
  if (rail !== undefined) {
    railStatus = "malformed";
    if (isObject(rail) && Array.isArray(rail.transactions)) {
      matched = rail.transactions.filter(
        (tx) => isObject(tx) && tx.transactionId === attempt.transactionId,
      );
      matchedEntries = matched.length;
      if (matchedEntries > 1) {
        railStatus = "ambiguous";
      } else if (matchedEntries === 1) {
        const tx = matched[0];
        const consensus = parseTs(tx.consensusTimestamp);
        if (consensus !== null && nonEmpty(tx.result)) {
          railResultCode = tx.result;
          out.railTransactionId = tx.transactionId;
          railStatus = tx.result === "SUCCESS" ? "settled" : "landed_failed";
        }
      } else {
        // No matching entry: absence is classified only by explicit coverage.
        const lookup = rail.lookup;
        if (lookup === undefined) {
          railStatus = "coverage_absent";
        } else if (!isObject(lookup)) {
          railStatus = "lookup_malformed";
        } else {
          const coveredNs = parseTs(lookup.coveredThroughConsensusTimestamp);
          if (coveredNs === null) {
            railStatus = "lookup_malformed";
          } else {
            coveredThrough = formatNs(coveredNs);
            coverageMinus = formatNs(coveredNs - validUntilNs);
            // Safe default: absent finality is not finality. Only an explicit
            // finalized: true unlocks an absence-based retry.
            if (lookup.finalized !== true) {
              railStatus = "lookup_unfinalized";
            } else {
              railStatus = coveredNs >= validUntilNs ? "absent_after_coverage" : "absent_within_coverage";
            }
          }
        }
      }
    }
  }
  out.railStatus = railStatus;
  out.railMatchedEntries = matchedEntries;
  out.railResultCode = railResultCode;
  out.coveredThrough = coveredThrough;
  out.coverageMinusValidUntilSeconds = coverageMinus;

  // ---- conflict and decision ---------------------------------------------
  const conflicts = [];
  if (balanceStatus === "malformed") conflicts.push("balance_malformed");
  if (railStatus === "malformed") conflicts.push("rail_malformed");
  if (balanceStatus === "settled" && railStatus === "absent_after_coverage") conflicts.push("balance_settled_vs_rail_absent_after_coverage");
  if (balanceStatus === "settled" && railStatus === "landed_failed") conflicts.push("balance_settled_vs_rail_landed_failed");
  if (balanceStatus === "settled" && railStatus === "ambiguous") conflicts.push("balance_settled_vs_rail_ambiguous");
  out.conflicts = conflicts;

  if (conflicts.length > 0) {
    out.verdict = "evidence_conflict";
    out.action = "hold_conflict";
    out.reason = conflicts[0];
    out.settlementOutcome = "unknown";
    out.resignPermitted = false;
    out.newAuthorizationRequired = false;
    out.recommendedNextStep = "manual_reconcile_no_retry";
    return out;
  }

  if (railStatus === "settled" || balanceStatus === "settled") {
    out.verdict = "settled_confirmed";
    out.action = "stop_settled";
    out.reason = railStatus === "settled" ? "rail_success_bound" : "balance_delta_match";
    out.settlementOutcome = "settled";
    out.resignPermitted = false;
    out.newAuthorizationRequired = false;
    out.recommendedNextStep = "treat_as_paid_reconcile_delivery";
    return out;
  }

  if (railStatus === "landed_failed") {
    out.verdict = "landed_failed";
    out.action = "new_authorization_required";
    out.reason = "rail_result_failed";
    out.settlementOutcome = "landed_failed";
    out.resignPermitted = true;
    out.newAuthorizationRequired = true;
    out.recommendedNextStep = "fresh_authorization_after_recording_failed_tx";
    return out;
  }

  if (railStatus === "absent_after_coverage" && balanceStatus !== "settled") {
    out.verdict = "not_landed_proven";
    out.action = "retry_never_landed";
    out.reason = "rail_absent_after_coverage";
    out.settlementOutcome = "not_landed";
    out.resignPermitted = true;
    out.newAuthorizationRequired = true;
    out.recommendedNextStep = "fresh_authorization_with_new_validity_window";
    return out;
  }

  out.verdict = "pending_unknown";
  out.action = "hold_unknown";
  out.settlementOutcome = "unknown";
  out.resignPermitted = false;
  out.newAuthorizationRequired = false;
  out.recommendedNextStep = "hold_reservation_and_reconcile";
  if (railStatus === "absent_within_coverage") out.reason = "rail_absent_within_coverage";
  else if (railStatus === "coverage_absent") out.reason = "rail_coverage_absent";
  else if (railStatus === "lookup_unfinalized") out.reason = "rail_lookup_unfinalized";
  else if (railStatus === "lookup_malformed") out.reason = "rail_lookup_malformed";
  else if (railStatus === "ambiguous") out.reason = "rail_ambiguous";
  else if (railStatus === "malformed") out.reason = "rail_malformed";
  else if (balanceStatus === "malformed") out.reason = "balance_malformed";
  else if (balanceStatus === "not_observed" && railStatus === "not_supplied") out.reason = "balance_not_observed_no_rail_coverage";
  else if (out.resultTextIgnored) out.reason = "result_text_not_evidence";
  else out.reason = "no_money_evidence";
  return out;
}

export function runPacket(packet) {
  const vectors = Array.isArray(packet?.vectors) ? packet.vectors : [];
  const cases = [];
  let passed = 0;
  for (const vector of vectors) {
    const actual = evaluateResignEvidence(vector.input, vector.id ?? null);
    const ok = canonicalJson(actual) === canonicalJson(vector.expected);
    if (ok) passed += 1;
    cases.push({ caseId: vector.id ?? null, ok, result: actual });
  }
  return {
    spec: SPEC,
    packet: packet?.packetId ?? null,
    cases,
    passed,
    failed: cases.length - passed,
  };
}

export function packetDigest(packet) {
  return sha256Hex(JSON.stringify(packet, null, 2) + "\n");
}

function main(argv) {
  const idx = argv.indexOf("--packet");
  const packetPath = idx >= 0 && argv[idx + 1] ? argv[idx + 1] : null;
  if (!packetPath) {
    process.stderr.write("usage: resign-evidence.mjs --packet <path>\n");
    process.exitCode = 2;
    return;
  }
  let packet;
  try {
    packet = JSON.parse(readFileSync(packetPath, "utf8"));
  } catch (err) {
    process.stderr.write("resign-evidence: cannot read packet: " + (err && err.message ? err.message : err) + "\n");
    process.exitCode = 2;
    return;
  }
  const report = runPacket(packet);
  process.stdout.write(canonicalJson(report) + "\n");
  process.exitCode = report.failed === 0 ? 0 : 1;
}

if (process.argv[1] && resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1])) {
  main(process.argv.slice(2));
}
