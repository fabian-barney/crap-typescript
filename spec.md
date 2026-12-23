# crap-typescript Specification

## 1. Purpose

`crap-typescript` is a CRAP metric analyzer for TypeScript projects.

It shall:

- locate TypeScript source files to analyze
- generate or reuse Istanbul JSON coverage for the owning package of each analyzed file set
- parse TypeScript function-like bodies and estimate cyclomatic complexity
- combine complexity and coverage into CRAP scores
- emit a primary report in the selected format, sorted by worst score first
- optionally write a full JUnit XML sidecar report
- fail when the maximum CRAP score exceeds the configured threshold

## 2. Scope

This specification defines:

- the command-line contract
- source file selection rules
- coverage generation behavior
- function parsing behavior
- coverage attribution and normalization
- CRAP score computation
- report formats, adapter defaults, report ordering, and exit codes

This specification does not define:

- support for non-TypeScript source files
- adapters beyond Vitest and Jest
- cross-ecosystem normalization for coverage formats beyond Istanbul JSON

## 3. Command-Line Interface

The tool shall support these forms:

- `crap-typescript`
- `crap-typescript --changed`
- `crap-typescript <path...>`
- `crap-typescript --help`

It shall also accept optional overrides:

- `--package-manager auto|npm|pnpm|yarn|bun`
- `--test-runner auto|vitest|jest`
- `--threshold <finite-positive-number>`
- `--format toon|json|text|junit|none`
- `--agent`
- `--failures-only`
- `--failures-only=true|false`
- `--omit-redundancy`
- `--omit-redundancy=true|false`
- `--output <path>`
- `--junit-report <path>`

Invalid argument parsing shall exit with usage error and print the usage text.

## 4. File Selection Rules

### 4.1 Default Discovery

In default mode, the tool shall analyze all `.ts` and `.tsx` files under any nested `src/**` tree below the project root.

### 4.2 Changed-File Discovery

In `--changed` mode, the tool shall:

- invoke `git status --porcelain`
- interpret modified, added, copied, renamed, and untracked TypeScript files
- retain only analyzable files under a `src/` tree
- sort the resulting file list in path order

### 4.3 Explicit Paths

When explicit paths are supplied:

- file paths shall be analyzed directly when they are analyzable TypeScript files
- directory paths shall expand to analyzable files under each directory's nested `src/**` tree
- duplicates shall be removed
- the final list shall be sorted in path order

### 4.4 Exclusions

The tool shall exclude:

- `*.d.ts`
- `*.test.*`
- `*.spec.*`
- files under `__tests__/`
- files under `dist/`, `coverage/`, and `node_modules/`

### 4.5 Empty Selection

If no TypeScript files are selected after expansion and filtering:

- the tool shall print `No TypeScript files to analyze.`
- the tool shall exit successfully

## 5. Module Grouping

The tool shall group selected files by module root before coverage lookup.

The module root is the nearest ancestor directory of the file that contains `package.json`. If none exists below the project root, the project root is used.

Coverage lookup and coverage generation occur once per module group.

## 6. Coverage Pipeline

For each module group, the tool shall:

1. reuse `coverage/coverage-final.json` when present in the module root
2. otherwise reuse `coverage/coverage-final.json` from the project root when present
3. otherwise detect the package manager and test runner unless explicitly forced
4. run the detected test command with JSON coverage enabled
5. read the resulting `coverage/coverage-final.json`
6. analyze the selected TypeScript files in that module

If the expected coverage report is still missing after these steps:

- the tool shall print a warning to stderr
- coverage for methods in that module shall be reported as `N/A`

## 7. Function Parsing

The parser shall use the TypeScript compiler API.

It shall include:

- function declarations with bodies
- class and object literal methods with bodies
- getters and setters with bodies
- decorated and computed-property method or accessor forms
- function expressions and arrow functions assigned to variables, object properties, class fields, or property access and element access assignments

It shall ignore:

- constructors
- overload signatures
- abstract, ambient, and declaration-only members
- ambient and namespace-only declaration containers that do not contain concrete function bodies
- declaration files

Cyclomatic complexity shall start at `1` and increment for:

- `if`
- `for`, `for...in`, `for...of`, `while`, and `do...while`
- `catch`
- conditional expressions (`?:`)
- non-default `switch` cases
- `&&`, `||`, and `??`

Nested functions and class bodies shall not contribute to the enclosing function's complexity.

The function body is the measurement boundary for complexity, as it is for coverage (Section 8):

- default values in a parameter list, simple or destructured, shall not contribute, and neither shall decision points inside their initializers, such as the `??` in `(a = x ?? y) => a`
- a destructuring default inside a function body adds no complexity by itself; decision points inside its initializer contribute normally, so `const { a = x ?? y } = input` adds one, for `??`

