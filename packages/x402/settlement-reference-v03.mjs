#!/usr/bin/env node
/**
 * settlement-reference-v03.mjs — CG-X402-SETTLEMENT-REFERENCE/1, packet cut v0.3.
 *
 * Additive over v0.2 (v0.1 and v0.2 stay frozen). Two tightenings from PR
 * #4913 at e3dc7aaa:
 *   - Solana tx_hash is "the 64-byte transaction signature encoded in base58":
 *     base58 alphabet, decoded byte length exactly 64, no character-length
 *     floor or ceiling. A 64-character base58 string that decodes short holds
 *     malformed, not typed.
 *   - A recognized binding or network with no defined canonical form grades
 *     unknown (not malformed). Previously rule 7 named only unrecognized
 *     bindings while rule 6 assumed every recognized binding had a form.
 *
 * Post-freeze tightenings from minia2auk's review (rows in
 * spec/x402-settlement-reference-v0.3-hardening.json; the frozen 62-row v0.3
 * packet still passes with an identical report):
 *   - A network must be a valid CAIP-2 identifier (namespace:reference,
 *     namespace [-a-z0-9]{3,8}, reference [-_a-zA-Z0-9]{1,32}; underscore is in
 *     CAIP-2's reference class per CAIP-2 commit cbee09d28850). The gate runs
 *     on every SettleResponse that carries a network, before any reference is
 *     typed and whether or not reference is present. Invalid identifiers hold
 *     malformed as network_reference_invalid; a valid identifier in a
 *     recognized family with no canonical form for reference.type still grades
 *     unknown. In particular solana:main_net passes the CAIP-2 gate, but
 *     Solana cluster references are base58 (no underscore), so that network
 *     defines no canonical form for tx_hash and rule 7 gives unknown.
 *   - §9 envelope MUSTs are in scope: a settlement_pending SettleResponse
 *     must carry a non-empty transaction. Pending beside an empty or
 *     whitespace-only transaction holds malformed instead of grading pending,
 *     even when a valid reference is present.
 *   - Blank (empty or whitespace-only) transaction is classified as no
 *     carried transaction for the pending MUST and the omitted-reference
 *     diagnostic, but only the exact empty string satisfies rule 4's
 *     empty-transaction condition for none; whitespace beside none or
 *     commitment still holds malformed and is never stripped into "".
 *
 * Reference checker for the x402 issue #4891 settlement-reference rules
 * (PR #4913, §5.3.3) plus the observation record that reads a reference.
 *
 * Two axes that must never collapse:
 *   - what the reference IS: a closed set {tx_hash, commitment,
 *     clearing_digest, psp_reference, none}; omitted or unlisted grades
 *     unknown, never tx_hash;
 *   - how far OBSERVATION of it has got: VERIFIED / PENDING / STALE / UNKNOWN
 *     / REFUSED, appended to an evidence record with reference, network and
 *     read position together. Only VERIFIED is actionable; no non-terminal
 *     state licenses a fresh payment.
 *
 * The outcome comes from success + errorReason first; settlement_pending is
 * non-terminal; presence or type of a reference is never a success claim.
 * Canonical form is accept-or-hold: this checker never lowercases, pads,
 * strips or re-encodes a value before deciding. A non-canonical value holds
 * as malformed, distinct from both settled and failed.
 *
 * Offline, deterministic, fail-closed. No network, no chain client, no
 * signer, no funds. VERIFIED != SAFE; PASS != SAFE.
 *
 * Usage:
 *   node packages/x402/settlement-reference-v03.mjs --packet spec/x402-settlement-reference-v0.3.json
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const SPEC = "CG-X402-SETTLEMENT-REFERENCE/1";
export const PACKET_ID = "x402-settlement-reference-v0.3";
export const CLAIM_BOUNDARY =
  "Offline reference grader and observation record only. No network, no chain client, no signer, no settlement and no finality claim. A reference names what to look up; outcome comes from success + errorReason first. Hedera tx_hash canonical form is the mirror node transaction id (payer-seconds-nanos); the SDK @/. spelling holds malformed. Solana tx_hash is the 64-byte transaction signature encoded in base58 (decoded byte length exactly 64, no character-length bound). A recognized binding or network with no defined canonical form grades unknown, not malformed. A network that is not a valid CAIP-2 identifier (namespace [-a-z0-9]{3,8}, colon, reference [-_a-zA-Z0-9]{1,32}; underscore is in CAIP-2's reference class per CAIP-2 commit cbee09d28850) holds malformed before any reference is typed, on every SettleResponse that carries a network, whether or not reference is present. A valid CAIP-2 identifier in a recognized family whose network defines no canonical form for the reference type grades unknown, not malformed; for example solana:main_net passes the CAIP-2 gate but Solana cluster references are base58, so tx_hash on that network grades rule 7 unknown. Section 9 envelope MUSTs are in scope: a settlement_pending response must carry a non-empty transaction, so pending beside an empty or whitespace-only transaction holds malformed, even when a valid reference is present. A blank transaction (empty or whitespace-only) is classified as no carried transaction for the pending MUST and the omitted-reference diagnostic; only the exact empty string satisfies the none empty-transaction condition, and a whitespace-only value beside none or commitment holds malformed. Only VERIFIED is actionable. VERIFIED != SAFE; PASS != SAFE.";

export const REFERENCE_TYPES = Object.freeze([
  "tx_hash",
  "commitment",
  "clearing_digest",
  "psp_reference",
  "none",
]);

export const OBSERVATION_STATES = Object.freeze([
  "VERIFIED",
  "PENDING",
  "STALE",
  "UNKNOWN",
  "REFUSED",
]);

export const QUALIFIERS = Object.freeze(["scheme", "algorithm", "issuer"]);

const EVM_TX_HASH_RE = /^0x[0-9a-f]{64}$/;
const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const BASE58_RE = /^[1-9A-HJ-NP-Za-km-z]+$/;
const HEDERA_TX_ID_RE = /^[0-9]+\.[0-9]+\.[0-9]+-[0-9]{1,19}-[0-9]{1,9}$/;
const SHA256_DIGEST_RE = /^0x[0-9a-f]{64}$/;
const NO_WHITESPACE_RE = /^\S+$/;
// CAIP-2 identifier: namespace:reference. Namespace is [-a-z0-9]{3,8};
// reference is [-_a-zA-Z0-9]{1,32} (underscore included per CAIP-2 commit
// cbee09d28850). Validation applies to every network on a SettleResponse, not
// only the three families with canonical forms below. A bare "solana:" (empty
// reference), whitespace, a second colon or a 33-character reference is not a
// valid CAIP-2 identifier and holds malformed before any reference is typed.
const CAIP2_RE = /^[-a-z0-9]{3,8}:[-_a-zA-Z0-9]{1,32}$/;

function isObject(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function nonEmpty(v) {
  return typeof v === "string" && v.length > 0;
}

function hasOwn(obj, key) {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

/** Decode base58 (Bitcoin/Solana alphabet) to bytes; null on any non-alphabet character. */
export function decodeBase58(value) {
  if (typeof value !== "string" || !BASE58_RE.test(value)) return null;
  let num = 0n;
  for (const ch of value) {
    num = num * 58n + BigInt(BASE58_ALPHABET.indexOf(ch));
  }
  const bytes = [];
  while (num > 0n) {
    bytes.unshift(Number(num % 256n));
    num /= 256n;
  }
  let zeros = 0;
  while (zeros < value.length && value[zeros] === "1") zeros += 1;
  return Buffer.from([...new Array(zeros).fill(0), ...bytes]);
}

