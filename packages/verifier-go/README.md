# CoreGuard Go Verifier (reference / independent)

Independent Go verification surface for CoreGuard frozen fixtures. No Node.js, no SDK dependency on JS, no network.

## What this provides
- **CLI verifier** (`cmd/vf-cg-03-verify`) — verifies VF-CG-03 manifest pin (SHA-256 raw bytes) + file hashes and recomputes 10-case decisions.
- **Go SDK** (`pkg/coreguard`) — `VerifyVFCG03Dir`, `VerifyVFCG03Files`, manifest-pin helpers, result types.
- **Adapters** (`pkg/coreguard`) — `EvidenceAdapter` interface + `FilesystemAdapter` + `InlineMapAdapter` (reference/offline).
- **Reference HTTP service** (`cmd/coreguard-verify-server`) — offline verification API (`GET /healthz`, `POST /v1/verify/vf-cg-03`).

## CLI (VF-CG-03)

```bash
go run ./cmd/vf-cg-03-verify \
  --dir ../../examples/vaultfire-vf-cg-03 \
  --require-manifest-pin \
  --expected-manifest-sha256 sha256:b8ce64f130779550dca5e863e5efdc300464e494ca47ec6e8ce995cee3afcd0c
```

## Go SDK

```go
res, _ := coreguard.VerifyVFCG03Dir("./examples/vaultfire-vf-cg-03", coreguard.VerifyOptions{
  ExpectedManifestSHA256: "sha256:...",
  RequireManifestPin:     true,
})
// res.OK, res.CaseCount, res.CaseResults
```

## Reference HTTP service

```bash
go run ./cmd/coreguard-verify-server
# PORT=8787 (default)
```

`POST /v1/verify/vf-cg-03` body (JSON):
```json
{
  "expectedManifestSha256": "sha256:...",
  "requireManifestPin": true,
  "files": { "<filename>": "<base64-raw-bytes>" }
}
```
Response: deterministic `VerifyResult` (`ok`, `caseCount`, `caseResults`, `manifestSha256`, `errors`). Fail-closed.

## Test

```bash
go test ./...
```

## Boundaries
- Reference/offline only. No live rail/authority integration, no network calls, no funds.
- `MATCH` is a review input only (not authorization/settlement/delivery). `VERIFIED != SAFE`.
- Cross-language parity target: JS + Python + Go return the same decisions for the same pinned fixture.
- HTTP service is a reference verifier, not a production trust service / KMS / custody / settlement system.
