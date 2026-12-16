#!/usr/bin/env node
/**
 * x402-outcome-sync.mjs — prove that the frozen settlement-outcome packet and
 * the executable rules still agree, and that the outcome names do not drift
 * from the reconciliation contract or the interop packet.
 *
 * The packet is `spec/x402-settlement-outcome-v0.1.json`; the executable form
 * of its rules is `spec/x402-settlement-outcome-v0.1.mjs`. This command checks,
 * and exits 1 on the first family of disagreements it finds:
 *
 *   packet_digest        the normalized packet bytes still digest to the pin
 *   outcome_vocabulary   client outcomes, aliases and forbidden names equal the module
 *   outcome_mapping      each outcome maps to a name in RECON_OUTCOMES and the interop packet
 *   reconcile_rules      the packet's reconcile rules equal the module's
 *   retention_floor      the rule string matches and the floor is max(dispute, refund)
 *   terminal_resolution  the rows equal the module and resolvePending follows them
 *   pending_vector       the pending vector equals the module and resolves to settlement_pending
 *   lookup_behaviour     classifyLookup follows the reconcile rules
 *
 * Usage:
 *   node scripts/x402-outcome-sync.mjs [--packet <path>] [--json]
 *
 * `--packet` points the checks at another file, which is how the negative
 * controls in `test/canonicalization/x402-outcome-sync.test.mjs` prove each
 * check bites on a mutated copy instead of trusting it because it printed OK.
 *
 * Exit: 0 all checks agree, 1 a check disagreed, 2 usage/read/error.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  CLIENT_OUTCOMES,
  FORBIDDEN_TERMINAL_NAMES,
  OUTCOME_PACKET_ID,
  PENDING_ALIASES,
  PENDING_VECTOR,
  PENDING_VECTOR_ID,
  RECONCILE_RULES,
  RETENTION_FLOOR_RULE,
  TERMINAL_RESOLUTION,
  classifyLookup,
  resolvePending,
  retentionFloorSeconds,
} from "../spec/x402-settlement-outcome-v0.1.mjs";
import { RECON_OUTCOMES } from "../packages/x402/reconciliation.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..");
const DEFAULT_PACKET = join(REPO, "spec", "x402-settlement-outcome-v0.1.json");
const INTEROP_PACKET = join(REPO, "spec", "x402-interop-observability-v0.1.json");

/** sha256 of the normalized packet bytes; a packet edit must move this on purpose. */
const PACKET_DIGEST = "1842671881933d584b14dcfe7b1f0e2aaed8390a6cef076724868cb8e1af42af";

const sha256 = (text) => createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex");
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const args = process.argv.slice(2);
const pi = args.indexOf("--packet");
const asJson = args.includes("--json");
const packetPath = pi >= 0 ? resolve(process.cwd(), args[pi + 1] ?? "") : DEFAULT_PACKET;
if (pi >= 0 && !args[pi + 1]) {
  console.error("x402-outcome-sync: --packet needs a path");
  process.exit(2);
}

let packet;
let interop;
try {
  packet = JSON.parse(readFileSync(packetPath, "utf8"));
  interop = JSON.parse(readFileSync(INTEROP_PACKET, "utf8"));
} catch (e) {
  console.error(`x402-outcome-sync: cannot read packet: ${e.message}`);
  process.exit(2);
}

const checks = [];
const record = (id, ok, detail) => checks.push({ id, ok, detail });

// ---- packet_digest ---------------------------------------------------------
{
  const normalized = JSON.stringify(packet, null, 2) + "\n";
  const digest = sha256(normalized);
  const pinned = digest === PACKET_DIGEST;
  record(
    "packet_digest",
    pinned,
    `${Buffer.byteLength(normalized)} bytes · sha256 ${digest.slice(0, 16)}${pinned ? "" : ` (pinned ${PACKET_DIGEST.slice(0, 16)})`}`,
  );
}

// ---- outcome_vocabulary ----------------------------------------------------
{
  const names = (packet.clientOutcomes ?? []).map((o) => o.name);
  const forbiddenInOutcomes = (packet.forbiddenPendingNames ?? []).filter((n) => names.includes(n));
  const ok =
    same(names, CLIENT_OUTCOMES) &&
    same(packet.pendingAliases, PENDING_ALIASES) &&
    same(packet.forbiddenPendingNames, FORBIDDEN_TERMINAL_NAMES) &&
    forbiddenInOutcomes.length === 0;
  record(
    "outcome_vocabulary",
    ok,
    ok
      ? `outcomes [${names.join(", ")}] · aliases [${PENDING_ALIASES.join(", ")}] · forbidden [${FORBIDDEN_TERMINAL_NAMES.join(", ")}]`
      : `packet outcomes [${names.join(", ")}] vs module [${CLIENT_OUTCOMES.join(", ")}]` +
        (forbiddenInOutcomes.length ? ` · forbidden name used as outcome: ${forbiddenInOutcomes.join(", ")}` : ""),
  );
}

