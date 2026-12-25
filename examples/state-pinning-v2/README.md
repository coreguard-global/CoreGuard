# State-pinning v2 golden fixture (`CGEP/1:STATEPIN2`)

This directory holds the NEW state-pinning v2 reference receipt and its evidence bundle.

- `receipt-valid.json` — a `CGEP/1` receipt that opts into the v2 state-pinning rule with `statePinningScheme: "CGEP/1:STATEPIN2"`.
- `verify-bundle.json` — the matching `CGEP/1:VERIFY-RUN` bundle (receipt + evidence bundle + intent + policy + trace).

The fixture is built deterministically by `scripts/build-state-pinning-v2-golden.mjs` from the frozen `examples/transfer/{intent,policy,trace}.json` files. The receipt time is pinned through the injectable clock, so re-running the builder leaves both files byte-identical.

What makes it v2-consistent:

- The receipt's top-level `blockHash` / `blockNumber` equal `execution.blockHash` / `execution.blockNumber` and the trace block (`0x000…00bb` / `123456`).
- The simulation pin is a different block (`0xcccc…` / `123450`), so it is never equal to the execution pin.
- The evidence bundle carries the same execution and simulation pins, plus a canonical state delta committed as `CGEP/1:STATEDELTA`.

The anchored v1 receipt `examples/transfer/receipt-valid.json` (receiptId `0xd4ddd022…`, anchored on Core Mainnet) is untouched and stays valid. The v2 receipt is a separate commitment with its own receiptId and is currently unanchored (`UNANCHORED / Anchor NOT_RUN`). Any on-chain anchor for v2 is a new, separately recorded transaction that requires explicit owner approval; it never replaces the v1 anchor.

Boundary: `VERIFIED ≠ SAFE`. This fixture proves pin consistency, not execution safety.
