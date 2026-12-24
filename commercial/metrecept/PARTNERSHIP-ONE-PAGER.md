# CoreGuard × Metrecept — Partnership One-Pager (Draft)

**Status:** proposal only. Not an agreement. No partnership, endorsement, customer relationship, or revenue share is claimed until both parties sign a written agreement.

**Owner:** Eslam (CoreGuard) · Ivan (Metrecept)  
**Last updated:** 2026-12-24  
**Source thread:** ACP issue #329 and #340 (public technical discussion)

---

## 1. Purpose

This page sets out one possible working shape between CoreGuard and Metrecept. It separates three things that must not be mixed:

1. What each side can prove today.
2. What a no-fee synthetic fixture pilot would test.
3. What a paid production engagement would cost and who does what.

Nothing here is a signed deal. The goal is to make the scope, the boundary, and the money explicit before anyone signs.

---

## 2. What exists today (verifiable)

| Item | Status |
|---|---|
| CoreGuard open offline baseline (VAR/1) | Published; 12/12 probes, 11 facts, 12 named gaps; independently replayed by a third party on commit `cbe1b9a` |
| Metrecept public Merkle clock + OTS/Bitcoin anchor | Live; slot `20261222T23Z` sealed and independently recomputed by CoreGuard |
| Metrecept design-partner clock key | Issued; works only on `POST /v1/clock/leaf`; 401 elsewhere; 90-day window; rotatable |
| CoreGuard sealed fixture capture for slot `20261224T02Z` | Committed; closes `CLOCK_ANCHOR_MISSING` for the synthetic fixture only |
| Signed pilots, paid customers, endorsements | None on either side |

---

## 3. Three layers (no overlap)

| Layer | What it covers | Who supplies it | What it cannot cover |
|---|---|---|---|
| Offline consistency (caller-supplied bytes) | CoreGuard baseline + verifier | CoreGuard | Time, authority, policy effect |
| Independent time / external assurance | Sealed clock leaf, inclusion proof, signed report | Metrecept | Offline proof of the original bytes |
| Signature / integrity divergence fixtures | Verifier-divergence corpus | Correctover (licensed, attributed) | Clock and gate layers |

Rule: no layer is credited for a check its offline artifact cannot perform. Gap names stay separate from probe verdicts.

---

## 4. Public integration (free, open)

- Shared naming sentence, approved by Ivan, with no partnership or endorsement claim beyond that sentence.
- Shared three-way boundary matrix and runnable check in CoreGuard.
- Offline verifier and handoff ZIP format (VAR/1 receipt, intent JSON, baseline, pins, SHA-256 manifest).
- No credentials, no private endpoints, no fees.

This layer is available to anyone. It does not require a signed agreement.

---

## 5. Synthetic fixture pilot (design-partner key)

**Scope.** Seal the synthetic VAR/1 fixture body digest as an external leaf in Metrecept's public Merkle clock and return the slot reference and inclusion proof.

**What it proves.** `CLOCK_ANCHOR_MISSING` closes for that one synthetic record. The other five gaps stay open and named.

**Key handling.** The key is stored only in an environment variable on CoreGuard's side, outside the repository and outside any public thread. It is never committed or quoted. Sealing runs outside the offline verifier.

**Terms offered by Ivan.** Zero fee, no referral, no lock-in, 90-day design-partner window, rotatable by Metrecept at any time.

**Status.** Key pending delivery through a private channel (GitHub Private Vulnerability Reporting or email). No production data is involved.

---

## 6. Production commercial layer (paid)

**Metrecept layer.** Evidence pack at £250, as stated by Ivan. Covers an existence time bound and a signed report a counterparty or dispute process can rely on.

**CoreGuard layer.** Handoff ZIP and offline baseline: receipt, intent JSON, `baseline.json`, pins file (issuer key, public key, validity window), and SHA-256 manifest naming each file and its source pin.

**Combined shape.** CoreGuard supplies digests and pins. Metrecept returns a report. Each side's offline and online claims stay separate and auditable.

---

## 7. Proposed commercial split (to be agreed in writing)

No revenue share is assumed. Three options, in order of preference for a first engagement:

1. **Separate billing.** Metrecept bills its evidence pack. CoreGuard bills integration support under a separate statement of work. No referral fee either way.
2. **Shared engagement.** One combined statement of work with a written revenue split, agreed per engagement.
3. **Referral only.** Either party may refer a reader to the other's paid layer. No fee for the referral unless a written agreement says otherwise.

**Defaults until signed.** No exclusivity. No lock-in. No claim of partnership. Either party can stop at any time.

---

## 8. What we do not claim

- No signed partnership, pilot, customer, or endorsement exists today.
- No revenue has been collected by either side for this integration.
- `VERIFIED` means offline consistency of caller-supplied bytes, not truth, safety, or time proof.
- Closing `CLOCK_ANCHOR_MISSING` for the synthetic fixture does not close it for any production record.
- The public integration does not imply that either product is certified or audited.

---

## 9. Next steps

1. Ivan sends the design-partner key through a private channel.
2. CoreGuard runs the single sealing call against the synthetic fixture and publishes the result and its limits.
3. Both parties review this one-pager and agree or change the commercial split in writing.
4. If a production reader needs a pack, Metrecept scopes it directly with that reader. CoreGuard provides the handoff format.

---

## 10. Contacts

- CoreGuard: `eslam.kora60@gmail.com` · github.com/coreguard-global/CoreGuard
- Metrecept: `ivan@metrecept.com`
- Public thread: ACP issue #329 / #340