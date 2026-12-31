/**
 * CG-ZK/1 disclosure policy engine — GAP-DISCLOSURE contract.
 *
 * The engine decides who may see what. These tests hold it to the six rules in
 * `spec/zk-privacy-modes.md` §3: default deny, exact predicates, monotone-down
 * forms, mode is not a role, recorded denials, and deterministic resolution.
 */
import test from "node:test";
import assert from "node:assert/strict";

import {
  DISCLOSURE_ROLES,
  DISCLOSURE_FORM_ORDER,
  POLICY_DIGEST_TAG,
  policyDigest,
  resolveDisclosure,
  validatePolicy,
  disclosureLeakCheck,
} from "../../packages/zk-privacy/disclosure-policy.mjs";

const POLICY = Object.freeze({
  schema: "CG-ZK/1/disclosure-policy/0.1",
  version: "2026.1",
  default: "DENY",
  roles: {
    OWNER: [
      { field: "amount", form: "RAW" },
      { field: "counterparty", form: "RAW" },
      { field: "policyHash", form: "RAW" },
      { field: "receiptCommitment", form: "RAW" },
      { field: "claimPredicate", form: "RAW" },
    ],
    ACCOUNTANT: [
      { field: "amount", form: "PREDICATE", predicate: "amount <= limit" },
      { field: "counterparty", form: "PREDICATE", predicate: "counterparty in approved-allow-list" },
      { field: "policyHash", form: "COMMITMENT" },
      { field: "receiptCommitment", form: "COMMITMENT" },
      { field: "claimPredicate", form: "RAW" },
    ],
    AUDITOR: [
      { field: "amount", form: "ABSENT" },
      { field: "counterparty", form: "ABSENT" },
      { field: "policyHash", form: "COMMITMENT" },
      { field: "receiptCommitment", form: "COMMITMENT" },
      { field: "claimPredicate", form: "RAW" },
    ],
  },
});

const resolve = (over = {}) => resolveDisclosure({
  policy: POLICY,
  role: "ACCOUNTANT",
  family: "PRIVATE_SPENDING_LIMITS",
  mode: "SELECTIVE_PRIVACY",
  operation: { fields: ["amount", "counterparty", "policyHash", "receiptCommitment", "claimPredicate"] },
  ...over,
});

test("policy: validation rejects an allow-by-default policy and malformed rules", () => {
  assert.equal(validatePolicy(POLICY).ok, true);
  assert.equal(validatePolicy({ ...POLICY, default: "ALLOW" }).ok, false);
  assert.equal(validatePolicy({ ...POLICY, roles: { ...POLICY.roles, ACCOUNTANT: [{ field: "amount", form: "PREDICATE" }] } }).ok, false, "PREDICATE without an exact string");
  assert.equal(validatePolicy({ ...POLICY, roles: { ...POLICY.roles, NOBODY: [] } }).ok, false, "unknown role");
  assert.equal(validatePolicy({ ...POLICY, roles: { ...POLICY.roles, ACCOUNTANT: [{ field: "amount", form: "RAW" }, { field: "amount", form: "ABSENT" }] } }).ok, false, "two rules for one field are ambiguous");
  assert.equal(validatePolicy({ ...POLICY, roles: { ...POLICY.roles, AUDITOR: [{ field: "amount", form: "RAW", predicate: "x" }] } }).ok, false, "predicate on non-predicate form");
  assert.deepEqual(DISCLOSURE_ROLES.length, 8);
  assert.equal(DISCLOSURE_FORM_ORDER[0], "ABSENT");
});

test("resolution: the worked example resolves per role and records every denial", () => {
  const accountant = resolve();
  assert.equal(accountant.ok, true);
  assert.deepEqual(accountant.disclosures.map((d) => [d.field, d.form, d.predicate ?? null]), [
    ["amount", "PREDICATE", "amount <= limit"],
    ["claimPredicate", "RAW", null],
    ["counterparty", "PREDICATE", "counterparty in approved-allow-list"],
    ["policyHash", "COMMITMENT", null],
    ["receiptCommitment", "COMMITMENT", null],
  ]);
  assert.equal(accountant.denials.length, 0);

  const auditor = resolve({ role: "AUDITOR" });
  assert.deepEqual(auditor.disclosures.map((d) => [d.field, d.form]), [
    ["claimPredicate", "RAW"],
    ["policyHash", "COMMITMENT"],
    ["receiptCommitment", "COMMITMENT"],
  ]);
  assert.equal(auditor.denials.filter((d) => d.code === "RULE_ABSENT").length, 2, "ABSENT rules are recorded as denials with their rule id");
  for (const denial of auditor.denials) assert.ok(denial.ruleId && denial.ruleId.startsWith("policy.roles.AUDITOR."));
});

test("default deny: an unlisted role gets nothing, and the denial names the missing rule", () => {
  const r = resolve({ role: "REGULATOR" });
  assert.equal(r.ok, true);
  assert.deepEqual(r.disclosures, []);
  assert.equal(r.denials.length, 5);
  for (const d of r.denials) {
    assert.equal(d.code, "DEFAULT_DENY");
    assert.equal(d.ruleId, `policy.roles.REGULATOR.${d.field}`);
  }
  const unknown = resolve({ role: "WIZARD" });
  assert.deepEqual(unknown.disclosures, []);
  assert.ok(unknown.denials.every((d) => d.code === "ROLE_UNKNOWN"));
});

