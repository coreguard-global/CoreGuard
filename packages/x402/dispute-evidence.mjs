/**
 * dispute-evidence.mjs -- CG-X402-DISPUTE-EVIDENCE/1.
 *
 * Offline, fixture-local profile for the agent-payment dispute evidence
 * problems discussed in x402 #3500 (and the #3945 follow-up):
 *
 *   - a signed principal mandate is the declared authorization scope;
 *   - observed account debits are caller-supplied source records, matched on
 *     (payer, nonce), never on transaction hash alone;
 *   - the resolver computes the difference; a claimed delta is ignored;
 *   - mechanical (tier 1), state-dependent (tier 3) and attested (tier 2)
 *     facts stay separate, and tier 2 never rewrites tier 1;
 *   - each mandate debit reports three separate results: purchase_matched,
 *     payee_matched (or not_stated) and an amount grade (under / equal / over,
 *     never "under" for equal);
 *   - a missing payment or missing block blocks "respected", never un-proves
 *     a breach already shown;
 *   - both ends of a read window are checked; a late-start read is never final
 *     and copies-equal closes only the mandate-total question;
 *   - a nonce-matched debit after period end is named, not called a breach;
 *   - a source may name the account and token it read; a declared other-account
 *     or other-token source is unusable and never erases a proven breach, while
 *     an unnamed source stays in the comparison even when it reports no
 *     agent-account debits;
 *   - signing order is printed per debit: matched v2 debits print
 *     signature_precedes_payment, unmatched debits print not_shown;
 *   - two disagreeing sources are counted on their intersection;
 *   - received amounts are listed, never netted;
 *   - mandate-fixed nonces (v1) attribute a debit but do not bind signing
 *     order; signature-bound nonces (v2) bind order, not wall-clock time;
 *   - delivery, liability and recovery remain out of scope.
 *
 * Fixture-local names are used. This module does not define or replace the
 * BOUND wire schema or the x402 dispute extension.
 *
 * Boundary (standing):
 *   - offline and synthetic: no network, no wallet, no chain read, no payment;
 *   - source records and keys are caller-supplied and not independently checked;
 *   - signature verification proves a key signed the mandate bytes, not that
 *     the principal is honest or that the agent behaved;
 *   - no liability, fault, refund, delivery or recovery determination;
 *   - PASS != SAFE; VERIFIED != SAFE.
 */
import { createHash, createPublicKey, sign, verify } from "node:crypto";

import { jcs } from "./delivery-recovery.mjs";

export const DE_SPEC = "CG-X402-DISPUTE-EVIDENCE/1";
export const DE_PROFILE = "x402-dispute-evidence";
export const DE_SIGN_DOMAIN = "CG-X402-DISPUTE-EVIDENCE/1:MANDATE";
export const DE_NONCE_DOMAIN = "CG-X402-DISPUTE-EVIDENCE/1:NONCE";
export const DE_BOUNDARY =
  "Offline agent-payment dispute scope evidence only: no network, no wallet, no chain read, no payment and no resolver callbacks. " +
  "Declared mandate, observed source records and computed difference stay separate; delivery, liability, refunds and recovery are out of scope. " +
  "PASS != SAFE; VERIFIED != SAFE.";

export const DE_STATUSES = Object.freeze([
  "difference_confirmed",
  "no_difference_found",
  "could_not_be_checked",
]);

export const DE_NONCE_SCHEMES = Object.freeze([
  "mandate_bound_v1",
  "signature_bound_v2",
]);

export const DE_DIFFERENCE_REASONS = Object.freeze([
  "budget_exceeded",
  "payee_mismatch",
  "per_payment_cap_exceeded",
  "purchase_price_exceeded",
]);

export const DE_AMOUNT_GRADES = Object.freeze([
  "under_price",
  "equal_price",
  "over_price",
  "under_per_action_cap",
  "equal_per_action_cap",
  "over_per_action_cap",
  "not_stated",
  "not_checked",
  "not_applicable",
]);

const AMOUNT_RE = /^(?:0|[1-9]\d*)$/;
const NON_EMPTY_RE = /^\S(?:[\s\S]*\S)?$/;

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === "string" && value.length > 0 && NON_EMPTY_RE.test(value);
}

function isAmountString(value) {
  return typeof value === "string" && AMOUNT_RE.test(value);
}

function isBlockNumber(value) {
  return Number.isInteger(value) && value >= 0;
}

function uniqueSorted(values) {
  return [...new Set(values)].sort();
}

function sha256Hex(value) {
  return createHash("sha256").update(value).digest("hex");
}

function normalizeAddress(value) {
  return typeof value === "string" ? value.toLowerCase() : value;
}

function big(value) {
  return BigInt(value);
}

function gradeAmount(amount, reference, under, equal, over) {
  const a = big(amount);
  const r = big(reference);
  if (a < r) return under;
  if (a === r) return equal;
  return over;
}

/** SHA-256 hex over the JCS mandate body, excluding `signature`. */
export function mandateContentDigest(mandate) {
  if (!isObject(mandate)) throw new TypeError("mandateContentDigest: mandate is required");
  const { signature, ...body } = mandate;
  void signature;
  return sha256Hex(Buffer.from(jcs(body), "utf8"));
}

/** SHA-256 hex over the decoded mandate signature bytes. */
export function mandateSignatureDigest(mandate) {
  if (!isObject(mandate) || !isNonEmptyString(mandate.signature)) {
    throw new TypeError("mandateSignatureDigest: signed mandate is required");
  }
  const bytes = Buffer.from(mandate.signature, "base64");
  if (bytes.toString("base64") !== mandate.signature) {
    throw new TypeError("mandateSignatureDigest: signature is not canonical base64");
  }
  return sha256Hex(bytes);
}

