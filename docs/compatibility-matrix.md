# Compatibility Matrix

This matrix records which coverage-attribution shapes are verified by golden fixtures today, which shapes are explicitly unsupported, and which shapes remain unverified.

## Verified

| Shape | Fixture | Notes |
| --- | --- | --- |
| Vitest-style Istanbul JSON with relative source paths | `tests/fixtures/compatibility-matrix/vitest-style-report` | Verifies normalized Istanbul JSON coverage with relative `path` values. |
| Jest-style Istanbul JSON with absolute source paths | `tests/fixtures/compatibility-matrix/jest-style-report` | Verifies normalized Istanbul JSON coverage when the report record resolves to an absolute source path. |
| Workspace coverage lookup across multiple packages | `tests/fixtures/workspace-project` | Verifies per-package coverage lookup and analysis across a workspace layout. |
| Renamed duplicate Vitest 5 function entries | `tests/fixtures/compatibility-matrix/fnmap-duplicate-variants` | Canonicalizes generated names at the same precise declaration position; genuinely distinct or unknown positions remain separate. |
| Ambiguous suffix coverage paths | `tests/fixtures/compatibility-matrix/ambiguous-suffix-coverage` | Verifies suffix fallback reports `N/A` with a warning instead of selecting the first same-suffix coverage record. |
| TSX parsing and attribution | `tests/fixtures/compatibility-matrix/tsx-component` | Verifies `.tsx` parsing and attribution to an expression-bodied component function. |
| TSX-adjacent generic arrows | `tests/fixtures/compatibility-matrix/tsx-generic-arrows` | Verifies generic arrow parsing in `.tsx` files that also contain JSX syntax. |
| Accessors | `tests/fixtures/compatibility-matrix/accessors` | Verifies getter and setter discovery, naming, and independent coverage attribution. |
| Computed property names | `tests/fixtures/compatibility-matrix/computed-property-names` | Verifies computed class and object member names render as `Container[name]` and retain attribution. |
| Decorated methods | `tests/fixtures/compatibility-matrix/decorated-methods` | Verifies decorators do not prevent method discovery or attribution. |
| Additional property-assigned function forms | `tests/fixtures/compatibility-matrix/property-assigned-functions` | Verifies class field arrows plus property-access and element-access assignments. |
| Ambient and namespace-only declaration containers | `tests/fixtures/compatibility-matrix/ambient-and-namespace-only` | Verifies declaration-only namespace/module containers are ignored without warnings or invented coverage. |
| Nested functions | `tests/fixtures/compatibility-matrix/nested-functions` | Verifies that inner coverage is not attributed to the enclosing function. |
| Anonymous default-exported function declarations | `tests/fixtures/compatibility-matrix/default-export` | Verifies `default` naming and attribution for anonymous default exports. |
| Class methods and object literal methods | `tests/fixtures/compatibility-matrix/object-and-class-methods` | Verifies both class and object-container naming and attribution. |
| Expression-bodied arrows and declaration-only bodies | `tests/fixtures/compatibility-matrix/expression-and-declarations` | Verifies executable expression bodies and structural `N/A` for declaration-only bodies. |
| Source-location drift within function bounds | `tests/fixtures/compatibility-matrix/source-location-drift` | Verifies attribution when line/column data is imprecise but still unambiguously inside the function body. |
| #250 layout A: reported end one column past the body | `tests/fixtures/compatibility-matrix/issue-250-trailing-space` | A one-line property arrow whose body holds a nested callback; the matching `fnMap` entry starts at the body start, so coverage and CRAP are numeric. |
| #250 layout B: unknown end column | `tests/fixtures/compatibility-matrix/issue-250-null-end` | The same shape with a `null` end column on its own line; numeric coverage and CRAP. |
| Block-bodied nested callback on one line | `tests/fixtures/compatibility-matrix/issue-250-block-callback` | The nested callback's statement stays with the enclosing analyzed function. |
| Ambiguous `fnMap` data on a parent with a child | `tests/fixtures/compatibility-matrix/nested-conflict-parent` | The parent reports `N/A` with a warning; the child is still measured. |
| Ambiguous `fnMap` data on a child with a grandchild | `tests/fixtures/compatibility-matrix/nested-conflict-child` | The child reports `N/A`; its counters are not passed to the parent; the grandchild is measured. |
| Conflicted child inside a covered parent | `tests/fixtures/compatibility-matrix/parent-leak` | The parent stays at 100% instead of absorbing the child's uncovered counters (33.3% before). |
| Start drift to the left of a body | `tests/fixtures/compatibility-matrix/leftward-start-drift` | A child span that claims a parent conditional makes both functions report `N/A` (`counter_conflict`). |
| Default value in a nested callback's parameters | `tests/fixtures/compatibility-matrix/nested-default-parameter` | The unused default is excluded; the parent keeps CRAP 6.0 and passes the default threshold. |
| Parameter defaults of top-level and named nested functions | `tests/fixtures/compatibility-matrix/parameter-defaults` | Real Jest 30 + ts-jest output with the Istanbul provider: used and unused, simple and destructured defaults count neither for the declaring function nor for its parent; an unused destructuring default inside a body does count. |
| Nested arrows with and without parentheses | `tests/fixtures/compatibility-matrix/unparenthesized-arrows` | Real Jest 30 + ts-jest output with the Istanbul provider: `x => …` and `(x) => …` give the enclosing function the same coverage and CRAP score. |
| Unknown start column | `tests/fixtures/compatibility-matrix/null-start-column` | A statement known only by its line shares the line with another statement: `N/A` (`counter_conflict`). |
| Line-only branch shared by a parent and a child | `tests/fixtures/compatibility-matrix/line-only-branch-shared` | Both functions report `N/A` (`counter_conflict`). |
| Colliding line-only branches | `tests/fixtures/compatibility-matrix/colliding-line-only-branches` | Two line-only branches on one line are never merged into one: `N/A` (`counter_conflict`). |
| Non-ASCII text, emoji, comments, and multi-line expressions | `tests/fixtures/compatibility-matrix/positions-unicode` | Columns are UTF-16 code units, so each emoji counts as two columns. |
| TSX components with nested callbacks | `tests/fixtures/compatibility-matrix/tsx-nested-callbacks` | Includes a one-line component with an unknown end column and a nested callback. |
| Complex one-line arrow with a nested callback | `tests/fixtures/compatibility-matrix/gate-false-negative` | Measured and gated (CRAP 20) instead of being skipped as `N/A`. |
| Inner function whose unknown end reaches past its parent | `tests/fixtures/compatibility-matrix/inner-null-end-past-parent` | The inner function reports `N/A`; the parent keeps only its own counters. |
| Neighbours on one line with an unknown end column | `tests/fixtures/compatibility-matrix/neighbors-null-end` | The unknown end is cut off at the body end, so a later statement stays with its own function. |
| Jest `v8` coverage provider (v8-to-istanbul) | `tests/fixtures/compatibility-matrix/jest-v8-whole-function-spans` | Real Jest 30 + ts-jest output: whole-function `fnMap` spans, entry branches, line statements, and column `-1` gap ranges; an uncalled class-field arrow counts with its zero `fnMap` call count; includes a partly covered function that fails the gate. |
| Jest `v8` coverage of class shapes (LF) | `tests/fixtures/compatibility-matrix/jest-v8-class-shapes` | Computed methods without `fnMap` entries inside class-field and static initializer spans, and a function defined in a default parameter. |
| Jest `v8` coverage of class shapes (CRLF) | `tests/fixtures/compatibility-matrix/jest-v8-class-shapes-crlf` | The same source saved with CRLF; its gap range starts at column `-2` instead of `-1` and gives the same results. |
| Jest `v8` coverage of uncalled members | `tests/fixtures/compatibility-matrix/jest-v8-uncalled-members` | Uncalled members without call counts, with wrapped headers and closing lines that continue past the function; fails the gate. |
| Jest `v8` coverage of nested functions with wrapped headers | `tests/fixtures/compatibility-matrix/jest-v8-nested-header-lines` | Real Jest 30 + ts-jest output: the wrapped header lines that carry the call count of a nested arrow or nested function declaration count for no function, while a header line that continues past the nested function's range stays with the enclosing function, so the enclosing functions score as with the Istanbul provider; a function defined in a nested function's default parameter keeps its own lines, and a range in a nested method's computed name stays with the enclosing function. |
| Jest `v8` coverage of nested arrows with and without parentheses | `tests/fixtures/compatibility-matrix/jest-v8-unparenthesized-arrows` | The same source with the `v8` provider: the call count of an inline callback counts for the enclosing function in both spellings. |
| Jest `v8` coverage through babel-jest of nested arrows | `tests/fixtures/compatibility-matrix/jest-v8-babel-arrow-parameters` | Babel omits the parentheses of `(x) => …`, so its range starts at the parameter; both spellings still give the same results. |
| Jest `v8` coverage of arrow parameters compiled to ES5 | `tests/fixtures/compatibility-matrix/jest-v8-es5-arrow-parameters` | An unused default is a V8 range that starts at the parameter and ends past the parameter list; it stays excluded, as do the lines of a parameter's type, while a plain parameter's callback counts. |
| Jest `v8` coverage through babel-jest | `tests/fixtures/compatibility-matrix/jest-v8-babel-computed-members` | Computed members that end an object literal; their call-count ranges end one column past the function. |

The function body is the measurement boundary for complexity and coverage (#255): parameter lists lie outside it, so `100%` function coverage does not show that parameter defaults were exercised.

Cases added with #254 also pin hand-computed CRAP scores and unknown reasons in `matrix.json`, and every single-file case must give the same results through `analyzeProject` and through the public `parseFileMethods`, `parseCoverageReport`, and `coverageForMethods` helpers. A score is numeric only when attribution is reliable; otherwise the function reports `N/A` with `fnmap_conflict` or `counter_conflict` and a warning. The line-ending test rewrites several fixtures with LF and with CRLF and expects identical results.

## Unsupported

| Shape | Notes |
| --- | --- |
| Coverage inputs outside Istanbul JSON | The canonical input is `coverage/coverage-final.json`; non-Istanbul ecosystems are out of scope. |
| Coverage data that cannot be mapped to any analyzed file or function | The analyzer reports `N/A` instead of inventing attribution. |

## Unverified

No additional function-shape gaps are currently tracked in this matrix. Open a follow-up issue before adding new unsupported or unverified shapes here.
