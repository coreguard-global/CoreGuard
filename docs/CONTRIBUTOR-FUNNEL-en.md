# CoreGuard Contributor Funnel

> Generated from `docs/state-snapshot.json` and `package.json`. Commands live in `text` fences so the docs contract does not run them on your behalf.

## 1) Check your environment

```text
npm run preflight
```

## 2) Run the suite

```text
npm ci
npm test
```

The pinned total is **2495** tests. Any count change must re-pin the snapshot:
```text
npm run state:repin
```

## 3) Pick a first task

- Look for `good first issue` in the repository.
- Start with a doc or a small test; the core does not need to change.
- Read `AGENTS.md` — it carries the operational lessons that prevent repeat mistakes.

## 4) Before opening a PR

```text
npm run prepush
npm run docs:numbers:check
npm run state:check
```

- Never hand-write a number: run `npm run docs:numbers:write`.
- Never hand-edit a generated file; regenerate it.
- Follow the PR template and name the command that measures your claim.

## 5) What we welcome

- Negative controls for every new guard.
- Arabic/English pairs that match fact-for-fact.
- Real integrations with a named integrator — no adoption claims.
