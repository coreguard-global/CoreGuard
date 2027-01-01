# ACP #340 digest representation rows and refId-chain fixture

Status: discussion artifact for
`agentic-commerce-protocol/agentic-commerce-protocol#340`, written in reply to
the scope/representation notes in comments `8142881671` (Prokura) and
`8153381012` (AgentKoin), extended after taheri-h's scope/signature note in
comment `8178801541`, given an explicit independence matrix after
taheri-h's note in comment `8213095446`, and tightened after taheri-h's
comment `8252349512` so a signature counts as verified only under a key pinned
separately from the bytes being checked. It is not an ACP schema change.

The question each digest answers should be visible on the row, without reading
the classifier source. This adds one offline module and synthetic fixtures:

- `examples/acp-evidence-link/digest-basis.mjs` — spec `CG-ACP-340-DIGEST-BASIS/1`
- `examples/acp-evidence-link/run-digest-basis.mjs`
- `examples/acp-evidence-link/fixtures/refid-chain/` — synthetic unsigned
  decision + execution records with a resolving `refId`, an
  `acp-evidence-links/v1` vector citing the carried bytes, and a separate signed
  companion
- `test/integrations/acp-340-digest-basis.test.mjs`

## Representation rule

Every digest row names the representation it hashed and prints the byte count
beside the hash:

| Representation | Bytes hashed |
|---|---|
| `exact-wire-bytes` | the bytes actually received, unchanged |
| `jcs-canonical-json` | RFC 8785 JCS of the parsed JSON input |
| `complete-body-after-content-decoding` | bytes after removing the declared `Content-Encoding` (`gzip` / `deflate` / `identity`) |

A row with no representation name returns `representation_missing` and hashes
nothing. An unknown name returns `representation_unsupported` and hashes
nothing. A row read under the wrong representation returns `digest_mismatch`
and names the scope and representation in the result. Nothing is guessed.

## Measured rows — Prokura pack (`e65da76`, unchanged)

