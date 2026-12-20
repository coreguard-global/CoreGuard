/**
 * two-authorities.mjs — CG-X402-TWO-AUTHORITIES/1, a small frozen record
 * comparison for one purchase with two separate authorities:
 *
 *   - the store row (reservation gate): who may sign; what the caller recorded;
 *   - the rail observation: what the rail says happened, modelled on a
 *     Hedera mirror-node shape (transaction ID consumed, result, fee, consensus
 *     timestamp), supplied by a caller.
 *
 * Neither record upgrades the other. A store-level winner with no bound rail
 * observation stays settlement_pending, not settled. A well-formed rail
 * SUCCESS cannot promote a store row that is not SETTLED.
 *
 * This module calls no mirror node, facilitator, signer or settlement network
 * and is not a finality oracle. settlement_observed means two supplied records
 * agree, nothing more. VERIFIED != SAFE and PASS != SAFE.
 */
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const DEFAULT_PACKET = join(HERE, "..", "..", "spec", "x402-two-authorities-v0.1.json");

const VALID_STATES = new Set(["RESERVED", "SIGNED", "SETTLED"]);
const VALID_RESULTS = new Set(["SUCCESS", "FAILED"]);

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const nonEmpty = (v) => typeof v === "string" && v.length > 0;

function railInfo(rail) {
  if (!isObject(rail)) return { tx: null, result: null, fee: null };
  const tx = nonEmpty(rail.transactionId) ? rail.transactionId : null;
  const result = VALID_RESULTS.has(rail.result) ? rail.result : null;
  const fee =
    typeof rail.feeCharged === "number" && Number.isSafeInteger(rail.feeCharged) && rail.feeCharged >= 0
      ? rail.feeCharged
      : null;
  return { tx, result, fee };
}

function railWellFormed(rail, info) {
  return (
    isObject(rail) &&
    rail.consumed === true &&
    nonEmpty(rail.consensusTimestamp) &&
    nonEmpty(rail.owner) &&
    nonEmpty(rail.intentDigest) &&
    nonEmpty(rail.purchaseId) &&
    info.tx !== null &&
    info.result !== null &&
    info.fee !== null
  );
}

function makeView(verdict, reason, storeState, storeTransactionId, info) {
  return Object.freeze({
    verdict,
    reason,
    storeState,
    storeTransactionId,
    railTransactionId: info.tx,
    railResult: info.result,
    railFeeCharged: info.fee,
  });
}

/**
 * deriveSettlementView — derive the view from two supplied records without
 * mutating either. Precedence is pinned in the packet:
 *   no_store -> rail_absent -> rail_malformed -> rail_unbound ->
 *   store_receipt_missing -> rail_transaction_mismatch ->
 *   store_not_settled / rail_failed -> records_agree.
 */
export function deriveSettlementView({ store = null, rail = null } = {}) {
  const info = railInfo(rail);
  if (!isObject(store) || !VALID_STATES.has(store.state)) {
    return makeView("no_purchase", "no_store", null, null, info);
  }
  const storeState = store.state;
  const storeTx =
    storeState === "SETTLED" && isObject(store.receipt) && nonEmpty(store.receipt.transactionId)
      ? store.receipt.transactionId
      : null;

  if (rail === null || rail === undefined) {
    return makeView("settlement_pending", "rail_absent", storeState, storeTx, { tx: null, result: null, fee: null });
  }
  if (!railWellFormed(rail, info)) {
    return makeView("settlement_pending", "rail_malformed", storeState, storeTx, info);
  }
  if (rail.owner !== store.owner || rail.intentDigest !== store.intentDigest || rail.purchaseId !== store.purchaseId) {
    return makeView("settlement_conflict", "rail_unbound", storeState, storeTx, info);
  }
  if (storeState === "SETTLED") {
    if (storeTx === null) return makeView("settlement_pending", "store_receipt_missing", storeState, storeTx, info);
    if (storeTx !== info.tx) return makeView("settlement_conflict", "rail_transaction_mismatch", storeState, storeTx, info);
  } else {
    if (info.result === "SUCCESS") return makeView("settlement_conflict", "store_not_settled", storeState, storeTx, info);
    return makeView("settlement_pending", "rail_failed", storeState, storeTx, info);
  }
  if (info.result !== "SUCCESS") return makeView("settlement_conflict", "rail_failed", storeState, storeTx, info);
  return makeView("settlement_observed", "records_agree", storeState, storeTx, info);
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
        process.stderr.write("two-authorities: --packet needs a path\n");
        return 2;
      }
      packetPath = resolve(process.cwd(), argv[++i]);
    } else {
      process.stderr.write(`two-authorities: unknown argument ${argv[i]}\n`);
      return 2;
    }
  }
  let packet;
  try {
    packet = JSON.parse(readFileSync(packetPath, "utf8"));
  } catch (error) {
    process.stderr.write(`two-authorities: cannot read packet: ${error.message}\n`);
    return 2;
  }
  const report = evaluatePacket(packet);
  process.stdout.write(canonicalReport(packet));
  return report.failed === 0 ? 0 : 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  process.exitCode = main(process.argv.slice(2));
}