test("mode is not a role: FULL_PRIVATE_EXECUTION caps RAW/PREDICATE rules and never grants", () => {
  const owner = resolve({ role: "OWNER", mode: "FULL_PRIVATE_EXECUTION" });
  assert.deepEqual(owner.disclosures.map((d) => [d.field, d.form]), [["claimPredicate", "RAW"]], "only the protocol-public claim predicate survives the cap");
  const capped = owner.denials.filter((d) => d.code === "MODE_CANNOT_DISCLOSE");
  assert.equal(capped.length, 4);
  assert.ok(capped.every((d) => d.ruleId.startsWith("policy.roles.OWNER.")));

  const auditor = resolve({ role: "AUDITOR", mode: "FULL_PRIVATE_EXECUTION" });
  assert.deepEqual(auditor.disclosures.map((d) => [d.field, d.form]), [
    ["claimPredicate", "RAW"],
    ["policyHash", "COMMITMENT"],
    ["receiptCommitment", "COMMITMENT"],
  ]);
});

test("adaptive privacy: empty resolved set is refused, not silently private", () => {
  const empty = resolve({ role: "GUEST", mode: "ADAPTIVE_PRIVACY" });
  assert.equal(empty.ok, true);
  assert.ok(empty.denials.some((d) => d.code === "ADAPTIVE_EMPTY"));
  const full = resolve({ mode: "ADAPTIVE_PRIVACY" });
  assert.ok(full.disclosures.length > 0);
  assert.equal(full.denials.some((d) => d.code === "ADAPTIVE_EMPTY"), false);
});

test("predicates are exact strings: two different operators are two different sets", () => {
  const strict = {
    ...POLICY,
    version: "2026.2",
    roles: { ...POLICY.roles, ACCOUNTANT: [{ field: "amount", form: "PREDICATE", predicate: "amount < limit" }] },
  };
  const a = resolve({ policy: strict, operation: { fields: ["amount"] } });
  const b = resolve({ operation: { fields: ["amount"] } });
  assert.equal(a.disclosures[0].predicate, "amount < limit");
  assert.equal(b.disclosures[0].predicate, "amount <= limit");
  assert.notEqual(a.digest, b.digest);
  assert.notEqual(policyDigest(strict), policyDigest(POLICY));
});

test("jurisdictions may tighten but never widen a base rule", () => {
  const policy = {
    ...POLICY,
    jurisdictions: {
      EU: {
        ACCOUNTANT: [
          { field: "counterparty", form: "COMMITMENT" },
          { field: "amount", form: "RAW" },
        ],
      },
    },
  };
  assert.equal(validatePolicy(policy).ok, true);
  const eu = resolve({ policy, operation: { fields: ["amount", "counterparty"], jurisdiction: "EU" } });
  assert.deepEqual(eu.disclosures.map((d) => [d.field, d.form]), [
    ["amount", "PREDICATE"],
    ["counterparty", "COMMITMENT"],
  ], "EU tightens counterparty and the RAW widening for amount is refused");
  assert.ok(eu.denials.some((d) => d.code === "JURISDICTION_WIDENING_REFUSED" && d.field === "amount"));
  // Without the jurisdiction the base policy applies unchanged.
  const base = resolve({ policy, operation: { fields: ["amount", "counterparty"] } });
  assert.deepEqual(base.disclosures.map((d) => [d.field, d.form]), [
    ["amount", "PREDICATE"],
    ["counterparty", "PREDICATE"],
  ]);
});

test("determinism: same inputs give byte-identical output; policy digest is stable", () => {
  const a = resolve();
  const b = resolve();
  assert.equal(a.digest, b.digest);
  assert.equal(a.digest, b.digest.replace(a.digest, resolve().digest));
  assert.equal(a.policyDigest, policyDigest(POLICY));
  assert.match(a.policyDigest, /^sha256:[0-9a-f]{64}$/);
  assert.ok(POLICY_DIGEST_TAG.startsWith("CG-ZK/1/"));
  // Field order in the request does not change the set.
  const reversed = resolve({ operation: { fields: ["claimPredicate", "receiptCommitment", "policyHash", "counterparty", "amount"] } });
  assert.equal(reversed.digest, a.digest);
});

test("negative controls: unknown family/mode, bound policy family mismatch, and leak check", () => {
  assert.equal(resolve({ family: "PRIVATE_WHATEVER" }).code, "FAMILY_UNKNOWN");
  assert.equal(resolve({ mode: "MAX_PRIVACY" }).code, "PRIVACY_MODE_UNKNOWN");
  assert.equal(resolve({ policy: { ...POLICY, family: "PRIVATE_AGENT_AUTHORIZATION" } }).code, "POLICY_FAMILY_MISMATCH");
  assert.equal(resolve({ policy: { ...POLICY, default: "ALLOW" } }).code, "POLICY_INVALID");
  // A RAW rule for a witness-class field is flagged by the leak check.
  const leaky = resolve({ role: "OWNER", operation: { fields: ["amount"] } });
  assert.equal(disclosureLeakCheck(leaky).ok, false);
  // And the resolved set carries no witness values at all — only forms.
  const json = JSON.stringify(resolve());
  assert.equal(json.includes("918273"), false);
  assert.equal(/\b(amount|spend)\s*[:=]\s*\d/.test(json), false);
});
