# OpenBao Transit Adapter Run — 2027-01-01 (Optional Production Adapter)

**Result:** `VERIFIED` for the adapter and its offline HTTP mock tests, plus a live smoke run against **OpenBao 2.7.4 in dev mode**. **Scope: optional production adapter target only.** It is not the default provider, not production-approved, and not an HSM.

| Area | Label | Meaning |
|---|---|---|
| Provider interface methods over OpenBao Transit HTTP API | `VERIFIED` | Async adapter implements `createKey`, `getKey`, `getPublicKey`, `listKeys`, `rotateKey`, `revokeKey`, `sign`, `verify`, `wrapKey`, `unwrapKey` |
| Rotation, revocation and unavailability tests against a mock Transit HTTP server | `VERIFIED` | 7/7 tests pass offline in the normal test suite |
| Live smoke run against OpenBao 2.7.4 `bao server -dev` | `VERIFIED` (dev smoke only) | 18/18 checks passed; dev mode is not a production installation |
| Production OpenBao deployment: TLS, ACL policies, seal/unseal, auto-unseal, HA, backup/restore, audit device, token renewal, namespaces | `NOT_VERIFIED` / `NOT_BUILT` | Not configured or tested here; deployment remains operator work |
| Multi-process metadata recovery, key adoption after restart, ceremony | `NOT_BUILT` | The provider registry is process-local |
| Physical HSM, hardware root of trust, FIPS/Common Criteria/SOC 2/ISO, independent audit | `NOT_BUILT` / `NOT_PROVEN` | OpenBao is software and no certification or external audit was performed |
| Production approval | `NOT_CLAIMED` — **HOLD** | No customer, pilot, SLA or funding claim |

## What was added

- `examples/key-management-resilience/openbao-transit-provider.mjs` — optional OpenBao Transit adapter:
  - `SIGNING` keys use Transit key type `ed25519`; `ENVELOPE` keys use `aes256-gcm96`.
  - OpenBao key names are `keyPrefix + keyId` (default prefix `coreguard-`).
  - `sign` calls `POST /v1/<mount>/sign/:name` and strips the `vault:v<version>:` prefix, returning the raw base64 64-byte Ed25519 signature expected by the provider contract.
  - `verify` calls `POST /v1/<mount>/verify/:name`; a retired version still verifies, and a revoked key fails closed before any HTTP call.
  - `wrapKey` calls `POST /v1/<mount>/encrypt/:name` with `associated_data = base64("wrap:<keyId>:<version>")`; the wrapped key carries the opaque Transit ciphertext (`vault:v<version>:...`) in `ciphertext`. Unlike the local and PKCS#11 providers, there are no separate `iv`/`tag` fields because Transit owns the AEAD nonce and tag.
  - `unwrapKey` calls `POST /v1/<mount>/decrypt/:name` with the same associated data; tampered ciphertext or wrong associated data fails with `WRAP_AUTH_FAILED`.
  - `rotateKey` calls `POST /v1/<mount>/keys/:name/rotate` and adds the new public key/version to local metadata.
  - `revokeKey` marks the key `REVOKED` locally first, then sets `deletion_allowed=true` and deletes the Transit key. If OpenBao is unavailable, local use remains blocked (`KEY_REVOKED`) and a later `revokeKey` retry finishes the remote deletion.
  - HTTP failures map to explicit codes: `PROVIDER_UNAVAILABLE` (network error, timeout, HTTP 5xx/429), `PROVIDER_AUTH_FAILED` (HTTP 401/403), and operation-specific codes such as `SIGN_FAILED`, `WRAP_AUTH_FAILED`, `ROTATE_FAILED`, `REVOKE_FAILED`.
  - Audit events carry `backend: "openbao-transit"` and `adapterScope: "OPTIONAL_PRODUCTION_ADAPTER"`; the token is never logged.
- `test/integrations/key-management-openbao-transit-adapter.test.mjs` — 7 offline tests using an in-process HTTP mock of the Transit API (no live OpenBao needed in CI).
- `examples/key-management-resilience/openbao-transit-smoke.mjs` — opt-in live smoke script; fails closed if OpenBao address or token is missing.

