# CG-X402-OFFER-RACE/1 — second harness and byte-identical packet run

This document records the Python harness for the pre-registered A10a/A10b
identical-offer race battery. The same frozen packet at
`spec/x402-identical-offer-v0.1.json` is executed by both runtime stacks, and
the sync and prereg outputs must be byte-identical. It is a control against
semantic drift, not a new product surface or an interop claim.

## The two harnesses

- Node battery: `packages/x402/offer-race.mjs` drives the fenced purchase gate
  wrapper and the bare gate control.
- Python battery: `implementations/python/x402_offer_race.py` is a stdlib-only
  port of the same battery (with the intent-fence pieces it uses and the
  sibling `implementations/python/x402_idempotency.py` gate). It reads the same
  frozen packet and emits the same bytes.

Neither opens a socket, signs anything, settles anything, or reads a key. The
store and the clock are injected and in-process only. `VERIFIED != SAFE`
applies unchanged: a green run is agreement with the frozen packet, not a
safety, conformance or production-readiness claim.

## Same links (sync + prereg)

Both runtime stacks expose the same two entry points:

```text
node scripts/x402-offer-race-sync.mjs --json
python3 implementations/python/x402_offer_race_sync.py --json

node scripts/x402-offer-race-prereg.mjs --json
python3 implementations/python/x402_offer_race_prereg.py --json
```

The sync links check the packet digest, contract identity, cases,
expectations, controls and determinism, and print the same six-check report
byte for byte. The prereg links re-derive the frozen packet digest, run A10a
and A10b through the fenced wrapper and the gate-only control, and print the
same report and report SHA-256 byte for byte. `--seal <file>` writes the same
sealed envelope from either runtime, and `--verify <file>` verifies a seal
written by either runtime offline without rerunning the battery.

## Guards

`test/integrations/x402-offer-race-parity.test.mjs` compares Node and Python
output bytes for both links (JSON and text), checks cross-runtime seals and
tampered-seal refusal, runs a tampered-packet negative control that must fail
identically in both runtimes, and runs the Python unit tests in
`implementations/python/test_x402_offer_race.py`.

The packet shape is still owned by `spec/x402-identical-offer-v0.1.json`; a
change to any frozen field needs a new packet id and digest, and both sync
links fail if the packet or the battery moves.
