import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { analyzeProject } from "../src/analyzeProject";
import type { FileCoverage, FunctionCoverageUnit } from "../src/coverageUnits";
import { calculateCrapScore } from "../src/crapScore";
import { coverageForMethods, parseCoverageReport } from "../src/istanbul";
import { parseFileMethods } from "../src/parser";
import { MAX_COLUMN } from "../src/sourceSpans";
import type { MethodDescriptor, SourceSpan } from "../src/types";
import { createTempDir, disposeTempDir, writeProjectFiles } from "./testUtils";

const MAX = Number.MAX_SAFE_INTEGER;
const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map(disposeTempDir));
});

// One line, like #250 layout A: the property arrow's body holds an anonymous callback.
const LAYOUT = "export const wire = { onSave: (id: number) => run(() => use(id)) };";
const BODY_START = LAYOUT.indexOf("run(");
const BODY_END = LAYOUT.indexOf(") }") + 1;
const INNER_START = LAYOUT.indexOf("use(id)");
const INNER_END = INNER_START + "use(id)".length;

function oneLine(startColumn: number, endColumn: number): SourceSpan {
  return { startLine: 1, startColumn, endLine: 1, endColumn };
}

function layoutCoverage(
  options: {
    anchored?: Partial<FunctionCoverageUnit>;
    extraFunctions?: FunctionCoverageUnit[];
    extraStatements?: FileCoverage["statements"];
    uncertainCounters?: FileCoverage["uncertainCounters"];
  } = {}
): FileCoverage {
  return {
    functions: [
      { span: oneLine(BODY_START, BODY_END + 1), spanSource: "loc", ...options.anchored },
      { span: oneLine(INNER_START, INNER_END), spanSource: "loc" },
      ...(options.extraFunctions ?? [])
    ],
    statements: [
      { span: oneLine(BODY_START, BODY_END + 1), hits: 1 },
      { span: oneLine(INNER_START, INNER_END), hits: 0 },
      ...(options.extraStatements ?? [])
    ],
    branches: [],
    ...(options.uncertainCounters ? { uncertainCounters: options.uncertainCounters } : {})
  };
}

async function parseSource(source: string, fileName = "sample.ts"): Promise<MethodDescriptor[]> {
  const projectRoot = await createTempDir("crap-attribution-");
  tempDirs.push(projectRoot);
  await writeProjectFiles(projectRoot, { [`src/${fileName}`]: source });
  return parseFileMethods(path.join(projectRoot, "src", fileName));
}

/** Line counters as v8-to-istanbul writes them: one per line, from column 0 to the end of the line. */
function v8LineStatements(source: string, hits: number[]): FileCoverage["statements"] {
  return hits.map((lineHits, index) => ({
    span: { startLine: index + 1, startColumn: 0, endLine: index + 1, endColumn: source.split("\n")[index]!.length },
    hits: lineHits
  }));
}

function reasons(methods: MethodDescriptor[], fileCoverage: FileCoverage): Array<number | string | null> {
  return coverageForMethods(methods, fileCoverage).map((coverage) => coverage.coverage.unknownReason ?? coverage.coverage.percent);
}

describe("start-anchored fnMap matching", () => {
  it("matches the entry that starts at the body start when its end drifts past the body", async () => {
    const methods = await parseSource(`${LAYOUT}\n`);

    expect(methods.map((method) => method.displayName)).toEqual(["wire.onSave"]);
    expect(reasons(methods, layoutCoverage())).toEqual([50]);
  });

  it.each([
    ["the anchored entry comes from a declaration", { anchored: { spanSource: "decl" as const } }],
    ["the anchored entry comes from a line number", { anchored: { spanSource: "line" as const } }],
    ["no entry starts at the body start", { anchored: { span: oneLine(BODY_START + 1, BODY_END + 1) } }],
    [
      "two entries start at the body start",
      { extraFunctions: [{ span: oneLine(BODY_START, BODY_END + 2), spanSource: "loc" as const }] }
    ],
    [
      "another candidate is not nested inside the body",
      { extraFunctions: [{ span: oneLine(0, MAX), spanSource: "loc" as const }] }
    ],
    ["a counter starts in the extended end", { extraStatements: [{ span: oneLine(BODY_END, BODY_END + 1), hits: 1 }] }],
    [
      "a counter without columns sits on the extended line",
      { uncertainCounters: [{ type: "statement" as const, lines: { startLine: 1, endLine: 1 }, hits: 1 }] }
    ]
  ])("keeps the fnMap conflict when %s", async (_label, options) => {
    const methods = await parseSource(`${LAYOUT}\n`);

    expect(reasons(methods, layoutCoverage(options))).toEqual(["fnmap_conflict"]);
  });

  it("does not use a declaration whose merged variants disagree on the name", async () => {
    const methods = await parseSource(`export function alpha(flag: boolean): number {
  return flag ? 1 : 0;
}
`);
    const fileCoverage = (nameConflict: boolean): FileCoverage => ({
      functions: [
        {
          span: { startLine: 1, startColumn: 16, endLine: 1, endColumn: 21 },
          spanSource: "decl",
          name: "alpha",
          declarationStart: { line: 1, column: 16 },
          ...(nameConflict ? { nameConflict: true as const } : {})
        }
      ],
      statements: [{ span: { startLine: 2, startColumn: 2, endLine: 2, endColumn: 22 }, hits: 1 }],
      branches: []
    });

    expect(reasons(methods, fileCoverage(false))).toEqual(["counter_conflict"]);
    expect(reasons(methods, fileCoverage(true))).toEqual([100]);
  });
});

describe("counter ownership", () => {
  it("keeps the body of an analyzed function inside a parameter default and drops the default itself", async () => {
    const source = `export function outer(values: number[]): number {
  const total = (items = { pick: (value: number) => value * 2 }) => items.pick(values.length);
  return total();
}
`;
    const methods = await parseSource(source);
    const line = source.split("\n")[1]!;
    const at = (text: string): number => line.indexOf(text);

    expect(methods.map((method) => method.displayName)).toEqual(["outer", "total", "pick"]);
    expect(
      coverageForMethods(methods, {
        functions: [],
        statements: [
          { span: { startLine: 2, startColumn: at("(items"), endLine: 2, endColumn: line.length - 1 }, hits: 1 },
          { span: { startLine: 2, startColumn: at("value * 2"), endLine: 2, endColumn: at(" })") }, hits: 0 },
          { span: { startLine: 2, startColumn: at("items.pick"), endLine: 2, endColumn: line.length - 1 }, hits: 1 },
          { span: { startLine: 3, startColumn: 2, endLine: 3, endColumn: 17 }, hits: 1 }
        ],
        branches: [
          {
            span: { startLine: 2, startColumn: at("items ="), endLine: 2, endColumn: at(") =>") },
            hits: [1],
            kind: "default-arg"
          }
        ]
      }).map((coverage) => [coverage.statementCoverage.percent, coverage.branchCoverage.status])
    ).toEqual([
      [100, "structural_na"],
      [100, "structural_na"],
      [0, "structural_na"]
    ]);
  });

  it("excludes decision points in parameter initializers from the declaring and the enclosing function", async () => {
    const source = `export function outer(count = LIMIT ?? 5): number {
  const inner = (size = count ? 1 : 2): number => size;
  return inner();
}
`;
    const methods = await parseSource(source);
    const at = (line: number, text: string): SourceSpan => {
      const startColumn = source.split("\n")[line - 1]!.indexOf(text);
      return { startLine: line, startColumn, endLine: line, endColumn: startColumn + text.length };
    };

    const coverage = coverageForMethods(methods, {
      functions: [],
      statements: [
        { span: at(2, "(size = count ? 1 : 2): number => size"), hits: 1 },
        { span: at(2, "size;"), hits: 1 },
        { span: at(3, "return inner();"), hits: 1 }
      ],
      branches: [
        { span: at(1, "count = LIMIT ?? 5"), hits: [1], kind: "default-arg" },
        { span: at(1, "LIMIT ?? 5"), hits: [1, 0], kind: "binary-expr" },
        { span: at(2, "size = count ? 1 : 2"), hits: [1], kind: "default-arg" },
        { span: at(2, "count ? 1 : 2"), hits: [1, 0], kind: "cond-expr" }
      ]
    });

    expect(
      methods.map((method, index) => [
        method.displayName,
        coverage[index]!.statementCoverage.percent,
        coverage[index]!.branchCoverage.status
      ])
    ).toEqual([
      ["outer", 100, "structural_na"],
      ["inner", 100, "structural_na"]
    ]);
  });

  it("contests a counter the AST places outside every body but a drifted fnMap span claims", async () => {
    const source = `export function scaled(value: number, factor = 2): number {
  return value * factor;
}
`;
    const methods = await parseSource(source);

    expect(
      reasons(methods, {
        functions: [{ span: { startLine: 1, startColumn: 0, endLine: 3, endColumn: 1 }, spanSource: "loc" }],
        statements: [{ span: { startLine: 2, startColumn: 2, endLine: 2, endColumn: 24 }, hits: 1 }],
        branches: [
          {
            span: { startLine: 1, startColumn: source.indexOf("factor"), endLine: 1, endColumn: source.indexOf("):") },
            hits: [0],
            kind: "default-arg"
          }
        ]
      })
    ).toEqual(["counter_conflict"]);
  });

  it("contests counters when analyzed bodies overlap without nesting", () => {
    const descriptor = (name: string, bodySpan: SourceSpan): MethodDescriptor => ({
      functionName: name,
      containerName: null,
      displayName: name,
      startLine: bodySpan.startLine,
      endLine: bodySpan.endLine,
      complexity: 1,
      bodySpan,
      nestedParameterSpans: [],
      expectsStatementCoverage: true,
      expectsBranchCoverage: false
    });
    const methods = [
      descriptor("first", { startLine: 1, startColumn: 0, endLine: 3, endColumn: 1 }),
      descriptor("second", { startLine: 2, startColumn: 0, endLine: 4, endColumn: 1 })
    ];

    expect(
      reasons(methods, {
        functions: [],
        statements: [{ span: { startLine: 2, startColumn: 4, endLine: 2, endColumn: 10 }, hits: 1 }],
        branches: []
      })
    ).toEqual(["counter_conflict", "counter_conflict"]);
  });

  it("contests default values inside the body when the descriptor carries no parameter spans", async () => {
    const source = `export function collect(values: number[]): number[] {
  return values.map((value, offset = 1) => value + offset);
}
`;
    const [parsed] = await parseSource(source);
    const { nestedParameterSpans, ...withoutParameterSpans } = parsed!;
    const defaultArgument: FileCoverage["branches"][number] = {
      span: { startLine: 2, startColumn: source.split("\n")[1]!.indexOf("offset = 1"), endLine: 2, endColumn: 40 },
      hits: [0],
      kind: "default-arg"
    };
    const fileCoverage: FileCoverage = {
      functions: [],
      statements: [{ span: { startLine: 2, startColumn: 2, endLine: 2, endColumn: 60 }, hits: 1 }],
      branches: [defaultArgument]
    };

    expect(nestedParameterSpans).toHaveLength(1);
    expect(reasons([parsed!], fileCoverage)).toEqual([100]);
    expect(reasons([withoutParameterSpans], fileCoverage)).toEqual(["counter_conflict"]);
  });
});

