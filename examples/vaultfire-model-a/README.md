# Vaultfire Model A — Synthetic Acceptance Fixture (CoreGuard proposal)

**Status:** CoreGuard-side synthetic/offline evaluation package. **PROPOSED — NOT JOINTLY APPROVED.** Not a Vaultfire integration, not a joint specification, not production.

Scoping document: `docs/vaultfire/CG-VF-MODEL-A-SCOPE-v0.1.md`

## Run (JavaScript)

```bash
node examples/vaultfire-model-a/verify.mjs
```

With external manifest pin (recommended for independent comparison): compute the
SHA-256 of `manifest.json` in this directory and pass it via
`--require-manifest-pin --expected-manifest-sha256 <that-sha256:value>` to either
verifier. The pinned path is exercised by `test/integrations/vaultfire-model-a.test.mjs`.

## Run (Python, no pin)

```bash
python examples/vaultfire-model-a/verify.py
```

## Rebuild fixture + manifest

```bash
node examples/vaultfire-model-a/build.mjs
```

## Cases

A01 (REVIEW_ONLY) plus negative HOLD variants: A02, A03a, A03b, A04, A05, A06a–A06h, A07, A08, A09 (17 cases total). A09 proves a valid `REVIEW_ONLY` result cannot become payment/escrow authority.

## Boundaries

- Synthetic fictional invoice only. No real data, funds, wallets, credentials, or system access.
- `REVIEW_ONLY` is not payment authorization, escrow release, settlement, or delivery proof. `VERIFIED != SAFE`.
- Receiver-held independent expectations are required; a matching hash alone never passes.
- No Vaultfire/Ghostkey endorsement or approval is claimed by this package.
