#!/usr/bin/env node
/**
 * x402-outcome-v0.6-sync.mjs — prove that the frozen v0.6 settlement-outcome
 * packet and the executable rules still agree, and that the outcome names do
 * not drift from the reconciliation contract or the interop packet.
 *
 * The packet is `spec/x402-settlement-outcome-v0.6.json`; the executable form
 * of its rules is `spec/x402-settlement-outcome-v0.6.mjs`. This command checks,
 * and exits 1 on every family of disagreements it finds:
 *
 *   packet_digest        the normalized packet bytes still digest to the pin
 *   outcome_vocabulary   client outcomes, aliases, forbidden names and pending carries equal the module
 *   outcome_mapping      each outcome maps to a name in RECON_OUTCOMES and the interop packet
 *   reconcile_rules      the packet's reconcile rules equal the module's
 *   evidence_kinds       the packet's evidence kinds equal the module's, and indexer_lag is its own kind
 *   lag_metadata         the optional lag metadata contract equals the module and unknown distance is never zero
 *   bound_provenance     a lag bound names who asserted it; a claimed bound never earns the bound hint
 *   provenance_earned    observed_by_client is earned only by well-formed, comparable positions with both rail labels present and equal; an unearned observed label downgrades to claimed_by_indexer and prints the downgrade (never an error)
 *   retention_floor      the rule string matches and the floor is max(dispute, refund)
 *   terminal_resolution  the rows equal the module and resolvePending follows them
 *   pending_vectors      every vector equals the module and every case resolves as expected
 *   lookup_behaviour     classifyLookup follows the reconcile rules, including indexer lag metadata
 *
 * Usage:
 *   node scripts/x402-outcome-v0.6-sync.mjs [--packet <path>] [--json]
 *
 * `--packet` points the checks at another file, which is how the negative
 * controls in `test/canonicalization/x402-outcome-v0.6-sync.test.mjs` prove
 * each check bites on a mutated copy instead of trusting it because it printed OK.
 *
 * Exit: 0 all checks agree, 1 a check disagreed, 2 usage/read/error.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  CLIENT_OUTCOMES,
  EVIDENCE_KINDS,
  FORBIDDEN_TERMINAL_NAMES,
  LAG_BOUND_PROVENANCE,
  LAG_BOUND_PROVENANCE_DOWNGRADES,
  LAG_METADATA,
  LAG_PROVENANCE_RULE,
  OUTCOME_PACKET_ID,
  PENDING_ALIASES,
  PENDING_CARRIES,
  RECONCILE_RULES,
  RETENTION_FLOOR_RULE,
  TERMINAL_RESOLUTION,
  VECTORS,
  classifyLookup,
  normalizeLagMetadata,
  resolvePending,
  retentionFloorSeconds,
} from "../spec/x402-settlement-outcome-v0.6.mjs";
import { RECON_OUTCOMES } from "../packages/x402/reconciliation.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..");
const DEFAULT_PACKET = join(REPO, "spec", "x402-settlement-outcome-v0.6.json");
const INTEROP_PACKET = join(REPO, "spec", "x402-interop-observability-v0.1.json");

/** sha256 of the normalized packet bytes; a packet edit must move this on purpose. */
const PACKET_DIGEST = "4949685664439df79c5311104010bb34353e86fd711dba6124465aab71581b0e";

const RESOLVED_OUTCOMES = ["settled", "refused", "settlement_pending", "no_record", "expired"];

const sha256 = (text) => createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex");
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const args = process.argv.slice(2);
const pi = args.indexOf("--packet");
const asJson = args.includes("--json");
const packetPath = pi >= 0 ? resolve(process.cwd(), args[pi + 1] ?? "") : DEFAULT_PACKET;
if (pi >= 0 && !args[pi + 1]) {
  console.error("x402-outcome-v0.6-sync: --packet needs a path");
  process.exit(2);
}

