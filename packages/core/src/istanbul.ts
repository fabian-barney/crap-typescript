import { readFile } from "node:fs/promises";
import path from "node:path";

import { isAbsolutePath, normalizePathForMatch } from "./utils.js";
import { MAX_COLUMN, comparePosition, spansEqual, stringifySpan } from "./sourceSpans.js";
import type { LineRange } from "./sourceSpans.js";
import type { SourceSpan } from "./types.js";
import type {
  BranchCoverageUnit,
  CoveragePosition,
  FileCoverage,
  FunctionCoverageUnit,
  FunctionSpanSource,
  StatementCoverageUnit,
  UncertainCoverageCounter
} from "./coverageUnits.js";

export { coverageForMethods } from "./coverageAttribution.js";
export type { MethodCoverage } from "./coverageNormalization.js";
export type { FileCoverage } from "./coverageUnits.js";

type JsonRecord = Record<string, unknown>;

type CounterLocation =
  | { precision: "precise"; span: SourceSpan }
  | { precision: "imprecise"; lines: LineRange }
  | { precision: "unlocatable" };

const UNLOCATABLE: CounterLocation = { precision: "unlocatable" };

interface ParsedCounters<T> {
  precise: T[];
  uncertain: UncertainCoverageCounter[];
}

export class CoverageReportParseError extends Error {
  readonly reportPath: string;

  constructor(reportPath: string, cause: unknown) {
    super(`Coverage report at ${reportPath} could not be parsed: ${errorMessage(cause)}`);
    this.name = "CoverageReportParseError";
    this.reportPath = reportPath;
  }
}

export async function parseCoverageReport(reportPath: string, sourceRoot: string): Promise<Map<string, FileCoverage>> {
  const raw = parseCoverageJson(reportPath, await readFile(reportPath, "utf8"));
  const report = isRecord(raw) ? raw : {};
  const records = new Map<string, FileCoverage>();

  for (const [entryKey, entryValue] of Object.entries(report)) {
    const parsedEntry = parseCoverageEntry(entryKey, entryValue, sourceRoot);
    if (!parsedEntry) {
      continue;
    }
    mergeCoverageEntry(records, parsedEntry);
  }

  return records;
}

