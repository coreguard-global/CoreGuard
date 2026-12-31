# ZK Leakage Service (CG-ZK/1 boundary service)

**Status:** reference service for checklist surfaces. **`VERIFIED != SAFE`.** The service exposes the binding-only envelope gate: `zkClaim=NONE`, `proofBackend=NOT_BUILT`, `l4Claimable=false`. A separate scoped range backend exists (`packages/zk-privacy/sigma-range.mjs`, `PRIVATE_SPENDING_LIMITS` only, self-reviewed) and is not consumed by this service; protocol status stays `RESEARCH`. Timing remains `NOT_MEASURED` here (no fabricated measurement).

## What it does
- Exposes CG-ZK/1 seal/verify over HTTP with fail-closed codes.
- Redacts configured sentinel values from service logs before emission.
- Records only fixed-allowlist metric labels (no value-derived/free-form labels).
- Stores optional record metadata with retention TTL and subject deletion/tombstone.
- Provides purge endpoint for expired records.
- Keeps audit entries for record put/delete/purge actions.

## What it does not claim
- Not a proof of absence of leaks.
- Not a ZK prover/verifier, not settlement/finality/safety proof.
- Not a complete production privacy platform by itself; deployment needs independent review, secret management, log pipeline controls, access control, backups, and legal retention policy.

## Run
```bash
node scripts/zk-leakage-service.mjs --port 8790 --host 127.0.0.1 --store ./zk-leakage.db --sentinels "SENTINEL_A,SENTINEL_B"
```

## Endpoints
- `GET /v1/health` - boundaries and explicit limits.
- `POST /v1/seal` - seal envelope; optional `store`, `subjectId`, `retentionDays`.
- `POST /v1/verify` - verify envelope; optional store.
- `GET /v1/metrics` - fixed-label metrics only.
- `GET /v1/audit` - audit entries.
- `GET /v1/records/:id` - record/tombstone/expired status.
- `POST /v1/subjects/:id/delete` - subject deletion/tombstone.
- `POST /v1/retention/purge` - purge expired records.

## Checklist mapping
| Checklist item | Service behavior | Boundary |
|---|---|---|
| No witness in logs | Sentinel-based redaction + final leak scan before log emit | Best-effort; configure sentinels/secrets; not proof of absence |
| No value-derived metric labels | Fixed allowlist labels/values only | Covers service metrics endpoint; external telemetry must also comply |
| No cross-request cache keyed by witness material | No witness cache implemented | Verify in deployment; code path has no witness cache |
| Retention policy | `retentionDays` per stored record, default/limits enforced | Policy/legal ownership outside code |
| Deletion path | `POST /v1/subjects/:id/delete` tombstones subject records | Downstream backups/log processors need separate process |
| Timing | Declared `NOT_MEASURED` | No fabricated measurement |
