import type { SourceSpan } from "./types.js";

/**
 * Source coordinates follow one contract everywhere: one-based lines, zero-based UTF-16 columns,
 * inclusive starts and exclusive ends. An unknown end column is represented by MAX_COLUMN.
 */
export const MAX_COLUMN = Number.MAX_SAFE_INTEGER;

export interface SourcePosition {
  line: number;
  column: number;
}

export interface LineRange {
  startLine: number;
  endLine: number;
}

export function comparePosition(leftLine: number, leftColumn: number, rightLine: number, rightColumn: number): number {
  if (leftLine !== rightLine) {
    return leftLine - rightLine;
  }
  return leftColumn - rightColumn;
}

export function spanStart(span: SourceSpan): SourcePosition {
  return { line: span.startLine, column: span.startColumn };
}

export function spansEqual(left: SourceSpan, right: SourceSpan): boolean {
  return (
    left.startLine === right.startLine &&
    left.startColumn === right.startColumn &&
    left.endLine === right.endLine &&
    left.endColumn === right.endColumn
  );
}

export function spanContains(container: SourceSpan, candidate: SourceSpan): boolean {
  return (
    comparePosition(container.startLine, container.startColumn, candidate.startLine, candidate.startColumn) <= 0 &&
    comparePosition(candidate.endLine, candidate.endColumn, container.endLine, container.endColumn) <= 0
  );
}

export function spanStrictlyContains(container: SourceSpan, candidate: SourceSpan): boolean {
  return spanContains(container, candidate) && !spansEqual(container, candidate);
}

export function spanContainsPosition(span: SourceSpan, position: SourcePosition): boolean {
  return (
    comparePosition(span.startLine, span.startColumn, position.line, position.column) <= 0 &&
    comparePosition(position.line, position.column, span.endLine, span.endColumn) < 0
  );
}

export function spansOverlap(left: SourceSpan, right: SourceSpan): boolean {
  return (
    comparePosition(left.startLine, left.startColumn, right.endLine, right.endColumn) < 0 &&
    comparePosition(right.startLine, right.startColumn, left.endLine, left.endColumn) < 0
  );
}

export function spansShareBoundaryLines(left: SourceSpan, right: SourceSpan): boolean {
  return left.startLine === right.startLine && left.endLine === right.endLine;
}

export function spanTouchesLines(span: SourceSpan, lines: LineRange): boolean {
  return span.startLine <= lines.endLine && lines.startLine <= span.endLine;
}

export function lineRangesOverlap(left: LineRange, right: LineRange): boolean {
  return left.startLine <= right.endLine && right.startLine <= left.endLine;
}

export function lineRangeContainsLine(lines: LineRange, line: number): boolean {
  return lines.startLine <= line && line <= lines.endLine;
}

export function wholeLineSpan(lines: LineRange): SourceSpan {
  return { startLine: lines.startLine, startColumn: 0, endLine: lines.endLine, endColumn: MAX_COLUMN };
}

export function stringifySpan(span: SourceSpan): string {
  return [span.startLine, span.startColumn, span.endLine, span.endColumn].join(":");
}
