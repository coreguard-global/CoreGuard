# Reply draft — VF-CG-02-R2 fixture/sidecar confirmation

Draft for the account owner to review and send from their own account. It is
not sent by repository automation. It claims no partnership, investment,
endorsement, funding or customer relationship.

---

Hi Big Homie,

Happy New Year, and thank you to you and Ghostkey for approving the separate, no-cost Model A evaluation. I appreciate the care you are taking to keep the original experiment frozen and the comparison independent.

I agree with the proposed VF-CG-02-R2 direction, subject to freezing the exact R2 artifacts together before anything runs.

I reviewed the current pinned revision, `71ed32a5`, and built the narrow R2 fixture/sidecar layer on top of it. The short answer to your question is:

- The `/4` receiver schema, the 34-case mapping, and the JavaScript, Python and Go evaluators stay unchanged.
- The original receiver, pins and expected outcomes stay unchanged, and the original evaluation stays `NOT_EVALUATED`. R2 is a separate experiment and never substitutes for it.
- The current pipeline needed one explicit addition: a first-class R2 fixture/sidecar layer that binds the R2 receiver, the A07 supplement and the R2 run manifest before evaluation and freeze. That layer is now implemented in `examples/vaultfire-model-a-eval-v1/r2/`, with tests and a deterministic synthetic reference fixture.

What the R2 layer validates and pins:

- R2 receiver: same `/4` schema, distinct synthetic fixture identity, distinct issuer/key set and a fresh consumed replay digest disjoint from the original receiver.
- A07 supplement: SHA-256-pinned file carrying the fictional handoff preimage, the R2 receiver pin, the structured replay digest, and the derived A07b handoff id and digest. CoreGuard independently recomputes the structured digest and requires an exact match with the R2 receiver's consumed replay entry. A07b must remain distinct and must not collide with the consumed set.
- R2 run manifest: pins the R2 receiver and supplement, the upstream revision manifest, the frozen baseline and the unchanged case mapping, marks the original evaluation `NOT_EVALUATED`, and names the original fixture for lineage only.
- Freeze: the R2 supplement, run manifest and original receiver (lineage) are included in the freeze manifest and revalidated by `verify --rerun`.

The reference files under `examples/vaultfire-model-a-eval-v1/r2/reference/` are synthetic CoreGuard examples that prove the contract. They are not your fixture and are not presented as your signature or approval. Your final R2 receiver and supplement bytes still need to be supplied and frozen by both sides.

Proposed sequence for R2:

1. You supply the proposed R2 receiver and A07 supplement bytes, with their exact raw-byte SHA-256 pins and the R2 run manifest pins.
2. CoreGuard validates schema, fixture identity separation, issuer separation, replay freshness, the A07/A07b digests and all cross-file bindings.
3. We freeze the R2 run manifest together.
4. CoreGuard produces the complete 33-entry unsigned worksheet, all `READY`, with A13 intentionally unsigned.
5. Vaultfire signs those exact payloads and returns the signed fictional attestation file with its raw-byte SHA-256.
6. CoreGuard verifies the inputs and supplement binding, freezes the evidence package, runs JavaScript, Python and Go, freezes the reports, and independently reproduces them.
7. We compare all 34 actual decisions and reasons against Vaultfire's separately frozen expectations. Missing, mismatched or unevaluated cases stay visible as such.

On the next pilot: I share your interest in a bounded offline design pilot with one concrete deliverable, named technical owners, frozen inputs, measurable acceptance criteria and a written go/no-go milestone. One practical point I want to make explicit early: CoreGuard is currently founder-led and does not have a budget to self-fund an extended engineering engagement. R2 can proceed within the agreed no-cost scope. Any separate pilot requiring additional implementation or dedicated engineering time would need an agreed funding arrangement before that work begins — whether Vaultfire-funded, customer-sponsored, or supported by a mutually agreed third-party sponsor. Could you let me know which funding structure you would envisage for that separate pilot, if R2 meets the agreed acceptance criteria?

I appreciate the disciplined way you are approaching this. Freezing exact artifacts and keeping every result layer separate is the right way to build something that survives independent review.

Best regards,
Eslam Hesham
Founder, CoreGuard Global
