import type { CoverageUnknownReason, MethodDescriptor, SourceSpan } from "./types.js";
import { computeMethodCoverage, unavailableMethodCoverage } from "./coverageNormalization.js";
import { V8_RANGE_KIND, impreciseCounterOwnership, preciseCounterOwnership } from "./counterOwnership.js";
import type { CounterOwnership, OwnershipMethod } from "./counterOwnership.js";
import { matchFunctionCoverage } from "./fnMapMatching.js";
import type { FnMapMatch } from "./fnMapMatching.js";
import {
  MAX_COLUMN,
  comparePosition,
  lineRangeContainsLine,
  lineRangesOverlap,
  spanContains,
  spanContainsPosition,
  spanStart,
  spansEqual,
  wholeLineSpan
} from "./sourceSpans.js";
import type { LineRange, SourcePosition } from "./sourceSpans.js";
import type {
  BranchCoverageUnit,
  FileCoverage,
  FunctionCoverageUnit,
  StatementCoverageUnit,
  UncertainCoverageCounter
} from "./coverageUnits.js";
import type { MethodCoverage } from "./coverageNormalization.js";

/** A method prepared for counter ownership, plus what its coverage needs to know about its V8 call count. */
interface AttributedMethod extends OwnershipMethod {
  /** Neither an fnMap entry nor an identifiable call-count range for this function. */
  callCountMissing: boolean;
  /**
   * A V8 report without an fnMap entry or an identifiable call-count range for this function, or with ambiguous fnMap
   * entries: its call count may be any V8 range in its declaration header.
   */
  callCountUnknown: boolean;
  /** Known not to have run: its own call count is 0, or it is defined in the body of a function that never ran. */
  uncalled: boolean;
  /** In a V8 report, how to count the function's last line when that line continues past its range. */
  closingLine?: ClosingLine | undefined;
  /**
   * The call count of an uncalled function without a range of its own: v8-to-istanbul lists an uncalled function only
   * in fnMap (`f` is 0), and a function nested in it not at all. It counts as the function's call-count range with no
   * hits, and never applies to a function without statements.
   */
  zeroCallCount?: BranchCoverageUnit | undefined;
}

interface ClosingLine {
  /** Where the function's V8 range ends: its whole-function span, else the function itself. */
  rangeEnd: SourcePosition;
  /** The hits of the range itself, null when no range over the whole function is reported. */
  callCount: number | null;
}

interface CounterAttribution {
  statements: StatementCoverageUnit[][];
  branches: BranchCoverageUnit[][];
  conflicted: boolean[];
}

export function coverageForMethods(
  methods: MethodDescriptor[],
  fileCoverage: FileCoverage | undefined,
  fileUnknownReason: CoverageUnknownReason = "file_unmatched"
): MethodCoverage[] {
  if (!fileCoverage) {
    return methods.map((method) => unavailableMethodCoverage(method, fileUnknownReason));
  }

  const matches = matchMethods(methods, fileCoverage);
  const wholeFunctionSpans = methods.map((method, index) =>
    wholeFunctionSpanOf(method, matches[index], fileCoverage.branches)
  );
  const v8Report = isV8Report(fileCoverage, methods, wholeFunctionSpans);
  if (v8Report && nothingRan(fileCoverage)) {
    return methods.map((method) => computeMethodCoverage(method, [], zeroCallCountFor(method)));
  }
  if (functionSpansMissing(methods, matches, v8Report)) {
    return methods.map((method) => unavailableMethodCoverage(method, "counter_conflict"));
  }

  const attributedMethods = withInheritedCallCounts(
    methods,
    methods.map((method, index) =>
      toAttributedMethod(method, matches[index], wholeFunctionSpans[index]!, fileCoverage.branches, v8Report)
    )
  );
  const attribution = attributeCounters(attributedMethods, fileCoverage);
  return methods.map((method, index) =>
    methodCoverage(method, matches[index], attributedMethods[index]!, attribution, index)
  );
}

/**
 * The rules for V8 reports and whole-function spans need every function's span: without one, a function's call count
 * cannot be told from its parent's counters. A descriptor an API consumer built may lack it.
 */
function functionSpansMissing(methods: MethodDescriptor[], matches: FnMapMatch[], v8Report: boolean): boolean {
  return (
    methods.some((method) => method.functionSpan === undefined) &&
    (v8Report || matches.some((match) => match?.wholeFunction === true))
  );
}