## 8. Coverage Attribution

Coverage shall be attributed by matching the analyzed source file to an Istanbul coverage record and assigning statement and branch counters to function bodies.

File coverage lookup shall first prefer exact normalized absolute-path agreement between the analyzed file and an Istanbul coverage record. If exact lookup misses, the analyzer may fall back to suffix matching, first with the project-relative source path and then with the module-root-relative source path when the coverage report is sourced from that module root. A suffix fallback shall be accepted only when exactly one coverage record matches. If multiple records match an attempted suffix, coverage for that analyzed file shall be reported as `N/A` and the analyzer shall emit a warning instead of selecting a record by report order.

Every numeric CRAP score shall be backed by reliable coverage attribution. When the analyzer cannot establish reliable attribution for a function, it shall report that function's coverage as `N/A` and emit a warning instead of guessing.

Source coordinates follow one contract for TypeScript AST spans, parameter-list spans, and parsed Istanbul spans: one-based lines, zero-based columns counted in UTF-16 code units, inclusive starts, and exclusive ends. An unknown Istanbul end column extends to the end of its line. Columns `-1` and `-2`, which V8-based converters report for the LF or CRLF line break just before a line, are read as column `0` of that line.

When Istanbul `fnMap` data is present for a file:

- the analyzer shall first prefer exact body-span agreement between the TypeScript AST method body and the Istanbul function span
- if exact agreement is absent, the analyzer shall accept a single unambiguous overlapping match when the spans share the same boundary lines but differ in columns, or when one span fully contains the other
- when several entries share the body's boundary lines, the analyzer shall accept one of them only if it is a `loc` span that starts exactly at the body start and ends at or after the body end, no other entry starts at the body start, every other such entry lies strictly inside the body, and no coverage counter starts between the body end and the reported end
- an entry whose span covers a whole function (see below) and starts before the function's first token describes an enclosing function, such as a class-field initializer, and is never accepted as a containing match
- if no unambiguous match exists, coverage for that function shall be reported as `N/A` (`fnmap_conflict`) and the analyzer shall emit a warning instead of forcing attribution
- duplicate entries for one function shall be reduced to a canonical entry independently of report order; generated variant names such as `fn_2` count as their base name, and entries whose merged names otherwise disagree shall not be matched by name

Statement and branch attribution:

