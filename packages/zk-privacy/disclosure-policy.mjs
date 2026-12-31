/**
 * CG-ZK/1 — disclosure policy engine (GAP-DISCLOSURE).
 *
 * WHAT THIS IS
 *   The deterministic resolver described in `spec/zk-privacy-modes.md`:
 *
 *     resolveDisclosure({ policy, role, family, mode, operation })
 *       -> DisclosureSet (sorted disclosures + recorded denials + digest)
 *
 *   A policy is DATA, not scattered code paths. Resolution is a pure function:
 *   the same inputs produce the same set on every machine, which is what makes
 *   a disclosure auditable by a third party.
 *
 * BOUNDARY (read before quoting this module)
 *   This engine decides WHO MAY SEE WHAT. It is not a proof backend and it does
 *   not make a `PREDICATE` disclosure true: without a circuit, prover and
 *   verifier, a predicate is an assertion by the data holder. The engine hides
 *   no data by itself either — it produces the set the envelope must carry, and
 *   `sealEnvelope` digests that set so it cannot be widened after sealing.
 *
 * Rules enforced here (spec/zk-privacy-modes.md §3):
 *   1. Default deny: an unlisted role gets nothing.
 *   2. Predicates are exact strings; `spend <= limit` and `spend < limit` are
 *      different disclosures.
 *   3. Forms are monotone downward only: a role may receive a more private form
 *      than another role, never a less private one than the policy's default
 *      ceiling for that field.
 *   4. Mode is not a role: switching the mode never grants anything the policy
 *      did not authorize, and FULL_PRIVATE_EXECUTION caps every disclosed form
 *      at COMMITMENT (the public claim predicate stays public by protocol).
 *   5. Every denial is recorded with the rule id that denied it.
 */

import { canonicalJson, taggedDigest, getProofFamily, getPrivacyMode, PROOF_FAMILY_IDS, PRIVACY_MODE_IDS } from "./index.mjs";

export const DISCLOSURE_POLICY_SCHEMA = "CG-ZK/1/disclosure-policy/0.1";
export const POLICY_DIGEST_TAG = "CG-ZK/1/disclosure-policy";

export const DISCLOSURE_ROLES = Object.freeze([
  "OWNER",
  "COUNTERPARTY",
  "ACCOUNTANT",
  "AUDITOR",
  "AUDITOR_REVIEWER",
  "NETWORK",
  "CORE_GUARD",
  "REGULATOR",
]);

/** Ordered from least revealing to most revealing. */
export const DISCLOSURE_FORM_ORDER = Object.freeze(["ABSENT", "COMMITMENT", "RANGE", "PREDICATE", "RAW"]);

const FORM_RANK = Object.freeze(Object.fromEntries(DISCLOSURE_FORM_ORDER.map((f, i) => [f, i])));

/** Forms allowed under FULL_PRIVATE_EXECUTION (everything except the claim predicate). */
const FULL_PRIVATE_ALLOWED_FORMS = new Set(["ABSENT", "COMMITMENT"]);

/** The one field every mode keeps public by protocol: the claim predicate. */
export const PUBLIC_CLAIM_FIELD = "claimPredicate";

const RULE_FIELDS = new Set(["field", "form", "predicate", "scope"]);
const RULE_SCOPES = new Set(["per-operation", "per-period", "per-counterparty"]);

const isPlainObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

/**
 * Validate a policy document. Returns `{ ok, errors }`; never throws.
 * The policy is rejected unless `default` is literally "DENY".
 */
