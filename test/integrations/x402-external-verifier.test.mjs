import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  crossCheckExternalVerifierResponse,
  validateBiuEnvelope,
  X402_EXTERNAL_VERIFIER_VERSION,
  BIU_SETTLEMENT_SCHEMA,
  EXTERNAL_VERIFIER_BOUNDARY,
} from "../../packages/agent-commerce/x402-external-verifier.mjs";
import {
  runReplay,
  verifyViaFreeApi,
  FREE_ENDPOINT,
  SEPOLIA_SAMPLE,
  REPLAY_CASES,
} from "../../scripts/x402-free-api-replay.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const RECORD = JSON.parse(readFileSync(join(HERE, "..", "..", "evidence", "x402-free-api-replay-2026-12-27.json"), "utf8"));
const MIGRATION_RECORD = JSON.parse(readFileSync(join(HERE, "..", "..", "evidence", "x402-free-api-replay-2026-12-31.json"), "utf8"));
const BIU_FROZEN = JSON.parse(readFileSync(join(HERE, "..", "..", "evidence", "x402-biu-frozen-rejection-2027-01-01.json"), "utf8"));
const LEGACY_ENDPOINT = "https://api.444.loc.cc/v1/x402/verify";
const POS_REQUEST = RECORD.requests.exactAmount;
const NEG_REQUEST = RECORD.requests.amountPlusOne;
const POS_RESPONSE = RECORD.observations[0].response;
const NEG_RESPONSE = RECORD.observations[1].response;

const clone = (v) => JSON.parse(JSON.stringify(v));
const mockResponse = (body, { status = 200, headers = {}, rawBody } = {}) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: { get: (name) => headers[String(name).toLowerCase()] ?? null },
  json: async () => (rawBody !== undefined ? JSON.parse(rawBody) : body),
});

test("recorded BIU replay evidence is pinned to the raw response bytes", () => {
  assert.equal(RECORD.schema, "CG-X402-FREE-API-REPLAY/1");
  assert.equal(RECORD.endpoint, LEGACY_ENDPOINT);
  assert.equal(FREE_ENDPOINT, "https://api.usebiu.com/v1/x402/verify");
  assert.equal(RECORD.observations.length, 2);
  assert.equal(RECORD.observations[0].httpStatus, 200);
  assert.equal(RECORD.observations[1].httpStatus, 200);
  assert.equal(RECORD.observations[0].serverCheckedAtUtc, "2026-12-27T12:13:42.297Z");
  assert.equal(RECORD.observations[1].serverCheckedAtUtc, "2026-12-27T12:13:44.045Z");
  for (const obs of RECORD.observations) {
    const digest = createHash("sha256").update(obs.rawResponse).digest("hex");
    assert.equal(obs.rawResponseSha256, digest);
    assert.deepEqual(obs.response, JSON.parse(obs.rawResponse));
    assert.equal(obs.response.fundsMoved, false);
    assert.equal(obs.response.readOnly, true);
    assert.equal(obs.response.stored, false);
  }
  assert.equal(RECORD.observations[0].response.verdict, "settled");
  assert.equal(RECORD.observations[0].response.boundBy, "authorization");
  assert.equal(RECORD.observations[1].response.verdict, "rejected");
  assert.equal(RECORD.observations[1].response.evidence, undefined);

  // Second live run through the committed runner: both cases matched, exit 0.
  assert.equal(RECORD.runnerRun.command, "node scripts/x402-free-api-replay.mjs");
  assert.equal(RECORD.runnerRun.exitCode, 0);
  assert.equal(RECORD.runnerRun.rawOutputLines.length, 2);
  const runnerDigest = createHash("sha256").update(`${RECORD.runnerRun.rawOutputLines.join("\n")}\n`).digest("hex");
  assert.equal(RECORD.runnerRun.rawOutputSha256, runnerDigest);
  assert.deepEqual(RECORD.runnerRun.summary.map((s) => [s.case, s.matched, s.verdict, s.crossVerdict]), [
    ["exact-amount", true, "settled", "AGREES_SETTLED"],
    ["amount-plus-one", true, "rejected", "AGREES_REJECTED"],
  ]);
  for (const s of RECORD.runnerRun.summary) {
    assert.equal(s.httpStatus, 200);
    assert.equal(s.serverCheckedAtUtc.startsWith("2026-12-27T12:22:34."), true);
    assert.equal(s.licensesFreshPayment, false);
  }

  // Host migration 2026-12-31: same fixture, new host, pinned runner output.
  assert.equal(MIGRATION_RECORD.endpoint, FREE_ENDPOINT);
  assert.equal(MIGRATION_RECORD.supersedesLegacyEndpoint, LEGACY_ENDPOINT);
  assert.equal(MIGRATION_RECORD.runnerRun.command, "node scripts/x402-free-api-replay.mjs");
  assert.equal(MIGRATION_RECORD.runnerRun.exitCode, 0);
  assert.equal(MIGRATION_RECORD.runnerRun.rawOutputLines.length, 2);
  const migrationDigest = createHash("sha256").update(`${MIGRATION_RECORD.runnerRun.rawOutputLines.join("\n")}\n`).digest("hex");
  assert.equal(MIGRATION_RECORD.runnerRun.rawOutputSha256, migrationDigest);
  assert.deepEqual(MIGRATION_RECORD.runnerRun.summary.map((s) => [s.case, s.matched, s.verdict, s.boundBy, s.httpStatus, s.crossVerdict]), [
    ["exact-amount", true, "settled", "authorization", 200, "AGREES_SETTLED"],
    ["amount-plus-one", true, "rejected", null, 200, "AGREES_REJECTED"],
  ]);
  for (const s of MIGRATION_RECORD.runnerRun.summary) {
    assert.equal(s.endpoint, FREE_ENDPOINT);
    assert.equal(s.licensesFreshPayment, false);
  }
});

