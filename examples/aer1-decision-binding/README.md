# CoreGuard decision record — Milestone 1 (AER-1 / Zambo reference)

Status: synthetic/local reference path. **NOT a production authorization service.** The decision comes from `emit.mjs`; nobody types `decision.json` by hand. Step one is unsigned + pinned; issuer signature (`issuer_attestation`) is reserved for step two.

## Files

- `decision.json` — emitted CoreGuard authorization decision, canonical bytes (RFC 8785 subset, compact, UTF-8, no trailing newline), 420 bytes.
- `emit.mjs` — the emitter. Builds the record from a validated request, writes `decision.json`, then writes `manifest.json`.
- `manifest.json` — lists every file in this directory with its raw-byte SHA-256 and byte length; it does not list itself. Its SHA-256 is the external pin.
- `verify_pair.py` — Brennan Zambo's poc-v2 pair verifier (nine checks) plus the four Milestone 1 changes. Python standard library only.
- `prove.mjs` — runs the emitter, checks it against the committed `decision.json` and manifest entry, builds a pair pack around a caller-supplied receipt in a temp directory, runs `verify_pair.py`, and prints its output. A receipt path is required (`--zambo-execution <path>`); the receipt is read in place and never copied into the repository.
- `cases.json` + `cases.mjs` — 34-case emitter conformance fixture and runner (26 valid emissions, 8 rejections).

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
- `emit.mjs` does basic shape checks only: non-UUID `id`, malformed `created_at`, and bad `tool_call` fail, and `canonicalJson` rejects unsafe integers and non-integer numbers. Other fields are not validated. It exports `DEFAULT_REQUEST`, `buildDecision`, `decide`, `canonicalJson`, `sha256`.

## The four changes in `verify_pair.py`

1. **External pin + manifest entry.** The pin is required (`--expected-manifest-sha256`); missing or wrong pin fails closed (`MANIFEST_PIN_REQUIRED`, `MANIFEST_PIN_MISMATCH`). `decision.json` raw bytes must match its manifest entry, SHA-256 and byte length (`DECISION_MANIFEST_MISMATCH`; `MANIFEST_SELF_LISTED` if the manifest lists itself). These fail before any business check.
2. **Decision hash.** The recomputed hash of `decision.json` bytes must equal the hash the pair commits to in both inputs and outputs (v2 check 1 kept).
3. **Full coverage.** The pair's committed `inputs.tool_call` must equal the decision `tool_call` (name and all arguments). The execution tool name must match. Every argument the decision names must equal the execution request value. Extra execution fields (for example `upstream_url`) are reported as not authorized by the decision; they do not broaden it.
4. **Maker attribution (separate result).** Ed25519 over the 32-octet digest of the five-member commitment in `draft-zambo-aer1-attribution-profile-01` §4–§5.1 (`profile`, `receipt_id`, `output_hash`, `caller_scope`, `key_thumbprint`), with the RFC 7638 thumbprint recomputed from the carried JWK. Printed as `[PASS]`, `[FAIL]` or `[NOT CHECKED]` beside the pair verdict; never changes the pair verdict. Pure-Python RFC 8032, no dependency.
5. **Evidence citation (optional, separate result).** The pair payload may cite the untouched Model A v0.7 package in `inputs.evidence`:

   ```json
   {
     "schema": "coreguard.evidence-citation/1",
     "package": "vaultfire-model-a",
     "version": "0.7",
     "manifest_sha256": "sha256:30a9d2dd525dc593f01ade5a300d1f3572990ea8d1dd49b88c38201f8412ffff",
     "bundle_sha256": "sha256:92929eb38a514d3dd9c5d9ba551191c6c77b3be5fc0d15c12e60cb604a5bcd76"
   }
   ```

   `prove.mjs` adds this member with `--model-a <dir> --model-a-pin <sha256:...>`; the pin is the external manifest pin and is required. `verify_pair.py` prints `[NOT CHECKED]` when the member is absent (or when `--model-a-dir` is not supplied), `[PASS]` when the cited hashes match the package bytes, and `[FAIL]` on a mismatch. It is reported beside the pair verdict and never changes the verdict. The Model A package bytes are only read, never changed.

