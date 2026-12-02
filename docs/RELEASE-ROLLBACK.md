# Release and rollback

## Normal release

A `v*` tag starts `release.yml`. The tag does not bypass a gate: the workflow
runs the numbers/state/Trust Center checks, the packed-tarball publish parity,
the production-dependency audit, generates the SBOM, publishes the package
closure with provenance, publishes the MCP registry entry, and creates the
GitHub Release with the SBOM attached.

```text
git tag -a vX.Y.Z -m "CoreGuard X.Y.Z"
git push origin vX.Y.Z
```

The tag must point at a commit whose CI is green and whose snapshot is
current. The release notes live in `docs/releases/X.Y.Z.md`.

## Dry run

Use **Actions → npm release (gated) → Run workflow** and type `RELEASE` only
when you intend to publish. There is no partial publish: the gates run before
the first package is pushed.

## Rollback

- **A bad version is deprecated, not deleted.** Run `npm deprecate` with the
  reason, then publish a patch. Published tarballs and provenance are
  immutable.
- **A bad tag is not rewritten.** Create a new patch tag. Deleting or moving a
  published tag requires explicit owner approval and a written record; the
  GitHub Release and the SBOM stay attached to the original tag.
- **The site is rolled back by deploying a previous ref**, never by force
  pushing `main`. See [`PAGES-DEPLOYMENT.md`](PAGES-DEPLOYMENT.md).

## What a release never claims

A release is evidence of what the committed tree measured, not a claim of
revenue, customers, partnerships, external human review, legal review or a
third-party audit. `VERIFIED ≠ SAFE`.
