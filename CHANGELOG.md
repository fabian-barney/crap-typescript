# Changelog

All notable changes to this project are documented in this file.

The format is based on Keep a Changelog and this project adheres to Semantic Versioning.

## [Unreleased]

## [2.1.0] - 2026-12-23

### Fixed

- Attribute coverage to one-line functions whose Istanbul span ends past the body, through trailing
  whitespace or an unknown end column, while a nested callback shares the line; they were reported as
  `N/A` (#250, #254).
- Stop passing the counters of a function with ambiguous `fnMap` data to its enclosing function, which
  could lower the parent's coverage and raise its CRAP score (#254).
- Stop crediting the wrapped declaration-header lines that carry a nested function's call count to its enclosing
  function in V8-based reports (Jest's `v8` provider, c8); they lowered the enclosing function's coverage when the
  nested function never ran (#259).

### Changed

- Report `N/A` with a warning instead of a possibly wrong score when the TypeScript AST and the Istanbul
  function spans disagree about a counter, including function spans that start before their body (#254).
- Exclude counters in the parameter lists of nested functions, such as unused default values, from the
  enclosing function (#254).
- Keep counters with unknown or invalid columns instead of dropping or merging them; they are attributed
  by line only when that is unambiguous (#254).
- Select the canonical entry of duplicate `fnMap` entries independently of report order (#254).
- Read columns `-1` and `-2` from V8-based converters (the LF or CRLF line break before a line) as the start of
  that line, and locate counters without a usable end line by their start line. Statement counters of both kinds
  were dropped, which could report too high coverage (#254).
- Recognize `fnMap` spans that cover the whole function, as Jest's `v8` provider and c8 report them, so their
  functions keep numeric scores under the new attribution rules. Computed methods without `fnMap` entries are
  measured from their V8 call-count range instead of an enclosing initializer span; when that range cannot be
  identified, a method that ran, or one with statements but no counter of its own, reports `N/A`; decorator
  arguments keep their own counters. A closing line such as `};` that V8 counts for the enclosing range counts
  with the function's own call count instead. An uncalled function with statements counts with its zero `fnMap`
  call count, so one whose only line lies in its declaration header reports 0% instead of no coverage. Functions
  with statements that are defined in a function that never ran, or that are in a V8 report of a file no test
  loaded, report 0% instead of `N/A`. The zero call count never applies to an empty function. A whole-function
  entry that starts in a function's body, such as the synthesized constructor of a returned class expression, or
  that starts before the function and ends after it, as an enclosing function's entry does, is never matched to
  that function. A V8 report of a module where no function ran is still recognized as one when it has a named
  function or a closing line such as `});` (#254).
- Refresh compatible development dependencies, including Vitest and coverage-v8 5.1.2, Vite 8.4.4, rolldown 1.5.1,
  ESLint 10.17.0, typescript-eslint 8.76.0, and Prettier 3.10.3 (#248, #252).
- Update the build and release toolchain to npm 12.2.3 and Node.js 22.24.0, 24.24.0, and 26.15.1 (#248, #252).

### Added

- Add the `counter_conflict` coverage-unknown reason and the optional `MethodDescriptor.nestedParameterSpans`
  and `MethodDescriptor.functionSpan` fields, which `parseFileMethods` fills. When a descriptor lacks
  `functionSpan` and the report is V8-based or matches it to a whole-function span, every function in its file
  reports `counter_conflict` (#254).

## [2.0.2] - 2026-11-15

### Changed

- Refresh compatible development dependencies, including Vitest and coverage-v8 5.1.0, Vite 8.3.8,
  ESLint 10.15.0, typescript-eslint 8.72.2, and Prettier 3.10.1.
- Update the build and release toolchain to npm 12.2.2 and Node.js 22.23.5, 24.22.3, and 26.13.1.
- Resolve rolldown to stable 1.2.18 and refresh dependency audit, license, and runtime documentation.

## [2.0.1] - 2026-11-15

### Changed

- Refresh compatible runtime and development dependencies, including fast-xml-parser 5.12.0.
- Update the build and release toolchain to npm 12.2.1 and current Node.js 22/24/26 patches.

## [2.0.0] - 2026-10-18

### Breaking

- Adopt TOON 4.4 serialization, including updated quoting and BOM handling. Logical report fields and
  JSON/JUnit/text semantics are preserved; see `docs/dependency-baseline.md` for 2.0 migration guidance.

### Added

- Full Node.js 26 support alongside maintained Node 22/24, with required Windows/macOS/Linux build,
  test, and isolated packaged-consumer checks plus verification of published runtime minimums.
- Verified Vitest 4 and 5 consumers with matching coverage providers, and expanded Jest/CLI smoke checks.

### Changed

- Modernize npm, lint/test tooling, Node type definitions, XML parsing, and the Cognitive TypeScript gate.
  Keep TypeScript 6.0.3 while stable TypeScript 7.1 API readiness is investigated in #232.
- Generate release artifacts with npm 12 and setup-node 7 while preserving trusted-publisher identity,
  provenance, SBOM dependency references, and published Node runtime requirements.

### Fixed

- Canonicalize renamed Vitest 5 coverage functions by precise declaration position, preserving coverage
  attribution when source and compiled variants are merged while retaining unknown-position ambiguity.
- Exclude local worktrees and temporary tooling from repository lint scans.
- Refresh patchable dependency advisories and remove the nanoid override. Document the remaining
  unpatched sprintf-js advisory in the Jest/Istanbul host-tool dependency chain.

## [1.0.0] - 2026-09-27

### Changed

- Declare the existing core, CLI, Vitest, and Jest APIs stable under Semantic Versioning, preserving current behavior, defaults, and runtime support.
- Release automatically from reviewed version-bump merges after all checks pass on the exact source commit.

### Added

- Downloadable npm archives, package-specific CycloneDX SBOMs, and SHA-256 checksums on GitHub releases.
- Keyless build-provenance and SBOM attestations with downloadable verification bundles, alongside npm provenance.
- Release verification and recovery instructions in `RELEASING.md`.

## [0.5.3] - 2026-09-26

### Changed

- Updated Vitest from 4.1.10 to 4.1.11 and its resolved dependencies.
- Updated js-yaml from 3.15.1 to 3.15.2 for merge-sequence CPU safeguards.

## [0.5.2] - 2026-09-05

### Fixed

- Updated `@toon-format/toon` to `2.3.1` for the published security fix and
  aligned empty-method report expectations with the encoder's canonical output.
- Updated the Vitest adapter to respect explicit test and coverage reporter configuration while retaining the reporters
  required for CRAP analysis.

## [0.5.1] - 2026-08-29

### Changed

- Updated compatible dependency ranges and lockfile versions after `v0.5.0`.
- Updated the cognitive quality gate to `cognitive-typescript@0.3.0`, the released
  version with native threshold `8`,
  and adopted the native CRAP `6.0` and cognitive `8` thresholds.
- Refactored internal glob conversion and source traversal while preserving
  behavior and keeping the public API and public defaults unchanged.

## [0.5.0] - 2026-08-09

### Changed

- Reduced the default CRAP threshold from `8.0` to `6.0` while keeping the recommended `4.0` to `8.0` range unchanged.
- Updated compatible runtime and development dependency ranges and lockfile versions.
- Hardened the release workflow to draft the GitHub release before npm publication and promote it only after
  all packages succeed.

## [0.4.2] - 2026-06-19

### Changed

- Updated vite from 8.0.15 to 8.0.16.

## [0.4.1] - 2026-06-01

### Changed

- Updated CI and release tooling used by the release pipeline.

### Fixed

- Fixed ambiguous coverage source matching when multiple workspace paths share the same suffix.

## [0.4.0] - 2026-05-24

### Added

- Added configurable source exclusions for generated or external TypeScript sources, including path globs, path regexes, function-name regexes, comment markers, and optional default exclusions.
- Added deterministic report sorting, GitLab-compatible JUnit XML output, Bun package-manager detection, and stricter report-path containment and package-manager validation.
- Added stronger CI and release validation coverage, including platform-matrix builds, lint enforcement, package-version verification, release-artifact assembly, and self-gate release checks.

### Changed

- Hardened changed-file analysis, coverage-report fallback behavior, and coverage-command diagnostics across Windows, macOS, and Linux workflows.
- Expanded the CLI, core library, and Jest and Vitest adapters to handle richer parser diagnostics, constructor and optional-chaining cases, and clearer threshold and exit-code messaging.

### Fixed

- Fixed parse-span and source-position validation around malformed coverage input, fixture-backed compatibility cases, and container/body attribution edge cases.
- Fixed reporter and release-note rendering behavior so empty or partial report artifacts fail early instead of silently generating invalid output.

## [0.3.0] - 2026-05-10

### Added

- Added configurable CRAP thresholds across the CLI, core formatter, and Jest and Vitest adapters, including warning guidance for unusually strict or lenient values.
- Added TOON and JUnit report formatting, full JUnit sidecar generation for CI consumers, and the `--failures-only`, `--omit-redundancy`, `--format none`, and `--agent` primary-report controls.
- Added the repository `cognitive-typescript` gate and CI enforcement for published package sources.

### Changed

- Changed the Jest and Vitest adapters to default their primary report to `none`, emit a full JUnit sidecar by default, and derive the sidecar path from the configured coverage report location.
- Renamed the public report option surface to the current `format`, `output`, `junit`, and `junitReport` naming across the CLI and adapters.
- Declared the published packages as ESM via `type: "module"` and switched report serialization to the official TOON encoder and XML builder implementations.
- Expanded the README, package READMEs, and specification to document the current CLI, core, and adapter reporting behavior.

### Fixed

- Fixed `--help` option validation and release-notes rendering.
- Fixed empty JUnit report generation and report-method status handling in formatted outputs.
- Aligned threshold warning boundaries with the documented threshold guidance.

## [0.2.3] - 2026-04-27

### Fixed

- Updated `postcss` from 8.5.8 to 8.5.12.

## [0.2.2] - 2026-04-10

### Fixed

- Improved fnMap attribution, including unmatched fallback handling when mapping Istanbul coverage to TypeScript functions.
- Made coverage path handling and compatibility-matrix coverage fixtures work across Windows absolute paths and cross-platform test environments.

### Changed

- Added direct self-gate coverage for the Jest adapter so repository gating exercises the published Jest integration path.

## [0.2.1] - 2026-04-08

### Changed

- Switched npm publishing to pure Trusted Publishing.
- Documented release provenance behavior for published packages.

## [0.2.0] - 2026-04-08

### Added

- Published the initial `@barney-media` package set for the CLI, core library, and Vitest and Jest adapters.

### Fixed

- Corrected the release package contents for the first public `@barney-media` release line.
