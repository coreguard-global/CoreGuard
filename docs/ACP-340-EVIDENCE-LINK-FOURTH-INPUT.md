# ACP #340 evidence links: the three-field shape, its counterexample, and the fourth input

Status: runnable discussion artifact for
`agentic-commerce-protocol/agentic-commerce-protocol#340`, responding to
1OF1Research's comment
[`8064716966`](https://github.com/agentic-commerce-protocol/agentic-commerce-protocol/issues/340#issuecomment-8064716966).

## Short version

The three-field rule is a good settled-state link. It is not, by itself, an
authorization link.

A digest over `agent`, `principal`, and `settled_line` proves that the settled
record hashes to the presented link. It does not prove that the settled line is
the line the buyer approved, because all three inputs come from the settled
record. The counterexample 1OF1Research asked for therefore exists:

- buyer-approved terms: `amount_minor = 12900`, `asset = USD`;
- settled line: `amount_minor = 22900`, `asset = USD`, with the same `agent`
  and `principal`;
- recomputed three-field digest: **matches** the presented link;
- settled line matches approved terms: **false**.

So the three-field link is consistent with the settled record while the settled
amount is different from the approved amount. Adding the approved-terms digest
as a fourth input closes the "which terms" gap, but it does not remove the need
for the verifier to compare the settled line with the approved line. A changed
settled line can still hash with the correct approved-terms digest into a
valid-looking four-field link (case 4 below).

## Proposed shape

The checkout session's approved terms are hashed with a dedicated domain
separator:

```text
approved_terms_digest =
  sha256("CG-ACP-EVIDENCE-LINK/APPROVED-TERMS/1\0" || JCS(approved_terms))
```

The evidence link is then:

```text
three_field_preimage = {
  agent,
  principal,
  settled_line: { amount_minor, asset, settlement_reference }
}

four_field_preimage = {
  ...three_field_preimage,
  approved_terms_digest
}

link_digest = sha256("CG-ACP-EVIDENCE-LINK/1\0" || JCS(preimage))
```

`approved_terms_digest` can use the optional `evidence.terms_digest` already in
the #340 checkout-session shape. No new cryptography is introduced, and parties
that do not negotiate the extension are unaffected.

## Verifier requirements

1. Read `agent`, `principal`, and `settled_line` from the settlement record.
   Never read them from the session's own account of itself.
2. Recompute the link and compare it with the presented digest.
3. In four-field mode, recompute `approved_terms_digest` from the session's
   approved terms and compare it with the digest committed in the link.
4. Compare `settled_line.amount_minor` and `settled_line.asset` with the
   approved terms, and reject any mismatch. If `deal_id` is on both objects,
   require equality too.
5. If the session was approved but no settled record exists, there is no
   evidence link.

Step 4 is not optional. Without it, a fourth input makes the link bind the
session's terms digest, not the settled line to those terms.

## Runnable result

```text
node examples/acp-evidence-link/run.mjs
```

The command exits `0` only when every case matches its expected verdict.

| Case | Shape | Settled line vs approved | Settled-link digest | Authorization bound | Verdict |
|---|---|---|---|---|---|
| 1 | three-field, same line | match | matches | no | `SETTLED_LINK_CONSISTENT_AUTHORIZATION_UNBOUND` |
| 2 | three-field, changed amount | differs | **matches** | no | `REJECTED_SETTLED_LINE_DIFFERS_FROM_APPROVED` |
| 3 | four-field, same line | match | matches | yes | `AUTHORIZATION_BOUND` |
| 4 | four-field, changed amount | differs | matches | no | `REJECTED_SETTLED_LINE_DIFFERS_FROM_APPROVED` |
| 5 | four-field as bare digest, same line | match | matches | yes | `AUTHORIZATION_BOUND` |
| 6 | approved session, never settled | no settled record | no link | no | `REJECTED_NOT_SETTLED` |

Case 2 is the requested pair in full: the presented three-field digest equals
the digest recomputed from the settled record, and the settled line differs
from the approved line. In that case the session's own `session_claim` still
says `12900`; the verifier ignores that claim and reads `settled_line`
(`22900`) from the settlement record.

Case 4 is the guard against treating the fourth input as a complete fix: the
four-field digest recomputes and the approved-terms digest matches the session,
yet the settled amount differs from the approved amount, so verification fails.

## Digest values from the run

```text
approved_terms_digest          sha256:24c3cd5be822185ed78e3383fd8d0b7548635a38eadfa9f54f9bb1f0ba069d15
three_field (same line)        sha256:44dd3c40912437d340e93cf9023884e02380ad4ed1403a06a32e964c3c3fcaeb
three_field (changed line)     sha256:0b80491477355c6e05fc0a303bfd684b8fcfb3a9bce928c32d67614c0e120a98
four_field (same line)         sha256:c0f3613d8b5f1b935fa2c25baeed0ea03027a08387eef69e3ab0473706581044
four_field (changed line)      sha256:d3ceef2d282435b4dd5f3ac670719afe2da56ce263af4f37ee3a09a3c1bea7bb
```

## Boundary

- The three-field rule in the comment does not publish an exact serialization.
  This artifact fixes JCS, integer minor units, and domain separation so the
  comparison is reproducible. If 1OF1Research publishes the exact production
  rule, the example can be aligned to it.
- This artifact does not claim that the production system discussed by
  1OF1Research omits approved-terms checks elsewhere. It isolates the evidence
  link's own preimage.
- Recomputation proves consistency with caller-supplied bytes. It does not
  prove truth, safety, or authorization outside the stated comparisons.
- `VERIFIED != SAFE`; `PASS != SAFE`.

For the format-neutral conformance wording over exact carried octets, approved
terms comparison, refusals and chain omission, see
[`ACP-340-EVIDENCE-LINK-CONFORMANCE.md`](./ACP-340-EVIDENCE-LINK-CONFORMANCE.md).
For the separate issue of carried-octet digests versus profile-internal hashes
in VAR/1 and nachweis/v1, see
[`ACP-340-EVIDENCE-DIGEST-MAPPING.md`](./ACP-340-EVIDENCE-DIGEST-MAPPING.md).