test("validateBiuEnvelope accepts the recorded responses and names every envelope defect", () => {
  assert.deepEqual(validateBiuEnvelope(POS_RESPONSE), { valid: true, issues: [] });
  assert.deepEqual(validateBiuEnvelope(NEG_RESPONSE), { valid: true, issues: [] });
  const mutations = [
    ["ok false", { ...POS_RESPONSE, ok: false }, "ENVELOPE_OK_NOT_TRUE"],
    ["wrong schema", { ...POS_RESPONSE, schema: "other/v1" }, "ENVELOPE_SCHEMA_MISMATCH"],
    ["readOnly false", { ...POS_RESPONSE, readOnly: false }, "ENVELOPE_READONLY_NOT_TRUE"],
    ["fundsMoved true", { ...POS_RESPONSE, fundsMoved: true }, "ENVELOPE_FUNDS_MOVED_NOT_FALSE"],
    ["stored true", { ...POS_RESPONSE, stored: true }, "ENVELOPE_STORED_NOT_FALSE"],
    ["unlisted verdict", { ...NEG_RESPONSE, verdict: "bogus" }, "ENVELOPE_VERDICT_UNLISTED"],
    ["settled without boundBy", { ...POS_RESPONSE, boundBy: undefined }, "ENVELOPE_SETTLED_BOUNDBY_INVALID"],
    ["settled amount-only", { ...POS_RESPONSE, boundBy: "amount-only" }, null],
  ];
  for (const [label, response, expectedIssue] of mutations) {
    const result = validateBiuEnvelope(response);
    if (expectedIssue === null) {
      assert.equal(result.valid, true, label);
    } else {
      assert.equal(result.valid, false, label);
      assert.ok(result.issues.includes(expectedIssue), `${label}: ${result.issues.join(",")}`);
    }
  }
  assert.deepEqual(validateBiuEnvelope(null), { valid: false, issues: ["ENVELOPE_NOT_OBJECT"] });
  assert.equal(BIU_SETTLEMENT_SCHEMA, "biu-x402-settlement/v1");
});