| Scope | Representation | Bytes hashed | Digest | Verdict |
|---|---|---|---|---|
| `link:receipt-allow:record_digest` | `exact-wire-bytes` | 4,394 | `sha256:19605dd7…e7549fe` | `match` |
| `link:receipt-allow-compact:record_digest` | `exact-wire-bytes` | 3,306 | `sha256:f01a904b…7788d3` | `digest_mismatch` (cited digest is the pretty file's) |
| `export_proof:receipt-allow:jcs_body` | `jcs-canonical-json` | 3,087 | `sha256:806560aa…a43a0f` | `match` |
| `export_proof:receipt-allow-compact:jcs_body` | `jcs-canonical-json` | 3,087 | `sha256:806560aa…a43a0f` | `match` |
| `link:receipt-allow:record_digest_as_jcs_body` | `jcs-canonical-json` | 3,306 | `sha256:59c8b056…aa1ff9` | `digest_mismatch` |
| `link:receipt-allow:missing_representation` | — | — | — | `representation_missing` |
| `link:receipt-allow:unknown_representation` | `sha256-of-guess` | — | — | `representation_unsupported` |
| `transport:receipt-allow:after_content_decoding` (gzip) | `complete-body-after-content-decoding` | 4,394 | `sha256:19605dd7…e7549fe` | `match` |
| `transport:receipt-allow:exact_wire_bytes_compressed` (gzip) | `exact-wire-bytes` | 1,684 | `sha256:bb573ffc…c6c9537` | `digest_mismatch` |

The two encodings share one JCS body digest (`sha256:806560aa185b369497e63dce28f834fa549d237be6b1e9960e65bc7fa5a43a0f`,
3,087 bytes) while their carried digests differ. The compressed body demonstrates
that `complete-body-after-content-decoding` and `exact-wire-bytes` disagree on
the same received bytes, and the row says which one was asked for.

## Measured rows — synthetic refId chain

`fixtures/refid-chain/chain-export.json` is 2,131 bytes; its carried digest is
`sha256:6f7ec786ad5998abd9c58d975ad23f1342c4830df95fcd00e217ad7a675b0af5`.
The vector's `evidence.record_digest` cites that value; its `receipt_id` is the
internal execution record hash.

| Check | Value | Result |
|---|---|---|
| VAR/1 §8 `resolveNachweisExport` | `receipt_id` → execution → decision | `ok: true`, codes `[]`, decision `dec-acp340-chain-0001`, intent `MATCH` |
| `classifyRecord` | export carries execution `exec-acp340-chain-0001` | `in_scope_resolved`, resolver applicable |
| `link:refid-chain:record_digest` | `exact-wire-bytes`, 2,131 bytes | `match` |
| `link:refid-chain:internal_record_hash_as_record_digest` | `exact-wire-bytes`, 2,131 bytes | `digest_mismatch` (internal hash is a different rule) |
| `link:refid-chain:record_digest_as_jcs_body` | `jcs-canonical-json`, 1,666 bytes | `digest_mismatch` |
| `link:refid-chain:missing_representation` | — | `representation_missing` |
| `refid-chain:execution:internal_record_hash` | `jcs-canonical-json` over the profile field array, 400 bytes | `match`, `sha256:e8234c14…63d433` |
| `refid-chain:decision:internal_record_hash` | `jcs-canonical-json` over the profile field array, 550 bytes | `match`, `sha256:b438f90f…17c5c1` |

The fixture is synthetic and unsigned; no signatures are claimed. Its hashes
recompute with the repository's `CG-PROFILE-NACHWEIS/2` `recordHash`.

`examples/acp-evidence-link/link-scope.mjs` now classifies the execution record
when an export carries one, so a chain export is classified in scope rather
than by whichever record sits first. Decision-only exports (the Prokura pack)
are unchanged.

## Signature boundary — separate rows, same records

The unsigned chain stays unsigned. A separate companion fixture carries the
same two records (same ids, `refId` and recomputing `hash` values) with
the signatures a record issuer could add. Signature verification is reported
in its own section and never as a digest row.

`fixtures/refid-chain/chain-export-signed.json` is 2,883 bytes; its carried digest
is `sha256:97eb03285efcc61eba05db963404123ca3c46eb93f30be942b63fb0286a1485a`.
The synthetic test key is pinned in `vector-refid-chain-signed.json` as
`did:key:z6Mkfwh3TyDA9xVTdruMGRYTMED3vhVJxANDcfRp6Rbm8quc`; no private key is
kept in the repository. Each record signature is Ed25519 over its raw 32-byte
`hash`; the export proof is Ed25519 over the 2,154-byte JCS body without
`proof`.

| Signature row | Key / input | Status | Detail |
|---|---|---|---|
| `signature:refid-chain-unsigned:claim` | unsigned `chain-export.json` | `NOT_CLAIMED` | no checks run, `ok: null`, never `VALID` |
| `signature:refid-chain-signed:pinned_key` | separately pinned test did:key (`vector-refid-chain-signed.json`) | `VALID` | both record hashes recompute, both 32-byte record signatures valid, export proof valid, key pin `MATCH`, `pin_separate_from_checked_bytes: true` |
| `signature:refid-chain-signed:wrong_pinned_key` | Prokura pack's test server key used as the pin, from the separate vector | `KEY_NOT_PINNED` | crypto checks pass under the export's self-asserted key, `ok: false`, pin `MISMATCH`, `pin_separate_from_checked_bytes: true` |
| `signature:refid-chain-signed:unpinned_key` | no pin supplied | `VALID_UNPINNED` | crypto checks pass under the export's self-asserted key, `ok: false`, pin `UNPINNED` |
| `signature:refid-chain-signed:pin_from_same_bytes` | export's own `server` key used as the pin, sourced from the export bytes | `KEY_NOT_PINNED` | key matches and crypto verifies, but pin is not separate: `ok: false`, pin `NOT_SEPARATE`, issue `PIN_NOT_SEPARATE_FROM_CHECKED_BYTES` |
| `signature:refid-chain-signed:tampered_signature` | first signature character changed in memory | `INVALID` | record signature fails, export proof fails |

The two properties stay independent across the same bytes:

| Carried bytes | Cited digest | Digest row | Signature row |
|---|---|---|---|
| unsigned 2,131-byte chain | `sha256:6f7ec786…b0af5` (unsigned) | `match` | `NOT_CLAIMED` |
| signed 2,883-byte chain | `sha256:6f7ec786…b0af5` (unsigned companion) | `digest_mismatch` | `VALID` under pinned test key |
| signed 2,883-byte chain | `sha256:97eb0328…a1485a` (signed) | `match` | `VALID` under pinned test key |
| tampered signed bytes | `sha256:97eb0328…a1485a` | `digest_mismatch` | `INVALID` |

The signed chain resolves with VAR/1 §8 (`ok: true`, codes `[]`, decision
`dec-acp340-chain-0001`, intent `MATCH`) and classifies `in_scope_resolved`, as
the unsigned chain does. Both signature rows record the raw 32-byte message
length beside each signature result; neither row hashes the link bytes.

### Independence matrix emitted by the runner

`result.independence.rows` applies taheri-h's split as separate machine-readable
fields rather than one combined verdict: `digest_verdict`, `digest_ok`,
`signature_status`, `signature_ok`, `key_pin` and
`pin_separate_from_checked_bytes`. No boolean makes one check imply the other.

| Independence row | Digest | Signature | Key pin | Pin separate |
|---|---|---|---|---|
| `independence:unsigned_chain` | `match` | `NOT_CLAIMED` | `NOT_CHECKED` | `—` |
| `independence:signed_pinned` | `match` | `VALID` | `MATCH` | `true` |
| `independence:signed_wrong_pin` | `match` | `KEY_NOT_PINNED` | `MISMATCH` | `true` |
| `independence:signed_unpinned` | `match` | `VALID_UNPINNED` | `UNPINNED` | `—` |
| `independence:signed_pin_from_same_bytes` | `match` | `KEY_NOT_PINNED` | `NOT_SEPARATE` | `false` |
| `independence:signed_digest_mismatch_signature_valid` | `digest_mismatch` | `VALID` | `MATCH` | `true` |
| `independence:signed_tampered` | `digest_mismatch` | `INVALID` | `MATCH` | `true` |

The two rows taheri-h pointed to are explicit: `signed_wrong_pin` has a
matching digest and a `KEY_NOT_PINNED` signature (`signature_ok: false`), while
`signed_digest_mismatch_signature_valid` has `digest_ok: false` and a `VALID`
signature (`signature_ok: true`). The third boundary is provenance: a pin whose
source digest equals the bytes being checked reports `KEY_NOT_PINNED` with
`key_pin: "NOT_SEPARATE"` even when the key value matches `server`; a legitimate
pin from a separate artifact may name the same key without failing.

Boundary: synthetic test key only, pinned in the fixture. No key validity
window, rotation, revocation, mandate credential, gate, delivery, settlement,
network or clock check. A valid signature does not show that a receiver held the
cited `record_digest`; a matching digest does not show a signature is valid.

## Reproduce

```text
node examples/acp-evidence-link/run-link-scope.mjs
node examples/acp-evidence-link/run-digest-basis.mjs
node --test test/integrations/acp-340-digest-basis.test.mjs
```

## Pins

- `digest-basis.mjs` sha256: `89b20478fba845e298581e7aa759ec74a85214fb5743a08e9f570807c56847ae`
- `run-digest-basis.mjs` sha256: `dbf83c7ccae47667c5b206b491e73fa07a1e465623938ec2311e8d3f057f2dd2`
- `chain-export.json` sha256: `6f7ec786ad5998abd9c58d975ad23f1342c4830df95fcd00e217ad7a675b0af5`
- `vector-refid-chain.json` sha256: `b3b858ba0a7eb0120af3c71ca8f4ee8d2108a3cca3d3cfc5ef2617a1fb2916fb`
- `chain-export-signed.json` sha256: `97eb03285efcc61eba05db963404123ca3c46eb93f30be942b63fb0286a1485a`
- `vector-refid-chain-signed.json` sha256: `b8ec2f8b34abf1bb0d1c32c00b51f8e8783ac68266eef0c800d98845a861a4dc`

Boundary: offline consistency only. No network, no clock, no gate, no delivery,
no settlement. `VERIFIED != SAFE`; `PASS != SAFE`.
