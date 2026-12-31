# CG-ZK/1 — Proof-System Adapters and Network Adapters

**Status**: SPECIFIED · **Parent**: [`spec/CG-ZK-1.md`](CG-ZK-1.md)
**Registry**: [`packages/zk-privacy/proof-systems.mjs`](../packages/zk-privacy/proof-systems.mjs) — `GROTH16`, `PLONK_HALO2`, `STARK` are `NOT_BUILT`; `SIGMA_RANGE_MODP14` is BUILT for one statement only (self-reviewed, protocol status RESEARCH)

Two different adapters are needed, and conflating them is how a protocol gets welded to one chain and one library. They are separate seams:

- **Proof-system adapter** — *how* a claim is proven (Groth16, PLONK/Halo2, STARK-based, future).
- **Network adapter** — *where* a proof is anchored or checked (Stellar/Soroban, EVM/Core DAO, future).

CG-ZK/1 speaks to both through contracts. It never imports a proving library and never assumes a chain.

---

## 1. Proof-system adapter contract

A backend is usable only if it provides all of the following, versioned together:

| Field | Kind | Meaning |
|---|---|---|
| `id` | string | registered system name |
| `adapterVersion` | string | the adapter's own version; recorded in the envelope |
| `setupModel` | enum | `PER_CIRCUIT_TRUSTED_SETUP` \| `UNIVERSAL_OR_UPDATABLE_SETUP` \| `TRANSPARENT_SETUP` |
| `proofEncoding` | string | canonical encoding of proof bytes |
| `publicInputEncoding` | string | canonical encoding of public inputs |
| `verificationKeyId` | string | pinned key identity |
| `verify(proof, publicInputs, vk)` | function | returns `{ accepted, code }` — never a boolean alone |

Why `verify()` must return a code: a bare `false` cannot distinguish "invalid proof" from "wrong key" from "encoding error", and a verifier that cannot name the failure cannot fail closed correctly.

### Registry state (honest)

| System | Family | Setup model | Status | Measurements |
|---|---|---|---|---|
| `GROTH16` | SNARK | per-circuit trusted setup | `NOT_BUILT` | `null` |
| `PLONK_HALO2` | SNARK | universal/updatable setup | `NOT_BUILT` | `null` |
| `STARK` | STARK | transparent setup | `NOT_BUILT` | `null` |
| `SIGMA_RANGE_MODP14` | SIGMA_NIZK | transparent setup | `BUILT` (scoped: `PRIVATE_SPENDING_LIMITS` / `spend <= limit`, self-reviewed) | `research/zk/sigma-range-measurements.json` (judged `REJECT` on proof size / verifier time) |

`conforms: false` for the three research names, with the missing contract fields named. A future adapter flips that by implementing the fields — not by adding a flag. `SIGMA_RANGE_MODP14` implements all contract fields and conforms; it raises no protocol claim above RESEARCH and covers no other family or chain.

### Rules

1. **No protocol-level default system.** An envelope names its system; a missing name is `INVALID`.
2. **Version pinning.** `adapterVersion` is inside the envelope digest; drift breaks the envelope.
3. **No silent upgrade.** A new adapter version is a new verification path; old envelopes are verified by the rules of their declared version or refused.
4. **Setup transparency.** A system with a trusted setup must publish its ceremony artifacts before any claim above RESEARCH — otherwise it may be used for research vectors only.
5. **No measurement by citation.** Proof size, prover time, verifier time and memory are ours to measure, on our circuit, or they do not exist.

---

## 2. Network adapter contract

A network adapter does not prove anything. It moves a commitment or a proof to a chain, reads it back, and reports what the chain actually said.

| Method | Meaning | Allowed status values |
|---|---|---|
| `networkDomain()` | canonical domain string (`stellar:soroban`, `evm:ethereum`, `core-dao:mainnet`) | literal |
| `canHost(family)` | which proof families this network can carry | `true`/`false` per family |
| `anchor(commitmentOrProof)` | write path | `DRY_RUN` \| `NOT_AUTHORIZED` \| `NOT_BUILT` |
| `readBack(id)` | read path, must return chain-observed bytes | `DRY_RUN` \| `NOT_BUILT` |
| `verifyOnChain(proof, publicInputs)` | on-chain verification, if the network supports it | `NOT_BUILT` \| `DRY_RUN` |
| `status()` | the honest state of every method above | closed vocabulary |

The status vocabulary is closed and deliberately unflattering: `NOT_BUILT`, `DRY_RUN`, `NOT_AUTHORIZED`, `UNKNOWN`. There is no `LIVE` value in this protocol version, and `UNKNOWN` is a legitimate answer.

### What each network forces to be public

| Network | Public by construction | Therefore cannot be hidden |
|---|---|---|
| Stellar / Soroban | transaction envelope, operations, ledger, memo (if used), contract state | that a call happened, its arguments as encoded, timing |
| EVM / Ethereum / Core DAO | calldata, logs, state diffs, gas, sender | the call, its encoded inputs, linkage to the sender |
| Future adapters | declared per adapter, reviewed before use | must be written down, not assumed |

This table is the reason the protocol refuses the phrase "fully private settlement": settlement is the part a chain publishes. What a proof can hide is the *policy*, the *authorization* and the *evidence* behind the settlement — not the settlement.

---

## 3. Composition rules

1. **One envelope, one domain.** A proof anchored on two networks is two envelopes with two domains, never one envelope with an ambiguous domain.
2. **Adapter status is not a verdict.** A `DRY_RUN` anchor produces no verdict at all; it produces a record that nothing was written.
3. **No adapter may widen a claim.** An adapter that cannot verify on-chain says so and the aggregate verdict stays `NOT_PROVEN`.
4. **Read-back or it did not happen.** A write path without a read-back that returns chain-observed bytes is `NOT_BUILT` by definition.
5. **Third adapter, same contract.** Adding a network must never require touching the envelope or the gate — only a new adapter file and its status row.

---

## 4. What "supported chain" means here (and does not)

Supported means: the protocol **has a named domain and a defined adapter contract** for that chain. It does **not** mean an adapter exists, that a proof was anchored, or that a verification happened on that chain.

| Chain | Domain reserved | Adapter | Anchor | On-chain verification |
|---|---|---|---|---|
| Stellar / Soroban | yes | `NOT_BUILT` | `NOT_BUILT` | `NOT_BUILT` |
| EVM / Ethereum | yes | `NOT_BUILT` | `NOT_BUILT` | `NOT_BUILT` |
| Core DAO | yes | `NOT_BUILT` | `NOT_BUILT` | `NOT_BUILT` |
| Future networks | by registration | — | — | — |

*End of Proof-System and Network Adapters — SPECIFIED, no adapter implemented.*
