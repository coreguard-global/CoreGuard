# G103 Free Pilot + Local Custody/Failover Simulation

## Delivered (free/local, runnable)
- Sign-only local service (private key never returned by API) using encrypted keystore: `scripts/signing-service.mjs` + `test/integrations/signing-service.test.mjs` (PASS).
- Restart/failover demo against same durable SQLite store: `scripts/failover-restart-demo.mjs` (PASS).
- Free self-serve pilot doc: `docs/pilot/FREE-SELF-SERVE-PILOT.md`.

## Honest status
- Paid customer/commercial validation: NOT_PROVEN.
- Managed KMS/HSM custody: NOT_BUILT/NOT_CONNECTED (local sign-only simulation only).
- Multi-region HA/consensus: NOT_BUILT (local restart simulation only).
- External security audit: NOT_PERFORMED.
