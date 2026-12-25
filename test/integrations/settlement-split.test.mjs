import test from "node:test";
import assert from "node:assert/strict";

import {
  SETTLEMENT_SPLIT_SPEC,
  SPLIT_VERDICTS,
  SPLIT_CODES,
  verifySettlementSplit,
} from "../../packages/agent-commerce/settlement-split.mjs";
import { verifySettlementSplit as verifySettlementSplitFromEntryPoint } from "../../packages/agent-commerce/index.mjs";

const NOW = "2026-12-25T12:00:00.000Z";

const approved = (mode = "ATOMIC") => ({
  sellerId: "seller-1",
  platformId: "platform-1",
  totalCents: 10000,
  currency: "USD",
  sellerNetCents: 9800,
  platformFeeCents: 200,
  settlementMode: mode,
});

const atomicExecution = (o = {}) => ({
  firstHopReceiptId: "rcpt-1",
  executedAt: "2026-12-25T11:00:00.000Z",
  totalCents: 10000,
  currency: "USD",
  sellerNetCents: 9800,
  platformFeeCents: 200,
  settlementMode: "ATOMIC",
  allocations: [
    { partyId: "seller-1", role: "SELLER", amountCents: 9800, outcome: "SETTLED" },
    { partyId: "platform-1", role: "PLATFORM", amountCents: 200, outcome: "SETTLED" },
  ],
  ...o,
});

const forwardedExecution = (o = {}) => ({
  firstHopReceiptId: "rcpt-1",
  executedAt: "2026-12-25T11:00:00.000Z",
  totalCents: 10000,
  currency: "USD",
  sellerNetCents: 9800,
  platformFeeCents: 200,
  settlementMode: "FORWARDED",
  allocations: [
    { partyId: "seller-1", role: "SELLER", amountCents: 9800, outcome: "SETTLED" },
    { partyId: "platform-1", role: "PLATFORM", amountCents: 200, outcome: "FORWARDED" },
  ],
  forwarded: {
    amountCents: 200,
    dueAt: "2026-12-26T11:00:00.000Z",
    secondHopReceiptId: "rcpt-2",
  },
  ...o,
});

test("settlement split: atomic split verifies when the sum and allocations match", () => {
  const out = verifySettlementSplit({ approved: approved("ATOMIC"), execution: atomicExecution() }, { now: NOW });
  assert.equal(out.spec, SETTLEMENT_SPLIT_SPEC);
  assert.equal(out.verdict, SPLIT_VERDICTS.VERIFIED);
  assert.equal(out.ok, true);
  assert.deepEqual(out.codes, []);
});

test("settlement split: total matches while the split drifts fails closed", () => {
  const out = verifySettlementSplit({
    approved: approved("ATOMIC"),
    execution: atomicExecution({ sellerNetCents: 9700, platformFeeCents: 300 }),
  }, { now: NOW });
  assert.equal(out.verdict, SPLIT_VERDICTS.FAILED);
  assert.equal(out.ok, false);
  assert.ok(out.codes.includes(SPLIT_CODES.SELLER_NET_DRIFT));
  assert.ok(out.codes.includes(SPLIT_CODES.PLATFORM_FEE_DRIFT));
  assert.ok(out.codes.includes(SPLIT_CODES.ALLOCATION_DRIFT));
});

test("settlement split: allocation sum mismatch fails closed", () => {
  const out = verifySettlementSplit({
    approved: approved("ATOMIC"),
    execution: atomicExecution({
      allocations: [
        { partyId: "seller-1", role: "SELLER", amountCents: 9800, outcome: "SETTLED" },
        { partyId: "platform-1", role: "PLATFORM", amountCents: 100, outcome: "SETTLED" },
      ],
    }),
  }, { now: NOW });
  assert.equal(out.verdict, SPLIT_VERDICTS.FAILED);
  assert.ok(out.codes.includes(SPLIT_CODES.ALLOCATION_SUM_MISMATCH));
});

test("settlement split: forwarded without the second hop is INCOMPLETE, not FAILED or VERIFIED", () => {
  const out = verifySettlementSplit({
    approved: approved("FORWARDED"),
    execution: forwardedExecution(),
  }, { now: NOW });
  assert.equal(out.verdict, SPLIT_VERDICTS.INCOMPLETE);
  assert.equal(out.ok, false);
  assert.ok(out.codes.includes(SPLIT_CODES.OBLIGATION_OUTSTANDING));
  assert.equal(out.obligationAgeSeconds, 3600);
  assert.equal(out.overdue, false);
});

test("settlement split: forwarded with a linked second hop verifies", () => {
  const out = verifySettlementSplit({
    approved: approved("FORWARDED"),
    execution: forwardedExecution(),
    secondHop: {
      receiptId: "rcpt-2",
      follows: "rcpt-1",
      amountCents: 200,
      settledAt: "2026-12-25T11:30:00.000Z",
    },
  }, { now: NOW });
  assert.equal(out.verdict, SPLIT_VERDICTS.VERIFIED);
  assert.equal(out.ok, true);
  assert.ok(out.codes.includes(SPLIT_CODES.SECOND_HOP_VERIFIED));
});

test("settlement split: a second hop that does not point back fails closed", () => {
  const out = verifySettlementSplit({
    approved: approved("FORWARDED"),
    execution: forwardedExecution(),
    secondHop: {
      receiptId: "rcpt-2",
      follows: "rcpt-other",
      amountCents: 200,
      settledAt: "2026-12-25T11:30:00.000Z",
    },
  }, { now: NOW });
  assert.equal(out.verdict, SPLIT_VERDICTS.FAILED);
  assert.ok(out.codes.includes(SPLIT_CODES.SECOND_HOP_LINK_MISMATCH));
});