## Run it

Take the manifest pin from the PR/commit side (never from the same folder):

```text
sha256sum examples/aer1-decision-binding/manifest.json
python3 examples/aer1-decision-binding/verify_pair.py <pack_dir> --expected-manifest-sha256 <sha256:...>
```

Build a pack and run the verifier end to end (temp directory, the manifest pin is computed from the package manifest and passed explicitly):

```text
node examples/aer1-decision-binding/prove.mjs --zambo-execution <path/to/zambo_execution.json>
```

Add the optional Model A v0.7 citation (the pin is the external manifest pin from the evaluated commit):

```text
node examples/aer1-decision-binding/prove.mjs --zambo-execution <path/to/zambo_execution.json> \
  --model-a examples/vaultfire-model-a \
  --model-a-pin sha256:30a9d2dd525dc593f01ade5a300d1f3572990ea8d1dd49b88c38201f8412ffff
```

To check a citation against the package bytes, pass `--model-a-dir examples/vaultfire-model-a` to `verify_pair.py`.

The receipt file is the caller's; the pair record generated in the temp directory is synthetic and labelled `DEMO_PAIR_OVER_PROVIDED_RECEIPT`. The printed `pack dir` can be re-verified with `verify_pair.py`. Synthetic execution receipts used by the integration test are built inside `test/integrations/aer1-decision-binding.test.mjs` only and never ship in this folder.

`--unpinned-synthetic` is a labelled local demo only: it skips the pin comparison, keeps every other check, prints `[DEMO] UNPINNED SYNTHETIC`, and never prints a plain `PAIR VERIFIED`. Do not use it for review.

Tests:

```text
node examples/aer1-decision-binding/emit.mjs
node examples/aer1-decision-binding/cases.mjs
node --test test/integrations/aer1-decision-binding.test.mjs
```

## 34-case emitter conformance fixture

`cases.json` (`coreguard.aer1-decision-binding.cases/1`) pins 34 cases in the Model A acceptance style:

- **26 valid cases (C01–C26):** the default request plus string escaping (quotes, backslash, newline, tab, CR, U+0001, non-ASCII), UTF-16 key order for ASCII and non-ASCII keys, nested objects/arrays/null/booleans, max/min safe integers, `-0` → `0`, multiple and empty arguments, `hold` verdict, leap-day / fractional / epoch timestamps, alternate UUID and Unicode subject, long policy. Each pins canonical byte length and `output_hash`.
- **8 rejection cases (C27–C34):** unsafe integers (direct and nested), non-integer number, numeric-offset timestamp, non-UUID id, `tool_call.arguments` not an object, missing tool name. Each must throw.

`cases.mjs` prints `AER1-DECISION-EMITTER: OK (34 cases: 26 emitted, 8 rejected)`.

## Boundary

Synthetic fixture IDs in the integration test are reserved and clearly synthetic: receipt `5a17e71c-0000-4000-8000-000000000001`, pair `5a17e71c-0000-4000-8000-000000000002`. They never reuse a real Zambo receipt or pair ID.

Model A v0.7 (`examples/vaultfire-model-a`) is an evidence bundle, not a decision/execution pair pack: it has no `decision.json`, `zambo_execution.json` or `pair.json`. `verify_pair.py` fails closed on the Model A folder (`DECISION_NOT_IN_MANIFEST`); it never fakes a pass there. The optional evidence citation in `inputs.evidence` only references the Model A package by its manifest pin and `bundle.json` digest; the Model A package bytes are unchanged. Not claimed: production authorization service, trusted time, expiry, replay consumption, issuer signature, production key custody, independent audit, payment authority.
