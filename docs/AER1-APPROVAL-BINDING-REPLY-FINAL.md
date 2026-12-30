# Reply to Brennan Zambo — AER-1 Approval-Binding Profile v1, PoC packs v1 and v2, and the CoreGuard decision leg

**Status:** Ready-to-send founder reply. Not yet posted externally. It records what CoreGuard checked in the three packs (AER-1 profile bundle, PoC pack v1, PoC pack v2), what we shipped on top of it, and the honest boundary of what none of it proves. No partnership, investment, endorsement, or commercial commitment is claimed or implied by this document.

---

Brennan,

I took the three packs apart line by line: the approval-binding profile bundle, the v1 PoC pack, and the v2 PoC pack. I re-ran your reference checkers and re-derived the hashes myself instead of taking the saved outputs on trust. Here is what I found, what I fixed on my side, and where I think this goes next.

## What checks out

The profile documents the mechanism before it specifies it, and the mechanism holds up. The six vectors hit their expected outcomes exactly as written (v1 verified; v2 refused by coverage; v3 failed on bytes; v4 refused with its recorded reason; v5 failed on citation; v6 refused because a refusal covers no work). In the PoC packs, the real Zambo execution receipt recomputes on its own bytes, the pair record cites it by id and hash, and a single flipped character in `decision.json` breaks that pair while the receipt itself still verifies. That is the whole idea of the citation pattern you describe, and it works the way the profile says it does.

## What I found in the packs

- **v1 to v2 was a real fix, not a cosmetic bump.** In v1 the first check was unconditional (`check(..., True, ...)`), so it printed PASS no matter what. A reader who only skimmed the PASS column would think the decision hash was being checked when it was only being printed. v2 makes that check computed and compares it to the value the pair commits to. Good catch fixing it before the pack went out.
- **The profile bundle names a file it does not ship.** Section 8 says `python3 run_vectors.py`, and the ZIP has `check_chain.py` and `build_vectors.py` but no `run_vectors.py`. Anyone following the section literally hits a missing file on their first command. Our cold Python runner now ships beside the vectors and closes that gap.
- **The supplied `check_chain.py` is narrower than the profile text.** It does not check `input_hash`; it does not require committed bytes to be canonical JSON; it does not require all records to agree on one `job_id`; a refusal with no reason passes as a refusal; and if both the offer and the execution omit `tool_call`, the empty comparison passes as coverage. None of that is a flaw in the profile, it is just the reference checker doing less than the document says.
- **In the v2 pair verifier there are two soft spots left.** The result text is compared against the wrapper field only, not against the `output.text` committed inside the execution receipt's own canonical bytes. And coverage compares the tool name and `symbol`, not the complete canonical arguments object, so an extra execution argument outside the decision would not fail it.

## What CoreGuard ships on top of this

All of this is on `main`, offline, standard library or plain Node, no account, no network, no key:

1. **A fail-closed Node checker** for the four-record chain (`packages/agent-commerce/aer1-approval-binding.mjs`, CLI `scripts/aer1-approval-binding.mjs`). Same three outcome classes as the profile. It adds strict base64 and canonical-JSON payload checks, `input_hash` recomputation, one shared `job_id` across records, a required refusal reason, committed `tool_call` on both sides of coverage, full canonical argument comparison, no dangling packet, and RFC 3339 order compared as instants with offsets. We kept the profile's rule that a rejection is never a failure: exit 0 verified, exit 1 failed, exit 2 rejected.
2. **The missing `run_vectors.py`.** A cold Python runner with the same stricter checks, standard library only, matching all six supplied outcomes and failing a re-sealed uncovered execution as a rejection. The vectors themselves are untouched.
3. **The decision leg wired to the offer root.** This is the part I cared about most, because it is the gap between your profile and what CoreGuard actually does. Your chain starts at an offer. My product's question is one step earlier: did CoreGuard authorize the work that offer proposes? `--decision <decision.json>` now binds a CoreGuard authorization decision record (`coreguard.authorization-decision/1`) to the offer root. It fails closed unless the decision file bytes are canonical, the verdict is `allow`, the record is not labelled as a fixture, the decision's committed `tool_call` equals the offer's committed `tool_call` name and full arguments, the decision `subject` is the party the offer names as counterparty, the decision time is at or before the offer, and the offer verifies on its own bytes. A mismatch is `CHAIN VERIFICATION FAILED`. When it passes, the decision's `output_hash` is printed so later records can cite it by id and hash. The binding is optional, so the profile check by itself is unchanged, and a fixture standing in for a decision is refused as an authority.
4. **The decision-binding package** (`examples/aer1-decision-binding/`): an emitter that produces the decision record as canonical bytes from a validated request (nobody hand-edits `decision.json`), a manifest that pins every file in the folder and is anchored by an out-of-package SHA-256 pin, and a pinned `verify_pair.py` that carries your v2 checks plus the manifest pin, full canonical tool-call coverage, the receipt-committed output check, and maker attribution over the five-member commitment as a separate printed result that never changes the pair verdict.
5. **Tests.** Every one of the six vectors lands on its expected outcome and exit class through both the Node CLI and the Python runner. A refusal without a reason fails closed. A `job_id` mismatch, an added execution argument, a decision that authorizes the wrong symbol, a `hold` verdict, a fixture decision, a decision issued after the offer, and non-canonical decision bytes each fail as they should. The existing 19 approval and decision-binding tests plus the 3 new ones pass.

## Where I am honest about the line

The vectors are synthetic fixtures authored by you; CoreGuard did not produce them and claims no endorsement. The decision record in the PoC pack is a labelled fixture and is never treated as a CoreGuard decision. The real execution receipt in that pack is yours, and our review reproduced it, but that stays a statement about record integrity, not about the price being right. Nothing here proves the work was correct, that policy was followed, who operated either system, or that money moved. `draft-zambo-aer1-26` is closed and this profile does not touch it; our additions are a checker, a runner, and a CoreGuard-side binding, not a new revision.

## What I would like from you

I built the decision leg because I think the two halves fit: your profile makes agreement checkable, and CoreGuard supplies the authorization decision that sits before agreement. I am not asking you to endorse anything. I am asking for the sharpest thing you do, which is to break it.

If you have a real CoreGuard-shaped decision record you want to try, or vectors you think our checker should refuse and does not, send them and I will treat each one as a fix or a documented limit. I would also like our implementation listed beside your MCP endpoint as an independent one, so the profile stands on the fact that two teams wrote the same records without sharing code. And if we are going to keep training our checkers against each other, I would rather do that as partners than as two people reading the same draft in parallel. That conversation is yours to start whenever it makes sense.

The whole surface is pinned in the repository under `packages/agent-commerce/`, `examples/aer1-approval-binding/`, and `examples/aer1-decision-binding/`, with the implementation note in `docs/AER1-APPROVAL-BINDING.md`.

Best,
Eslam Hesham Ramadan Ebady
Founder, CoreGuard Global
https://github.com/coreguard-global/CoreGuard
https://eslamx.vercel.app/