/** True only when the base58 string is a canonical encoding of exactly 64 bytes. */
export function isSolanaSignatureBase58(value) {
  const decoded = decodeBase58(value);
  return decoded !== null && decoded.length === 64;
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

function sha256Hex(text) {
  return createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex");
}

function emptySummary(over = {}) {
  return {
    outcome: "malformed_envelope",
    errorReason: null,
    nonTerminal: false,
    referenceGrade: "unknown",
    gradeReason: "outcome_not_determined",
    checkable: false,
    canonicalRule: null,
    checkableFields: null,
    actionable: false,
    hold: true,
    disagreement: null,
    ...over,
  };
}

/**
 * Grade one SettleResponse against the §5.3.3 rules. Input:
 *   { response, requirements?, knownSchemes? }
 * knownSchemes maps a commitment scheme id to the canonical form regex its
 * binding defines; an unknown scheme grades unknown, never pending forever.
 */
export function gradeSettleResponse(input) {
  const response = isObject(input) && isObject(input.response) ? input.response : null;
  const requirements = isObject(input) && isObject(input.requirements) ? input.requirements : null;
  const knownSchemes =
    isObject(input) && isObject(input.knownSchemes) ? input.knownSchemes : {};
  const recognizedNetworks =
    isObject(input) && Array.isArray(input.recognizedNetworks)
      ? input.recognizedNetworks.filter((n) => nonEmpty(n))
      : [];

  if (!response) return emptySummary({ gradeReason: "response_not_object" });
  if (typeof response.success !== "boolean") {
    return emptySummary({ gradeReason: "success_field_not_boolean" });
  }
  const errorReason = typeof response.errorReason === "string" ? response.errorReason : null;
  // Rule 1: outcome first, from success + errorReason. settlement_pending is
  // non-terminal and never a success claim.
  const outcome =
    response.success === true ? "settled" : errorReason === "settlement_pending" ? "pending" : "failed";
  const nonTerminal = outcome === "pending";
  const base = { outcome, errorReason, nonTerminal };

  if (typeof response.transaction !== "string") {
    return emptySummary({
      ...base,
      referenceGrade: "unknown",
      gradeReason: "transaction_field_invalid",
      hold: true,
    });
  }
  if (!nonEmpty(response.network)) {
    return emptySummary({
      ...base,
      referenceGrade: "malformed",
      gradeReason: "network_missing",
      hold: true,
    });
  }
  // A network that is not a valid CAIP-2 identifier is not a network: it
  // holds malformed on every response that carries one, whether or not a
  // reference is present, before the pending MUST and before reference typing.
  if (!CAIP2_RE.test(response.network)) {
    return emptySummary({
      ...base,
      referenceGrade: "malformed",
      gradeReason: "network_reference_invalid",
      hold: true,
    });
  }
  // Section 9 envelope MUST: settlement_pending carries a non-empty
  // transaction. Held as malformed rather than graded pending, so an envelope
  // that breaks the spec never looks like a well-formed wait. A whitespace-only
  // string is blank, not a carried transaction.
  if (outcome === "pending" && response.transaction.trim() === "") {
    return emptySummary({
      ...base,
      referenceGrade: "malformed",
      gradeReason: "settlement_pending_without_transaction",
      hold: true,
    });
  }
  if (requirements && nonEmpty(requirements.network) && requirements.network !== response.network) {
    return emptySummary({
      ...base,
      referenceGrade: "malformed",
      gradeReason: "network_mismatch",
      hold: true,
    });
  }

  const transaction = response.transaction;
  const ref = response.reference;

  // Rule 2: omitted reference or omitted/unlisted type grades unknown.
  if (ref === undefined) {
    // A blank transaction carries no value, so the omitted-reference reason
    // matches the section 9 no-transaction classification. This is diagnostic
    // only: the grade stays unknown and hold stays false.
    return emptySummary({
      ...base,
      referenceGrade: "unknown",
      gradeReason:
        transaction.trim() === "" ? "reference_omitted_on_empty_transaction" : "reference_omitted",
      hold: false,
    });
  }
  if (!isObject(ref)) {
    return emptySummary({ ...base, referenceGrade: "malformed", gradeReason: "reference_not_object", hold: true });
  }
  if (!hasOwn(ref, "type") || ref.type === undefined || ref.type === null) {
    return emptySummary({ ...base, referenceGrade: "unknown", gradeReason: "type_omitted", hold: false });
  }
  if (typeof ref.type !== "string") {
    return emptySummary({ ...base, referenceGrade: "unknown", gradeReason: "type_not_string", hold: false });
  }
  if (!REFERENCE_TYPES.includes(ref.type)) {
    return emptySummary({ ...base, referenceGrade: "unknown", gradeReason: "type_unlisted", hold: false });
  }
  const type = ref.type;

  // Rule 4: none is a declared absence. Valid only beside success:true, an
  // empty transaction, no value and no qualifier.
  if (type === "none") {
    if (response.success !== true) {
      return emptySummary({ ...base, referenceGrade: "malformed", gradeReason: "none_beside_failure", hold: true });
    }
    // Exact empty string only. none asserts that no transaction was
    // broadcast, and the legacy field must be "" for that shape; a
    // whitespace-only value is not stripped into "" and holds malformed.
    if (transaction !== "") {
      return emptySummary({
        ...base,
        referenceGrade: "malformed",
        gradeReason: "none_beside_nonempty_transaction",
        hold: true,
      });
    }
    if (hasOwn(ref, "value")) {
      return emptySummary({ ...base, referenceGrade: "malformed", gradeReason: "none_value_present", hold: true });
    }
    if (QUALIFIERS.some((q) => hasOwn(ref, q))) {
      return emptySummary({
        ...base,
        referenceGrade: "malformed",
        gradeReason: "none_qualifier_present",
        hold: true,
      });
    }
    return emptySummary({
      ...base,
      referenceGrade: "none_declared",
      gradeReason: "declared_absence",
      actionable: outcome === "settled",
      hold: false,
    });
  }

  // Rule 6: value is required and non-empty for every closed-set type except none.
  if (!hasOwn(ref, "value") || ref.value === undefined) {
    return emptySummary({ ...base, referenceGrade: "malformed", gradeReason: "value_missing", hold: true });
  }
  if (typeof ref.value !== "string") {
    return emptySummary({ ...base, referenceGrade: "malformed", gradeReason: "value_not_string", hold: true });
  }
  if (ref.value === "") {
    return emptySummary({ ...base, referenceGrade: "malformed", gradeReason: "value_empty", hold: true });
  }
  const value = ref.value;

  // Rule 7: required qualifier fields. Missing grades unknown; present but
  // not a non-empty string is malformed; recognized binding without a form
  // grades unknown (not malformed).
  let qualifier = null;
  if (type === "commitment") {
    qualifier = ref.scheme;
    if (!hasOwn(ref, "scheme") || qualifier === undefined) {
      return emptySummary({ ...base, referenceGrade: "unknown", gradeReason: "qualifier_missing_scheme", hold: false });
    }
    if (!nonEmpty(qualifier)) {
      return emptySummary({ ...base, referenceGrade: "malformed", gradeReason: "qualifier_not_string", hold: true });
    }
  } else if (type === "clearing_digest") {
    qualifier = ref.algorithm;
    if (!hasOwn(ref, "algorithm") || qualifier === undefined) {
      return emptySummary({ ...base, referenceGrade: "unknown", gradeReason: "qualifier_missing_algorithm", hold: false });
    }
    if (!nonEmpty(qualifier)) {
      return emptySummary({ ...base, referenceGrade: "malformed", gradeReason: "qualifier_not_string", hold: true });
    }
  } else if (type === "psp_reference") {
    qualifier = ref.issuer;
    if (!hasOwn(ref, "issuer") || qualifier === undefined) {
      return emptySummary({ ...base, referenceGrade: "unknown", gradeReason: "qualifier_missing_issuer", hold: false });
    }
    if (!nonEmpty(qualifier)) {
      return emptySummary({ ...base, referenceGrade: "malformed", gradeReason: "qualifier_not_string", hold: true });
    }
  }

  // Rule 5: tx_hash, clearing_digest and psp_reference require a non-empty
  // legacy transaction. commitment is the one type that may sit beside the
  // exact empty string; a whitespace-only value is not stripped into "".
  if (transaction === "" && type !== "commitment") {
    return emptySummary({
      ...base,
      referenceGrade: "malformed",
      gradeReason: "nonempty_type_beside_empty_transaction",
      hold: true,
    });
  }

  // Rule 6 + rule 7 seam: one canonical form per type where one exists. An
  // unrecognized binding or network grades unknown; a recognized binding or
  // network with no defined canonical form grades unknown (not malformed);
  // a known form that does not match holds as malformed. Nothing is
  // normalized to make a value fit.
  let rule = null;
  let matches = null;
  let checkable = false;
  let checkableFields = null;
  if (type === "tx_hash") {
    if (response.network.startsWith("eip155:")) {
      rule = "evm-txhash-0x64hex-lowercase";
      matches = (v) => EVM_TX_HASH_RE.test(v);
      checkable = true;
      checkableFields = { network: response.network };
    } else if (response.network.startsWith("solana:")) {
      // A well-formed CAIP-2 identifier in the solana namespace still has to
      // name a Solana cluster/genesis reference. Those references are base58
      // and contain no underscore; solana:main_net therefore defines no
      // canonical form for tx_hash and grades rule 7 unknown, not malformed.
      const solanaReference = response.network.slice("solana:".length);
      if (!BASE58_RE.test(solanaReference)) {
        return emptySummary({
          ...base,
          referenceGrade: "unknown",
          gradeReason: "recognized_network_without_canonical_form",
          hold: false,
        });
      }
      rule = "solana-signature-base58-64bytes";
      matches = (v) => isSolanaSignatureBase58(v);
      checkable = true;
      checkableFields = { network: response.network, decodedBytes: 64 };
    } else if (response.network.startsWith("hedera:")) {
      rule = "hedera-txid-mirror-dashes";
      matches = (v) => HEDERA_TX_ID_RE.test(v);
      checkable = true;
      checkableFields = {
        network: response.network,
        record: "hedera-mirror-node",
        coldCheck: "no_wallet_no_fee",
      };
    } else {
      const family = response.network.split(":")[0] + ":*";
      const recognized = recognizedNetworks.includes(response.network) || recognizedNetworks.includes(family);
      return emptySummary({
        ...base,
        referenceGrade: "unknown",
        gradeReason: recognized ? "recognized_network_without_canonical_form" : "canonical_form_undefined_for_network",
        hold: false,
      });
    }
  } else if (type === "commitment") {
    if (!hasOwn(knownSchemes, qualifier)) {
      return emptySummary({
        ...base,
        referenceGrade: "unknown",
        gradeReason: "commitment_scheme_unrecognized",
        hold: false,
      });
    }
    const schemePattern = knownSchemes[qualifier];
    if (schemePattern === null || schemePattern === "") {
      return emptySummary({
        ...base,
        referenceGrade: "unknown",
        gradeReason: "recognized_binding_without_canonical_form",
        hold: false,
      });
    }
    if (!nonEmpty(schemePattern)) {
      return emptySummary({
        ...base,
        referenceGrade: "unknown",
        gradeReason: "commitment_scheme_unrecognized",
        hold: false,
      });
    }
    rule = `commitment-scheme:${qualifier}`;
    matches = (v) => new RegExp(schemePattern).test(v);
    checkable = false;
    checkableFields = { scheme: qualifier };
  } else if (type === "clearing_digest") {
    if (qualifier !== "sha256") {
      return emptySummary({
        ...base,
        referenceGrade: "unknown",
        gradeReason: "clearing_algorithm_unrecognized",
        hold: false,
      });
    }
    rule = "sha256-digest-0x64hex-lowercase";
    matches = (v) => SHA256_DIGEST_RE.test(v);
    checkable = true;
    checkableFields = {
      algorithm: "sha256",
      bytesCovered: "clearing payment request digest (clearing binding section 4.4)",
    };
  } else if (type === "psp_reference") {
    rule = "psp-reference-issuer-defined-no-whitespace";
    matches = (v) => NO_WHITESPACE_RE.test(v);
    checkable = false;
    checkableFields = { issuer: qualifier };
  }

  if (!matches(value)) {
    const reasonByType = {
      tx_hash: "noncanonical_tx_hash",
      commitment: "noncanonical_commitment",
      clearing_digest: "noncanonical_clearing_digest",
      psp_reference: "noncanonical_psp_reference",
    };
    return emptySummary({
      ...base,
      referenceGrade: "malformed",
      gradeReason: reasonByType[type],
      canonicalRule: rule,
      checkableFields,
      hold: true,
    });
  }

  // Rule 5: when transaction is non-empty, each field is checked on its own
  // for canonical form first, then the two must be byte-equal. A disagreement
  // holds and prints both forms; never resolve toward either field.
  let disagreement = null;
  if (transaction !== "") {
    if (!matches(transaction)) {
      return emptySummary({
        ...base,
        referenceGrade: "malformed",
        gradeReason: "noncanonical_transaction",
        canonicalRule: rule,
        checkableFields,
        hold: true,
      });
    }
    if (transaction !== value) {
      disagreement = { legacy: transaction, typed: value };
      return emptySummary({
        ...base,
        referenceGrade: "malformed",
        gradeReason: "legacy_typed_disagreement",
        canonicalRule: rule,
        checkableFields,
        disagreement,
        hold: true,
      });
    }
  }

  return emptySummary({
    ...base,
    referenceGrade: "typed",
    gradeReason: "ok",
    checkable,
    canonicalRule: rule,
    checkableFields,
    actionable: outcome === "settled",
    hold: false,
  });
}

function normalizePosition(position) {
  if (!isObject(position)) return null;
  if (!nonEmpty(position.chainId)) return null;
  if (!Number.isInteger(position.blockNumber) || position.blockNumber < 0) return null;
  if (!nonEmpty(position.blockHash)) return null;
  if (!nonEmpty(position.txHash)) return null;
  let logIndex = null;
  if (position.logIndex !== undefined) {
    if (!Number.isInteger(position.logIndex) || position.logIndex < 0) return null;
    logIndex = position.logIndex;
  }
  const out = {
    chainId: position.chainId,
    blockNumber: position.blockNumber,
    blockHash: position.blockHash,
    txHash: position.txHash,
  };
  if (logIndex !== null) out.logIndex = logIndex;
  return out;
}

function observationEntry(state, reason, nextAction, fields = {}) {
  return {
    state,
    reason,
    nextAction,
    actionable: state === "VERIFIED",
    terminal: state === "REFUSED",
    licensesFreshPayment: false,
    ...fields,
  };
}

/**
 * Append one observation to an evidence record. State transitions append and
 * never overwrite. The entry carries the reference, the network and the
 * position it was read at, so a state recorded against one reference can
 * never be read against another. Only VERIFIED is actionable; no state
 * licenses a fresh payment.
 */
export function recordObservation(input) {
  const reference = isObject(input) && isObject(input.reference) ? input.reference : null;
  const network = isObject(input) && nonEmpty(input.network) ? input.network : null;
  const prior = isObject(input) && Array.isArray(input.priorObservations) ? input.priorObservations : [];
  const obs = isObject(input) && isObject(input.observation) ? input.observation : null;
  const position = obs ? normalizePosition(obs.position) : null;
  const anchorBlockHash = obs && nonEmpty(obs.anchorBlockHash) ? obs.anchorBlockHash : null;

  const base = {
    reference: reference ? JSON.parse(JSON.stringify(reference)) : null,
    network,
    position,
  };

  let entry;
  if (!reference || !network) {
    entry = observationEntry("UNKNOWN", "record_reference_or_network_missing", "retry_same_lookup_with_full_record", base);
  } else if (!obs || !nonEmpty(obs.kind)) {
    entry = observationEntry("UNKNOWN", "observation_malformed", "retry_same_lookup", base);
  } else if (obs.kind === "settlement_pending" || obs.kind === "no_receipt_yet") {
    entry = observationEntry("PENDING", obs.kind, "lookup_same_reference_later_no_retry", base);
  } else if (obs.kind === "lookup_failed" || obs.kind === "timeout" || obs.kind === "malformed_answer") {
    entry = observationEntry("UNKNOWN", obs.kind, "retry_same_lookup", base);
  } else if (obs.kind === "reverted" || obs.kind === "invalid_transaction_state") {
    entry = observationEntry("REFUSED", obs.kind, "do_not_retry_payment", base);
  } else if (
    obs.kind === "amount_mismatch" ||
    obs.kind === "payee_mismatch" ||
    obs.kind === "payer_mismatch" ||
    obs.kind === "wrong_chain" ||
    obs.kind === "invalid_request"
  ) {
    entry = observationEntry("REFUSED", obs.kind, "do_not_retry_payment", base);
  } else if (obs.kind === "receipt") {
    const receipt = isObject(obs.receipt) ? obs.receipt : null;
    const expected = isObject(obs.expected) ? obs.expected : null;
    if (!receipt) {
      entry = observationEntry("UNKNOWN", "receipt_malformed", "retry_same_lookup", base);
    } else if (!position) {
      entry = observationEntry(
        "UNKNOWN",
        "observation_position_missing",
        "retry_same_lookup_with_position",
        base,
      );
    } else if (receipt.removedLog === true) {
      entry = observationEntry("STALE", "log_removed", "re_anchor_same_reference", base);
    } else if (anchorBlockHash && position.blockHash !== anchorBlockHash) {
      entry = observationEntry("STALE", "block_hash_not_canonical", "re_anchor_same_reference", base);
    } else if (!anchorBlockHash) {
      entry = observationEntry(
        "UNKNOWN",
        "anchor_block_hash_missing",
        "retry_same_lookup_with_canonical_block_hash",
        base,
      );
    } else if (receipt.success !== true) {
      entry = observationEntry("REFUSED", "receipt_not_success", "do_not_retry_payment", base);
    } else if (!expected) {
      entry = observationEntry("UNKNOWN", "transfer_expectations_missing", "retry_same_lookup_with_expectations", base);
    } else {
      const transferOk =
        nonEmpty(expected.payer) &&
        nonEmpty(expected.payee) &&
        nonEmpty(expected.amount) &&
        receipt.payer === expected.payer &&
        receipt.payee === expected.payee &&
        receipt.amount === expected.amount;
      if (!transferOk) {
        entry = observationEntry("REFUSED", "transfer_mismatch", "do_not_retry_payment", base);
      } else {
        entry = observationEntry("VERIFIED", "receipt_anchored_transfer_matches", "act_only_on_verified", base);
      }
    }
  } else {
    entry = observationEntry("UNKNOWN", "observation_kind_unrecognized", "retry_same_lookup", base);
  }

  return {
    reference: base.reference,
    network: base.network,
    priorCount: prior.length,
    appended: true,
    observation: entry,
    observations: [...prior.map((o) => JSON.parse(JSON.stringify(o))), entry],
  };
}

export function summarizeSettle(result) {
  return {
    outcome: result.outcome,
    errorReason: result.errorReason,
    nonTerminal: result.nonTerminal,
    referenceGrade: result.referenceGrade,
    gradeReason: result.gradeReason,
    checkable: result.checkable,
    canonicalRule: result.canonicalRule,
    checkableFields: result.checkableFields,
    actionable: result.actionable,
    hold: result.hold,
    disagreement: result.disagreement,
  };
}

function summarizeObservation(record) {
  return {
    state: record.observation.state,
    nextAction: record.observation.nextAction,
    actionable: record.observation.actionable,
    terminal: record.observation.terminal,
    licensesFreshPayment: record.observation.licensesFreshPayment,
    observationsCount: record.observations.length,
    stateTrail: record.observations.map((o) => o.state),
  };
}

export function runPacket(packet) {
  const settleVectors = Array.isArray(packet?.settleVectors) ? packet.settleVectors : [];
  const observationVectors = Array.isArray(packet?.observationVectors) ? packet.observationVectors : [];
  const settleCases = [];
  let passed = 0;
  let failed = 0;
  for (const vector of settleVectors) {
    const result = gradeSettleResponse(vector.input);
    const actual = summarizeSettle(result);
    const ok = canonicalJson(actual) === canonicalJson(vector.expect);
    if (ok) passed += 1;
    else failed += 1;
    settleCases.push({ caseId: vector.id, ok, actual });
  }
  const observationCases = [];
  for (const vector of observationVectors) {
    const record = recordObservation(vector.input);
    const actual = summarizeObservation(record);
    const ok = canonicalJson(actual) === canonicalJson(vector.expect);
    if (ok) passed += 1;
    else failed += 1;
    observationCases.push({ caseId: vector.id, ok, actual });
  }
  return {
    spec: SPEC,
    packet: packet?.packetId ?? null,
    settleCases,
    observationCases,
    passed,
    failed,
  };
}

export function packetDigest(packet) {
  return sha256Hex(JSON.stringify(packet, null, 2) + "\n");
}

function main(argv) {
  const idx = argv.indexOf("--packet");
  const packetPath = idx >= 0 && argv[idx + 1] ? argv[idx + 1] : null;
  if (!packetPath) {
    process.stderr.write("usage: settlement-reference-v03.mjs --packet <path>\n");
    process.exitCode = 2;
    return;
  }
  let packet;
  try {
    packet = JSON.parse(readFileSync(packetPath, "utf8"));
  } catch (err) {
    process.stderr.write("settlement-reference-v03: cannot read packet: " + (err && err.message ? err.message : err) + "\n");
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