// ---- outcome_mapping -------------------------------------------------------
{
  const bad = [];
  for (const outcome of packet.clientOutcomes ?? []) {
    const recon = outcome.mapsTo?.recon;
    const interopName = outcome.mapsTo?.interop;
    if (!RECON_OUTCOMES.includes(recon)) bad.push(`${outcome.name}: recon ${JSON.stringify(recon)} not in RECON_OUTCOMES`);
    if (!(interop.outcomeVocabulary ?? []).includes(interopName)) {
      bad.push(`${outcome.name}: interop ${JSON.stringify(interopName)} not in interop outcomeVocabulary`);
    }
  }
  record(
    "outcome_mapping",
    bad.length === 0,
    bad.length ? bad.join(" · ") : `${(packet.clientOutcomes ?? []).length} outcomes map into RECON_OUTCOMES and the interop packet`,
  );
}

// ---- reconcile_rules -------------------------------------------------------
{
  const ok = same(packet.reconcileRules, RECONCILE_RULES);
  record(
    "reconcile_rules",
    ok,
    ok ? `${RECONCILE_RULES.length} reconcile rules agree with the module` : "packet reconcileRules differ from the module",
  );
}

// ---- retention_floor -------------------------------------------------------
{
  const ruleOk = packet.retentionFloor?.rule === RETENTION_FLOOR_RULE;
  const cases = [];
  try {
    cases.push(["dispute 30d / refund 14d", retentionFloorSeconds({ disputeWindowSeconds: 30 * 86400, refundWindowSeconds: 14 * 86400 }) === 30 * 86400]);
    cases.push(["dispute 7d / refund 45d", retentionFloorSeconds({ disputeWindowSeconds: 7 * 86400, refundWindowSeconds: 45 * 86400 }) === 45 * 86400]);
    cases.push(["equal windows", retentionFloorSeconds({ disputeWindowSeconds: 100, refundWindowSeconds: 100 }) === 100]);
    let threw = 0;
    for (const bad of [{ disputeWindowSeconds: 0, refundWindowSeconds: 10 }, { disputeWindowSeconds: 10, refundWindowSeconds: -1 }, { disputeWindowSeconds: 1.5, refundWindowSeconds: 10 }, {}]) {
      try { retentionFloorSeconds(bad); } catch { threw += 1; }
    }
    cases.push(["fail-closed on bad windows", threw === 4]);
  } catch (e) {
    cases.push([`threw: ${e.message}`, false]);
  }
  const failed = cases.filter(([, ok]) => !ok).map(([name]) => name);
  record(
    "retention_floor",
    ruleOk && failed.length === 0,
    ruleOk && failed.length === 0
      ? `rule "${RETENTION_FLOOR_RULE}" · ${cases.length}/${cases.length} behaviour cases agree`
      : `${ruleOk ? "" : "rule string differs · "}${failed.join(", ")}`,
  );
}

// ---- terminal_resolution ---------------------------------------------------
{
  const rowsOk = same(packet.terminalResolution, TERMINAL_RESOLUTION);
  const behaviour = [
    ["inclusion_confirmed + matchesOriginal -> settled", resolvePending({ evidence: { kind: "inclusion_confirmed", matchesOriginal: true } }).outcome === "settled"],
    ["authoritative_negative + matchesOriginal -> refused", resolvePending({ evidence: { kind: "authoritative_negative", matchesOriginal: true } }).outcome === "refused"],
    ["timeout stays pending", resolvePending({ evidence: { kind: "timeout" } }).outcome === "settlement_pending"],
    ["lookup_failed stays pending", resolvePending({ evidence: { kind: "lookup_failed" } }).outcome === "settlement_pending"],
    ["inclusion_unconfirmed stays pending", resolvePending({ evidence: { kind: "inclusion_unconfirmed" } }).outcome === "settlement_pending"],
    ["inclusion for another operation stays pending", resolvePending({ evidence: { kind: "inclusion_confirmed", matchesOriginal: false } }).outcome === "settlement_pending"],
    ["retention_expired -> no_record with forbiddenInference", (() => { const r = resolvePending({ evidence: { kind: "retention_expired" } }); return r.outcome === "no_record" && r.forbiddenInference === "never_executed"; })()],
    ["reservation_lapsed -> expired", resolvePending({ evidence: { kind: "reservation_lapsed" } }).outcome === "expired"],
    ["unknown evidence stays pending", resolvePending({ evidence: { kind: "something_else" } }).outcome === "settlement_pending"],
  ];
  const failed = behaviour.filter(([, ok]) => !ok).map(([name]) => name);
  record(
    "terminal_resolution",
    rowsOk && failed.length === 0,
    rowsOk && failed.length === 0
      ? `${TERMINAL_RESOLUTION.length} rows agree · ${behaviour.length}/${behaviour.length} evidence cases agree`
      : `${rowsOk ? "" : "rows differ from the module · "}${failed.join(", ")}`,
  );
}

