/**
 * CoreGuard Agent Guard — deterministic self-check (no network, no money).
 * Exit 0 only when every leg passes. Run: node commercial/product/self-check.mjs
 */

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { PLANS, PILOT, planFor, listPlans, formatPlan } from "./plans.mjs";
import { generateKeyPair, issueLicense, verifyLicense } from "./license.mjs";
import { admitUsage, readUsage, monthKey } from "./meter.mjs";
import { createGuard, GUARD_VERSION } from "./guard.mjs";
import { listRails, railFor, selfCheckRails, isWellFormedAddress } from "./payments.mjs";
import { createOrder, confirmOrder, licenseOrder, getOrder, paymentReference, orderId } from "./orders.mjs";

const results = [];
function check(name, pass, detail = "") {
  results.push({ name, pass: Boolean(pass), detail });
  console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
}

// ── 1. Catalog ───────────────────────────────────────────────────────────────
check("catalog: five plans + pilot", listPlans().length === 5 && planFor("pro").monthlyUsd === 349 && PILOT.feeUsd === 2500);
check("catalog: unknown plan is null (fail-closed)", planFor("platinum") === null);
check("catalog: developer is a hard stop", planFor("developer").overagePerReceiptMicroUsd === null);
check("catalog: format", formatPlan(PLANS.STARTER).includes("$49/mo"));

// ── 2. License issue / verify ────────────────────────────────────────────────
const keys = generateKeyPair();
const other = generateKeyPair();
const NOW = 1_794_600_000; // pinned epoch (2026-11-16)
const DAY = 86_400;
const token = issueLicense({ plan: "pro", customerId: "acct_demo", expiresAtSeconds: NOW + 30 * DAY, nowSeconds: NOW, privateKeyPem: keys.privateKeyPem });

const ok = verifyLicense(token, { publicKeyPem: keys.publicKeyPem, nowSeconds: NOW + 60 });
check("license: valid token verifies", ok.valid === true && ok.plan === "pro" && ok.customerId === "acct_demo", ok.code);
check("license: wrong public key → BAD_SIGNATURE", verifyLicense(token, { publicKeyPem: other.publicKeyPem, nowSeconds: NOW }).code === "LICENSE_BAD_SIGNATURE");
const [p0, p1, p2] = token.split(".");
const tamperedPayload = Buffer.from(JSON.stringify({ v: 1, plan: "enterprise", sub: "acct_demo", iat: NOW, exp: NOW + 30 * DAY, seats: 1 })).toString("base64url");
const tampered = `${p0}.${tamperedPayload}.${p2}`;
check("license: tampered payload → BAD_SIGNATURE", verifyLicense(tampered, { publicKeyPem: keys.publicKeyPem, nowSeconds: NOW }).code === "LICENSE_BAD_SIGNATURE");
check("license: expired → LICENSE_EXPIRED", verifyLicense(token, { publicKeyPem: keys.publicKeyPem, nowSeconds: NOW + 31 * DAY }).code === "LICENSE_EXPIRED");
check("license: before issue → NOT_YET_VALID", verifyLicense(token, { publicKeyPem: keys.publicKeyPem, nowSeconds: NOW - 1 }).code === "LICENSE_NOT_YET_VALID");
check("license: garbage → MALFORMED", verifyLicense("CG1.abc", { publicKeyPem: keys.publicKeyPem, nowSeconds: NOW }).code === "LICENSE_MALFORMED");
check("license: deterministic id", verifyLicense(token, { publicKeyPem: keys.publicKeyPem, nowSeconds: NOW }).licenseId === verifyLicense(token, { publicKeyPem: keys.publicKeyPem, nowSeconds: NOW + 5 }).licenseId);

