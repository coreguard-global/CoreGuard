# Pages deployment

## Current state

The public site is served from the `docs/` folder by the repository's Pages
configuration. `pages-deploy.yml` is shipped **dispatch-only** so it can be
proven without changing the live source. The branch-source build remains the
fallback until the owner flips the setting.

## Owner flip (one click)

1. Open **Settings → Pages**.
2. Set **Source** to **GitHub Actions**.
3. Run **Actions → Pages Deploy → Run workflow** with `ref: main`.
4. Confirm the run's post-deploy smoke is green before announcing the change.

After the flip, add the `push: main` trigger to `pages-deploy.yml` in a
separate reviewed change. Never run the branch-source build and the Actions
deploy at the same time: the `pages` concurrency group is
`cancel-in-progress: false` on purpose.

## What the smoke checks

`scripts/smoke-pages.mjs <base-url>` fetches the live root, the numbers page,
both Trust Center pages, the docs index and the state snapshot. It asserts a
`200`, a CoreGuard title, no three-question-mark encoding runs, the snapshot total on the
numbers page, and that the Trust Center links its English mirror. A failure
names the URL.

## Rollback

Deploying a previous ref is a dispatch, not a revert:

```text
Actions → Pages Deploy → Run workflow → ref: <previous-commit-or-tag>
```

The smoke runs against the new deployment. If the rollback target predates a
required page, the smoke fails and names it; that is the signal to roll
forward, not to skip the smoke. The deployment history in the `github-pages`
environment is the audit trail.
