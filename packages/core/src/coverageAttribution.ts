import type { CoverageUnknownReason, MethodDescriptor, SourceSpan } from "./types.js";
import { computeMethodCoverage, unavailableMethodCoverage } from "./coverageNormalization.js";
import { impreciseCounterOwnership, preciseCounterOwnership } from "./counterOwnership.js";
import type { CounterOwnership, OwnershipMethod } from "./counterOwnership.js";
import { matchFunctionCoverage } from "./fnMapMatching.js";
import type { FnMapMatch } from "./fnMapMatching.js";
import {
  comparePosition,
  lineRangeContainsLine,
  lineRangesOverlap,
  spanContainsPosition,
  spanStart,
  wholeLineSpan
} from "./sourceSpans.js";
import type { LineRange } from "./sourceSpans.js";
import type {
  BranchCoverageUnit,
  FileCoverage,
  FunctionCoverageUnit,
  StatementCoverageUnit,
  UncertainCoverageCounter
} from "./coverageUnits.js";
import type { MethodCoverage } from "./coverageNormalization.js";

/** The branch type v8-to-istanbul gives every V8 range, including the range of a whole function. */
const V8_RANGE_KIND = "branch";

/** A method prepared for counter ownership, plus what its coverage needs to know about its V8 call count. */
interface AttributedMethod extends OwnershipMethod {
  /** A V8 report without an fnMap entry or an identifiable call-count range for this function. */
  callCountUnknown: boolean;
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
  const v8Report = fileCoverage.branches.some((branch) => branch.kind === V8_RANGE_KIND);
  const attributedMethods = methods.map((method, index) =>
    toAttributedMethod(method, matches[index], fileCoverage.branches, v8Report)
  );
  const attribution = attributeCounters(attributedMethods, fileCoverage);
  return methods.map((method, index) =>
    methodCoverage(method, matches[index], attributedMethods[index]!, attribution, index)
  );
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
  branches: BranchCoverageUnit[],
  v8Report: boolean
): AttributedMethod {
  const wholeFunctionSpan = wholeFunctionSpanOf(method, match, branches);
  const callCountUnknown = v8Report && match === undefined && wholeFunctionSpan === null;
  return {
    bodySpan: method.bodySpan,
    effectiveSpan: effectiveSpanOf(method, match, callCountUnknown),
    parameterSpans: method.nestedParameterSpans,
    callCountUnknown,
    ...(wholeFunctionSpan ? { wholeFunctionSpan } : {})
  };
}

/**
 * The span through which Istanbul claims counters for a method. A function whose V8 call count cannot be identified
 * also claims its declaration header, so a range starting there is contested with the enclosing function instead of
 * silently crediting it.
 */
function effectiveSpanOf(method: MethodDescriptor, match: FnMapMatch, callCountUnknown: boolean): SourceSpan {
  if (match) {
    return clampToBodyEnd(match.span, method.bodySpan);
  }
  const functionSpan = method.functionSpan;
  if (callCountUnknown && functionSpan) {
    return { ...method.bodySpan, startLine: functionSpan.startLine, startColumn: functionSpan.startColumn };
  }
  return method.bodySpan;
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

function attributeCounters(methods: OwnershipMethod[], fileCoverage: FileCoverage): CounterAttribution {
  const fileConflict = hasUnlocatableCounters(fileCoverage);
  const attribution: CounterAttribution = {
    statements: methods.map(() => []),
    branches: methods.map(() => []),
    conflicted: methods.map(() => fileConflict)
  };

  for (const statement of fileCoverage.statements) {
    const ownership = preciseCounterOwnership(methods, statement.span, undefined);
    applyOwnership(attribution, ownership, (owner) => attribution.statements[owner]!.push(statement));
  }
  for (const branch of fileCoverage.branches) {
    const ownership = preciseCounterOwnership(methods, branch.span, branch.kind);
    applyOwnership(attribution, ownership, (owner) => attribution.branches[owner]!.push(branch));
  }
  attributeUncertainCounters(methods, fileCoverage, attribution);
  return attribution;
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
  const branches = attribution.branches[index]!;
  if (attribution.conflicted[index] || (attributedMethod.callCountUnknown && ran(statements, branches))) {
    return unavailableMethodCoverage(method, "counter_conflict");
  }
  return computeMethodCoverage(method, statements, branches);
}

/** A function that ran always has a V8 call count; without it, its own coverage would miss that counter. */
function ran(statements: StatementCoverageUnit[], branches: BranchCoverageUnit[]): boolean {
  return (
    statements.some((statement) => statement.hits > 0) || branches.some((branch) => branch.hits.some((hits) => hits > 0))
  );
}
