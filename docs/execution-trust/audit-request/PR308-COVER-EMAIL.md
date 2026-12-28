# Ready-to-send cover email

**Subject:** Request for independent security audit — CoreGuard PR #308 (pinned source)

Hello `[auditor name / firm]`,

We are requesting a fixed-scope independent security review of CoreGuard PR #308, **Independent Execution Trust Infrastructure**, pinned at commit `78569709818106c104dd155373c6bbd10175881f`. The review covers an offline Node.js/Python trust layer (atomic evidence log, same-inode locking, signed proof-carrying records, UNKNOWN resolution, independent verifier, local API, distributed replay fence), `EvidenceRegistryV4` source and tests, and related verifier/payment-assurance hardening changes in the same PR.

The package includes the full scope, 37 review questions, the complete 122-file manifest, reproduction commands, requested deliverables, and rules on claims. The work is **source only**: no contract has been deployed or broadcast, no customer pilot has been run, and no external security audit has been performed yet.

We are looking for:
- a written findings report with severity, affected file/line, proof of concept, and remediation guidance;
- `[optional: a retest after remediation]`;
- `[target start window]`, with `[budget range]`.

Review materials:
- PR: https://github.com/coreguard-global/CoreGuard/pull/308
- Audit request: `PR308-EXTERNAL-SECURITY-AUDIT-REQUEST.md`
- Scope manifest: `PR308-SCOPE-MANIFEST.json`

Please reply with availability, proposed effort and fee, any scope exclusions, and the name/signature of the reviewer who will sign the report.

Regards,
`[name]`
`[organization / legal entity]`
`[security contact email]`, `[phone optional]`