test("recorded exact-amount response agrees settled under CoreGuard pure receipt rules", () => {
  const requestBefore = clone(POS_REQUEST);
  const responseBefore = clone(POS_RESPONSE);
  const result = crossCheckExternalVerifierResponse({ request: POS_REQUEST, response: POS_RESPONSE });
  assert.equal(result.spec, X402_EXTERNAL_VERIFIER_VERSION);
  assert.equal(result.boundary, EXTERNAL_VERIFIER_BOUNDARY);
  assert.equal(result.verdict, "AGREES_SETTLED");
  assert.equal(result.externalVerdict, "settled");
  assert.equal(result.externalBoundBy, "authorization");
  assert.equal(result.crossVerdict, "VERIFIED");
  assert.equal(result.evidenceSupplied, true);
  assert.equal(result.rederived, true);
  assert.deepEqual(result.crossIssues, []);
  assert.equal(result.network, "eip155:84532");
  assert.equal(result.chainId, 84532);
  assert.equal(result.transaction, POS_REQUEST.transaction);
  assert.equal(result.payer, POS_REQUEST.payer.toLowerCase());
  assert.equal(result.amountBaseUnits, "1000");
  assert.equal(result.tokenAddress, "0x036cbd53842c5426634e7929541ec2318f3dcf7e");
  assert.equal(result.finality.assessed, true);
  assert.equal(result.finality.depth, 949374);
  assert.equal(result.finality.minConfirmations, 12);
  assert.equal(result.blockNumber, "76304540");
  assert.equal(result.finalizedHeight, "77253913");
  assert.equal(result.blockHash, "0x908a847a45bc1a8e3ac3c39ab28f9d434fbda37c3a4a04fc4d9874047adf9c9b");
  assert.equal(result.logIndex, "0x25");
  assert.equal(result.tokenPinned, false);
  assert.equal(result.licensesFreshPayment, false);
  assert.deepEqual(POS_REQUEST, requestBefore);
  assert.deepEqual(POS_RESPONSE, responseBefore);
});