describe("invocation counts", () => {
  // The counters are those Jest's Istanbul provider reports for each execution on its own.
  it.each([
    { execution: "f(1) once", calls: 1, defaultHits: 0 },
    { execution: "f() once", calls: 1, defaultHits: 1 },
    { execution: "f(1) 100 times", calls: 100, defaultHits: 0 }
  ])("have no influence on the score of a function run as $execution", async ({ calls, defaultHits }) => {
    const [method] = await parseSource(`export function f(a = 1): number {
  return a > 0 ? 1 : 0;
}
`);

    const [coverage] = coverageForMethods([method!], {
      functions: [
        { span: { startLine: 1, startColumn: 23, endLine: 3, endColumn: 1 }, name: "f", spanSource: "loc", hits: calls }
      ],
      statements: [
        { span: { startLine: 1, startColumn: 0, endLine: 1, endColumn: 16 }, hits: 1 },
        { span: { startLine: 2, startColumn: 2, endLine: 2, endColumn: 23 }, hits: calls }
      ],
      branches: [
        { span: { startLine: 1, startColumn: 18, endLine: 1, endColumn: 23 }, hits: [defaultHits], kind: "default-arg" },
        { span: { startLine: 2, startColumn: 9, endLine: 2, endColumn: 22 }, hits: [calls, 0], kind: "cond-expr" }
      ]
    });

    expect({
      complexity: method!.complexity,
      statements: coverage!.statementCoverage.percent,
      branches: coverage!.branchCoverage.percent,
      crapScore: calculateCrapScore(method!.complexity, coverage!.coverage.percent)
    }).toEqual({ complexity: 2, statements: 100, branches: 50, crapScore: 2.5 });
  });
});

describe("counters without precise columns", () => {
  const source = `export function count(values: number[]): number {
  const size = values.length;
  return size;
}

count([]);
`;

  it("attributes a counter by line when one body strictly spans the line and nothing else starts there", async () => {
    const methods = await parseSource(source);

    expect(
      reasons(methods, {
        functions: [],
        statements: [{ span: { startLine: 3, startColumn: 2, endLine: 3, endColumn: 14 }, hits: 0 }],
        branches: [],
        uncertainCounters: [{ type: "statement", lines: { startLine: 2, endLine: 2 }, hits: 1 }]
      })
    ).toEqual([50]);
  });

  it("contests a counter known only by line when a nested parameter list shares the line", async () => {
    const methods = await parseSource(`export function count(values: number[]): number {
  const size = values.map((value, index = 0) => value + index).length;
  return size;
}
`);

    expect(
      reasons(methods, {
        functions: [],
        statements: [{ span: { startLine: 3, startColumn: 2, endLine: 3, endColumn: 14 }, hits: 1 }],
        branches: [],
        uncertainCounters: [{ type: "statement", lines: { startLine: 2, endLine: 2 }, hits: 1 }]
      })
    ).toEqual(["counter_conflict"]);
  });

  it("attributes a statement known only by line when the descriptor carries no parameter spans", async () => {
    const [parsed] = await parseSource(source);
    const { nestedParameterSpans: _ignored, ...withoutParameterSpans } = parsed!;

    expect(
      reasons([withoutParameterSpans], {
        functions: [],
        statements: [{ span: { startLine: 3, startColumn: 2, endLine: 3, endColumn: 14 }, hits: 0 }],
        branches: [],
        uncertainCounters: [{ type: "statement", lines: { startLine: 2, endLine: 2 }, hits: 1 }]
      })
    ).toEqual([50]);
  });

  it("drops a counter on a line that no analyzed body touches", async () => {
    const methods = await parseSource(source);

    expect(
      reasons(methods, {
        functions: [],
        statements: [{ span: { startLine: 3, startColumn: 2, endLine: 3, endColumn: 14 }, hits: 1 }],
        branches: [],
        uncertainCounters: [{ type: "statement", lines: { startLine: 6, endLine: 6 }, hits: 0 }]
      })
    ).toEqual([100]);
  });

  it("contests a default value known only by line when the descriptor carries no parameter spans", async () => {
    const [parsed] = await parseSource(source);
    const { nestedParameterSpans: _ignored, ...withoutParameterSpans } = parsed!;

    expect(
      reasons([withoutParameterSpans], {
        functions: [],
        statements: [{ span: { startLine: 3, startColumn: 2, endLine: 3, endColumn: 14 }, hits: 1 }],
        branches: [],
        uncertainCounters: [{ type: "branch", lines: { startLine: 2, endLine: 2 }, hits: [0], kind: "default-arg" }]
      })
    ).toEqual(["counter_conflict"]);
  });

  it("makes every function in the file N/A with one warning when a counter has no usable location", async () => {
    const projectRoot = await createTempDir("crap-attribution-");
    tempDirs.push(projectRoot);
    await writeProjectFiles(projectRoot, {
      "package.json": '{"name":"fixture","private":true}',
      "src/sample.ts": `${source}export function other(): number {\n  return 1;\n}\n`,
      "coverage/coverage-final.json": JSON.stringify({
        "src/sample.ts": {
          path: "src/sample.ts",
          statementMap: {
            "0": { start: { line: 2, column: 2 }, end: { line: 2, column: 29 } },
            "1": { start: { line: 3, column: 2 }, end: { line: 3, column: 14 } },
            "2": { start: { line: 8, column: 2 }, end: { line: 8, column: 11 } },
            "3": { start: { line: 0, column: 0 }, end: { line: 0, column: 4 } }
          },
          s: { "0": 1, "1": 1, "2": 1, "3": 1 },
          fnMap: {},
          f: {},
          branchMap: {},
          b: {}
        }
      })
    });

    const result = await analyzeProject({ projectRoot, coverageMode: "existing-only" });

    expect(result.warnings).toEqual([
      "Warning: Coverage report for src/sample.ts contains counters without a usable source location. Coverage for every function in this file will be N/A."
    ]);
    expect(result.metrics.map((metric) => [metric.displayName, metric.coverage.unknownReason])).toEqual([
      ["count", "counter_conflict"],
      ["other", "counter_conflict"]
    ]);
  });
});

