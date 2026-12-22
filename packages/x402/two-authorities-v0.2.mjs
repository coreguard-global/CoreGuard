/**
 * two-authorities-v0.2.mjs — CG-X402-TWO-AUTHORITIES/2, a record comparison
 * for one purchase with two separate authorities, extended for a real
 * Hedera mirror-node response shape:
 *
 *   - the store row (reservation gate): who may sign; what the caller recorded;
 *   - the rail observation: a caller-supplied, mirror-node-shaped response
 *     envelope `{ transactions: [...] }` plus a caller-asserted overlay
 *     (binding fields, entry selector, optional expected split).
 *
 * Neither record upgrades the other. Binding fields (owner, intentDigest,
 * purchaseId) are asserted by the caller, NOT observed on the mirror record;
 * every view prints railBinding = "caller_asserted_not_observed" so
 * settlement_observed can never be read as the rail attesting the intent.
 *
 * Amounts and fees are decimal integer strings (tinybars) so exact BigInt
 * arithmetic holds above 2^53. This module calls no mirror node, facilitator,
 * signer or settlement network and is not a finality oracle. VERIFIED != SAFE
 * and PASS != SAFE.
 */
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const DEFAULT_PACKET = join(HERE, "..", "..", "spec", "x402-two-authorities-v0.2.json");

const VALID_STATES = new Set(["RESERVED", "SIGNED", "SETTLED"]);
const BINDING = "caller_asserted_not_observed";
const DEC_RE = /^(?:0|[1-9]\d*)$/;
const SIGNED_DEC_RE = /^(?:0|-?[1-9]\d*)$/;
const TS_RE = /^(\d+)\.(\d{1,9})$/;
const NS_PER_SECOND = 1000000000n;

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const nonEmpty = (v) => typeof v === "string" && v.length > 0;
const isIntegerNumber = (v) => typeof v === "number" && Number.isInteger(v);

function parseDecimal(value, signed = false) {
  if (typeof value !== "string") return null;
  if (!(signed ? SIGNED_DEC_RE : DEC_RE).test(value)) return null;
  return BigInt(value);
}

function parseTimestamp(value) {
  if (typeof value !== "string") return null;
  const match = TS_RE.exec(value);
  if (!match) return null;
  return BigInt(match[1]) * NS_PER_SECOND + BigInt(match[2].padEnd(9, "0"));
}

function formatTimestamp(ns) {
  if (typeof ns !== "bigint" || ns < 0n) return null;
  const seconds = ns / NS_PER_SECOND;
  const fraction = (ns % NS_PER_SECOND).toString().padStart(9, "0");
  return `${seconds}.${fraction}`;
}

function validateEntry(entry) {
  const result = nonEmpty(entry.result) ? entry.result : null;
  const fee = parseDecimal(entry.charged_tx_fee);
  const consensusNs = parseTimestamp(entry.consensus_timestamp);
  const validStartNs = parseTimestamp(entry.valid_start_timestamp);
  const duration = parseDecimal(entry.valid_duration_seconds);
  let transfers = null;
  if (Array.isArray(entry.transfers)) {
    const list = [];
    let ok = true;
    for (const transfer of entry.transfers) {
      if (!isObject(transfer) || !nonEmpty(transfer.account)) {
        ok = false;
        break;
      }
      const amount = parseDecimal(transfer.amount, true);
      if (amount === null) {
        ok = false;
        break;
      }
      list.push({ account: transfer.account, amount });
    }
    if (ok) transfers = list;
  }
  const ok =
    result !== null &&
    fee !== null &&
    consensusNs !== null &&
    validStartNs !== null &&
    duration !== null &&
    transfers !== null;
  return { ok, result, fee, consensusNs, validStartNs, duration, transfers };
}