// ── 3. Meter ─────────────────────────────────────────────────────────────────
const dir = mkdtempSync(join(tmpdir(), "cg-guard-"));
try {
  const statePath = join(dir, "meter.json");
  const free = issueLicense({ plan: "developer", customerId: "acct_free", expiresAtSeconds: NOW + 30 * DAY, nowSeconds: NOW, privateKeyPem: keys.privateKeyPem });
  const freeId = verifyLicense(free, { publicKeyPem: keys.publicKeyPem, nowSeconds: NOW }).licenseId;

  // Fill the free plan to its exact limit (10,000) directly through admitUsage.
  let lastAdmit;
  for (let i = 0; i < 10_000; i++) lastAdmit = admitUsage({ statePath, licenseId: freeId, plan: "developer", nowSeconds: NOW });
  const over = admitUsage({ statePath, licenseId: freeId, plan: "developer", nowSeconds: NOW });
  check("meter: developer quota admits exactly the included volume", lastAdmit.allowed === true && lastAdmit.used === 10_000);
  check("meter: developer over quota → QUOTA_EXCEEDED (no bill)", over.allowed === false && over.code === "QUOTA_EXCEEDED" && over.overageUsd === "0");
  check("meter: month key is UTC", monthKey(NOW) === "2026-11");

  // Paid plan: first receipt above included volume is allowed with a flagged overage.
  const proId = ok.licenseId;
  const proState = join(dir, "meter-pro.json");
  // Use an in-memory shortcut: seed the file with the included volume already used.
  const { writeFileSync } = await import("node:fs");
  writeFileSync(proState, JSON.stringify({ version: "CG-METER/1", buckets: { [proId]: { [monthKey(NOW)]: { used: 500_000, overage: 0 } } } }), "utf8");
  const ov = admitUsage({ statePath: proState, licenseId: proId, plan: "pro", nowSeconds: NOW });
  check("meter: paid overage allowed and priced", ov.allowed === true && ov.code === "QUOTA_OVERAGE" && ov.overage === true && ov.overageUsd === "0.000700");
  check("meter: read-only snapshot", readUsage({ statePath: proState, licenseId: proId, nowSeconds: NOW }).used === 500_001);

  // ── 4. Guard over the real engine (synthetic order, offline) ───────────────
  const MERCHANT = "0x0000000000000000000000000000000000000042";
  const AGENT = "0x000000000000000000000000000000000000000d";
  const APPROVAL = 1_794_657_600;
  const REQUEST = APPROVAL + 12;
  const ITEMS = [
    { sku: "SKU-1", name: "Synthetic item", qty: 1, unitPriceMinor: "3000" },
  ];
  const intent = {
    version: "CGEP/1", chainId: "0", signer: AGENT, nonce: "0", validAfter: "0", validUntil: String(APPROVAL + 900),
    action: "AGENT_CHECKOUT", target: MERCHANT, selector: "0xa9059cbb", asset: "0x0000000000000000000000000000000000000002",
    amount: "3300", recipient: MERCHANT,
    constraints: [
      { type: "MAX_VALUE", value: "3300" },
      { type: "RECIPIENT_ALLOWLIST", addresses: [MERCHANT] },
    ],
    merchantName: "synthetic-store.example", currency: "USD", items: ITEMS, taxMinor: "200", shippingMinor: "100",
    paymentCredentialRef: "TOKENIZED-CREDENTIAL-REF guard (placeholder — never a PAN)",
    agentRef: "GUARD-SELFCHECK-AGENT (declared, not detected)",
    authorizedAtUtc: "2026-11-14T12:00:00Z", expiryUtc: "2026-11-14T12:15:00Z", singleUse: true,
  };
  const policy = {
    version: "CGEP/1", policyId: "0x00000000000000000000000000000000000000ac", name: "Guard Policy",
    rules: [
      { ruleId: "VALUE_1", type: "VALUE_LIMIT", params: { max: "3300" }, severity: "CRITICAL" },
      { ruleId: "TARGET_1", type: "TARGET_ALLOWLIST", params: { targets: [MERCHANT] }, severity: "CRITICAL" },
      { ruleId: "RECIP_1", type: "RECIPIENT_ALLOWLIST", params: { addresses: [MERCHANT] }, severity: "CRITICAL" },
      { ruleId: "SEL_1", type: "SELECTOR_ALLOWLIST", params: { selectors: ["0xa9059cbb"] }, severity: "CRITICAL" },
    ],
  };
  const declaredTrace = {
    txHash: "0x" + "bb".repeat(32), blockHash: "0x" + "dd".repeat(32), blockNumber: 1, blockTimestamp: String(REQUEST),
    from: AGENT, to: MERCHANT, value: "3300",
    calldata: "0xa9059cbb" + MERCHANT.slice(2).padStart(64, "0") + BigInt("3300").toString(16).padStart(64, "0"),
    slippageBps: "0", gasUsed: "21000", merchantName: intent.merchantName, currency: "USD", items: ITEMS,
    taxMinor: "200", shippingMinor: "100", paymentCredentialRef: intent.paymentCredentialRef,
    orderRef: "ORDER-GUARD-0001 (simulated)", authorizedAtUtc: intent.authorizedAtUtc, singleUse: true,
  };

  const guard = createGuard({ licenseToken: token, publicKeyPem: keys.publicKeyPem, statePath: join(dir, "guard-meter.json"), nowSeconds: REQUEST });
  const approved = await guard.approve({ intent, policy, declaredTrace, nowSeconds: APPROVAL });
  check("guard: approval binds consent with valid license", approved.decision === "ALLOW" && Boolean(approved.consent) && approved.guard.license.plan === "pro");

  const pre = await guard.authorizeRequest({ consent: approved.consent, declaredTrace });
  check("guard: PRE exact request → ALLOW (engine reused)", pre.decision === "ALLOW" && pre.guard.version === GUARD_VERSION && pre.guard.meter.code === "QUOTA_OK", pre.decision);

  const post = await guard.reviewExecution({ consent: approved.consent, trace: declaredTrace });
  check("guard: POST exact execution → ALLOW + VERIFIED", post.decision === "ALLOW" && post.execution.verdict === "VERIFIED", post.decision);

  const swapped = "0x000000000000000000000000000000000000beef";
  const drift = await guard.authorizeRequest({
    consent: approved.consent,
    declaredTrace: { ...declaredTrace, to: swapped, calldata: "0xa9059cbb" + swapped.slice(2).padStart(64, "0") + BigInt("3300").toString(16).padStart(64, "0") },
  });
  check("guard: recipient swap → DENY with named codes", drift.decision === "DENY" && drift.reasons.some((r) => r.code === "CONSENT_MISMATCH"), drift.reasons.map((r) => r.code).join(","));

  const replay = await guard.reviewExecution({ consent: approved.consent, trace: declaredTrace });
  check("guard: replayed single-use execution → DENY/INVALID", replay.decision === "DENY" && replay.execution?.verdict === "INVALID", replay.decision);

  // Invalid license refuses BEFORE the engine runs.
  const noLic = createGuard({ licenseToken: tampered, publicKeyPem: keys.publicKeyPem, statePath: join(dir, "x.json"), nowSeconds: REQUEST });
  const refused = await noLic.authorizeRequest({ consent: approved.consent, declaredTrace });
  check("guard: tampered license → DENY at commercial gate", refused.decision === "DENY" && refused.reasons[0].code === "LICENSE_BAD_SIGNATURE" && refused.guard.stage === "COMMERCIAL_GATE");

  // Expired license refuses at the commercial gate.
  const expiredGuard = createGuard({ licenseToken: token, publicKeyPem: keys.publicKeyPem, statePath: join(dir, "y.json"), nowSeconds: NOW + 31 * DAY });
  const expired = await expiredGuard.reviewExecution({ consent: approved.consent, trace: declaredTrace });
  check("guard: expired license → DENY at commercial gate", expired.decision === "DENY" && expired.reasons[0].code === "LICENSE_EXPIRED");

  // Determinism: same inputs, fresh guard, same commercial gate output.
  const g1 = createGuard({ licenseToken: token, publicKeyPem: keys.publicKeyPem, nowSeconds: REQUEST });
  const g2 = createGuard({ licenseToken: token, publicKeyPem: keys.publicKeyPem, nowSeconds: REQUEST });
  const d1 = await g1.authorizeRequest({ consent: approved.consent, declaredTrace });
  const d2 = await g2.authorizeRequest({ consent: approved.consent, declaredTrace });
  check("guard: deterministic decision bytes", JSON.stringify(d1) === JSON.stringify(d2));

  check("state file is valid JSON", JSON.parse(readFileSync(join(dir, "guard-meter.json"), "utf8")).version === "CG-METER/1");

  // ── 5. Crypto payment rails + order/license flow ───────────────────────────
  check("payments: seven rails and all addresses well-formed", listRails().length === 7 && selfCheckRails());
  check("payments: unknown rail is null (fail-closed)", railFor("doge") === null);
  const rails = listRails();
  check("payments: eth and bnb share the EVM address", rails.find((r) => r.key === "ethereum").address === rails.find((r) => r.key === "bsc").address && isWellFormedAddress(rails.find((r) => r.key === "ethereum")));

  const book = join(dir, "orders.json");
  const ref = paymentReference({ customer: "Buyer@Example.com", plan: "pro" });
  check("orders: payment reference is deterministic and case-insensitive", ref === paymentReference({ customer: "buyer@example.com", plan: "pro" }) && /^CG-[0-9A-F]{8}$/.test(ref), ref);
  const o = createOrder({ statePath: book, customer: "buyer@example.com", plan: "pro", nowSeconds: NOW });
  check("orders: create returns awaiting payment with 7 rails", o.status === "AWAITING_PAYMENT" && o.amountUsd === 349 && o.rails.length === 7 && o.orderId === orderId({ customer: "buyer@example.com", plan: "pro", nowSeconds: NOW }));
  check("orders: create is idempotent", createOrder({ statePath: book, customer: "BUYER@example.com", plan: "pro", nowSeconds: NOW + 10 }).orderId === o.orderId);
  let blocked = false;
  try { licenseOrder({ statePath: book, orderId: o.orderId, privateKeyPem: keys.privateKeyPem, nowSeconds: NOW }); } catch { blocked = true; }
  check("orders: unpaid order cannot be licensed", blocked);
  let txRefused = false;
  try { confirmOrder({ statePath: book, orderId: o.orderId, chain: "eth", txHash: "0x" + "ab".repeat(32), nowSeconds: NOW }); } catch { txRefused = true; }
  check("orders: unknown chain refused", txRefused);
  const paid = confirmOrder({ statePath: book, orderId: o.orderId, chain: "ethereum", txHash: "0x" + "ab".repeat(32), nowSeconds: NOW + 60 });
  check("orders: owner confirm records PAID", paid.status === "PAID" && paid.paid.chain === "ethereum");
  const lic = licenseOrder({ statePath: book, orderId: o.orderId, privateKeyPem: keys.privateKeyPem, nowSeconds: NOW + 120, days: 30 });
  const licCheck = verifyLicense(lic.license.token, { publicKeyPem: keys.publicKeyPem, nowSeconds: NOW + 180 });
  check("orders: paid order issues a valid signed license", lic.status === "LICENSED" && licCheck.valid === true && licCheck.plan === "pro" && licCheck.customerId === "buyer@example.com");
  check("orders: status persists", getOrder({ statePath: book, orderId: o.orderId }).status === "LICENSED");
} finally {
  rmSync(dir, { recursive: true, force: true });
}

const failed = results.filter((r) => !r.pass);
console.log(`\nSELF-CHECK: ${results.length - failed.length}/${results.length} PASS${failed.length ? " — FAILED: " + failed.map((f) => f.name).join("; ") : ""}`);
process.exitCode = failed.length ? 1 : 0;