function parseCoverageJson(reportPath: string, content: string): unknown {
  try {
    return JSON.parse(content) as unknown;
  } catch (error) {
    throw new CoverageReportParseError(reportPath, error);
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function parseStatements(statementMapValue: unknown, hitsValue: unknown): ParsedCounters<StatementCoverageUnit> {
  const parsed: ParsedCounters<StatementCoverageUnit> = { precise: [], uncertain: [] };
  if (!isRecord(statementMapValue) || !isRecord(hitsValue)) {
    return parsed;
  }

  for (const [key, locationValue] of Object.entries(statementMapValue)) {
    addStatementEntry(parsed, locationValue, hitsValue[key]);
  }

  return { precise: deduplicateStatements(parsed.precise), uncertain: parsed.uncertain };
}

function addStatementEntry(
  parsed: ParsedCounters<StatementCoverageUnit>,
  locationValue: unknown,
  hitsValue: unknown
): void {
  const hits = parseFiniteNumber(hitsValue);
  if (hits === null) {
    return;
  }
  const location = classifyLocation(locationValue);
  if (location.precision === "precise") {
    parsed.precise.push({ span: location.span, hits });
    return;
  }
  parsed.uncertain.push({ type: "statement", lines: locationLines(location), hits });
}

function parseBranches(branchMapValue: unknown, hitsValue: unknown): ParsedCounters<BranchCoverageUnit> {
  const parsed: ParsedCounters<BranchCoverageUnit> = { precise: [], uncertain: [] };
  if (!isRecord(branchMapValue) || !isRecord(hitsValue)) {
    return parsed;
  }

  for (const [key, branchValue] of Object.entries(branchMapValue)) {
    addBranchEntry(parsed, branchValue, hitsValue[key]);
  }

  return { precise: deduplicateBranches(parsed.precise), uncertain: parsed.uncertain };
}

function addBranchEntry(parsed: ParsedCounters<BranchCoverageUnit>, branchValue: unknown, hitsValue: unknown): void {
  if (!isRecord(branchValue)) {
    return;
  }
  const hits = parseHitArray(hitsValue);
  if (hits.length === 0) {
    return;
  }
  const kind = typeof branchValue.type === "string" ? { kind: branchValue.type } : {};
  const location = classifyBranchLocation(branchValue);
  if (location.precision === "precise") {
    parsed.precise.push({ span: location.span, hits, ...kind });
    return;
  }
  parsed.uncertain.push({ type: "branch", lines: locationLines(location), hits, ...kind });
}

function locationLines(location: CounterLocation): LineRange | null {
  return location.precision === "imprecise" ? location.lines : null;
}

function parseCoverageEntry(
  entryKey: string,
  entryValue: unknown,
  sourceRoot: string
): { normalizedPath: string; coverage: FileCoverage } | null {
  if (!isRecord(entryValue)) {
    return null;
  }

  const sourcePath = typeof entryValue.path === "string" ? entryValue.path : entryKey;
  if (!sourcePath) {
    return null;
  }

  const resolved = isAbsolutePath(sourcePath) ? sourcePath : path.resolve(sourceRoot, sourcePath);
  const statements = parseStatements(entryValue.statementMap, entryValue.s);
  const branches = parseBranches(entryValue.branchMap, entryValue.b);
  return {
    normalizedPath: normalizePathForMatch(resolved),
    coverage: {
      statements: statements.precise,
      branches: branches.precise,
      functions: parseFunctions(entryValue.fnMap, entryValue.f),
      uncertainCounters: [...statements.uncertain, ...branches.uncertain]
    }
  };
}

function mergeCoverageEntry(
  records: Map<string, FileCoverage>,
  entry: { normalizedPath: string; coverage: FileCoverage }
): void {
  const merged = records.get(entry.normalizedPath) ?? { statements: [], branches: [], functions: [] };
  records.set(entry.normalizedPath, {
    statements: deduplicateStatements([...merged.statements, ...entry.coverage.statements]),
    branches: deduplicateBranches([...merged.branches, ...entry.coverage.branches]),
    functions: deduplicateFunctions([...merged.functions, ...entry.coverage.functions]),
    // Uncertain counters cannot be told apart from each other, so they are never merged or deduplicated.
    uncertainCounters: [...(merged.uncertainCounters ?? []), ...(entry.coverage.uncertainCounters ?? [])]
  });
}

function parseFunctions(fnMapValue: unknown, hitsValue: unknown): FunctionCoverageUnit[] {
  if (!isRecord(fnMapValue)) {
    return [];
  }

  const hitsByKey = isRecord(hitsValue) ? hitsValue : {};
  const functions: FunctionCoverageUnit[] = [];
  for (const [key, entryValue] of Object.entries(fnMapValue)) {
    const entry = resolveFunctionEntry(entryValue, parseCallCount(hitsByKey[key]));
    if (entry) {
      functions.push(entry);
    }
  }

  return deduplicateFunctions(functions);
}

/**
 * Decides how precisely a counter can be located before any validation could discard it.
 * A counter needs a known start column to be precise; an unknown end column is allowed.
 */
function classifyLocation(value: unknown): CounterLocation {
  if (!isRecord(value)) {
    return UNLOCATABLE;
  }
  const lines = parseLineRange(value);
  if (lines === null) {
    return UNLOCATABLE;
  }
  const span = parseCounterSpan(value);
  return span ? { precision: "precise", span } : { precision: "imprecise", lines };
}

function classifyBranchLocation(branchValue: JsonRecord): CounterLocation {
  const locations = Array.isArray(branchValue.locations) ? (branchValue.locations as unknown[]) : [];
  const classified = [branchValue.loc, ...locations].map(classifyLocation);
  const precise = classified.find((location) => location.precision === "precise");
  if (precise) {
    return precise;
  }
  const imprecise = classified.find((location) => location.precision === "imprecise");
  if (imprecise) {
    return imprecise;
  }
  const line = parseLineNumber(branchValue.line);
  return line === null ? UNLOCATABLE : { precision: "imprecise", lines: { startLine: line, endLine: line } };
}

/** Without a usable end line the counter is known by its start line only; a reversed range is unusable. */
function parseLineRange(value: JsonRecord): LineRange | null {
  const startLine = positionLine(value.start);
  if (startLine === null) {
    return null;
  }
  const endLine = positionLine(value.end) ?? startLine;
  return startLine <= endLine ? { startLine, endLine } : null;
}

function positionLine(value: unknown): number | null {
  return isRecord(value) ? parseLineNumber(value.line) : null;
}

function parseCounterSpan(value: JsonRecord): SourceSpan | null {
  const start = parseKnownPosition(value.start);
  return start === null ? null : spanFrom(start, parsePosition(value.end));
}

function parseLineSpan(value: unknown): SourceSpan | null {
  const line = parseLineNumber(value);
  if (line === null) {
    return null;
  }

  return {
    startLine: line,
    startColumn: 0,
    endLine: line,
    endColumn: MAX_COLUMN
  };
}

function parseSpan(value: unknown): SourceSpan | null {
  if (!isRecord(value)) {
    return null;
  }
  const start = parsePosition(value.start);
  return start === null ? null : spanFrom(start, parsePosition(value.end));
}

function spanFrom(start: CoveragePosition, end: CoveragePosition | null): SourceSpan | null {
  if (end === null || comparePosition(start.line, start.column, end.line, end.column) > 0) {
    return null;
  }

  return {
    startLine: start.line,
    startColumn: start.column,
    endLine: end.line,
    endColumn: end.column
  };
}

function parsePosition(value: unknown): CoveragePosition | null {
  if (!isRecord(value)) {
    return null;
  }

  const line = parseLineNumber(value.line);
  if (line === null) {
    return null;
  }

  const column = value.column === null || value.column === undefined ? MAX_COLUMN : parseColumnNumber(value.column);
  if (column === null) {
    return null;
  }

  return { line, column };
}

function parseKnownPosition(value: unknown): CoveragePosition | null {
  if (!isRecord(value)) {
    return null;
  }
  const line = parseLineNumber(value.line);
  const column = parseColumnNumber(value.column);
  return line === null || column === null ? null : { line, column };
}

function parseHitArray(value: unknown): number[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value.map((entry) => parseFiniteNumber(entry)).filter((entry): entry is number => entry !== null);
}

function parseFiniteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function parseLineNumber(value: unknown): number | null {
  const parsed = parseInteger(value);
  return parsed !== null && parsed >= 1 ? parsed : null;
}

/**
 * V8-based converters report the line break just before a line as minus its length: -1 after LF, -2 after CRLF.
 * Nothing lies between that line break and column 0.
 */
const LINE_BREAK_BEFORE_LINE = new Set([-1, -2]);

function parseColumnNumber(value: unknown): number | null {
  const parsed = parseInteger(value);
  if (parsed !== null && LINE_BREAK_BEFORE_LINE.has(parsed)) {
    return 0;
  }
  return parsed !== null && parsed >= 0 ? parsed : null;
}

function parseInteger(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && Number.isInteger(value) ? value : null;
}

function deduplicateStatements(statements: StatementCoverageUnit[]): StatementCoverageUnit[] {
  const deduplicated = new Map<string, StatementCoverageUnit>();
  for (const statement of statements) {
    const key = stringifySpan(statement.span);
    const existing = deduplicated.get(key);
    if (!existing || statement.hits > existing.hits) {
      deduplicated.set(key, statement);
    }
  }
  return [...deduplicated.values()];
}

function deduplicateBranches(branches: BranchCoverageUnit[]): BranchCoverageUnit[] {
  const deduplicated = new Map<string, BranchCoverageUnit>();
  for (const branch of branches) {
    const key = stringifySpan(branch.span);
    const existing = deduplicated.get(key);
    if (!existing) {
      deduplicated.set(key, branch);
      continue;
    }
    deduplicated.set(key, {
      ...existing,
      span: branch.span,
      hits: mergeBranchHits(existing.hits, branch.hits)
    });
  }
  return [...deduplicated.values()];
}

function deduplicateFunctions(functions: FunctionCoverageUnit[]): FunctionCoverageUnit[] {
  const deduplicated = new Map<string, FunctionCoverageUnit[]>();
  for (const entry of functions) {
    const key = functionIdentityKey(entry);
    const grouped = deduplicated.get(key) ?? [];
    grouped.push(entry);
    deduplicated.set(key, grouped);
  }
  return [...deduplicated.values()].map(selectCanonicalFunctionEntry);
}

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function resolveFunctionEntry(entryValue: unknown, hits: number | null): FunctionCoverageUnit | null {
  if (!isRecord(entryValue)) {
    return null;
  }

  const resolved = resolveFunctionSpanWithSource(entryValue);
  if (!resolved) {
    return null;
  }
  return createFunctionCoverageUnit(entryValue, resolved, hits);
}

function createFunctionCoverageUnit(
  entryValue: JsonRecord,
  resolved: { span: SourceSpan; source: FunctionSpanSource },
  hits: number | null
): FunctionCoverageUnit {
  const declarationStart = resolveDeclarationStart(entryValue);
  const name = typeof entryValue.name === "string" ? entryValue.name : undefined;
  return {
    span: resolved.span,
    spanSource: resolved.source,
    ...(name ? { name } : {}),
    ...(declarationStart ? { declarationStart } : {}),
    ...(describesWholeFunction(entryValue, resolved) ? { wholeFunction: true as const } : {}),
    ...(hits === null ? {} : { hits })
  };
}

function parseCallCount(value: unknown): number | null {
  const hits = parseFiniteNumber(value);
  return hits !== null && hits >= 0 ? hits : null;
}

/** V8-based converters report the same precise span as `decl` and `loc`: the whole function, not only its body. */
function describesWholeFunction(entryValue: JsonRecord, resolved: { span: SourceSpan; source: FunctionSpanSource }): boolean {
  if (resolved.source !== "loc" || resolved.span.startColumn === MAX_COLUMN) {
    return false;
  }
  const decl = parseSpan(entryValue.decl);
  return decl !== null && spansEqual(decl, resolved.span);
}

function resolveFunctionSpanWithSource(
  entryValue: JsonRecord
): { span: SourceSpan; source: FunctionSpanSource } | null {
  const loc = parseSpan(entryValue.loc);
  if (loc) {
    return { span: loc, source: "loc" };
  }

  const decl = parseSpan(entryValue.decl);
  if (decl) {
    return { span: decl, source: "decl" };
  }

  const line = parseLineSpan(entryValue.line);
  if (line) {
    return { span: line, source: "line" };
  }

  return null;
}

function resolveDeclarationStart(entryValue: JsonRecord): CoveragePosition | undefined {
  if (!isRecord(entryValue.decl)) {
    return undefined;
  }

  return parsePosition(entryValue.decl.start) ?? undefined;
}

function functionIdentityKey(entry: FunctionCoverageUnit): string {
  const declaration = entry.declarationStart;
  // Vitest 5 renames merged variants (for example fn_2). A precise declaration
  // position identifies the source function independently of those generated names.
  if (declaration && declaration.column !== MAX_COLUMN) {
    return `decl:${declaration.line}:${declaration.column}`;
  }

  if (entry.name) {
    return `named-span:${entry.name}:${stringifySpan(entry.span)}`;
  }

  return `span:${stringifySpan(entry.span)}`;
}

function selectCanonicalFunctionEntry(entries: FunctionCoverageUnit[]): FunctionCoverageUnit {
  // A total order makes the choice independent of the order of the report entries.
  const canonical = [...entries].sort(compareFunctionSpecificity)[0]!;
  return withCanonicalName(withConsistentHits(withConsistentShape(canonical, entries), entries), entries);
}

/** A call count is kept only when every merged variant reports the same one. */
function withConsistentHits(canonical: FunctionCoverageUnit, group: FunctionCoverageUnit[]): FunctionCoverageUnit {
  if (group.every((entry) => entry.hits === canonical.hits)) {
    return canonical;
  }
  const copy = { ...canonical };
  delete copy.hits;
  return copy;
}

/** A whole-function span is trusted only when every merged variant reports that same span. */
function withConsistentShape(canonical: FunctionCoverageUnit, group: FunctionCoverageUnit[]): FunctionCoverageUnit {
  const consistent = group.every((entry) => entry.wholeFunction && spansEqual(entry.span, canonical.span));
  if (!canonical.wholeFunction || consistent) {
    return canonical;
  }
  return withoutWholeFunction(canonical);
}

function withoutWholeFunction(entry: FunctionCoverageUnit): FunctionCoverageUnit {
  const copy = { ...entry };
  delete copy.wholeFunction;
  return copy;
}

function withCanonicalName(canonical: FunctionCoverageUnit, group: FunctionCoverageUnit[]): FunctionCoverageUnit {
  const names = [...new Set(group.map((entry) => entry.name).filter(isNamedFunction))];
  if (names.length <= 1) {
    return canonical;
  }
  const base = names.find((candidate) => names.every((name) => name === candidate || isVariantName(name, candidate)));
  return base === undefined ? { ...canonical, nameConflict: true } : { ...canonical, name: base };
}

function isNamedFunction(name: string | undefined): name is string {
  return name !== undefined && !name.startsWith("(");
}

function isVariantName(name: string, base: string): boolean {
  return name.startsWith(`${base}_`) && /^\d+$/.test(name.slice(base.length + 1));
}

function compareFunctionSpecificity(left: FunctionCoverageUnit, right: FunctionCoverageUnit): number {
  return firstNonZeroComparison([
    functionSpanSourceRank(left.spanSource) - functionSpanSourceRank(right.spanSource),
    spanLineCount(left.span) - spanLineCount(right.span),
    comparePosition(right.span.startLine, right.span.startColumn, left.span.startLine, left.span.startColumn),
    comparePosition(left.span.endLine, left.span.endColumn, right.span.endLine, right.span.endColumn),
    compareText(left.name ?? "", right.name ?? ""),
    compareText(declarationKey(left), declarationKey(right))
  ]);
}

function declarationKey(entry: FunctionCoverageUnit): string {
  const declaration = entry.declarationStart;
  return declaration ? `${declaration.line}:${declaration.column}` : "";
}

function compareText(left: string, right: string): number {
  if (left === right) {
    return 0;
  }
  return left < right ? -1 : 1;
}

const FUNCTION_SPAN_SOURCE_RANK: Record<FunctionSpanSource, number> = {
  loc: 0,
  decl: 1,
  line: 2
};

function functionSpanSourceRank(source: FunctionSpanSource | undefined): number {
  return source ? FUNCTION_SPAN_SOURCE_RANK[source] : 3;
}

function spanLineCount(span: SourceSpan): number {
  return span.endLine - span.startLine;
}

function firstNonZeroComparison(comparisons: number[]): number {
  return comparisons.find((comparison) => comparison !== 0) ?? 0;
}

function mergeBranchHits(existingHits: number[], nextHits: number[]): number[] {
  const mergedHits = nextHits.map((hits, index) => Math.max(hits, existingHits[index] ?? 0));
  for (let index = mergedHits.length; index < existingHits.length; index += 1) {
    mergedHits.push(existingHits[index]!);
  }
  return mergedHits;
}