function inspectRail(rail) {
  const info = { tx: null, result: null, fee: null, nonce: null, scheduled: null, entryCount: null, matched: null };
  if (rail === null || rail === undefined) {
    return { kind: "absent", info, asserted: null, entry: null, absent: null };
  }
  if (!isObject(rail)) {
    return { kind: "malformed", info, asserted: null, entry: null, absent: null };
  }
  const response = rail.response;
  if (!isObject(response) || !Array.isArray(response.transactions)) {
    return { kind: "malformed", info, asserted: null, entry: null, absent: null };
  }
  const transactions = response.transactions;
  info.entryCount = transactions.length;

  if (transactions.length === 0) {
    let absent = { passed: null, validUntil: null, coveredThrough: null };
    if (isObject(rail.lookup)) {
      const startNs = parseTimestamp(rail.lookup.validStartTimestamp);
      const duration = parseDecimal(rail.lookup.validDurationSeconds);
      const coveredNs = parseTimestamp(rail.lookup.coveredThroughConsensusTimestamp);
      if (startNs !== null && duration !== null && duration > 0n && duration <= 180n && coveredNs !== null) {
        const validUntilNs = startNs + duration * NS_PER_SECOND;
        absent = {
          passed: coveredNs >= validUntilNs,
          validUntil: formatTimestamp(validUntilNs),
          coveredThrough: formatTimestamp(coveredNs),
        };
      }
    }
    return { kind: "absent", info, asserted: null, entry: null, absent };
  }

  const asserted = rail.asserted;
  const grade = isObject(asserted) ? asserted.grade : null;
  const assertedOk =
    isObject(asserted) && nonEmpty(asserted.owner) && nonEmpty(asserted.intentDigest) && nonEmpty(asserted.purchaseId);
  const gradeOk = isObject(grade) && isIntegerNumber(grade.nonce) && grade.nonce >= 0 && typeof grade.scheduled === "boolean";
  if (!assertedOk || !gradeOk) {
    return { kind: "malformed", info, asserted: null, entry: null, absent: null };
  }
  const gradeNonce = grade.nonce;
  const assertedClean = {
    owner: asserted.owner,
    intentDigest: asserted.intentDigest,
    purchaseId: asserted.purchaseId,
    grade: { nonce: gradeNonce, scheduled: grade.scheduled },
  };

  for (const entry of transactions) {
    if (
      !isObject(entry) ||
      !nonEmpty(entry.transaction_id) ||
      !isIntegerNumber(entry.nonce) ||
      entry.nonce < 0 ||
      typeof entry.scheduled !== "boolean"
    ) {
      return { kind: "malformed", info, asserted: null, entry: null, absent: null };
    }
  }
  const matched = transactions.filter((e) => e.nonce === gradeNonce && e.scheduled === grade.scheduled);
  info.matched = matched.length;
  if (matched.length !== 1) {
    return { kind: matched.length === 0 ? "missing" : "ambiguous", info, asserted: assertedClean, entry: null, absent: null };
  }

  const entry = matched[0];
  info.tx = entry.transaction_id;
  info.nonce = entry.nonce;
  info.scheduled = entry.scheduled;
  info.result = nonEmpty(entry.result) ? entry.result : null;
  const fee = parseDecimal(entry.charged_tx_fee);
  info.fee = fee === null ? null : fee.toString();
  const parsed = validateEntry(entry);
  if (!parsed.ok) {
    return { kind: "malformed", info, asserted: assertedClean, entry: null, absent: null };
  }
  return { kind: "selected", info, asserted: assertedClean, entry: parsed, absent: null };
}

function parseExpectedSplit(store) {
  const expected = store.expectedSplit;
  if (expected === undefined || expected === null) return { status: "not_supplied" };
  if (!isObject(expected)) return { status: "malformed" };
  const total = parseDecimal(expected.totalTinybars);
  const sellerBps = expected.sellerShareBps;
  const platformBps = expected.platformShareBps;
  const bpsOk =
    isIntegerNumber(sellerBps) &&
    sellerBps >= 0 &&
    sellerBps <= 10000 &&
    isIntegerNumber(platformBps) &&
    platformBps >= 0 &&
    platformBps <= 10000 &&
    sellerBps + platformBps === 10000;
  const ok =
    total !== null &&
    total > 0n &&
    nonEmpty(expected.sellerAccount) &&
    nonEmpty(expected.platformAccount) &&
    expected.sellerAccount !== expected.platformAccount &&
    bpsOk;
  if (!ok) return { status: "malformed" };
  return {
    status: "ok",
    total,
    sellerAccount: expected.sellerAccount,
    platformAccount: expected.platformAccount,
    sellerBps,
    platformBps,
  };
}

/**
 * deriveSettlementView — derive the view from two supplied records without
 * mutating either. Precedence is pinned in the packet:
 *   no_store -> expected_split_malformed -> rail_absent ->
 *   rail_absent_after_coverage -> rail_malformed -> rail_unbound ->
 *   rail_ambiguous -> rail_entry_missing -> store_receipt_missing ->
 *   rail_transaction_mismatch -> store_not_settled / rail_failed ->
 *   rail_payee_mismatch -> records_agree.
 */