test("recorded amount-plus-one response agrees rejected and CoreGuard rejects the same evidence on amount", () => {
  const result = crossCheckExternalVerifierResponse({ request: NEG_REQUEST, response: NEG_RESPONSE });
  assert.equal(result.verdict, "AGREES_REJECTED");
  assert.equal(result.externalVerdict, "rejected");
  assert.equal(result.evidenceSupplied, false);
  assert.equal(result.rederived, false);
  assert.deepEqual(result.crossIssues, []);
  assert.equal(result.externalReason, "Transferred 1000 units, less than the expected 1001.");
  assert.equal(result.licensesFreshPayment, false);

  // Same returned evidence, expected amount +1: CoreGuard's pure verifier names the mismatch.
  const rejectedWithEvidence = crossCheckExternalVerifierResponse({
    request: NEG_REQUEST,
    response: { ...POS_RESPONSE, verdict: "rejected", boundBy: undefined, reason: "less than expected" },
  });
  assert.equal(rejectedWithEvidence.verdict, "AGREES_REJECTED");
  assert.equal(rejectedWithEvidence.evidenceSupplied, true);
  assert.equal(rejectedWithEvidence.rederived, true);
  assert.equal(rejectedWithEvidence.crossVerdict, "UNVERIFIED");
  assert.ok(rejectedWithEvidence.crossIssues.includes("TRANSFER_AMOUNT_MISMATCH"));
  assert.equal(rejectedWithEvidence.licensesFreshPayment, false);

  // A settled claim on the +1 request contradicts the evidence it returned.
  const settledOnPlusOne = crossCheckExternalVerifierResponse({ request: NEG_REQUEST, response: POS_RESPONSE });
  assert.equal(settledOnPlusOne.verdict, "CONTRADICTORY");
  assert.equal(settledOnPlusOne.reason, "settled_but_crosscheck_failed");
  assert.ok(settledOnPlusOne.crossIssues.includes("TRANSFER_AMOUNT_MISMATCH"));
  assert.equal(settledOnPlusOne.licensesFreshPayment, false);

  // Frozen rejection from biubrave (issue #146 comment 8297039680). The web
  // render elides the long base64 string; the GitHub REST comment body keeps
  // the full 1006-byte response, and its SHA-256 matches the pinned value.
  assert.equal(BIU_FROZEN.schema, "CG-X402-BIU-FROZEN-REJECTION/1");
  const frozenRaw = Buffer.from(BIU_FROZEN.rawBase64, "base64");
  assert.equal(frozenRaw.length, 1006);
  assert.equal(BIU_FROZEN.rawResponseBytes, frozenRaw.length);
  const frozenDigest = createHash("sha256").update(frozenRaw).digest("hex");
  assert.equal(frozenDigest, "d24d2a2e9d230c8896937789c5ac18676a1fe39fb8772f9fdce0d8555fb32303");
  assert.equal(BIU_FROZEN.rawResponseSha256, frozenDigest);
  const frozen = JSON.parse(frozenRaw.toString("utf8"));
  assert.deepEqual(validateBiuEnvelope(frozen), { valid: true, issues: [] });
  assert.equal(frozen.checkedAt, "2027-01-01T21:59:16.562Z");
  assert.equal(frozen.verdict, "rejected");
  assert.equal(frozen.reasonCode, "amount_mismatch");
  assert.equal(frozen.boundBy, undefined);
  assert.equal(frozen.fundsMoved, false);
  assert.equal(frozen.readOnly, true);
  assert.equal(frozen.stored, false);
  const fe = frozen.evidence;
  const fr = BIU_FROZEN.request;
  const eq = (a, b) => typeof a === "string" && typeof b === "string" && a.toLowerCase() === b.toLowerCase();
  assert.equal(frozen.network, fr.network);
  assert.ok(eq(frozen.transaction, fr.transaction) && eq(fe.transaction, fr.transaction));
  assert.ok(eq(fe.token, BIU_FROZEN.expected.tokenAddress) && eq(fe.from, fr.payer) && eq(fe.to, fr.payTo));
  assert.equal(fe.amount, "1000");
  assert.ok(BigInt(fe.amount) < BigInt(fr.amount));
  assert.equal(fe.blockNumber, "76304540");
  assert.ok(eq(fe.blockHash, BIU_FROZEN.expected.blockHash));
  assert.equal(fe.logIndex, "0x25");
  assert.ok(/^(0|[1-9][0-9]*)$/.test(fe.finalizedHeight));
  assert.ok(BigInt(fe.finalizedHeight) >= BigInt(fe.blockNumber));
  const frozenHosts = new Set(fe.providers.map((s) => {
    const u = new URL(s);
    assert.equal(u.protocol, "https:");
    assert.equal(Boolean(u.username || u.password || u.search || u.hash), false);
    return u.hostname;
  }));
  assert.ok(frozenHosts.size >= 2);
  assert.deepEqual([...frozenHosts], BIU_FROZEN.expected.providerHosts);
  const frozenCross = crossCheckExternalVerifierResponse({
    request: fr,
    response: frozen,
    expectedTokenAddress: BIU_FROZEN.expected.tokenAddress,
  });
  assert.equal(frozenCross.verdict, BIU_FROZEN.expected.crossVerdict);
  assert.equal(frozenCross.crossVerdict, BIU_FROZEN.expected.crossVerdictValue);
  assert.equal(frozenCross.rederived, true);
  assert.equal(frozenCross.evidenceSupplied, true);
  assert.equal(frozenCross.tokenPinned, true);
  assert.ok(frozenCross.crossIssues.includes("TRANSFER_AMOUNT_MISMATCH"));
  assert.equal(frozenCross.licensesFreshPayment, false);
  const unpinned = crossCheckExternalVerifierResponse({ request: fr, response: frozen });
  assert.equal(unpinned.tokenPinned, false);
  assert.equal(unpinned.verdict, "AGREES_REJECTED");
  assert.equal(unpinned.licensesFreshPayment, false);
});

