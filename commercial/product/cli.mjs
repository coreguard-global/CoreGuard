#!/usr/bin/env node
/**
 * CoreGuard Agent Guard CLI — plans · keygen · issue · verify-license · usage · self-check
 *
 * Boundary: offline commercial tooling. It never charges a card, never signs
 * or broadcasts a chain transaction, and never sends customer data anywhere.
 * Exit codes: 0 ok · 1 usage/operational error · 2 refused (invalid/expired
 * license or failed self-check).
 */

import { readFileSync, writeFileSync } from "node:fs";
import { listPlans, planFor, formatPlan, PILOT } from "./plans.mjs";
import { generateKeyPair, issueLicense, verifyLicense } from "./license.mjs";
import { listRails, railFor } from "./payments.mjs";
import { createOrder, confirmOrder, licenseOrder, getOrder, pilotOffer } from "./orders.mjs";

const args = process.argv.slice(2);
const cmd = args[0] ?? "help";

function flag(name, fallback = null) {
  const i = args.indexOf(`--${name}`);
  if (i < 0) return fallback;
  return args[i + 1] ?? fallback;
}
function has(name) {
  return args.includes(`--${name}`);
}
function readPem(flagName, envName) {
  const p = flag(flagName);
  if (p) return readFileSync(p, "utf8").replace(/\\n/g, "\n");
  const v = process.env[envName];
  if (v) return v.replace(/\\n/g, "\n");
  return null;
}

async function main() {
  if (cmd === "plans") {
    if (has("json")) {
      console.log(JSON.stringify({ plans: listPlans(), pilot: PILOT }, null, 2));
    } else {
      for (const p of listPlans()) console.log(formatPlan(p));
      console.log(`\nPilot  $${PILOT.feeUsd} fixed · ${PILOT.durationDays} days · 1 flow · public report`);
    }
    return 0;
  }

  if (cmd === "keygen") {
    const pair = generateKeyPair();
    const out = flag("out");
    if (out) {
      writeFileSync(out, JSON.stringify(pair, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
      console.log(`wrote key pair JSON to ${out} (keep it private; never commit it)`);
    } else {
      console.log(JSON.stringify(pair, null, 2));
    }
    return 0;
  }

  if (cmd === "issue") {
    const privateKeyPem = readPem("private-key", "COREGUARD_LICENSE_PRIVATE_KEY");
    if (!privateKeyPem) {
      console.error("error: provide --private-key <pem> or COREGUARD_LICENSE_PRIVATE_KEY");
      return 1;
    }
    const plan = flag("plan");
    const customerId = flag("customer");
    const days = Number(flag("days", "30"));
    const now = Number(flag("now", String(Math.floor(Date.now() / 1000))));
    if (!plan || !customerId || !Number.isFinite(days) || days <= 0) {
      console.error("usage: cli.mjs issue --plan <starter|pro|scale|enterprise|developer> --customer <id> --days <n> [--private-key <pem>] [--now <epoch>]");
      return 1;
    }
    const token = issueLicense({
      plan,
      customerId,
      expiresAtSeconds: Math.floor(now + days * 86400),
      nowSeconds: Math.floor(now),
      privateKeyPem,
      seats: Number(flag("seats", "1")),
    });
    console.log(token);
    return 0;
  }

  if (cmd === "verify-license") {
    const token = args[1] && !args[1].startsWith("--") ? args[1] : flag("token", "");
    const publicKeyPem = readPem("public-key", "COREGUARD_LICENSE_PUBLIC_KEY");
    if (!token || !publicKeyPem) {
      console.error("usage: cli.mjs verify-license <token> --public-key <pem>   (or COREGUARD_LICENSE_PUBLIC_KEY)");
      return 1;
    }
    const now = Number(flag("now", String(Math.floor(Date.now() / 1000))));
    const res = verifyLicense(token, { publicKeyPem, nowSeconds: Math.floor(now) });
    console.log(JSON.stringify(res, null, 2));
    return res.valid ? 0 : 2;
  }

  if (cmd === "pay-rails") {
    const rails = listRails();
    if (has("json")) console.log(JSON.stringify({ rails, pilot: pilotOffer() }, null, 2));
    else for (const r of rails) console.log(`${r.key.padEnd(9)} ${r.name.padEnd(26)} ${r.address}`);
    return 0;
  }

  if (cmd === "order") {
    const sub = args[1];
    const statePath = flag("state", "commercial/orders.json");
    if (sub === "create") {
      const order = createOrder({ statePath, customer: flag("customer"), plan: flag("plan"), nowSeconds: flag("now") });
      if (has("json")) console.log(JSON.stringify(order, null, 2));
      else {
        console.log(`ORDER ${order.orderId} · ${order.plan} · $${order.amountUsd}/mo · status ${order.status}`);
        console.log(`REFERENCE ${order.paymentReference} — include it in the payment memo / email`);
        for (const r of order.rails) console.log(`  ${r.name.padEnd(26)} ${r.address}`);
      }
      return 0;
    }
    if (sub === "status") {
      const order = getOrder({ statePath, orderId: flag("id") });
      if (!order) { console.error("order not found"); return 1; }
      console.log(JSON.stringify(order, null, 2));
      return 0;
    }
    if (sub === "confirm") {
      const order = confirmOrder({ statePath, orderId: flag("id") ?? args[2], chain: flag("chain"), txHash: flag("tx"), note: flag("note", "") });
      console.log(`CONFIRMED ${order.orderId} by ${order.paid.chainName} tx ${order.paid.txHash}`);
      return 0;
    }
    if (sub === "license") {
      const privateKeyPem = readPem("private-key", "COREGUARD_LICENSE_PRIVATE_KEY");
      if (!privateKeyPem) { console.error("error: provide --private-key or COREGUARD_LICENSE_PRIVATE_KEY"); return 1; }
      const order = licenseOrder({ statePath, orderId: flag("id") ?? args[2], privateKeyPem, days: Number(flag("days", "30")), nowSeconds: flag("now") });
      console.log(order.license.token);
      return 0;
    }
    console.error("usage: cli.mjs order <create|status|confirm|license> ...");
    return 1;
  }

  if (cmd === "self-check") {
    await import("./self-check.mjs");
    return null; // self-check sets its own exit code
  }

  if (cmd === "help" || cmd === "--help" || cmd === "-h") {
    console.log(
      [
        "CoreGuard Agent Guard — commercial CLI",
        "",
        "  plans [--json]                 list the published offer",
        "  keygen [--out <file>]          generate an Ed25519 license key pair (owner only)",
        "  issue --plan <p> --customer <id> --days <n>   issue a signed license token",
        "  verify-license <token> --public-key <pem>     verify offline (exit 0 valid, 2 refused)",
        "  pay-rails [--json]             list the crypto payment rails and addresses",
        "  order create --plan <p> --customer <email> [--state <file>]   create order + payment reference",
        "  order confirm --id <id> --chain <rail> --tx <hash>            owner-confirmed payment (after on-chain check)",
        "  order license --id <id> --days <n> [--private-key <pem>]      issue the signed license for a paid order",
        "  self-check                     run the deterministic self-check",
      ].join("\n")
    );
    return 0;
  }

  console.error(`unknown command: ${cmd}`);
  return 1;
}

const code = await main();
if (code !== null) process.exitCode = code;