export function deriveSettlementView({ store = null, rail = null } = {}) {
  const inspected = inspectRail(rail);
  const storeValid = isObject(store) && VALID_STATES.has(store.state);
  const storeState = storeValid ? store.state : null;
  const storeTx =
    storeValid && storeState === "SETTLED" && isObject(store.receipt) && nonEmpty(store.receipt.transactionId)
      ? store.receipt.transactionId
      : null;

  const base = {
    storeState,
    storeTransactionId: storeTx,
    railTransactionId: inspected.info.tx,
    railResult: inspected.info.result,
    railFeeCharged: inspected.info.fee,
    railEntryNonce: inspected.info.nonce,
    railEntryScheduled: inspected.info.scheduled,
    railEntryCount: inspected.info.entryCount,
    railMatchedEntries: inspected.info.matched,
    railSplitCheck: null,
    railSellerTinybars: null,
    railPlatformTinybars: null,
    railAbsentCoveragePassed: inspected.absent ? inspected.absent.passed : null,
    railAbsentValidUntil: inspected.absent ? inspected.absent.validUntil : null,
    railAbsentCoveredThrough: inspected.absent ? inspected.absent.coveredThrough : null,
    railBinding: BINDING,
  };
  const view = (verdict, reason, extra = {}) => Object.freeze({ ...base, ...extra, verdict, reason });

  if (!storeValid) return view("no_purchase", "no_store");

  const split = parseExpectedSplit(store);
  if (split.status === "malformed") return view("settlement_pending", "expected_split_malformed");

  if (inspected.kind === "absent") {
    const proven = inspected.absent !== null && inspected.absent.passed === true;
    return view(
      proven && storeState === "SETTLED" ? "settlement_conflict" : "settlement_pending",
      proven ? "rail_absent_after_coverage" : "rail_absent",
    );
  }
  if (inspected.kind === "malformed") return view("settlement_pending", "rail_malformed");

  const asserted = inspected.asserted;
  if (asserted.owner !== store.owner || asserted.intentDigest !== store.intentDigest || asserted.purchaseId !== store.purchaseId) {
    return view("settlement_conflict", "rail_unbound");
  }
  if (inspected.kind === "ambiguous") return view("settlement_pending", "rail_ambiguous");
  if (inspected.kind === "missing") return view("settlement_pending", "rail_entry_missing");

  const entry = inspected.entry;
  if (storeState === "SETTLED") {
    if (storeTx === null) return view("settlement_pending", "store_receipt_missing");
    if (storeTx !== inspected.info.tx) return view("settlement_conflict", "rail_transaction_mismatch");
    if (entry.result !== "SUCCESS") return view("settlement_conflict", "rail_failed");
    if (split.status === "not_supplied") {
      return view("settlement_observed", "records_agree", { railSplitCheck: "not_supplied" });
    }
    const sellerExpected = (split.total * BigInt(split.sellerBps)) / 10000n;
    const platformExpected = split.total - sellerExpected;
    let sellerSeen = 0n;
    let platformSeen = 0n;
    for (const transfer of entry.transfers) {
      if (transfer.account === split.sellerAccount) sellerSeen += transfer.amount;
      if (transfer.account === split.platformAccount) platformSeen += transfer.amount;
    }
    const observed = {
      railSellerTinybars: sellerSeen.toString(),
      railPlatformTinybars: platformSeen.toString(),
    };
    if (sellerSeen === sellerExpected && platformSeen === platformExpected) {
      return view("settlement_observed", "records_agree", { ...observed, railSplitCheck: "matched" });
    }
    return view("settlement_conflict", "rail_payee_mismatch", { ...observed, railSplitCheck: "mismatch" });
  }
  if (entry.result === "SUCCESS") return view("settlement_conflict", "store_not_settled");
  return view("settlement_pending", "rail_failed");
}

function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (isObject(value)) {
    const out = {};
    for (const key of Object.keys(value).sort()) out[key] = stable(value[key]);
    return out;
  }
  return value;
}

export function evaluatePacket(packet) {
  const cases = Array.isArray(packet?.vectors) ? packet.vectors : [];
  const results = cases.map((c) => {
    const view = deriveSettlementView({ store: c.store ?? null, rail: c.rail ?? null });
    const ok = JSON.stringify(stable(view)) === JSON.stringify(stable(c.expected ?? {}));
    return { id: c.id, ok, view };
  });
  const failed = results.filter((r) => !r.ok).length;
  return { packet: packet?.packetId ?? null, spec: packet?.spec ?? null, cases: results, passed: results.length - failed, failed };
}

export function canonicalReport(packet) {
  return JSON.stringify(stable(evaluatePacket(packet))) + "\n";
}

function main(argv) {
  let packetPath = DEFAULT_PACKET;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--packet") {
      if (!argv[i + 1]) {
        process.stderr.write("two-authorities-v0.2: --packet needs a path\n");
        return 2;
      }
      packetPath = resolve(process.cwd(), argv[++i]);
    } else {
      process.stderr.write(`two-authorities-v0.2: unknown argument ${argv[i]}\n`);
      return 2;
    }
  }
  let packet;
  try {
    packet = JSON.parse(readFileSync(packetPath, "utf8"));
  } catch (error) {
    process.stderr.write(`two-authorities-v0.2: cannot read packet: ${error.message}\n`);
    return 2;
  }
  const report = evaluatePacket(packet);
  process.stdout.write(canonicalReport(packet));
  return report.failed === 0 ? 0 : 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  process.exitCode = main(process.argv.slice(2));
}