/**
 * Only V8-based converters write `branch` ranges, whole-function spans that reach a function's last line, and line
 * counters that run past a function's closing line. The latter two mark a V8 report even in a module where no function
 * ran, which therefore has no range.
 */
function isV8Report(
  fileCoverage: FileCoverage,
  methods: MethodDescriptor[],
  wholeFunctionSpans: (SourceSpan | null)[]
): boolean {
  return (
    fileCoverage.branches.some((branch) => branch.kind === V8_RANGE_KIND) ||
    methods.some((method, index) => ownV8Range(method.functionSpan, wholeFunctionSpans[index]!) !== null) ||
    (hasOnlyLineCounters(fileCoverage.statements) &&
      methods.some((method) => hasV8ClosingLineCounter(method.bodySpan, fileCoverage.statements)))
  );
}

/** v8-to-istanbul writes one counter per line, from column 0 to the line's known end, and no other statement. */
function hasOnlyLineCounters(statements: StatementCoverageUnit[]): boolean {
  return statements.every(
    ({ span }) => span.startColumn === 0 && span.endLine === span.startLine && span.endColumn !== MAX_COLUMN
  );
}

/**
 * With line counters only, a closing line that continues past a multi-line body, as in `});`, has a counter that starts
 * in the body and ends after it. A statement from the syntax tree ends where its body does. Source-mapped statements
 * that do not, such as an ES5 class expression's `return`, come with statements that are not line counters: indented,
 * spanning lines, or with an unknown end.
 */
function hasV8ClosingLineCounter(bodySpan: SourceSpan, statements: StatementCoverageUnit[]): boolean {
  return (
    bodySpan.startLine < bodySpan.endLine &&
    statements.some(
      ({ span }) =>
        span.startLine === bodySpan.endLine &&
        comparePosition(span.endLine, span.endColumn, bodySpan.endLine, bodySpan.endColumn) > 0
    )
  );
}

/**
 * In a V8 report, a function that ran always has a call count with hits. When no counter in the file has any, as in the
 * report Jest and c8 write for a file no test loaded, no function in it ran.
 */
function nothingRan(fileCoverage: FileCoverage): boolean {
  const counters = [...fileCoverage.statements, ...fileCoverage.branches, ...(fileCoverage.uncertainCounters ?? [])];
  return (
    !hasUnlocatableCounters(fileCoverage) &&
    counters.every((counter) => hitsOf(counter).every((hits) => hits === 0)) &&
    fileCoverage.functions.every((entry) => !entry.hits)
  );
}

function hitsOf(counter: { hits: number | number[] }): number[] {
  return typeof counter.hits === "number" ? [counter.hits] : counter.hits;
}

/** The zero call count of a function that never ran, for a function with statements; an empty one stays covered. */
function zeroCallCountFor(method: MethodDescriptor): BranchCoverageUnit[] {
  return method.expectsStatementCoverage
    ? [{ span: method.functionSpan ?? method.bodySpan, hits: [0], kind: V8_RANGE_KIND }]
    : [];
}

/**
 * A function defined in the body of a function that never ran never ran either. Without a call count of its own, it
 * takes that zero call count.
 */
function withInheritedCallCounts(methods: MethodDescriptor[], attributed: AttributedMethod[]): AttributedMethod[] {
  const uncalledBodies = methods.filter((_, index) => attributed[index]!.uncalled).map((method) => method.bodySpan);
  return attributed.map((attributedMethod, index) => {
    const method = methods[index]!;
    const nestedInUncalled = uncalledBodies.some((body) => spanContains(body, method.functionSpan ?? method.bodySpan));
    return attributedMethod.callCountMissing && nestedInUncalled
      ? { ...attributedMethod, uncalled: true, zeroCallCount: zeroCallCountFor(method)[0] }
      : attributedMethod;
  });
}

/** True when the report holds a counter without any usable location, which makes every attribution in the file unsafe. */
export function hasUnlocatableCounters(fileCoverage: FileCoverage | undefined): boolean {
  return (fileCoverage?.uncertainCounters ?? []).some((counter) => counter.lines === null);
}

function matchMethods(methods: MethodDescriptor[], fileCoverage: FileCoverage): FnMapMatch[] {
  if (fileCoverage.functions.length === 0) {
    return methods.map(() => undefined);
  }
  const context = {
    functions: fileCoverage.functions,
    counterStarts: [...fileCoverage.statements, ...fileCoverage.branches].map((counter) => spanStart(counter.span)),
    uncertainCounters: fileCoverage.uncertainCounters ?? []
  };
  return methods.map((method) => matchFunctionCoverage(method, context));
}