describe("coverage report parsing", () => {
  async function parseReport(entries: Record<string, unknown>): Promise<FileCoverage[]> {
    const projectRoot = await createTempDir("crap-attribution-");
    tempDirs.push(projectRoot);
    await writeProjectFiles(projectRoot, { "coverage/coverage-final.json": JSON.stringify(entries) });
    const report = await parseCoverageReport(path.join(projectRoot, "coverage", "coverage-final.json"), projectRoot);
    return [...report.values()];
  }

  it("marks fnMap entries whose decl equals loc as whole-function spans", async () => {
    const [fileCoverage] = await parseReport({
      "src/sample.ts": {
        path: "src/sample.ts",
        statementMap: {},
        s: {},
        branchMap: {},
        b: {},
        fnMap: {
          "0": { name: "whole", decl: { start: { line: 1, column: 0 }, end: { line: 6, column: 1 } }, loc: { start: { line: 1, column: 0 }, end: { line: 6, column: 1 } } },
          "1": { name: "body", decl: { start: { line: 8, column: 9 }, end: { line: 8, column: 13 } }, loc: { start: { line: 8, column: 20 }, end: { line: 10, column: 1 } } },
          "2": { name: "unknownStart", decl: { start: { line: 12, column: null }, end: { line: 14, column: 1 } }, loc: { start: { line: 12, column: null }, end: { line: 14, column: 1 } } }
        },
        f: {}
      }
    });

    expect(fileCoverage!.functions.map((entry) => [entry.name, entry.wholeFunction])).toEqual([
      ["whole", true],
      ["body", undefined],
      ["unknownStart", undefined]
    ]);
  });

  it("trusts a whole-function span only when every merged variant reports it", async () => {
    const whole = { start: { line: 1, column: 0 }, end: { line: 6, column: 1 } };
    const entry = (loc: unknown) => ({
      path: "src/sample.ts",
      statementMap: {},
      s: {},
      branchMap: {},
      b: {},
      fnMap: { "0": { name: "fn", decl: whole, loc } },
      f: {}
    });
    const consistent = await parseReport({ "src/sample.ts": entry(whole), "./src/sample.ts": entry(whole) });
    const mixed = await parseReport({
      "src/sample.ts": entry(whole),
      "./src/sample.ts": entry({ start: { line: 1, column: 40 }, end: { line: 6, column: 1 } })
    });

    expect(consistent[0]!.functions.map((fn) => fn.wholeFunction)).toEqual([true]);
    expect(mixed[0]!.functions.map((fn) => fn.wholeFunction)).toEqual([undefined]);
  });

  it("reads a function's call count and keeps it only when merged variants agree on it", async () => {
    const whole = { start: { line: 1, column: 0 }, end: { line: 6, column: 1 } };
    const entry = (hits: unknown) => ({
      path: "src/sample.ts",
      statementMap: {},
      s: {},
      branchMap: {},
      b: {},
      fnMap: { "0": { name: "fn", decl: whole, loc: whole } },
      f: { "0": hits }
    });
    const agreeing = await parseReport({ "src/sample.ts": entry(0), "./src/sample.ts": entry(0) });
    const disagreeing = await parseReport({ "src/sample.ts": entry(0), "./src/sample.ts": entry(3) });
    const invalid = await parseReport({ "src/sample.ts": entry(-1) });

    expect(agreeing[0]!.functions.map((fn) => fn.hits)).toEqual([0]);
    expect(disagreeing[0]!.functions.map((fn) => fn.hits)).toEqual([undefined]);
    expect(invalid[0]!.functions.map((fn) => fn.hits)).toEqual([undefined]);
  });

  it("reads columns -1 and -2, the LF or CRLF line break before a line, as the start of that line", async () => {
    const [fileCoverage] = await parseReport({
      "src/sample.ts": {
        path: "src/sample.ts",
        statementMap: {
          "0": { start: { line: 2, column: 2 }, end: { line: 3, column: -1 } },
          "1": { start: { line: 7, column: -2 }, end: { line: 7, column: 9 } }
        },
        s: { "0": 1, "1": 0 },
        branchMap: {
          "0": {
            type: "branch",
            loc: { start: { line: 5, column: -1 }, end: { line: 6, column: 1 } },
            locations: [{ start: { line: 5, column: -1 }, end: { line: 6, column: 1 } }]
          }
        },
        b: { "0": [0] },
        fnMap: {}
      }
    });

    expect(fileCoverage!.statements).toEqual([
      { span: { startLine: 2, startColumn: 2, endLine: 3, endColumn: 0 }, hits: 1 },
      { span: { startLine: 7, startColumn: 0, endLine: 7, endColumn: 9 }, hits: 0 }
    ]);
    expect(fileCoverage!.branches).toEqual([
      { span: { startLine: 5, startColumn: 0, endLine: 6, endColumn: 1 }, hits: [0], kind: "branch" }
    ]);
  });

  it("locates a counter without a usable end line by its start line", async () => {
    const report = {
      "src/sample.ts": {
        path: "src/sample.ts",
        statementMap: {
          "0": { start: { line: 2, column: 2 }, end: { line: 2, column: 11 } },
          "1": { start: { line: 6, column: 2 }, end: {} },
          "2": { start: { line: 6, column: 2 }, end: { line: 0, column: 4 } },
          "3": { start: { line: 6, column: 2 }, end: { line: 5, column: 4 } }
        },
        s: { "0": 1, "1": 1, "2": 1, "3": 1 },
        branchMap: {},
        b: {},
        fnMap: {}
      }
    };
    const [fileCoverage] = await parseReport(report);

    expect(fileCoverage!.uncertainCounters).toEqual([
      { type: "statement", lines: { startLine: 6, endLine: 6 }, hits: 1 },
      { type: "statement", lines: { startLine: 6, endLine: 6 }, hits: 1 },
      { type: "statement", lines: null, hits: 1 }
    ]);
  });

  it("attributes a statement without an end line by its start line instead of voiding the file", async () => {
    const methods = await parseSource(`export function first(): number {
  return 1;
}

export function second(): number {
  return 2;
}
`);
    const [fileCoverage] = await parseReport({
      "src/sample.ts": {
        path: "src/sample.ts",
        statementMap: {
          "0": { start: { line: 2, column: 2 }, end: { line: 2, column: 11 } },
          "1": { start: { line: 6, column: 2 }, end: {} }
        },
        s: { "0": 1, "1": 0 },
        branchMap: {},
        b: {},
        fnMap: {}
      }
    });

    expect(reasons(methods, fileCoverage!)).toEqual([100, 0]);
  });

  it("classifies counter precision before validating spans and keeps the branch type", async () => {
    const [fileCoverage] = await parseReport({
      "src/sample.ts": {
        path: "src/sample.ts",
        statementMap: {
          "0": { start: { line: 2, column: null }, end: { line: 2, column: 9 } },
          "1": { start: { line: 3, column: 2 }, end: { line: 3, column: null } }
        },
        s: { "0": 1, "1": 0 },
        branchMap: {
          "0": {
            type: "if",
            loc: { start: { line: 4, column: null }, end: { line: 6, column: 3 } },
            locations: [{ start: { line: 4, column: 2 }, end: { line: 6, column: 3 } }, {}]
          },
          "1": { type: "cond-expr", line: 7, loc: {}, locations: [{}, {}] },
          "2": { type: "default-arg", loc: { start: { line: 8, column: null }, end: { line: 8, column: 5 } }, locations: [] }
        },
        b: { "0": [1, 0], "1": [0, 1], "2": [1] },
        fnMap: {}
      }
    });

    expect(fileCoverage!.statements).toEqual([
      { span: { startLine: 3, startColumn: 2, endLine: 3, endColumn: MAX }, hits: 0 }
    ]);
    expect(fileCoverage!.branches).toEqual([
      { span: { startLine: 4, startColumn: 2, endLine: 6, endColumn: 3 }, hits: [1, 0], kind: "if" }
    ]);
    expect(fileCoverage!.uncertainCounters).toEqual([
      { type: "statement", lines: { startLine: 2, endLine: 2 }, hits: 1 },
      { type: "branch", lines: { startLine: 7, endLine: 7 }, hits: [0, 1], kind: "cond-expr" },
      { type: "branch", lines: { startLine: 8, endLine: 8 }, hits: [1], kind: "default-arg" }
    ]);
  });

  it("falls back from malformed fnMap locations to the declaration and then to the line", async () => {
    const [fileCoverage] = await parseReport({
      "src/sample.ts": {
        path: "src/sample.ts",
        statementMap: {},
        s: {},
        branchMap: {},
        b: {},
        fnMap: {
          "0": {
            name: "missingEnd",
            loc: { start: { line: 2, column: 0 } },
            decl: { start: { line: 1, column: 0 }, end: { line: 1, column: 10 } }
          },
          "1": {
            name: "invalidLine",
            loc: { start: { line: 0, column: 0 }, end: { line: 6, column: 1 } },
            line: 5
          }
        }
      }
    });

    expect(fileCoverage!.functions).toEqual([
      {
        name: "missingEnd",
        declarationStart: { line: 1, column: 0 },
        span: { startLine: 1, startColumn: 0, endLine: 1, endColumn: 10 },
        spanSource: "decl"
      },
      { name: "invalidLine", span: { startLine: 5, startColumn: 0, endLine: 5, endColumn: MAX }, spanSource: "line" }
    ]);
  });

  it("keeps uncertain counters of report entries for the same file apart", async () => {
    const entry = (hits: number[]) => ({
      path: "src/sample.ts",
      statementMap: {},
      s: {},
      fnMap: {},
      branchMap: { "0": { type: "if", line: 2, loc: {}, locations: [{}, {}] } },
      b: { "0": hits }
    });

    const [fileCoverage] = await parseReport({ first: entry([1, 0]), second: entry([0, 1]) });

    expect(fileCoverage!.uncertainCounters).toEqual([
      { type: "branch", lines: { startLine: 2, endLine: 2 }, hits: [1, 0], kind: "if" },
      { type: "branch", lines: { startLine: 2, endLine: 2 }, hits: [0, 1], kind: "if" }
    ]);
  });

  it("selects the same canonical fnMap entry whatever the order of the report", async () => {
    const build = {
      name: "build",
      decl: { start: { line: 1, column: 16 }, end: { line: 1, column: 21 } },
      loc: { start: { line: 1, column: 40 }, end: { line: 3, column: 1 } }
    };
    const variant = { ...build, name: "build_2" };
    const shorter = { ...build, name: "build_3", loc: { start: { line: 1, column: 40 }, end: { line: 2, column: 9 } } };
    const parseFunctions = async (fnMap: unknown[]) =>
      (await parseReport({ "src/sample.ts": { path: "src/sample.ts", statementMap: {}, s: {}, branchMap: {}, b: {}, fnMap: { ...fnMap } } }))[0]!
        .functions;

    const expected = [
      {
        name: "build",
        declarationStart: { line: 1, column: 16 },
        span: { startLine: 1, startColumn: 40, endLine: 2, endColumn: 9 },
        spanSource: "loc"
      }
    ];
    expect(await parseFunctions([build, variant, shorter])).toEqual(expected);
    expect(await parseFunctions([shorter, variant, build])).toEqual(expected);
    expect(await parseFunctions([variant, build])).toEqual(await parseFunctions([build, variant]));
    expect((await parseFunctions([variant, build]))[0]!.name).toBe("build");
  });

  it("marks merged fnMap variants with unrelated names as a name conflict", async () => {
    const entry = (name: string) => ({
      name,
      decl: { start: { line: 1, column: 16 }, end: { line: 1, column: 21 } },
      loc: { start: { line: 1, column: 40 }, end: { line: 3, column: 1 } }
    });

    const [fileCoverage] = await parseReport({
      "src/sample.ts": { path: "src/sample.ts", statementMap: {}, s: {}, branchMap: {}, b: {}, fnMap: { "0": entry("alpha"), "1": entry("beta") } }
    });

    expect(fileCoverage!.functions).toEqual([{ ...{ name: "alpha" }, declarationStart: { line: 1, column: 16 }, span: { startLine: 1, startColumn: 40, endLine: 3, endColumn: 1 }, spanSource: "loc", nameConflict: true }]);
  });

  it("attributes identically when every map of the report is reversed", async () => {
    const source = `export function outer(items: string[]): number {
  const inner = (item: string): number => {
    const match = (other: string): boolean => other === item;
    return items.filter(match).length > 0 ? 1 : 0;
  };
  return items.map(inner).length;
}
`;
    const methods = await parseSource(source);
    const report = {
      path: "src/sample.ts",
      fnMap: {
        "0": { name: "outer", decl: { start: { line: 1, column: 16 }, end: { line: 1, column: 21 } }, loc: { start: { line: 1, column: 47 }, end: { line: 7, column: 1 } } },
        "1": { name: "(anonymous_1)", decl: { start: { line: 2, column: 16 }, end: { line: 2, column: 17 } }, loc: { start: { line: 2, column: 42 }, end: { line: 5, column: 3 } } },
        "2": { name: "(anonymous_2)", decl: { start: { line: 3, column: 18 }, end: { line: 3, column: 19 } }, loc: { start: { line: 3, column: 46 }, end: { line: 3, column: 60 } } }
      },
      statementMap: {
        "0": { start: { line: 2, column: 16 }, end: { line: 5, column: 3 } },
        "1": { start: { line: 3, column: 18 }, end: { line: 3, column: 60 } },
        "2": { start: { line: 3, column: 46 }, end: { line: 3, column: 60 } },
        "3": { start: { line: 4, column: 4 }, end: { line: 4, column: 50 } },
        "4": { start: { line: 6, column: 2 }, end: { line: 6, column: 33 } }
      },
      s: { "0": 1, "1": 2, "2": 0, "3": 2, "4": 1 },
      branchMap: {
        "0": { type: "cond-expr", loc: { start: { line: 4, column: 11 }, end: { line: 4, column: 49 } }, locations: [{ start: { line: 4, column: 44 }, end: { line: 4, column: 45 } }, { start: { line: 4, column: 48 }, end: { line: 4, column: 49 } }] }
      },
      b: { "0": [2, 0] }
    };
    const reverse = (map: Record<string, unknown>, hits: Record<string, unknown>) => {
      const keys = Object.keys(map).reverse();
      return [
        Object.fromEntries(keys.map((key, index) => [String(index), map[key]])),
        Object.fromEntries(keys.map((key, index) => [String(index), hits[key]]))
      ];
    };
    const [statementMap, s] = reverse(report.statementMap, report.s);
    const [branchMap, b] = reverse(report.branchMap, report.b);
    const [fnMap] = reverse(report.fnMap, {});
    const forward = await parseReport({ "src/sample.ts": report });
    const backward = await parseReport({ "src/sample.ts": { ...report, statementMap, s, branchMap, b, fnMap } });

    const summarize = (fileCoverage: FileCoverage) =>
      coverageForMethods(methods, fileCoverage).map((coverage) => [coverage.coverage.percent, coverage.coverage.unknownReason]);
    expect(summarize(forward[0]!)).toEqual([
      [100, null],
      [50, null],
      [0, null]
    ]);
    expect(summarize(backward[0]!)).toEqual(summarize(forward[0]!));
  });
});

