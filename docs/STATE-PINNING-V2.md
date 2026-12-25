# CGEP/1:STATEPIN2 — State-pinning v2

**Status:** implemented for receipts that opt in with `statePinningScheme`. Legacy receipts keep the v1 presence-only rule. The v2 golden receipt is currently **UNANCHORED / Anchor NOT_RUN**; the anchored v1 receipt stays valid and untouched.

**Boundary:** `VERIFIED ≠ SAFE`. The rule proves that the execution pin is bound to the receipt block and the trace block, and that the simulation pin is distinct. It does not prove execution safety or settlement.

---

## 1. Why v2 exists

Legacy `STATE_PINNING` (v1) only checks that `simulation` and `execution` pins are present. It does not check that:

- `execution.blockHash` / `execution.blockNumber` equal the receipt's top-level `blockHash` / `blockNumber`;
- `execution.*` equals the trace block (`trace.blockHash` / `trace.blockNumber`);
- the simulation pin differs from the execution pin;
- the pins are well formed;
- the evidence bundle pins match the receipt pins.

The anchored v1 golden receipt has `execution.blockHash = 0xbbbb…bbbb` while its receipt and trace block hash is `0x000…00bb`. Its receiptId `0xd4ddd022…` is anchored on Core Mainnet and pinned in `docs/rc-manifest-2026-09-19.json`, so those bytes are frozen. v2 is additive: new receipts opt in and get a new receiptId; the old receipt and its anchor remain valid.

## 2. Opt-in marker

- Receipt field: `statePinningScheme: "CGEP/1:STATEPIN2"`.
- The field is part of the receipt payload, so it changes `receiptId`.
- Receipts without the field (or with `null`) use the unchanged v1 presence-only check.
- `createReceipt` accepts only the exact v2 value and throws `TypeError` for any other non-undefined value.
- The verifier fails closed on an unknown non-null scheme value with `STATE_PINNING_UNKNOWN_SCHEME`.
- `guard.verify` receipt derivation requires an explicit simulation pin `{ blockNumber, blockHash }` that differs from the execution pin in both hash and block number. Without it derivation throws `TypeError`; an equal pin throws `RangeError`. Every derived receipt carries `statePinningScheme: "CGEP/1:STATEPIN2"`; it never pins simulation to the execution block, and it never claims v2 without distinct simulation evidence. Existing receipts without the marker stay on the unchanged v1 rule.

## 3. Rules

When the receipt carries the v2 marker, `STATE_PINNING` evaluates these rules:

| Rule | Requirement | Failure code |
|---|---|---|
| R1 | `simulation` and `execution` exist; `blockNumber` is a canonical unsigned decimal string; `blockHash` is `0x` plus 64 hex characters | `STATE_PINNING_MALFORMED` |
| R2 | `execution.blockHash` equals `receipt.blockHash` (case-normalized) and `execution.blockNumber` equals `receipt.blockNumber` | `STATE_PINNING_EXECUTION_BLOCK_MISMATCH`, `STATE_PINNING_EXECUTION_NUMBER_MISMATCH` |
| R3 | Trace is supplied, and `trace.blockHash` / `trace.blockNumber` equal `execution.*`. Trace absent gives `NOT_RUN` (no failure code, no violations; detail: "State pinning requires the trace (CGEP/1:STATEPIN2): trace block binding not checked"), which makes the claimed level `UNVERIFIED` (never `VERIFIED`) | `STATE_PINNING_TRACE_BLOCK_MISMATCH`, `STATE_PINNING_TRACE_NUMBER_MISMATCH`; no code on `NOT_RUN` when trace is absent |
| R4 | Simulation pin differs from execution pin in both hash and block number | `STATE_PINNING_SIMULATION_EQ_EXECUTION_HASH`, `STATE_PINNING_SIMULATION_EQ_EXECUTION_NUMBER` |
| R5 | When an evidence bundle is supplied, its `execution.*` and `simulation.*` pins equal the receipt pins | `STATE_PINNING_EVIDENCE_PIN_MISMATCH` |

Outcome mapping:

