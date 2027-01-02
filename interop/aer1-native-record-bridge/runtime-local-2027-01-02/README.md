# AER-1 x CoreGuard — local runtime capture (2027-01-02)

This folder is a recorded local runtime capture, separate from the synthetic
Milestone 3 bundle at `../bundle/`.

What happened in this run:

- A non-sensitive local request (`runtime-request.json`) entered
  `runNativeRuntimeCapture()`, which calls `decidePayment()` from
  `packages/agent-commerce/decision.mjs` (CG-DECIDE/1) at the emission point.
- The returned record was serialized once into 928 exact bytes
  (`pack/native_decision.json`, SHA-256
  `sha256:c1091d184fdab5fa9b1a430c93b9e152522dc2b53e234458690908b85a18e6bd`)
  and signed with the operator's local issuer key.
- Only the `ALLOW` decision allowed execution. A local single-use claim was
  taken before the tool call.
- One real local tool call (`local_file_sha256`) hashed `tool-input/sample.txt`
  inside a root boundary (93 bytes, SHA-256
  `sha256:19813f1eb2a34f85878667dc7644b2d4d2bea83b8b1abf0a26190c63a60ad657`).
- The signed AER-1 execution receipt carries that actual tool result.
- The cold verifier passed 43 checks, 0 failed, with outcome
  `NATIVE RECORD VERIFIED (TRUSTED TIME UNVERIFIED)`.

## Run the cold verifier

Open a terminal in this folder, then run:

```text
node verify.mjs pack \
  --trust-anchor anchor/trust-anchor.json \
  --trust-anchor-pin sha256:29fbed67bad8fc76b12e02df3514b4e444c8cb33cbf04c36651cbac32b4b846f \
  --expected-manifest-sha256 sha256:b9b40a3062b8fb38a7fa47bccb4068538cbbf13551a7dbe5da6b8e04ad8ccae1 \
  --now 2027-01-02T13:09:23Z
```

Expected: exit code `0`, 43 `[PASS]` lines, no `[FAIL]` line, and:

```text
AXES: Binding=VERIFIED, Attribution=VERIFIED, Temporal=UNVERIFIED
TRUSTED TIME: UNVERIFIED
OUTCOME: NATIVE RECORD VERIFIED (TRUSTED TIME UNVERIFIED)
```

## Honest status

- Local runtime capture: **PASS** (this run, cold verified).
- Single-use claim: **PASS** (local filesystem; replay test refuses a second run before the tool call).
- Production runtime capture: **OPEN** — local operator machine and local keys,
  not a production CoreGuard service, not KMS/HSM.
- Issuer key independent trust binding: **PARTIAL** — the external anchor pins
  the local public key; there is no independent identity, certificate chain,
  HSM or external attestation.
- Independent external reproduction: **PENDING** — Brennan or another reviewer
  has not run and reported this bundle yet.
- Trusted time: **UNVERIFIED** — no independent signed witness was supplied.

No private keys are stored in this folder. The local keys were generated for this
run under the gitignored `var/` tree and are not part of the evidence.
