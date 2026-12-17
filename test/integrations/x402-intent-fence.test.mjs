import test from "node:test";
import assert from "node:assert/strict";

import { createPurchaseGate, intentDigestOf } from "../../packages/x402/idempotency.mjs";
import {
  createFenceMemoryStore,
  createFencedPurchaseGate,
  createIntentFence,
} from "../../packages/x402/intent-fence.mjs";

const digest = `sha256:${"1".repeat(64)}`;

function makeFence(overrides = {}) {
  let now = 1000;
  const store = createFenceMemoryStore();
  const fence = createIntentFence({
    clock: () => now,
    maxTimeoutSeconds: 60,
    reservationTtlSeconds: 90,
    artifactRetentionSeconds: 150,
    fenceRetentionSeconds: 200,
    store,
    ...overrides,
  });
  return { fence, store, now: (value) => { now = value; } };
}

test("x402 intent fence: held for a different purchase id, same purchase keeps its own row", () => {
  const { fence, store } = makeFence();
  const a = fence.claim({ owner: "buyer-A", intentDigest: digest, purchaseId: "fence-A-0001" });
  assert.equal(a.code, "FENCE_OPENED");
  assert.equal(a.retainedUntil, 1200);
  const same = fence.claim({ owner: "buyer-A", intentDigest: digest, purchaseId: "fence-A-0001" });
  assert.equal(same.code, "FENCE_SAME_PURCHASE");
  const held = fence.claim({ owner: "buyer-A", intentDigest: digest, purchaseId: "fence-B-0002" });
  assert.equal(held.code, "FENCE_HELD");
  assert.equal(held.heldByPurchaseId, "fence-A-0001");
  assert.equal(held.retainedUntil, 1200);
  assert.equal(store.size(), 1);
  const otherOwner = fence.claim({ owner: "buyer-B", intentDigest: digest, purchaseId: "fence-C-0003" });
  assert.equal(otherOwner.code, "FENCE_OPENED");
});

test("x402 intent fence: held at retainedUntil - 1 and expires at its own boundary", () => {
  const { fence, store, now } = makeFence();
  fence.claim({ owner: "buyer-A", intentDigest: digest, purchaseId: "fence-A-0001" });
  now(1199);
  const before = fence.claim({ owner: "buyer-A", intentDigest: digest, purchaseId: "fence-B-0002" });
  assert.equal(before.code, "FENCE_HELD");
  now(1200);
  const at = fence.claim({ owner: "buyer-A", intentDigest: digest, purchaseId: "fence-B-0002" });
  assert.equal(at.code, "FENCE_OPENED");
  assert.equal(at.retainedUntil, 1400);
  assert.equal(at.replacedExpiredPurchaseId, "fence-A-0001");
  assert.equal(store.size(), 1);
});

test("x402 intent fence: only the holder releases, and release allows a separate purchase", () => {
  const { fence } = makeFence();
  fence.claim({ owner: "buyer-A", intentDigest: digest, purchaseId: "fence-A-0001" });
  const wrong = fence.release({ owner: "buyer-A", intentDigest: digest, purchaseId: "fence-B-0002" });
  assert.equal(wrong.code, "FENCE_NOT_HOLDER");
  const released = fence.release({ owner: "buyer-A", intentDigest: digest, purchaseId: "fence-A-0001" });
  assert.equal(released.code, "FENCE_RELEASED");
  const again = fence.release({ owner: "buyer-A", intentDigest: digest, purchaseId: "fence-A-0001" });
  assert.equal(again.code, "FENCE_ALREADY_RELEASED");
  const next = fence.claim({ owner: "buyer-A", intentDigest: digest, purchaseId: "fence-B-0002" });
  assert.equal(next.code, "FENCE_OPENED");
  assert.equal(next.replacedReleasedPurchaseId, "fence-A-0001");
});

