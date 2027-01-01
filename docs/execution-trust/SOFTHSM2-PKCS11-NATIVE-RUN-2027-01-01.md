# SoftHSM2 PKCS#11 Native-Binding Run — 2027-01-01

**Result:** `VERIFIED` (software simulation scope only) — the CoreGuard PKCS#11 adapter passed its full lifecycle smoke run against a real **SoftHSM2 software token** through a native PKCS#11 binding (`pkcs11js`).

**Boundary:** SoftHSM2 is a **software simulation**, **not a physical HSM**, not a managed cloud KMS, not a certified hardware trust anchor and not production key custody. This run does not change the production status: **HOLD**.

| Area | Label | Meaning |
|---|---|---|
| Adapter lifecycle against SoftHSM2 2.6.1 software token via native binding | `VERIFIED` | Observed on 2027-01-01 with the script below; 20/20 checks passed |
| PKCS#11 API refuses to export private/AES key values | `VERIFIED` (API-level only) | SoftHSM2 returned `CKR_ATTRIBUTE_SENSITIVE` for each tracked private/secret object |
| Physical HSM, hardware root of trust, tamper/side-channel resistance | `NOT_BUILT` / `NOT_PROVEN` | SoftHSM2 is software running on a normal filesystem |
| Managed KMS/HSM, production custody, key ceremony, backup/restore | `NOT_BUILT` / `NOT_PROVEN` | No managed service, ceremony or recovery workflow exists |
| FIPS 140, Common Criteria, SOC 2, ISO 27001, independent audit | `NOT_PROVEN` / `NOT_BUILT` | No certification or external audit was performed |
| Multi-region HA, production SLA | `NOT_BUILT` | Still local simulation only |

## What ran

Observed on 2027-01-01 in an unprivileged Linux workspace (no root/sudo):

- Node.js `v24.22.1`.
- SoftHSM2 `2.6.1` (Ubuntu 24.04 `2.6.1-2.2ubuntu3` packages `libsofthsm2`, `softhsm2`, `softhsm2-common`, extracted with `dpkg-deb -x` into a temporary prefix because root/apt was unavailable).
- Module: `libsofthsm2.so` from that temporary prefix; token store in a temporary local directory configured by `SOFTHSM2_CONF`.
- Token initialized with `softhsm2-util --module <libsofthsm2.so> --init-token --free` (label `coreguard-pkcs11-test`, test-only PINs passed through environment variables and not recorded here or in the script output).
- Native PKCS#11 binding: `pkcs11js@2.1.7` installed in a temporary directory outside the repository (not added to `package.json`, lockfile or SBOM).
- Reported by the loaded module/token: library description `Implementation of PKCS11`, library version `2.6`, Cryptoki `2.40`, token manufacturer `SoftHSM project`, token model `SoftHSM v2`, firmware `2.6`.
- Mechanisms confirmed present: `CKM_EC_EDWARDS_KEY_PAIR_GEN` (`0x1055`), `CKM_EDDSA` (`0x1057`), `CKM_AES_KEY_GEN`, `CKM_AES_GCM`.

## Code

- `examples/key-management-resilience/softhsm-pkcs11-native-backend.mjs` — opt-in native backend implementing the adapter's backend port with `pkcs11js`:
  - Ed25519 key pair via `CKM_EC_EDWARDS_KEY_PAIR_GEN` with `CKA_EC_PARAMS` for OID `1.3.101.112`; public key exported as SPKI PEM; private key stays in the token.
  - Token objects use `CKA_TOKEN=true`; private and AES keys use `CKA_SENSITIVE=true` and `CKA_EXTRACTABLE=false`.
  - Signing via `CKM_EDDSA` (`C_SignInit`/`C_Sign`).
  - AES-256 key via `CKM_AES_KEY_GEN`; wrap/unwrap via `CKM_AES_GCM` with a 12-byte IV, 16-byte tag and provider AAD.
  - Revocation destroys token objects with `C_DestroyObject`; disposal logs out, closes the session and finalizes the module.
  - The backend reports `simulation: true`, `simulationKind: "softhsm2-software-token"` and `auditLabel: "pkcs11-softHSM2-software-simulation"`, so audit events stay marked as software simulation.
- `examples/key-management-resilience/softhsm-pkcs11-native-smoke.mjs` — opt-in smoke run; fails closed (exit 2) when the module path, PIN or native binding is missing. The normal test suite does not require SoftHSM2 or `pkcs11js`.

