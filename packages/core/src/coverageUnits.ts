import type { LineRange } from "./sourceSpans.js";
import type { SourceSpan } from "./types.js";

export interface StatementCoverageUnit {
  span: SourceSpan;
  hits: number;
}

export interface BranchCoverageUnit {
  span: SourceSpan;
  hits: number[];
  /** Istanbul branch type, for example `if` or `default-arg`, when the report provides one. */
  kind?: string;
}

export interface CoveragePosition {
  line: number;
  column: number;
}

export type FunctionSpanSource = "loc" | "decl" | "line";

export interface FunctionCoverageUnit {
  span: SourceSpan;
  name?: string;
  declarationStart?: CoveragePosition;
  spanSource?: FunctionSpanSource;
  /** Set when merged variants of one function disagree on its name; the name is then unusable for matching. */
  nameConflict?: true;
  /**
   * Set when `decl` and `loc` are the same precise span. V8-based converters such as v8-to-istanbul report a function
   * this way, from its first token to its end, instead of only its body.
   */
  wholeFunction?: true;
  /** The function's call count from `f`, when the report gives a finite one and merged variants agree on it. */
  hits?: number;
}

/**
 * A statement or branch counter whose location is too imprecise to identify its owner by position.
 * `lines` is null when the report gives no usable line range at all.
 */
export type UncertainCoverageCounter =
  | { type: "statement"; lines: LineRange | null; hits: number }
  | { type: "branch"; lines: LineRange | null; hits: number[]; kind?: string };

export interface FileCoverage {
  statements: StatementCoverageUnit[];
  branches: BranchCoverageUnit[];
  functions: FunctionCoverageUnit[];
  /** Counters kept apart from the precise ones: never deduplicated, merged or attributed by position. */
  uncertainCounters?: UncertainCoverageCounter[];
}
