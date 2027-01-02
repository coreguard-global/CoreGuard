# Distributed Trusted Timestamps (Witness Checkpoint Anchoring)

**Status:** offline reference protocol IMPLEMENTED and tested in `packages/execution-trust/timestamps.mjs`, the package verifier, the standalone zero-import verifier and both CLIs. **NOT_DEPLOYED**: no public witness network, no transparency log and no third-party timestamping authority is operated or claimed. Independent audit is **NOT_PERFORMED**.

## Why this exists

A signed continuity checkpoint proves that the log head was signed by a known key. It does not prove *when* the checkpoint existed, and it cannot stop a rollback by a party that holds the signing key. A distributed timestamp adds an independent time witness: several distinct registered witnesses each sign the checkpoint digest, and the verifier requires a threshold of valid, fresh receipts before the bundle is accepted.

## Protocol

- Proof protocol: `CG-ET/1:TIMESTAMP-PROOF` (version 1)
- Witness registry protocol: `CG-ET/1:WITNESS-REGISTRY` (version 1)
- Receipt schema: `coreguard.execution-trust.witness-receipt/1`
- Signature: Ed25519 over canonical JSON, same primitive as records
- Verdict: `VALID_TIMESTAMP_PROOF` or `INVALID`

A timestamp proof binds:

- `checkpointId`, `checkpointDigest` (digest of the checkpoint payload without the signature), `head`, `seq`, `count`;
- `required` threshold, `issuedAt`, `expiresAt`;
- a `witnessRegistry` snapshot and one signed receipt per witness.

Each receipt repeats the checkpoint binding, `witnessId`, `required`, `issuedAt` and `expiresAt` and is signed by that witness key.

## API

```js
import {
  createWitnessSigner,
  createWitnessRegistry,
  createTimestampProof,
  attachTimestampProof,
  verifyTimestampProof,
  verifyBundle,
} from "@coreguard/execution-trust";

const witnesses = [1, 2, 3].map((n) =>
  createWitnessSigner({ witnessId: `witness-${n}`, keyId: `witness-key-${n}` })
);
const registry = createWitnessRegistry(witnesses.map((w) => w.registryEntry()));

const proof = createTimestampProof({
  checkpoint: bundle.checkpoint,
  registry,
  witnesses: witnesses.slice(0, 2),
  issuedAt: now + 50,
  expiresAt: now + 200,
  required: 2,
});

const timedBundle = attachTimestampProof(bundle, proof);
const result = verifyBundle(timedBundle, { now: now + 55 });
// result.checks.timestamp === true, result.timestamp.verdict === "VALID_TIMESTAMP_PROOF"
```

`verifyTimestampProof(proof, { checkpoint, witnessRegistry, required, now, maxClockSkew, deadline })` verifies a proof directly. `witnessRegistry` overrides the registry embedded in the proof; an external operator should pin the registry out of band for a stronger trust root. `verifyWitnessReceipt(receipt, registry, options)` verifies one receipt.

`WitnessRegistry` rejects duplicate `witnessId`, duplicate `keyId` and duplicate `publicKey`, so one operator cannot fill the quorum with the same identity.

## Fail-closed checks

| Failure | Code |
|---|---|
| Missing or malformed proof | `TIMESTAMP_PROOF_REQUIRED`, `TIMESTAMP_PROOF_INVALID` |
| Missing checkpoint or checkpoint binding mismatch | `CHECKPOINT_REQUIRED`, `CHECKPOINT_DIGEST_MISMATCH`, `CHECKPOINT_ID_MISMATCH`, `CHECKPOINT_HEAD_MISMATCH`, `CHECKPOINT_SHAPE_MISMATCH` |
| Unknown or mismatched witness key | `WITNESS_UNKNOWN`, `WITNESS_KEY_MISMATCH` |
| Duplicate witness receipt | `DUPLICATE_WITNESS` |
| Revoked, retired, expired or not-yet-valid key | `KEY_REVOKED`, `KEY_RETIRED`, `KEY_EXPIRED`, `KEY_NOT_YET_VALID` |
| Invalid or tampered signature | `SIGNATURE_INVALID`, `SIGNATURE_MALFORMED`, `SIGNATURE_ALG_UNSUPPORTED` |
| Quorum below threshold | `INSUFFICIENT_QUORUM` |
| Proof or receipt ahead of verifier clock | `TIMESTAMP_IN_FUTURE`, `RECEIPT_IN_FUTURE` |
| Expired proof | `TIMESTAMP_PROOF_EXPIRED` |
| Proof issued after required deadline | `DEADLINE_NOT_SATISFIED` |
| Registry with duplicate identities or invalid status | `DUPLICATE_WITNESS_ID`, `DUPLICATE_KEY_ID`, `DUPLICATE_PUBLIC_KEY`, `KEY_STATUS_INVALID` |
| Bundle requires a timestamp but has none | `TIMESTAMP_PROOF_REQUIRED` |

## Bundle and CLI integration

A bundle may include `timestampProof`. `verifyBundle(bundle, options)` and `verifyBundleStandalone(bundle, options)` verify it when present. Without a proof and without `requireTimestamp`, the existing bundle result shape is unchanged.

Options: `requireTimestamp`, `witnessRegistry`, `now`, `requiredWitnesses`, `timestampDeadline`, `maxClockSkew` (default 60 seconds).

Both CLIs accept:

```text
--require-timestamp
--witness-registry <file.json>
--now <unix-seconds>
--deadline <unix-seconds>
--required <n>
--max-clock-skew <seconds>
```

Example:

```text
$ node examples/execution-trust/verify-bundle.mjs --bundle timed-bundle.json \
    --require-timestamp --witness-registry witness-registry.json \
    --now 1700000050 --deadline 1700000050 --required 2
$ node packages/execution-trust/verify-cli.mjs --bundle timed-bundle.json --require-timestamp
```

Exit code `0` means every check passed; `1` means at least one check failed and `errors` names the codes.

## Threat model and limits

- **Witness collusion:** the threshold only helps if the witnesses are independently operated. The registry pins identities; a compromised threshold is outside the protocol.
- **Registry substitution:** an embedded registry is part of the proof and can be replaced by an attacker who rebuilds the bundle. The verifier should pin `--witness-registry` from an external trusted source. This is the same trust-root rule as the bundle `keyRegistry`.
- **Clock assumptions:** freshness and future-skew checks use the verifier's clock (`now`, `maxClockSkew`). A wrong verifier clock can reject a valid proof or accept a stale one; clock monitoring is an operational control.
- **No production anchoring:** this reference signs checkpoints locally and stores receipts in the bundle. Publishing checkpoint digests to a public transparency log or a real distributed witness service is **NOT_BUILT**.
- **VERIFIED != SAFE:** a valid timestamp proves checkpoint timing under these assumptions, not payment safety, settlement finality or regulatory compliance.
