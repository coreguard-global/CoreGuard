# CoreGuard × Metrecept — Working One-Pager

**Status:** working proposal only. Not an agreement. No partnership, endorsement, customer relationship, revenue share, investment, or adoption is claimed until both parties sign a written agreement.

**Owner:** Eslam (CoreGuard) · Ivan (Metrecept)
**Last updated:** 2026-12-25
**Public technical thread:** ACP issue #329 and #340

---

## 1. Purpose

This page gives one clear working shape for the three accepted tracks between CoreGuard and Metrecept:

1. **Public reference integration** — a free, open verifier and one joint technical note.
2. **Synthetic-fixture pilot** — a leaf-sealing credential used once against synthetic data.
3. **Commercial layer** — separately scoped paid work, to be discussed on the call.

The rule is simple: **offline consistency first, external assurance above it, and each claim stays inside the layer that can actually prove it.**

---

## 2. What exists today (verifiable)

| Item | Status |
|---|---|
| CoreGuard open offline VAR/1 baseline | Published; 12/12 probes as expected, 11 established-offline facts, 12 named gaps; replayed by a third party on commit `cbe1b9a` |
| Metrecept public Merkle clock + OTS/Bitcoin anchor | Live; slot `20261222T23Z` sealed and independently recomputed by CoreGuard |
| Synthetic VAR/1 fixture sealed in slot `20261224T02Z` | Verified by CoreGuard against the OTS proof, the raw Bitcoin block header, and a fresh Blockstream re-check; closes `CLOCK_ANCHOR_MISSING` for that fixture only |
| Independent OTS/Bitcoin verifier | Implemented in CoreGuard: detached proof tree, pending commitment, calendar upgrade proof, block-header merkle root, fresh Blockstream lookup, and negative controls |
| RFC 8785 JCS + dual-digest JWKS manifest | Implemented and tested locally; **not yet sealed by Metrecept**; the committed exercise uses a synthetic slot |
| Design-partner leaf-sealing credential | Offered by Metrecept; pending private delivery; not yet used |
| Signed partnership, paid customer, endorsement, investment | None on either side |

**Independent verification result:** `EXTERNALLY_ANCHORED_OTS_AND_BITCOIN_FIXTURE` for the synthetic fixture only, with the other five VAR/1 gaps still open.

---

## 3. Three layers, no overlap

| Layer | What it covers | Who supplies it | What it cannot cover |
|---|---|---|---|
| Offline consistency (caller-supplied bytes) | CoreGuard baseline + verifier | CoreGuard | Time, authority, policy effect |
| Independent time / external assurance | Sealed clock leaf, inclusion proof, OTS/Bitcoin anchor, signed report | Metrecept | Offline proof of the original bytes |
| Signature / integrity divergence fixtures | Verifier-divergence corpus | Correctover (licensed, attributed) | Clock and gate layers |

No layer is credited for a check its artifact cannot perform. Gap names stay separate from probe verdicts. `VERIFIED` means consistency of supplied bytes, not truth, safety, or time proof.

---

## 4. Public reference integration (free, open)

- One joint technical note and one runnable independent verifier.
- The verifier shows **offline consistency first**, then the **external anchor above it**.
- CoreGuard keeps the free offline baseline for VAR/1 and nachweis/v1 with all six named gaps.
- Metrecept's public endpoints supply the external leaf, inclusion proof, OTS commitment, and JWKS snapshot.
- Each side keeps its licence and marks; quotes only as agreed in writing; no exclusivity.
- No credentials, no private endpoints, no fees.

## 5. Synthetic-fixture pilot (design-partner key)

**Scope.** Seal the synthetic VAR/1 fixture body digest as an external leaf and return the slot reference and inclusion proof.

**What it proves.** `CLOCK_ANCHOR_MISSING` closes for that one synthetic record only. The other five gaps stay open and named.

**Fixture already sealed.** Leaf `d213051b20c129aa8a742719501adad349c30e5060ca736dfd047d8abd96c034`, RFC 6962 leaf/root `efca21082edbe4474732dbfcfda595f75a3387253525cad80632e8e241513674`, slot `20261224T02Z`, Bitcoin block `981385`.

**Independent verification completed by CoreGuard.** The full OTS proof chain for alice and bob reaches the merkle root of the raw 80-byte Bitcoin block header (`af145b7f...d9a8` internal / `a8d993c8...14af` display), and a fresh Blockstream lookup confirms block hash `000000...d16` and both calendar transactions. Finney's upgrade proof reaches a later height `981394` and is not used to close this slot.

**Key handling.** The credential is scoped to leaf sealing only, has a 90-day window, and is rotatable or revocable by Metrecept at any time. Preferred delivery is an encrypted one-time drop, with the decryption secret shared through a separate channel. It is kept only in a designated environment variable, outside the repository, logs, and public threads. No credential is quoted here.

**No production data is involved.**

## 6. JWKS snapshot anchored inside the clock slot

**Goal.** Bind the published JWKS bytes to time in a way that blocks retroactive rewriting across the dispute window.

**Chosen format — two domain-separated digests, one slot:**

