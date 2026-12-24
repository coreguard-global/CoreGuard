/**
 * two-authorities-observations.mjs — CG-X402-TWO-AUTHORITIES-OBSERVATIONS/1.
 *
 * Additive packet for the x402 #4253 two-authorities record comparison. It
 * extends the frozen v0.1 record comparison to more than one caller-supplied
 * rail observation per row and to a batch of rows, without editing v0.1 or
 * v0.2.
 *
 * Two new conflict reasons:
 *   - rail_observations_disagree: well-formed bound observations for one row
 *     do not all agree on every modeled field. No averaging, no first-wins.
 *   - rail_transaction_claimed_by_multiple_purchases: two or more SETTLED store
 *     rows under the same owner and intentDigest carry the same receipt
 *     transactionId with different purchase ids.
 *
 * Neither record upgrades the other. The observations are supplied by the
 * caller; binding fields are asserted, not observed. This module calls no
 * mirror node, facilitator, signer or settlement network and is not a finality
 * oracle. settlement_observed means the supplied records agree, nothing more.
 * VERIFIED != SAFE and PASS != SAFE.
 */
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const DEFAULT_PACKET = join(HERE, "..", "..", "spec", "x402-two-authorities-observations-v0.1.json");

const VALID_STATES = new Set(["RESERVED", "SIGNED", "SETTLED"]);
const VALID_RESULTS = new Set(["SUCCESS", "FAILED"]);
const BINDING = "caller_asserted_not_observed";

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const nonEmpty = (v) => typeof v === "string" && v.length > 0;

function extractInfo(obs) {
  if (!isObject(obs)) return { tx: null, result: null, fee: null };
  const tx = nonEmpty(obs.transactionId) ? obs.transactionId : null;
  const result = VALID_RESULTS.has(obs.result) ? obs.result : null;
  const fee =
    typeof obs.feeCharged === "number" && Number.isSafeInteger(obs.feeCharged) && obs.feeCharged >= 0
      ? obs.feeCharged
      : null;
  return { tx, result, fee };
}

function observationWellFormed(obs, info) {
  return (
    isObject(obs) &&
    obs.consumed === true &&
    nonEmpty(obs.consensusTimestamp) &&
    nonEmpty(obs.owner) &&
    nonEmpty(obs.intentDigest) &&
    nonEmpty(obs.purchaseId) &&
    info.tx !== null &&
    info.result !== null &&
    info.fee !== null
  );
}

function observationSignature(obs) {
  return JSON.stringify([
    obs.transactionId,
    obs.consumed,
    obs.result,
    obs.feeCharged,
    obs.consensusTimestamp,
    obs.owner,
    obs.intentDigest,
    obs.purchaseId,
  ]);
}

function inspectObservations(raw) {
  const info = {
    kind: "malformed",
    count: null,
    distinct: null,
    ids: [],
    results: [],
    fees: [],
    items: [],
    infos: [],
  };
  if (raw === null || raw === undefined) {
    info.kind = "absent";
    info.count = 0;
    return info;
  }
  if (!Array.isArray(raw)) return info;
  info.count = raw.length;
  if (raw.length === 0) {
    info.kind = "absent";
    return info;
  }
  info.items = raw;
  info.infos = raw.map(extractInfo);
  info.ids = [...new Set(info.infos.map((i) => i.tx).filter((v) => v !== null))].sort();
  info.results = [...new Set(info.infos.map((i) => i.result).filter((v) => v !== null))].sort();
  info.fees = [...new Set(info.infos.map((i) => i.fee).filter((v) => v !== null))].sort((a, b) => a - b);
  const allWellFormed = raw.every((obs, i) => observationWellFormed(obs, info.infos[i]));
  if (allWellFormed) {
    info.kind = "present";
    info.distinct = new Set(raw.map(observationSignature)).size;
  }
  return info;
}

function commonObservationValue(infos, key) {
  if (infos.length === 0) return null;
  const values = infos.map((i) => i[key]);
  if (values.some((v) => v === null)) return null;
  return values.every((v) => v === values[0]) ? values[0] : null;
}

function computeClaimants(rows) {
  const keys = rows.map((row) => {
    const store = isObject(row) ? row.store : null;
    if (!isObject(store) || !VALID_STATES.has(store.state) || store.state !== "SETTLED") return null;
    if (!isObject(store.receipt) || !nonEmpty(store.receipt.transactionId)) return null;
    if (!nonEmpty(store.owner) || !nonEmpty(store.intentDigest) || !nonEmpty(store.purchaseId)) return null;
    return JSON.stringify([store.owner, store.intentDigest, store.receipt.transactionId]);
  });
  const groups = new Map();
  rows.forEach((row, i) => {
    const key = keys[i];
    if (key === null) return;
    if (!groups.has(key)) groups.set(key, new Set());
    groups.get(key).add(row.store.purchaseId);
  });
  return rows.map((row, i) => {
    const key = keys[i];
    if (key === null) return [];
    return [...groups.get(key)].sort();
  });
}

