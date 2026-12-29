# CoreGuard decision record — Milestone 1 (AER-1 / Zambo reference)

Status: synthetic/local reference path. **NOT a production authorization service.** The decision comes from `emit.mjs`; nobody types `decision.json` by hand. Step one is unsigned + pinned; issuer signature (`issuer_attestation`) is reserved for step two.

## Files

- `decision.json` — emitted CoreGuard authorization decision, canonical bytes (RFC 8785 subset, compact, UTF-8, no trailing newline), 420 bytes.
- `emit.mjs` — the emitter. Builds the record from a validated request, writes `decision.json`, then writes `manifest.json`.
- `manifest.json` — lists every file in this directory with its raw-byte SHA-256 and byte length; it does not list itself. Its SHA-256 is the external pin.
- `verify_pair.py` — Brennan Zambo's poc-v2 pair verifier (nine checks) plus the four Milestone 1 changes. Python standard library only.
- `prove.mjs` — runs the emitter, checks it against the committed `decision.json` and manifest entry, builds a pair pack in a temp directory, runs `verify_pair.py`, and prints its output.
- `fixtures.mjs` — shared synthetic fixture builder used by both `prove.mjs` and the integration test: labelled synthetic execution receipt (fresh Ed25519 key, five-member attribution commitment), zambo_execution wrapper, and pair record. Never a real execution or real receipt.

## Decision record

```json
{
  "schema": "coreguard.authorization-decision/1",
  "kind": "authorization_decision",
  "id": "7d3f5a1e-2b4c-4d5e-8f6a-9b0c1d2e3f40",
  "issuer": "CoreGuard",
  "created_at": "2026-12-29T00:00:00Z",
  "subject": "agent:poc-caller-01",
  "policy": "allow one read only price lookup for BTC; no payment, no write, no other tool",
  "scope": "single named tool call only",
  "tool_call": {"name": "live_price", "arguments": {"symbol": "BTC"}},
  "verdict": "allow"
}
```

- `output_hash` is not stored inside the record; it is `sha256:` + SHA-256 of the file bytes. The pair record and the manifest carry it.
- `created_at` is a fixed synthetic clock (`2026-12-29T00:00:00Z`); `--created-at <rfc3339>` overrides it. It is not a trusted time.
- `emit.mjs` rejects non-UUID `id`, invalid `created_at`, bad `subject`/`policy`/`scope`, bad `tool_call`, verdict other than `allow`/`hold`, unsafe integers, non-integer numbers, and lone surrogates. It exports `DEFAULT_REQUEST`, `buildDecision`, `decide`, `canonicalJson`, `sha256`, `DecisionError`.

## The four changes in `verify_pair.py`

1. **External pin + manifest entry.** The pin is required (`--expected-manifest-sha256`); missing or wrong pin fails closed (`MANIFEST_PIN_REQUIRED`, `MANIFEST_PIN_MISMATCH`). `decision.json` raw bytes must match its manifest entry, SHA-256 and byte length (`DECISION_MANIFEST_MISMATCH`; `MANIFEST_SELF_LISTED` if the manifest lists itself). These fail before any business check.
2. **Decision hash.** The recomputed hash of `decision.json` bytes must equal the hash the pair commits to in both inputs and outputs (v2 check 1 kept).
3. **Full coverage.** The pair's committed `inputs.tool_call` must equal the decision `tool_call` (name and all arguments). The execution tool name must match. Every argument the decision names must equal the execution request value. Extra execution fields (for example `upstream_url`) are reported as not authorized by the decision; they do not broaden it. The saved `result_text` is also checked against the `output.text` committed inside the execution receipt's `canonical_bytes`, not only against the wrapper field.
4. **Maker attribution (separate result).** Ed25519 over the 32-octet digest of the five-member commitment in `draft-zambo-aer1-attribution-profile-01` §4–§5.1 (`profile`, `receipt_id`, `output_hash`, `caller_scope`, `key_thumbprint`), with the RFC 7638 thumbprint recomputed from the carried JWK. Printed as `[PASS]`, `[FAIL]` or `[NOT CHECKED]` beside the pair verdict; never changes the pair verdict. Pure-Python RFC 8032, no dependency.

## Run it

Take the manifest pin from the PR/commit side (never from the same folder):

```text
sha256sum examples/aer1-decision-binding/manifest.json
python3 examples/aer1-decision-binding/verify_pair.py <pack_dir> --expected-manifest-sha256 <sha256:...>
```

Build a pack and run the verifier end to end (temp directory, the manifest pin is computed from the package manifest and passed explicitly):

```text
node examples/aer1-decision-binding/prove.mjs
node examples/aer1-decision-binding/prove.mjs --zambo-execution <path/to/zambo_execution.json>
```

Default receipt: a clearly labelled synthetic fixture generated in the temp directory with a fresh Ed25519 key. With `--zambo-execution`: a real receipt file read in place and never copied into the repository; the pair record generated in the temp directory is synthetic and labelled `DEMO_PAIR_OVER_PROVIDED_RECEIPT`. The printed `pack dir` can be re-verified with `verify_pair.py`.

`--unpinned-synthetic` is a labelled local demo only: it skips the pin comparison, keeps every other check, prints `[DEMO] UNPINNED SYNTHETIC`, and never prints a plain `PAIR VERIFIED`. Do not use it for review.

Tests:

```text
node examples/aer1-decision-binding/emit.mjs
node --test test/integrations/aer1-decision-binding.test.mjs
```

## Boundary

Synthetic fixture IDs are reserved and clearly synthetic: receipt `5a17e71c-0000-4000-8000-000000000001`, pair `5a17e71c-0000-4000-8000-000000000002` (exported as `SYNTHETIC_RECEIPT_ID` and `SYNTHETIC_PAIR_ID` from `fixtures.mjs`). They never reuse a real Zambo receipt or pair ID.

Model A v0.7 (`examples/vaultfire-model-a`) is an evidence bundle, not a decision/execution pair pack: it has no `decision.json`, `zambo_execution.json` or `pair.json`. `verify_pair.py` fails closed on the Model A folder (`DECISION_NOT_IN_MANIFEST`); it never fakes a pass there. Not claimed: production authorization service, trusted time, expiry, replay consumption, issuer signature, production key custody, independent audit, payment authority.
