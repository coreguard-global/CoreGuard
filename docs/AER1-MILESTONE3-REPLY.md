# Reply draft — AER-1 Native Record Bridge (Milestone 3)

Draft for the account owner to review and post from their own account. It is
not posted by the repository automation. It claims no partnership, investment,
endorsement or customer relationship.

---

Hi Brennan,

Thanks for laying out the gaps so clearly. That list was specific enough to work
against, so we built the next milestone directly around it.

Milestone 3 is the AER-1 Native Record Bridge. It lives in the repository under
`examples/aer1-milestone3/`, with a standalone reproduction bundle in
`interop/aer1-native-record-bridge/`.

What changed, point by point:

- Native record: the decision is captured from the real CG-DECIDE/1 path in
  CoreGuard (`packages/agent-commerce/decision.mjs`), not rebuilt from a typed
  verdict. The verifier recomputes the decision table, so a hand-edited decision
  fails even with a valid issuer signature.
- Exact bytes: the decision is serialized once and that exact byte buffer is the
  evidence file. Its SHA-256 is computed from the same bytes and pinned in the
  manifest.
- Signature attribution: detached Ed25519 signature over the exact bytes, with
  an external trust anchor, out-of-band anchor pin, key role, validity window
  and revocation check.
- Full tool-call binding: the decision binds the tool name and the full
  canonical arguments object, including nested arguments. Changing one nested
  argument is rejected even after re-signing the chain.
- Replay: an atomic single-use claim keyed by decision id, nonce and record
  hash, plus rejection of a decision already in a supplied consumed set. The
  boundary is stated plainly: local filesystem claim, not distributed consensus.
- Trusted time: without an independent signed witness the output says
  `TRUSTED TIME: UNVERIFIED`. Plain timestamps are consistency checks only. A
  pinned witness inside the window is the only path to fully verified.
- Independent reproduction: `verify.mjs` in the bundle is one self-contained
  file using Node built-ins only. No account, no service, no network, no import
  from our repository.

Everything in the bundle is synthetic fixtures and test keys, and the report and
boundaries say so. The goal is a package you can run from scratch and try to
break, not a claim that it is production-ready.

If you run it and find something wrong or a gap we missed, I would rather hear
that first. If it holds up and is useful, the next step I would suggest is a
short joint implementation note, and then a conversation with one team that has
a real authorization-to-execution problem. No ask beyond that, and no pressure.

The reproduction instructions and expected output are in
`interop/aer1-native-record-bridge/README.md`.

Thanks again for the honest review. It made the work better.

— [Your name]
CoreGuard