- Any FAIL rule → `STATE_PINNING FAIL` → verdict `INVALID` (contradiction dominates).
- No FAIL but trace absent → `STATE_PINNING NOT_RUN` → `STATE_PINNING` is required at L0+, so the verdict is `UNVERIFIED`.
- All checks pass → `STATE_PINNING PASS` with detail `State pinning is consistent (CGEP/1:STATEPIN2: execution ↔ receipt ↔ trace; simulation pin distinct)`.

`STATE_PINNING` keeps its name and its place in `REQUIRED_BY_LEVEL` (L0/L1/L2). Receipts that claim a level without a trace cannot be `VERIFIED` under v2.

Receipts that declare no simulation (for example WS-4 execution attestations that carry `SIMULATION NOT_RUN`) do not carry the v2 marker; they stay on their existing profile. A future rule can define a no-simulation variant.

## 4. Golden v2 receipt and evidence

- Receipt: `examples/state-pinning-v2/receipt-valid.json`
- Bundle: `examples/state-pinning-v2/verify-bundle.json`
- Builder: `scripts/build-state-pinning-v2-golden.mjs` (deterministic, pinned clock, refuses to overwrite differing bytes without `--force`)
- ReceiptId: `0x95adb2e0425f4ff9d8ff11ee31f5791012478f9a31f5bcf98782309bf1a2481f`
- Pins: receipt/top-level/execution/trace block = `0x000…00bb` / `123456`; simulation = `0xcccc…` / `123450`
- State delta: canonical `CGEP/1:STATEDELTA` commitment in the evidence bundle, so `STATE_DELTA_CANONICAL` can recompute it

The builder reads the frozen transfer intent, policy and trace files and writes only into `examples/state-pinning-v2/`.

## 5. Anchor status and migration

| Receipt | receiptId | Status |
|---|---|---|
| v1 golden `examples/transfer/receipt-valid.json` | `0xd4ddd02204f55662ef7db62b7a720c7e8dbff8d92a1cc621df22cf1b5dc22627` | **ANCHORED** (Core Mainnet, EvidenceRegistry V1 `0x86da416fd82a6281dbe5200c15ebf96f26df4974`, commitIntent tx `0x3a08cb31…`, block `40540450`) — unchanged and valid |
| v2 golden `examples/state-pinning-v2/receipt-valid.json` | `0x95adb2e0425f4ff9d8ff11ee31f5791012478f9a31f5bcf98782309bf1a2481f` | **UNANCHORED / Anchor NOT_RUN** — separate commitment; a new anchor needs explicit owner approval and gets its own evidence file and STATUS row |

Rules for the future v2 anchor (when approved):

1. Do not modify any frozen v1 file: `examples/transfer/receipt-valid.json`, `receipt-invalid.json`, `verify-bundle.json`, `scripts/anchor-proof.json`, `scripts/live-anchor-planned.json`, `evidence/gate-3.6-november-mainnet-anchor-2026-11-17.json`, `docs/rc-manifest-2026-09-19.json`. A guard test freezes their SHA-256 digests.
2. Compute a new commitment for the v2 receipt to a NEW planned file (never overwrite `scripts/live-anchor-planned.json`).
3. After owner authorization, submit a new `commitIntent` (and `anchorProof`) on the same immutable EvidenceRegistry V1, following the November precedent.
4. Record the new transaction, block, `IntentCommitted` event and cross-RPC readbacks in a new dated evidence file `evidence/state-pinning-v2-anchor-<UTC>.json`.
5. Add a new row in `docs/STATUS.md`; do not replace the November rows.

## 6. Verification notes

- Verifier source: `packages/verifier/index.js` exports `STATE_PINNING_SCHEME_V2`.
- Evidence source: `packages/evidence/index.js` accepts the additive `statePinningScheme` field.
- Tests: `test/anchor/state-pinning-v2.test.js`, `test/ci/golden-v1-anchor-immutability.test.js`, `test/ci/deterministic-receipts.test.js`, `test/sdk/guard.test.js`.
- The v1 golden receipt and bundle still verify as `VERIFIED` with the exact legacy detail `State pinning is consistent`.
