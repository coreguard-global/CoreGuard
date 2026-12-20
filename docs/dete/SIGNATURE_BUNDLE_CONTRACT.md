# DETE-AUTH Signature Bundle Contract v1 (Phase 3B.3 decision record)

## Canonical bundle
A bundle is a JSON object with **exactly** these fields — no more, no fewer:
| Field | Type / encoding | Rule |
|---|---|---|
| `alg` | string | MUST be exactly `"Ed25519"`; any other value (incl. `"none"`, missing, wrong case) refuses. No negotiation. |
| `keyId` | string, 16 lowercase hex | MUST equal `sha256(SPKI-DER(public key))[0:16]` of the *presented* public key. |
| `digest` | string | MUST match `^sha256:[0-9a-f]{64}$`. |
| `signature` | string, base64 | MUST decode (strict, padded) to exactly 64 bytes; Ed25519 signature over the message below. |

**Signed message:** `coreguard-dete-auth/1\n<keyId>\n<digest>` (UTF-8, LF separators, no trailing newline).
**Domain separation:** the domain prefix is part of the signed message; a signature made for any other domain/purpose fails here by construction.
**Key representation:** PEM SPKI public key passed out-of-band; private keys never appear in bundles, logs, or fixtures.
**Serialization:** JSON object key order is semantically irrelevant (parsers compare parsed fields); duplicate keys at the raw-text level are **ambiguous and must refuse** in strict verifiers (Python `json` keeps last-wins silently — see differential case DUP; JS `JSON.parse` same — both therefore require the *exact-keys* rule plus, for raw-text inputs, a duplicate-key scan before parse — tracked as a verifier-hardening requirement, see matrix).

## Unknown/extra-field decision (resolves F1)
**Exact-keys, fail-closed.** Any extra or missing field refuses in **both** verifiers. Rationale: a bundle is a security envelope; silently ignoring attacker-added fields invites smuggling (e.g. duplicate-semantics or policy fields downstream). This matches the Python verifier's existing behavior; the JS verifier is brought into line (implementation change in this phase, tests updated to expect refusal — not a weakening).

## Downgrade & replay rules
- Non-Ed25519 public keys refuse (type-pinned, no algorithm agility).
- Signatures are timeless: replay resistance is the *ledger's* job (opKey uniqueness + epoch), not the signature's — stated, not hidden.
- A valid signature proves only: holder of the private key corresponding to the presented public key endorsed this exact digest under this domain. It proves nothing about execution occurrence, authorization legitimacy, or safety.

## Resource limits, encoding & Unicode policy (Phase 3B.6 amendment)
Enforced **before** duplicate scan, parsing semantics, and any cryptographic verification, identically in both verifiers (`verifyBundleBytes` in JS; raw-byte pre-scan in Python). See `SIGNATURE_BUNDLE_LIMITS_DECISION.md` for rationale.
- **Maximum raw size:** 65,536 bytes (UTF-8 encoded length). Larger inputs refuse even if otherwise valid. (Minimal valid bundle measures 230 bytes.)
- **Maximum nesting depth:** 100 levels of `{`/`[` nesting. Deeper inputs refuse. Counting is string-aware (braces inside strings do not count) and iterative (no recursion in the pre-scan).
- **No separate key/string length cap:** subsumed by the total size cap; revisit only with evidence of a legitimate >64KiB bundle.
- **Encoding:** UTF-8 only. A UTF-8 BOM refuses. Invalid UTF-8 refuses. Byte-holding callers MUST use the raw-byte entry points (`verifyBundleBytes` accepting Buffer/Uint8Array in JS; the file argument in Python), which decode strictly (fatal) — a JS string is already-decoded text and proves nothing about the original bytes (lossy decoders substitute U+FFFD). `verifyBundleRaw` is an **internal helper, not exported** (Phase 3B.10): it accepts only text strictly decoded by `verifyBundleBytes`. No string-based public verification API exists; `verifyRecord` is object-level only and must not receive objects from lossy decoding or untrusted JSON parsing.
- **Whitespace:** leading/trailing JSON whitespace (space, tab, CR, LF) is accepted; any non-whitespace after the top-level value refuses.
- **Unicode surrogates:** lone surrogates refuse — escaped (`\ud800` without a following `\udc00`–`\udfff`, or a lone `\udc00`–`\udfff`) and raw. Valid surrogate pairs (escaped or raw) are accepted as their decoded scalar. Malformed `\u` escapes (non-hex/short) refuse.
- **No normalization:** strings and property names are never NFC/NFD-rewritten; identity is the decoded string. Escaped-equivalent names therefore collide as duplicates (duplicate scan) and are never normalized into acceptance.
- **Ordering:** size → BOM/UTF-8 → depth/surrogate pre-scan (resource refusals) → duplicate-key refusal → parse → exact-keys/type checks → signature verification.

## Layer responsibilities (Phase 3B.7 clarification)
| Layer | Responsibility | Owner |
|---|---|---|
| Raw-byte validation | type/length of original bytes; 65,536-byte cap on original bytes; BOM check on bytes | `verifyBundleBytes` (JS) / file read (Python) |
| UTF-8 decoding | strict (fatal) decode; invalid continuation, overlong forms, truncated sequences, encoded surrogates refuse here | `TextDecoder({fatal:true})` (JS) / `bytes.decode("utf-8")` strict (Python) |
| Resource pre-scan | nesting depth ≤100; lone-surrogate & malformed-escape refusal — on decoded text, iterative | `bundleResourceRefusal` / `resource_refusal` |
| JSON parsing | well-formedness authority (`JSON.parse` / `json.loads`); duplicate scan precedes semantics | platform parsers + `findDuplicateMembers` / `object_pairs_hook` |
| Duplicate rejection | every depth, decoded-identity comparison, before verification | both verifiers (3B.4) |
| Bundle semantics | exact-keys, alg pinning, digest/signature formats, keyId fingerprint binding | `verifyRecord` / Python main checks |
| Cryptographic verification | Ed25519 verify over domain-separated message — reached only after all layers above pass | `verifyDigest` / `cryptography` |
No layer delegates its check to a later one; in particular, **no byte-level UTF-8 claim is made from a JS string** — strings enter only via strict decode or under the documented caller precondition.
