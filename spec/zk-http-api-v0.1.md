# CG-ZK/1 HTTP surface v0.1

**Status:** IMPLEMENTED AS REFERENCE PRODUCTION SURFACE · **zkClaim:** NONE · **proofBackend:** NOT_BUILT · **reviewStatus:** ABSENT

The reference implementation is `packages/zk-privacy/service/api.mjs`, with SQLite storage in `packages/zk-privacy/service/api-store.mjs`, TLS configuration in `packages/zk-privacy/service/tls.mjs`, and a CLI wrapper at `scripts/zk-api-stub.mjs`. The script path is historical; the surface now has bearer API-key authentication, SQLite persistence, key lifecycle with rotation via CLI and an authenticated HTTP admin route, tenant isolation, per-key rate limits, retention, subject deletion and optional in-process TLS.

The review gate is explicit: `zkClaim` stays `NONE`, `proofBackend` stays `NOT_BUILT` and `l4Claimable` stays `false` until an independent review exists (`GAP-REVIEW`). No code path in this surface can return another value for `zkClaim` or upgrade a verdict above `NOT_PROVEN`.

## Operations

### GET /v1/health (public)

Returns the scope, not a capability. It is the only unauthenticated data-free probe.

```json
{
  "protocol": "CG-ZK/1",
  "protocolVersion": "0.1",
  "status": "RESEARCH",
  "zkClaim": "NONE",
  "proofBackend": "NOT_BUILT",
  "l4Claimable": false,
  "reviewStatus": "ABSENT",
  "auth": "bearer-api-key",
  "tenantIsolation": "enforced-per-key",
  "transport": "http",
  "tls": null,
  "persistence": "sqlite",
  "rateLimit": { "windowSeconds": 60, "maxRequestsPerKey": 60 },
  "operations": ["POST /v1/seal", "POST /v1/verify", "POST /v1/admin/keys/:keyId/rotate"],
  "families": ["PRIVATE_EXECUTION_VERIFICATION", "PRIVATE_SPENDING_LIMITS", "PRIVATE_AGENT_AUTHORIZATION"],
  "privacyModes": ["SELECTIVE_PRIVACY", "FULL_PRIVATE_EXECUTION", "ADAPTIVE_PRIVACY"],
  "proofSystems": ["GROTH16", "PLONK_HALO2", "STARK", "SIGMA_PSL_MODP14"],
  "limits": ["..."]
}
```

### Authentication, keys and rate limits

Every operation except `GET /v1/health` and the unknown-route `404` requires `Authorization: Bearer <apiKey>`.

- **Keys:** API keys authenticate callers. They are not signing keys: sealing binds a claim, it does not sign a proof or prove authorship. Keys are created with scopes from `seal`, `verify`, `read`, `delete`, `admin`, an optional expiry and a per-key rate limit. Each key belongs to exactly one tenant. The plaintext key is returned once at creation; only a tagged SHA-256 hash is stored. Revocation is persisted and effective immediately.
- **Tenant isolation:** every seal, verification, record read, verification read, and subject deletion is scoped to the authenticated key's tenant. Another tenant's record or verification ID returns `404 NOT_FOUND`; another tenant's subject deletion returns `deletedCount: 0`. Key listings, revocation, and rotation are scoped to the admin tenant. A key cannot read, delete, revoke, or rotate another tenant's data or keys.
- **HTTP key administration:** `POST /v1/admin/keys/:keyId/rotate` requires the `admin` scope. It is scoped to the authenticated key's tenant: a key in another tenant returns `404 NOT_FOUND` and stays unchanged. The replacement keeps the target key's tenant, scopes, rate limit and expiry. The old key is revoked immediately by default, or expires after a bounded `graceSeconds` window (0..2592000).
- **Key CLI:**
  - `node scripts/zk-api-stub.mjs --store <path> --create-key --label <name> [--tenant <id>] [--scopes seal,verify,read,delete] [--rate-limit 60] [--expires-days 90]`
  - `node scripts/zk-api-stub.mjs --store <path> --list-keys [--tenant <id>]` (never returns keys or hashes)
  - `node scripts/zk-api-stub.mjs --store <path> --revoke-key <keyId> [--tenant <id>] --reason <text>`
  - `node scripts/zk-api-stub.mjs --store <path> --rotate-key <keyId> [--tenant <id>] [--grace-seconds 0] [--reason rotated]`
