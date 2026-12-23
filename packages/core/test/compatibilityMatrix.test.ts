import { readFileSync } from "node:fs";
import { readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { analyzeProject } from "../src/analyzeProject";
import { calculateCrapScore, coverageForMethods, parseCoverageReport, parseFileMethods } from "../src/index";
import type { MethodMetrics } from "../src/types";
import { copyFixture, disposeTempDir, repoPath } from "./testUtils";

interface ExpectedMetric {
  name: string;
  coverage: number | null;
  /** Hand-computed CRAP score, compared at three decimals. */
  crapScore?: number | null;
  unknownReason?: string | null;
  complexity?: number;
  statementCoverage?: number | null;
  /** Tells an excluded branch counter (`structural_na`) from a counted one that was hit (`measured`). */
  branchStatus?: string;
}

interface CompatibilityCase {
  name: string;
  fixture: string;
  pathMode?: "relative" | "absolute";
  /** The hand calculation behind the expectations; documentation only. */
  notes?: string[];
  expectedWarnings?: string[];
  expectedSelectedFiles?: string[];
  expectedThresholdExceeded?: boolean;
  expectedMetrics: ExpectedMetric[];
}

// File matching by suffix and across workspace packages exists only in analyzeProject.
const ANALYZE_PROJECT_ONLY_FIXTURES = new Set(["workspace-project", "compatibility-matrix/ambiguous-suffix-coverage"]);

interface IstanbulBranches {
  branchMap: Record<string, { type: string; loc: { start: { line: number; column: number } } }>;
  b: Record<string, number[]>;
}

interface CompatibilityMatrix {
  cases: CompatibilityCase[];
}

const tempDirs: string[] = [];
const matrix = JSON.parse(
  readFileSync(repoPath("tests", "fixtures", "compatibility-matrix", "matrix.json"), "utf8")
) as CompatibilityMatrix;

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map(disposeTempDir));
});

describe("compatibility matrix", () => {
  for (const testCase of matrix.cases) {
    it(`verifies ${testCase.name}`, async () => {
      const projectRoot = await copyFixture(testCase.fixture);
      tempDirs.push(projectRoot);
      await applyCoveragePathMode(projectRoot, testCase);

      const result = await analyzeProject({
        projectRoot,
        coverageMode: "existing-only"
      });

      expect(result.warnings).toEqual(testCase.expectedWarnings ?? []);

      if (testCase.expectedSelectedFiles) {
        expect(result.selectedFiles.map((file) => path.relative(projectRoot, file).replace(/\\/g, "/"))).toEqual(
          testCase.expectedSelectedFiles
        );
      }

      expect(
        result.metrics.map((metric, index) => toComparableMetric(metric, testCase.expectedMetrics[index]))
      ).toEqual(testCase.expectedMetrics);

      if (testCase.expectedThresholdExceeded !== undefined) {
        expect(result.thresholdExceeded).toBe(testCase.expectedThresholdExceeded);
      }
    });
  }
});

describe("parameter-defaults fixture", () => {
  it("reports whether each default was used, so excluding the counters is what the matrix case verifies", () => {
    const fixture = (...segments: string[]): string =>
      readFileSync(repoPath("tests", "fixtures", "compatibility-matrix", "parameter-defaults", ...segments), "utf8");
    const sourceLines = fixture("src", "sample.ts").split(/\r?\n/);
    const report = JSON.parse(fixture("coverage", "coverage-final.json")) as Record<string, IstanbulBranches>;
    const { branchMap, b } = report["src/sample.ts"]!;

    const hitsByName = Object.entries(branchMap).map(([id, { type, loc }]) => {
      const name = /^\w+/.exec(sourceLines[loc.start.line - 1]!.slice(loc.start.column))?.[0];
      return [name, type, b[id]];
    });

    expect(hitsByName).toEqual([
      ["topSimpleUsed", "default-arg", [1]],
      ["topSimpleUnused", "default-arg", [0]],
      ["topDestructuredUsed", "default-arg", [1]],
      ["topDestructuredUnused", "default-arg", [0]],
      ["nestedSimpleUsed", "default-arg", [1]],
      ["nestedSimpleUnused", "default-arg", [0]],
      ["nestedDestructuredUsed", "default-arg", [1]],
      ["nestedDestructuredUnused", "default-arg", [0]],
      ["bodyUnused", "default-arg", [0]]
    ]);
  });
});

describe("public API parity", () => {
  for (const testCase of matrix.cases.filter((candidate) => !ANALYZE_PROJECT_ONLY_FIXTURES.has(candidate.fixture))) {
    it(`attributes ${testCase.name} like analyzeProject`, async () => {
      const projectRoot = await copyFixture(testCase.fixture);
      tempDirs.push(projectRoot);

      const result = await analyzeProject({
        projectRoot,
        coverageMode: "existing-only"
      });
      const sourceFiles = await listSourceFiles(path.join(projectRoot, "src"));
      expect(sourceFiles).toHaveLength(1);
      const methods = await parseFileMethods(sourceFiles[0]!);
      const report = await parseCoverageReport(path.join(projectRoot, "coverage", "coverage-final.json"), projectRoot);
      expect(report.size).toBeLessThanOrEqual(1);
      const coverage = coverageForMethods(methods, [...report.values()][0]);

      expect(
        methods.map((method, index) => ({
          name: method.displayName,
          coverage: coverage[index]!.coverage.percent,
          unknownReason: coverage[index]!.coverage.unknownReason,
          crapScore: calculateCrapScore(method.complexity, coverage[index]!.coverage.percent)
        }))
      ).toEqual(
        result.metrics.map((metric) => ({
          name: metric.displayName,
          coverage: metric.coveragePercent,
          unknownReason: metric.coverage.unknownReason,
          crapScore: metric.crapScore
        }))
      );
    });
  }
});

function toComparableMetric(metric: MethodMetrics, expected: ExpectedMetric | undefined): ExpectedMetric {
  return {
    name: metric.displayName,
    coverage: metric.coveragePercent === null ? null : Number(metric.coveragePercent.toFixed(1)),
    ...(expected && "crapScore" in expected
      ? { crapScore: metric.crapScore === null ? null : Number(metric.crapScore.toFixed(3)) }
      : {}),
    ...(expected && "unknownReason" in expected ? { unknownReason: metric.coverage.unknownReason } : {}),
    ...(expected && "complexity" in expected ? { complexity: metric.complexity } : {}),
    ...(expected && "statementCoverage" in expected ? { statementCoverage: metric.statementCoverage.percent } : {}),
    ...(expected && "branchStatus" in expected ? { branchStatus: metric.branchCoverage.status } : {})
  };
}

async function listSourceFiles(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile() && /\.tsx?$/.test(entry.name))
    .map((entry) => path.join(entry.parentPath, entry.name));
}

async function applyCoveragePathMode(projectRoot: string, testCase: CompatibilityCase): Promise<void> {
  if (testCase.pathMode !== "absolute") {
    return;
  }

  const reportPath = path.join(projectRoot, "coverage", "coverage-final.json");
  const raw = JSON.parse(await readFile(reportPath, "utf8")) as Record<string, Record<string, unknown>>;
  const rewritten = Object.fromEntries(
    Object.entries(raw).map(([entryKey, entryValue]) => {
      const sourcePath = typeof entryValue.path === "string" ? entryValue.path : entryKey;
      return [
        entryKey,
        {
          ...entryValue,
          path: path.join(projectRoot, sourcePath)
        }
      ];
    })
  );

  await writeFile(reportPath, JSON.stringify(rewritten, null, 2));
}