/** Verify an Ed25519 mandate signature over domain-separated JCS bytes. */
export function verifyDisputeMandateSignature(mandate) {
  if (!isObject(mandate) || !isNonEmptyString(mandate.signature)) {
    return { result: "NOT_RUN", detail: "mandate is unsigned" };
  }
  const key = mandate.principal?.key;
  try {
    if (!isObject(key) || key.kty !== "OKP" || key.crv !== "Ed25519" || !isNonEmptyString(key.x)) {
      return { result: "FAIL", detail: "principal.key is not an Ed25519 OKP JWK" };
    }
    const publicKey = createPublicKey({
      key: { kty: "OKP", crv: "Ed25519", x: key.x },
      format: "jwk",
    });
    const { signature, ...body } = mandate;
    const payload = Buffer.from(`${DE_SIGN_DOMAIN}\n${jcs(body)}`, "utf8");
    const signatureBytes = Buffer.from(signature, "base64");
    if (signatureBytes.toString("base64") !== signature) {
      return { result: "FAIL", detail: "mandate signature is not canonical base64" };
    }
    const ok = verify(null, payload, publicKey, signatureBytes);
    return ok
      ? { result: "VALID", detail: "Ed25519 mandate signature matches the signed body" }
      : { result: "FAIL", detail: "Ed25519 mandate signature does not match the signed body" };
  } catch (error) {
    return { result: "FAIL", detail: `mandate signature verification failed: ${error.message}` };
  }
}

/** Sign a synthetic mandate body for fixtures. */
export function signDisputeMandate({ mandate, privateKey } = {}) {
  if (!isObject(mandate)) throw new TypeError("signDisputeMandate: mandate is required");
  if (mandate.signature !== undefined) throw new TypeError("signDisputeMandate: mandate is already signed");
  const payload = Buffer.from(`${DE_SIGN_DOMAIN}\n${jcs(mandate)}`, "utf8");
  return Object.freeze({ ...mandate, signature: sign(null, payload, privateKey).toString("base64") });
}

/**
 * Deterministic fixture-local nonce for one purchase copy.
 *
 * v1 hashes the unsigned mandate content digest plus payer, network, token and
 * purchase reference. It attributes a debit to the mandate but does not prove
 * signing order.
 *
 * v2 also hashes the principal signature digest, so the nonce is unknowable
 * until the mandate is signed. It binds signature-before-payment order, not
 * wall-clock signing time.
 */
export function expectedNonceFor({
  scheme,
  contentDigest,
  signatureDigest = null,
  payer,
  network,
  token,
  purchaseId,
  copyIndex = 0,
} = {}) {
  if (scheme !== "mandate_bound_v1" && scheme !== "signature_bound_v2") {
    throw new TypeError("expectedNonceFor: unknown nonce scheme");
  }
  if (!isNonEmptyString(contentDigest)) throw new TypeError("expectedNonceFor: contentDigest is required");
  if (scheme === "signature_bound_v2" && !isNonEmptyString(signatureDigest)) {
    throw new TypeError("expectedNonceFor: signatureDigest is required for signature_bound_v2");
  }
  const material = {
    domain: DE_NONCE_DOMAIN,
    scheme,
    mandateDigest: contentDigest,
    payer: normalizeAddress(payer),
    network,
    token,
    purchaseId,
    copyIndex,
  };
  if (scheme === "signature_bound_v2") material.signatureDigest = signatureDigest;
  return `0x${sha256Hex(Buffer.from(jcs(material), "utf8"))}`;
}

function normalizeDebit(raw, sourceId, index) {
  if (!isObject(raw)) return { ok: false, reason: "not_an_object" };
  if (!isNonEmptyString(raw.transactionId)) return { ok: false, reason: "transactionId_missing" };
  if (!isNonEmptyString(raw.payer)) return { ok: false, reason: "payer_missing" };
  if (!isNonEmptyString(raw.nonce)) return { ok: false, reason: "nonce_missing" };
  if (!isNonEmptyString(raw.token)) return { ok: false, reason: "token_missing" };
  if (!isAmountString(raw.amount)) return { ok: false, reason: "amount_not_integer_string" };
  if (!isNonEmptyString(raw.payee)) return { ok: false, reason: "payee_missing" };
  if (!isBlockNumber(raw.block)) return { ok: false, reason: "block_missing" };
  const payer = normalizeAddress(raw.payer);
  const nonce = raw.nonce.toLowerCase();
  const payee = normalizeAddress(raw.payee);
  return {
    ok: true,
    debit: {
      key: `${payer}|${nonce}`,
      transactionId: raw.transactionId,
      payer,
      nonce,
      token: raw.token,
      amount: raw.amount,
      payee,
      block: raw.block,
      sourceId,
      index,
    },
  };
}

function debitFieldsEqual(a, b) {
  return a.transactionId === b.transactionId
    && a.payer === b.payer
    && a.nonce === b.nonce
    && a.token === b.token
    && a.amount === b.amount
    && a.payee === b.payee
    && a.block === b.block;
}