- a counter is located by its start position; its end may extend past the function body
- the structural owner of a counter is the innermost analyzed function body that contains its start, according to the TypeScript AST
- counters inside the parameter list of a function nested in an analyzed body, such as default values, belong to no function body and are excluded; an arrow function whose only parameter is a plain name, without default value, destructuring pattern, or rest syntax, is an exception, with or without parentheses: its name runs no code, so it is no part of the parameter list, while a type after it is; a counter that starts at the name covers the arrow itself, such as the enclosing function's statement in `const f = x => x`, or the call count of `(x) => x` in V8-based reports on Babel output, which omits the parentheses
- the function body is the measurement boundary: counters of default values that start in a parameter list, including those inside their initializers, are excluded from the coverage of the declaring function too, whether it is nested or not; this applies to simple and destructured defaults, whether or not the default was used, so `100%` function coverage does not show that parameter defaults were exercised
- a function analyzed on its own that is defined inside a parameter initializer keeps its own counters, including its V8 call count; destructuring defaults inside a function body count for that body
- the boundary does not change how ambiguity is handled: a default-value counter that the rules below find contested still makes its candidate functions report `N/A` with a warning
- the Istanbul owner is the innermost analyzed function, by AST nesting, whose matched `fnMap` span contains the counter start; that span is cut off at the AST body end, and a function without a reliable `fnMap` match uses its AST body
- a counter is attributed only when both owners agree; otherwise it is contested, credited to no function, and every candidate function reports `N/A` (`counter_conflict`) with a warning, unless it already reports `fnmap_conflict`
- a function whose `fnMap` match is ambiguous keeps the counters inside its body; they are never passed to an enclosing function
- an `fnMap` entry whose `decl` and `loc` are the same precise span covers the whole function, as V8-based converters such as v8-to-istanbul report it; when the matched entry of a function is such a span, starts inside the function's own declaration (at or after its first token and before its body), and its merged variants agree on it and on the name, the part before the body is the function's declaration header; such an entry that starts at or after a function's body start belongs to a nested function, such as the synthesized constructor of a returned class expression, and is never matched to it; neither is one that starts before its first token and ends after its last, which belongs to an enclosing function
- a function without its own `fnMap` entry, such as a computed method that V8-based converters leave unnamed, takes as its whole-function span the single V8 range (type `branch`) that starts inside its declaration and ends where the function ends, or later on its last line (babel-jest maps nothing after a final object member there)
- a report counts as V8-based when it has V8 ranges (only v8-to-istanbul writes the type `branch`), a function whose whole-function span reaches its last line, or, when every statement counter is a one-line counter from column `0` with a known end (v8-to-istanbul writes nothing else), one that starts on a multi-line body's last line and ends after the body, as for a closing line such as `});`; the latter two recognize a module where no function ran, which has no V8 range; when no such range can be identified there, or the function's `fnMap` entries are ambiguous, a V8 range that starts in the function's declaration header and reaches its body is contested with the enclosing function, any other counter starting there is dropped, and a function with any counter that ran, or with no counter at all where statements are expected, reports `N/A` (`counter_conflict`): a function that ran always has a call count, while an uncalled function has none; counters of a decorator argument (a range that ends before the body, or a function defined there) run when the class is defined and follow the general rules
- V8-based converters list an uncalled function only in `fnMap`, with `f` 0 and no range; when the function has statements and its whole-function span reaches its last line, that zero call count counts as the function's call-count range (never for an empty function, which has no statements of its own), so a function whose only line counter lies in its declaration header (a Prettier-wrapped arrow body) reports `0%` instead of no coverage; a call count is kept only when merged `fnMap` variants agree on it
- a function defined in the body of a function that never ran (its own V8 call count is 0) never ran either; without a call count of its own, it takes that zero call count, which V8-based converters cannot report because they never see the nested function
- in a V8-based report where no counter has hits, as in the report Jest and c8 write for a file no test loaded, nothing in the file ran: every function with statements reports `0%` and every empty function stays structurally covered; Istanbul reports are excluded, because an ignore hint can drop the counters of a function that ran
- V8-based converters apply the ranges of each function in turn, an enclosing function's before those of the functions defined in it, and give a line the count of the last range that covers all of it: the innermost such range, except where code that the enclosing function evaluates lies within a nested function's range, as a computed member name does, and such a line carries the nested function's count; when the last line of a multi-line function continues past the function's range (as in `};`), it keeps the enclosing count, so it counts with the function's own call count, or is dropped when no range over the whole function is reported; this applies in V8-based reports and wherever a function's whole-function span reaches its last line, which marks V8's own range even in a file where nothing ran
- a counter that starts exactly where that whole-function span starts and lies within it belongs to the function: this is the call count that V8-based converters report as a branch over the whole function, or the line of the declaration; when declaration headers nest, for a function defined in another function's default parameter, it belongs to the one function whose span starts there
- for any other counter starting in a declaration header, the whole-function span is no evidence; the counter is attributed as if that span did not claim it, except that a statement counter is dropped when the analyzed body that contains it encloses the function and the counter ends within the function's range: V8-based converters give such a wrapped header line the nested function's call count, which is no evidence about the enclosing function, so these header lines of a nested function count for no function, as those of a function that is not nested do; a line that continues past the nested function's range carries the enclosing count and keeps the normal rules; so do ranges, because the enclosing function evaluates a computed member name whose range V8 starts at `[`, and the counters of a function defined in the header, in a default parameter say
- a counter whose start column is unknown or invalid is attributed by line only when one analyzed body and its ancestors are the only bodies touching those lines, that body strictly spans them, no nested parameter list touches them, and no other counter of the same kind starts on them; such counters are never deduplicated or merged, are contested otherwise, and are dropped when no analyzed body touches their lines
- a counter whose start is known but whose end line is missing or invalid is attributed by its start line under the same line rule
- a counter without any usable location makes every function in the file report `N/A` (`counter_conflict`), with one warning for the file; a reversed line range counts as unusable
- for a function descriptor without nested parameter spans, for example one built outside `parseFileMethods`, default-value branches inside its body are contested
- when a function descriptor lacks its function span, for example one built outside `parseFileMethods`, and the report is V8-based or matches it to a whole-function span, every function in the file reports `counter_conflict`: the rules for those spans need every function's span (in a V8 report in which nothing ran, every function with statements still reports `0%`)
- statement coverage is the fraction of attributable statements whose hit count is greater than `0`
- branch coverage is the fraction of attributable branch outcomes whose hit count is greater than `0`

The reported function coverage shall be defined as:

`coverage = min(statementCoverage', branchCoverage')`

Where:

- `statementCoverage'` is `statementCoverage` when measurable, otherwise `100%` if statement coverage is structurally not applicable for that function
- `branchCoverage'` is `branchCoverage` when measurable, otherwise `100%` if branch coverage is structurally not applicable for that function

Structural non-applicability means the metric has no meaningful denominator for the function, for example:

- statement coverage is structurally not applicable only for empty bodies or bodies proven to contain only non-executable type-only declarations local to that function
- branch coverage is structurally not applicable only when no attributable branch syntax exists in the function's own body after excluding nested function and class bodies

