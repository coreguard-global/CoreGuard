/**
 * CoreGuard Agent Guard — order & payment-reference ledger (CG-ORD/1).
 *
 * A deterministic bridge between a customer's crypto payment and a signed
 * license token, with zero payment-processor dependency:
 *
 *   order create   → deterministic order id + payment reference (memo) + amount
 *   (customer pays on-chain and emails the tx hash / invoice confirmation)
 *   order confirm  → owner records the checked tx hash; order becomes PAID
 *   order license  → owner issues the signed license for the paid order
 *
 * Honesty boundary: this module does NOT watch the chain and does NOT verify
 * a payment by itself. `confirm` is an owner-attested record of a payment the
 * owner checked on a block explorer. No card data, no private keys are stored.
 */

import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { planFor, PILOT } from "./plans.mjs";
import { railFor, PAYMENT_RAILS } from "./payments.mjs";
import { issueLicense } from "./license.mjs";

export const ORDERS_VERSION = "CG-ORD/1";
const ORDER_STATUSES = Object.freeze(["AWAITING_PAYMENT", "PAID", "LICENSED"]);

function nowOr(value) {
  if (value != null && Number.isFinite(Number(value))) return Math.floor(Number(value));
  return Math.floor(Date.now() / 1000);
}

/** Deterministic customer key: lowercased trimmed identifier (email or account id). */
export function customerKey(customer) {
  const c = String(customer ?? "").trim().toLowerCase();
  if (!c || c.length < 3) throw new Error("customer id/email is required (min 3 chars)");
  return c;
}

/** Deterministic payment reference shown to the customer and used as memo. */
export function paymentReference({ customer, plan }) {
  const c = customerKey(customer);
  const p = planFor(plan);
  if (!p) throw new Error(`unknown plan: ${plan}`);
  const digest = createHash("sha256").update(`cg-ref|${c}|${p.key}`, "utf8").digest("hex").slice(0, 8).toUpperCase();
  return `CG-${digest}`;
}

/** Deterministic order id (stable for the same customer+plan+day window). */
export function orderId({ customer, plan, nowSeconds }) {
  const c = customerKey(customer);
  const p = planFor(plan);
  if (!p) throw new Error(`unknown plan: ${plan}`);
  const day = new Date(nowOr(nowSeconds) * 1000).toISOString().slice(0, 10);
  const digest = createHash("sha256").update(`cg-order|${c}|${p.key}|${day}`, "utf8").digest("hex").slice(0, 10).toUpperCase();
  return `ORD-${digest}`;
}

function emptyBook() {
  return { version: ORDERS_VERSION, orders: {} };
}

function readBook(path) {
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8"));
    if (parsed && parsed.version === ORDERS_VERSION && parsed.orders && typeof parsed.orders === "object") return parsed;
  } catch {
    /* fresh */
  }
  return emptyBook();
}

function writeBook(path, book) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(book, null, 2) + "\n", "utf8");
  renameSync(tmp, path);
}

/**
 * Create (or return the existing) order for customer+plan.
 * The order lists every payment rail and the amount due in USD.
 */
export function createOrder({ statePath, customer, plan, nowSeconds }) {
  const p = planFor(plan);
  if (!p) throw new Error(`unknown plan: ${plan}`);
  const c = customerKey(customer);
  const now = nowOr(nowSeconds);
  const id = orderId({ customer: c, plan: p.key, nowSeconds: now });
  const book = readBook(statePath);
  if (book.orders[id]) return book.orders[id];

  const order = {
    version: ORDERS_VERSION,
    orderId: id,
    customer: c,
    plan: p.key,
    amountUsd: p.monthlyUsd,
    paymentReference: paymentReference({ customer: c, plan: p.key }),
    status: "AWAITING_PAYMENT",
    createdAtSeconds: now,
    paid: null,
    license: null,
    rails: PAYMENT_RAILS.map((r) => ({
      key: r.key,
      name: r.name,
      network: r.network,
      address: r.address,
      memoSupport: r.memoSupport,
    })),
    instructions:
      "Send the USD-equivalent amount in the chosen coin to its address, include the payment reference in the memo where supported (or email it with the tx hash). Amount in coin is confirmed by email at checkout because crypto rates move.",
    boundary: "Crypto payment is owner-confirmed after on-chain check; this tool never watches the chain or holds keys.",
  };
  book.orders[id] = order;
  writeBook(statePath, book);
  return order;
}

/**
 * Owner-attested payment confirmation. Records the tx hash the owner checked.
 * Idempotent: re-confirming the same order with the same tx returns the order.
 */
export function confirmOrder({ statePath, orderId: id, chain, txHash, nowSeconds, note = "" }) {
  if (!id) throw new Error("orderId is required");
  const rail = railFor(chain);
  if (!rail) throw new Error(`unknown payment rail: ${chain}`);
  if (!txHash || !/^[0-9a-fA-Fx:]{16,128}$/.test(String(txHash))) {
    throw new Error("a valid transaction hash is required (owner checks it on a block explorer first)");
  }
  const book = readBook(statePath);
  const order = book.orders[id];
  if (!order) throw new Error(`order not found: ${id}`);
  if (order.status === "PAID" || order.status === "LICENSED") {
    if (order.paid?.txHash === txHash && order.paid?.chain === rail.key) return order;
    throw new Error(`order ${id} is already ${order.status} by another transaction`);
  }
  order.status = "PAID";
  order.paid = { chain: rail.key, chainName: rail.name, txHash: String(txHash), confirmedAtSeconds: nowOr(nowSeconds), note };
  writeBook(statePath, book);
  return order;
}

/** Issue the signed license for a PAID order and mark it LICENSED. */
export function licenseOrder({ statePath, orderId: id, nowSeconds, privateKeyPem, days = 30 }) {
  if (!id) throw new Error("orderId is required");
  if (!privateKeyPem) throw new Error("privateKeyPem is required");
  const book = readBook(statePath);
  const order = book.orders[id];
  if (!order) throw new Error(`order not found: ${id}`);
  if (order.status === "LICENSED" && order.license?.token) return order;
  if (order.status !== "PAID") throw new Error(`order ${id} is not PAID (status ${order.status}) — confirm payment first`);
  const now = nowOr(nowSeconds);
  const token = issueLicense({
    plan: order.plan,
    customerId: order.customer,
    expiresAtSeconds: now + days * 86400,
    nowSeconds: now,
    privateKeyPem,
  });
  order.status = "LICENSED";
  order.license = { token, issuedAtSeconds: now, expiresAtSeconds: now + days * 86400, days };
  writeBook(statePath, book);
  return order;
}

/** Read-only lookup. */
export function getOrder({ statePath, orderId: id }) {
  return readBook(statePath).orders[id] ?? null;
}

/** Summary of the commercial pilot offer as an order-shaped object. */
export function pilotOffer() {
  return { ...PILOT, paymentReferencePrefix: "CG-PILOT", rails: PAYMENT_RAILS.map((r) => r.key) };
}

export function selfCheckStatuses() {
  return ORDER_STATUSES.length === 3;
}
