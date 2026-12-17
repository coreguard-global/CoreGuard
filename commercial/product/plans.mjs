/**
 * CoreGuard Agent Guard — commercial plan catalog (CG-AG/1).
 *
 * Single source for the published offer implemented by this package.
 * Boundary: this module is data + pure lookups. It never charges a card and
 * never talks to a payment provider. Payment is by Order Form / invoice until
 * a payment link is connected by the owner.
 */

export const CATALOG_VERSION = "CG-AG/1";

export const PLANS = Object.freeze({
  DEVELOPER: {
    key: "developer",
    name: "Developer",
    monthlyUsd: 0,
    monthlyReceipts: 10_000,
    overagePerReceiptMicroUsd: null, // hard stop: QUOTA_EXCEEDED, never a surprise bill
    environments: 1,
    support: "community",
  },
  STARTER: {
    key: "starter",
    name: "Starter",
    monthlyUsd: 49,
    monthlyReceipts: 50_000,
    overagePerReceiptMicroUsd: 1_200, // $0.0012 per receipt above the included volume
    environments: 1,
    support: "email",
  },
  PRO: {
    key: "pro",
    name: "Pro",
    monthlyUsd: 349,
    monthlyReceipts: 500_000,
    overagePerReceiptMicroUsd: 700, // $0.0007
    environments: 4,
    support: "priority email",
  },
  SCALE: {
    key: "scale",
    name: "Scale",
    monthlyUsd: 2400,
    monthlyReceipts: 5_000_000,
    overagePerReceiptMicroUsd: 450, // $0.00045
    environments: 10,
    support: "priority email",
  },
  ENTERPRISE: {
    key: "enterprise",
    name: "Enterprise",
    monthlyUsd: 12_000,
    monthlyReceipts: null, // negotiated
    overagePerReceiptMicroUsd: 200, // floor $0.0002
    environments: null,
    support: "named contact, contractual SLA",
  },
});

/** Commercial entry offer sold today: a fixed-fee two-week pilot. */
export const PILOT = Object.freeze({
  sku: "PILOT-CONSENT-EXECUTION",
  name: "Consent-to-Execution Pilot",
  durationDays: 14,
  feeUsd: 2_500,
  effortCapEngineerDays: 2,
  publicReportRequired: true,
});

/** Lookup by key; unknown key → null (fail-closed, no silent default). */
export function planFor(key) {
  const k = String(key ?? "").trim().toLowerCase();
  for (const p of Object.values(PLANS)) if (p.key === k) return p;
  return null;
}

export function listPlans() {
  return Object.values(PLANS).map((p) => ({ ...p }));
}

/** Human-readable price line for one plan. */
export function formatPlan(plan) {
  const overage = plan.overagePerReceiptMicroUsd == null
    ? "hard stop at quota (no overage billing)"
    : `overage $${(plan.overagePerReceiptMicroUsd / 1_000_000).toFixed(6).replace(/0+$/, "").replace(/\.$/, "")}/receipt`;
  const included = plan.monthlyReceipts == null ? "negotiated volume" : `${plan.monthlyReceipts.toLocaleString("en-US")} receipts/month`;
  return `${plan.name.padEnd(10)} $${plan.monthlyUsd}/mo · ${included} · ${overage}`;
}
