import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");

test("0XCON Stripe contract-snapshot PoC reference (synthetic) produces expected fail-closed decisions", () => {
  const r = spawnSync(process.execPath, [path.join(ROOT, "examples", "x402-0xcon-contract-snapshot", "run.mjs")], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 120000,
  });
  assert.equal(r.status, 0, r.stderr + "\n" + r.stdout);
  assert.match(r.stdout, /POC_REFERENCE_OK/);
  const jsonStart = r.stdout.indexOf("[");
  const jsonEnd = r.stdout.indexOf("]\nPOC_REFERENCE_OK");
  const summary = JSON.parse(r.stdout.slice(jsonStart, jsonEnd + 1));
  const byId = Object.fromEntries(summary.map(s => [s.caseId, s]));

  // delivery allowed once when confirmed+matched and not yet delivered
  assert.equal(byId["cs-01-confirmed-match-allow-once"].decision, "ALLOW");
  assert.match(byId["cs-01-confirmed-match-allow-once"].reason, /ALLOW_MATCHED_EVIDENCE_VERIFIED/);

  // webhook duplicate != delivery duplicate (both denied as no-op, but different reasons)
  assert.equal(byId["cs-02-duplicate-webhook-event"].decision, "DENY");
  assert.match(byId["cs-02-duplicate-webhook-event"].reason, /DUPLICATE_WEBHOOK_EVENT/);

  // settled but delivery already issued => deny duplicate delivery (separate from webhook dedupe)
  assert.equal(byId["cs-03-settled-but-delivery-already-issued"].decision, "DENY");
  assert.match(byId["cs-03-settled-but-delivery-already-issued"].reason, /DUPLICATE_DELIVERY/);

  // unknown / ambiguous / stale / evidence-intent-mismatch => fail closed
  assert.equal(byId["cs-04-missing-webhook-unknown"].decision, "HOLD");
  assert.match(byId["cs-04-missing-webhook-unknown"].reason, /HOLD_UNKNOWN_OR_CONFLICT/);
  assert.equal(byId["cs-05-interrupted-ambiguous"].decision, "HOLD");
  assert.match(byId["cs-05-interrupted-ambiguous"].reason, /HOLD_UNKNOWN_OR_CONFLICT/);
  assert.equal(byId["cs-06-stale-evidence"].decision, "HOLD");
  assert.match(byId["cs-06-stale-evidence"].reason, /HOLD_TEMPORAL_INVALID/);
  assert.equal(byId["cs-07-amount-mismatch"].decision, "HOLD");
  assert.match(byId["cs-07-amount-mismatch"].reason, /HOLD_EVIDENCE_INTENT_MISMATCH/);

  // settled but NOT delivered yet => allow one-time delivery (settlement != delivery)
  assert.equal(byId["cs-08-settled-delivery-not-issued-allow-once"].decision, "ALLOW");
  assert.match(byId["cs-08-settled-delivery-not-issued-allow-once"].reason, /ALLOW_MATCHED_EVIDENCE_VERIFIED/);

  // no unjustified retry / no second charge (deterministic)
  assert.equal(byId["cs-09-unjustified-retry-expired-auth"].decision, "HOLD");
  assert.match(byId["cs-09-unjustified-retry-expired-auth"].reason, /HOLD_AUTHORIZATION_EXPIRED/);
  assert.equal(byId["cs-10-settled-no-second-charge"].decision, "DENY");
  assert.match(byId["cs-10-settled-no-second-charge"].reason, /DENY_ALREADY_SETTLED_NO_SECOND_CHARGE/);

  // new negative controls (P0/P1 gap closures)
  assert.equal(byId["cs-11-evidence-intent-id-mismatch"].decision, "HOLD");
  assert.match(byId["cs-11-evidence-intent-id-mismatch"].reason, /HOLD_EVIDENCE_INTENT_MISMATCH/);
  assert.equal(byId["cs-12-unsigned-evidence"].decision, "HOLD");
  assert.match(byId["cs-12-unsigned-evidence"].reason, /HOLD_PROVENANCE_INVALID/);
  assert.equal(byId["cs-13-tampered-evidence-signature"].decision, "HOLD");
  assert.match(byId["cs-13-tampered-evidence-signature"].reason, /HOLD_PROVENANCE_INVALID/);
  assert.equal(byId["cs-14-duplicate-evidence-collection"].decision, "DENY");
  assert.match(byId["cs-14-duplicate-evidence-collection"].reason, /DENY_DUPLICATE_EVIDENCE_NO_RECOLLECTION/);
  assert.equal(byId["cs-15-persistent-identity-after-restart"].decision, "DENY");
  assert.match(byId["cs-15-persistent-identity-after-restart"].reason, /DENY_DUPLICATE_DELIVERY/);

  for (const row of summary) assert.equal(row.receiptVerified, true);

  // independent receipt verification (verify-poc.mjs re-derives everything from result.json alone)
  const v = spawnSync(process.execPath, [path.join(ROOT, "examples", "x402-0xcon-contract-snapshot", "verify-poc.mjs")], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 120000,
  });
  assert.equal(v.status, 0, v.stderr + "\n" + v.stdout);
  assert.match(v.stdout, /POCV_INDEPENDENT_OK/);
});