test("x402 intent fence: wrapper holds before the gate, creates no gate row, and releases on settle", () => {
  let now = 1000;
  const authenticate = (c) => (c && c.token === "ok" ? { owner: "buyer-A" } : null);
  const ctx = { token: "ok" };
  const intent = intentDigestOf({ resource: "/v1/verify", amountCents: 500 });
  const gate = createPurchaseGate({
    authenticate,
    clock: () => now,
    maxTimeoutSeconds: 60,
    reservationTtlSeconds: 90,
    artifactRetentionSeconds: 150,
  });
  const fence = createIntentFence({
    clock: () => now,
    maxTimeoutSeconds: 60,
    reservationTtlSeconds: 90,
    artifactRetentionSeconds: 150,
    fenceRetentionSeconds: 200,
  });
  const fenced = createFencedPurchaseGate({ gate, fence, authenticate });

  const a = fenced.reserve({ ctx, purchaseId: "fence-A-0001", intentDigest: intent });
  assert.equal(a.code, "RESERVED");
  const b = fenced.reserve({ ctx, purchaseId: "fence-B-0002", intentDigest: intent });
  assert.equal(b.code, "INTENT_FENCE_HELD");
  assert.equal(b.heldByPurchaseId, "fence-A-0001");
  assert.equal(gate.store.size(), 1);
  assert.equal(gate.store.get("buyer-A\u0000fence-B-0002"), null);

  now = 1200;
  const bAtExpiry = fenced.reserve({ ctx, purchaseId: "fence-B-0002", intentDigest: intent });
  assert.equal(bAtExpiry.code, "RESERVED");
  assert.equal(gate.store.size(), 2);
});

test("x402 intent fence: settling the holder releases the fence", () => {
  let now = 1000;
  const authenticate = (c) => (c && c.token === "ok" ? { owner: "buyer-A" } : null);
  const ctx = { token: "ok" };
  const intent = intentDigestOf({ resource: "/v1/verify", amountCents: 700 });
  const gate = createPurchaseGate({
    authenticate,
    clock: () => now,
    maxTimeoutSeconds: 60,
    reservationTtlSeconds: 90,
    artifactRetentionSeconds: 150,
  });
  const fence = createIntentFence({
    clock: () => now,
    maxTimeoutSeconds: 60,
    reservationTtlSeconds: 90,
    artifactRetentionSeconds: 150,
    fenceRetentionSeconds: 200,
  });
  const fenced = createFencedPurchaseGate({ gate, fence, authenticate });
  assert.equal(fenced.reserve({ ctx, purchaseId: "fence-A-0001", intentDigest: intent }).code, "RESERVED");
  assert.equal(fenced.attachArtifact({ ctx, purchaseId: "fence-A-0001", intentDigest: intent, artifact: { id: "artifact-1" } }).code, "SIGNED");
  assert.equal(fenced.reserve({ ctx, purchaseId: "fence-B-0002", intentDigest: intent }).code, "INTENT_FENCE_HELD");
  now = 1001;
  assert.equal(fenced.markSettled({ ctx, purchaseId: "fence-A-0001", intentDigest: intent, receipt: { id: "receipt-1" } }).code, "SETTLED");
  const status = fence.status({ owner: "buyer-A", intentDigest: intent });
  assert.equal(status.state, "RELEASED");
  const b = fenced.reserve({ ctx, purchaseId: "fence-B-0002", intentDigest: intent });
  assert.equal(b.code, "RESERVED");
});

test("x402 intent fence: own retention floor defaults to the floor and rejects a shorter fence", () => {
  const fence = createIntentFence({
    maxTimeoutSeconds: 60,
    reservationTtlSeconds: 90,
    artifactRetentionSeconds: 150,
  });
  assert.equal(fence.floorSeconds, 150);
  assert.equal(fence.fenceRetentionSeconds, 150);
  assert.throws(
    () => createIntentFence({
      maxTimeoutSeconds: 60,
      reservationTtlSeconds: 90,
      artifactRetentionSeconds: 150,
      fenceRetentionSeconds: 149,
    }),
    /own retention rule/,
  );
  const own = createIntentFence({
    clock: () => 1000,
    maxTimeoutSeconds: 60,
    reservationTtlSeconds: 90,
    artifactRetentionSeconds: 150,
    fenceRetentionSeconds: 400,
  });
  assert.equal(own.fenceRetentionSeconds, 400);
  assert.equal(own.claim({ owner: "buyer-A", intentDigest: digest, purchaseId: "fence-A-0001" }).retainedUntil, 1400);
});
