# CoreGuard Go Verifier (reference / independent)

Independent Go verifier for CoreGuard frozen fixtures. No Node.js, no SDK, no network.

## VF-CG-03

Verifies the pinned VF-CG-03 manifest (SHA-256 over raw bytes) and recomputes the 10 named decisions from the bundle inputs.

```bash
go run ./cmd/vf-cg-03-verify \
  --dir ../../examples/vaultfire-vf-cg-03 \
  --require-manifest-pin \
  --expected-manifest-sha256 sha256:b8ce64f130779550dca5e863e5efdc300464e494ca47ec6e8ce995cee3afcd0c
```

## Test

```bash
go test ./...
```

## Boundaries
- Reference/offline verifier. No live authority source, no network calls, no funds.
- `MATCH` is a review input only (not authorization/settlement/delivery). `VERIFIED != SAFE`.
- Cross-language parity target: JS + Python + Go return the same decisions for the same pinned fixture.
