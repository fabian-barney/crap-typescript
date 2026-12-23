import type { FunctionCoverageUnit, UncertainCoverageCounter } from "./coverageUnits.js";
import {
  MAX_COLUMN,
  comparePosition,
  lineRangesOverlap,
  spanContains,
  spanContainsPosition,
  spanStrictlyContains,
  spansEqual,
  spansOverlap,
  spansShareBoundaryLines
} from "./sourceSpans.js";
import type { SourcePosition } from "./sourceSpans.js";
import type { MethodDescriptor, SourceSpan } from "./types.js";

/** The matched entry when exactly one fnMap entry belongs to a method, null when several might, undefined when none. */
export type FnMapMatch = FunctionCoverageUnit | null | undefined;

export interface FnMapMatchingContext {
  functions: FunctionCoverageUnit[];
  /** Start positions of every precisely located statement and branch counter in the file. */
  counterStarts: SourcePosition[];
  uncertainCounters: UncertainCoverageCounter[];
}

type Matcher = () => FnMapMatch;

export function matchFunctionCoverage(method: MethodDescriptor, context: FnMapMatchingContext): FnMapMatch {
  const functions = context.functions.filter(
    (entry) => !startsInBody(entry, method.bodySpan) && !enclosesFunction(entry, method)
  );
  const candidates = { ...context, functions };
  return firstDefinedMatch([
    () => matchByCandidateSpans(method.bodySpan, candidates),
    () => matchByContainingSpan(method, candidates.functions),
    () => matchByDeclaration(method, candidates.functions)
  ]);
}

/**
 * A whole-function span starts at the function's first token, before its body. One that starts at or after a method's
 * body start describes a function nested in it, such as the synthesized constructor of a returned class expression.
 */
function startsInBody(entry: FunctionCoverageUnit, bodySpan: SourceSpan): boolean {
  return (
    entry.wholeFunction === true &&
    comparePosition(entry.span.startLine, entry.span.startColumn, bodySpan.startLine, bodySpan.startColumn) >= 0
  );
}

function firstDefinedMatch(matchers: Matcher[]): FnMapMatch {
  for (const matcher of matchers) {
    const outcome = matcher();
    if (outcome !== undefined) {
      return outcome;
    }
  }
  return undefined;
}

function matchByCandidateSpans(bodySpan: SourceSpan, context: FnMapMatchingContext): FnMapMatch {
  return firstDefinedMatch(
    fnMapMatchSpans(bodySpan).map((candidateSpan) => () => matchCandidateSpan(bodySpan, candidateSpan, context))
  );
}

function fnMapMatchSpans(bodySpan: SourceSpan): SourceSpan[] {
  const normalized = normalizeMethodSpanForFnMap(bodySpan);
  return spansEqual(bodySpan, normalized) ? [bodySpan] : [bodySpan, normalized];
}

function matchCandidateSpan(
  bodySpan: SourceSpan,
  candidateSpan: SourceSpan,
  context: FnMapMatchingContext
): FnMapMatch {
  const exactMatch = uniqueMatchOutcome(context.functions.filter((entry) => spansEqual(entry.span, candidateSpan)));
  if (exactMatch !== undefined) {
    return exactMatch;
  }

  const lineAligned = context.functions.filter(
    (entry) => spansShareBoundaryLines(entry.span, candidateSpan) && spansOverlap(entry.span, candidateSpan)
  );
  const lineAlignedMatch = uniqueMatchOutcome(lineAligned);
  if (lineAlignedMatch === null && candidateSpan === bodySpan) {
    return matchByStartAnchor(bodySpan, lineAligned, context);
  }
  return lineAlignedMatch;
}

/**
 * Resolves ambiguous line-aligned candidates only when one `loc` entry starts exactly at the body start, ends at or
 * after the body end, and every other candidate lies strictly inside the body. Anything less stays ambiguous.
 */
function matchByStartAnchor(
  bodySpan: SourceSpan,
  lineAligned: FunctionCoverageUnit[],
  context: FnMapMatchingContext
): FnMapMatch {
  const anchored = lineAligned.filter((entry) => isAnchoredAt(entry, bodySpan));
  const match = anchored.length === 1 ? anchored[0]! : null;
  return match !== null && isReliableAnchoredMatch(match, bodySpan, lineAligned, context) ? match : null;
}