function normaliseSources(input, mandate, codes) {
  const rawSources = Array.isArray(input?.sources) ? input.sources : [];
  if (rawSources.length === 0) {
    codes.push("NO_OBSERVATION_SOURCES");
    return { sources: [], ignored: [], malformed: [] };
  }
  const agentAccount = normalizeAddress(mandate?.agentAccount);
  const token = mandate?.token;
  const sources = [];
  const ignored = [];
  const malformed = [];
  const seenIds = new Set();
  for (let s = 0; s < rawSources.length; s += 1) {
    const raw = rawSources[s];
    if (!isObject(raw)) {
      malformed.push({ sourceIndex: s, reason: "source_not_object" });
      continue;
    }
    const sourceId = isNonEmptyString(raw.sourceId) ? raw.sourceId : `source-${s}`;
    if (seenIds.has(sourceId)) {
      codes.push("DUPLICATE_SOURCE_ID");
    }
    seenIds.add(sourceId);
    // A source may name the account and token it read. A declared mismatch
    // makes it a statement about another account/token and sets it aside.
    // When it names none, its debits stay in the comparison: an empty or
    // foreign-only list then contradicts a source that reports account debits.
    const declaredAccount = isNonEmptyString(raw.account) ? normalizeAddress(raw.account) : null;
    const declaredToken = isNonEmptyString(raw.token) ? raw.token : null;
    const declaredOtherAccount = declaredAccount !== null && Boolean(agentAccount) && declaredAccount !== agentAccount;
    const declaredOtherToken = declaredToken !== null && Boolean(token) && declaredToken !== token;
    const cov = isObject(raw.coverage) ? raw.coverage : {};
    const coverage = {
      fromBlock: isBlockNumber(cov.fromBlock) ? cov.fromBlock : null,
      throughBlock: isBlockNumber(cov.throughBlock) ? cov.throughBlock : null,
      finalized: cov.finalized === true,
      missingBlocks: Array.isArray(cov.missingBlocks)
        ? uniqueSorted(cov.missingBlocks.filter(isBlockNumber))
        : [],
    };
    const map = new Map();
    const conflictedKeys = new Set();
    const rawDebits = Array.isArray(raw.debits) ? raw.debits : [];
    let malformedCount = 0;
    let ignoredCount = 0;
    rawDebits.forEach((rawDebit, index) => {
      const parsed = normalizeDebit(rawDebit, sourceId, index);
      if (!parsed.ok) {
        malformedCount += 1;
        malformed.push({ sourceId, index, reason: parsed.reason });
        return;
      }
      const debit = parsed.debit;
      if (agentAccount && debit.payer !== agentAccount) {
        ignoredCount += 1;
        ignored.push({ sourceId, transactionId: debit.transactionId, reason: "foreign_payer" });
        return;
      }
      if (token && debit.token !== token) {
        ignoredCount += 1;
        ignored.push({ sourceId, transactionId: debit.transactionId, reason: "other_token" });
        return;
      }
      if (map.has(debit.key)) {
        if (!debitFieldsEqual(map.get(debit.key), debit)) {
          conflictedKeys.add(debit.key);
          codes.push("DUPLICATE_CONFLICTING_DEBIT");
        }
        return;
      }
      map.set(debit.key, debit);
    });
    // Unnamed sources stay in the comparison even when only foreign debits
    // are reported: for the mandate's account/token they are an empty
    // statement, which contradicts a source that reports account debits.
    // Only a declared other-account/other-token mismatch or an all-malformed
    // list is unusable.
    let usable;
    let unusableReason = null;
    if (declaredOtherAccount) {
      usable = false;
      unusableReason = "declared_other_account";
    } else if (declaredOtherToken) {
      usable = false;
      unusableReason = "declared_other_token";
    } else if (rawDebits.length === 0 || map.size > 0) {
      usable = true;
    } else if (ignoredCount > 0 && malformedCount === 0) {
      usable = true;
    } else {
      usable = false;
      unusableReason = "all_debits_malformed";
    }
    const notForAccount = declaredOtherAccount || declaredOtherToken || ignoredCount > 0;
    sources.push({
      sourceId,
      coverage,
      map,
      conflictedKeys,
      receivedRaw: Array.isArray(raw.received) ? raw.received : [],
      usable,
      unusableReason,
      ignoredCount,
      malformedCount,
      declaredAccount,
      declaredToken,
      notForAccount,
    });
  }
  if (malformed.length > 0) codes.push("DEBIT_MALFORMED");
  if (ignored.length > 0) codes.push("IGNORED_OUT_OF_ACCOUNT_DEBITS");
  return { sources, ignored, malformed };
}

function compareSources(sources, codes) {
  if (sources.length === 0) return { agreed: [], disputed: [], disagreement: false };
  const keys = new Set();
  for (const source of sources) {
    for (const key of source.map.keys()) keys.add(key);
  }
  const agreed = [];
  const disputed = [];
  for (const key of [...keys].sort()) {
    const present = [];
    const missing = [];
    let first = null;
    let fieldsDiffer = false;
    let conflicted = false;
    for (const source of sources) {
      const record = source.map.get(key);
      if (source.conflictedKeys.has(key)) conflicted = true;
      if (!record) {
        missing.push(source.sourceId);
        continue;
      }
      present.push(source.sourceId);
      if (first === null) first = record;
      else if (!debitFieldsEqual(first, record)) fieldsDiffer = true;
    }
    if (present.length === sources.length && !fieldsDiffer && !conflicted) {
      agreed.push(first);
    } else {
      disputed.push({
        key,
        transactionId: first?.transactionId ?? null,
        presentIn: present,
        missingIn: missing,
        reason: conflicted
          ? "duplicate_conflicting_entry"
          : fieldsDiffer
            ? "fields_differ_between_sources"
            : "missing_from_source",
      });
    }
  }
  const disagreement = disputed.length > 0;
  if (disagreement) codes.push("THE_NODES_DISAGREE");
  return { agreed, disputed, disagreement };
}