## Reproduce

```bash
export SOFTHSM2_MODULE=/path/to/libsofthsm2.so
export SOFTHSM2_TOKEN_LABEL=coreguard-pkcs11-test
export SOFTHSM2_PIN='<test-pin-not-for-production>'
export PKCS11JS_PATH=/path/to/node_modules/pkcs11js
node examples/key-management-resilience/softhsm-pkcs11-native-smoke.mjs
```

The command prints JSON (`result: "VERIFIED_SOFTWARE_SIMULATION_ONLY"`) and exits 0 on success, non-zero on failure. It never prints or records the PIN or private/secret key material.

## Observed result

The run exited `0` with `ok: true`, `result: "VERIFIED_SOFTWARE_SIMULATION_ONLY"`, `20/20` checks passed, and `auditEventCount: 13`; every audit event carried the backend label `pkcs11-softHSM2-software-simulation`.

Checks observed:

1. Backend reports `simulation: true`, `simulationKind: "softhsm2-software-token"` and audit label `pkcs11-softHSM2-software-simulation`.
2. SoftHSM2 token and EdDSA/AES-GCM mechanisms are available.
3. Signing key created; public metadata contains a public key only (no `PRIVATE KEY`, no object handle).
4. Ed25519 signature is 64 bytes from the token.
5. Native-token Ed25519 signature verifies through the adapter.
6. Tampered payload is rejected with `SIGNATURE_INVALID`.
7. Signing key rotates to version 2; version 1 becomes `RETIRED`.
8. Retired version 1 still verifies its historical signature as `RETIRED`.
9. Retired version 1 refuses new signatures with `KEY_VERSION_NOT_ACTIVE`.
10. Active version 2 signs and verifies.
11. AES-256-GCM wrap returns a version 1 envelope (32-byte ciphertext, 12-byte IV, 16-byte tag).
12. AES-256-GCM unwrap round-trips the 32-byte plaintext key.
13. Tampered wrapped key fails authentication with `WRAP_AUTH_FAILED`.
14. Envelope key rotates to version 2.
15. Old and new envelope versions unwrap.
16. Private/secret key values are not readable through PKCS#11: 4 tracked objects (2 Ed25519 private keys, 2 AES-256 secret keys) all returned `CKR_ATTRIBUTE_SENSITIVE` when `CKA_VALUE` was requested.
17. Revoke marks keys revoked and removes handles from public metadata.
18. Revoked signing key fails sign and verify with `KEY_REVOKED`.
19. Revoked envelope key fails wrap and unwrap with `KEY_REVOKED`.
20. Revocation leaves no tracked token objects; audit events carry the software-simulation backend label and no private key text.

## Limits and what is not proven

- **Software simulation, not a physical HSM.** SoftHSM2 implements PKCS#11 in software and stores token objects in local files. There is no hardware boundary, tamper resistance, side-channel hardening or hardware-backed key custody. Anyone with the token files and PIN can use the token; this is not a production HSM trust anchor.
- **Non-exportability is API-level evidence only.** `CKA_SENSITIVE=true` and `CKA_EXTRACTABLE=false` made SoftHSM2 reject `CKA_VALUE` reads with `CKR_ATTRIBUTE_SENSITIVE`. That does not prove protection against filesystem access, process-memory inspection, debuggers or a compromised host.
- **Provider state is process-local.** Although token objects were created with `CKA_TOKEN=true`, the adapter keeps key metadata and handle mappings in memory. It does not rediscover or reload existing keys after a process restart, and there is no backup, restore, migration or key-ceremony workflow.
- **PIN handling is test-only.** The test PIN was passed through environment variables and held in process memory. PIN rotation, retry/lockout policy, re-authentication, secret-manager delivery and zeroization were not tested.
- **Mechanism and operational scope is narrow.** Only Ed25519 and AES-256-GCM were exercised. RSA/ECDSA, `CKA_ALLOWED_MECHANISMS` restrictions, multi-process contention, token reinitialization and object enumeration/recovery were not tested.
- **Audit evidence is local.** Audit events are an in-process callback list, not a tamper-evident or externally shipped audit service.
- **No production claim.** No managed KMS/HSM, physical HSM, multi-region HA, SLA, SOC 2/ISO certification, independent security audit, paid pilot, customer or funding is claimed. Production status remains **HOLD**.
- **Not run in default CI.** The native binding and SoftHSM2 were installed only in the temporary run environment; the repository's normal tests remain pure-Node simulation tests.