- **Key rotation:** the CLI helper and HTTP admin route keep the same tenant, scopes, rate limit and expiry (unless overridden). Both return a new plaintext key once and revoke the old key immediately by default. With `graceSeconds` (1..2592000), the old key stays valid until that bounded grace expiry and is then refused as expired. Rotation is refused for unknown, revoked, expired, or other-tenant keys.
- **Rotation audit:** every rotation attempt through the service records a tenant-scoped audit event in SQLite: actor key ID, target key ID, action, outcome (`allowed` or `denied`), refusal code, request ID and reason/grace detail. Events never store key plaintext or key hashes. Persistence is local SQLite only; external audit anchoring and tamper-evident log custody are not built.
- **Admin scope limit:** `admin` authenticates API-key rotation only. It is not SSO, RBAC, user identity, signing-key rotation, or KMS/HSM custody.
- **Bootstrap:** when serving with `ZK_API_KEY` set, the value is hashed and registered idempotently. It is never printed or stored in plaintext.
- **Rate limit:** per-key fixed window, default 60 requests per 60 seconds. Over the limit returns `429` with `code: "RATE_LIMITED"`, `retryAfterSeconds`, and a `Retry-After` header. Repeated authentication failures are throttled per IP.
- **Scopes:** `POST /v1/seal` needs `seal`; `POST /v1/verify` needs `verify`; `GET /v1/records/:id` and `GET /v1/verifications/:id` need `read`; `POST /v1/subjects/:id/delete` needs `delete`; `POST /v1/admin/keys/:keyId/rotate` needs `admin`. A missing scope returns `403 FORBIDDEN`.

### POST /v1/seal

Request body: `proofFamily`, `privacyMode`, `proofSystemId`, `domain`, `publicInputs`, optional `disclosures`, optional `subjectId`, optional `retentionDays` (default 30, maximum 365).

- **201** — the canonical envelope, a persisted record reference (`record.recordId`), `zkClaim: "NONE"` and `proofBackend: "NOT_BUILT"`.
- **400** — a refusal with its code: `ENVELOPE_INVALID`, `PUBLIC_INPUTS_LEAK`, `FAMILY_UNKNOWN`, `PRIVACY_MODE_UNKNOWN`, `PROOF_SYSTEM_UNKNOWN`, `DOMAIN_INVALID`, `RETENTION_INVALID`, `SUBJECT_INVALID`.

A refusal is never a 500. A sealing error is a client error with a name.

### POST /v1/verify

Request body: `envelope`, optional `expectation`.

- **200** — always, when the request is well-formed. The body carries `verificationId`, `bindingVerdict` (`VERIFIED` / `INVALID`), `verdict` (`NOT_PROVEN` / `INVALID`), `code` (a named refusal or `PROOF_BACKEND_ABSENT` for a bound envelope with no backend), `l4Verdict` (`INCONCLUSIVE`), `zkClaim`, and the per-check booleans. The verification result is persisted with the same retention default.
- **400** — the request carried no envelope, or was not JSON.

**A verification failure is not an HTTP failure.** The gate's verdict is data; conflating the two is how integrators end up treating a 200 as approval. There is no `proofValid` field on the wire, for the same reason there is none in the module.

### POST /v1/admin/keys/:keyId/rotate

Requires `admin`. Request body is optional: `reason` (string) and `graceSeconds` (integer 0..2592000, default 0).

- **200** — `ok: true`, `rotated: true`, `tenantId`, `previous` public key record, `replacement` (`keyId`, one-time `apiKey`, public record), `auditEventId`, and the pinned honest boundary fields. The replacement plaintext key is returned once.
- **400** — `ROTATION_INVALID` for an out-of-range `graceSeconds`.
- **401 / 403 / 429** — same authentication, scope and rate-limit rules as other routes.
- **404** — `NOT_FOUND` for an unknown, revoked-in-another-tenant, or other-tenant key. Cross-tenant attempts leave the target unchanged.
- **409** — `KEY_REVOKED` or `KEY_EXPIRED` when the target cannot be rotated.

### Persistence endpoints

- `GET /v1/records/:id` (`read`) — returns a sealed envelope record, including its envelope, while it is within retention and not tombstoned. Expired or deleted records return `404 NOT_FOUND`.
- `GET /v1/verifications/:id` (`read`) — returns a persisted verification result while it is within retention. Expired results return `404 NOT_FOUND`.
- `POST /v1/subjects/:id/delete` (`delete`) — tombstones every sealed-envelope record for that subject and clears its stored envelope bytes. Returns `deletedCount`. Backups and external log pipelines need their own deletion process.

Persistence stores API keys (hashes only), sealed envelopes, verification results, rate windows, auth-failure counters and rotation audit events in SQLite (`node:sqlite`). Storage does not turn a binding into a proof, and the local audit table is not an external tamper-evident log.

## Codes and status, together

