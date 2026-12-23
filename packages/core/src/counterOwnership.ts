import { comparePosition, spanContains, spanContainsPosition, spanStart, spanTouchesLines } from "./sourceSpans.js";
import type { LineRange, SourcePosition } from "./sourceSpans.js";
import type { SourceSpan } from "./types.js";

export interface OwnershipMethod {
  /** The method body from the TypeScript AST: the structural truth. */
  bodySpan: SourceSpan;
  /** The matched Istanbul function span, clamped to the body end; the body itself when no entry matched reliably. */
  effectiveSpan: SourceSpan;
  /** Parameter lists of function-like nodes inside the body; undefined when the structure is unknown. */
  parameterSpans: SourceSpan[] | undefined;
  /**
   * The matched whole-function span of a V8-based report when it starts inside the method's own declaration, before
   * the body. Its part before the body is the declaration header.
   */
  wholeFunctionSpan?: SourceSpan;
  /**
   * The declaration header of a function in a V8-based report whose call count could not be identified. A V8 range
   * starting there may be that call count, so it is contested; any other counter there is no evidence and is dropped.
   */
  unidentifiedHeader?: SourceSpan | undefined;
}

/** A statement counter, or a branch counter with the Istanbul branch type when the report gives one. */
export type CounterKind = "statement" | { branchKind: string | undefined };

export type CounterOwnership =
  | { kind: "owned"; owner: number }
  | { kind: "dropped" }
  | { kind: "contested"; candidates: number[] };

type StructuralOwner =
  | { kind: "method"; index: number }
  | { kind: "parameter" }
  | { kind: "outside" }
  | { kind: "unknown"; methods: number[] };

interface Region {
  span: SourceSpan;
  method: number | null;
}

const DROPPED: CounterOwnership = { kind: "dropped" };
const DEFAULT_ARGUMENT_BRANCH = "default-arg";
/** The branch type v8-to-istanbul gives every V8 range, including the range of a whole function. */
export const V8_RANGE_KIND = "branch";

/**
 * Decides who owns a precisely located counter from its start position. The AST decides the owner; the Istanbul
 * function spans must agree with it. Any disagreement makes the counter contested instead of guessing.
 */
export function preciseCounterOwnership(
  methods: OwnershipMethod[],
  span: SourceSpan,
  counter: CounterKind
): CounterOwnership {
  const branchKind = counter === "statement" ? undefined : counter.branchKind;
  const start = spanStart(span);
  const headerMethods = methodIndices(methods, (method) => isInDeclarationHeader(method, start));
  const entryOwner = declarationEntryOwner(methods, headerMethods, span);
  if (entryOwner !== null) {
    return { kind: "owned", owner: entryOwner };
  }
  const structural = structuralOwner(methods, start);
  if (structural.kind === "parameter") {
    return DROPPED;
  }
  const headerClaim = unidentifiedHeaderClaim(methods, span, branchKind, structural);
  if (headerClaim !== null) {
    return headerClaim;
  }
  if (isNestedHeaderStatement(methods, headerMethods, span, counter, structural)) {
    return DROPPED;
  }
  // A whole-function span covers its own declaration header, so it is no evidence about other counters there.
  const istanbulCandidates = methodIndices(
    methods,
    (method, index) => !headerMethods.includes(index) && spanContainsPosition(method.effectiveSpan, start)
  );
  return resolveAgreement(methods, structural, istanbulCandidates, branchKind);
}

/**
 * Attributes a counter known only by its lines when exactly one analyzed body can contain those lines and nothing
 * else on them could be confused with it.
 */
export function impreciseCounterOwnership(
  methods: OwnershipMethod[],
  lines: LineRange,
  branchKind: string | undefined,
  hasSameTypeCollision: boolean
): CounterOwnership {
  const touching = methodIndices(methods, (method) => spanTouchesLines(method.bodySpan, lines));
  if (touching.length === 0) {
    return DROPPED;
  }
  const owner = innermostByAst(methods, touching);
  const reliable = owner !== null && !hasSameTypeCollision && isReliableLineOwner(methods[owner]!, lines, branchKind);
  return reliable ? { kind: "owned", owner } : { kind: "contested", candidates: touching };
}