function deriveRowView(row, claimants) {
  const store = isObject(row) ? row.store : null;
  const observations = isObject(row) ? (row.railObservations ?? null) : null;
  const storeValid = isObject(store) && VALID_STATES.has(store.state);
  const storeState = storeValid ? store.state : null;
  const storePurchaseId = storeValid && nonEmpty(store.purchaseId) ? store.purchaseId : null;
  const storeTx =
    storeValid &&
    storeState === "SETTLED" &&
    isObject(store.receipt) &&
    nonEmpty(store.receipt.transactionId)
      ? store.receipt.transactionId
      : null;
  const info = inspectObservations(observations);
  const base = {
    storeState,
    storePurchaseId,
    storeTransactionId: storeTx,
    railObservationCount: info.count,
    railDistinctObservations: info.distinct,
    railTransactionId: commonObservationValue(info.infos, "tx"),
    railResult: commonObservationValue(info.infos, "result"),
    railFeeCharged: commonObservationValue(info.infos, "fee"),
    railTransactionIds: info.ids,
    railResults: info.results,
    railFeesCharged: info.fees,
    railTransactionClaimants: claimants,
    railBinding: BINDING,
  };
  const view = (verdict, reason, extra = {}) => Object.freeze({ ...base, ...extra, verdict, reason });

  if (!storeValid) return view("no_purchase", "no_store");
  if (info.kind === "absent") return view("settlement_pending", "rail_absent");
  if (info.kind === "malformed") return view("settlement_pending", "rail_malformed");

  for (const obs of info.items) {
    if (obs.owner !== store.owner || obs.intentDigest !== store.intentDigest || obs.purchaseId !== store.purchaseId) {
      return view("settlement_conflict", "rail_unbound");
    }
  }

  if (storeState === "SETTLED") {
    if (storeTx === null) return view("settlement_pending", "store_receipt_missing");
    if (info.ids.some((tx) => tx !== storeTx)) return view("settlement_conflict", "rail_transaction_mismatch");
  }

  if (info.distinct !== 1) return view("settlement_conflict", "rail_observations_disagree");

  if (storeState === "SETTLED" && claimants.length > 1) {
    return view("settlement_conflict", "rail_transaction_claimed_by_multiple_purchases");
  }

  if (storeState !== "SETTLED") {
    if (base.railResult === "SUCCESS") return view("settlement_conflict", "store_not_settled");
    return view("settlement_pending", "rail_failed");
  }
  if (base.railResult !== "SUCCESS") return view("settlement_conflict", "rail_failed");
  return view("settlement_observed", "records_agree");
}

/**
 * deriveObservationViews — derive one view per supplied row without mutating
 * any input. Cross-row multiple-purchase detection uses the whole batch.
 */
export function deriveObservationViews({ rows = [] } = {}) {
  const inputRows = Array.isArray(rows) ? rows : [];
  const claimants = computeClaimants(inputRows);
  return inputRows.map((row, i) => deriveRowView(row, claimants[i]));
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
    const rows = deriveObservationViews({ rows: c.rows });
    const ok = JSON.stringify(stable(rows)) === JSON.stringify(stable(c.expected ?? []));
    return { id: c.id, ok, rows };
  });
  const failed = results.filter((r) => !r.ok).length;
  return {
    packet: packet?.packetId ?? null,
    spec: packet?.spec ?? null,
    cases: results,
    passed: results.length - failed,
    failed,
  };
}

export function canonicalReport(packet) {
  return JSON.stringify(stable(evaluatePacket(packet))) + "\n";
}

function main(argv) {
  let packetPath = DEFAULT_PACKET;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--packet") {
      if (!argv[i + 1]) {
        process.stderr.write("two-authorities-observations: --packet needs a path\n");
        return 2;
      }
      packetPath = resolve(process.cwd(), argv[++i]);
    } else {
      process.stderr.write(`two-authorities-observations: unknown argument ${argv[i]}\n`);
      return 2;
    }
  }
  let packet;
  try {
    packet = JSON.parse(readFileSync(packetPath, "utf8"));
  } catch (error) {
    process.stderr.write(`two-authorities-observations: cannot read packet: ${error.message}\n`);
    return 2;
  }
  const report = evaluatePacket(packet);
  process.stdout.write(canonicalReport(packet));
  return report.failed === 0 ? 0 : 1;
}

if (process.argv[1] && resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1])) {
  process.exitCode = main(process.argv.slice(2));
}