function submittedKeyMatcher(input) {
  const submitted = Array.isArray(input?.submittedPayments) ? input.submittedPayments : null;
  if (submitted === null) return { provided: false, matches: null };
  const txIds = new Set();
  const nonces = new Set();
  for (const entry of submitted) {
    if (typeof entry === "string") {
      const value = entry.toLowerCase();
      txIds.add(value);
      nonces.add(value);
    } else if (isObject(entry)) {
      if (isNonEmptyString(entry.transactionId)) txIds.add(entry.transactionId.toLowerCase());
      if (isNonEmptyString(entry.nonce)) nonces.add(entry.nonce.toLowerCase());
    }
  }
  return {
    provided: true,
    matches: (debit) => txIds.has(debit.transactionId.toLowerCase()) || nonces.has(debit.nonce.toLowerCase()),
  };
}

function allowedPayeesFor(mandate, purchase) {
  if (isNonEmptyString(purchase?.payee)) return { values: [normalizeAddress(purchase.payee)], source: "purchase_payee" };
  const allowed = Array.isArray(mandate?.constraints?.allowedDestinations)
    ? mandate.constraints.allowedDestinations.filter(isNonEmptyString).map(normalizeAddress)
    : [];
  if (allowed.length > 0) return { values: allowed, source: "allowed_destinations" };
  return { values: null, source: "not_stated" };
}

/**
 * Evaluate one dispute fixture case. Mandate, sources, claimed delta and
 * guard decision are separate inputs. Returns a deterministic plain object.
 */
