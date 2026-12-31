# Free Self-Serve Pilot (Zero Cost)

**Status:** free/local self-serve kit. **Paid customer/commercial validation: NOT_PROVEN** until a real prospect runs it and provides signed/dated acceptance (paid or unpaid).

## No-money path (local)
Prereqs: Node.js (already required by repo). No cloud account. No paid DB. No paid KMS.

```text
npm ci
node scripts/aer1-reciprocal.mjs --out interop/aer1-reciprocal/latest-run
node scripts/pilot-dry-run.mjs --out artifacts/pilot-dry-run
node scripts/failover-restart-demo.mjs --out artifacts/failover-demo
node --test test/integrations/replay-ledger-service.test.mjs test/integrations/signing-service.test.mjs
```

## What this proves (scoped)
- AER-1 reciprocal fixtures + corpus check run locally.
- Networked single-node replay ledger accepts once and replays as ALREADY_APPLIED across HTTP clients.
- Restart/failover simulation (same durable store) preserves replay protection.
- Local sign-only service signs without exposing private key via API.

## What this does NOT prove
- No paid customer/commercial validation.
- No production multi-region HA/consensus.
- No managed KMS/HSM custody.
- No independent security audit.

## Free "real-ish" options (when ready)
- Hosting: local machine / free-tier VM (single node only) — still NOT HA.
- KMS alternative (free/local): this repo's encrypted keystore + sign-only service; a SoftHSM/PKCS#11-shaped simulation adapter exists in `examples/key-management-resilience/softhsm-pkcs11-provider.mjs` (simulation only; not a physical HSM; real SoftHSM2 not executed).
- HA/consensus: needs real multi-node deployment; can be simulated locally only (this repo). Real managed multi-region costs infra money.
