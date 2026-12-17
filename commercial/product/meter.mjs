/**
 * CoreGuard Agent Guard — local usage meter (CG-METER/1).
 *
 * Deterministic, file-backed, zero-network. Every admitted call is counted
 * against the license's plan for the UTC month derived from the caller-pinned
 * `nowSeconds` (the wall clock is never read).
 *
 * Rules:
 *  - Within the included volume: allowed.
 *  - Above the included volume on a paid plan: allowed, flagged `overage: true`,
 *    and the billable overage is recorded (never silently dropped, never
 *    charged by this code — invoicing is a separate owner process).
 *  - Above the included volume on the free Developer plan: refused with
 *    QUOTA_EXCEEDED (a hard stop, never a surprise bill).
 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { planFor } from "./plans.mjs";

export const METER_VERSION = "CG-METER/1";

/** UTC month key from a pinned epoch-seconds value. */
export function monthKey(nowSeconds) {
  if (!Number.isInteger(nowSeconds)) throw new Error("nowSeconds must be an integer (seconds since epoch)");
  return new Date(nowSeconds * 1000).toISOString().slice(0, 7);
}

function emptyState() {
  return { version: METER_VERSION, buckets: {} };
}

function readState(statePath) {
  if (!statePath) return emptyState();
  try {
    const parsed = JSON.parse(readFileSync(statePath, "utf8"));
    if (parsed && parsed.version === METER_VERSION && parsed.buckets && typeof parsed.buckets === "object") return parsed;
  } catch {
    /* missing or unreadable file → fresh state */
  }
  return emptyState();
}

function writeState(statePath, state) {
  if (!statePath) return;
  mkdirSync(dirname(statePath), { recursive: true });
  const tmp = `${statePath}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(state, null, 2) + "\n", "utf8");
  renameSync(tmp, statePath);
}

function bucketOf(state, id, month) {
  state.buckets[id] ??= {};
  state.buckets[id][month] ??= { used: 0, overage: 0 };
  return state.buckets[id][month];
}

/** Read-only usage snapshot for one license in one month. */
export function readUsage({ statePath, licenseId, nowSeconds }) {
  const month = monthKey(nowSeconds);
  const state = readState(statePath);
  const b = state.buckets?.[licenseId]?.[month] ?? { used: 0, overage: 0 };
  return { licenseId, month, used: b.used, overage: b.overage };
}

/**
 * Admit one verified-receipt call against a plan.
 * Returns { allowed, code, used, included, overage, billableOverage, overageUsd }.
 */
export function admitUsage({ statePath, licenseId, plan: planKey, nowSeconds }) {
  const plan = planFor(planKey);
  if (!plan) return { allowed: false, code: "LICENSE_UNKNOWN_PLAN" };
  if (!licenseId || typeof licenseId !== "string") return { allowed: false, code: "LICENSE_MALFORMED" };
  const month = monthKey(nowSeconds);
  const state = readState(statePath);
  const b = bucketOf(state, licenseId, month);
  const included = plan.monthlyReceipts;

  const withinIncluded = included == null || b.used < included;
  if (withinIncluded) {
    b.used += 1;
    writeState(statePath, state);
    return {
      allowed: true,
      code: "QUOTA_OK",
      month,
      used: b.used,
      included,
      overage: false,
      billableOverage: b.overage,
      overageUsd: "0",
    };
  }

  if (plan.overagePerReceiptMicroUsd == null) {
    // Free tier: hard stop. Never bill, never silently allow.
    return {
      allowed: false,
      code: "QUOTA_EXCEEDED",
      month,
      used: b.used,
      included,
      overage: false,
      billableOverage: b.overage,
      overageUsd: "0",
    };
  }

  b.used += 1;
  b.overage += 1;
  const microUsd = b.overage * plan.overagePerReceiptMicroUsd;
  writeState(statePath, state);
  return {
    allowed: true,
    code: "QUOTA_OVERAGE",
    month,
    used: b.used,
    included,
    overage: true,
    billableOverage: b.overage,
    overageUsd: (microUsd / 1_000_000).toFixed(6),
  };
}