let packet;
let interop;
try {
  packet = JSON.parse(readFileSync(packetPath, "utf8"));
  interop = JSON.parse(readFileSync(INTEROP_PACKET, "utf8"));
} catch (e) {
  console.error(`x402-outcome-v0.6-sync: cannot read packet: ${e.message}`);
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
  const pending = (packet.clientOutcomes ?? []).find((o) => o.name === "settlement_pending");
  const carriesOk = same(pending?.carries, PENDING_CARRIES);
  const ok =
    same(names, CLIENT_OUTCOMES) &&
    same(packet.pendingAliases, PENDING_ALIASES) &&
    same(packet.forbiddenPendingNames, FORBIDDEN_TERMINAL_NAMES) &&
    forbiddenInOutcomes.length === 0 &&
    carriesOk;
  record(
    "outcome_vocabulary",
    ok,
    ok
      ? `outcomes [${names.join(", ")}] · aliases [${PENDING_ALIASES.join(", ")}] · forbidden [${FORBIDDEN_TERMINAL_NAMES.join(", ")}] · pending carries [${PENDING_CARRIES.join(", ")}]`
      : `packet outcomes [${names.join(", ")}] vs module [${CLIENT_OUTCOMES.join(", ")}]` +
        (forbiddenInOutcomes.length ? ` · forbidden name used as outcome: ${forbiddenInOutcomes.join(", ")}` : "") +
        (carriesOk ? "" : ` · pending carries ${JSON.stringify(pending?.carries)} vs ${JSON.stringify(PENDING_CARRIES)}`),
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

// ---- evidence_kinds --------------------------------------------------------
{
  const kinds = Array.isArray(packet.evidenceKinds) ? packet.evidenceKinds : [];
  const names = kinds.map((k) => k.name);
  const unique = new Set(names).size === names.length;
  const badOutcome = kinds.filter((k) => !RESOLVED_OUTCOMES.includes(k.resolvesTo)).map((k) => k.name);
  const lookupFailed = kinds.find((k) => k.name === "lookup_failed");
  const indexerLag = kinds.find((k) => k.name === "indexer_lag");
  const moduleLag = EVIDENCE_KINDS.find((k) => k.name === "indexer_lag");
  const distinct =
    Boolean(lookupFailed) &&
    Boolean(indexerLag) &&
    lookupFailed.resolvesTo === "settlement_pending" &&
    indexerLag.resolvesTo === "settlement_pending" &&
    lookupFailed.meaning !== indexerLag.meaning;
  const optionalFieldsOk = same(indexerLag?.optionalFields, moduleLag?.optionalFields);
  const ok = same(kinds, EVIDENCE_KINDS) && unique && badOutcome.length === 0 && distinct && optionalFieldsOk;
  const reasons = [];
  if (!same(kinds, EVIDENCE_KINDS)) reasons.push("packet evidenceKinds differ from the module");
  if (!unique) reasons.push("duplicate evidence kind name");
  if (badOutcome.length) reasons.push(`unknown resolvesTo on ${badOutcome.join(", ")}`);
  if (!distinct) reasons.push("indexer_lag is missing or folded into lookup_failed");
  if (!optionalFieldsOk) reasons.push("indexer_lag optionalFields differ from the module");
  record(
    "evidence_kinds",
    ok,
    ok
      ? `${kinds.length} evidence kinds agree · indexer_lag named separately from lookup_failed with ${moduleLag.optionalFields.length} optional lag fields`
      : reasons.join(" · "),
  );
}

// ---- lag_metadata ----------------------------------------------------------
{
  const contractOk = same(packet.lagMetadata, LAG_METADATA);
  const cases = [
    ["boolean indexer_lag stays pending with unknown distance", (() => {
      const r = resolvePending({ evidence: { kind: "indexer_lag" } });
      return r.outcome === "settlement_pending" && r.lag?.known === false && r.lag?.lagSeconds === undefined && r.nextCheckHint === LAG_METADATA.nextCheckHint.unknown;
    })()],
    ["lagKnown false stays unknown", (() => {
      const r = resolvePending({ evidence: { kind: "indexer_lag", lagKnown: false } });
      return r.outcome === "settlement_pending" && r.lag?.known === false && r.nextCheckHint === LAG_METADATA.nextCheckHint.unknown;
    })()],
    ["lagKnown true without a measurement stays unknown", (() => {
      const r = resolvePending({ evidence: { kind: "indexer_lag", lagKnown: true } });
      return r.outcome === "settlement_pending" && r.lag?.known === false && r.nextCheckHint === LAG_METADATA.nextCheckHint.unknown;
    })()],
    ["lagSeconds gives the observed-lag hint", (() => {
      const r = resolvePending({ evidence: { kind: "indexer_lag", lagKnown: true, lagSeconds: 2 } });
      return r.outcome === "settlement_pending" && r.lag?.known === true && r.lag?.lagSeconds === 2 && r.nextCheckHint === LAG_METADATA.nextCheckHint.lagSeconds;
    })()],
    ["observed lagBoundSeconds gives the lag-bound hint only with comparable positions and equal rail labels", (() => {
      const r = resolvePending({ evidence: { kind: "indexer_lag", lagKnown: true, consensusPosition: "123456", indexedPosition: "123454", consensusRail: "hedera-mainnet", indexedRail: "hedera-mainnet", lagBoundSeconds: 5, lagBoundProvenance: "observed_by_client" } });
      return r.outcome === "settlement_pending" && r.lag?.known === true && r.lag?.lagBoundSeconds === 5 && r.lag?.lagBoundProvenance === "observed_by_client" && r.nextCheckHint === LAG_METADATA.nextCheckHint.observedLagBound;
    })()],
    ["claimed lagBoundSeconds does not give the lag-bound hint", (() => {
      const r = resolvePending({ evidence: { kind: "indexer_lag", lagKnown: true, lagBoundSeconds: 5, lagBoundProvenance: "claimed_by_indexer" } });
      return r.outcome === "settlement_pending" && r.lag?.known === true && r.lag?.lagBoundSeconds === 5 && r.lag?.lagBoundProvenance === "claimed_by_indexer" && r.nextCheckHint === LAG_METADATA.nextCheckHint.unknown;
    })()],
    ["positions are preserved only as a pair", (() => {
      const both = normalizeLagMetadata({ lagKnown: true, consensusPosition: "123456", indexedPosition: "123454" });
      const one = normalizeLagMetadata({ lagKnown: true, consensusPosition: "123456" });
      return both.known === true && both.consensusPosition === "123456" && both.indexedPosition === "123454" && one.known === false;
    })()],
    ["negative or non-finite measurements are ignored", (() => {
      const r = normalizeLagMetadata({ lagKnown: true, lagSeconds: -1, lagBoundSeconds: Number.NaN });
      return r.known === false;
    })()],
    ["lag metadata never changes the outcome", (() => {
      const known = resolvePending({ evidence: { kind: "indexer_lag", lagKnown: true, consensusPosition: "123456", indexedPosition: "123454", consensusRail: "hedera-mainnet", indexedRail: "hedera-mainnet", lagSeconds: 2, lagBoundSeconds: 5, lagBoundProvenance: "observed_by_client" } });
      const claimed = resolvePending({ evidence: { kind: "indexer_lag", lagKnown: true, lagBoundSeconds: 5, lagBoundProvenance: "claimed_by_indexer" } });
      const unknown = resolvePending({ evidence: { kind: "indexer_lag" } });
      return known.outcome === "settlement_pending" && claimed.outcome === "settlement_pending" && unknown.outcome === "settlement_pending";
    })()],
  ];
  const failed = cases.filter(([, ok]) => !ok).map(([name]) => name);
  const ok = contractOk && failed.length === 0;
  record(
    "lag_metadata",
    ok,
    ok
      ? `lag contract agrees · ${cases.length}/${cases.length} metadata cases agree · unknown distance is never zero`
      : `${contractOk ? "" : "packet lagMetadata differs from the module · "}${failed.join(", ")}`,
  );
}

// ---- bound_provenance ------------------------------------------------------
{
  const contractOk =
    same(packet.lagMetadata?.fields?.find((f) => f.name === "lagBoundProvenance"), LAG_METADATA.fields.find((f) => f.name === "lagBoundProvenance")) &&
    same(packet.lagMetadata?.fields?.find((f) => f.name === "lagBoundProvenanceDowngrade"), LAG_METADATA.fields.find((f) => f.name === "lagBoundProvenanceDowngrade")) &&
    same(packet.lagMetadata?.provenanceRule, LAG_PROVENANCE_RULE) &&
    same(LAG_BOUND_PROVENANCE, ["claimed_by_indexer", "observed_by_client"]) &&
    same(LAG_BOUND_PROVENANCE_DOWNGRADES, [
      "positions_missing",
      "position_malformed",
      "position_unit_mismatch",
      "rail_missing",
      "rail_mismatch",
    ]);
  const cases = [
    ["claimed bound keeps provenance claimed_by_indexer and prints no downgrade", (() => {
      const r = resolvePending({ evidence: { kind: "indexer_lag", lagKnown: true, lagBoundSeconds: 5, lagBoundProvenance: "claimed_by_indexer" } });
      return r.lag?.lagBoundProvenance === "claimed_by_indexer" && r.lag?.lagBoundProvenanceDowngrade === undefined && r.nextCheckHint === LAG_METADATA.nextCheckHint.unknown;
    })()],
    ["observed bound with comparable positions and equal rail labels keeps provenance observed_by_client", (() => {
      const r = resolvePending({ evidence: { kind: "indexer_lag", lagKnown: true, consensusPosition: "123456", indexedPosition: "123454", consensusRail: "hedera-mainnet", indexedRail: "hedera-mainnet", lagBoundSeconds: 5, lagBoundProvenance: "observed_by_client" } });
      return r.lag?.lagBoundProvenance === "observed_by_client" && r.lag?.lagBoundProvenanceDowngrade === undefined && r.nextCheckHint === LAG_METADATA.nextCheckHint.observedLagBound;
    })()],
    ["missing provenance defaults to claimed_by_indexer with no downgrade", (() => {
      const r = resolvePending({ evidence: { kind: "indexer_lag", lagKnown: true, lagBoundSeconds: 5 } });
      return r.lag?.lagBoundProvenance === "claimed_by_indexer" && r.lag?.lagBoundProvenanceDowngrade === undefined && r.nextCheckHint === LAG_METADATA.nextCheckHint.unknown;
    })()],
    ["unrecognized provenance defaults to claimed_by_indexer with no downgrade", (() => {
      const r = resolvePending({ evidence: { kind: "indexer_lag", lagKnown: true, lagBoundSeconds: 5, lagBoundProvenance: "trust_me" } });
      return r.lag?.lagBoundProvenance === "claimed_by_indexer" && r.lag?.lagBoundProvenanceDowngrade === undefined && r.nextCheckHint === LAG_METADATA.nextCheckHint.unknown;
    })()],
    ["claimed bound plus observed lagSeconds uses the observed-lag hint", (() => {
      const r = resolvePending({ evidence: { kind: "indexer_lag", lagKnown: true, lagSeconds: 2, lagBoundSeconds: 5, lagBoundProvenance: "claimed_by_indexer" } });
      return r.lag?.lagBoundProvenance === "claimed_by_indexer" && r.nextCheckHint === LAG_METADATA.nextCheckHint.lagSeconds;
    })()],
    ["provenance without a bound is ignored", (() => {
      const r = normalizeLagMetadata({ lagKnown: true, lagBoundProvenance: "observed_by_client" });
      return r.known === false;
    })()],
    ["claimed bound never earns the observed-bound hint", (() => {
      const r = resolvePending({ evidence: { kind: "indexer_lag", lagKnown: true, lagBoundSeconds: 5, lagBoundProvenance: "claimed_by_indexer" } });
      return r.nextCheckHint !== LAG_METADATA.nextCheckHint.observedLagBound;
    })()],
    ["provenance never changes the outcome", (() => {
      const claimed = resolvePending({ evidence: { kind: "indexer_lag", lagKnown: true, lagBoundSeconds: 5, lagBoundProvenance: "claimed_by_indexer" } });
      const observed = resolvePending({ evidence: { kind: "indexer_lag", lagKnown: true, consensusPosition: "123456", indexedPosition: "123454", consensusRail: "hedera-mainnet", indexedRail: "hedera-mainnet", lagBoundSeconds: 5, lagBoundProvenance: "observed_by_client" } });
      const downgraded = resolvePending({ evidence: { kind: "indexer_lag", lagKnown: true, lagBoundSeconds: 5, lagBoundProvenance: "observed_by_client" } });
      return claimed.outcome === "settlement_pending" && observed.outcome === "settlement_pending" && downgraded.outcome === "settlement_pending";
    })()],
  ];
  const failed = cases.filter(([, ok]) => !ok).map(([name]) => name);
  const ok = contractOk && failed.length === 0;
  record(
    "bound_provenance",
    ok,
    ok
      ? `provenance contract agrees · ${cases.length}/${cases.length} provenance cases agree · claimed bounds never earn the bound hint`
      : `${contractOk ? "" : "bound provenance contract differs from the module · "}${failed.join(", ")}`,
  );
}

// ---- provenance_earned -----------------------------------------------------
{
  const cases = [
    ["observed label with comparable positions and equal rails earns observed_by_client and the bound hint", (() => {
      const r = resolvePending({ evidence: { kind: "indexer_lag", lagKnown: true, consensusPosition: "123456", indexedPosition: "123454", consensusRail: "hedera-mainnet", indexedRail: "hedera-mainnet", lagBoundSeconds: 5, lagBoundProvenance: "observed_by_client" } });
      return r.outcome === "settlement_pending" && r.lag?.lagBoundProvenance === "observed_by_client" && r.lag?.lagBoundProvenanceDowngrade === undefined && r.nextCheckHint === LAG_METADATA.nextCheckHint.observedLagBound;
    })()],
    ["observed label with no positions downgrades to claimed_by_indexer and prints positions_missing", (() => {
      const r = resolvePending({ evidence: { kind: "indexer_lag", lagKnown: true, lagBoundSeconds: 5, lagBoundProvenance: "observed_by_client" } });
      return r.outcome === "settlement_pending" && r.lag?.lagBoundProvenance === "claimed_by_indexer" && r.lag?.lagBoundProvenanceDowngrade === "positions_missing" && r.nextCheckHint === LAG_METADATA.nextCheckHint.unknown;
    })()],
    ["observed label with only consensusPosition downgrades as positions_missing", (() => {
      const r = resolvePending({ evidence: { kind: "indexer_lag", lagKnown: true, consensusPosition: "123456", lagBoundSeconds: 5, lagBoundProvenance: "observed_by_client" } });
      return r.outcome === "settlement_pending" && r.lag?.lagBoundProvenance === "claimed_by_indexer" && r.lag?.lagBoundProvenanceDowngrade === "positions_missing" && r.lag?.indexedPosition === undefined;
    })()],
    ["observed label with positions on different rails downgrades as rail_mismatch", (() => {
      const r = resolvePending({ evidence: { kind: "indexer_lag", lagKnown: true, consensusPosition: "123456", indexedPosition: "123454", consensusRail: "hedera-mainnet", indexedRail: "stellar-mainnet", lagBoundSeconds: 5, lagBoundProvenance: "observed_by_client" } });
      return r.outcome === "settlement_pending" && r.lag?.lagBoundProvenance === "claimed_by_indexer" && r.lag?.lagBoundProvenanceDowngrade === "rail_mismatch" && r.lag?.consensusPosition === "123456" && r.lag?.indexedPosition === "123454" && r.nextCheckHint === LAG_METADATA.nextCheckHint.unknown;
    })()],
    ["observed label with positions on the same rail is honored", (() => {
      const r = resolvePending({ evidence: { kind: "indexer_lag", lagKnown: true, consensusPosition: "123456", indexedPosition: "123454", consensusRail: "hedera-mainnet", indexedRail: "hedera-mainnet", lagBoundSeconds: 5, lagBoundProvenance: "observed_by_client" } });
      return r.outcome === "settlement_pending" && r.lag?.lagBoundProvenance === "observed_by_client" && r.lag?.lagBoundProvenanceDowngrade === undefined && r.nextCheckHint === LAG_METADATA.nextCheckHint.observedLagBound;
    })()],
    ["observed label with positions and no rail labels downgrades as rail_missing", (() => {
      const r = resolvePending({ evidence: { kind: "indexer_lag", lagKnown: true, consensusPosition: "123456", indexedPosition: "123454", lagBoundSeconds: 5, lagBoundProvenance: "observed_by_client" } });
      return r.outcome === "settlement_pending" && r.lag?.lagBoundProvenance === "claimed_by_indexer" && r.lag?.lagBoundProvenanceDowngrade === "rail_missing" && r.nextCheckHint === LAG_METADATA.nextCheckHint.unknown;
    })()],
    ["observed label with one rail label missing downgrades as rail_missing", (() => {
      const one = resolvePending({ evidence: { kind: "indexer_lag", lagKnown: true, consensusPosition: "123456", indexedPosition: "123454", consensusRail: "hedera-mainnet", lagBoundSeconds: 5, lagBoundProvenance: "observed_by_client" } });
      const other = resolvePending({ evidence: { kind: "indexer_lag", lagKnown: true, consensusPosition: "123456", indexedPosition: "123454", indexedRail: "hedera-mainnet", lagBoundSeconds: 5, lagBoundProvenance: "observed_by_client" } });
      return one.lag?.lagBoundProvenance === "claimed_by_indexer" && one.lag?.lagBoundProvenanceDowngrade === "rail_missing" && one.lag?.indexedRail === undefined && one.nextCheckHint === LAG_METADATA.nextCheckHint.unknown && other.lag?.lagBoundProvenance === "claimed_by_indexer" && other.lag?.lagBoundProvenanceDowngrade === "rail_missing" && other.lag?.consensusRail === undefined && other.nextCheckHint === LAG_METADATA.nextCheckHint.unknown;
    })()],
    ["observed label with a malformed position downgrades as position_malformed", (() => {
      const bad = resolvePending({ evidence: { kind: "indexer_lag", lagKnown: true, consensusPosition: "0x1e240", indexedPosition: "123454", consensusRail: "hedera-mainnet", indexedRail: "hedera-mainnet", lagBoundSeconds: 5, lagBoundProvenance: "observed_by_client" } });
      const negative = resolvePending({ evidence: { kind: "indexer_lag", lagKnown: true, consensusPosition: "-1", indexedPosition: "123454", consensusRail: "hedera-mainnet", indexedRail: "hedera-mainnet", lagBoundSeconds: 5, lagBoundProvenance: "observed_by_client" } });
      return bad.lag?.lagBoundProvenance === "claimed_by_indexer" && bad.lag?.lagBoundProvenanceDowngrade === "position_malformed" && bad.nextCheckHint === LAG_METADATA.nextCheckHint.unknown && negative.lag?.lagBoundProvenance === "claimed_by_indexer" && negative.lag?.lagBoundProvenanceDowngrade === "position_malformed";
    })()],
    ["observed label with a different unit/scale downgrades as position_unit_mismatch", (() => {
      const r = resolvePending({ evidence: { kind: "indexer_lag", lagKnown: true, consensusPosition: "123456 seconds", indexedPosition: "123456000 milliseconds", consensusRail: "hedera-mainnet", indexedRail: "hedera-mainnet", lagBoundSeconds: 5, lagBoundProvenance: "observed_by_client" } });
      const oneSided = resolvePending({ evidence: { kind: "indexer_lag", lagKnown: true, consensusPosition: "123456 seconds", indexedPosition: "123454", consensusRail: "hedera-mainnet", indexedRail: "hedera-mainnet", lagBoundSeconds: 5, lagBoundProvenance: "observed_by_client" } });
      return r.lag?.lagBoundProvenance === "claimed_by_indexer" && r.lag?.lagBoundProvenanceDowngrade === "position_unit_mismatch" && r.nextCheckHint === LAG_METADATA.nextCheckHint.unknown && oneSided.lag?.lagBoundProvenance === "claimed_by_indexer" && oneSided.lag?.lagBoundProvenanceDowngrade === "position_unit_mismatch";
    })()],
    ["observed label with well-formed positions in the same unit and equal rails is honored", (() => {
      const r = resolvePending({ evidence: { kind: "indexer_lag", lagKnown: true, consensusPosition: "123456 blocks", indexedPosition: "123454 blocks", consensusRail: "hedera-mainnet", indexedRail: "hedera-mainnet", lagBoundSeconds: 5, lagBoundProvenance: "observed_by_client" } });
      return r.lag?.lagBoundProvenance === "observed_by_client" && r.lag?.lagBoundProvenanceDowngrade === undefined && r.nextCheckHint === LAG_METADATA.nextCheckHint.observedLagBound;
    })()],
    ["claimed label is never downgraded", (() => {
      const r = resolvePending({ evidence: { kind: "indexer_lag", lagKnown: true, lagBoundSeconds: 5, lagBoundProvenance: "claimed_by_indexer" } });
      return r.lag?.lagBoundProvenance === "claimed_by_indexer" && r.lag?.lagBoundProvenanceDowngrade === undefined;
    })()],
    ["the provenance vector carries exactly ten cases including malformed, unit-mismatch and rail-missing edges", (() => {
      const vector = (packet.vectors ?? []).find((v) => v.id === "indexer-lag-bound-provenance");
      const cases = vector?.cases ?? [];
      const findCase = (pred) => cases.find(pred);
      const cMissing = findCase((c) => c.evidence?.lagBoundProvenance === "observed_by_client" && c.evidence?.lagBoundSeconds !== undefined && c.evidence?.lagKnown === true && c.evidence?.consensusPosition === undefined && c.evidence?.indexedPosition === undefined);
      const cMalformed = findCase((c) => typeof c.evidence?.consensusPosition === "string" && c.evidence.consensusPosition.startsWith("0x") && c.evidence?.lagBoundProvenance === "observed_by_client");
      const cUnit = findCase((c) => typeof c.evidence?.consensusPosition === "string" && c.evidence.consensusPosition.includes(" ") && c.evidence?.lagBoundProvenance === "observed_by_client");
      const cOneRail = findCase((c) => c.evidence?.lagBoundProvenance === "observed_by_client" && c.evidence?.consensusPosition !== undefined && c.evidence?.indexedPosition !== undefined && (c.evidence?.consensusRail !== undefined) !== (c.evidence?.indexedRail !== undefined));
      const cNoRails = findCase((c) => c.evidence?.lagBoundProvenance === "observed_by_client" && c.evidence?.consensusPosition !== undefined && c.evidence?.indexedPosition !== undefined && c.evidence?.consensusRail === undefined && c.evidence?.indexedRail === undefined && c.evidence?.consensusPosition !== undefined && c.evidence?.lagBoundSeconds !== undefined && c.evidence?.consensusPosition !== "123456 seconds");
      const check = (c, reason) => Boolean(c) && c.expected?.lag?.lagBoundProvenance === "claimed_by_indexer" && c.expected?.lag?.lagBoundProvenanceDowngrade === reason && c.expected?.nextCheckHint === LAG_METADATA.nextCheckHint.unknown && resolvePending({ evidence: c.evidence })?.lag?.lagBoundProvenanceDowngrade === reason;
      const cNoRailsOk = findCase((c) => c.evidence?.lagBoundProvenance === "observed_by_client" && c.evidence?.consensusPosition === "123456" && c.evidence?.indexedPosition === "123454" && c.evidence?.consensusRail === undefined && c.evidence?.indexedRail === undefined);
      return cases.length === 10 && check(cMissing, "positions_missing") && check(cMalformed, "position_malformed") && check(cUnit, "position_unit_mismatch") && check(cOneRail, "rail_missing") && check(cNoRailsOk, "rail_missing");
    })()],
  ];
  const failed = cases.filter(([, ok]) => !ok).map(([name]) => name);
  record(
    "provenance_earned",
    failed.length === 0,
    failed.length === 0
      ? `provenance is earned by comparability · ${cases.length}/${cases.length} cases agree · unearned observed labels downgrade to claimed_by_indexer with the reason printed (never an error)`
      : failed.join(", "),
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
    ["authoritative_negative + matchesOriginal + authoritativeForOperation -> refused", resolvePending({ evidence: { kind: "authoritative_negative", matchesOriginal: true, authoritativeForOperation: true } }).outcome === "refused"],
    ["authoritative_negative without authoritativeForOperation stays pending", resolvePending({ evidence: { kind: "authoritative_negative", matchesOriginal: true, authoritativeForOperation: false } }).outcome === "settlement_pending"],
    ["authoritative_negative for another operation stays pending", resolvePending({ evidence: { kind: "authoritative_negative", matchesOriginal: false, authoritativeForOperation: true } }).outcome === "settlement_pending"],
    ["timeout stays pending", resolvePending({ evidence: { kind: "timeout" } }).outcome === "settlement_pending"],
    ["lookup_failed stays pending", resolvePending({ evidence: { kind: "lookup_failed" } }).outcome === "settlement_pending"],
    ["indexer_lag stays pending", resolvePending({ evidence: { kind: "indexer_lag" } }).outcome === "settlement_pending"],
    ["indexer_lag with known distance stays pending", resolvePending({ evidence: { kind: "indexer_lag", lagKnown: true, lagSeconds: 2 } }).outcome === "settlement_pending"],
    ["indexer_lag with a claimed bound stays pending", resolvePending({ evidence: { kind: "indexer_lag", lagKnown: true, lagBoundSeconds: 5, lagBoundProvenance: "claimed_by_indexer" } }).outcome === "settlement_pending"],
    ["inclusion_unconfirmed stays pending", resolvePending({ evidence: { kind: "inclusion_unconfirmed" } }).outcome === "settlement_pending"],
    ["inclusion for another operation stays pending", resolvePending({ evidence: { kind: "inclusion_confirmed", matchesOriginal: false } }).outcome === "settlement_pending"],
    ["seller restart + matching chain receipt -> settled without rerun", (() => { const r = resolvePending({ evidence: { kind: "seller_restarted", matchesOriginal: true, chainStateReceiptMatches: true } }); return r.outcome === "settled" && r.replay === "original_receipt" && r.rerun === false; })()],
    ["seller restart + receipt for another operation stays pending", resolvePending({ evidence: { kind: "seller_restarted", matchesOriginal: false, chainStateReceiptMatches: true } }).outcome === "settlement_pending"],
    ["seller restart + unresolved lookup stays pending", resolvePending({ evidence: { kind: "seller_restarted", matchesOriginal: true, chainStateReceiptMatches: false, lookupFailed: true } }).outcome === "settlement_pending"],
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

// ---- pending_vectors -------------------------------------------------------
{
  const vectors = Array.isArray(packet.vectors) ? packet.vectors : [];
  const match = same(vectors, VECTORS);
  const allCases = vectors.flatMap((v) => (v.cases ?? []).map((c) => ({ id: v.id, ...c })));
  const behaviour = allCases.map((c) => {
    const got = resolvePending({ evidence: c.evidence });
    const expected = c.expected ?? {};
    const ok = Object.keys(expected).length > 0 && Object.entries(expected).every(([key, value]) => same(got[key], value));
    return [`${c.id}: ${c.evidence?.kind} -> ${JSON.stringify(expected)}`, ok, got];
  });
  const okCase = (pred) => allCases.some((c) => pred(c) && resolvePending({ evidence: c.evidence }).outcome === c.expected?.outcome);
  const required = [
    ["timeout stays pending", okCase((c) => c.evidence?.kind === "timeout" && c.expected?.outcome === "settlement_pending")],
    ["lookup_failed stays pending", okCase((c) => c.evidence?.kind === "lookup_failed" && c.expected?.outcome === "settlement_pending")],
    ["indexer_lag stays pending", okCase((c) => c.evidence?.kind === "indexer_lag" && c.expected?.outcome === "settlement_pending")],
    ["non-authoritative negative stays pending", okCase((c) => c.evidence?.kind === "authoritative_negative" && c.evidence?.authoritativeForOperation === false && c.expected?.outcome === "settlement_pending")],
    ["authoritative negative flips to refused", okCase((c) => c.evidence?.kind === "authoritative_negative" && c.evidence?.authoritativeForOperation === true && c.evidence?.matchesOriginal === true && c.expected?.outcome === "refused")],
    ["seller restart replays original receipt without rerun", allCases.some((c) => c.evidence?.kind === "seller_restarted" && c.evidence?.chainStateReceiptMatches === true && c.expected?.outcome === "settled" && c.expected?.replay === "original_receipt" && c.expected?.rerun === false && resolvePending({ evidence: c.evidence }).rerun === false)],
    ["seller restart with unresolved lookup stays pending", allCases.some((c) => c.evidence?.kind === "seller_restarted" && c.evidence?.chainStateReceiptMatches === false && c.expected?.outcome === "settlement_pending" && resolvePending({ evidence: c.evidence }).outcome === "settlement_pending")],
    ["observed lag bound with comparable positions and equal rails gives the lag-bound hint", allCases.some((c) => c.evidence?.kind === "indexer_lag" && c.evidence?.lagKnown === true && c.evidence?.lagBoundSeconds !== undefined && c.evidence?.lagBoundProvenance === "observed_by_client" && c.evidence?.consensusPosition !== undefined && c.evidence?.indexedPosition !== undefined && c.evidence?.consensusRail !== undefined && c.evidence?.indexedRail !== undefined && c.evidence?.consensusRail === c.evidence?.indexedRail && c.expected?.nextCheckHint === LAG_METADATA.nextCheckHint.observedLagBound && resolvePending({ evidence: c.evidence }).nextCheckHint === LAG_METADATA.nextCheckHint.observedLagBound)],
    ["observed-labelled bound without positions downgrades to claimed and prints the downgrade", allCases.some((c) => c.evidence?.kind === "indexer_lag" && c.evidence?.lagKnown === true && c.evidence?.lagBoundSeconds !== undefined && c.evidence?.lagBoundProvenance === "observed_by_client" && c.evidence?.consensusPosition === undefined && c.evidence?.indexedPosition === undefined && c.expected?.lag?.lagBoundProvenance === "claimed_by_indexer" && c.expected?.lag?.lagBoundProvenanceDowngrade === "positions_missing" && c.expected?.nextCheckHint === LAG_METADATA.nextCheckHint.unknown && resolvePending({ evidence: c.evidence }).lag?.lagBoundProvenanceDowngrade === "positions_missing")],
    ["an unearned observed label with present-but-incomparable positions downgrades and prints the reason", allCases.some((c) => c.evidence?.kind === "indexer_lag" && c.evidence?.lagBoundProvenance === "observed_by_client" && c.expected?.lag?.lagBoundProvenance === "claimed_by_indexer" && c.expected?.lag?.lagBoundProvenanceDowngrade === "position_malformed" && resolvePending({ evidence: c.evidence }).lag?.lagBoundProvenanceDowngrade === "position_malformed") && allCases.some((c) => c.evidence?.kind === "indexer_lag" && c.evidence?.lagBoundProvenance === "observed_by_client" && c.expected?.lag?.lagBoundProvenance === "claimed_by_indexer" && c.expected?.lag?.lagBoundProvenanceDowngrade === "position_unit_mismatch" && resolvePending({ evidence: c.evidence }).lag?.lagBoundProvenanceDowngrade === "position_unit_mismatch")],
    ["an unearned observed label with a missing rail label on one or both sides downgrades as rail_missing", allCases.filter((c) => c.evidence?.kind === "indexer_lag" && c.evidence?.lagBoundProvenance === "observed_by_client" && c.evidence?.consensusPosition !== undefined && c.evidence?.indexedPosition !== undefined && (c.evidence?.consensusRail === undefined || c.evidence?.indexedRail === undefined) && c.evidence?.consensusPosition !== "123456 seconds").length >= 2 && allCases.filter((c) => c.evidence?.kind === "indexer_lag" && c.evidence?.lagBoundProvenance === "observed_by_client" && c.evidence?.consensusPosition !== undefined && c.evidence?.indexedPosition !== undefined && (c.evidence?.consensusRail === undefined || c.evidence?.indexedRail === undefined) && c.evidence?.consensusPosition !== "123456 seconds").every((c) => c.expected?.lag?.lagBoundProvenance === "claimed_by_indexer" && c.expected?.lag?.lagBoundProvenanceDowngrade === "rail_missing" && resolvePending({ evidence: c.evidence }).lag?.lagBoundProvenanceDowngrade === "rail_missing")],
    ["claimed lag bound never gives the lag-bound hint", allCases.some((c) => c.evidence?.kind === "indexer_lag" && c.evidence?.lagKnown === true && c.evidence?.lagBoundSeconds !== undefined && c.evidence?.lagBoundProvenance === "claimed_by_indexer" && c.expected?.nextCheckHint === LAG_METADATA.nextCheckHint.unknown && resolvePending({ evidence: c.evidence }).nextCheckHint !== LAG_METADATA.nextCheckHint.observedLagBound)],
    ["lag distance unknown stays unknown", allCases.some((c) => c.evidence?.kind === "indexer_lag" && c.evidence?.lagKnown === true && c.evidence?.lagSeconds === undefined && c.evidence?.lagBoundSeconds === undefined && c.evidence?.consensusPosition === undefined && c.expected?.lag?.known === false && resolvePending({ evidence: c.evidence }).lag?.known === false)],
    ["the provenance vector has ten cases", ((packet.vectors ?? []).find((v) => v.id === "indexer-lag-bound-provenance")?.cases?.length ?? 0) === 10],
  ];
  const failedCases = behaviour.filter(([, ok]) => !ok).map(([name]) => name);
  const failedRequired = required.filter(([, ok]) => !ok).map(([name]) => name);
  const ok = match && failedCases.length === 0 && failedRequired.length === 0;
  const reasons = [];
  if (!match) reasons.push("vectors differ from the module");
  if (failedRequired.length) reasons.push(failedRequired.join(", "));
  if (failedCases.length) reasons.push(failedCases.join(", "));
  record(
    "pending_vectors",
    ok,
    ok
      ? `${vectors.length} vectors · ${behaviour.length}/${behaviour.length} cases resolve as expected (indexer_lag pending with optional distance and earned bound provenance, negative refused only when authoritative, seller restart replays without rerun)`
      : reasons.join(" · "),
  );
}

// ---- lookup_behaviour ------------------------------------------------------
{
  const base = { intentDigest: "sha256:" + "1".repeat(64), termsDigest: "sha256:" + "2".repeat(64) };
  const cases = [
    ["failed lookup is pending, not no_record", classifyLookup({ ...base, stored: null, lookupFailed: true }).outcome === "settlement_pending"],
    ["indexer lag is pending, not no_record or refused", (() => { const r = classifyLookup({ ...base, stored: null, indexerLag: true }); return r.outcome === "settlement_pending" && r.reason === "indexer_lag" && r.lag?.known === false; })()],
    ["indexer lag object carries distance metadata", (() => { const r = classifyLookup({ ...base, stored: null, indexerLag: { lagKnown: true, lagSeconds: 2 } }); return r.outcome === "settlement_pending" && r.reason === "indexer_lag" && r.lag?.known === true && r.lag?.lagSeconds === 2 && r.nextCheckHint === LAG_METADATA.nextCheckHint.lagSeconds; })()],
    ["indexer lag object carries claimed bound provenance", (() => { const r = classifyLookup({ ...base, stored: null, indexerLag: { lagKnown: true, lagBoundSeconds: 5, lagBoundProvenance: "claimed_by_indexer" } }); return r.outcome === "settlement_pending" && r.reason === "indexer_lag" && r.lag?.lagBoundProvenance === "claimed_by_indexer" && r.nextCheckHint === LAG_METADATA.nextCheckHint.unknown; })()],
    ["indexer lag object carries observed bound provenance only with comparable positions and equal rails", (() => { const r = classifyLookup({ ...base, stored: null, indexerLag: { lagKnown: true, consensusPosition: "123456", indexedPosition: "123454", consensusRail: "hedera-mainnet", indexedRail: "hedera-mainnet", lagBoundSeconds: 5, lagBoundProvenance: "observed_by_client" } }); return r.outcome === "settlement_pending" && r.reason === "indexer_lag" && r.lag?.lagBoundProvenance === "observed_by_client" && r.lag?.lagBoundProvenanceDowngrade === undefined && r.nextCheckHint === LAG_METADATA.nextCheckHint.observedLagBound; })()],
    ["indexer lag object downgrades an unearned observed label", (() => { const r = classifyLookup({ ...base, stored: null, indexerLag: { lagKnown: true, lagBoundSeconds: 5, lagBoundProvenance: "observed_by_client" } }); return r.outcome === "settlement_pending" && r.reason === "indexer_lag" && r.lag?.lagBoundProvenance === "claimed_by_indexer" && r.lag?.lagBoundProvenanceDowngrade === "positions_missing" && r.nextCheckHint === LAG_METADATA.nextCheckHint.unknown; })()],
    ["indexer lag object downgrades an observed label with a missing rail label", (() => { const r = classifyLookup({ ...base, stored: null, indexerLag: { lagKnown: true, consensusPosition: "123456", indexedPosition: "123454", consensusRail: "hedera-mainnet", lagBoundSeconds: 5, lagBoundProvenance: "observed_by_client" } }); return r.outcome === "settlement_pending" && r.reason === "indexer_lag" && r.lag?.lagBoundProvenance === "claimed_by_indexer" && r.lag?.lagBoundProvenanceDowngrade === "rail_missing" && r.nextCheckHint === LAG_METADATA.nextCheckHint.unknown; })()],
    ["indexer lag outranks an empty index read", (() => { const r = classifyLookup({ ...base, stored: null, lookupFailed: false, indexerLag: true }); return r.outcome === "settlement_pending" && r.reason !== "no_record"; })()],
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
      ? "OUTCOME-V0.6-SYNC: DRIFT — the packet, the rules module and the named vocabularies no longer agree."
      : "OUTCOME-V0.6-SYNC OK — packet, rules module, reconciliation contract and interop packet agree. Agreement is not a safety or conformance claim.",
  );
}
if (failed.length) {
  console.error(JSON.stringify(failed, null, 2));
  process.exitCode = 1;
}