test("settled claims whose own evidence disagrees with the request grade contradictory", () => {
  const mutateEvidence = (patch) => ({ ...clone(POS_RESPONSE), evidence: { ...clone(POS_RESPONSE.evidence), ...patch } });
  const otherAddress = "0x00000000000000000000000000000000000000Ef";
  const otherHash = `0x${"cd".repeat(32)}`;

  const wrongPayTo = crossCheckExternalVerifierResponse({ request: POS_REQUEST, response: mutateEvidence({ to: otherAddress }) });
  assert.equal(wrongPayTo.verdict, "CONTRADICTORY");
  assert.ok(wrongPayTo.crossIssues.includes("NO_TRANSFER_TO_PAY_TO"));

  const wrongPayer = crossCheckExternalVerifierResponse({ request: POS_REQUEST, response: mutateEvidence({ from: otherAddress }) });
  assert.equal(wrongPayer.verdict, "CONTRADICTORY");
  assert.ok(wrongPayer.crossIssues.includes("PAYER_MISMATCH"));

  const shortAmount = crossCheckExternalVerifierResponse({ request: POS_REQUEST, response: mutateEvidence({ amount: "999" }) });
  assert.equal(shortAmount.verdict, "CONTRADICTORY");
  assert.ok(shortAmount.crossIssues.includes("TRANSFER_AMOUNT_MISMATCH"));

  const wrongTx = crossCheckExternalVerifierResponse({ request: POS_REQUEST, response: mutateEvidence({ transaction: otherHash }) });
  assert.equal(wrongTx.verdict, "CONTRADICTORY");
  assert.ok(wrongTx.crossIssues.includes("EVIDENCE_TX_MISMATCH"));

  const wrongToken = crossCheckExternalVerifierResponse({
    request: POS_REQUEST,
    response: mutateEvidence({ token: "0x036cbd53842c5426634e7929541ec2318f3dcf7f" }),
    expectedTokenAddress: POS_RESPONSE.evidence.token,
  });
  assert.equal(wrongToken.verdict, "CONTRADICTORY");
  assert.ok(wrongToken.crossIssues.includes("TOKEN_MISMATCH"));
  assert.equal(wrongToken.tokenPinned, true);

  const noEvidence = crossCheckExternalVerifierResponse({ request: POS_REQUEST, response: { ...clone(POS_RESPONSE), evidence: undefined } });
  assert.equal(noEvidence.verdict, "CONTRADICTORY");
  assert.equal(noEvidence.reason, "settled_without_evidence");
  assert.deepEqual(noEvidence.issues, ["EVIDENCE_MISSING"]);

  const shallowFinality = crossCheckExternalVerifierResponse({
    request: POS_REQUEST,
    response: mutateEvidence({ finalizedHeight: POS_RESPONSE.evidence.blockNumber }),
  });
  assert.equal(shallowFinality.verdict, "CONTRADICTORY");
  assert.ok(shallowFinality.crossIssues.includes("INSUFFICIENT_CONFIRMATIONS"));

  const malformedEvidence = crossCheckExternalVerifierResponse({
    request: POS_REQUEST,
    response: mutateEvidence({ amount: "abc" }),
  });
  assert.equal(malformedEvidence.verdict, "CONTRADICTORY");
  assert.equal(malformedEvidence.reason, "settled_evidence_malformed");
  assert.ok(malformedEvidence.issues.includes("EVIDENCE_AMOUNT_INVALID"));
  for (const r of [wrongPayTo, wrongPayer, shortAmount, wrongTx, wrongToken, noEvidence, shallowFinality, malformedEvidence]) {
    assert.equal(r.licensesFreshPayment, false);
  }
});

