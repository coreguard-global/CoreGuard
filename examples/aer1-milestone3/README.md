# AER-1 x CoreGuard — Milestone 3: Native Record Bridge

Closes the seven gaps named after the Milestone 2 review: native record, exact
bytes, signature attribution, full tool-call binding, replay, trusted time and
independent reproduction.

Status: synthetic inputs, fixtures and test keys only, offline, Node built-ins
only. The decision object itself is computed by the real CoreGuard decision
module (`packages/agent-commerce/decision.mjs`, CG-DECIDE/1). Not a production
authorization service and not an external audit.

## What each gap closes to

| Gap | Implementation | Honest limit |
| --- | --- | --- |
| Native record | `captureNativeDecision()` calls `decidePayment()` from the real CG-DECIDE/1 module and records its returned object with provenance `{module, function, decision_version, decision_schema}`. A hand-edited decision that contradicts the table fails cold verification even with a valid issuer signature. | Inputs are synthetic; no live CoreGuard service authorization is claimed. |
| Exact bytes | The record is serialized once at capture time. `native_decision.json` is that exact `Buffer`; its SHA-256 is computed from the same bytes and pinned in the manifest. No parse-then-reserialize on the evidence path. | Byte equality proves integrity, not that the input was a real payment. |
| Signature attribution | Detached Ed25519 signature over the exact decision bytes, with `key_id`, signed byte length and signed SHA-256. The verifier checks the pinned external trust anchor, key role `issuer`, validity window and revocation list. | Possession of the pinned key is proven; who operated it is not. |
| Full tool-call binding | Decision reference carries `tool_call_hash` and the full canonical `tool_call` (name plus every argument, including nested objects). Offer, execution and handover all carry it; a changed nested argument is rejected even when the chain is re-signed. | Proves the executed call equals the decision-covered call, not that the result is correct. |
| Replay | `claimNativeSingleUse()` uses exclusive directory creation over decision id, nonce and record hash; eight concurrent processes race and one wins. The verifier also rejects a decision already in a supplied consumed-decision set. | Same-host filesystem claim or verifier-owned set only; not distributed consensus or multi-region storage. |
| Trusted time | Without an independent signed witness the verifier prints `TRUSTED TIME: UNVERIFIED` and `Temporal=UNVERIFIED`. Plain timestamps are order and window consistency checks only. A pinned witness inside the window is the only path to `FULLY VERIFIED`. | A witness is only as strong as the pinned witness key. |
| Independent reproduction | `verify.mjs` in the bundle is self-contained: Node built-ins only, no repository imports, no account, no network. The committed bundle and pins are under `interop/aer1-native-record-bridge/`. | Agreement between two runs of the same package is not third-party correctness. |

## Local runtime capture path

The synthetic fixture above stays unchanged. A separate path,
`runtime-capture.mjs`, runs a local runtime capture from a non-sensitive local
request: it calls `decidePayment()` at emission, serializes the native record
once, signs the exact bytes with an operator-supplied local key, takes an atomic
single-use claim before execution, runs one real local `local_file_sha256` tool
call inside a root boundary, and builds the signed AER-1 receipt from the actual
result. `scripts/aer1-native-runtime-capture.mjs` writes the bundle and reports
the cold verification result.

The recorded local run is under
`interop/aer1-native-record-bridge/runtime-local-2027-01-02/` (43 checks passed,
outcome `NATIVE RECORD VERIFIED (TRUSTED TIME UNVERIFIED)`). Honest status: local
runtime capture PASS, single-use claim PASS, production runtime capture OPEN,
issuer key independent trust binding PARTIAL, independent external reproduction
PENDING, trusted time UNVERIFIED. See
`docs/AER1-COREGUARD-COMPLETION-GATE.md` for the ten gates.

## Files

- `m3.mjs` — capture, signing, chain builder, single-use claim, bundle writer.
- `runtime-capture.mjs` — local runtime capture path (operator keys, real local tool call).
- `standalone-verify.mjs` — cold verifier; copied into the bundle as `verify.mjs`.

## Reproduce

From the repository root:

```text
node scripts/aer1-milestone3-repro.mjs --check
```

Expected: `"ok": true`, `"verified_outcome": "NATIVE RECORD VERIFIED (TRUSTED TIME UNVERIFIED)"`, checks `passed, 0 failed`.

The cold reviewer bundle lives at `interop/aer1-native-record-bridge/`; see its
README for the run instructions and expected output.
