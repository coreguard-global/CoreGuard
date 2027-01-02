# AER-1 x CoreGuard — Completion Gate

Status of the ten completion gates requested for the native
authorization-to-execution chain. A box is marked only when evidence exists.
Local runtime evidence:
`interop/aer1-native-record-bridge/runtime-local-2027-01-02/`.

`[x]` = done with evidence in this repository.
`[~]` = partial; boundary stated.
`[ ]` = open.

Summary: **8 of 10 checked, 1 partial, 1 open.**

## Gates

- [x] **1. Locate the native decision emission point inside the CoreGuard runtime.**
  Emission happens in `examples/aer1-milestone3/runtime-capture.mjs`
  (`runNativeRuntimeCapture`) by calling `decidePayment()` from
  `packages/agent-commerce/decision.mjs` (CG-DECIDE/1). The record is serialized
  once there. Boundary: this is the local runtime path in this repository, not
  a hosted production service.

- [x] **2. Identify a real request source authorized for testing with no customer data.**
  `runtime-local-2027-01-02/runtime-request.json` is an operator-authored
  non-sensitive local test request. The only tool input is the public test file
  `tool-input/sample.txt`. No customer data and no payment.

- [x] **3. Emit the native record from the actual path and preserve raw bytes without rebuilding.**
  `pack/native_decision.json` is the exact 928-byte buffer emitted once
  (`sha256:c1091d184fdab5fa9b1a430c93b9e152522dc2b53e234458690908b85a18e6bd`),
  covered by the detached issuer signature and the manifest pin. Tests check
  byte equality between emission and pack.

- [~] **4. Bind the real issuer key to an independent trust reference.**
  The external trust anchor (`anchor/trust-anchor.json`, pin
  `sha256:29fbed67bad8fc76b12e02df3514b4e444c8cb33cbf04c36651cbac32b4b846f`)
  pins the operator-generated local issuer and executor public keys out of band.
  Boundary: there is no independent identity attestation, certificate chain,
  KMS/HSM or external trust root yet. Production key trust binding stays open.

- [x] **5. Execute one tool call that matches the decision.**
  After `ALLOW`, `local_file_sha256` read `sample.txt` inside the root boundary:
  93 bytes, `sha256:19813f1eb2a34f85878667dc7644b2d4d2bea83b8b1abf0a26190c63a60ad657`.
  `HOLD`, `DECLINE` and `ALLOW_UNVERIFIED` refuse before claim and before
  execution. Paths outside the root and unsupported tools fail closed.

- [x] **6. Receive a native AER-1 receipt and verify Attribution.**
  `pack/execution.json` is the signed execution receipt carrying the actual tool
  result and the full decision-covered tool call. Its Ed25519 signature with the
  pinned executor key verifies cold. Boundary: this receipt comes from the local
  AER-1 signing path in this repository, not from a separate hosted AER-1
  service.

- [x] **7. Add changed-decision, mismatch and replay tests.**
  `test/integrations/aer1-runtime-capture.test.mjs` covers:
  - changed decision re-signed by the pinned issuer key fails
    `NATIVE_DECISION_TABLE`;
  - changed tool-call argument in the signed decision fails cold verification
    with exit 2;
  - a second run of the same decision fails `ALREADY_CONSUMED` before the tool
    call runs;
  - non-ALLOW refusal, path confinement and unsupported tools.

- [x] **8. Re-run the bundle from a clean environment and pin hashes.**
  The committed bundle has its own self-contained `verify.mjs` (Node built-ins
  only, no repository import). It passed 43 checks, 0 failed, with outcome
  `NATIVE RECORD VERIFIED (TRUSTED TIME UNVERIFIED)`. Pins are in
  `expectations.json` and `runtime-report.json`. Boundary: "clean environment"
  means a fresh Node process using only the bundle copy, not a separate machine
  owned by another party.

- [x] **9. Produce a report that states VERIFIED, UNVERIFIED and OPEN accurately.**
  `runtime-local-2027-01-02/runtime-report.json` and `runtime-report.md` separate
  Binding/Attribution `VERIFIED`, Temporal/trusted time `UNVERIFIED`, and
  `OPEN`/`PENDING` production, key-trust-binding and independent-reproduction
  items. No PASS is merged across those layers.

- [ ] **10. Deliver the bundle to Brennan and wait for his independent report.**
  Not done yet. No independent review result exists, and no claim is made that
  Brennan has received or endorsed this bundle.

## Still open after this gate

- Production runtime capture and KMS/HSM-backed keys.
- Distributed replay storage, HA, monitoring and multi-environment operation.
- Independent key trust binding and external security review.
- Independent cold reproduction by Brennan or another reviewer.
- Trusted time witness.