function isInDeclarationHeader(method: OwnershipMethod, start: SourcePosition): boolean {
  const header = declarationHeaderOf(method);
  return header !== undefined && spanContainsPosition(header, start);
}

function declarationHeaderOf(method: OwnershipMethod): SourceSpan | undefined {
  const span = method.wholeFunctionSpan;
  return span && { ...span, endLine: method.bodySpan.startLine, endColumn: method.bodySpan.startColumn };
}

/**
 * V8-based converters give a line the count of the last range that covers all of it, applying an enclosing function's
 * ranges before those of the functions defined in it. A wrapped header line of a function nested in an analyzed body
 * that ends within the nested function's range therefore carries that function's call count, even where a smaller range
 * of the enclosing function covers it too, as in a wrapped computed member name: its statement counter is no evidence
 * about the enclosing function and is dropped, as the header lines of a function that is not nested are. A line that
 * continues past the nested function's range carries the enclosing count and keeps the normal rules. So do ranges, as
 * the enclosing function evaluates a computed member name, and the counters of a function defined in the header, in a
 * default parameter say.
 */
function isNestedHeaderStatement(
  methods: OwnershipMethod[],
  headerMethods: number[],
  span: SourceSpan,
  counter: CounterKind,
  structural: Exclude<StructuralOwner, { kind: "parameter" }>
): boolean {
  if (counter !== "statement" || structural.kind !== "method") {
    return false;
  }
  const ownerBody = methods[structural.index]!.bodySpan;
  return headerMethods.some((index) => {
    const method = methods[index]!;
    return !spanContains(declarationHeaderOf(method)!, ownerBody) && endsWithin(span, method.wholeFunctionSpan!);
  });
}

function endsWithin(span: SourceSpan, range: SourceSpan): boolean {
  return comparePosition(span.endLine, span.endColumn, range.endLine, range.endColumn) <= 0;
}

/**
 * A counter that starts exactly where a whole-function span starts and lies within it is that function's own: the call
 * count that V8-based reports record as a branch over the whole function, or the line of its declaration.
 */
function declarationEntryOwner(methods: OwnershipMethod[], headerMethods: number[], span: SourceSpan): number | null {
  // Declaration headers nest, for example for a function defined in another function's default parameter.
  const owners = headerMethods.filter((index) => isEntryCounterOf(methods[index]!.wholeFunctionSpan!, span));
  return owners.length === 1 ? owners[0]! : null;
}

function isEntryCounterOf(wholeFunctionSpan: SourceSpan, span: SourceSpan): boolean {
  const startsTogether =
    comparePosition(span.startLine, span.startColumn, wholeFunctionSpan.startLine, wholeFunctionSpan.startColumn) === 0;
  return startsTogether && spanContains(wholeFunctionSpan, span);
}

/**
 * The call count of a function whose count could not be identified may start anywhere in its declaration header. Only
 * a V8 range that reaches the body can be that call count, so it is contested; other counters there, such as the line
 * counters of a wrapped header, are dropped. A decorator argument runs when the class is defined: its ranges and any
 * function defined in it are left to the normal rules.
 */
function unidentifiedHeaderClaim(
  methods: OwnershipMethod[],
  span: SourceSpan,
  branchKind: string | undefined,
  structural: Exclude<StructuralOwner, { kind: "parameter" }>
): CounterOwnership | null {
  const start = spanStart(span);
  const claimants = methodIndices(
    methods,
    (method) => isInUnidentifiedHeader(method, start) && !ownsNestedFunction(methods, method, structural)
  );
  if (claimants.length === 0) {
    return null;
  }
  if (branchKind !== V8_RANGE_KIND) {
    return DROPPED;
  }
  const callCountClaimants = claimants.filter((index) => reachesBody(span, methods[index]!.bodySpan));
  return callCountClaimants.length > 0
    ? { kind: "contested", candidates: [...callCountClaimants, ...structuralMethods(structural)] }
    : null;
}