| Situation | HTTP | `verdict` | `code` |
|---|---|---|---|
| Bound, no backend | 200 | `NOT_PROVEN` | `PROOF_BACKEND_ABSENT` |
| Another chain's envelope | 200 | `INVALID` | `DOMAIN_MISMATCH` |
| Another receipt | 200 | `INVALID` | `COMMITMENT_MISMATCH` |
| Another policy hash | 200 | `INVALID` | `POLICY_MISMATCH` |
| Circuit version drift | 200 | `INVALID` | `CIRCUIT_VERSION_MISMATCH` |
| Edited envelope | 200 | `INVALID` | `ENVELOPE_INVALID` |
| Unregistered system | 200 | `INVALID` | `PROOF_SYSTEM_UNKNOWN` |
| Witness in public inputs at seal | 400 | — | `PUBLIC_INPUTS_LEAK` |
| Missing envelope | 400 | — | `ENVELOPE_INVALID` |
| Missing, invalid, revoked or expired key | 401 | — | `UNAUTHORIZED` |
| Key lacks the route scope | 403 | — | `FORBIDDEN` |
| Unknown or other-tenant rotation target | 404 | — | `NOT_FOUND` |
| Rotation target revoked or expired | 409 | — | `KEY_REVOKED` / `KEY_EXPIRED` |
| Rotation grace out of range | 400 | — | `ROTATION_INVALID` |
| Rate limit or auth-failure throttle exceeded | 429 | — | `RATE_LIMITED` |
| Request body over 64 KiB | 413 | — | `REQUEST_TOO_LARGE` |
| Unknown route | 404 | — | `NOT_FOUND` |

Every error response still carries `zkClaim: "NONE"`, `proofBackend: "NOT_BUILT"` and `l4Claimable: false`.

## TLS

TLS can terminate in-process or at a reverse proxy; plaintext is never a silent fallback when TLS is requested.

- **In-process:** pass `tls: { certPath, keyPath, caPath?, minVersion?, requestCert?, rejectUnauthorized? }` to `startZkApi`, or start the CLI with `--tls-cert <pem> --tls-key <pem> [--tls-ca <pem>] [--tls-min-version TLSv1.2|TLSv1.3] [--tls-client-auth]`. The equivalent `ZK_API_TLS_CERT`, `ZK_API_TLS_KEY`, `ZK_API_TLS_CA`, `ZK_API_TLS_MIN_VERSION`, and `ZK_API_TLS_CLIENT_AUTH` variables are supported. Certificate and key are both required; `minVersion` defaults to `TLSv1.2` and older versions are rejected; mTLS requires a CA. Invalid or missing material fails at startup with `TLS_CONFIG_INVALID`. `/v1/health` reports `transport: "tls"` and the negotiated minimum version and client-auth mode, never key bytes.
- **At the edge:** `deploy/zk-api-tls.conf` is a reference nginx proxy that listens on 443 with TLSv1.2/TLSv1.3, proxies only to loopback `127.0.0.1:8788`, and caps bodies at 64 KiB. `deploy/zk-api-tls.env.example` documents the in-process variables. Bind loopback when a reverse proxy is used.

```text
node scripts/zk-api-stub.mjs --store ./zk-api.db --listen 8788 --host 127.0.0.1 \
  --tls-cert /etc/coreguard/zk-api/tls/fullchain.pem \
  --tls-key /etc/coreguard/zk-api/tls/privkey.pem \
  --tls-min-version TLSv1.2 --tls-client-auth --tls-ca /etc/coreguard/zk-api/tls/client-ca.pem
```

## What this surface will not become

- It will not accept a proof and return `valid: true`. There is no proof backend on this surface, and it has no field for that answer.
- It will not turn a persisted envelope into an audit proof or a safety claim. Storage has retention and subject deletion; it is not a legal retention policy.
- It will not sign an envelope or claim authorship. API keys authenticate callers only.
- It will not claim L4 or upgrade `zkClaim` while no independent review exists. `reviewStatus: "ABSENT"` is returned on health, and every response pins `zkClaim: "NONE"`.

## Limits, stated

Tenant isolation is enforced by binding every API key to one tenant and scoping every stored record and operation to that tenant; it is not self-service tenant signup, user identity, RBAC, SSO or SCIM. Keys are host-level API credentials. HTTP key rotation is API-key rotation authenticated by an `admin`-scoped API key; it is not signing-key rotation, HSM/KMS custody, or an external audit anchor. TLS is available in-process or at a reverse proxy, but certificates, rotation of certificate material, and external PKI are deployment responsibilities; key rotation here rotates API keys, not signing keys. The surface exposes no PSL policy circuit prover or verifier; that circuit remains separate, scoped to `PRIVATE_SPENDING_LIMITS`, and self-reviewed only. Independent review is still missing (`GAP-REVIEW`).
