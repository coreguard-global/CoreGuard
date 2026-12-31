# Production Hardening Gaps (Open)

Status: OPEN. Not implemented. Production remains HOLD.

These items are listed as production hardening gaps. They are not built in this repository and no production claim is made.

## 1. Managed KMS / HSM

Status: NOT IMPLEMENTED.

Current state: reference key handling only. No managed KMS or HSM is integrated.

Needed before any production claim:
- Select a real KMS/HSM provider and sign an agreement.
- Define key hierarchy, rotation, revocation, audit, and recovery.
- Define what happens when the KMS/HSM is unavailable (fail-closed).
- Test key use and failure paths in the provider's real environment.

Boundary: an offline mock or reference module is not a managed HSM. Do not present one as such.

## 2. High-availability distributed storage

Status: NOT IMPLEMENTED.

Current state: the local evidence log uses SQLite WAL on a single node. It is not a distributed HA store.

Needed before any production claim:
- Define replication, failover, and consistency model.
- Define split-brain and stale-replica behavior.
- Define durability and backup/restore targets.
- Test failover with real independent nodes.

Boundary: single-node SQLite WAL is not multi-node HA. Reference tests do not prove production availability.

## 3. External penetration test

Status: NOT PERFORMED.

Current state: internal tests and adversarial suites only. No external third-party penetration test has been run.

Needed before any production claim:
- Choose an independent assessor.
- Agree scope, rules of engagement, and target revision.
- Run the assessment on a pinned revision.
- Track findings and fixes.

Boundary: internal adversarial tests are not an external penetration test. Do not call them an audit or certification.

## Next step

Pick one item and turn it into a scoped, funded work item with an owner, target revision, and acceptance criteria. Until then, all three stay OPEN and production stays HOLD.