function isAnchoredAt(entry: FunctionCoverageUnit, bodySpan: SourceSpan): boolean {
  return (
    entry.spanSource === "loc" &&
    startsAt(entry.span, bodySpan) &&
    comparePosition(entry.span.endLine, entry.span.endColumn, bodySpan.endLine, bodySpan.endColumn) >= 0
  );
}

function isReliableAnchoredMatch(
  match: FunctionCoverageUnit,
  bodySpan: SourceSpan,
  lineAligned: FunctionCoverageUnit[],
  context: FnMapMatchingContext
): boolean {
  return (
    context.functions.every((entry) => entry === match || !startsAt(entry.span, bodySpan)) &&
    lineAligned.every((entry) => entry === match || spanStrictlyContains(bodySpan, entry.span)) &&
    !hasCounterInExtension(bodySpan, match.span, context)
  );
}

function hasCounterInExtension(bodySpan: SourceSpan, matchSpan: SourceSpan, context: FnMapMatchingContext): boolean {
  const extension: SourceSpan = {
    startLine: bodySpan.endLine,
    startColumn: bodySpan.endColumn,
    endLine: matchSpan.endLine,
    endColumn: matchSpan.endColumn
  };
  const extensionLines = { startLine: bodySpan.endLine, endLine: matchSpan.endLine };
  return (
    context.counterStarts.some((start) => spanContainsPosition(extension, start)) ||
    context.uncertainCounters.some((counter) => counter.lines === null || lineRangesOverlap(counter.lines, extensionLines))
  );
}

function startsAt(span: SourceSpan, bodySpan: SourceSpan): boolean {
  return span.startLine === bodySpan.startLine && span.startColumn === bodySpan.startColumn;
}

function matchByContainingSpan(method: MethodDescriptor, functions: FunctionCoverageUnit[]): FnMapMatch {
  const methodSpan = normalizeMethodSpanForFnMap(method.bodySpan);
  return uniqueMatchOutcome(
    functions.filter((entry) => !coversEnclosingFunction(entry, method) && spanContains(entry.span, methodSpan))
  );
}

/**
 * A whole-function span that starts before a method's first token and ends after its last one is an enclosing
 * function's, such as that of the function returning it. One that ends with the method may be the method's own,
 * mapped too far left, so only the containing match, which cannot tell them apart, ignores it.
 */
function enclosesFunction(entry: FunctionCoverageUnit, method: MethodDescriptor): boolean {
  const functionSpan = method.functionSpan;
  return (
    coversEnclosingFunction(entry, method) &&
    comparePosition(entry.span.endLine, entry.span.endColumn, functionSpan!.endLine, functionSpan!.endColumn) > 0
  );
}

/**
 * A whole-function span that starts before a method's first token describes an enclosing function, such as the
 * synthetic class-field initializer of a V8-based report, never the method itself.
 */
function coversEnclosingFunction(entry: FunctionCoverageUnit, method: MethodDescriptor): boolean {
  const functionSpan = method.functionSpan;
  if (entry.wholeFunction !== true || functionSpan === undefined) {
    return false;
  }
  return comparePosition(entry.span.startLine, entry.span.startColumn, functionSpan.startLine, functionSpan.startColumn) < 0;
}

function matchByDeclaration(method: MethodDescriptor, functions: FunctionCoverageUnit[]): FnMapMatch {
  return uniqueMatchOutcome(functions.filter((entry) => matchesMethodDeclaration(entry, method)));
}

function normalizeMethodSpanForFnMap(bodySpan: SourceSpan): SourceSpan {
  if (bodySpan.endLine <= bodySpan.startLine) {
    return bodySpan;
  }

  return {
    startLine: bodySpan.startLine,
    startColumn: bodySpan.startColumn,
    endLine: bodySpan.endLine - 1,
    endColumn: MAX_COLUMN
  };
}

function matchesMethodDeclaration(entry: FunctionCoverageUnit, method: MethodDescriptor): boolean {
  const declarationLine = entry.declarationStart?.line ?? entry.span.startLine;
  return declarationLine === method.startLine && hasCompatibleName(entry, method.functionName);
}

/** Anonymous entries fit any method; merged variants that disagree on the name fit none. */
function hasCompatibleName(entry: FunctionCoverageUnit, functionName: string): boolean {
  if (entry.nameConflict) {
    return false;
  }
  return !entry.name || entry.name.startsWith("(") || entry.name === functionName;
}

function uniqueMatchOutcome(matches: FunctionCoverageUnit[]): FnMapMatch {
  if (matches.length > 1) {
    return null;
  }
  return matches[0];
}
