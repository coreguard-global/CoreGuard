# x402 terms canonicalization — v0.1

**Status:** `DRAFT_FOR_DISCUSSION` · **Packet:** `x402-terms-canonicalization-v0.1` · **Date:** 2026-12-08
**Context:** addendum to `x402-interop-observability-v0.1`, from the thread at
[x402-foundation/x402#4253](https://github.com/x402-foundation/x402/issues/4253).

## 1. Claim boundary

This document fixes two things and claims nothing else:

- **Fixed:** the set of code points trimmed at the ends of a field value, the per-field
  canonical form, and the encoding that turns canonical fields into one digest.
- **Not claimed:** that any implementation passes these vectors, that these names are
  final beyond this packet id, or any statement about safety, correctness under
  adversarial load, or production readiness. No interop result is reported here. No
  implementation in this repository computes x402 settlement terms or holds funds.

`VERIFIED != SAFE` and `PASS != SAFE` apply to every value in this file: a digest that
matches says the two sides canonicalized the same way, not that the payment terms are
sound.

## 2. The trim set, named

25 code points, leading and trailing only, removed at most once per end, no interior
removal:

`U+0009 U+000A U+000B U+000C U+000D U+0020 U+0085 U+00A0 U+1680 U+2000–U+200A U+2028 U+2029 U+202F U+205F U+3000`

Deliberately excluded, each for a reason a checker can be caught on: `U+001C–U+001F`
(CPython's `str.isspace` adds them), `U+FEFF` (ECMAScript `trim` removes it), `U+200B`
(in no reference set), `U+180E` (no longer `White_Space`).

"Trim" is not the rule. The set is the rule, and it is named because three runtimes
disagree at `U+0085`: one reference set includes it, one does not, and a checker that
imports a runtime's definition inherits that runtime's answer. The list and the
host-resolution layer live in [`x402-resource-url-policy-v1.mjs`](x402-resource-url-policy-v1.mjs);
the command in §13 is what keeps this paragraph true.

## 3. Control rows

Each row names the layer that refuses, so `none` never appears as a value: delegation
that can be queried beats "not applicable" that could mean either.

| code point | in White_Space | after trim | P0 | refused at | catches a checker that inherited |
|---|---|---|---|---|---|
| U+001C | no | kept | accepts | `host_resolution` | CPython |
| U+FEFF | no | kept | accepts | `host_resolution` | Node |
| U+0085 (NEL) | **yes** | stripped | `url_empty_after_trim` | `p0_parse` | Node |
| U+200B | no | kept | accepts | `host_resolution` | none — not a trim divergence |
| U+00A0 | yes | stripped | `url_empty_after_trim` | `p0_parse` | none — agreement row |
| FEFF interior | no | kept | accepts | `host_resolution` | none — tests the layer, not the set |

The interior-FEFF row is the one that makes the layer statement bite, because a
decode-time BOM strip cannot explain it. The fixture's unit is the parsed string value;
a checker that reads raw bytes and one that reads parsed JSON are different layers, and
each has to say which layer it vetoes at, or the two pass while enforcing different
things.

## 4. Per-field canonicalization

| field | canonical form | compared as | rejected, not normalized |
|---|---|---|---|
| `network` | CAIP-2, lowercase namespace | exact string | uppercase, missing namespace |
| `asset` | native sentinel, or 20 contract bytes tagged `erc20` | tag byte + 20 bytes | unknown kind |
| `payTo` | the 20 address bytes | 20 bytes | non-hex, wrong length |
| `amount` | unsigned integer, base units, minimal big-endian | integer | sign, decimal point, exponent, empty |
| `resource` | exact trimmed UTF-8 | byte equality | empty after trim |

Two decisions inside that table are meant to be argued with before any implementation
picks a side:

- **Network and asset are fields, not prefixes.** The same 20 bytes are a valid `payTo`
  on every EVM chain, and one integer means different things per asset contract. A tuple
  without them compares two different offers as one.
- **Reject, don't normalize.** An uppercase namespace, a decimal amount, a 42-character
  `payTo` that is not hex — each is a refusal with a name, not something the
  canonicalizer silently repairs. A canonicalizer that fixes input is how a producer bug
  becomes invisible in a record that looks clean.

On `resource`, the seller is authoritative: it holds the resource identity, and a buyer
whose resource differs after trim is refused. Canonicalizing both sides would turn a
wrong buyer serialization into an equally valid identity, which is the failure the field
exists to prevent.

## 5. Challenge field table

The point of a field table is to be breakable in public. Each row states the decision
this draft lands, the observation that would falsify it, the party best placed to produce
that observation, and what changes if it lands. An empty "open to challenge" column is a
table nobody can audit.

| field | decision in this draft | observation that would break it | best placed to break it | what changes if broken |
|---|---|---|---|---|
| `network` | CAIP-2 string, exact match | two implementations that both settle a payment the other refuses on the same network string | facilitator operators on a non-EVM rail | the field becomes a resolved tuple, not a string |
| `asset` | native sentinel, or tag byte + 20 contract bytes | an asset whose identity needs more than an address (more than one contract, or a denom with no contract) | non-EVM integrators | the tag byte becomes a tag + length-prefixed identity |
| `payTo` | 20 address bytes | a scheme whose payee is a name, script hash, or account id longer than 20 bytes | non-EVM integrators | `payTo` gains a kind tag, like `asset` |
| `amount` | unsigned integer in base units | an asset with non-integer divisible units, or a scheme that settles in decimal | token issuers | amount gains an exponent field instead of an implicit one |
| `resource` | seller-side trimmed UTF-8, byte equality | a resource identity that is equivalent across two absolute URLs (redirect, default port, case-normalized host) | resource-server operators | the field becomes a normalized URL form with its own rules |
| trim set | the 25 named code points | a runtime that trims a code point outside the set (or keeps one inside it) and both sides settle | whoever runs the same vector on another runtime | the set gains a row, and the packet id moves to v0.2 |
| refusal | reject, never normalize | a real producer that cannot emit canonical input and would be locked out | wallet and SDK authors | a named repair step, published as its own vector |
| digest domain | `x402-terms-v0.1` + NUL, field-tagged, length-prefixed | a collision inside the tagged encoding, or two fields that alias one tag | cryptanalysts, or anyone with a cheaper collision than the concatenation row below | the encoding changes and this packet id is retired |

Rows are meant to be attacked with a run, not with an opinion: the useful reply to any
row is a vector that disagrees.

## 6. Encoding, and why not concatenation

Field-tagged and length-prefixed: `tag (1) || length (4, uint32 BE) || payload`, ascending
tag order, behind a `x402-terms-v0.1` + NUL domain prefix. Absent omits the tag;
present-and-empty keeps the tag with length 0; duplicates are rejected rather than
last-wins.

The collision is not theoretical: `resource="12", amount="3"` and `resource="1",
amount="23"` concatenate to the same text. Measured on node v24.22.1, with the reference
in §10:

| encoding | `resource=12, amount=3` | `resource=1, amount=23` |
|---|---|---|
| raw concatenation | `a665a45920422f9d417e4867efdc4fb8a04a1f3fff1fa07e998e86f7f7a27ae3` | same digest |
| tagged, domain-prefixed | `5046befa1c078e8cbf6c272687ee171384820d6266abe6e23b845bc98307fa76` | `9df2dd8f27a1c28e8dc9eec3bae54819ed8d221a5cba73b63605fd7765e7a2c2` |

The two spellings of the same offer collapse, which is the point: `payTo` all-upper and
all-lower, and `amount` as `100000` / `0100000` / `000100000`, all produce
`d32d10d8682bd991f033088790b1058fe15958f79c87ff5b9f16019affd6a3b0`. Same terms, six
spellings, one identity.

Machine-readable vectors, including every control row and the two reject cases, are in
[`x402-terms-canonicalization-v0.1.vectors.json`](x402-terms-canonicalization-v0.1.vectors.json).

## 7. Identity is not a key

The canonical terms hash is a property of the offer. The purchase identity is a
caller-supplied id, bound to the verified payer and reserved atomically before signing.
The terms hash belongs *inside* the purchase record as a recomputable field: it lets a
third party recompute term-equivalence from records alone, and it never lets them infer
purchase-equivalence. Two independent purchases can share identical terms; one purchase
must not become new because a retry re-presents its offer.

Stated as a rule, because this is where a fingerprint gets built and then trusted for the
wrong thing: **the canonical terms hash is an identity, not a dedupe key. A derived key
that changes with spelling is worse than no key, because it looks covered.**

## 8. Provenance

- The divergence cells (`CPython 3.9.25 / Node 22.23.1 / Go 1.26.5`, including the NEL
  correction) are quoted from the reviewer comment in the thread, not re-measured here.
- The vector digests are regenerated from the reference in §10 on node v24.22.1, and
  recorded with that runtime beside them.
- The expectations are runtime-independent now that the set is named. The generators are
  not: any row regenerated by a runner should carry that runner's version beside it.

### 8.1 Corrections to the published comment

Three digests were quoted in the thread before this file existed. Re-running the shipped
reference against them produced two different outcomes, and the file lands with the
measured values:

1. The concatenation digest was published as `a665e459…`. `sha256("123")` is
   `a665a459…`; the published string had one wrong character (`e` for `a` at position 5).
   Corrected in §6.
2. The two tagged digests were published as `6aad0d41…` and `dcab069e…`. Neither is
   reproducible from the reference implementation as published: no variant of the
   documented encoding — domain prefix present or absent, tags 1–8 in either order,
   1/2/4-byte and big/little-endian lengths — yields either value (2,240 encodings
   checked). They are replaced here by `5046befa…` and `9df2dd8f…`, which the reference
   in §10 emits.

A digest that cannot be regenerated from the code shipped beside it is worse than no
digest, because it looks checked. The rule this file is held to: every hex value in this
document is an output of §10 on the stated runtime, or it is named as quoted from
somewhere else.

## 9. What a reader can verify without trusting this document

1. Run the reference in §10 against the vectors in the JSON file; every digest and every
   control row is an input/output pair.
2. Break a row of the challenge field table with a vector; a row that survives only
   because nobody wrote the vector is not a decision, it is a default.
3. Any row regenerated on another runtime should be reported with that runtime's version
   and its own digest, not merged into this table silently.

## 10. Reference implementation

Regenerates every digest in this file and every vector in the JSON. The `WS` set below
is a derived surface, not a second source: §13's command compares it against
`x402-resource-url-policy-v1.mjs`, so editing one without the other fails a run instead of
waiting for someone to notice.

```js
import { createHash } from "node:crypto";

const WS = new Set([0x09,0x0a,0x0b,0x0c,0x0d,0x20,0x85,0xa0,0x1680,
  0x2000,0x2001,0x2002,0x2003,0x2004,0x2005,0x2006,0x2007,0x2008,0x2009,0x200a,
  0x2028,0x2029,0x202f,0x205f,0x3000]); // 25, named

const trimWS = (s) => {
  const c = [...s]; let i = 0, j = c.length;
  while (i < j && WS.has(c[i].codePointAt(0))) i++;
  while (j > i && WS.has(c[j - 1].codePointAt(0))) j--;
  return c.slice(i, j).join("");
};
const field = (t, p) => {
  const l = Buffer.alloc(4); l.writeUInt32BE(p.length, 0);
  return Buffer.concat([Buffer.from([t]), l, p]);
};
const b20 = (v) => {
  if (!/^0x[0-9a-fA-F]{40}$/.test(v)) throw new Error("not 20 bytes");
  return Buffer.from(v.slice(2), "hex");
};
const amt = (v) => {
  if (!/^[0-9]+$/.test(v)) throw new Error("not an integer string");
  let n = BigInt(v); const o = [];
  while (n > 0n) { o.unshift(Number(n & 0xffn)); n >>= 8n; }
  return Buffer.from(o); // 0 -> zero length, tag still present
};

export function termsDigest(t) {
  const p = [Buffer.from("x402-terms-v0.1\0")];
  if (t.network !== undefined) p.push(field(1, Buffer.from(t.network, "utf8")));
  if (t.asset !== undefined) p.push(field(2, t.asset.kind === "native"
    ? Buffer.from([0]) : Buffer.concat([Buffer.from([1]), b20(t.asset.address)])));
  if (t.payTo !== undefined) p.push(field(3, b20(t.payTo)));
  if (t.amount !== undefined) p.push(field(4, amt(t.amount)));
  if (t.resource !== undefined) {
    const r = trimWS(t.resource);
    if (r.length === 0) throw new Error("P0_VETO: url_empty_after_trim");
    p.push(field(5, Buffer.from(r, "utf8")));
  }
  return createHash("sha256").update(Buffer.concat(p)).digest("hex");
}
```

## 11. Shared fixture, and a third reader

The resource-url rows are committed as data, not only as prose:
[`x402-resource-url-whitespace-v1.json`](x402-resource-url-whitespace-v1.json). It carries 12 rows
from Boundra's fixture at `gobeyondfj-cmd/boundra-guard@62e63c5`, kept verbatim with their expected
outcomes and the U+200B note, plus two rows this spec needs and theirs does not have:

- `feff_interior_binds` — an interior ZWNBSP. A decode-time BOM strip cannot explain this row, so it
  separates the parse layer from the trim layer instead of letting both pass while enforcing at
  different layers.
- `nel_trailing_with_content` — U+0085 asserted on a value that survives the strip, not only on the
  empty-after-trim veto.

Those rows were then run against [`scripts/x402-resource-url-check.mjs`](../scripts/x402-resource-url-check.mjs),
a third reader written from the prose in this file with no vendor adapter behind it:

| input | rows matched | report SHA-256 |
|---|---|---|
| Boundra's original fixture, 12 rows | 12 / 12 | `03b674d2a331fe98fe09afb3162ae59973f5179e2abd254a1d1ad970b5ed9536` |
| the merged fixture, 14 rows | 14 / 14 | `89848e858ec6e3eae40e56871fd8b7065d288156d47778b9bbb246a03de92fa1` |

Both hashes moved from the values first measured in this file (`68c5cad8…` and `e0071e69…`) when the layer
set gained U+001C–U+001F, which §3 had always placed at `host_resolution` and the checker did not annotate:
the report carries the layer per row, so covering the rest of the layer moves the hash without changing a
single outcome (still 12/12 and 14/14). The earlier values were correct for the narrower set, and are
recorded here rather than dropped.

Both hashes moved once more when the report stopped carrying the Node runtime version (`checkedWith`).
That field made one fixture digest differently on Node 22 and Node 24, so the pinned digest went red on
one leg and green on the other while every row still agreed; the report now covers inputs and named
outcomes only, and both legs print the same bytes. The previous pair (`c9ba5aac…` and `0985a999…`) was
correct for the runtime-carrying report, and is recorded here rather than dropped.

What that establishes: three readers now agree on the same inputs — a TypeScript adapter, a Python
runner and this checker — which is a different claim from two copies of one implementation agreeing.
What it does not establish: that any of them is conformant, that the fixture is accepted upstream, or
anything about safety. `VERIFIED != SAFE`, `PASS != SAFE`. A row that disagrees is the useful
outcome, and the disagreement is what a v2 of the fixture is for.

## 12. Running the check

`node scripts/x402-resource-url-check.mjs` runs the committed fixture; `--fixture <path>` runs
someone else's, which is the point — the same file can be pointed at any candidate row set. `--json`
prints the deterministic report whose SHA-256 is comparable across runs. It exits 1 on a row that
disagrees and 2 when a fixture has no rows at all, because a checker that reports green over nothing
is worse than no checker.

## 13. One source for the policy

The trim set, the host-resolution layer and the classification rule are stated once, in
[`x402-resource-url-policy-v1.mjs`](x402-resource-url-policy-v1.mjs). The checker in §12 imports them
from that file rather than declaring its own; the §2 list, every §3 control row and the `WS` literal in
§10 are compared against it, not maintained beside it.

`node scripts/x402-policy-sync.mjs` is that comparison. It exits 1 when §2's list differs from the set,
when any §3 cell (`in White_Space`, `after trim`, P0, `refused at`) disagrees with what the module
computes, when §10's `WS` literal differs, when §10's `trimWS` disagrees with the module on any code
point through U+3000 or on any fixture value, when the committed fixture stops reporting 14/14 with
report digest `89848e858ec6e3eae40e56871fd8b7065d288156d47778b9bbb246a03de92fa1`, or when the checker
grows a local set again. `--spec <path>` points it at a mutated copy, which is how its own negative
controls prove each check bites.

What that establishes: the four statements cannot drift without a red run. What it does not establish:
that the policy is right, or that any implementation conforms to it. `VERIFIED != SAFE`, `PASS != SAFE`.