## Reproduce

Offline tests (no OpenBao server needed):

```text
$ node --test test/integrations/key-management-openbao-transit-adapter.test.mjs
```

Live dev-mode smoke (start a local OpenBao dev server and mount Transit first):

```text
$ export OPENBAO_ADDR=http://127.0.0.1:8200
$ export OPENBAO_TOKEN='<test-token-not-for-production>'
$ export OPENBAO_TRANSIT_MOUNT=transit
$ node examples/key-management-resilience/openbao-transit-smoke.mjs
```

The smoke script prints JSON (`result: "VERIFIED_OPENBAO_TRANSIT_DEV_SMOKE_ONLY"`) and exits 0 on success. It never prints or records the token.

## Observed run

On 2027-01-01 in an unprivileged Linux workspace:

- Node.js `v24.22.1`.
- Official OpenBao `v2.7.4` Linux amd64 release binary (`bao version`: `OpenBao v2.7.4 (d4c90227aed1b223f313500d5aaccef7c39fdc3f)`), downloaded to a temporary directory outside the repository.
- Started with `bao server -dev -dev-root-token-id=<test-token> -dev-listen-address=127.0.0.1:18200`; the `transit` secrets engine was mounted at `transit/` through the API. The test token and dev unseal key are not recorded here.
- Offline test file: **7/7 tests passed**:
  - provider contract and optional-adapter scope;
  - signing rotation and historical verification;
  - envelope wrap/unwrap rotation and tamper rejection;
  - revocation deletes Transit keys and fails closed for sign, verify, rotate, wrap and unwrap;
  - unavailability returns `PROVIDER_UNAVAILABLE` and leaves active key version unchanged;
  - revocation during unavailability blocks local use and finishes remote deletion on retry;
  - auth failure and network error map to explicit codes without leaking the token.
- Live smoke run: exited `0`, **18/18 checks passed**, `result: "VERIFIED_OPENBAO_TRANSIT_DEV_SMOKE_ONLY"`, OpenBao server version `2.7.4`, 13 audit events, all labeled `backend: "openbao-transit"` and `adapterScope: "OPTIONAL_PRODUCTION_ADAPTER"`.
- Live checks covered: signing key creation with public-only metadata; 64-byte Ed25519 signature; verification; tamper rejection; rotation to version 2; historical verification as `RETIRED`; refusal to sign with retired version; active version 2 signing; AES-256-GCM wrap/unwrap; tampered wrapped-key rejection; envelope rotation; old and new envelope unwrap; revocation and remote key deletion; revoked sign/verify/wrap/unwrap failures; audit scope and token/private-key absence.

## Limits and what is not proven

- **Optional production adapter, not production-approved.** It targets a self-hosted OpenBao Transit deployment, but the live smoke used `bao server -dev` with a root test token in a temporary workspace. That is not a production deployment.
- **Not an HSM.** OpenBao is software key management. It does not provide hardware tamper resistance, side-channel protection or a hardware root of trust by itself. OpenBao can integrate external HSM/KMS keys through external keys, but that path is not implemented or tested here.
- **Operator controls are not tested.** TLS, ACL policies, token lifetime/renewal/revocation, namespaces, seal/unseal and auto-unseal, backup/restore, HA/cluster operation, audit-device delivery, monitoring and key ceremony remain deployment work.
- **Process-local metadata.** The adapter keeps key metadata in memory. It does not enumerate existing Transit keys, adopt keys after restart, or recover active versions across processes. OpenBao retains the remote key, but a new provider instance will not know it.
- **Rotation/revocation are not transactional with local metadata.** If a remote rotate succeeds and the response cannot be parsed, the local registry can be stale; if a remote delete fails, local revocation stays fail-closed and requires a retry. These cases are documented, not repaired automatically.
- **Verification needs OpenBao.** `verify()` calls Transit `/verify`; during an outage it returns `{ ok: false, code: "PROVIDER_UNAVAILABLE" }` instead of verifying offline.
- **No production claims.** No SOC 2/ISO/FIPS/Common Criteria, independent security audit, paid pilot, customer, SLA, funding or production approval is claimed. Production status remains **HOLD**.