export function validatePolicy(policy) {
  const errors = [];
  if (!isPlainObject(policy)) return { ok: false, errors: ["policy must be an object"] };
  for (const key of Object.keys(policy)) {
    if (!["schema", "version", "family", "roles", "jurisdictions", "default"].includes(key)) {
      errors.push(`unknown policy key: ${key}`);
    }
  }
  if (policy.schema !== undefined && policy.schema !== DISCLOSURE_POLICY_SCHEMA) {
    errors.push(`policy.schema must be ${DISCLOSURE_POLICY_SCHEMA}`);
  }
  if (typeof policy.version !== "string" || policy.version.trim().length === 0) {
    errors.push("policy.version must be a non-empty string");
  }
  if (policy.family !== undefined && !PROOF_FAMILY_IDS.includes(policy.family)) {
    errors.push(`policy.family is not a registered CG-ZK/1 proof family: ${policy.family}`);
  }
  if (policy.default !== "DENY") errors.push('policy.default must be "DENY"; allow-by-default is never permitted');
  if (!isPlainObject(policy.roles)) {
    errors.push("policy.roles must be an object keyed by role");
    return { ok: false, errors };
  }

  const checkRuleList = (list, where) => {
    if (!Array.isArray(list)) {
      errors.push(`${where} must be an array of rules`);
      return;
    }
    const seen = new Map();
    list.forEach((rule, index) => {
      const at = `${where}[${index}]`;
      if (!isPlainObject(rule)) {
        errors.push(`${at} must be an object`);
        return;
      }
      for (const key of Object.keys(rule)) {
        if (!RULE_FIELDS.has(key)) errors.push(`${at} has unknown key: ${key}`);
      }
      if (typeof rule.field !== "string" || rule.field.trim().length === 0) {
        errors.push(`${at}.field must be a non-empty string`);
      }
      if (!DISCLOSURE_FORM_ORDER.includes(rule.form)) {
        errors.push(`${at}.form must be one of ${DISCLOSURE_FORM_ORDER.join("|")}`);
      }
      if (rule.form === "PREDICATE" && (typeof rule.predicate !== "string" || rule.predicate.trim().length === 0)) {
        errors.push(`${at} is PREDICATE and must carry an exact predicate string`);
      }
      if (rule.predicate !== undefined && rule.form !== "PREDICATE") {
        errors.push(`${at}.predicate is only meaningful with form PREDICATE`);
      }
      if (rule.scope !== undefined && !RULE_SCOPES.has(rule.scope)) {
        errors.push(`${at}.scope must be one of ${[...RULE_SCOPES].join("|")}`);
      }
      if (typeof rule.field === "string") {
        if (seen.has(rule.field)) {
          errors.push(`${where} defines field "${rule.field}" more than once (rules ${seen.get(rule.field)} and ${index}); two rules for one field are ambiguous`);
        } else {
          seen.set(rule.field, index);
        }
      }
    });
  };

  for (const [role, rules] of Object.entries(policy.roles)) {
    const normalized = String(role).toUpperCase();
    if (!DISCLOSURE_ROLES.includes(normalized)) {
      errors.push(`unknown role: ${role}`);
      continue;
    }
    checkRuleList(rules, `roles.${normalized}`);
  }

  if (policy.jurisdictions !== undefined) {
    if (!isPlainObject(policy.jurisdictions)) {
      errors.push("policy.jurisdictions must be an object keyed by jurisdiction code");
    } else {
      for (const [code, roles] of Object.entries(policy.jurisdictions)) {
        if (!/^[A-Z0-9_-]{2,16}$/.test(code)) {
          errors.push(`jurisdiction code is malformed: ${code}`);
          continue;
        }
        if (!isPlainObject(roles)) {
          errors.push(`jurisdictions.${code} must be an object keyed by role`);
          continue;
        }
        for (const [role, rules] of Object.entries(roles)) {
          const normalized = String(role).toUpperCase();
          if (!DISCLOSURE_ROLES.includes(normalized)) {
            errors.push(`jurisdictions.${code}: unknown role: ${role}`);
            continue;
          }
          checkRuleList(rules, `jurisdictions.${code}.${normalized}`);
        }
      }
    }
  }

  return { ok: errors.length === 0, errors };
}

/** Digest of a policy document — usable as `domain.policyHash` in an envelope. */
export function policyDigest(policy) {
  return taggedDigest(POLICY_DIGEST_TAG, policy);
}

const sortRules = (rules) => [...rules].sort((a, b) => (a.field < b.field ? -1 : a.field > b.field ? 1 : 0));

