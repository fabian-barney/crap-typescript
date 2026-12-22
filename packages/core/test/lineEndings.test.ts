import { readFileSync } from "node:fs";
import { readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { analyzeProject } from "../src/analyzeProject";
import { copyFixture, disposeTempDir, repoPath } from "./testUtils";

interface MatrixCase {
  fixture: string;
  expectedWarnings?: string[];
  expectedMetrics: Array<{ name: string; coverage: number | null; crapScore?: number | null }>;
}

const tempDirs: string[] = [];
const matrix = JSON.parse(
  readFileSync(repoPath("tests", "fixtures", "compatibility-matrix", "matrix.json"), "utf8")
) as { cases: MatrixCase[] };

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map(disposeTempDir));
});

// Git may check fixtures out with either line ending, so each variant is written here with explicit bytes.
describe("line endings", () => {
  const fixtures = [
    "compatibility-matrix/issue-250-trailing-space",
    "compatibility-matrix/issue-250-null-end",
    "compatibility-matrix/positions-unicode",
    "compatibility-matrix/tsx-nested-callbacks",
    "compatibility-matrix/jest-v8-class-shapes",
    "compatibility-matrix/jest-v8-class-shapes-crlf"
  ];

  for (const fixture of fixtures) {
    for (const lineEnding of ["\n", "\r\n"]) {
      it(`attributes ${fixture} identically with ${lineEnding === "\n" ? "LF" : "CRLF"} line endings`, async () => {
        const expected = matrix.cases.find((testCase) => testCase.fixture === fixture);
        expect(expected).toBeDefined();
        const projectRoot = await copyFixture(fixture);
        tempDirs.push(projectRoot);
        const sourcePath = await writeSourceWithLineEnding(projectRoot, lineEnding);

        const bytes = await readFile(sourcePath, "utf8");
        if (lineEnding === "\n") {
          expect(bytes).not.toContain("\r");
        } else {
          expect(bytes).toContain("\r\n");
          expect(bytes.replace(/\r\n/g, "")).not.toContain("\n");
        }

        const result = await analyzeProject({ projectRoot, coverageMode: "existing-only" });
        expect(result.warnings).toEqual(expected!.expectedWarnings ?? []);
        expect(
          result.metrics.map((metric) => ({
            name: metric.displayName,
            coverage: metric.coveragePercent === null ? null : Number(metric.coveragePercent.toFixed(1)),
            crapScore: metric.crapScore === null ? null : Number(metric.crapScore.toFixed(3))
          }))
        ).toEqual(
          expected!.expectedMetrics.map((metric) => ({
            name: metric.name,
            coverage: metric.coverage,
            crapScore: metric.crapScore
          }))
        );
      });
    }
  }
});

async function writeSourceWithLineEnding(projectRoot: string, lineEnding: string): Promise<string> {
  const sourceDirectory = path.join(projectRoot, "src");
  const [sourceName] = await readdir(sourceDirectory);
  const sourcePath = path.join(sourceDirectory, sourceName!);
  const canonical = (await readFile(sourcePath, "utf8")).replace(/\r\n/g, "\n");
  await writeFile(sourcePath, canonical.replace(/\n/g, lineEnding));
  return sourcePath;
}