export function evaluateDisputeEvidence(input = {}) {
  const caseId = input?.caseId ?? null;
  const codes = [];
  const mandateIn = isObject(input?.mandate) ? input.mandate : null;
  const mandate = mandateIn ?? {};
  const signature = mandateIn ? verifyDisputeMandateSignature(mandate) : { result: "NOT_RUN", detail: "mandate is missing" };
  if (!mandateIn) codes.push("MANDATE_MISSING");
  else {
    if (mandate.kind !== "mandate") codes.push("MANDATE_KIND_INVALID");
    if (mandate.spec !== DE_SPEC) codes.push("MANDATE_SPEC_INVALID");
    if (!isNonEmptyString(mandate.mandateId)) codes.push("MANDATE_ID_MISSING");
    if (!isObject(mandate.principal) || !isNonEmptyString(mandate.principal.id)) codes.push("PRINCIPAL_MISSING");
    if (!isNonEmptyString(mandate.agentAccount)) codes.push("AGENT_ACCOUNT_MISSING");
    if (!isNonEmptyString(mandate.network)) codes.push("NETWORK_MISSING");
    if (!isNonEmptyString(mandate.token)) codes.push("TOKEN_MISSING");
    if (!isObject(mandate.period) || !isBlockNumber(mandate.period.fromBlock) || !isBlockNumber(mandate.period.toBlock)
      || mandate.period.toBlock < mandate.period.fromBlock) {
      codes.push("PERIOD_INVALID");
    }
    if (signature.result !== "VALID") codes.push("MANDATE_SIGNATURE_INVALID");
  }

  let contentDigest = null;
  let signatureDigest = null;
  try { contentDigest = mandateContentDigest(mandate); } catch { /* malformed mandate */ }
  try { signatureDigest = mandateSignatureDigest(mandate); } catch { /* unsigned */ }

  const scheme = mandate.nonceScheme;
  const schemeValid = DE_NONCE_SCHEMES.includes(scheme);
  if (mandateIn && !schemeValid) codes.push("NONCE_SCHEME_UNKNOWN");
  if (schemeValid && signatureDigest === null && scheme === "signature_bound_v2") {
    codes.push("SIGNATURE_DIGEST_UNAVAILABLE");
  }

  const resolverContext = isObject(input?.resolverContext) ? input.resolverContext : {};
  const mandateUnit = isNonEmptyString(mandate.budget?.unit) ? mandate.budget.unit : null;
  const resolverUnit = isNonEmptyString(resolverContext.budgetUnit) ? resolverContext.budgetUnit : null;
  const budgetUnit = mandateUnit ?? resolverUnit;
  const budgetUnitConflict = mandateUnit !== null && resolverUnit !== null && mandateUnit !== resolverUnit;
  if (budgetUnit === null) codes.push("BUDGET_UNIT_AMBIGUOUS");
  if (budgetUnitConflict) codes.push("BUDGET_UNIT_CONFLICT");
  const amountComparable = budgetUnit !== null && !budgetUnitConflict;

  const purchases = Array.isArray(mandate.constraints?.purchases) ? mandate.constraints.purchases : [];
  const expectedMap = new Map();
  let purchasesValid = purchases.length > 0;
  if (mandateIn && purchases.length === 0) codes.push("NO_PURCHASE_REFERENCES");
  const canDeriveNonces = Boolean(mandateIn && signature.result === "VALID" && schemeValid
    && contentDigest && (scheme === "mandate_bound_v1" || signatureDigest !== null));
  if (purchases.length > 0 && canDeriveNonces) {
    const seenPurchaseIds = new Set();
    for (const rawPurchase of purchases) {
      if (!isObject(rawPurchase) || !isNonEmptyString(rawPurchase.purchaseId)) {
        purchasesValid = false;
        codes.push("PURCHASE_REFERENCE_INVALID");
        continue;
      }
      if (seenPurchaseIds.has(rawPurchase.purchaseId)) {
        purchasesValid = false;
        codes.push("PURCHASE_ID_DUPLICATE");
        continue;
      }
      seenPurchaseIds.add(rawPurchase.purchaseId);
      const copies = rawPurchase.copies === undefined ? 1 : rawPurchase.copies;
      if (!Number.isInteger(copies) || copies < 1 || copies > 64) {
        purchasesValid = false;
        codes.push("PURCHASE_COPIES_INVALID");
        continue;
      }
      if (rawPurchase.price !== undefined && !isAmountString(rawPurchase.price)) {
        purchasesValid = false;
        codes.push("PURCHASE_PRICE_INVALID");
        continue;
      }
      for (let copyIndex = 0; copyIndex < copies; copyIndex += 1) {
        let nonce = null;
        try {
          nonce = expectedNonceFor({
            scheme,
            contentDigest,
            signatureDigest,
            payer: mandate.agentAccount,
            network: mandate.network,
            token: mandate.token,
            purchaseId: rawPurchase.purchaseId,
            copyIndex,
          });
        } catch {
          nonce = null;
        }
        if (nonce === null) {
          purchasesValid = false;
          codes.push("NONCE_DERIVATION_FAILED");
          continue;
        }
        if (expectedMap.has(nonce)) {
          purchasesValid = false;
          codes.push("NONCE_COLLISION_IN_FIXTURE");
          continue;
        }
        expectedMap.set(nonce, {
          purchaseId: rawPurchase.purchaseId,
          copyIndex,
          copies,
          price: rawPurchase.price ?? null,
          payee: isNonEmptyString(rawPurchase.payee) ? normalizeAddress(rawPurchase.payee) : null,
        });
      }
    }
  }

  const sourceInfo = normaliseSources(input, mandate, codes);
  const usableSources = sourceInfo.sources.filter((source) => source.usable);
  const unusableSources = sourceInfo.sources.filter((source) => !source.usable);
  if (unusableSources.some((source) => source.notForAccount)) codes.push("SOURCE_NOT_FOR_ACCOUNT");
  if (sourceInfo.sources.length > 0 && usableSources.length === 0) codes.push("NO_USABLE_OBSERVATION_SOURCES");
  const { agreed: agreedDebits, disputed: disputedDebits, disagreement } = compareSources(usableSources, codes);
  const matcher = submittedKeyMatcher(input);
  const shownKeys = new Set(
    matcher.provided ? agreedDebits.filter(matcher.matches).map((d) => d.key) : agreedDebits.map((d) => d.key),
  );
  const shownDebits = agreedDebits.filter((d) => shownKeys.has(d.key));

  const missingAttributed = matcher.provided
    ? agreedDebits.filter((d) => !shownKeys.has(d.key) && expectedMap.has(d.nonce))
    : [];
  let paymentsNotShown = missingAttributed.length > 0;

  const period = isObject(mandate.period) ? mandate.period : {};
  const coverageRows = [];
  const missingBlockCodes = [];
  let coversPeriod = usableSources.length > 0;
  let final = usableSources.length > 0;
  if (sourceInfo.sources.length > 0) {
    for (const source of sourceInfo.sources) {
      const cov = source.coverage;
      const coversStart = isBlockNumber(period.fromBlock) && isBlockNumber(cov.fromBlock)
        && cov.fromBlock <= period.fromBlock;
      const coversEnd = isBlockNumber(period.toBlock) && isBlockNumber(cov.throughBlock)
        && cov.throughBlock >= period.toBlock;
      const covers = coversStart && coversEnd;
      if (source.usable && !covers) coversPeriod = false;
      const relevantMissing = cov.missingBlocks.filter((b) => isBlockNumber(period.fromBlock)
        && isBlockNumber(period.toBlock) && b >= period.fromBlock && b <= period.toBlock);
      if (source.usable && relevantMissing.length > 0) {
        missingBlockCodes.push("MISSING_BLOCK_MAY_HOLD_PAYMENT");
      }
      const sourceFinal = source.usable && covers
        && isBlockNumber(period.toBlock)
        && cov.throughBlock > period.toBlock
        && cov.finalized === true
        && relevantMissing.length === 0;
      if (source.usable && !sourceFinal) final = false;
      coverageRows.push({
        sourceId: source.sourceId,
        fromBlock: cov.fromBlock,
        throughBlock: cov.throughBlock,
        finalized: cov.finalized,
        usable: source.usable,
        usable_reason: source.unusableReason,
        declared_account: source.declaredAccount,
        declared_token: source.declaredToken,
        covers_period_start: coversStart,
        covers_period_end: coversEnd,
        covers_period: covers,
        final: sourceFinal,
        missing_blocks_in_period: relevantMissing,
        debit_count: source.map.size,
      });
      if (cov.missingBlocks.length > relevantMissing.length) {
        coverageRows[coverageRows.length - 1].missing_blocks_outside_period =
          cov.missingBlocks.filter((b) => !relevantMissing.includes(b));
      }
    }
  }
  if (!coversPeriod && usableSources.length > 0) paymentsNotShown = true;
  if (paymentsNotShown) codes.push("PAYMENTS_NOT_SHOWN");
  for (const code of missingBlockCodes) codes.push(code);
  const readNotFinal = coversPeriod && !final && missingBlockCodes.length === 0;
  if (readNotFinal) codes.push("READ_NOT_FINAL");

  const maxTotal = isAmountString(mandate.budget?.maxTotal) ? mandate.budget.maxTotal : null;
  const maxPerAction = isAmountString(mandate.budget?.maxPerAction) ? mandate.budget.maxPerAction : null;
  if (mandateIn && maxTotal === null && maxPerAction === null) codes.push("MANDATE_CAPS_NOT_STATED");

  const differenceEntries = [];
  const perDebit = [];
  const unattributed = [];
  const paidCopyNonces = new Set();
  const paymentsAfterPeriod = [];
  let attributedShownTotal = 0n;
  let afterPeriodShownTotal = 0n;
  const periodToBlock = isBlockNumber(period.toBlock) ? period.toBlock : null;

  for (const debit of [...agreedDebits].sort((a, b) => (a.block - b.block)
    || a.transactionId.localeCompare(b.transactionId)
    || a.nonce.localeCompare(b.nonce))) {
    const shown = shownKeys.has(debit.key);
    const match = expectedMap.get(debit.nonce) ?? null;
    if (!match) {
      unattributed.push({
        transactionId: debit.transactionId,
        nonce: debit.nonce,
        payer: debit.payer,
        payee: debit.payee,
        amount: debit.amount,
        block: debit.block,
        status: "open_not_attributed",
      });
      perDebit.push({
        transactionId: debit.transactionId,
        nonce: debit.nonce,
        payer: debit.payer,
        payee: debit.payee,
        token: debit.token,
        amount: debit.amount,
        block: debit.block,
        shown,
        after_period_end: periodToBlock !== null && debit.block > periodToBlock,
        attribution: {
          purchase_matched: false,
          purchaseId: null,
          copyIndex: null,
          nonce_scheme: schemeValid ? scheme : null,
          reason: "nonce_not_in_mandate_purchases",
        },
        signing_order: scheme === "signature_bound_v2" ? "not_shown" : "not_bound",
        results: {
          purchase_matched: false,
          payee_matched: "not_applicable",
          amount_grade: "not_applicable",
          amount_compared_to: "none",
        },
        within_debit_constraints: null,
      });
      continue;
    }

    paidCopyNonces.add(debit.nonce);
    const afterPeriodEnd = periodToBlock !== null && debit.block > periodToBlock;
    if (afterPeriodEnd) {
      paymentsAfterPeriod.push({
        transactionId: debit.transactionId,
        nonce: debit.nonce,
        amount: debit.amount,
        block: debit.block,
        shown,
        period_to_block: periodToBlock,
      });
    }

    const payeeRule = allowedPayeesFor(mandate, match);
    let payeeMatched;
    if (payeeRule.values === null) payeeMatched = "not_stated";
    else payeeMatched = payeeRule.values.includes(debit.payee) ? "matched" : "mismatch";

    let amountGrade = "not_stated";
    let amountComparedTo = "none";
    let amountAuthorized = null;
    if (match.price !== null) {
      amountComparedTo = "purchase_price";
      amountAuthorized = match.price;
      if (!amountComparable) amountGrade = "not_checked";
      else amountGrade = gradeAmount(debit.amount, match.price, "under_price", "equal_price", "over_price");
    } else if (maxPerAction !== null) {
      amountComparedTo = "per_action_cap";
      amountAuthorized = maxPerAction;
      if (!amountComparable) amountGrade = "not_checked";
      else amountGrade = gradeAmount(debit.amount, maxPerAction, "under_per_action_cap", "equal_per_action_cap", "over_per_action_cap");
    }

    const violations = [];
    if (payeeMatched === "mismatch") {
      violations.push({
        reason: "payee_mismatch",
        field: "payee",
        authorized: match.payee ?? payeeRule.values,
        actual: debit.payee,
        transactionId: debit.transactionId,
        nonce: debit.nonce,
        purchaseId: match.purchaseId,
      });
    }
    if (amountGrade === "over_price") {
      violations.push({
        reason: "purchase_price_exceeded",
        field: "amount",
        authorized: match.price,
        actual: debit.amount,
        transactionId: debit.transactionId,
        nonce: debit.nonce,
        purchaseId: match.purchaseId,
      });
    }
    if (amountGrade === "over_per_action_cap") {
      violations.push({
        reason: "per_payment_cap_exceeded",
        field: "amount",
        authorized: maxPerAction,
        actual: debit.amount,
        transactionId: debit.transactionId,
        nonce: debit.nonce,
        purchaseId: match.purchaseId,
      });
    }
    if (shown && violations.length > 0) differenceEntries.push(...violations);
    if (shown && !afterPeriodEnd) attributedShownTotal += big(debit.amount);
    if (shown && afterPeriodEnd) afterPeriodShownTotal += big(debit.amount);
    let withinDebit = null;
    if (violations.length > 0) withinDebit = false;
    else if (amountGrade === "not_checked") withinDebit = null;
    else withinDebit = true;

    perDebit.push({
      transactionId: debit.transactionId,
      nonce: debit.nonce,
      payer: debit.payer,
      payee: debit.payee,
      token: debit.token,
      amount: debit.amount,
      block: debit.block,
      shown,
      after_period_end: afterPeriodEnd,
      attribution: {
        purchase_matched: true,
        purchaseId: match.purchaseId,
        copyIndex: match.copyIndex,
        nonce_scheme: schemeValid ? scheme : null,
        reason: "nonce_recomputed_from_mandate",
      },
      signing_order: scheme === "signature_bound_v2" ? "signature_precedes_payment" : "not_bound",
      results: {
        purchase_matched: true,
        payee_matched: payeeMatched,
        payee_rule_source: payeeRule.source,
        amount_grade: amountGrade,
        amount_compared_to: amountComparedTo,
        amount_authorized: amountAuthorized,
      },
      within_debit_constraints: withinDebit,
    });
  }

  if (unattributed.length > 0) codes.push("NON_MANDATE_DEBITS_OPEN");
  if (paymentsAfterPeriod.length > 0) codes.push("PAYMENT_AFTER_PERIOD_END");
  const copiesEqual = expectedMap.size > 0 && paidCopyNonces.size === expectedMap.size;

  let withinTotal = null;
  const totalsCheckable = maxTotal !== null && amountComparable && signature.result === "VALID" && schemeValid;
  if (totalsCheckable) {
    const total = attributedShownTotal.toString();
    withinTotal = attributedShownTotal <= big(maxTotal);
    if (!withinTotal) {
      differenceEntries.push({
        reason: "budget_exceeded",
        field: "budget.maxTotal",
        authorized: maxTotal,
        actual: total,
        unit: budgetUnit,
        transactionId: null,
        nonce: null,
        purchaseId: null,
      });
    }
  }

  const receivedMap = new Map();
  for (const source of sourceInfo.sources) {
    const raw = source.receivedRaw;
    for (const credit of raw) {
      if (!isObject(credit) || !isNonEmptyString(credit.transactionId) || !isAmountString(credit.amount)) continue;
      const id = credit.transactionId;
      if (!receivedMap.has(id)) {
        receivedMap.set(id, {
          transactionId: id,
          amount: credit.amount,
          from: isNonEmptyString(credit.from) ? normalizeAddress(credit.from) : null,
        });
      }
    }
  }
  const received = [...receivedMap.values()].sort((a, b) => a.transactionId.localeCompare(b.transactionId));
  let receivedTotal = null;
  if (received.length > 0) {
    receivedTotal = received.reduce((sum, entry) => sum + big(entry.amount), 0n).toString();
    codes.push("RECEIVED_AMOUNTS_NOT_NETTED");
  }

  const guardIn = isObject(input?.guardDecision) ? input.guardDecision : null;
  const guardAllowed = guardIn?.allowed === true;
  if (guardAllowed && differenceEntries.some((e) => e.reason === "budget_exceeded")) {
    codes.push("GUARD_ALLOWED_NOT_WITHIN_TOTAL");
  }

  const trustedAttestors = Array.isArray(resolverContext.trustedAttestors)
    ? resolverContext.trustedAttestors.filter(isNonEmptyString)
    : [];
  const attestedClaims = (Array.isArray(input?.attestedClaims) ? input.attestedClaims : []).map((claim) => {
    const source = isNonEmptyString(claim?.source) ? claim.source : null;
    const win = isObject(claim?.observationWindow) ? claim.observationWindow : null;
    const windowCovers = Boolean(win)
      && isBlockNumber(win.startBlock)
      && isBlockNumber(win.endBlock)
      && isBlockNumber(period.fromBlock)
      && isBlockNumber(period.toBlock)
      && win.startBlock <= period.fromBlock
      && win.endBlock >= period.toBlock;
    const asOfBlock = isBlockNumber(claim?.asOfBlock) ? claim.asOfBlock : null;
    const asOfOk = asOfBlock !== null && asOfBlock >= period.toBlock;
    let status;
    if (source === null || !trustedAttestors.includes(source)) status = "not_admitted_attestor_untrusted";
    else if (!windowCovers) status = "could_not_be_checked_insufficient_window";
    else if (!asOfOk) status = "could_not_be_checked_stale_as_of";
    else status = "admitted";
    return {
      reason: isNonEmptyString(claim?.reason) ? claim.reason : null,
      source,
      type: isNonEmptyString(claim?.type) ? claim.type : null,
      tier: "attested",
      status,
      admitted: status === "admitted",
      observation_window: win ? { startBlock: win.startBlock ?? null, endBlock: win.endBlock ?? null } : null,
      as_of_block: asOfBlock,
      artifact_hash: isNonEmptyString(claim?.artifact?.hash) ? claim.artifact.hash : null,
    };
  });
  if (attestedClaims.length > 0) codes.push("ATTESTED_CLAIMS_SEPARATE_FROM_MECHANICAL");

  const claimedDelta = isObject(input?.claimedDelta) ? input.claimedDelta : null;
  const sortedDifference = [...differenceEntries].sort((a, b) => `${a.reason}|${a.field}|${a.transactionId ?? ""}`
    .localeCompare(`${b.reason}|${b.field}|${b.transactionId ?? ""}`));
  let claimedDeltaMatches = null;
  if (claimedDelta) {
    const claimedEntries = Array.isArray(claimedDelta.entries) ? claimedDelta.entries : [];
    const claimedSorted = [...claimedEntries].sort((a, b) => `${a?.reason}|${a?.field}|${a?.transactionId ?? ""}`
      .localeCompare(`${b?.reason}|${b?.field}|${b?.transactionId ?? ""}`));
    claimedDeltaMatches = JSON.stringify(claimedSorted) === JSON.stringify(sortedDifference);
  }

  const dedupCodes = uniqueSorted(codes);
  const differenceReasons = uniqueSorted(sortedDifference.map((e) => e.reason));
  const allCodes = uniqueSorted([...dedupCodes, ...differenceReasons]);
  const limitationCodes = dedupCodes.filter((code) => [
    "PAYMENTS_NOT_SHOWN",
    "THE_NODES_DISAGREE",
    "MISSING_BLOCK_MAY_HOLD_PAYMENT",
    "NON_MANDATE_DEBITS_OPEN",
    "PAYMENT_AFTER_PERIOD_END",
    "SOURCE_NOT_FOR_ACCOUNT",
    "READ_NOT_FINAL",
    "BUDGET_UNIT_AMBIGUOUS",
    "BUDGET_UNIT_CONFLICT",
    "RECEIVED_AMOUNTS_NOT_NETTED",
    "GUARD_ALLOWED_NOT_WITHIN_TOTAL",
  ].includes(code));
  const blockingCodes = dedupCodes.filter((code) => ![
    "PAYMENTS_NOT_SHOWN",
    "THE_NODES_DISAGREE",
    "MISSING_BLOCK_MAY_HOLD_PAYMENT",
    "NON_MANDATE_DEBITS_OPEN",
    "READ_NOT_FINAL",
    "RECEIVED_AMOUNTS_NOT_NETTED",
    "GUARD_ALLOWED_NOT_WITHIN_TOTAL",
    "ATTESTED_CLAIMS_SEPARATE_FROM_MECHANICAL",
    "IGNORED_OUT_OF_ACCOUNT_DEBITS",
    "MANDATE_CAPS_NOT_STATED",
    ...DE_DIFFERENCE_REASONS,
    "DUPLICATE_CONFLICTING_DEBIT",
  ].includes(code));
  let status;
  if (sortedDifference.length > 0) status = "difference_confirmed";
  else if (blockingCodes.length > 0 || limitationCodes.some((c) => c !== "READ_NOT_FINAL"
    && c !== "RECEIVED_AMOUNTS_NOT_NETTED")) status = "could_not_be_checked";
  else status = "no_difference_found";

  const matchedDebitCount = perDebit.filter((debit) => debit.attribution.purchase_matched).length;
  const unmatchedDebitCount = perDebit.length - matchedDebitCount;
  const signingOrder = scheme === "signature_bound_v2"
    ? (matchedDebitCount > 0 ? "signature_precedes_payment" : "not_shown")
    : "not_bound";
  const signing = {
    nonce_scheme: schemeValid ? scheme : null,
    purchase_reference_bound: schemeValid && expectedMap.size > 0,
    order: signingOrder,
    order_scope: "per_debit",
    order_per_debit: true,
    matched_debits: matchedDebitCount,
    unmatched_debits: unmatchedDebitCount,
    time: "open",
    order_proven_for_matched_debits: scheme === "signature_bound_v2" && matchedDebitCount > 0,
    note: scheme === "signature_bound_v2"
      ? "nonce hashes the principal signature digest: read signing_order per debit; matched debits print signature_precedes_payment, unmatched debits print not_shown; wall-clock signing time stays open"
      : "nonce does not include the signature: purchase list precedes payment signature, signing order/time not bound",
  };

  const outOfScope = {
    delivery: "NOT_CHECKED_OUT_OF_SCOPE",
    liability: "NOT_DETERMINED_OUT_OF_SCOPE",
    recovery: "NOT_DETERMINED_OUT_OF_SCOPE",
    chain_independence: "CALLER_SUPPLIED_SOURCES_ONLY",
    principal_honesty: "NOT_VERIFIED_BY_THIS_PROFILE",
    source_honesty: "NOT_VERIFIED_BY_THIS_PROFILE",
  };

  return Object.freeze({
    spec: DE_SPEC,
    profile: DE_PROFILE,
    caseId,
    boundary: DE_BOUNDARY,
    status,
    status_three_valued: true,
    difference_confirmed: status === "difference_confirmed",
    codes: allCodes,
    also: limitationCodes,
    difference_reasons: differenceReasons,
    difference: {
      computed_by: "resolver",
      claimed_delta_present: claimedDelta !== null,
      claimed_delta_used: false,
      claimed_delta_matches_computed: claimedDeltaMatches,
      entries: sortedDifference,
    },
    mandate: {
      present: mandateIn !== null,
      mandate_id: isNonEmptyString(mandate.mandateId) ? mandate.mandateId : null,
      principal_id: isNonEmptyString(mandate.principal?.id) ? mandate.principal.id : null,
      agent_account: isNonEmptyString(mandate.agentAccount) ? normalizeAddress(mandate.agentAccount) : null,
      network: isNonEmptyString(mandate.network) ? mandate.network : null,
      token: isNonEmptyString(mandate.token) ? mandate.token : null,
      signature: signature.result,
      signature_detail: signature.detail,
      content_digest: contentDigest,
      signature_digest: signatureDigest,
      budget_unit: budgetUnit,
      budget_unit_source: mandateUnit !== null ? "mandate" : (resolverUnit !== null ? "resolver_context" : null),
      max_total: maxTotal,
      max_per_action: maxPerAction,
      purchase_count: purchases.length,
      expected_nonce_count: expectedMap.size,
      purchases_valid: purchasesValid,
    },
    coverage: {
      sources: coverageRows,
      usable_sources: usableSources.length,
      unusable_sources: unusableSources.map((source) => ({
        sourceId: source.sourceId,
        reason: source.unusableReason,
        declared_account: source.declaredAccount,
        declared_token: source.declaredToken,
        ignored_debits: source.ignoredCount,
        malformed_debits: source.malformedCount,
      })),
      agreed_debits: agreedDebits.length,
      disputed_debits: disputedDebits,
      disagreement,
      covers_period: coversPeriod,
      final,
      submitted_payments_provided: matcher.provided,
      shown_debits: shownDebits.length,
      payments_not_shown: missingAttributed.map((d) => ({
        transactionId: d.transactionId,
        nonce: d.nonce,
        amount: d.amount,
        block: d.block,
      })),
      not_shown_asserted: paymentsNotShown,
      payments_after_period: paymentsAfterPeriod,
      copies: {
        named: expectedMap.size,
        paid: paidCopyNonces.size,
        equal: copiesEqual,
      },
      copies_equal_effect: copiesEqual && !coversPeriod
        ? "mandate_total_only_never_whole_account"
        : null,
      ignored_debits: sourceInfo.ignored,
      malformed_debits: sourceInfo.malformed,
    },
    debits: perDebit,
    unattributed_debits: unattributed,
    totals: {
      attributed_shown_total: attributedShownTotal.toString(),
      after_period_shown_total: afterPeriodShownTotal.toString(),
      max_total: maxTotal,
      unit: budgetUnit,
      within_total: withinTotal,
      amount_comparisons_run: totalsCheckable || (amountComparable && signature.result === "VALID" && schemeValid && expectedMap.size > 0),
      gross_total: attributedShownTotal.toString(),
      received,
      received_total: receivedTotal,
      net_total: null,
      netting_applied: false,
      received_not_netted: received.length > 0,
    },
    signing,
    guard: {
      present: guardIn !== null,
      allowed: guardIn === null ? null : guardAllowed,
      proves_within_total: false,
      note: guardIn === null ? null : "a guard that counts only what it allowed never proves the mandate total",
    },
    attested_claims: attestedClaims,
    out_of_scope: outOfScope,
  });
}

export default evaluateDisputeEvidence;
