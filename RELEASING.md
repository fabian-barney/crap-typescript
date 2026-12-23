# Releases

All four public packages share a stable version. A reviewed version-bump PR merged
into protected `main` starts publication automatically. An ordinary merge is a no-op;
manual tag pushes do not publish. No manual signing or deployment approval is needed.

## Prepare a release

1. Reconcile any isolated hotfix into `main`, including its changelog and dependency fixes.
2. Update the root and four workspace versions, the three internal core dependency
   ranges (`^VERSION`), and all corresponding lockfile records. Add a dated, nonempty
   changelog section and update current versioned examples.
3. Run build, tests with coverage, lint, both quality gates, and `npm run test:release`.
   From an empty `release-artifacts` directory run `npm run release:artifacts` and
   `npm run release:smoke`. CI repeats packaging and clean-consumer verification.
4. Complete the latest-head review loop, resolve all review conversations, and merge
   only with green checks. The stable `verify / required` check aggregates every CI gate.
5. The release workflow validates the candidate, then waits up to one hour for that
   check on the exact merge commit. Failed, cancelled, skipped, or missing checks
   cannot authorize publication.

Versions must increase and agree across manifests and lockfile. Existing tags,
GitHub releases, and any public npm package at that version block a new release.
Never bypass branch protection or move/delete a release tag.

## Publisher identity and permissions

Each npm package must retain its GitHub trusted publisher:

- owner: `fabian-barney`
- repository: `crap-typescript`
- workflow filename: `release.yml`
- environment: unset (the publisher job intentionally does not select an environment)

Check these in npm package settings or with authenticated `npm trust list PACKAGE`
before merging a release bump. The successful v0.5.3 runs used this workflow and
generated npm provenance for all four packages. A workflow rename or environment
change requires updating all four trusted-publisher configurations first.

Publication uses GitHub OIDC with npm 12.2.3 on Node 24.24.0. There is no npm publishing token or
GPG private key. Only the publication job receives contents, attestations, and
OIDC write permissions. Third-party Actions are pinned to full commit hashes.
The `v*` ruleset prevents tag updates and deletion without bypass actors.

## Assets and trust

The workflow builds and packs once and publishes those exact tarballs to npm and
GitHub. Each release contains:

- four npm `.tgz` archives, including JavaScript, declarations, README, and license;
- four `.tgz.cdx.json` CycloneDX SBOMs;
- `SHA256SUMS` for those eight files;
- `provenance.sigstore.json`, attesting the archives, SBOMs, and checksum manifest;
- four `.tgz.sbom.sigstore.json` bundles binding each SBOM to its archive digest.

SBOMs describe the locked runtime and peer dependency graph used during release.
The private workspace parent and unrelated development dependencies are removed.
TypeScript remains included because core requires it at runtime, even though the
repository also uses it for development. Consumer installations may resolve different
versions within the published dependency ranges. SBOMs do not promise identical
dependency resolution for all consumers.

Git tags are annotated but unsigned. Keyless Sigstore attestations bind artifact
digests to the source commit and the GitHub-hosted workflow identity. npm additionally
publishes its own signed provenance. No GPG signature files are produced.

## Verify a download

Download release assets with `gh release download v2.1.0 --repo fabian-barney/crap-typescript`.
In the download directory, verify checksums with `sha256sum --check SHA256SUMS`.
Then verify every archive, SBOM, and the checksum manifest against the provenance bundle:

```sh
gh attestation verify barney-media-crap-typescript-core-2.1.0.tgz \
  --bundle provenance.sigstore.json \
  --repo fabian-barney/crap-typescript \
  --cert-identity https://github.com/fabian-barney/crap-typescript/.github/workflows/release.yml@refs/heads/main \
  --cert-oidc-issuer https://token.actions.githubusercontent.com \
  --source-digest RELEASE_COMMIT_SHA --deny-self-hosted-runners
```

For the package SBOM attestation, use the matching `.tgz.sbom.sigstore.json` bundle
and add `--predicate-type https://cyclonedx.org/bom`. Obtain the expected source commit
from the release tag and review its merged PR. The repository's
`scripts/verify-release-attestations.sh` checks every file and also proves that modified
bytes fail verification; set `GITHUB_SHA` to the expected release commit when invoking it.

In a clean consumer project, install the exact release versions and run
`npm audit signatures` to verify registry signatures and npm provenance.

## Local and CI consumer verification

The build workflow generates archives and SBOMs once and distributes those exact files to required
Windows/macOS/Linux consumer jobs on Node 22/24/26. Each job installs the archives in isolated projects,
runs Vitest 4.1.12, Vitest 5.1.2, and Jest, and checks CLI formats and failure behavior.
Separate Ubuntu jobs exercise Node 22.13.0, 24.0.0, and 26.0.0 using npm 11.21.3 for consumer installs;
they do not install the private workspace. All build and SBOM generation jobs use npm 12.2.3.

For an isolated local artifact directory, run:

```sh
npm run release:artifacts -- .temp/release-check
npm run release:smoke -- --artifacts-dir .temp/release-check
```

Choose a fresh directory: artifact generation refuses to replace an existing nonempty directory.
The generator handles npm 12's package-keyed workspace pack results and canonical SBOM names;
dependency references and package URLs remain intact when each SBOM is re-rooted.
Registry verification retains `--registry` and additionally verifies npm signatures/provenance.
The workflow filename, trusted-publisher identity, and OIDC permissions remain unchanged.
setup-node 7 supplies no dummy publishing token; OIDC publishing requires no static npm token.

## Ordering and failure recovery

The workflow verifies the signed artifacts before pushing the annotated tag. It then
creates a GitHub draft, uploads assets, publishes core/CLI/Vitest/Jest in that order,
checks npm integrity and provenance, runs a clean registry consumer smoke test, and
promotes the draft only after all checks succeed.

The npm read API can lag successful publication. Verification checks both version details
and the full and abbreviated package documents. The registry caches these two separately, and an install
reads one of them, depending on the client. The smoke test revalidates its npm cache.
Verification retries missing metadata, missing provenance, rate limits, and temporary server failures up to 60 times at ten-second
intervals per package. Integrity mismatches and permanent permission errors fail immediately.
A later request can still get an outdated answer, so the registry smoke test repeats `npm install` and
`npm audit signatures` within the same limits while npm reports that a version of this release does not exist.
Any other npm error fails immediately.

If all four uploads succeeded but only this read-side propagation check failed, recovery
may finish verification without republishing: download the original draft assets, verify
their checksums and attestations against the original tag commit, verify each npm archive's
integrity and provenance, and run the registry consumer smoke test with signature checks.
Promote the existing draft only after every check passes. This exception is limited to a
read-side verification failure after successful uploads; a genuinely failed publication
target still requires a new version. Never rebuild or overwrite the original assets.

Failures before tag creation and before any public package exists can be rerun at
the same commit. Once a tag or draft exists, automatic retries fail closed: do not
rebuild and replace its assets or delete the tag to unblock a rerun. A recovery must
use the original commit and preserved, verified artifacts, and requires a separately
reviewed recovery procedure. Workflow artifacts preserve the original files even if
draft upload failed. Never use `gh release upload --clobber` for recovery.

If any npm package became public and a later step fails, the version is burned.
Retain the tag and draft as the historical partial-release record, record which
packages succeeded, fix the failure, and release a new version for all four packages.
Do not claim success from a green packaging dry run or from only some published packages.

Repository administration must require `verify / required` on `main` and prohibit
updates/deletions of `v*` tags. Confirm the infrastructure-only merge produces a
successful no-op before merging the first version bump.
