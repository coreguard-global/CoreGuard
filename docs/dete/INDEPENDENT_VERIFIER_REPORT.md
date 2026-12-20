# DETE Independent Verifier Report (`scripts/dete-verify.py`)

Second implementation (stdlib Python, no shared code with `dete.mjs`): recomputes the hash chain from presented bytes, validates seq/prevHash linkage and state transitions, classifies ops by final state.

Measured:
- Good ledger (executed + reserved-unknown ops): `ok:true`, exit 0 — agrees with JS scan.
- Tampered ledger (decision ALLOW→DENY post-hoc): `ok:false`, `seq 1: hash-chain mismatch`, exit 1.
- Malformed/truncated lines: named problems, exit 1 (fail-closed).

Common-mode residual: both implementations encode the same canonical-JSON + domain-string specification; a spec-level error would be common-mode. Escaping divergence would refuse in Python (fail-closed direction).