describe("whole-function spans from V8-based reports", () => {
  const TOP_LEVEL = `export function drift(flag: boolean): number {
  if (flag) {
    return 1;
  }
  return 0;
}
`;

  function topLevelCoverage(entry: Partial<FunctionCoverageUnit>): FileCoverage {
    const line = (lineNumber: number, endColumn: number, hits: number) => ({
      span: { startLine: lineNumber, startColumn: 0, endLine: lineNumber, endColumn },
      hits
    });
    return {
      functions: [{ name: "drift", span: { startLine: 1, startColumn: 0, endLine: 6, endColumn: 1 }, spanSource: "loc", ...entry }],
      statements: [line(1, 46, 1), line(2, 13, 1), line(3, 13, 1), line(4, 3, 1), line(5, 11, 0), line(6, 1, 0)],
      branches: [
        { span: { startLine: 1, startColumn: 0, endLine: 6, endColumn: 1 }, hits: [1], kind: "branch" },
        { span: { startLine: 5, startColumn: 0, endLine: 6, endColumn: 1 }, hits: [0], kind: "branch" }
      ]
    };
  }

  it.each([
    ["a whole-function span", { wholeFunction: true as const }, [50]],
    ["a span not known to cover the whole function", {}, ["counter_conflict"]],
    ["a whole-function span whose merged variants disagree on the name", { wholeFunction: true as const, nameConflict: true as const }, ["counter_conflict"]]
  ])("attributes the declaration line and entry branch for %s only when trusted", async (_label, entry, expected) => {
    const methods = await parseSource(TOP_LEVEL);

    expect(reasons(methods, topLevelCoverage(entry))).toEqual(expected);
  });

  it("does not trust a whole-function span for a descriptor without its function span", async () => {
    const [parsed] = await parseSource(TOP_LEVEL);
    const { functionSpan: _ignored, ...withoutFunctionSpan } = parsed!;

    expect(reasons([withoutFunctionSpan], topLevelCoverage({ wholeFunction: true }))).toEqual(["counter_conflict"]);
  });

  describe("a V8 report recognized by a closing-line counter", () => {
    it("scores an uncalled computed member in a module where only top-level code ran", async () => {
      const source = `const KEY = "sign";

export class Sign {
  [KEY](value: number): number {
    return value > 0 ? 1 : value < 0 ? -1 : 0;
  } // [KEY]
}
`;
      // Jest + ts-jest: no fnMap entry for the computed member and no range in the file. Its closing line continues
      // past its body and keeps the default count 1.
      const report: FileCoverage = {
        functions: [],
        statements: v8LineStatements(source, [1, 1, 1, 1, 0, 1, 1]),
        branches: []
      };
      expect(reasons(await parseSource(source), report)).toEqual([0]);
    });

    it("never takes an Istanbul statement with an unknown end column for one", async () => {
      // Every statement starts at column 0 on one line, but the last one's end column is unknown.
      const methods = await parseSource(`export function pick(value: number): number {
const doubled = value * 2;
return doubled; }
`);
      const report: FileCoverage = {
        functions: [
          { name: "pick", span: { startLine: 1, startColumn: 0, endLine: 3, endColumn: 17 }, spanSource: "loc" }
        ],
        statements: [
          { span: { startLine: 2, startColumn: 0, endLine: 2, endColumn: 26 }, hits: 0 },
          { span: { startLine: 3, startColumn: 0, endLine: 3, endColumn: MAX_COLUMN }, hits: 1 }
        ],
        branches: []
      };
      expect(reasons(methods, report)).toEqual([50]);
    });

    it("never takes a drifted Istanbul statement for one next to a multi-line statement", async () => {
      // Every statement starts at column 0 with a known end, but the declaration spans three lines. The return
      // statement's end drifts one column past the body, as Vitest's Istanbul provider reports trailing whitespace.
      const methods = await parseSource(`export const pick = (value: number): number => {
const doubled = value * 2;
return doubled; };
`);
      const report: FileCoverage = {
        functions: [
          { name: "pick", span: { startLine: 1, startColumn: 20, endLine: 3, endColumn: 17 }, spanSource: "loc" }
        ],
        statements: [
          { span: { startLine: 1, startColumn: 0, endLine: 3, endColumn: 18 }, hits: 1 },
          { span: { startLine: 2, startColumn: 0, endLine: 2, endColumn: 26 }, hits: 0 },
          { span: { startLine: 3, startColumn: 0, endLine: 3, endColumn: 18 }, hits: 1 }
        ],
        branches: []
      };
      expect(reasons(methods, report)).toEqual([50]);
    });

    it("never takes a source-mapped Istanbul statement on a closing line for one", async () => {
      // ts-jest with an ES5 target and the Babel provider: `return class_1;` maps to the class's closing `};`.
      const methods = await parseSource(`type Ctor<T = object> = new (...args: any[]) => T;

export const Timestamped = <T extends Ctor>(Base: T) => class extends Base {
  stamp = Date.now();
};
`);
      const span = (startColumn: number, endLine: number, endColumn: number, startLine = 3) => ({
        startLine,
        startColumn,
        endLine,
        endColumn
      });
      const report: FileCoverage = {
        functions: [
          { name: "(anonymous_6)", span: span(51, 3, 70), spanSource: "loc", hits: 1 },
          { name: "(anonymous_7)", span: span(56, 5, 1), spanSource: "loc", hits: 1 }
        ],
        statements: [
          { span: span(27, 3, 70), hits: 1 },
          { span: span(56, 3, MAX_COLUMN), hits: 1 },
          { span: span(70, 3, 74), hits: 1 },
          { span: span(2, 4, 21, 4), hits: 0 },
          { span: span(0, 5, 2, 5), hits: 1 },
          { span: span(13, 3, 27), hits: 1 }
        ],
        branches: []
      };
      expect(reasons(methods, report)).toEqual([75]);
      // Without the statement whose end is unknown, the indented statements alone keep the report Istanbul's.
      const knownEnds = report.statements.filter((statement) => statement.span.endColumn !== MAX_COLUMN);
      const [percent] = reasons(methods, { ...report, statements: knownEnds });
      expect(percent).toBeCloseTo(66.67, 2);
    });

    it("never takes a source-mapped Istanbul statement on an unindented closing line for one", async () => {
      // The same ES5 shape with every line starting at column 0: the statements spanning lines or with an unknown end
      // keep the report Istanbul's.
      const methods = await parseSource(`export const
make =
() =>
class {
x = 1;
};
`);
      const span = (startLine: number, endLine: number, endColumn: number) => ({
        startLine,
        startColumn: 0,
        endLine,
        endColumn
      });
      const report: FileCoverage = {
        functions: [
          { name: "(anonymous_0)", span: span(3, 4, MAX_COLUMN), spanSource: "loc", hits: 1 },
          { name: "(anonymous_1)", span: span(4, 6, 1), spanSource: "loc", hits: 1 }
        ],
        statements: [
          { span: span(3, 4, MAX_COLUMN), hits: 1 },
          { span: span(4, 4, MAX_COLUMN), hits: 1 },
          { span: span(5, 5, 6), hits: 0 },
          { span: span(6, 6, 2), hits: 1 },
          { span: span(2, 2, MAX_COLUMN), hits: 1 }
        ],
        branches: []
      };
      const [percent] = reasons(methods, report);
      expect(percent).toBeCloseTo(66.67, 2);
    });
  });

  describe("a V8 report scored for a descriptor without its function span", () => {
    const source = `export const tools = {
  scale: (value: number, factor: number): number => {
    return factor > 0 ? value * factor : value;
  },
};
`;
    const scaleSpan = { startLine: 2, startColumn: 9, endLine: 4, endColumn: 3 };
    // v8-to-istanbul: scale never ran, so it has an fnMap entry with f 0 and no range. Lines 2 and 4 continue past
    // it and keep the default count 1.
    const report = (hits: number[]): FileCoverage => ({
      functions: [{ name: "scale", span: scaleSpan, spanSource: "loc", wholeFunction: true, hits: 0 }],
      statements: v8LineStatements(source, hits),
      branches: hits.every((count) => count === 0) ? [{ span: scaleSpan, hits: [0], kind: "branch" }] : []
    });
    const withoutFunctionSpan = async () => {
      const [parsed] = await parseSource(source);
      expect(parsed!.functionSpan).toEqual(scaleSpan);
      const { functionSpan: _ignored, ...descriptor } = parsed!;
      return descriptor;
    };

    it("scores the function by its V8 rules when its descriptor has the span", async () => {
      expect(reasons(await parseSource(source), report([1, 1, 0, 1, 1]))).toEqual([0]);
    });

    it("reports counter_conflict when the descriptor lacks it, because none of the V8 rules can apply", async () => {
      expect(reasons([await withoutFunctionSpan()], report([1, 1, 0, 1, 1]))).toEqual(["counter_conflict"]);
    });

    it("still reports 0% for it in a file where nothing ran", async () => {
      expect(reasons([await withoutFunctionSpan()], report([0, 0, 0, 0, 0]))).toEqual([0]);
    });

    it("reports counter_conflict for every function in a V8 report once one descriptor lacks it", async () => {
      const computed = `const KEY = "sign";
export const pick = { [KEY]: (value: number): number => (value > 0 ? 1 : 0) };
export function ping(): number {
  return 1;
}
`;
      const [sign, ping] = await parseSource(computed);
      const signSpan = { startLine: 2, startColumn: 29, endLine: 2, endColumn: 75 };
      const pingSpan = { startLine: 3, startColumn: 0, endLine: 5, endColumn: 1 };
      expect(sign!.functionSpan).toEqual(signSpan);
      expect(ping!.functionSpan).toEqual(pingSpan);
      const ran: FileCoverage = {
        functions: [{ name: "ping", span: pingSpan, spanSource: "loc", wholeFunction: true, hits: 1 }],
        statements: v8LineStatements(computed, [1, 1, 1, 1, 1]),
        branches: [
          { span: signSpan, hits: [1], kind: "branch" },
          { span: { startLine: 2, startColumn: 73, endLine: 2, endColumn: 74 }, hits: [0], kind: "branch" },
          { span: pingSpan, hits: [1], kind: "branch" }
        ]
      };
      expect(reasons([sign!, ping!], ran)).toEqual([50, 100]);

      // Without its span, the computed member's call count cannot be told from the counters around it: it would score
      // 0% instead of 50%. The rules that keep a child's call count from its parent need the child's span too, so no
      // function in the file is scored.
      const { functionSpan: _ignored, ...withoutSpan } = sign!;
      expect(reasons([withoutSpan], ran)).toEqual(["counter_conflict"]);
      expect(reasons([withoutSpan, ping!], ran)).toEqual(["counter_conflict", "counter_conflict"]);
    });
  });

  const NESTED = `export function outer(values: number[]): number {
  const double = (value: number): number => {
    return value * 2;
  };
  return values.map(double).length;
}
`;

  function nestedCoverage(doubleStartColumn: number): FileCoverage {
    const doubleSpan = { startLine: 2, startColumn: doubleStartColumn, endLine: 4, endColumn: 3 };
    const outerSpan = { startLine: 1, startColumn: 0, endLine: 6, endColumn: 1 };
    const line = (lineNumber: number, endColumn: number) => ({
      span: { startLine: lineNumber, startColumn: 0, endLine: lineNumber, endColumn },
      hits: 1
    });
    return {
      functions: [
        { name: "outer", span: outerSpan, spanSource: "loc", wholeFunction: true },
        { name: "double", span: doubleSpan, spanSource: "loc", wholeFunction: true }
      ],
      statements: [line(1, 50), line(2, 45), line(3, 21), line(4, 4), line(5, 35), line(6, 1)],
      branches: [
        { span: outerSpan, hits: [1], kind: "branch" },
        { span: doubleSpan, hits: [1], kind: "branch" }
      ]
    };
  }

  it("attributes a nested function's entry branch to it and the surrounding lines to the parent", async () => {
    const methods = await parseSource(NESTED);

    expect(methods.map((method) => method.functionSpan?.startColumn)).toEqual([0, 17]);
    expect(reasons(methods, nestedCoverage(17))).toEqual([100, 100]);
  });

  it("contests a whole-function span that starts before the function's first token", async () => {
    const methods = await parseSource(NESTED);

    expect(reasons(methods, nestedCoverage(8))).toEqual(["counter_conflict", "counter_conflict"]);
  });

  it("drops a counter inside a declaration header that the function's span alone claims", async () => {
    const methods = await parseSource(`export class Store {
  constructor(private readonly size: number) {}

  grow(by: number): number {
    return this.size + by;
  }
}
`);
    const constructorSpan = { startLine: 2, startColumn: 2, endLine: 2, endColumn: 47 };
    const growSpan = { startLine: 4, startColumn: 2, endLine: 6, endColumn: 3 };
    const initializerSpan = { startLine: 2, startColumn: 31, endLine: 6, endColumn: 3 };

    expect(
      reasons(methods, {
        functions: [
          { name: "Store", span: constructorSpan, spanSource: "loc", wholeFunction: true },
          { name: "<instance_members_initializer>", span: initializerSpan, spanSource: "loc", wholeFunction: true },
          { name: "grow", span: growSpan, spanSource: "loc", wholeFunction: true }
        ],
        statements: [
          { span: { startLine: 5, startColumn: 0, endLine: 5, endColumn: 26 }, hits: 1 },
          { span: { startLine: 6, startColumn: 0, endLine: 6, endColumn: 3 }, hits: 1 }
        ],
        branches: [
          { span: constructorSpan, hits: [1], kind: "branch" },
          { span: initializerSpan, hits: [1], kind: "branch" },
          { span: growSpan, hits: [1], kind: "branch" }
        ]
      })
    ).toEqual([100, 100]);
  });

  it("credits an entry branch to the function defined in another function's default parameter", async () => {
    const source = `export function retry(
  attempts: number,
  options = { shouldRetry: (error: unknown): boolean => (error instanceof Error ? false : true) },
): number {
  return options.shouldRetry(null) ? attempts : 0;
}
`;
    const methods = await parseSource(source);
    const lines = source.split("\n");
    const arrowStart = lines[2]!.indexOf("(error");
    const arrowEnd = lines[2]!.lastIndexOf(")") + 1;
    const retrySpan = { startLine: 1, startColumn: 0, endLine: 6, endColumn: 1 };
    const shouldRetrySpan = { startLine: 3, startColumn: arrowStart, endLine: 3, endColumn: arrowEnd };
    const trueBranch = lines[2]!.indexOf("true");

    expect(
      reasons(methods, {
        functions: [
          { name: "retry", span: retrySpan, spanSource: "loc", wholeFunction: true },
          { name: "shouldRetry", span: shouldRetrySpan, spanSource: "loc", wholeFunction: true }
        ],
        statements: [
          { span: { startLine: 1, startColumn: 0, endLine: 1, endColumn: 22 }, hits: 1 },
          { span: { startLine: 5, startColumn: 0, endLine: 5, endColumn: 50 }, hits: 1 },
          { span: { startLine: 6, startColumn: 0, endLine: 6, endColumn: 1 }, hits: 1 }
        ],
        branches: [
          { span: retrySpan, hits: [1], kind: "branch" },
          { span: shouldRetrySpan, hits: [1], kind: "branch" },
          { span: { startLine: 3, startColumn: trueBranch, endLine: 3, endColumn: trueBranch + 4 }, hits: [0], kind: "branch" },
          { span: { startLine: 5, startColumn: 47, endLine: 5, endColumn: 48 }, hits: [0], kind: "branch" }
        ]
      })
    ).toEqual([50, 50]);
  });

  it("recognizes the call count of a method without an fnMap entry instead of an enclosing initializer span", async () => {
    const source = `const KEY = "label";

export class Registry {
  private items: string[] = [];

  [KEY](): string {
    return this.items.length > 0 ? "some" : "none";
  }

  readonly tag = "registry";
}
`;
    const methods = await parseSource(source);
    const initializerSpan = { startLine: 4, startColumn: 10, endLine: 10, endColumn: 27 };
    const methodRange = { startLine: 6, startColumn: 2, endLine: 8, endColumn: 3 };

    expect(methods.map((method) => method.displayName)).toEqual(["Registry[KEY]"]);
    expect(
      reasons(methods, {
        functions: [{ name: "<instance_members_initializer>", span: initializerSpan, spanSource: "loc", wholeFunction: true }],
        statements: [
          { span: { startLine: 7, startColumn: 0, endLine: 7, endColumn: 52 }, hits: 1 },
          { span: { startLine: 8, startColumn: 0, endLine: 8, endColumn: 3 }, hits: 1 }
        ],
        branches: [
          { span: initializerSpan, hits: [1], kind: "branch" },
          { span: methodRange, hits: [1], kind: "branch" },
          { span: { startLine: 7, startColumn: 35, endLine: 7, endColumn: 41 }, hits: [0], kind: "branch" }
        ]
      })
    ).toEqual([50]);
  });

  describe("computed members that end an object literal", () => {
    const source = `export function makeCursor(items: number[]) {
  return {
    [Symbol.iterator](): Iterator<number> {
      return items.length > 1 ? items.slice(1)[Symbol.iterator]() : items[Symbol.iterator]();
    },
  };
}
`;
    const outerSpan = { startLine: 1, startColumn: 7, endLine: 7, endColumn: 1 };
    const outerFunction = { name: "makeCursor", span: outerSpan, spanSource: "loc" as const, wholeFunction: true as const };
    const lineStatements = (hits: number[]): FileCoverage["statements"] => v8LineStatements(source, hits);
    const alternative = { span: { startLine: 4, startColumn: 68, endLine: 4, endColumn: 92 }, hits: [0], kind: "branch" };

    it("accepts a call-count range that ends past the method on its last line", async () => {
      const methods = await parseSource(source);
      expect(methods.map((method) => method.displayName)).toEqual(["makeCursor", "[Symbol.iterator]"]);
      expect(methods[1]!.functionSpan).toEqual({ startLine: 3, startColumn: 4, endLine: 5, endColumn: 5 });

      expect(
        reasons(methods, {
          functions: [outerFunction],
          statements: lineStatements([1, 1, 1, 1, 1, 1, 1]),
          branches: [
            { span: outerSpan, hits: [1], kind: "branch" },
            { span: { startLine: 3, startColumn: 4, endLine: 5, endColumn: 6 }, hits: [1], kind: "branch" },
            alternative
          ]
        })
      ).toEqual([100, 50]);
    });

    it("contests a range in the header of a method whose call count cannot be identified", async () => {
      const methods = await parseSource(source);

      expect(
        reasons(methods, {
          functions: [outerFunction],
          statements: lineStatements([1, 1, 1, 1, 1, 1, 1]),
          branches: [
            { span: outerSpan, hits: [1], kind: "branch" },
            { span: { startLine: 3, startColumn: 4, endLine: 6, endColumn: 4 }, hits: [1], kind: "branch" },
            alternative
          ]
        })
      ).toEqual(["counter_conflict", "counter_conflict"]);
    });

    it("reports N/A for a method that ran without a call-count range, and 0% for one that never ran", async () => {
      const methods = await parseSource(source);
      const withoutMethodRange = (lineHits: number[]): FileCoverage => ({
        functions: [outerFunction],
        statements: lineStatements(lineHits),
        branches: [{ span: outerSpan, hits: [1], kind: "branch" }]
      });

      expect(reasons(methods, withoutMethodRange([1, 1, 1, 1, 1, 1, 1]))).toEqual([100, "counter_conflict"]);
      expect(reasons(methods, withoutMethodRange([1, 1, 1, 0, 0, 1, 1]))).toEqual([100, 0]);
    });
  });

  it("keeps Babel reports with synthetic decl == loc entries out of the V8 rules", async () => {
    const source = `const KEY = "k";

export class Deco {
  @log
  [KEY](flag: boolean): number {
    return flag ? 1 : 0;
  }
}
`;
    const methods = await parseSource(source);
    expect(methods.map((method) => method.displayName)).toEqual(["Deco[KEY]"]);

    // TypeScript's decorator helpers leave Babel tiny entries whose decl equals loc; only V8 ranges mark a V8 report.
    expect(
      reasons(methods, {
        functions: [
          { name: "(anonymous_1)", span: { startLine: 5, startColumn: 2, endLine: 5, endColumn: 3 }, spanSource: "loc", wholeFunction: true }
        ],
        statements: [
          { span: { startLine: 5, startColumn: 2, endLine: 5, endColumn: 3 }, hits: 1 },
          { span: { startLine: 6, startColumn: 4, endLine: 6, endColumn: 24 }, hits: 1 }
        ],
        branches: [{ span: { startLine: 6, startColumn: 11, endLine: 6, endColumn: 23 }, hits: [1, 0], kind: "cond-expr" }]
      })
    ).toEqual([50]);
  });

  it("drops line counters in the wrapped header of an uncalled method without a call count", async () => {
    const source = `export class Store {
  count(): number {
    return 1;
  }

  [Symbol.for("export")](
    format: string,
  ): string {
    return format.length > 0 ? "x" : "";
  }
}
`;
    const methods = await parseSource(source);
    const countSpan = { startLine: 2, startColumn: 2, endLine: 4, endColumn: 3 };
    expect(methods.map((method) => method.displayName)).toEqual(["Store.count", 'Store[Symbol.for("export")]']);

    const report = (methodRanges: FileCoverage["branches"]): FileCoverage => ({
      functions: [{ name: "count", span: countSpan, spanSource: "loc", wholeFunction: true }],
      statements: v8LineStatements(source, [1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 1]),
      branches: [{ span: countSpan, hits: [1], kind: "branch" }, ...methodRanges]
    });

    // V8 never compiles an uncalled function, so its report has no fnMap entry and no range for it.
    expect(reasons(methods, report([]))).toEqual([100, 0]);
    // A range in its header that cannot be its call count is still contested, even outside any analyzed function.
    expect(
      reasons(methods, report([{ span: { startLine: 6, startColumn: 2, endLine: 11, endColumn: 0 }, hits: [1], kind: "branch" }]))
    ).toEqual([100, "counter_conflict"]);
  });

  describe("the wrapped declaration header of a nested function", () => {
    const statementPercents = (methods: MethodDescriptor[], fileCoverage: FileCoverage): Array<number | null> =>
      coverageForMethods(methods, fileCoverage).map((coverage) => coverage.statementCoverage.percent);

    it("drops the header lines of an uncalled nested function instead of crediting the enclosing function", async () => {
      const source = `export function register(handlers: Map<string, (count: number) => number>): number {
  const untouched = (
    count: number,
  ): number => {
    if (count > 0) {
      return count;
    }
    return 0;
  };
  handlers.set("untouched", untouched);
  return handlers.size;
}
`;
      const methods = await parseSource(source);
      const registerSpan = { startLine: 1, startColumn: 0, endLine: 12, endColumn: 1 };
      const untouchedSpan = { startLine: 2, startColumn: 20, endLine: 9, endColumn: 3 };
      expect(methods.map((method) => method.functionSpan)).toEqual([registerSpan, untouchedSpan]);

      // Lines 3-4 carry untouched's count 0; register ran all of its own lines 1, 2 and 10-12.
      expect(
        reasons(methods, {
          functions: [
            { name: "register", span: registerSpan, spanSource: "loc", wholeFunction: true, hits: 1 },
            { name: "untouched", span: untouchedSpan, spanSource: "loc", wholeFunction: true, hits: 0 }
          ],
          statements: v8LineStatements(source, [1, 1, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1]),
          branches: [{ span: registerSpan, hits: [1], kind: "branch" }]
        })
      ).toEqual([100, 0]);
    });

    it("keeps a header line that continues past the nested function with the enclosing function", async () => {
      const source = `export function pick(flag: boolean): number {
  const add = (
    left: number,
    right: number,
  ): number => left + right;
  if (flag) {
    return add(1, 2);
  }
  return 0;
}
`;
      const methods = await parseSource(source);
      const pickSpan = { startLine: 1, startColumn: 0, endLine: 10, endColumn: 1 };
      const addSpan = { startLine: 2, startColumn: 14, endLine: 5, endColumn: 27 };
      expect(methods.map((method) => method.functionSpan)).toEqual([pickSpan, addSpan]);
      const coverage: FileCoverage = {
        functions: [
          { name: "pick", span: pickSpan, spanSource: "loc", wholeFunction: true, hits: 1 },
          { name: "add", span: addSpan, spanSource: "loc", wholeFunction: true, hits: 0 }
        ],
        statements: v8LineStatements(source, [1, 1, 0, 0, 1, 1, 0, 0, 1, 1]),
        branches: [
          { span: pickSpan, hits: [1], kind: "branch" },
          { span: { startLine: 6, startColumn: 12, endLine: 8, endColumn: 3 }, hits: [0], kind: "branch" }
        ]
      };

      // pick keeps lines 1, 2 and 5-10 (6/8): header line 3 carries add's count 0 and is dropped, line 4 lies in add's
      // parameter list, and line 5 continues past add's range with pick's own count 1. Its branches give 50%.
      expect(statementPercents(methods, coverage)[0]).toBe(75);
      expect(reasons(methods, coverage)).toEqual([50, 0]);
    });

    it("drops a header line that ends exactly where the nested function's range ends", async () => {
      const source = `export function pick(flag: boolean): number {
  const add = (
    left: number,
    right: number,
  ): number => left + right
  if (flag) {
    return add(1, 2)
  }
  return 0
}
`;
      const methods = await parseSource(source);
      const pickSpan = { startLine: 1, startColumn: 0, endLine: 10, endColumn: 1 };
      const addSpan = { startLine: 2, startColumn: 14, endLine: 5, endColumn: 27 };
      expect(methods.map((method) => method.functionSpan)).toEqual([pickSpan, addSpan]);
      // The counts of a real Jest 30 v8 report: without a semicolon, line 5 ends at add's range end and carries
      // add's count 0.
      const coverage: FileCoverage = {
        functions: [
          { name: "pick", span: pickSpan, spanSource: "loc", wholeFunction: true, hits: 1 },
          { name: "add", span: addSpan, spanSource: "loc", wholeFunction: true, hits: 0 }
        ],
        statements: v8LineStatements(source, [1, 1, 0, 0, 0, 1, 0, 0, 1, 1]),
        branches: [
          { span: pickSpan, hits: [1], kind: "branch" },
          { span: { startLine: 6, startColumn: 12, endLine: 8, endColumn: 3 }, hits: [0], kind: "branch" }
        ]
      };

      // pick keeps lines 1, 2 and 6-10 (5/7): header lines 3 and 5 are dropped, line 4 lies in add's parameter list.
      expect(statementPercents(methods, coverage)[0]).toBeCloseTo(71.43, 2);
      expect(reasons(methods, coverage)).toEqual([50, 0]);
    });

    it("keeps the lines of a function defined in the header with that function", async () => {
      const source = `export function outer(): number {
  const inner = (
    options = {
      choose: (): number => {
        if (Date.now() < 0) {
          return 0;
        }
        return 1;
      },
    },
  ): number => options.choose();
  return inner();
}
`;
      const methods = await parseSource(source);
      const outerSpan = { startLine: 1, startColumn: 0, endLine: 13, endColumn: 1 };
      const innerSpan = { startLine: 2, startColumn: 16, endLine: 11, endColumn: 31 };
      const chooseSpan = { startLine: 4, startColumn: 14, endLine: 9, endColumn: 7 };
      expect(methods.map((method) => method.functionSpan)).toEqual([outerSpan, innerSpan, chooseSpan]);
      const coverage: FileCoverage = {
        functions: [
          { name: "outer", span: outerSpan, spanSource: "loc", wholeFunction: true, hits: 1 },
          { name: "inner", span: innerSpan, spanSource: "loc", wholeFunction: true, hits: 1 },
          { name: "choose", span: chooseSpan, spanSource: "loc", wholeFunction: true, hits: 1 }
        ],
        statements: v8LineStatements(source, [1, 1, 1, 1, 1, 0, 0, 1, 1, 1, 1, 1, 1]),
        branches: [
          { span: outerSpan, hits: [1], kind: "branch" },
          { span: innerSpan, hits: [1], kind: "branch" },
          { span: chooseSpan, hits: [1], kind: "branch" },
          { span: { startLine: 5, startColumn: 28, endLine: 7, endColumn: 9 }, hits: [0], kind: "branch" }
        ]
      };

      // outer keeps lines 1, 2 and 11-13: header line 3 is dropped, line 11 continues past inner's range with outer's
      // count, and lines 4 and 10 lie in inner's parameter list. choose keeps its lines 5-9 (3/5) in inner's header.
      expect(statementPercents(methods, coverage)).toEqual([100, null, 60]);
      expect(reasons(methods, coverage)).toEqual([100, 100, 50]);
    });

    it("keeps a range in a nested method's computed name with the enclosing function", async () => {
      const source = `export function label(flag: boolean): string {
  const handlers: Record<string, () => string> = {
    [flag ? "yes" : "no"](): string {
      return "handled";
    },
  };
  return Object.values(handlers)[0]!();
}
`;
      const methods = await parseSource(source);
      const labelSpan = { startLine: 1, startColumn: 0, endLine: 8, endColumn: 1 };
      const methodSpan = { startLine: 3, startColumn: 4, endLine: 5, endColumn: 5 };
      expect(methods.map((method) => method.functionSpan)).toEqual([labelSpan, methodSpan]);

      const report = (nameRange: FileCoverage["branches"][number]): FileCoverage => ({
        functions: [
          { name: "label", span: labelSpan, spanSource: "loc", wholeFunction: true, hits: 1 },
          { name: "handlers", span: methodSpan, spanSource: "loc", wholeFunction: true, hits: 1 }
        ],
        statements: v8LineStatements(source, [1, 1, 1, 1, 1, 1, 1, 1]),
        branches: [{ span: labelSpan, hits: [1], kind: "branch" }, nameRange, { span: methodSpan, hits: [1], kind: "branch" }]
      });
      const nameSpan = { startLine: 3, startColumn: 18, endLine: 3, endColumn: 24 };

      // V8's range of the computed method starts at "[", but label evaluates the name: the untaken "no" is its own.
      expect(reasons(methods, report({ span: nameSpan, hits: [0], kind: "branch" }))).toEqual([50, 100]);
      // A branch whose report entry gives no type is still a branch, not a header line.
      expect(reasons(methods, report({ span: nameSpan, hits: [0] }))).toEqual([50, 100]);
    });
  });

  it("leaves the ranges of a decorator argument out of an unidentified header's claim", async () => {
    const source = `const FAST = false;
const RENDER = "render";

export class Report {
  count(): number {
    return 1;
  }

  @throttle(FAST ? 10 : 1000)
  [RENDER](width: number): string {
    return width > 80 ? "wide" : "narrow";
  }
}
`;
    const methods = await parseSource(source);
    const countSpan = { startLine: 5, startColumn: 2, endLine: 7, endColumn: 3 };
    expect(methods.map((method) => method.displayName)).toEqual(["Report.count", "Report[RENDER]"]);

    // The untaken "10" of the decorator argument ends before the body, so it cannot be the call count.
    expect(
      reasons(methods, {
        functions: [{ name: "count", span: countSpan, spanSource: "loc", wholeFunction: true }],
        statements: v8LineStatements(source, [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 1]),
        branches: [
          { span: countSpan, hits: [1], kind: "branch" },
          { span: { startLine: 9, startColumn: 19, endLine: 9, endColumn: 21 }, hits: [0], kind: "branch" }
        ]
      })
    ).toEqual([100, 0]);
  });

  it("leaves the counters of a function defined in a decorator argument to that function", async () => {
    const source = `const LIST = "list";

export class Api {
  count(): number {
    return 1;
  }

  @route({
    guard: (user: string): boolean => {
      const named = user.length > 0;
      return named;
    },
  })
  [LIST](limit: number): number {
    return limit;
  }
}
`;
    const methods = await parseSource(source);
    const countSpan = { startLine: 4, startColumn: 2, endLine: 6, endColumn: 3 };
    const guardSpan = { startLine: 9, startColumn: 11, endLine: 12, endColumn: 5 };
    expect(methods.map((method) => method.displayName)).toEqual(["Api.count", "Api[LIST]", "Api.guard"]);
    expect(methods[2]!.functionSpan).toEqual(guardSpan);

    expect(
      reasons(methods, {
        functions: [
          { name: "count", span: countSpan, spanSource: "loc", wholeFunction: true },
          { name: "guard", span: guardSpan, spanSource: "loc", wholeFunction: true }
        ],
        statements: v8LineStatements(source, [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 1, 1, 1, 0, 0, 1]),
        branches: [
          { span: countSpan, hits: [1], kind: "branch" },
          { span: guardSpan, hits: [1], kind: "branch" }
        ]
      })
    ).toEqual([100, 0, 66.66666666666666]);
  });

  it("scores an uncalled function whose only line counter lies in its header by its zero call count", async () => {
    const source = `export const fee = (amount: number, express: boolean): number =>
  express ? (amount > 50 ? 10 : 5) : 0;
`;
    const methods = await parseSource(source);
    const feeSpan = methods[0]!.functionSpan!;
    expect(feeSpan).toEqual({ startLine: 1, startColumn: 19, endLine: 2, endColumn: 38 });
    const report = (hits: number | undefined, rangeHits?: number): FileCoverage => ({
      functions: [
        { name: "fee", span: feeSpan, spanSource: "loc", wholeFunction: true, ...(hits === undefined ? {} : { hits }) }
      ],
      statements: v8LineStatements(source, [1, 1]),
      branches: rangeHits === undefined ? [] : [{ span: feeSpan, hits: [rangeHits], kind: "branch" }]
    });

    // v8-to-istanbul lists an uncalled function only in fnMap, with f = 0.
    expect(reasons(methods, report(0))).toEqual([0]);
    expect(reasons(methods, report(undefined))).toEqual(["statement_unattributed"]);
    // A function with its own range is never given a second call count.
    expect(reasons(methods, report(0, 2))).toEqual([100]);
  });

  it("keeps an uncalled empty function structurally covered despite its zero call count", async () => {
    const source = `export class Svc {
  constructor(private readonly sink: string[]) {}
}
`;
    const methods = await parseSource(source);
    const constructorSpan = methods[0]!.functionSpan!;
    expect(constructorSpan).toEqual({ startLine: 2, startColumn: 2, endLine: 2, endColumn: 49 });

    // An empty body has no statements of its own, as with the Istanbul provider: 100%, not 0% from its call count.
    expect(
      reasons(methods, {
        functions: [{ name: "Svc", span: constructorSpan, spanSource: "loc", wholeFunction: true, hits: 0 }],
        statements: v8LineStatements(source, [1, 1, 1]),
        branches: []
      })
    ).toEqual([100]);
  });

  it("never matches a whole-function entry that starts in the method's body", async () => {
    const source = `type Ctor = new (...args: any[]) => object;

export const Activatable = (Base: Ctor) =>
  class Activatable extends Base {
    active = false;
  };
`;
    const methods = await parseSource(source);
    const arrowSpan = methods[0]!.functionSpan!;
    const classSpan = { startLine: 4, startColumn: 2, endLine: 6, endColumn: 3 };
    expect(arrowSpan).toEqual({ startLine: 3, startColumn: 27, endLine: 6, endColumn: 3 });
    expect(methods[0]!.bodySpan).toEqual(classSpan);

    // Below ES2022 the class gets a synthesized constructor whose V8 entry spans exactly the arrow's body.
    expect(
      reasons(methods, {
        functions: [
          { name: "Activatable", span: arrowSpan, spanSource: "loc", wholeFunction: true, hits: 1 },
          { name: "Activatable", span: classSpan, spanSource: "loc", wholeFunction: true, hits: 0 }
        ],
        statements: v8LineStatements(source, [1, 1, 1, 1, 0, 1]),
        branches: [{ span: arrowSpan, hits: [1], kind: "branch" }]
      })
    ).toEqual([50]);
  });

  describe("one-line methods nested in each other", () => {
    const source = `const K = "k";
const J = "j";
export function nestedOneLine(flag: boolean) {
  const o = { [K](x: number) { const p = { [J](y: number) { return y > 0 ? y : -y; } }; return flag ? p[J](x) : 0; } }; return o[K](2);
}
`;
    const outerSpan = { startLine: 3, startColumn: 0, endLine: 5, endColumn: 1 };
    const oSpan = { startLine: 4, startColumn: 14, endLine: 4, endColumn: 116 };
    const pSpan = { startLine: 4, startColumn: 43, endLine: 4, endColumn: 84 };
    const report = (extraFunctions: FunctionCoverageUnit[] = []): FileCoverage => ({
      functions: [
        { name: "nestedOneLine", span: outerSpan, spanSource: "loc", wholeFunction: true, hits: 1 },
        { name: "o", span: oSpan, spanSource: "loc", wholeFunction: true, hits: 1 },
        { name: "p", span: pSpan, spanSource: "loc", wholeFunction: true, hits: 1 },
        ...extraFunctions
      ],
      statements: v8LineStatements(source, [1, 1, 1, 1, 1]),
      branches: [
        { span: outerSpan, hits: [1], kind: "branch" },
        { span: oSpan, hits: [1], kind: "branch" },
        { span: { startLine: 4, startColumn: 110, endLine: 4, endColumn: 113 }, hits: [0], kind: "branch" },
        { span: pSpan, hits: [1], kind: "branch" },
        { span: { startLine: 4, startColumn: 77, endLine: 4, endColumn: 81 }, hits: [0], kind: "branch" }
      ]
    });

    it("match their own entries, never the enclosing ones", async () => {
      const methods = await parseSource(source);
      expect(methods.map((method) => method.displayName)).toEqual(["nestedOneLine", "o[K]", "o.p[J]"]);
      expect(methods.map((method) => method.functionSpan)).toEqual([outerSpan, oSpan, pSpan]);

      // Each has its call count and one untaken arm: 50%.
      expect(reasons(methods, report())).toEqual([100, 50, 50]);
    });

    it("contest a V8 range in the header of a function with ambiguous fnMap entries", async () => {
      // A merged variant maps p one column further, so p[J]'s entries are ambiguous. Its call count, which starts in
      // its header, could then also be o[K]'s counter.
      const shifted = { ...pSpan, startColumn: 44 };
      const methods = await parseSource(source);
      const variant: FunctionCoverageUnit = { ...report().functions[2]!, span: shifted };
      expect(reasons(methods, report([variant]))).toEqual([100, "counter_conflict", "fnmap_conflict"]);
    });
  });

  it("gives a function in a one-line function that never ran its zero call count", async () => {
    const source = `export const ping = (): number => 1;

export const mk = (m: number) => ({ f: (x: number) => (x > m ? 1 : x || 2) });
`;
    const methods = await parseSource(source);
    const pingSpan = { startLine: 1, startColumn: 20, endLine: 1, endColumn: 35 };
    const mkSpan = { startLine: 3, startColumn: 18, endLine: 3, endColumn: 77 };
    expect(methods.map((method) => method.displayName)).toEqual(["ping", "mk", "f"]);
    expect(methods.map((method) => method.functionSpan)).toEqual([
      pingSpan,
      mkSpan,
      { startLine: 3, startColumn: 39, endLine: 3, endColumn: 74 }
    ]);

    // mk's entry encloses f on both sides, so it is never f's own; f inherits mk's zero call count.
    expect(
      reasons(methods, {
        functions: [
          { name: "ping", span: pingSpan, spanSource: "loc", wholeFunction: true, hits: 1 },
          { name: "mk", span: mkSpan, spanSource: "loc", wholeFunction: true, hits: 0 }
        ],
        statements: v8LineStatements(source, [1, 1, 1]),
        branches: [{ span: pingSpan, hits: [1], kind: "branch" }]
      })
    ).toEqual([100, 0, 0]);
  });

  it("treats a report as V8-based when a whole-function entry reaches its function's last line", async () => {
    const source = `export const DEFAULT_SIZE = 3;

export class Grid {
  size = DEFAULT_SIZE;

  cell = (n: number): number => (n > this.size ? this.size : n < 0 ? 0 : n);

  area(): number {
    return this.size * this.size;
  }
}
`;
    const methods = await parseSource(source);
    const areaSpan = { startLine: 8, startColumn: 2, endLine: 10, endColumn: 3 };
    const classSpan = { startLine: 3, startColumn: 0, endLine: 11, endColumn: 1 };
    expect(methods.map((method) => method.displayName)).toEqual(["Grid.cell", "Grid.area"]);

    // No function ran, so the report has no V8 range. Below ES2022 the class-field arrow has no entry of its own and
    // its only line starts in its header: N/A with a warning, not a silent one.
    expect(
      reasons(methods, {
        functions: [
          { name: "Grid", span: classSpan, spanSource: "loc", wholeFunction: true, hits: 0 },
          { name: "area", span: areaSpan, spanSource: "loc", wholeFunction: true, hits: 0 }
        ],
        statements: v8LineStatements(source, [1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
        branches: []
      })
    ).toEqual(["counter_conflict", 0]);
  });

  describe("functions defined in a function that never ran", () => {
    const source = `export function makeClient(base: string) {
  const join = (path: string): string =>
    path.startsWith("/") ? base + path : base;
  return { join };
}

export function used(): number {
  return 1;
}
`;
    const makeClientSpan = { startLine: 1, startColumn: 0, endLine: 5, endColumn: 1 };
    const usedSpan = { startLine: 7, startColumn: 0, endLine: 9, endColumn: 1 };
    const report = (options: { makeClientRange?: number; usedRan: boolean }): FileCoverage => ({
      functions: [
        { name: "makeClient", span: makeClientSpan, spanSource: "loc", wholeFunction: true, hits: 0 },
        { name: "used", span: usedSpan, spanSource: "loc", wholeFunction: true, hits: options.usedRan ? 1 : 0 }
      ],
      statements: v8LineStatements(source, [0, 0, 0, 0, 0, 1, ...(options.usedRan ? [1, 1, 1] : [0, 0, 0])]),
      branches: [
        ...(options.makeClientRange === undefined
          ? []
          : [{ span: makeClientSpan, hits: [options.makeClientRange], kind: "branch" }]),
        ...(options.usedRan ? [{ span: usedSpan, hits: [1], kind: "branch" }] : [])
      ]
    });

    it("take the zero call count when the file has no V8 range", async () => {
      const methods = await parseSource(source);
      expect(methods.map((method) => method.displayName)).toEqual(["makeClient", "join", "used"]);
      expect(reasons(methods, report({ usedRan: false }))).toEqual([0, 0, 0]);
    });

    it("take the zero call count in a V8 report", async () => {
      expect(reasons(await parseSource(source), report({ usedRan: true }))).toEqual([0, 0, 100]);
    });

    it("take it from an enclosing V8 range without hits", async () => {
      expect(reasons(await parseSource(source), report({ makeClientRange: 0, usedRan: true }))).toEqual([0, 0, 100]);
    });

    it("keep a call count of their own", async () => {
      const joinSpan = { startLine: 2, startColumn: 15, endLine: 3, endColumn: 45 };
      const coverage = report({ usedRan: true });
      const withOwnCount: FileCoverage = {
        ...coverage,
        functions: [
          ...coverage.functions,
          { name: "join", span: joinSpan, spanSource: "loc", wholeFunction: true, hits: 2 }
        ],
        branches: [...coverage.branches, { span: joinSpan, hits: [2], kind: "branch" }]
      };
      const methods = await parseSource(source);
      expect(methods[1]!.functionSpan).toEqual(joinSpan);
      expect(reasons(methods, withOwnCount)).toEqual([0, 100, 100]);
    });
  });

  describe("a V8 report in which nothing ran", () => {
    const source = `export const fee = (amount: number): number =>
  amount > 50 ? 10 : 5;

export class Pricing {
  constructor(private readonly base: number) {}

  total(): number { return this.base > 0 ? this.base : 0; }
}
`;
    const fileSpan = { startLine: 1, startColumn: 0, endLine: 8, endColumn: 1 };
    // Jest and c8 write this for a file no test loaded: one synthetic range over the whole file.
    const emptyReport = (lineHits: number[], kind?: string): FileCoverage => ({
      functions: [{ name: "(empty-report)", span: fileSpan, spanSource: "loc", wholeFunction: true, hits: 0 }],
      statements: v8LineStatements(source, lineHits),
      branches: [{ span: fileSpan, hits: [0], ...(kind === undefined ? {} : { kind }) }]
    });

    it("scores every function with statements at 0%", async () => {
      const methods = await parseSource(source);
      expect(methods.map((method) => method.displayName)).toEqual(["fee", "Pricing.constructor", "Pricing.total"]);
      expect(reasons(methods, emptyReport([0, 0, 0, 0, 0, 0, 0, 0], "branch"))).toEqual([0, 100, 0]);
    });

    it("keeps the general rules when a function entry has hits", async () => {
      const coverage = emptyReport([0, 0, 0, 0, 0, 0, 0, 0], "branch");
      const withHits = { ...coverage, functions: [{ ...coverage.functions[0]!, hits: 1 }] };
      expect(reasons(await parseSource(source), withHits)).toEqual(["counter_conflict", 100, "counter_conflict"]);
    });

    it("keeps every function N/A when a counter has no usable location", async () => {
      const coverage = emptyReport([0, 0, 0, 0, 0, 0, 0, 0], "branch");
      const unlocatable = { ...coverage, uncertainCounters: [{ type: "statement" as const, lines: null, hits: 0 }] };
      expect(reasons(await parseSource(source), unlocatable)).toEqual([
        "counter_conflict",
        "counter_conflict",
        "counter_conflict"
      ]);
    });

    it("keeps the general rules once any counter has hits", async () => {
      expect(reasons(await parseSource(source), emptyReport([0, 0, 0, 1, 0, 0, 0, 0], "branch"))).toEqual([
        "counter_conflict",
        100,
        "counter_conflict"
      ]);
    });

    it("keeps the general rules outside V8 reports", async () => {
      // An Istanbul report can lack the counters of a function that ran, for one under an ignore hint.
      const results = reasons(await parseSource(source), emptyReport([0, 0, 0, 0, 0, 0, 0, 0]));
      expect(results).not.toEqual([0, 100, 0]);
      expect(results[0]).toBe("statement_unattributed");
    });
  });

  it("reports N/A for a function without a call count and without any counter of its own", async () => {
    const source = `const KEY = "k";

export class Rates {
  count(): number {
    return 1;
  }

  [KEY] = (amount: number): number =>
    amount > 0 ? amount : 0;
}
`;
    const methods = await parseSource(source);
    const countSpan = { startLine: 4, startColumn: 2, endLine: 6, endColumn: 3 };
    expect(methods.map((method) => method.displayName)).toEqual(["Rates.count", "Rates[KEY]"]);

    expect(
      reasons(methods, {
        functions: [{ name: "count", span: countSpan, spanSource: "loc", wholeFunction: true }],
        statements: v8LineStatements(source, [1, 1, 1, 1, 1, 1, 1, 1, 1, 1]),
        branches: [{ span: countSpan, hits: [1], kind: "branch" }]
      })
    ).toEqual([100, "counter_conflict"]);
  });

  describe("the closing line of a function that continues past its range", () => {
    const source = `export class Widget {
  onClick = (
    count: number,
  ): number => {
    const doubled = count * 2;
    return doubled;
  };
}
`;
    const wholeSpan = { startLine: 2, startColumn: 12, endLine: 7, endColumn: 3 };
    const onClick = { name: "onClick", span: wholeSpan, spanSource: "loc" as const, wholeFunction: true as const };

    it("counts that line with the function's own call count", async () => {
      const methods = await parseSource(source);
      expect(methods[0]!.functionSpan).toEqual(wholeSpan);

      // The line "  };" carries the enclosing count; set to 0 here, it must not count against a function that ran.
      expect(
        reasons(methods, {
          functions: [onClick],
          statements: v8LineStatements(source, [1, 1, 1, 1, 1, 0, 0, 1]),
          branches: [{ span: wholeSpan, hits: [1], kind: "branch" }]
        })
      ).toEqual([66.66666666666666]);
    });

    it("drops that line for a function without a reported range", async () => {
      const methods = await parseSource(source);

      expect(
        reasons(methods, { functions: [onClick], statements: v8LineStatements(source, [1, 1, 0, 0, 0, 0, 1, 1]), branches: [] })
      ).toEqual([0]);
    });
  });

  it("leaves a line that extends past a one-line function to the code around it", async () => {
    const source = "function tiny(): number { return 1; } export const value = 2;\n";
    const methods = await parseSource(source);
    const tinySpan = { startLine: 1, startColumn: 0, endLine: 1, endColumn: source.indexOf("}") + 1 };

    const [coverage] = coverageForMethods(methods, {
      functions: [{ name: "tiny", span: tinySpan, spanSource: "loc", wholeFunction: true }],
      statements: [{ span: { startLine: 1, startColumn: 0, endLine: 1, endColumn: source.length - 1 }, hits: 1 }],
      branches: []
    });

    expect(coverage!.coverage.unknownReason).toBe("statement_unattributed");
  });
});