// ---- pending_vector --------------------------------------------------------
{
  const vectors = Array.isArray(packet.vectors) ? packet.vectors : [];
  const match = vectors.length === 1 && same(vectors[0], PENDING_VECTOR);
  const cases = vectors[0]?.cases ?? [];
  const behaviour = cases.map((c) => [
    `${c.evidence?.kind} -> ${c.expected?.outcome}`,
    resolvePending({ evidence: c.evidence }).outcome === c.expected?.outcome,
  ]);
  const hasTimeout = cases.some((c) => c.evidence?.kind === "timeout" && c.expected?.outcome === "settlement_pending");
  const hasLookup = cases.some((c) => c.evidence?.kind === "lookup_failed" && c.expected?.outcome === "settlement_pending");
  const noTerminal = cases.length > 0 && cases.every((c) => c.expected?.outcome === "settlement_pending");
  const failedCases = behaviour.filter(([, ok]) => !ok).map(([name]) => name);
  const ok = match && hasTimeout && hasLookup && noTerminal && failedCases.length === 0;
  const reasons = [];
  if (!match) reasons.push("vector differs from the module");
  if (!hasTimeout) reasons.push("timeout case missing");
  if (!hasLookup) reasons.push("lookup_failed case missing");
  if (!noTerminal) reasons.push("a case expects a non-pending outcome");
  if (failedCases.length) reasons.push(failedCases.join(", "));
  record(
    "pending_vector",
    ok,
    ok
      ? `${PENDING_VECTOR_ID}: ${cases.length}/${cases.length} cases resolve to settlement_pending (timeout, lookup_failed)`
      : reasons.join(" · "),
  );
}

// ---- lookup_behaviour ------------------------------------------------------
{
  const base = { intentDigest: "sha256:" + "1".repeat(64), termsDigest: "sha256:" + "2".repeat(64) };
  const cases = [
    ["failed lookup is pending, not no_record", classifyLookup({ ...base, stored: null, lookupFailed: true }).outcome === "settlement_pending"],
    ["absent record is no_record", classifyLookup({ ...base, stored: null }).outcome === "no_record"],
    ["different intent is a named refusal", (() => { const r = classifyLookup({ ...base, stored: { intentDigest: "sha256:" + "9".repeat(64), termsDigest: base.termsDigest, state: "pending" } }); return r.outcome === "refused" && r.reason === "intent_mismatch"; })()],
    ["same intent + different terms is a named refusal", (() => { const r = classifyLookup({ ...base, stored: { intentDigest: base.intentDigest, termsDigest: "sha256:" + "9".repeat(64), state: "pending" } }); return r.outcome === "refused" && r.reason === "terms_mismatch"; })()],
    ["pending returns settlement_pending", classifyLookup({ ...base, stored: { ...base, state: "pending" } }).outcome === "settlement_pending"],
    ["settled replays the original result", (() => { const r = classifyLookup({ ...base, stored: { ...base, state: "settled", transactionRef: "0xabc" } }); return r.outcome === "settled" && r.replay === true && r.transactionRef === "0xabc"; })()],
    ["refused replays the named reason", (() => { const r = classifyLookup({ ...base, stored: { ...base, state: "refused", reason: "psp_declined" } }); return r.outcome === "refused" && r.replay === true && r.reason === "psp_declined"; })()],
  ];
  const failed = cases.filter(([, ok]) => !ok).map(([name]) => name);
  record(
    "lookup_behaviour",
    failed.length === 0,
    failed.length === 0 ? `${cases.length}/${cases.length} lookup cases agree` : failed.join(", "),
  );
}

// ---- report ----------------------------------------------------------------
const failed = checks.filter((c) => !c.ok);
const report = {
  packet: OUTCOME_PACKET_ID,
  packetPath: packetPath.startsWith(REPO) ? packetPath.slice(REPO.length + 1).replace(/\\/g, "/") : packetPath,
  checks,
  passed: checks.length - failed.length,
  failed: failed.length,
};
const encoded = JSON.stringify(report, null, 2) + "\n";
const digest = sha256(encoded);

if (asJson) {
  process.stdout.write(encoded);
} else {
  for (const c of checks) console.log(`${c.ok ? "ok  " : "FAIL"} ${c.id.padEnd(20)} ${c.detail}`);
  console.log(`\n${report.passed}/${checks.length} checks agreed · report sha256 ${digest}`);
  console.log(
    failed.length
      ? "OUTCOME-SYNC: DRIFT — the packet, the rules module and the named vocabularies no longer agree."
      : "OUTCOME-SYNC OK — packet, rules module, reconciliation contract and interop packet agree. Agreement is not a safety or conformance claim.",
  );
}
if (failed.length) {
  console.error(JSON.stringify(failed, null, 2));
  process.exitCode = 1;
}