test("non-terminal verdicts, invalid envelopes, bad requests and scope mismatches stay inconclusive or contradictory", () => {
  for (const verdict of ["pending", "unavailable", "contradictory"]) {
    const result = crossCheckExternalVerifierResponse({
      request: POS_REQUEST,
      response: { ...clone(POS_RESPONSE), verdict, boundBy: undefined },
    });
    assert.equal(result.verdict, "INCONCLUSIVE");
    assert.equal(result.reason, `external_${verdict}`);
    assert.equal(result.licensesFreshPayment, false);
  }
  for (const broken of [
    { ...POS_RESPONSE, ok: false },
    { ...POS_RESPONSE, schema: "other/v1" },
    { ...POS_RESPONSE, fundsMoved: true },
    { ...NEG_RESPONSE, verdict: "bogus" },
  ]) {
    const result = crossCheckExternalVerifierResponse({ request: POS_REQUEST, response: broken });
    assert.equal(result.verdict, "INCONCLUSIVE");
    assert.equal(result.reason, "envelope_invalid");
    assert.equal(result.licensesFreshPayment, false);
  }
  for (const badRequest of [
    { ...POS_REQUEST, network: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp" },
    { ...POS_REQUEST, amount: "0" },
    { ...POS_REQUEST, payTo: "0x123" },
  ]) {
    const result = crossCheckExternalVerifierResponse({ request: badRequest, response: POS_RESPONSE });
    assert.equal(result.verdict, "INCONCLUSIVE");
    assert.equal(result.reason, "request_invalid");
  }
  const wrongScope = crossCheckExternalVerifierResponse({
    request: POS_REQUEST,
    response: { ...clone(POS_RESPONSE), transaction: `0x${"ef".repeat(32)}` },
  });
  assert.equal(wrongScope.verdict, "CONTRADICTORY");
  assert.ok(wrongScope.issues.includes("RESPONSE_TRANSACTION_MISMATCH"));
  const wrongNetwork = crossCheckExternalVerifierResponse({
    request: POS_REQUEST,
    response: { ...clone(POS_RESPONSE), network: "eip155:8453" },
  });
  assert.equal(wrongNetwork.verdict, "CONTRADICTORY");
  assert.ok(wrongNetwork.issues.includes("RESPONSE_NETWORK_MISMATCH"));
  const amountOnly = crossCheckExternalVerifierResponse({
    request: POS_REQUEST,
    response: { ...clone(POS_RESPONSE), boundBy: "amount-only" },
  });
  assert.equal(amountOnly.verdict, "INCONCLUSIVE");
  assert.equal(amountOnly.reason, "bound_by_amount_only");
  assert.equal(amountOnly.crossVerdict, "VERIFIED");
  const badExpectedToken = crossCheckExternalVerifierResponse({
    request: POS_REQUEST,
    response: POS_RESPONSE,
    expectedTokenAddress: "not-an-address",
  });
  assert.equal(badExpectedToken.verdict, "INCONCLUSIVE");
  assert.equal(badExpectedToken.reason, "expected_token_address_invalid");
});

test("a rejected verdict that contradicts its own evidence grades contradictory", () => {
  const result = crossCheckExternalVerifierResponse({
    request: POS_REQUEST,
    response: { ...clone(POS_RESPONSE), verdict: "rejected", boundBy: undefined, reason: "claimed rejection" },
  });
  assert.equal(result.verdict, "CONTRADICTORY");
  assert.equal(result.reason, "rejected_but_returned_evidence_matches_request");
  assert.equal(result.crossVerdict, "VERIFIED");
  const malformed = crossCheckExternalVerifierResponse({
    request: NEG_REQUEST,
    response: { ...clone(NEG_RESPONSE), evidence: { transaction: "bad" } },
  });
  assert.equal(malformed.verdict, "CONTRADICTORY");
  assert.equal(malformed.reason, "rejected_evidence_malformed");
  assert.equal(result.licensesFreshPayment, false);
  assert.equal(malformed.licensesFreshPayment, false);
});

test("verifyViaFreeApi reads the envelope, status, cf-ray and retry-after from one free call", async () => {
  const calls = [];
  const fetcher = async (url, init) => {
    calls.push({ url, init });
    return mockResponse(null, {
      status: 200,
      headers: { "cf-ray": "ray-test-1", "retry-after": "0" },
      rawBody: RECORD.observations[0].rawResponse,
    });
  };
  const obs = await verifyViaFreeApi(POS_REQUEST, { fetcher });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, FREE_ENDPOINT);
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].init.redirect, "error");
  assert.equal(calls[0].init.credentials, "omit");
  assert.deepEqual(JSON.parse(calls[0].init.body), POS_REQUEST);
  assert.equal(obs.status, "checked");
  assert.equal(obs.httpStatus, 200);
  assert.equal(obs.cfRay, "ray-test-1");
  assert.equal(obs.retryAfter, "0");
  assert.equal(obs.result.verdict, "settled");
  assert.ok(!Number.isNaN(Date.parse(obs.checkedAt)));

  const httpError = await verifyViaFreeApi(POS_REQUEST, { fetcher: async () => mockResponse({}, { status: 503 }) });
  assert.equal(httpError.status, "http-error");
  assert.equal(httpError.result, null);
  assert.match(httpError.error, /does not establish payment failure/);

  const invalid = await verifyViaFreeApi(POS_REQUEST, {
    fetcher: async () => mockResponse(null, { rawBody: JSON.stringify({ ...POS_RESPONSE, readOnly: false }) }),
  });
  assert.equal(invalid.status, "invalid-response");
  assert.match(invalid.error, /ENVELOPE_READONLY_NOT_TRUE/);

  const thrown = await verifyViaFreeApi(POS_REQUEST, {
    fetcher: async () => { throw new TypeError("network down"); },
  });
  assert.equal(thrown.status, "request-error");
  assert.match(thrown.error, /TypeError/);
});

