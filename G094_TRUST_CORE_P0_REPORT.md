# G094 - Trust-Core P0 Report (Incremental)

## Baseline
- main: `2d8f2238499591d2ebf2bd69c3f47e7419fa1ef6`

## Executed this wave (evidence)
- `test/integrations/control-plane-multiprocess-adversarial.test.mjs` PASS (4 processes x 20 mutations, no lost updates/corruption).
- `test/integrations/control-plane-lock-adversarial.test.mjs` PASS (owner-token foreign lock preserved; live PID prevents stale-break by age alone).

## Existing evidence (from code/tests)
- Atomic acceptance tx + crash-hook tests exist (g070/g073/g075 suites) but need direct named acceptance coverage consolidation and full run record.
- Recovery tests exist (`test/recovery/recovery.test.js`).
- v2 lifecycle/evidence tests exist.

## Remaining P0 gaps
- Atomic acceptance direct adversarial suite consolidation and M-001 durable-audit limitation handling.
- Lock replacement TOCTOU / inode-change race injection.
- Crash during critical section / disk-full / partial write for JSON store.
- Full regression certificate on clean candidate SHA (not completed in-session).

## Claims
No production-readiness or distributed exactly-once claim.