test("settlement split: entry point exports the verifier and malformed input returns INVALID with MALFORMED_SPLIT", () => {
  assert.equal(verifySettlementSplitFromEntryPoint, verifySettlementSplit);

  const missingShapes = [
    null,
    undefined,
    {},
    { approved: approved("ATOMIC") },
    { approved: approved("ATOMIC"), execution: null },
  ];
  for (const shape of missingShapes) {
    const out = verifySettlementSplitFromEntryPoint(shape, { now: NOW });
    assert.equal(out.spec, SETTLEMENT_SPLIT_SPEC);
    assert.equal(out.verdict, SPLIT_VERDICTS.INVALID);
    assert.equal(out.ok, false);
    assert.deepEqual(out.codes, [SPLIT_CODES.MALFORMED_SPLIT]);
  }

  const badApproved = verifySettlementSplitFromEntryPoint({
    approved: { ...approved("ATOMIC"), totalCents: 0, sellerNetCents: -1 },
    execution: atomicExecution(),
  }, { now: NOW });
  assert.equal(badApproved.verdict, SPLIT_VERDICTS.INVALID);
  assert.deepEqual(badApproved.codes, [SPLIT_CODES.MALFORMED_SPLIT]);
  assert.ok(badApproved.malformed.includes("approved.totalCents"));
  assert.ok(badApproved.malformed.includes("approved.sellerNetCents"));

  const badAllocation = verifySettlementSplitFromEntryPoint({
    approved: approved("ATOMIC"),
    execution: atomicExecution({
      allocations: [
        { partyId: "seller-1", role: "SELLER", amountCents: "9800", outcome: "SETTLED" },
      ],
    }),
  }, { now: NOW });
  assert.equal(badAllocation.verdict, SPLIT_VERDICTS.INVALID);
  assert.equal(badAllocation.ok, false);
  assert.deepEqual(badAllocation.codes, [SPLIT_CODES.MALFORMED_SPLIT]);
  assert.deepEqual(badAllocation.malformed, ["execution.allocations[]"]);

  const badForwarded = verifySettlementSplitFromEntryPoint({
    approved: approved("FORWARDED"),
    execution: forwardedExecution({ forwarded: { amountCents: 200, dueAt: "not-a-timestamp" } }),
  }, { now: NOW });
  assert.equal(badForwarded.verdict, SPLIT_VERDICTS.INVALID);
  assert.deepEqual(badForwarded.codes, [SPLIT_CODES.MALFORMED_SPLIT]);
  assert.deepEqual(badForwarded.malformed, ["execution.forwarded.dueAt"]);
});

test("settlement split: a future-dated second hop stays INCOMPLETE until its time, and a pre-first-hop receipt fails closed", () => {
  const baseSecondHop = { receiptId: "rcpt-2", follows: "rcpt-1", amountCents: 200 };

  const future = verifySettlementSplit({
    approved: approved("FORWARDED"),
    execution: forwardedExecution(),
    secondHop: { ...baseSecondHop, settledAt: "2026-12-25T12:30:00.000Z" },
  }, { now: NOW });
  assert.equal(future.verdict, SPLIT_VERDICTS.INCOMPLETE);
  assert.equal(future.ok, false);
  assert.deepEqual(future.codes, [SPLIT_CODES.OBLIGATION_OUTSTANDING]);
  assert.equal(future.obligationAgeSeconds, 3600);
  assert.equal(future.overdue, false);
  assert.equal(future.secondHopSettledAt, "2026-12-25T12:30:00.000Z");
  assert.equal(future.secondHopPendingAtNow, true);

  const atNow = verifySettlementSplit({
    approved: approved("FORWARDED"),
    execution: forwardedExecution(),
    secondHop: { ...baseSecondHop, settledAt: NOW },
  }, { now: NOW });
  assert.equal(atNow.verdict, SPLIT_VERDICTS.VERIFIED);
  assert.ok(atNow.codes.includes(SPLIT_CODES.SECOND_HOP_VERIFIED));

  const beforeFirstHop = verifySettlementSplit({
    approved: approved("FORWARDED"),
    execution: forwardedExecution(),
    secondHop: { ...baseSecondHop, settledAt: "2026-12-25T10:59:59.000Z" },
  }, { now: NOW });
  assert.equal(beforeFirstHop.verdict, SPLIT_VERDICTS.FAILED);
  assert.equal(beforeFirstHop.ok, false);
  assert.deepEqual(beforeFirstHop.codes, [SPLIT_CODES.SECOND_HOP_TIME_ORDER]);
});

test("settlement split: prints the evaluation instant and named clock source beside the verdict", () => {
  const chain = verifySettlementSplit(
    { approved: approved("FORWARDED"), execution: forwardedExecution() },
    { now: NOW, clockSource: "hedera:mirror-node:consensus-time" },
  );
  assert.equal(chain.evaluationInstant, NOW);
  assert.equal(chain.clockSource, "hedera:mirror-node:consensus-time");
  assert.equal(chain.verdict, SPLIT_VERDICTS.INCOMPLETE);

  const caller = verifySettlementSplit(
    { approved: approved("ATOMIC"), execution: atomicExecution() },
    { now: NOW },
  );
  assert.equal(caller.evaluationInstant, NOW);
  assert.equal(caller.clockSource, "caller-supplied");

  const local = verifySettlementSplit({ approved: approved("ATOMIC"), execution: atomicExecution() });
  assert.equal(local.clockSource, "verifier-local");
  assert.match(local.evaluationInstant, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
});
