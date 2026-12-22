# Grant-scope FIRST_SEEN check (CG-FS/1)

A call-level gate checks one WRITE call against the bytes the user approved.
It does **not** stop a sibling failure at the grant level: a user trusts tool
set A, and later the server adds tool B or changes an existing tool's schema,
description or annotations. The old grant then silently covers a manifest the
user never saw.

The external record at
[DSHCorrectover/mcp-trust-failopen](https://github.com/DSHCorrectover/mcp-trust-failopen)
documents this class across agent frameworks, including QwenLM/qwen-code#17854
and google-gemini/gemini-cli#30369. Those are third-party reports, not an
endorsement of CoreGuard. CoreGuard closes the grant-level gap with a
deterministic, offline check:

## What the check binds

`createGrantSnapshot({ grantId, tools })` turns the user-approved `tools/list`
into a snapshot:

```json
{
  "spec": "CG-FS/1",
  "grantId": "g-1",
  "manifestDigest": "sha256:…",
  "toolCount": 2,
  "tools": [
    { "name": "read_file", "description": "Read a file", "inputSchema": { "type": "object" } }
  ]
}
```

- Every tool entry is normalized and sorted by `name`; transport order is not
  drift.
- All fields on each tool entry stay in the snapshot and in the digest, so an
  unknown or future field (for example `annotations` or `outputSchema`) still
  counts as a manifest change.
- Missing/empty names and duplicate tool names fail closed with
  `MALFORMED_MANIFEST` or `DUPLICATE_TOOL_NAME`.

`verifyGrantFirstSeen({ grant, current })` compares the stored grant with the
server's current `tools/list`.

| Change since the grant | Verdict | `requiresReconsent` |
|---|---|---|
| Nothing (same tools, order may differ) | `MATCH` | `false` |
| Tool added after the grant | `FIRST_SEEN` | `true` |
| Tool removed | `FIRST_SEEN` | `true` |
| Description, schema or other field changed | `FIRST_SEEN` | `true` |
| Stored snapshot no longer matches its own digest | `INVALID` (`GRANT_DIGEST_MISMATCH`) | fail-closed |

`changes.added`, `changes.removed` and `changes.changed[].driftedFields` name
the exact moved tools and fields. A digest-only grant
`{ grantId, manifestDigest }` still detects drift (`FIRST_SEEN`,
`changesNamed: false`); store the snapshot when you need the changed fields
named.

The existing `coreguard_diff_tool_surface` tool stays useful for inspecting a
surface diff; `CG-FS/1` is the grant-scope rule: **any** manifest change from
the granted snapshot requires re-consent.

## CLI

The CLI accepts a raw `tools/list` array, `{ "tools": [...] }`, or a JSON-RPC
`tools/list` response.

```text
node packages/agent-commerce/first-seen-cli.mjs snapshot --tools granted-tools.json --grant-id g-1 --out grant.json
node packages/agent-commerce/first-seen-cli.mjs check --grant grant.json --tools current-tools.json --json
node packages/agent-commerce/first-seen-cli.mjs self-check
```

`check` exits `0` on `MATCH`, `2` on `FIRST_SEEN` (re-consent required), and
`1` on malformed input or a tampered grant snapshot.

## Boundary

- The caller supplies both snapshots; this module does not fetch `tools/list`
  or contact any server.
- It does not execute tools, verify signatures, or decide intent.
- `MATCH` means the supplied manifests are byte-identical after normalization,
  not that the server is safe.
- `VERIFIED != SAFE`; no network calls, no keys, no wall clock.
