# Signature Bundle Resource Limits — Decision Record (Phase 3B.6)

## Basis (measured, not invented)
- Minimal valid bundle: **230 bytes** (Ed25519 sig 88 b64 chars + 16-hex keyId + sha256 digest + field names). Any legitimate bundle is ≤ ~256 bytes unless future alg/keyId formats change (contract is v1-fixed).
- Largest JSON artifact in-tree: 88,147 bytes (observation rows — not bundles). No legitimate bundle approaches it.
- Parser costs today: JS scanner is recursive per nesting level; Python json is recursive in C. Depth 5000 was handled/fail-closed in tests but is unbounded in principle.

## Decisions (enforced identically in JS + Python, BEFORE signature verification)
| Limit | Value | Rationale |
|---|---|---|
| Max raw bundle size | **65,536 bytes (64KiB)** | ~285× the minimal bundle; generous headroom for whitespace/comments-style variation while bounding memory/CPU on hostile input. Larger inputs refuse even if otherwise valid. |
| Max JSON nesting depth | **100** | Bundles nest ≤2 legitimately (top object only). 100 is far above legitimate need and far below stack-risk territory for both recursive parsers. Depth counted on `{`/`[` nesting. |
| Max key/string length | **no separate limit** | Subsumed by the 64KiB total cap; a separate cap would be arbitrary without a caller need. NOT_DECIDED beyond the total cap — revisit only with evidence of a legitimate >64KiB bundle. |
| Encoding | **UTF-8 only; BOM refused** | JSON text exchanged as UTF-8 (RFC 8259 §8.1 recommends no BOM; parsers here treat BOM as malformed — pinned by test). Invalid UTF-8 refuses. |
| Whitespace | Leading/trailing JSON whitespace (space/tab/CR/LF) accepted; anything else after the value refuses | matches both parsers' native behavior, now pinned. |
| Unicode surrogates | **Lone surrogates refuse** (high alone, low alone); valid pairs accepted as their decoded scalar | `JSON.parse`/`json` both *accept* lone surrogates into strings — an interop ambiguity (JS strings are UTF-16 code units; Python str is code points). Refusing lone surrogates removes the divergence class entirely. Escaped-equivalent keys already refuse via duplicate scan. |
| Normalization | **None** — no NFC/NFD rewriting anywhere (AER-1 principle carried over) | measured: reordered/escaped forms behave per decoded identity, never normalized |

## Enforcement points
- JS: `verifyBundleBytes` (3B.7) enforces the byte cap on original bytes, refuses BOM, decodes UTF-8 strictly (fatal), then the internal pipeline (`verifyBundleRaw`, not exported since 3B.10) runs depth/surrogate pre-scan (iterative) → duplicate scan → parse → record verify. No string API is exported; byte validity is never claimed from a string.
- Python: reads raw bytes → byte length → BOM/strict-UTF-8 decode → depth/surrogate pre-scan → `object_pairs_hook` duplicate rejection → parse → verify.
- Ordering guarantee: resource/encoding refusals happen **before** cryptographic verification in both (tested by fixtures whose signatures are valid but limits are violated).