function toAttributedMethod(
  method: MethodDescriptor,
  match: FnMapMatch,
  wholeFunctionSpan: SourceSpan | null,
  branches: BranchCoverageUnit[],
  v8Report: boolean
): AttributedMethod {
  return {
    bodySpan: method.bodySpan,
    effectiveSpan: match ? clampToBodyEnd(match.span, method.bodySpan) : method.bodySpan,
    parameterSpans: method.nestedParameterSpans,
    ...(wholeFunctionSpan ? { wholeFunctionSpan } : {}),
    ...v8Attributes(method, match, wholeFunctionSpan, branches, v8Report)
  };
}

type V8Attributes = Pick<
  AttributedMethod,
  "callCountMissing" | "callCountUnknown" | "uncalled" | "unidentifiedHeader" | "closingLine" | "zeroCallCount"
>;

/** What a V8-based report tells about a function beyond its spans: its call count and how to read its closing line. */
function v8Attributes(
  method: MethodDescriptor,
  match: FnMapMatch,
  wholeFunctionSpan: SourceSpan | null,
  branches: BranchCoverageUnit[],
  v8Report: boolean
): V8Attributes {
  const callCountMissing = match === undefined && wholeFunctionSpan === null;
  const callCountUnknown = v8Report && (callCountMissing || match === null);
  const ownRange = ownV8Range(method.functionSpan, wholeFunctionSpan);
  const ownHits = ownRange ? rangeHits(branches, ownRange) : null;
  return {
    callCountMissing,
    callCountUnknown,
    unidentifiedHeader: callCountUnknown ? ownDeclarationHeader(method) : undefined,
    closingLine: closingLineOf(method.functionSpan, ownRange, ownHits, v8Report),
    ...ownCallCountAttributes(method, match, ownRange, ownHits)
  };
}

/**
 * A whole-function span that reaches the function's last line is V8's own range for it, even in a file where nothing
 * ran. Babel writes `decl == loc` only for tiny synthetic entries, which never reach that far.
 */
function ownV8Range(functionSpan: SourceSpan | undefined, wholeFunctionSpan: SourceSpan | null): SourceSpan | null {
  const reachesLastLine = functionSpan && wholeFunctionSpan && endsOnLastLine(wholeFunctionSpan, functionSpan);
  return reachesLastLine ? wholeFunctionSpan : null;
}

/** A function with its own V8 range ran as often as that range says; without one, its fnMap call count tells. */
function ownCallCountAttributes(
  method: MethodDescriptor,
  match: FnMapMatch,
  ownRange: SourceSpan | null,
  ownHits: number | null
): Pick<AttributedMethod, "uncalled" | "zeroCallCount"> {
  if (!ownRange || ownHits !== null) {
    return { uncalled: ownHits === 0 };
  }
  return match?.hits === 0 ? { uncalled: true, zeroCallCount: zeroCallCountFor(method)[0] } : { uncalled: false };
}

function ownDeclarationHeader(method: MethodDescriptor): SourceSpan | undefined {
  const functionSpan = method.functionSpan;
  return functionSpan ? declarationHeader(method, functionSpan) : undefined;
}

/** Any function in a V8 report without its own range is measured against its own end, with an unknown call count. */
function closingLineOf(
  functionSpan: SourceSpan | undefined,
  ownRange: SourceSpan | null,
  ownHits: number | null,
  v8Report: boolean
): ClosingLine | undefined {
  if (ownRange) {
    return { rangeEnd: spanEnd(ownRange), callCount: ownHits };
  }
  return v8Report && functionSpan ? { rangeEnd: spanEnd(functionSpan), callCount: null } : undefined;
}

function spanEnd(span: SourceSpan): SourcePosition {
  return { line: span.endLine, column: span.endColumn };
}

function rangeHits(branches: BranchCoverageUnit[], span: SourceSpan): number | null {
  const range = branches.find((branch) => branch.kind === V8_RANGE_KIND && spansEqual(branch.span, span));
  return range?.hits[0] ?? null;
}

function wholeFunctionSpanOf(
  method: MethodDescriptor,
  match: FnMapMatch,
  branches: BranchCoverageUnit[]
): SourceSpan | null {
  if (match === undefined) {
    return unnamedFunctionRange(method, branches);
  }
  return match === null ? null : declarationAnchoredSpan(method, match);
}

