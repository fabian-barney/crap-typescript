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
  const ownershipMethods = methods.map((method, index) => toOwnershipMethod(method, matches[index]));
  const attribution = attributeCounters(ownershipMethods, fileCoverage);
  return methods.map((method, index) => methodCoverage(method, matches[index], attribution, index));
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

function toOwnershipMethod(method: MethodDescriptor, match: FnMapMatch): OwnershipMethod {
  const wholeFunctionSpan = match ? declarationAnchoredSpan(method, match) : null;
  return {
    bodySpan: method.bodySpan,
    effectiveSpan: match ? clampToBodyEnd(match.span, method.bodySpan) : method.bodySpan,
    parameterSpans: method.nestedParameterSpans,
    ...(wholeFunctionSpan ? { wholeFunctionSpan } : {})
  };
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
  const declaration = { ...functionSpan, endLine: method.bodySpan.startLine, endColumn: method.bodySpan.startColumn };
  return spanContainsPosition(declaration, spanStart(match.span)) ? match.span : null;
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
  attribution: CounterAttribution,
  index: number
): MethodCoverage {
  if (match === null) {
    return unavailableMethodCoverage(method, "fnmap_conflict");
  }
  if (attribution.conflicted[index]) {
    return unavailableMethodCoverage(method, "counter_conflict");
  }
  return computeMethodCoverage(method, attribution.statements[index]!, attribution.branches[index]!);
}