Unknown coverage is distinct from structural non-applicability.

Unknown coverage includes cases such as:

- missing coverage report
- analyzed file not present in the report
- multiple coverage records matching the analyzed file by suffix fallback
- ambiguous `fnMap` data or contested statement and branch counters
- missing or unusable statement or branch attribution for a function that should have such coverage data
- any zero-unit attribution where the analyzer cannot prove structural non-applicability

If coverage is unknown for non-structural reasons:

- coverage shall be reported as `N/A`
- CRAP shall be reported as `N/A`

## 9. CRAP Formula

For functions with known coverage:

`CRAP = CC^2 * (1 - coverage)^3 + CC`

Where `coverage` is the normalized function coverage fraction in the range `0.0..1.0`, as defined in Section 8.

Invocation counts have no independent influence on the score. A counter is either hit or not; how often it was hit does not matter. Functions with identical complexity and identical body coverage therefore always have identical CRAP scores. The rules in Section 8 that use a function's zero V8 call count only establish its coverage.

## 10. Report

The tool shall support primary report formats `toon`, `json`, `text`, `junit`, and `none`.

The CLI primary report format shall default to `toon`.

The primary report shall contain, at minimum:

- function name
- cyclomatic complexity
- coverage percentage or `N/A`
- CRAP score or `N/A`
- source location

The report shall be sorted by CRAP descending.

Functions with `N/A` CRAP shall appear after functions with numeric CRAP.

When `--failures-only` is enabled, primary reports shall keep run-level metadata and emit only function rows whose status is failed. JUnit sidecar reports shall not be affected by this option and shall always contain the full function set.

When `--omit-redundancy` is enabled, primary reports shall keep run-level metadata and omit only function-row status. If the primary report format is JUnit, the primary report shall omit custom testcase `status` properties while preserving JUnit failure and skipped elements. JUnit sidecar reports shall not be affected by this option and shall always contain the full function set, including custom testcase `status` properties.

When `--agent` is enabled, primary reports shall default to `--format toon`, `--failures-only=true`, and `--omit-redundancy=true`. Explicit `--format`, `--failures-only=false`, or `--omit-redundancy=false` values shall override those defaults. JUnit sidecar reports shall not be affected by this option.

When the primary report format is `none`, the primary report shall emit no stdout output. If an output path is configured, the primary report file shall be created with empty content. JUnit sidecar reports shall not be affected by this format and shall always contain the full JUnit report.

## 11. Threshold

The default CRAP threshold shall be `6.0`. A finite positive threshold may be configured.

If the configured threshold is below `4.0`, the tool shall print a warning that the threshold is likely too noisy and recommend `8.0` for hard gates, targeting `6.0` during implementation, and using the `6.0` default when in doubt.

If the configured threshold is above `8.0`, the tool shall print a warning that the threshold is too lenient even for hard gates and the same recommendation.

If the maximum numeric CRAP value is greater than the configured threshold:

- the tool shall print `CRAP threshold exceeded: <max> > <threshold>` to stderr
- the tool shall exit with threshold-failure status

If no numeric CRAP values exist, the maximum shall be treated as `0.0`.

## 12. Vitest and Jest Adapters

The Vitest and Jest adapters shall enable the canonical Istanbul JSON coverage output and register the CRAP reporter.

When Vitest `test.reporters` is absent, the Vitest adapter shall register the `default` reporter before the CRAP
reporter. When `test.reporters` is explicitly configured, including as an empty array, the adapter shall preserve the
configured reporters in order and append only the CRAP reporter while coverage is enabled.

When Vitest `coverage.reporter` is absent, the Vitest adapter shall configure `json` and `text`. When
`coverage.reporter` is explicitly configured, including as an empty array, the adapter shall preserve the configured
reporters in order and append `json` only when no string or tuple entry already names it. Explicit reporter arrays shall
not be mutated.

Both adapters shall expose these reporting options:

- `threshold`
- `format`
- `agent`
- `failuresOnly`
- `omitRedundancy`
- `output`
- `junit`
- `junitReport`

Both adapters shall default primary `format` to `none`, so no primary stdout report is emitted by default.

Both adapters shall default `junit` to `true`.

Both adapters shall derive the default `junitReport` path from the coverage report path. With the default coverage path, the sidecar path shall be `coverage/crap-typescript-junit.xml`.

Adapter JUnit sidecars shall be full reports and shall not be affected by `agent`, `failuresOnly`, or `omitRedundancy`.

## 13. Exit Codes

- `0`: successful analysis, including empty selection or all scores at or below threshold
- `1`: CLI usage error or execution failure
- `2`: CRAP threshold exceeded