/**
 * V8-based converters list no fnMap entry for a function without a name, such as a computed method, but still report
 * its call count as a branch over the whole function: one that starts inside its declaration and ends where it ends,
 * or later on its last line when the generated code maps nothing after the function there.
 */
function unnamedFunctionRange(method: MethodDescriptor, branches: BranchCoverageUnit[]): SourceSpan | null {
  const functionSpan = method.functionSpan;
  if (!functionSpan) {
    return null;
  }
  const declaration = declarationHeader(method, functionSpan);
  const ranges = branches.filter(
    (branch) =>
      branch.kind === V8_RANGE_KIND &&
      spanContainsPosition(declaration, spanStart(branch.span)) &&
      endsOnLastLine(branch.span, functionSpan)
  );
  return ranges.length === 1 ? ranges[0]!.span : null;
}

function endsOnLastLine(range: SourceSpan, functionSpan: SourceSpan): boolean {
  return range.endLine === functionSpan.endLine && range.endColumn >= functionSpan.endColumn;
}

/** The function's own declaration before its body: modifiers, name, parameters and return type. */
function declarationHeader(method: MethodDescriptor, functionSpan: SourceSpan): SourceSpan {
  return { ...functionSpan, endLine: method.bodySpan.startLine, endColumn: method.bodySpan.startColumn };
}

/**
 * V8-based reports describe a function from its first token, so their span legitimately starts before the body. Such a
 * span is trusted for the declaration only when it starts inside it: at or after the function's first token, before
 * the body.
 */
function declarationAnchoredSpan(method: MethodDescriptor, match: FunctionCoverageUnit): SourceSpan | null {
  const functionSpan = method.functionSpan;
  if (!functionSpan || !isTrustedWholeFunctionEntry(match)) {
    return null;
  }
  return spanContainsPosition(declarationHeader(method, functionSpan), spanStart(match.span)) ? match.span : null;
}

function isTrustedWholeFunctionEntry(entry: FunctionCoverageUnit): boolean {
  return entry.wholeFunction === true && entry.nameConflict !== true;
}

/** A reported end past the body end (trailing whitespace, unknown end column) must never claim foreign counters. */
function clampToBodyEnd(span: SourceSpan, bodySpan: SourceSpan): SourceSpan {
  if (comparePosition(span.endLine, span.endColumn, bodySpan.endLine, bodySpan.endColumn) <= 0) {
    return span;
  }
  return { ...span, endLine: bodySpan.endLine, endColumn: bodySpan.endColumn };
}

function attributeCounters(methods: AttributedMethod[], fileCoverage: FileCoverage): CounterAttribution {
  const fileConflict = hasUnlocatableCounters(fileCoverage);
  const attribution: CounterAttribution = {
    statements: methods.map(() => []),
    branches: methods.map(() => []),
    conflicted: methods.map(() => fileConflict)
  };

  for (const statement of fileCoverage.statements) {
    const ownership = preciseCounterOwnership(methods, statement.span, "statement");
    applyOwnership(attribution, ownership, (owner) => {
      const counted = countedStatement(methods[owner]!, statement);
      if (counted) {
        attribution.statements[owner]!.push(counted);
      }
    });
  }
  for (const branch of fileCoverage.branches) {
    const ownership = preciseCounterOwnership(methods, branch.span, { branchKind: branch.kind });
    applyOwnership(attribution, ownership, (owner) => attribution.branches[owner]!.push(branch));
  }
  attributeUncertainCounters(methods, fileCoverage, attribution);
  return attribution;
}

/**
 * V8-based converters give a line the count of the last range that covers all of it, applying an enclosing function's
 * ranges before those of the functions defined in it. When the last line of a multi-line function continues past the
 * function's range, as in "};", no range of the function covers it, so it keeps the enclosing count instead. That line
 * then counts with the function's own call count, or not at all when no range over the whole function is reported.
 */
function countedStatement(method: AttributedMethod, statement: StatementCoverageUnit): StatementCoverageUnit | null {
  const closingLine = method.closingLine;
  if (closingLine === undefined || !continuesPastRange(method.bodySpan, statement.span, closingLine.rangeEnd)) {
    return statement;
  }
  return closingLine.callCount === null ? null : { span: statement.span, hits: closingLine.callCount };
}