test("runReplay makes exactly two serial checks, folds in the cross-check, and stops on errors without retry", async () => {
  const order = [];
  const rawByAmount = { "1000": RECORD.observations[0].rawResponse, "1001": RECORD.observations[1].rawResponse };
  const goodFetcher = async (_url, init) => {
    const body = JSON.parse(init.body);
    order.push(body.amount);
    return mockResponse(null, { rawBody: rawByAmount[body.amount], headers: { "cf-ray": "ray" } });
  };
  const lines = [];
  const ok = await runReplay({ fetcher: goodFetcher, write: (line) => lines.push(JSON.parse(line)), now: () => "2026-12-27T12:13:41Z" });
  assert.equal(ok, true);
  assert.deepEqual(order, ["1000", "1001"]);
  assert.equal(lines.length, 2);
  assert.equal(lines[0].case, "exact-amount");
  assert.equal(lines[0].matched, true);
  assert.equal(lines[0].startedAt, "2026-12-27T12:13:41Z");
  assert.equal(lines[0].finishedAt, "2026-12-27T12:13:41Z");
  assert.ok(!Number.isNaN(Date.parse(lines[0].observation.checkedAt)));
  assert.equal(lines[0].crossCheck.verdict, "AGREES_SETTLED");
  assert.equal(lines[1].case, "amount-plus-one");
  assert.equal(lines[1].matched, true);
  assert.equal(lines[1].crossCheck.verdict, "AGREES_REJECTED");
  assert.deepEqual(REPLAY_CASES.map((c) => c.amount), ["1000", "1001"]);
  assert.equal(SEPOLIA_SAMPLE.amount, "1000");

  let errorCalls = 0;
  const errorLines = [];
  const errorOk = await runReplay({
    fetcher: async () => { errorCalls += 1; return mockResponse({}, { status: 500 }); },
    write: (line) => errorLines.push(JSON.parse(line)),
  });
  assert.equal(errorOk, false);
  assert.equal(errorCalls, 1);
  assert.equal(errorLines.length, 1);
  assert.equal(errorLines[0].matched, false);
  assert.equal(errorLines[0].observation.status, "http-error");
  assert.equal(errorLines[0].crossCheck, null);

  let invalidCalls = 0;
  const invalidOk = await runReplay({
    fetcher: async () => { invalidCalls += 1; return mockResponse({ ...POS_RESPONSE, ok: false }); },
    write: () => {},
  });
  assert.equal(invalidOk, false);
  assert.equal(invalidCalls, 1);

  let throwCalls = 0;
  const throwOk = await runReplay({
    fetcher: async () => { throwCalls += 1; throw new Error("offline"); },
    write: () => {},
  });
  assert.equal(throwOk, false);
  assert.equal(throwCalls, 1);

  const attempted = [];
  const contradictory = { ...clone(POS_RESPONSE), evidence: { ...clone(POS_RESPONSE.evidence), to: "0x00000000000000000000000000000000000000Ef" } };
  const badFirst = await runReplay({
    fetcher: async (_url, init) => {
      const body = JSON.parse(init.body);
      attempted.push(body.amount);
      return mockResponse(body.amount === "1000" ? contradictory : NEG_RESPONSE);
    },
    write: () => {},
  });
  assert.equal(badFirst, false);
  assert.deepEqual(attempted, ["1000", "1001"]);
});