function isInUnidentifiedHeader(method: OwnershipMethod, start: SourcePosition): boolean {
  return method.unidentifiedHeader !== undefined && spanContainsPosition(method.unidentifiedHeader, start);
}

/** True when the counter belongs to a function defined inside this method's header, in a decorator argument say. */
function ownsNestedFunction(
  methods: OwnershipMethod[],
  method: OwnershipMethod,
  structural: Exclude<StructuralOwner, { kind: "parameter" }>
): boolean {
  return structural.kind === "method" && spanContains(method.unidentifiedHeader!, methods[structural.index]!.bodySpan);
}

function reachesBody(span: SourceSpan, bodySpan: SourceSpan): boolean {
  return comparePosition(span.endLine, span.endColumn, bodySpan.startLine, bodySpan.startColumn) > 0;
}

function structuralMethods(structural: Exclude<StructuralOwner, { kind: "parameter" }>): number[] {
  if (structural.kind === "method") {
    return [structural.index];
  }
  return structural.kind === "unknown" ? structural.methods : [];
}

function structuralOwner(methods: OwnershipMethod[], start: SourcePosition): StructuralOwner {
  const regions = structuralRegions(methods).filter((region) => spanContainsPosition(region.span, start));
  if (regions.length === 0) {
    return { kind: "outside" };
  }
  const innermost = innermostRegion(regions);
  if (innermost === undefined) {
    return { kind: "unknown", methods: regions.flatMap((region) => (region.method === null ? [] : [region.method])) };
  }
  return innermost.method === null ? { kind: "parameter" } : { kind: "method", index: innermost.method };
}

function structuralRegions(methods: OwnershipMethod[]): Region[] {
  return methods.flatMap((method, index) => [
    { span: method.bodySpan, method: index },
    ...(method.parameterSpans ?? []).map((span) => ({ span, method: null }))
  ]);
}

function resolveAgreement(
  methods: OwnershipMethod[],
  structural: Exclude<StructuralOwner, { kind: "parameter" }>,
  istanbulCandidates: number[],
  branchKind: string | undefined
): CounterOwnership {
  if (structural.kind === "outside") {
    return istanbulCandidates.length === 0 ? DROPPED : { kind: "contested", candidates: istanbulCandidates };
  }
  if (structural.kind === "unknown") {
    return { kind: "contested", candidates: [...structural.methods, ...istanbulCandidates] };
  }
  const owner = structural.index;
  const agrees = innermostByAst(methods, istanbulCandidates) === owner;
  if (!agrees || isUnverifiableDefault(methods[owner]!, branchKind)) {
    return { kind: "contested", candidates: [owner, ...istanbulCandidates] };
  }
  return { kind: "owned", owner };
}

function isReliableLineOwner(method: OwnershipMethod, lines: LineRange, branchKind: string | undefined): boolean {
  return (
    method.bodySpan.startLine < lines.startLine &&
    lines.endLine < method.bodySpan.endLine &&
    !isUnverifiableDefault(method, branchKind) &&
    !(method.parameterSpans ?? []).some((span) => spanTouchesLines(span, lines))
  );
}

/** Without parameter spans, a default-value counter inside the body may belong to a nested function's parameters. */
function isUnverifiableDefault(method: OwnershipMethod, branchKind: string | undefined): boolean {
  return branchKind === DEFAULT_ARGUMENT_BRANCH && method.parameterSpans === undefined;
}

/** The candidate whose body lies inside every other candidate's body; null when there is none or no single chain. */
function innermostByAst(methods: OwnershipMethod[], candidates: number[]): number | null {
  const regions = candidates.map((index) => ({ span: methods[index]!.bodySpan, method: index }));
  return innermostRegion(regions)?.method ?? null;
}

function innermostRegion(regions: Region[]): Region | undefined {
  return regions.find((candidate) => regions.every((other) => spanContains(other.span, candidate.span)));
}

function methodIndices(
  methods: OwnershipMethod[],
  predicate: (method: OwnershipMethod, index: number) => boolean
): number[] {
  return methods.flatMap((method, index) => (predicate(method, index) ? [index] : []));
}