/**
 * Resolve one role's disclosure set.
 *
 * @param {object}   input.policy      validated policy document
 * @param {string}   input.role        one of DISCLOSURE_ROLES (case-insensitive)
 * @param {string}   input.family      one of PROOF_FAMILY_IDS
 * @param {string}   input.mode        one of PRIVACY_MODE_IDS
 * @param {object}   input.operation   { fields?: string[], jurisdiction?: string, scope?: string }
 * @returns {{ok: true, schema, role, family, mode, policyVersion, policyDigest,
 *            disclosures, denials, digest} | {ok: false, code, reason}}
 */
export function resolveDisclosure({ policy, role, family, mode, operation } = {}) {
  const validation = validatePolicy(policy);
  if (!validation.ok) {
    return { ok: false, code: "POLICY_INVALID", reason: validation.errors.join("; ") };
  }
  if (!getProofFamily(family)) {
    return { ok: false, code: "FAMILY_UNKNOWN", reason: `proofFamily is not registered: ${family ?? "(missing)"}` };
  }
  if (!getPrivacyMode(mode)) {
    return { ok: false, code: "PRIVACY_MODE_UNKNOWN", reason: `privacyMode is not registered: ${mode ?? "(missing)"}` };
  }
  if (policy.family !== undefined && policy.family !== family) {
    return { ok: false, code: "POLICY_FAMILY_MISMATCH", reason: `policy is bound to ${policy.family}, not ${family}` };
  }
  const normalizedRole = typeof role === "string" ? role.toUpperCase() : "";
  if (!operation || !isPlainObject(operation)) {
    return { ok: false, code: "OPERATION_INVALID", reason: "operation must be an object" };
  }
  const fields = operation.fields === undefined ? null : operation.fields;
  if (fields !== null && (!Array.isArray(fields) || fields.some((f) => typeof f !== "string" || f.length === 0))) {
    return { ok: false, code: "OPERATION_INVALID", reason: "operation.fields must be an array of non-empty field names" };
  }
  if (operation.jurisdiction !== undefined && (typeof operation.jurisdiction !== "string" || operation.jurisdiction.length === 0)) {
    return { ok: false, code: "OPERATION_INVALID", reason: "operation.jurisdiction must be a non-empty string" };
  }

  const denials = [];
  const resolved = new Map();
  const familySpec = getProofFamily(family);

  const rulesFor = (container, where) => {
    if (!isPlainObject(container)) return [];
    const key = Object.keys(container).find((r) => r.toUpperCase() === normalizedRole);
    if (!key) return [];
    const rules = container[key];
    if (!Array.isArray(rules)) return [];
    return rules.map((rule) => ({ ...rule, ruleId: `${where}.${key}.${rule.field}` }));
  };

  // 1. Role rules from the base policy.
  for (const rule of rulesFor(policy.roles, "policy.roles")) {
    resolved.set(rule.field, rule);
  }
  // 2. Jurisdiction rules are additive and may only tighten an existing rule.
  if (operation.jurisdiction && isPlainObject(policy.jurisdictions)) {
    const code = Object.keys(policy.jurisdictions).find((c) => c.toUpperCase() === operation.jurisdiction.toUpperCase());
    if (code) {
      for (const rule of rulesFor(policy.jurisdictions[code], `policy.jurisdictions.${code}`)) {
        const existing = resolved.get(rule.field);
        if (!existing) {
          resolved.set(rule.field, rule);
        } else if (FORM_RANK[rule.form] <= FORM_RANK[existing.form]) {
          resolved.set(rule.field, rule);
        } else {
          // A jurisdiction rule may not widen what the base policy already limited.
          denials.push({
            field: rule.field,
            ruleId: rule.ruleId,
            code: "JURISDICTION_WIDENING_REFUSED",
            reason: `jurisdiction rule would widen ${existing.form} to ${rule.form}`,
          });
        }
      }
    }
  }

  // 3. Mode caps. Mode never grants; it can only tighten.
  const capFor = (field, rule) => {
    if (mode !== "FULL_PRIVATE_EXECUTION") return { form: rule.form, ruleId: rule.ruleId };
    if (field === PUBLIC_CLAIM_FIELD) return { form: rule.form, ruleId: rule.ruleId };
    if (FULL_PRIVATE_ALLOWED_FORMS.has(rule.form)) return { form: rule.form, ruleId: rule.ruleId };
    return null;
  };

  // 4. Default deny for every requested field; when no field list is supplied,
  //    the policy's own rule fields are the universe (and absent roles get none).
  const fieldUniverse = fields !== null
    ? [...new Set(fields)].sort()
    : [...new Set([...resolved.keys()])].sort();

  const disclosures = [];
  for (const field of fieldUniverse) {
    if (normalizedRole === "" || !DISCLOSURE_ROLES.includes(normalizedRole)) {
      denials.push({ field, ruleId: null, code: "ROLE_UNKNOWN", reason: `role ${JSON.stringify(role)} is not a policy role` });
      continue;
    }
    const rule = resolved.get(field);
    if (!rule) {
      denials.push({ field, ruleId: `policy.roles.${normalizedRole}.${field}`, code: "DEFAULT_DENY", reason: "no rule grants this field to this role" });
      continue;
    }
    if (rule.scope !== undefined && operation.scope !== undefined && rule.scope !== operation.scope) {
      denials.push({ field, ruleId: rule.ruleId, code: "SCOPE_MISMATCH", reason: `rule scope ${rule.scope} does not cover operation scope ${operation.scope}` });
      continue;
    }
    if (rule.form === "ABSENT") {
      denials.push({ field, ruleId: rule.ruleId, code: "RULE_ABSENT", reason: "policy denies this field to this role" });
      continue;
    }
    const capped = capFor(field, rule);
    if (!capped) {
      denials.push({ field, ruleId: rule.ruleId, code: "MODE_CANNOT_DISCLOSE", reason: `${mode} caps non-claim disclosures at COMMITMENT; policy rule ${rule.form} was refused` });
      continue;
    }
    const entry = { role: normalizedRole, field, form: capped.form };
    if (capped.form === "PREDICATE") entry.predicate = rule.predicate;
    if (rule.scope !== undefined) entry.scope = rule.scope;
    disclosures.push(entry);
  }

  // 5. Adaptive privacy requires a non-empty resolved set; an empty set would
  //    silently be full privacy with no policy decision behind it.
  if (mode === "ADAPTIVE_PRIVACY" && disclosures.length === 0) {
    denials.push({ field: "*", ruleId: null, code: "ADAPTIVE_EMPTY", reason: "adaptive privacy requires at least one policy-authorized disclosure" });
  }

  disclosures.sort((a, b) => (a.field < b.field ? -1 : a.field > b.field ? 1 : 0));
  denials.sort((a, b) => (a.field < b.field ? -1 : a.field > b.field ? 1 : (a.code < b.code ? -1 : a.code > b.code ? 1 : 0)));

  const body = {
    schema: DISCLOSURE_POLICY_SCHEMA,
    role: normalizedRole || null,
    family,
    mode,
    policyVersion: policy.version,
    policyDigest: policyDigest(policy),
    familyMustNotReveal: [...familySpec.mustNotReveal],
    disclosures,
    denials,
  };
  const digest = taggedDigest("CG-ZK/1/disclosure-set", body);
  return { ok: true, ...body, digest };
}

/** True only when no rule in the resolved set can reveal a must-not-reveal field as RAW. */
export function disclosureLeakCheck(resolved) {
  if (!resolved || !Array.isArray(resolved.disclosures)) return { ok: false, violations: [{ field: "", reason: "resolved set is missing" }] };
  const violations = [];
  for (const entry of resolved.disclosures) {
    if (entry.form === "RAW" && /^(amount|counterparty|identity|principalIdentity|agentIdentity|wallet|spend|limit|value|budget)$/i.test(entry.field)) {
      violations.push({ field: entry.field, reason: "RAW disclosure of a witness-class field" });
    }
  }
  return { ok: violations.length === 0, violations };
}
