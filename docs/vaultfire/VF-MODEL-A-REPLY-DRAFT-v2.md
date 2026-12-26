# Draft Reply to Vaultfire — Model A v0.1 scope (send manually)

Hi Big Homie,

Thank you. This is exactly the kind of precision I was hoping we could bring to the design.

I agree with all of your refinements. In particular, A09 should be an explicit negative boundary test: a valid `REVIEW_ONLY` receipt must never be interpreted or reused as payment or escrow-release authority.

I've also separated the beneficiary and review-recipient mismatch cases, and broken the preparation and handoff authority checks into independent missing, expired, revoked, and out-of-scope scenarios.

Your point about the evidence model is equally important. A self-consistent hash proves consistency of the committed data, not that the handoff was authorized. The receiving verifier needs its own expected request, independently accepted authority sources, and a fresh evaluation of the relevant authority state.

I've translated these points into a proposed evaluation scope covering:

- A versioned canonical evidence format under a restricted profile (`CG-VF-MA-JCS-PROFILE/1`) — deliberately not a claim of full RFC 8785 conformance; fractions/exponents are rejected by profile.
- Explicit integer minor-unit amounts and currency metadata.
- Separate preparation and handoff mandate identifiers.
- Independent request and authority expectations.
- Defined evaluation-time, freshness, and validity semantics.
- Recipient-scoped replay protection.
- The expanded A01–A09 acceptance matrix.
- Responsibilities, reproducible evidence outputs, acceptance criteria, and explicit exclusions.

I would keep the first evaluation deliberately narrow: one fictional invoice, one fixed schema version, synthetic authority fixtures, and an offline, non-executing test package.

The objective is not to demonstrate a payment flow. It is to establish, reproducibly, that the correct invoice can reach the correct reviewer under the correct authority — and that nothing in that verification can silently become financial permission.

I've also kept implementation, system access, publication, and commercial commitments outside the proposed scope. Nothing should move into implementation until the scope has been reviewed and explicitly approved.

I'd be happy for you to bring this proposal to Ghostkey for review. If the scope is acceptable, we can align on the exact evidence fields and expected outcomes before deciding whether to proceed with the narrowly defined no-cost evaluation.

I appreciate the thoughtful review and the care you're putting into these boundaries. This is a much stronger design discussion because we're testing not only what should pass, but also what must never be allowed to pass.

Best regards,

Eslam Hesham Ramadan Ebady
Founder, CoreGuard Global
https://github.com/coreguard-global/CoreGuard
https://eslamx.vercel.app/

---

Attachments/links to include when sending:

- Proposed scope: `docs/vaultfire/CG-VF-MODEL-A-SCOPE-v0.1.md`
- Reference evaluation package (CoreGuard-side, synthetic/offline, not jointly approved): `examples/vaultfire-model-a/`