function continuesPastRange(bodySpan: SourceSpan, span: SourceSpan, rangeEnd: SourcePosition): boolean {
  if (span.startLine !== bodySpan.endLine || bodySpan.startLine === bodySpan.endLine) {
    return false;
  }
  return comparePosition(span.endLine, span.endColumn, rangeEnd.line, rangeEnd.column) > 0;
}

function attributeUncertainCounters(
  methods: OwnershipMethod[],
  fileCoverage: FileCoverage,
  attribution: CounterAttribution
): void {
  const uncertainCounters = fileCoverage.uncertainCounters ?? [];
  uncertainCounters.forEach((counter, index) => {
    if (counter.lines === null) {
      return;
    }
    const lines = counter.lines;
    const collision = hasSameTypeCollision(fileCoverage, counter, index, lines);
    const ownership = impreciseCounterOwnership(methods, lines, uncertainBranchKind(counter), collision);
    applyOwnership(attribution, ownership, (owner) => addUncertainCounter(attribution, owner, counter, lines));
  });
}

function uncertainBranchKind(counter: UncertainCoverageCounter): string | undefined {
  return counter.type === "branch" ? counter.kind : undefined;
}

/** Counters of the same type starting on the same lines cannot be told apart, so none of them is attributed by line. */
function hasSameTypeCollision(
  fileCoverage: FileCoverage,
  counter: UncertainCoverageCounter,
  counterIndex: number,
  lines: LineRange
): boolean {
  const preciseCounters = counter.type === "statement" ? fileCoverage.statements : fileCoverage.branches;
  const uncertainCounters = fileCoverage.uncertainCounters ?? [];
  return (
    preciseCounters.some((precise) => lineRangeContainsLine(lines, precise.span.startLine)) ||
    uncertainCounters.some(
      (other, otherIndex) =>
        otherIndex !== counterIndex &&
        other.type === counter.type &&
        other.lines !== null &&
        lineRangesOverlap(other.lines, lines)
    )
  );
}

function addUncertainCounter(
  attribution: CounterAttribution,
  owner: number,
  counter: UncertainCoverageCounter,
  lines: LineRange
): void {
  const span = wholeLineSpan(lines);
  if (counter.type === "statement") {
    attribution.statements[owner]!.push({ span, hits: counter.hits });
    return;
  }
  attribution.branches[owner]!.push({ span, hits: counter.hits });
}

function applyOwnership(
  attribution: CounterAttribution,
  ownership: CounterOwnership,
  attribute: (owner: number) => void
): void {
  if (ownership.kind === "owned") {
    attribute(ownership.owner);
    return;
  }
  if (ownership.kind === "contested") {
    for (const candidate of ownership.candidates) {
      attribution.conflicted[candidate] = true;
    }
  }
}

function methodCoverage(
  method: MethodDescriptor,
  match: FnMapMatch,
  attributedMethod: AttributedMethod,
  attribution: CounterAttribution,
  index: number
): MethodCoverage {
  if (match === null) {
    return unavailableMethodCoverage(method, "fnmap_conflict");
  }
  const statements = attribution.statements[index]!;
  const zeroCallCount = attributedMethod.zeroCallCount;
  const branches = zeroCallCount ? [...attribution.branches[index]!, zeroCallCount] : attribution.branches[index]!;
  if (attribution.conflicted[index] || callCountUnreliable(method, attributedMethod, statements, branches)) {
    return unavailableMethodCoverage(method, "counter_conflict");
  }
  return computeMethodCoverage(method, statements, branches);
}

/**
 * A function that ran always has a V8 call count; without it, its own coverage would miss that counter. Without one
 * and without any counter of its own, whether it ran cannot be told at all.
 */
function callCountUnreliable(
  method: MethodDescriptor,
  attributedMethod: AttributedMethod,
  statements: StatementCoverageUnit[],
  branches: BranchCoverageUnit[]
): boolean {
  if (!attributedMethod.callCountUnknown) {
    return false;
  }
  const empty = statements.length === 0 && branches.length === 0;
  return ran(statements, branches) || (empty && method.expectsStatementCoverage);
}

/** A function that ran has a counter with hits. */
function ran(statements: StatementCoverageUnit[], branches: BranchCoverageUnit[]): boolean {
  return (
    statements.some((statement) => statement.hits > 0) || branches.some((branch) => branch.hits.some((hits) => hits > 0))
  );
}
