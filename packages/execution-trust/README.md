# @coreguard/execution-trust

Offline reference package for CoreGuard **Independent Execution Trust Infrastructure**.

Status: `IMPLEMENTED (offline reference) / NOT_DEPLOYED / NOT_BROADCAST`. No network calls. `VERIFIED != SAFE`.

## Modules

- `crypto.mjs` — canonical JSON, SHA-256 digests, Ed25519 signers, `KeyRegistry` with rotation and revocation.
- `records.mjs` — proof-carrying `AUTHORIZATION`, `EXECUTION_REQUEST`, `EXECUTION_OBSERVATION`, `UNKNOWN_STATE`, `RESOLUTION` records and binding checks.
- `lock.mjs` — cross-process lock: persistent-file POSIX `flock` helper, atomic directory fallback.
- `atomic-log.mjs` — `AtomicEvidenceLog`, chain verification, atomic write and `recoverAtomicLog`.
- `unknown.mjs` — `resolveUnknown` quorum engine and `createResolution`.
- `verifier.mjs` — `verifyBundle`, `createCheckpoint`, `verifyContinuity`.
- `distributed-replay.mjs` — `DistributedReplayFence` with fail-closed shard consistency.
- `timestamps.mjs` — `WitnessRegistry`, witness signers, threshold `createTimestampProof` and fail-closed `verifyTimestampProof`.
- `engine.mjs` — `ExecutionTrustEngine` and `createEngine`.
- `server.mjs` — local `node:http` API and dashboard (`startTrustServer`).
- `verify-cli.mjs` — offline bundle verifier CLI.

## Minimal example

```js
import { createEngine, createSigner, KeyRegistry, verifyBundle } from "@coreguard/execution-trust";

const signer = createSigner({ keyId: "signer-1" });
const registry = new KeyRegistry([signer.registryEntry()]);
const engine = createEngine({ filePath: "/tmp/evidence-log.json", signer, keyRegistry: registry });

const auth = await engine.authorize({
  intentId: "intent-1",
  amount: 100,
  asset: "USDC",
  payee: "merchant-1",
  nonce: "nonce-1",
  issuedAt: 1700000000,
  expiresAt: 1700000300,
});
const request = await engine.requestExecution({
  authorization: auth.record,
  target: "rail:settlement",
  calldataHash: "sha256:calldata",
  issuedAt: 1700000010,
});
const observation = await engine.observe({
  request: request.record,
  source: "rpc-a",
  observedAt: 1700000020,
  issuedAt: 1700000020,
});
const bundle = await engine.exportBundle({ issuedAt: 1700000040 });
console.log(verifyBundle(bundle).verdict);
```

The example is illustrative; the runnable offline demonstration is `examples/execution-trust/demo.mjs`.

## Boundaries

- Local file storage and local HTTP server are reference shapes, not a hosted service.
- Distributed replay is a local shard-file consistency reference, not a consensus network.
- Distributed timestamps are an offline threshold-witness reference; no public witness network or transparency log is operated.
- No independent external security audit has been performed.
- `VERIFIED` means the evidence chain and bindings are valid; it is not a safety or settlement claim.
