# Key Lifecycle Runbook (Local Trust Store)

**Status:** PARTIAL / NOT_BUILT for production KMS/HSM.
This runbook covers the local JSON trust-store primitives shipped in-repo. It is NOT KMS/HSM integration, NOT HSM-backed signing, and NOT a production secrets-management system.

## What exists (real)
- `packages/agent-commerce/prod/key-lifecycle.mjs` — create/add/revoke/rotate/expire/resolve/export-anchors.
- `scripts/key-lifecycle.mjs` — CLI over a local JSON trust-store file (public keys only).
- Tests: `test/integrations/key-lifecycle.test.mjs`, `test/integrations/key-lifecycle-cli.test.mjs`.

## Commands
```text
node scripts/key-lifecycle.mjs init --store trust-store.json --tenant t1 --provider prov1
node scripts/key-lifecycle.mjs add --store trust-store.json --key-id k1 --pub k1.pub.pem
node scripts/key-lifecycle.mjs rotate --store trust-store.json --old k1 --new k2 --pub k2.pub.pem --overlap-until 2026-12-31T00:00:00Z
node scripts/key-lifecycle.mjs revoke --store trust-store.json --key-id k1 --reason compromised
node scripts/key-lifecycle.mjs resolve --store trust-store.json --key-id k2
node scripts/key-lifecycle.mjs export-anchors --store trust-store.json --out anchors.json
```

## Ops rules
- Never store private keys in the trust-store JSON.
- Rotate with overlap window; revoke compromised keys immediately.
- Export anchors for verification; keep store file under change control.
- Re-run key-lifecycle tests before trusting a changed store.

## NOT BUILT
- KMS/HSM key custody/signing.
- Automated rotation scheduler / secrets manager integration.
- Production access control / audit SIEM pipeline.
