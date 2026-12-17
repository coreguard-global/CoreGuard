# CoreGuard Agent Commerce Security — One-Pager

**What it is.** Independent execution verification and authorization for AI agents, wallets, payment platforms and agentic commerce. One question: *did what executed match what was authorized?*

**The business problem.**
- An agent pays or buys something other than what the user approved.
- A team cannot ship an agent that spends money without a control.
- Logs are written by the same process that executed. They cannot prove what happened and can be edited without contradiction.

**The product (three components).**
1. **Authorization Firewall** — signed authorization bound to the exact transaction bytes: `ALLOW` / `DENY` / `REQUIRE_REVIEW` with a named reason.
2. **Execution Verification** — envelope vs execution comparison: `VERIFIED` or `INVALID` with the drifted field named (`total`, `merchant`, `recipient`, …).
3. **Verifiable Consent Receipts** — an artifact plus an offline verifier. No secret, no network, no trust in our servers.

`UNKNOWN` is never success. The operation stops or holds until evidence closes it.

**What can be bought today.**
- **Developer Kit** — `@coreguard/agent-commerce` on npm and the MCP Registry (SDK + MCP + REST, offline, zero keys): free, MIT.
- **Consent-to-Execution Pilot** — 2 weeks, one flow, a feature-flag integration, an evidence bundle a third party verifies offline, and a published report that includes failures. Proposed fixed fee: USD 2,500 (owner approval required before publication).
- **Enterprise** — managed verification, policy packs, audit export, SLA, on-prem/VPC. Annual contract, from USD 12,000 (proposed).

**Who pays.**
Agent-commerce and payment platforms, AI agent frameworks (MCP), Stellar wallets/DEXs, and payment/compliance teams that need proof for their own customers or reviewers.

**Why now (factual readiness).**
- Published on npm and listed on the MCP Registry.
- Deterministic offline engine with named refusals; multi-language verifier parity (JS, Rust/WASM, C/Python).
- One public independent technical reproduction by an outside payments team (ACP discussion #328) — *not* a customer, pilot, audit or endorsement.
- Mainnet evidence: Core DAO EvidenceRegistry live; Stellar Soroban anchor and first gated funded swap executed.
- Machine-enforced claim discipline: a claims registry, boundary audit and release gate fail CI on any unsupported claim.

**Honest limits.**
- No revenue ($0), no customers, no signed pilots, no revenue collected.
- No third-party security review or certification performed.
- No SLA below Enterprise; no safety-score product; `VERIFIED != SAFE`.
- The verifier is a conformance check on presented evidence, not a guarantee of safety, profit or endorsement.

**Pilot in one line:** two weeks, one flow, ≤ 2 engineer-days from you, an evidence bundle verifiable outside our repository, a go/no-go read-out, and 30 days of integration support.

**Contact:** coreguardglobal@gmail.com · github.com/coreguard-global/CoreGuard
