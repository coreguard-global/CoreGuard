# AER-1 x CoreGuard — local runtime capture report

- Result: **PASS (local runtime capture, cold verified)**
- Run kind: local runtime capture (operator machine, operator-generated local keys, local filesystem, no customer data)
- Generated at: `2027-01-02T13:09:23Z` (plain timestamp, not a trusted clock)
- Evaluation time: `2027-01-02T13:09:23Z` (supplied to the verifier, not a trusted clock)

## Native decision emission

- Decision id: `b7c4d2a1-6e3f-4a5b-9c8d-1e2f3a4b5c6d`
- Nonce: `nonce-runtime-local-2027-01-02-0001`
- Issuer: `CoreGuard Local Runtime`
- Emitted by: `packages/agent-commerce/decision.mjs` · `decidePayment` · CG-DECIDE/1
- Emission path: `examples/aer1-milestone3/runtime-capture.mjs runNativeRuntimeCapture -> packages/agent-commerce/decision.mjs decidePayment`
- Exact bytes: 928 bytes, SHA-256 `sha256:c1091d184fdab5fa9b1a430c93b9e152522dc2b53e234458690908b85a18e6bd`
- Canonical bytes: true
- Decision: **ALLOW** (outcome VERIFIED, policy strict, code null)
- Tool call hash: `sha256:2c842d6d223d4a89c53885ef9edf9f88dae299009d1287b9cf038c8e15d76f74`

## Key attribution

- Issuer key id: `cg-local-issuer-1` (anchor pin `sha256:29fbed67bad8fc76b12e02df3514b4e444c8cb33cbf04c36651cbac32b4b846f`)
- Issuer trust binding: LOCAL ANCHOR PIN ONLY — pins the local public key out of band; no independent identity, certificate chain, KMS/HSM or external attestation
- Executor key id: `aer1-local-executor-1` (same external anchor)

## Local tool execution and receipt

- Tool: `local_file_sha256` on `sample.txt` inside root boundary
- Actual result: 93 bytes, SHA-256 `sha256:19813f1eb2a34f85878667dc7644b2d4d2bea83b8b1abf0a26190c63a60ad657`
- Input copy: `tool-input/sample.txt` (matches result: true)
- Single-use claim key: `4d75b00b248aec0d591fa4357e4e5823d2db8b6755a53223df6e817ca2e0ffe5` (taken before execution: true)
- Execution receipt id: `42000000-0000-4000-8000-000000000003`
- Execution output hash: `sha256:7ead133f0881a875dcd00b94e0f3fdbf69afb45de7521464c1040e128dd5889e`
- Receipt carries the actual tool result: true

## Cold verification

- Verifier: verify.mjs (self-contained, Node built-ins only, copied into this bundle)
- Command: `node verify.mjs pack --trust-anchor anchor/trust-anchor.json --trust-anchor-pin <pin from expectations.json> --expected-manifest-sha256 <pin from expectations.json> --now 2027-01-02T13:09:23Z`
- Exit code: 0
- Outcome: `NATIVE RECORD VERIFIED (TRUSTED TIME UNVERIFIED)`
- Checks: 43 passed, 0 failed
- Axes: Binding=VERIFIED, Attribution=VERIFIED, Temporal=UNVERIFIED
- Trusted time: UNVERIFIED
- Replay: NOT_CHECKED — no verifier-owned consumed-decision set supplied

## Pins

- Trust anchor pin: `sha256:29fbed67bad8fc76b12e02df3514b4e444c8cb33cbf04c36651cbac32b4b846f`
- Manifest pin: `sha256:b9b40a3062b8fb38a7fa47bccb4068538cbbf13551a7dbe5da6b8e04ad8ccae1`

## Completion status (honest)

- `local_runtime_capture`: PASS — native decision emitted at the local runtime point, exact bytes signed and preserved, one local tool call executed inside the root boundary after ALLOW, one execution receipt produced
- `single_use_claim`: PASS — atomic local filesystem claim taken before execution; a replay of the same decision is refused locally
- `production_runtime_capture`: OPEN — local operator machine and local keys; this is not a production CoreGuard service and not KMS/HSM
- `issuer_key_independent_trust_binding`: PARTIAL — the external anchor pins the local public key; there is no independent identity, certificate chain, HSM or external attestation
- `independent_external_reproduction`: PENDING — Brennan or another reviewer has not run and reported this bundle yet
- `trusted_time`: UNVERIFIED — no independent signed witness supplied; plain timestamps are consistency checks only

## Boundaries / non-claims

- Local runtime capture on an operator machine; no customer data and no payment.
- Native record bytes are emitted once at the runtime decision point and hashed from those exact bytes; the manifest pins every file.
- Issuer and executor keys are operator-generated local Ed25519 keys pinned in an external trust anchor; there is no KMS/HSM, certificate chain or independent identity attestation.
- Only an ALLOW decision may execute; HOLD, DECLINE and ALLOW_UNVERIFIED refuse before the single-use claim and before the tool call.
- The single-use claim is an atomic local filesystem directory; it is not distributed consensus or a multi-region store.
- The executed tool call is local_file_sha256 confined to a root directory; one decision covers one execution.
- Signature attribution proves possession of the local pinned keys, not who operated them.
- Trusted time is UNVERIFIED without an independent signed witness; plain record timestamps are consistency checks only.
- Verification covers these records only; it does not prove or prevent effects in external execution systems.
