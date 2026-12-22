import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { buildCoverageCommand } from "../src/coverage";
import { CoverageReportParseError, coverageForMethods, parseCoverageReport } from "../src/istanbul";
import { parseFileMethods } from "../src/parser";
import { createTempDir, disposeTempDir, writeProjectFiles } from "./testUtils";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map(disposeTempDir));
});

describe("coverage helpers", () => {
  it("builds npm vitest coverage commands", () => {
    expect(buildCoverageCommand("npm", "vitest", "C:/tmp")).toEqual({
      command: "npm",
      args: [
        "exec",
        "--no",
        "--",
        "vitest",
        "run",
        "--coverage.enabled=true",
        "--coverage.reporter=json",
        "--coverage.reporter=text",
        "--coverage.reportsDirectory=coverage"
      ],
      cwd: "C:/tmp",
      packageManager: "npm",
      testRunner: "vitest"
    });
  });

  it("builds yarn jest coverage commands", () => {
    expect(buildCoverageCommand("yarn", "jest", "C:/tmp")).toEqual({
      command: "yarn",
      args: [
        "jest",
        "--coverage",
        "--runInBand",
        "--coverageReporters=json",
        "--coverageReporters=text",
        "--coverageDirectory=coverage"
      ],
      cwd: "C:/tmp",
      packageManager: "yarn",
      testRunner: "jest"
    });
  });

  it("builds bun coverage commands through bun x", () => {
    expect(buildCoverageCommand("bun", "vitest", "C:/tmp")).toEqual({
      command: "bun",
      args: [
        "x",
        "vitest",
        "run",
        "--coverage.enabled=true",
        "--coverage.reporter=json",
        "--coverage.reporter=text",
        "--coverage.reportsDirectory=coverage"
      ],
      cwd: "C:/tmp",
      packageManager: "bun",
      testRunner: "vitest"
    });
    expect(buildCoverageCommand("bun", "jest", "C:/tmp").args).toEqual([
      "x",
      "jest",
      "--coverage",
      "--runInBand",
      "--coverageReporters=json",
      "--coverageReporters=text",
      "--coverageDirectory=coverage"
    ]);
  });

  it("builds custom coverage directory arguments from the expected report path", () => {
    expect(buildCoverageCommand("pnpm", "vitest", "C:/tmp", "custom-coverage/coverage-final.json").args).toContain(
      "--coverage.reportsDirectory=custom-coverage"
    );
    expect(buildCoverageCommand("pnpm", "jest", "C:/tmp", "custom-coverage/coverage-final.json").args).toContain(
      "--coverageDirectory=custom-coverage"
    );
  });

  it("throws a path-aware error for malformed coverage JSON", async () => {
    const projectRoot = await createTempDir("crap-coverage-");
    tempDirs.push(projectRoot);
    const reportPath = path.join(projectRoot, "coverage", "coverage-final.json");
    await writeProjectFiles(projectRoot, {
      "coverage/coverage-final.json": "{not-json"
    });

    await expect(parseCoverageReport(reportPath, projectRoot)).rejects.toThrow(CoverageReportParseError);
    await expect(parseCoverageReport(reportPath, projectRoot)).rejects.toThrow(
      `Coverage report at ${reportPath} could not be parsed:`
    );
  });

  it("ignores malformed entries and normalizes relative and absolute source paths", async () => {
    const projectRoot = await createTempDir("crap-coverage-");
    tempDirs.push(projectRoot);
    const absoluteSourcePath = path.join(projectRoot, "src", "absolute.ts");
    await writeProjectFiles(projectRoot, {
      "package.json": '{"name":"fixture","private":true}',
      "coverage/coverage-final.json": JSON.stringify({
        "src/fallback.ts": {
          statementMap: {},
          branchMap: {},
          fnMap: {},
          s: {},
          b: {},
          f: {}
        },
        "empty-path": {
          path: "",
          statementMap: {},
          branchMap: {},
          fnMap: {},
          s: {},
          b: {},
          f: {}
        },
        "absolute-key": {
          path: absoluteSourcePath,
          statementMap: {},
          branchMap: {},
          fnMap: {},
          s: {},
          b: {},
          f: {}
        },
        invalid: null
      })
    });

    const coverage = await parseCoverageReport(path.join(projectRoot, "coverage", "coverage-final.json"), projectRoot);
    const expectedPaths = [path.resolve(projectRoot, "src", "fallback.ts"), absoluteSourcePath].map((filePath) =>
      filePath.replace(/\\/g, "/").toLowerCase()
    );

    expect([...coverage.keys()].sort()).toEqual(expectedPaths.sort());
  });

  it("computes function coverage as the minimum of statement and branch coverage", async () => {
    const projectRoot = await createTempDir("crap-coverage-");
    tempDirs.push(projectRoot);
    await writeProjectFiles(projectRoot, {
      "package.json": '{"name":"fixture","private":true}',
      "src/sample.ts": `export function safe(value: number): number {
  return value + 1;
}

export function risky(flag: boolean): number {
  if (flag) {
    return 1;
  }
  throw new Error("boom");
}

export const trim = (value: string) => value.trim();
`,
      "coverage/coverage-final.json": JSON.stringify({
        "src/sample.ts": {
          path: "src/sample.ts",
          statementMap: {
            "0": {
              start: { line: 2, column: 2 },
              end: { line: 2, column: 19 }
            },
            "1": {
              start: { line: 7, column: 4 },
              end: { line: 7, column: 13 }
            },
            "2": {
              start: { line: 9, column: 2 },
              end: { line: 9, column: 26 }
            },
            "3": {
              start: { line: 12, column: 39 },
              end: { line: 12, column: 51 }
            }
          },
          fnMap: {},
          branchMap: {
            "0": {
              line: 6,
              type: "if",
              loc: {
                start: { line: 6, column: 2 },
                end: { line: 8, column: 3 }
              },
              locations: [
                {
                  start: { line: 6, column: 2 },
                  end: { line: 8, column: 3 }
                },
                {}
              ]
            }
          },
          s: {
            "0": 1,
            "1": 1,
            "2": 0,
            "3": 1
          },
          f: {},
          b: {
            "0": [1, 1]
          }
        }
      })
    });

    const filePath = path.join(projectRoot, "src", "sample.ts");
    const methods = await parseFileMethods(filePath);
    const coverageReport = await parseCoverageReport(
      path.join(projectRoot, "coverage", "coverage-final.json"),
      projectRoot
    );
    const methodCoverage = coverageForMethods(methods, [...coverageReport.values()][0]);

    expect(methodCoverage.map(summarizeMethodCoverage)).toEqual([
      {
        coverage: { percent: 100.0, status: "measured", reason: null },
        statement: { percent: 100.0, status: "measured", reason: null },
        branch: { percent: null, status: "structural_na", reason: null }
      },
      {
        coverage: { percent: 50.0, status: "measured", reason: null },
        statement: { percent: 50.0, status: "measured", reason: null },
        branch: { percent: 100.0, status: "measured", reason: null }
      },
      {
        coverage: { percent: 100.0, status: "measured", reason: null },
        statement: { percent: 100.0, status: "measured", reason: null },
        branch: { percent: null, status: "structural_na", reason: null }
      }
    ]);
  });

  it("keeps coverage unknown when expected statement or branch data cannot be attributed", async () => {
    const projectRoot = await createTempDir("crap-coverage-");
    tempDirs.push(projectRoot);
    await writeProjectFiles(projectRoot, {
      "package.json": '{"name":"fixture","private":true}',
      "src/sample.ts": `export function safe(value: number): number {
  return value + 1;
}

export function risky(flag: boolean): number {
  if (flag) {
    return 1;
  }
  throw new Error("boom");
}

export const trim = (value: string) => value.trim();
`
    });

    const methods = await parseFileMethods(path.join(projectRoot, "src", "sample.ts"));
    const methodCoverage = coverageForMethods(methods, {
      statements: [],
      branches: [],
      functions: []
    });

    expect(methodCoverage.map(summarizeMethodCoverage)).toEqual([
      {
        coverage: { percent: null, status: "unknown", reason: "statement_unattributed" },
        statement: { percent: null, status: "unknown", reason: "statement_unattributed" },
        branch: { percent: null, status: "structural_na", reason: null }
      },
      {
        coverage: { percent: null, status: "unknown", reason: "statement_unattributed" },
        statement: { percent: null, status: "unknown", reason: "statement_unattributed" },
        branch: { percent: null, status: "unknown", reason: "branch_unattributed" }
      },
      {
        coverage: { percent: null, status: "unknown", reason: "statement_unattributed" },
        statement: { percent: null, status: "unknown", reason: "statement_unattributed" },
        branch: { percent: null, status: "structural_na", reason: null }
      }
    ]);
  });

  it("preserves structural component statuses when file coverage is unavailable", async () => {
    const projectRoot = await createTempDir("crap-coverage-");
    tempDirs.push(projectRoot);
    await writeProjectFiles(projectRoot, {
      "package.json": '{"name":"fixture","private":true}',
      "src/sample.ts": `export function empty(): void {}

export function typeOnly(): void {
  type Local = { value: string };
  interface Shape { value: string }
}

export function branchy(flag: boolean): number {
  if (flag) {
    return 1;
  }
  return 0;
}
`
    });

    const methods = await parseFileMethods(path.join(projectRoot, "src", "sample.ts"));
    expect(coverageForMethods(methods, undefined, "missing_report").map(summarizeMethodCoverage)).toEqual([
      {
        coverage: { percent: null, status: "unknown", reason: "missing_report" },
        statement: { percent: null, status: "structural_na", reason: null },
        branch: { percent: null, status: "structural_na", reason: null }
      },
      {
        coverage: { percent: null, status: "unknown", reason: "missing_report" },
        statement: { percent: null, status: "structural_na", reason: null },
        branch: { percent: null, status: "structural_na", reason: null }
      },
      {
        coverage: { percent: null, status: "unknown", reason: "missing_report" },
        statement: { percent: null, status: "unknown", reason: "missing_report" },
        branch: { percent: null, status: "unknown", reason: "missing_report" }
      }
    ]);
  });

  it("keeps coverage unknown when a body is not provably structural N/A even if no statements were attributed", async () => {
    const projectRoot = await createTempDir("crap-coverage-");
    tempDirs.push(projectRoot);
    await writeProjectFiles(projectRoot, {
      "package.json": '{"name":"fixture","private":true}',
      "src/sample.ts": `export function empty(): void {}

export function typeOnly(): void {
  type Local = { value: string };
  interface Shape { value: string }
}

export function functionDeclOnly(): void {
  function inner() {}
}

export function classDeclOnly(): void {
  class Local {}
}

export function enumDeclOnly(): void {
  enum LocalEnum { A }
}
`
    });

    const methods = await parseFileMethods(path.join(projectRoot, "src", "sample.ts"));
    const methodCoverage = coverageForMethods(methods, {
      statements: [],
      branches: [],
      functions: []
    });
    const byName = new Map(methods.map((method, index) => [method.displayName, methodCoverage[index]]));

    expect(summarizeMethodCoverage(byName.get("empty")!)).toEqual({
      coverage: { percent: 100.0, status: "structural_na", reason: null },
      statement: { percent: null, status: "structural_na", reason: null },
      branch: { percent: null, status: "structural_na", reason: null }
    });
    expect(summarizeMethodCoverage(byName.get("typeOnly")!)).toEqual({
      coverage: { percent: 100.0, status: "structural_na", reason: null },
      statement: { percent: null, status: "structural_na", reason: null },
      branch: { percent: null, status: "structural_na", reason: null }
    });
    expect(summarizeMethodCoverage(byName.get("functionDeclOnly")!)).toEqual({
      coverage: { percent: null, status: "unknown", reason: "statement_unattributed" },
      statement: { percent: null, status: "unknown", reason: "statement_unattributed" },
      branch: { percent: null, status: "structural_na", reason: null }
    });
    expect(summarizeMethodCoverage(byName.get("classDeclOnly")!)).toEqual({
      coverage: { percent: null, status: "unknown", reason: "statement_unattributed" },
      statement: { percent: null, status: "unknown", reason: "statement_unattributed" },
      branch: { percent: null, status: "structural_na", reason: null }
    });
    expect(summarizeMethodCoverage(byName.get("enumDeclOnly")!)).toEqual({
      coverage: { percent: null, status: "unknown", reason: "statement_unattributed" },
      statement: { percent: null, status: "unknown", reason: "statement_unattributed" },
      branch: { percent: null, status: "structural_na", reason: null }
    });
  });

  it("uses measured statement coverage when branch counters cannot be attributed", async () => {
    const projectRoot = await createTempDir("crap-coverage-");
    tempDirs.push(projectRoot);
    await writeProjectFiles(projectRoot, {
      "package.json": '{"name":"fixture","private":true}',
      "src/sample.ts": `export function branchy(flag: boolean): number {
  if (flag) {
    return 1;
  }
  return 0;
}
`,
      "coverage/coverage-final.json": JSON.stringify({
        "src/sample.ts": {
          path: "src/sample.ts",
          statementMap: {
            "0": {
              start: { line: 3, column: 4 },
              end: { line: 3, column: 13 }
            },
            "1": {
              start: { line: 5, column: 2 },
              end: { line: 5, column: 11 }
            }
          },
          fnMap: {},
          branchMap: {},
          s: {
            "0": 1,
            "1": 1
          },
          f: {},
          b: {}
        }
      })
    });

    const methods = await parseFileMethods(path.join(projectRoot, "src", "sample.ts"));
    const coverageReport = await parseCoverageReport(
      path.join(projectRoot, "coverage", "coverage-final.json"),
      projectRoot
    );

    expect(coverageForMethods(methods, [...coverageReport.values()][0]).map(summarizeMethodCoverage)).toEqual([
      {
        coverage: { percent: 100.0, status: "measured", reason: null },
        statement: { percent: 100.0, status: "measured", reason: null },
        branch: { percent: null, status: "unknown", reason: "branch_unattributed" }
      }
    ]);
  });

  it("uses measured branch coverage when statement counters cannot be attributed", async () => {
    const projectRoot = await createTempDir("crap-coverage-");
    tempDirs.push(projectRoot);
    await writeProjectFiles(projectRoot, {
      "package.json": '{"name":"fixture","private":true}',
      "src/sample.ts": `export function branchy(flag: boolean): number {
  if (flag) {
    return 1;
  }
  return 0;
}
`
    });

    const methods = await parseFileMethods(path.join(projectRoot, "src", "sample.ts"));
    expect(
      coverageForMethods(methods, {
        statements: [],
        branches: [
          {
            span: { startLine: 2, startColumn: 2, endLine: 4, endColumn: 3 },
            hits: [1, 0]
          }
        ],
        functions: []
      }).map(summarizeMethodCoverage)
    ).toEqual([
      {
        coverage: { percent: 50.0, status: "measured", reason: null },
        statement: { percent: null, status: "unknown", reason: "statement_unattributed" },
        branch: { percent: 50.0, status: "measured", reason: null }
      }
    ]);
  });

  it("accepts exact fnMap matches during attribution", async () => {
    const projectRoot = await createTempDir("crap-coverage-");
    tempDirs.push(projectRoot);
    await writeProjectFiles(projectRoot, {
      "package.json": '{"name":"fixture","private":true}',
      "src/sample.ts": `export function exact(flag: boolean): number {
  if (flag) {
    return 1;
  }
  return 0;
}
`
    });

    const methods = await parseFileMethods(path.join(projectRoot, "src", "sample.ts"));
    const [method] = methods;
    expect(
      coverageForMethods(methods, {
        statements: [
          { span: { startLine: 3, startColumn: 4, endLine: 3, endColumn: 13 }, hits: 1 },
          { span: { startLine: 5, startColumn: 2, endLine: 5, endColumn: 11 }, hits: 1 }
        ],
        branches: [
          {
            span: { startLine: 2, startColumn: 2, endLine: 4, endColumn: 3 },
            hits: [1, 1]
          }
        ],
        functions: [{ span: method.bodySpan }]
      }).map(summarizeMethodCoverage)
    ).toEqual([
      {
        coverage: { percent: 100.0, status: "measured", reason: null },
        statement: { percent: 100.0, status: "measured", reason: null },
        branch: { percent: 100.0, status: "measured", reason: null }
      }
    ]);
  });

  it("keeps attributing counters at the start of a whole-function fnMap span to that function", async () => {
    const projectRoot = await createTempDir("crap-coverage-");
    tempDirs.push(projectRoot);
    await writeProjectFiles(projectRoot, {
      "package.json": '{"name":"fixture","private":true}',
      "src/sample.ts": `export function drift(flag: boolean): number {
  if (flag) {
    return 1;
  }
  return 0;
}
`
    });

    const methods = await parseFileMethods(path.join(projectRoot, "src", "sample.ts"));
    expect(
      coverageForMethods(methods, {
        statements: [
          { span: { startLine: 3, startColumn: 4, endLine: 3, endColumn: 13 }, hits: 1 },
          { span: { startLine: 5, startColumn: 2, endLine: 5, endColumn: 11 }, hits: 1 }
        ],
        branches: [
          {
            span: { startLine: 1, startColumn: 0, endLine: 4, endColumn: 3 },
            hits: [1, 1]
          }
        ],
        functions: [{ span: { startLine: 1, startColumn: 0, endLine: 6, endColumn: 1 }, wholeFunction: true }]
      }).map(summarizeMethodCoverage)
    ).toEqual([
      {
        coverage: { percent: 100.0, status: "measured", reason: null },
        statement: { percent: 100.0, status: "measured", reason: null },
        branch: { percent: 100.0, status: "measured", reason: null }
      }
    ]);
  });

  it("reports counter_conflict when the matched fnMap span claims a branch that starts before the body", async () => {
    const projectRoot = await createTempDir("crap-coverage-");
    tempDirs.push(projectRoot);
    await writeProjectFiles(projectRoot, {
      "package.json": '{"name":"fixture","private":true}',
      "src/sample.ts": `export function drift(flag: boolean): number {
  if (flag) {
    return 1;
  }
  return 0;
}
`
    });

    const methods = await parseFileMethods(path.join(projectRoot, "src", "sample.ts"));
    expect(
      coverageForMethods(methods, {
        statements: [
          { span: { startLine: 3, startColumn: 4, endLine: 3, endColumn: 13 }, hits: 1 },
          { span: { startLine: 5, startColumn: 2, endLine: 5, endColumn: 11 }, hits: 1 }
        ],
        branches: [
          {
            span: { startLine: 1, startColumn: 0, endLine: 4, endColumn: 3 },
            hits: [1, 1]
          }
        ],
        functions: [{ span: { startLine: 1, startColumn: 0, endLine: 6, endColumn: 1 } }]
      }).map(summarizeMethodCoverage)
    ).toEqual([
      {
        coverage: { percent: null, status: "unknown", reason: "counter_conflict" },
        statement: { percent: null, status: "unknown", reason: "counter_conflict" },
        branch: { percent: null, status: "unknown", reason: "counter_conflict" }
      }
    ]);
  });

  it.each(["deduped", "deduped_2"])("canonicalizes duplicate fnMap variants named %s", async (variantName) => {
    const projectRoot = await createTempDir("crap-coverage-");
    tempDirs.push(projectRoot);
    await writeProjectFiles(projectRoot, {
      "package.json": '{"name":"fixture","private":true}',
      "src/sample.ts": `export function deduped(flag: boolean): number
{
  if (flag) {
    return 1;
  }
  return 0;
}
`
    });

    const methods = await parseFileMethods(path.join(projectRoot, "src", "sample.ts"));
    await writeProjectFiles(projectRoot, {
      "coverage/coverage-final.json": JSON.stringify({
        "src/sample.ts": {
          path: "src/sample.ts",
          statementMap: {
            "0": {
              start: { line: 4, column: 4 },
              end: { line: 4, column: 13 }
            },
            "1": {
              start: { line: 6, column: 2 },
              end: { line: 6, column: 11 }
            }
          },
          fnMap: {
            "0": {
              name: "deduped",
              decl: {
                start: { line: 1, column: 0 },
                end: { line: 1, column: 15 }
              },
              loc: {
                start: { line: 2, column: 0 },
                end: { line: 7, column: variantName === "deduped" ? 1 : null }
              }
            },
            "1": {
              name: variantName,
              decl: {
                start: { line: 1, column: 0 },
                end: { line: 1, column: 15 }
              },
              loc: {
                start: { line: variantName === "deduped" ? 1 : 2, column: 0 },
                end: { line: 7, column: null }
              }
            }
          },
          branchMap: {
            "0": {
              line: 3,
              type: "if",
              loc: {
                start: { line: 3, column: 2 },
                end: { line: 5, column: 3 }
              },
              locations: [
                {
                  start: { line: 3, column: 2 },
                  end: { line: 5, column: 3 }
                },
                {}
              ]
            }
          },
          s: {
            "0": 1,
            "1": 1
          },
          f: {},
          b: {
            "0": [1, 1]
          }
        }
      })
    });

    const coverageReport = await parseCoverageReport(
      path.join(projectRoot, "coverage", "coverage-final.json"),
      projectRoot
    );

    expect(coverageForMethods(methods, [...coverageReport.values()][0]).map(summarizeMethodCoverage)).toEqual([
      {
        coverage: { percent: 100.0, status: "measured", reason: null },
        statement: { percent: 100.0, status: "measured", reason: null },
        branch: { percent: 100.0, status: "measured", reason: null }
      }
    ]);
  });

  it("keeps different functions separate when declaration columns are unknown", async () => {
    const projectRoot = await createTempDir("crap-coverage-");
    tempDirs.push(projectRoot);
    await writeProjectFiles(projectRoot, {
      "coverage/coverage-final.json": JSON.stringify({
        "src/sample.ts": {
          path: "src/sample.ts",
          statementMap: {},
          s: {},
          branchMap: {},
          b: {},
          fnMap: {
            "0": {
              name: "first",
              decl: { start: { line: 1, column: null } },
              loc: { start: { line: 1, column: 0 }, end: { line: 3, column: 1 } }
            },
            "1": {
              name: "first_2",
              decl: { start: { line: 1, column: null } },
              loc: { start: { line: 1, column: 20 }, end: { line: 3, column: 1 } }
            }
          }
        }
      })
    });
    const coverageReport = await parseCoverageReport(
      path.join(projectRoot, "coverage", "coverage-final.json"),
      projectRoot
    );

    expect([...coverageReport.values()][0]?.functions.map((entry) => entry.name)).toEqual(["first", "first_2"]);
  });

  it("matches fnMap coverage when the function location stops before the closing brace line", async () => {
    const projectRoot = await createTempDir("crap-coverage-");
    tempDirs.push(projectRoot);
    await writeProjectFiles(projectRoot, {
      "package.json": '{"name":"fixture","private":true}',
      "src/sample.ts": `export function finalize(values: string[]): string[]
{
  if (values.length === 0) {
    return ["default"];
  }
  return values;
}
`
    });

    const methods = await parseFileMethods(path.join(projectRoot, "src", "sample.ts"));
    const [method] = methods;
    expect(
      coverageForMethods(methods, {
        statements: [
          { span: { startLine: 4, startColumn: 4, endLine: 4, endColumn: 22 }, hits: 1 },
          { span: { startLine: 6, startColumn: 2, endLine: 6, endColumn: 15 }, hits: 1 }
        ],
        branches: [
          {
            span: { startLine: 3, startColumn: 2, endLine: 5, endColumn: 3 },
            hits: [1, 1]
          }
        ],
        functions: [
          {
            name: "finalize",
            declarationStart: { line: 1, column: 0 },
            span: {
              startLine: method.bodySpan.startLine,
              startColumn: method.bodySpan.startColumn,
              endLine: method.bodySpan.endLine - 1,
              endColumn: Number.MAX_SAFE_INTEGER
            },
            spanSource: "loc"
          }
        ]
      }).map(summarizeMethodCoverage)
    ).toEqual([
      {
        coverage: { percent: 100.0, status: "measured", reason: null },
        statement: { percent: 100.0, status: "measured", reason: null },
        branch: { percent: 100.0, status: "measured", reason: null }
      }
    ]);
  });

  it("preserves fnMap conflicts for genuinely competing function candidates", async () => {
    const projectRoot = await createTempDir("crap-coverage-");
    tempDirs.push(projectRoot);
    await writeProjectFiles(projectRoot, {
      "package.json": '{"name":"fixture","private":true}',
      "src/sample.ts": `export function conflict(flag: boolean): number
{
  if (flag) {
    return 1;
  }
  return 0;
}
`
    });

    const methods = await parseFileMethods(path.join(projectRoot, "src", "sample.ts"));
    expect(
      coverageForMethods(methods, {
        statements: [
          { span: { startLine: 4, startColumn: 4, endLine: 4, endColumn: 13 }, hits: 1 },
          { span: { startLine: 6, startColumn: 2, endLine: 6, endColumn: 11 }, hits: 1 }
        ],
        branches: [
          {
            span: { startLine: 3, startColumn: 2, endLine: 5, endColumn: 3 },
            hits: [1, 1]
          }
        ],
        functions: [
          {
            name: "conflict",
            declarationStart: { line: 1, column: 0 },
            span: { startLine: 1, startColumn: 0, endLine: 7, endColumn: 1 },
            spanSource: "loc"
          },
          {
            name: "conflict_alt",
            declarationStart: { line: 1, column: 1 },
            span: { startLine: 1, startColumn: 1, endLine: 7, endColumn: 2 },
            spanSource: "loc"
          }
        ]
      }).map(summarizeMethodCoverage)
    ).toEqual([
      {
        coverage: { percent: null, status: "unknown", reason: "fnmap_conflict" },
        statement: { percent: null, status: "unknown", reason: "fnmap_conflict" },
        branch: { percent: null, status: "unknown", reason: "fnmap_conflict" }
      }
    ]);
  });

  it("uses containing fnMap entries when the method body is nested inside a wider function span", async () => {
    const projectRoot = await createTempDir("crap-coverage-");
    tempDirs.push(projectRoot);
    await writeProjectFiles(projectRoot, {
      "package.json": '{"name":"fixture","private":true}',
      "src/sample.ts": `export function wrapped(flag: boolean): number {
  if (flag) {
    return 1;
  }
  return 0;
}
`
    });

    const methods = await parseFileMethods(path.join(projectRoot, "src", "sample.ts"));
    expect(
      coverageForMethods(methods, {
        statements: [
          { span: { startLine: 3, startColumn: 4, endLine: 3, endColumn: 13 }, hits: 1 },
          { span: { startLine: 5, startColumn: 2, endLine: 5, endColumn: 11 }, hits: 1 }
        ],
        branches: [
          {
            span: { startLine: 2, startColumn: 2, endLine: 4, endColumn: 3 },
            hits: [1, 1]
          }
        ],
        functions: [
          {
            name: "wrapped",
            declarationStart: { line: 1, column: 0 },
            span: { startLine: 1, startColumn: 0, endLine: 6, endColumn: 1 },
            spanSource: "loc"
          }
        ]
      }).map(summarizeMethodCoverage)
    ).toEqual([
      {
        coverage: { percent: 100.0, status: "measured", reason: null },
        statement: { percent: 100.0, status: "measured", reason: null },
        branch: { percent: 100.0, status: "measured", reason: null }
      }
    ]);
  });

  it("falls back to declaration-line matches when fnMap spans stop before trailing closing braces", async () => {
    const projectRoot = await createTempDir("crap-coverage-");
    tempDirs.push(projectRoot);
    await writeProjectFiles(projectRoot, {
      "package.json": '{"name":"fixture","private":true}',
      "src/sample.ts": `export function branchy(mode: "a" | "b"): number {
  switch (mode) {
    case "a":
      return 1;
    default:
      return 0;
  }
}
`
    });

    const methods = await parseFileMethods(path.join(projectRoot, "src", "sample.ts"));
    expect(
      coverageForMethods(methods, {
        statements: [
          { span: { startLine: 4, startColumn: 6, endLine: 4, endColumn: 15 }, hits: 1 },
          { span: { startLine: 6, startColumn: 6, endLine: 6, endColumn: 15 }, hits: 1 }
        ],
        branches: [
          {
            span: { startLine: 2, startColumn: 2, endLine: 6, endColumn: 3 },
            hits: [1, 1]
          }
        ],
        functions: [
          {
            name: "branchy",
            declarationStart: { line: 1, column: 0 },
            span: { startLine: 2, startColumn: 2, endLine: 6, endColumn: Number.MAX_SAFE_INTEGER },
            spanSource: "loc"
          }
        ]
      }).map(summarizeMethodCoverage)
    ).toEqual([
      {
        coverage: { percent: 100.0, status: "measured", reason: null },
        statement: { percent: 100.0, status: "measured", reason: null },
        branch: { percent: 100.0, status: "measured", reason: null }
      }
    ]);
  });

  it("treats unmatched fnMap entries as plain unattributed coverage instead of fnMap conflicts", async () => {
    const projectRoot = await createTempDir("crap-coverage-");
    tempDirs.push(projectRoot);
    await writeProjectFiles(projectRoot, {
      "package.json": '{"name":"fixture","private":true}',
      "src/sample.ts": `export function unmatched(flag: boolean): number {
  if (flag) {
    return 1;
  }
  return 0;
}
`
    });

    const methods = await parseFileMethods(path.join(projectRoot, "src", "sample.ts"));
    expect(
      coverageForMethods(methods, {
        statements: [],
        branches: [],
        functions: [
          {
            name: "different",
            declarationStart: { line: 10, column: 0 },
            span: { startLine: 10, startColumn: 0, endLine: 12, endColumn: Number.MAX_SAFE_INTEGER },
            spanSource: "loc"
          }
        ]
      }).map(summarizeMethodCoverage)
    ).toEqual([
      {
        coverage: { percent: null, status: "unknown", reason: "statement_unattributed" },
        statement: { percent: null, status: "unknown", reason: "statement_unattributed" },
        branch: { percent: null, status: "unknown", reason: "branch_unattributed" }
      }
    ]);
  });

  it("normalizes indented closing-brace lines even when the brace column is greater than one", async () => {
    const projectRoot = await createTempDir("crap-coverage-");
    tempDirs.push(projectRoot);
    await writeProjectFiles(projectRoot, {
      "package.json": '{"name":"fixture","private":true}',
      "src/sample.ts": `class Example {
  render(flag: boolean): number {
    if (flag) {
      return 1;
    }
    return 0;
  }
}
`
    });

    const methods = await parseFileMethods(path.join(projectRoot, "src", "sample.ts"));
    expect(
      coverageForMethods(methods, {
        statements: [
          { span: { startLine: 4, startColumn: 6, endLine: 4, endColumn: 15 }, hits: 1 },
          { span: { startLine: 6, startColumn: 4, endLine: 6, endColumn: 13 }, hits: 1 }
        ],
        branches: [
          {
            span: { startLine: 3, startColumn: 4, endLine: 5, endColumn: 5 },
            hits: [1, 1]
          }
        ],
        functions: [
          {
            span: { startLine: 2, startColumn: 29, endLine: 6, endColumn: Number.MAX_SAFE_INTEGER },
            spanSource: "loc"
          }
        ]
      }).map(summarizeMethodCoverage)
    ).toEqual([
      {
        coverage: { percent: 100.0, status: "measured", reason: null },
        statement: { percent: 100.0, status: "measured", reason: null },
        branch: { percent: 100.0, status: "measured", reason: null }
      }
    ]);
  });

  it("reports counter_conflict when the matched fnMap span ends before a counter of the body", async () => {
    const projectRoot = await createTempDir("crap-coverage-");
    tempDirs.push(projectRoot);
    await writeProjectFiles(projectRoot, {
      "package.json": '{"name":"fixture","private":true}',
      "src/sample.ts": `class Example {
  render(flag: boolean): number {
    if (flag) {
      return 1;
    }
    return 0;
  }
}
`
    });

    const methods = await parseFileMethods(path.join(projectRoot, "src", "sample.ts"));
    expect(
      coverageForMethods(methods, {
        statements: [
          { span: { startLine: 4, startColumn: 6, endLine: 4, endColumn: 15 }, hits: 1 },
          { span: { startLine: 6, startColumn: 4, endLine: 6, endColumn: 13 }, hits: 1 }
        ],
        branches: [
          {
            span: { startLine: 3, startColumn: 4, endLine: 5, endColumn: 5 },
            hits: [1, 1]
          }
        ],
        functions: [
          {
            span: { startLine: 2, startColumn: 29, endLine: 5, endColumn: Number.MAX_SAFE_INTEGER },
            spanSource: "loc"
          }
        ]
      }).map(summarizeMethodCoverage)
    ).toEqual([
      {
        coverage: { percent: null, status: "unknown", reason: "counter_conflict" },
        statement: { percent: null, status: "unknown", reason: "counter_conflict" },
        branch: { percent: null, status: "unknown", reason: "counter_conflict" }
      }
    ]);
  });

  it("rejects line-aligned fnMap matches when the columns do not overlap", async () => {
    const projectRoot = await createTempDir("crap-coverage-");
    tempDirs.push(projectRoot);
    await writeProjectFiles(projectRoot, {
      "package.json": '{"name":"fixture","private":true}',
      "src/sample.ts": `export const trim = (value: string) => value.trim();
`
    });

    const methods = await parseFileMethods(path.join(projectRoot, "src", "sample.ts"));
    expect(
      coverageForMethods(methods, {
        statements: [{ span: { startLine: 1, startColumn: 39, endLine: 1, endColumn: 51 }, hits: 1 }],
        branches: [],
        functions: [{ span: { startLine: 1, startColumn: 0, endLine: 1, endColumn: 10 } }]
      }).map(summarizeMethodCoverage)
    ).toEqual([
      {
        coverage: { percent: null, status: "unknown", reason: "counter_conflict" },
        statement: { percent: null, status: "unknown", reason: "counter_conflict" },
        branch: { percent: null, status: "structural_na", reason: null }
      }
    ]);
  });

  it("parses fallback branch and function spans and deduplicates hits conservatively", async () => {
    const projectRoot = await createTempDir("crap-coverage-");
    tempDirs.push(projectRoot);
    await writeProjectFiles(projectRoot, {
      "package.json": '{"name":"fixture","private":true}',
      "coverage/coverage-final.json": JSON.stringify({
        "src/sample.ts": {
          path: "src/sample.ts",
          statementMap: {
            "0": {
              start: { line: 2, column: 2 },
              end: { line: 2, column: 19 }
            },
            "1": {
              start: { line: 2, column: 2 },
              end: { line: 2, column: 19 }
            }
          },
          branchMap: {
            "0": {
              line: 3,
              locations: [
                {
                  start: { line: 3, column: 2 },
                  end: { line: 5, column: 3 }
                }
              ]
            },
            "1": {
              loc: {
                start: { line: 3, column: 2 },
                end: { line: 5, column: 3 }
              }
            }
          },
          fnMap: {
            "0": {
              decl: {
                start: { line: 1, column: 0 },
                end: { line: 6, column: 1 }
              }
            },
            "1": {
              line: 1
            }
          },
          s: {
            "0": 1,
            "1": 3
          },
          b: {
            "0": [1, 0],
            "1": [0, 2, 4]
          },
          f: {}
        }
      })
    });

    const [fileCoverage] = (
      await parseCoverageReport(path.join(projectRoot, "coverage", "coverage-final.json"), projectRoot)
    ).values();
    expect(fileCoverage.statements).toEqual([
      {
        span: {
          startLine: 2,
          startColumn: 2,
          endLine: 2,
          endColumn: 19
        },
        hits: 3
      }
    ]);
    expect(fileCoverage.branches).toEqual([
      {
        span: {
          startLine: 3,
          startColumn: 2,
          endLine: 5,
          endColumn: 3
        },
        hits: [1, 2, 4]
      }
    ]);
    expect(fileCoverage.functions).toEqual([
      {
        span: {
          startLine: 1,
          startColumn: 0,
          endLine: 6,
          endColumn: 1
        },
        declarationStart: {
          line: 1,
          column: 0
        },
        spanSource: "decl"
      },
      {
        span: {
          startLine: 1,
          startColumn: 0,
          endLine: 1,
          endColumn: Number.MAX_SAFE_INTEGER
        },
        spanSource: "line"
      }
    ]);
  });

  it("rejects non-integer source positions while preserving finite hit counts", async () => {
    const projectRoot = await createTempDir("crap-coverage-");
    tempDirs.push(projectRoot);
    await writeProjectFiles(projectRoot, {
      "package.json": '{"name":"fixture","private":true}',
      "coverage/coverage-final.json": JSON.stringify({
        "src/sample.ts": {
          path: "src/sample.ts",
          statementMap: {
            "0": {
              start: { line: 2, column: 2 },
              end: { line: 2, column: 19 }
            },
            "1": {
              start: { line: 3.5, column: 2 },
              end: { line: 3, column: 19 }
            },
            "2": {
              start: { line: 4, column: -2 },
              end: { line: 4, column: 19 }
            }
          },
          branchMap: {
            "0": {
              line: 6,
              locations: [
                {
                  start: { line: 6, column: 2 },
                  end: { line: 8, column: 3 }
                }
              ]
            },
            "1": {
              line: 6.5
            }
          },
          fnMap: {
            "0": {
              line: 1
            },
            "1": {
              line: -1
            },
            "2": {
              decl: {
                start: { line: 1, column: -2 },
                end: { line: 6, column: 1 }
              }
            }
          },
          s: {
            "0": 1.5,
            "1": 2,
            "2": 3
          },
          b: {
            "0": [1, 0.5],
            "1": [2]
          },
          f: {}
        }
      })
    });

    const [fileCoverage] = (
      await parseCoverageReport(path.join(projectRoot, "coverage", "coverage-final.json"), projectRoot)
    ).values();

    expect(fileCoverage.statements).toEqual([
      {
        span: {
          startLine: 2,
          startColumn: 2,
          endLine: 2,
          endColumn: 19
        },
        hits: 1.5
      }
    ]);
    expect(fileCoverage.branches).toEqual([
      {
        span: {
          startLine: 6,
          startColumn: 2,
          endLine: 8,
          endColumn: 3
        },
        hits: [1, 0.5]
      }
    ]);
    expect(fileCoverage.uncertainCounters).toEqual([
      { type: "statement", lines: null, hits: 2 },
      { type: "statement", lines: { startLine: 4, endLine: 4 }, hits: 3 },
      { type: "branch", lines: null, hits: [2] }
    ]);
    expect(fileCoverage.functions).toEqual([
      {
        declarationStart: undefined,
        span: {
          startLine: 1,
          startColumn: 0,
          endLine: 1,
          endColumn: Number.MAX_SAFE_INTEGER
        },
        spanSource: "line"
      }
    ]);
  });

  it("rejects reversed source spans instead of preserving silently unattributable coverage", async () => {
    const projectRoot = await createTempDir("crap-coverage-");
    tempDirs.push(projectRoot);
    await writeProjectFiles(projectRoot, {
      "package.json": '{"name":"fixture","private":true}',
      "coverage/coverage-final.json": JSON.stringify({
        "src/sample.ts": {
          path: "src/sample.ts",
          statementMap: {
            "0": {
              start: { line: 4, column: 6 },
              end: { line: 4, column: 5 }
            }
          },
          branchMap: {
            "0": {
              loc: {
                start: { line: 6, column: 4 },
                end: { line: 5, column: 8 }
              }
            }
          },
          fnMap: {
            "0": {
              loc: {
                start: { line: 8, column: 2 },
                end: { line: 7, column: 9 }
              }
            }
          },
          s: {
            "0": 1
          },
          b: {
            "0": [1]
          },
          f: {}
        }
      })
    });

    const [fileCoverage] = (
      await parseCoverageReport(path.join(projectRoot, "coverage", "coverage-final.json"), projectRoot)
    ).values();

    expect(fileCoverage.statements).toEqual([]);
    expect(fileCoverage.branches).toEqual([]);
    expect(fileCoverage.functions).toEqual([]);
    expect(fileCoverage.uncertainCounters).toEqual([
      { type: "statement", lines: { startLine: 4, endLine: 4 }, hits: 1 },
      { type: "branch", lines: null, hits: [1] }
    ]);
  });

  it("prefers the most specific loc span when duplicate fnMap entries share an identity", async () => {
    const projectRoot = await createTempDir("crap-coverage-");
    tempDirs.push(projectRoot);
    await writeProjectFiles(projectRoot, {
      "package.json": '{"name":"fixture","private":true}',
      "coverage/coverage-final.json": JSON.stringify({
        "src/sample.ts": {
          path: "src/sample.ts",
          statementMap: {},
          branchMap: {},
          fnMap: {
            "0": {
              name: "preferLoc",
              decl: {
                start: { line: 1, column: 0 },
                end: { line: 1, column: 18 }
              },
              loc: {
                start: { line: 2, column: 0 },
                end: { line: 6, column: 1 }
              }
            },
            "1": {
              name: "preferLoc",
              decl: {
                start: { line: 1, column: 0 },
                end: { line: 1, column: 18 }
              }
            },
            "2": {
              name: "preferLoc",
              decl: {
                start: { line: 1, column: 0 },
                end: { line: 1, column: 18 }
              },
              loc: {
                start: { line: 3, column: 0 },
                end: { line: 5, column: 1 }
              }
            }
          },
          s: {},
          b: {},
          f: {}
        }
      })
    });

    const [fileCoverage] = (
      await parseCoverageReport(path.join(projectRoot, "coverage", "coverage-final.json"), projectRoot)
    ).values();

    expect(fileCoverage.functions).toEqual([
      {
        name: "preferLoc",
        declarationStart: {
          line: 1,
          column: 0
        },
        span: {
          startLine: 3,
          startColumn: 0,
          endLine: 5,
          endColumn: 1
        },
        spanSource: "loc"
      }
    ]);
  });
});

function summarizeMethodCoverage(coverage: {
  coverage: { percent: number | null; status: string; unknownReason: string | null };
  statementCoverage: { percent: number | null; status: string; unknownReason: string | null };
  branchCoverage: { percent: number | null; status: string; unknownReason: string | null };
}): {
  coverage: { percent: number | null; status: string; reason: string | null };
  statement: { percent: number | null; status: string; reason: string | null };
  branch: { percent: number | null; status: string; reason: string | null };
} {
  return {
    coverage: summarizeMetric(coverage.coverage),
    statement: summarizeMetric(coverage.statementCoverage),
    branch: summarizeMetric(coverage.branchCoverage)
  };
}

function summarizeMetric(metric: { percent: number | null; status: string; unknownReason: string | null }): {
  percent: number | null;
  status: string;
  reason: string | null;
} {
  return {
    percent: metric.percent === null ? null : Number(metric.percent.toFixed(1)),
    status: metric.status,
    reason: metric.unknownReason
  };
}