| Digest | Input | Purpose |
|---|---|---|
| `raw_digest` | `SHA-256("CG-VAR1:JWKS-SNAPSHOT:RAW:V1\0" \|\| exact HTTP response body bytes)` | Preserves the exact representation returned by the endpoint |
| `jcs_digest` | `SHA-256("CG-VAR1:JWKS-SNAPSHOT:JCS:V1\0" \|\| RFC 8785 JCS UTF-8)` | Gives both teams one deterministic representation to reproduce |

- RFC 8785 JCS is the normative canonical JSON form; the raw HTTP body digest is preserved separately.
- Both leaves are anchored in the **same clock slot**, under the **same pinned root**, with different leaf indexes.
- The verifier pins both digests, the active key id, and the public key value. It rejects duplicate keys, lone surrogates, non-finite numbers, canonical-form tampering, slot mismatch, root mismatch, leaf collision, and unpinned proofs.
- The raw body is carried as exact base64 bytes; the canonical JCS bytes are carried separately so the verifier can detect a forged canonical representation.
- If Metrecept can only anchor one value in the slot, the JCS digest is the preferred external commitment and the raw digest stays in the manifest. That fallback does **not** close `KEY_STATUS_FRESHNESS_NOT_ESTABLISHED` under the dual-digest spec.

**Boundary, stated plainly.** Anchoring proves which published JWKS bytes existed no later than slot T. It does **not** prove absence of silent compromise before revocation is published. It does **not** prove identity or authority. Detecting split-view equivocation still requires an independent party holding the root. Rotation after the snapshot requires a fresh anchor.

**Current state.** RFC 8785 conformance tests and the dual-digest manifest verifier are implemented and committed in CoreGuard. The manifest is a local exercise only; Metrecept has not yet sealed a JWKS snapshot. Slot and digest will be shared once Metrecept ships the seal.

## 7. Six VAR/1 evidence gaps

1. `ACCOUNTABLE_OWNER_NOT_ESTABLISHED`
2. `CLOCK_ANCHOR_MISSING`
3. `KEY_STATUS_FRESHNESS_NOT_ESTABLISHED`
4. `POLICY_EFFECTIVENESS_NOT_ESTABLISHED`
5. `GLOBAL_SINGLE_USE_NOT_ESTABLISHED`
6. `DELIVERY_AND_RAIL_SETTLEMENT_NOT_ESTABLISHED`

An external clock closes the clock gap for one independently verified fixture. A properly anchored JWKS snapshot closes key-status freshness for that pinned snapshot only. Neither establishes the remaining facts automatically.

## 8. Production commercial layer (paid, to be scoped)

- **Each side bills its own scope.**
- Any jointly sourced production work gets a simple, agreed split when terms are set.
- Pilot and public-reference work stay free; neither side asks the other for funding.
- Metrecept layer: evidence pack and signed report for the counterparty or dispute process that needs it.
- CoreGuard layer: handoff evidence, offline baseline, pins, manifest, and independent verifier.

No revenue share is assumed before a written agreement. Defaults until signed: no exclusivity, no lock-in, no partnership claim, and either party can stop at any time.

## 9. What this could unlock (subject to mutual agreement)

If the technical result is clean and independently reproducible, the natural next steps are:

- a reusable external-assurance integration for records that need a time bound;
- joint delivery to a first production reader or client;
- introductions to teams that need verifiable execution evidence;
- a combined reference architecture that both sides can stand behind.

These are opportunities to evaluate on the call, not commitments. CoreGuard is not asking for investment or funding; it is looking for technical value that can earn commercial follow-on.

## 10. Proposed 30-minute call

**Tuesday 29 December, 15:00 UTC** (17:00 Cairo) — CoreGuard's preferred slot.

Agenda:

1. Confirm the private credential delivery channel and scope.
2. Freeze the raw + JCS dual-digest format and shared test vectors before Metrecept seals.
3. Review the independent OTS/Bitcoin verifier and the exact boundary text.
4. Agree one joint public technical note and the next runnable deliverable.
5. Scope any paid production engagement separately, only if both sides see value.

Written notes can run alongside the call so technical details and decisions are captured accurately.

## 11. What is not claimed

- No signed partnership, pilot contract, customer, endorsement, investment, or revenue exists today.
- No production adoption or certification is claimed.
- `VERIFIED` means offline consistency of supplied bytes, not truth, safety, or time proof.
- Closing `CLOCK_ANCHOR_MISSING` for the synthetic fixture does not close it for any production record.
- The JWKS manifest exercise is not a Metrecept seal and does not claim Metrecept's endorsement.

## 12. Contacts and references

- CoreGuard: `eslam.kora60@gmail.com` · github.com/coreguard-global/CoreGuard
- Metrecept: `ivan@metrecept.com`
- Public thread: ACP issue #329 / #340
- Independent verification report: `docs/METRECEPT-INDEPENDENT-VERIFICATION-REPORT.md`
- JWKS design and boundary: `docs/JWKS-SNAPSHOT-KEY-FRESHNESS.md` · `spec/jwks-snapshot-anchor-v0.2.json`
- Working principle: **Verify before execution. Prove after execution. Hold when unknown.**
