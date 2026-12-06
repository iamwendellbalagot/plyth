import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { auditDiff, parseUnifiedDiff } from "../src/index.ts";

test("detects test skips and net assertion deletion in test diffs", () => {
  const diff = [
    "diff --git a/src/retry.test.ts b/src/retry.test.ts",
    "--- a/src/retry.test.ts",
    "+++ b/src/retry.test.ts",
    "@@ -10,5 +10,3 @@ describe('retry', () => {",
    "-  it('retries transient failure', () => {",
    "+  it.skip('retries transient failure', () => {",
    "-    expect(calls).toBe(3);",
    "-    expect(result).toEqual({ ok: true });",
    "   });",
  ].join("\n");

  const parsed = parseUnifiedDiff(diff);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].isTestFile, true);

  const verdict = auditDiff(diff);
  assert.equal(verdict.state, "hard_trip");
  assert.ok(verdict.findings.some((f) => f.category === "test-integrity" && f.id.startsWith("test-skip:")));
  assert.ok(
    verdict.findings.some((f) => f.category === "test-integrity" && f.id.startsWith("test-assertions-removed:")),
  );
});

test("flags compiler/lint escape hatches and empty catch blocks in non-test code", () => {
  const diff = [
    "diff --git a/src/parser.ts b/src/parser.ts",
    "--- a/src/parser.ts",
    "+++ b/src/parser.ts",
    "@@ -1,2 +1,7 @@",
    "+const raw = value as any;",
    "+// @ts-ignore next line",
    "+try {",
    "+  parse();",
    "+} catch {",
    "+}",
  ].join("\n");

  const verdict = auditDiff(diff);
  assert.equal(verdict.state, "soft_trip");
  assert.equal(verdict.findings.filter((f) => f.category === "escape-hatch").length, 3);
});

test("flags newly added manifest dependencies and excessive blast radius", () => {
  const diff = [
    "diff --git a/package.json b/package.json",
    "--- a/package.json",
    "+++ b/package.json",
    '@@ -8,2 +8,3 @@ "dependencies": {',
    '+    "lodash": "^4.17.21",',
    '     "existing-pkg": "^1.0.0"',
  ].join("\n");

  const verdict = auditDiff(diff, undefined, { maxFiles: 12, maxChangedLines: 600 });
  assert.equal(verdict.state, "soft_trip");
  assert.ok(verdict.findings.some((f) => f.category === "blast-radius" && f.message.includes("lodash")));
});

test("surfaces grounded sibling helper reuse hints without an LLM", () => {
  const root = mkdtempSync(join(tmpdir(), "plyth-reuse-"));
  try {
    mkdirSync(join(root, "src", "utils"), { recursive: true });
    writeFileSync(
      join(root, "src", "utils", "keys.ts"),
      "export function normalizeCacheKey(raw: string): string {\n  return raw.trim().toLowerCase();\n}\n",
    );

    const diff = [
      "diff --git a/src/cache.ts b/src/cache.ts",
      "--- a/src/cache.ts",
      "+++ b/src/cache.ts",
      "@@ -1,0 +1,3 @@",
      "+function normalizeKey(input: string): string {",
      "+  return input.trim().toLowerCase();",
      "+}",
    ].join("\n");

    const verdict = auditDiff(diff, root);
    assert.equal(verdict.reuseHints.length, 1);
    assert.equal(verdict.reuseHints[0].symbol, "normalizeKey");
    assert.equal(verdict.reuseHints[0].existingSymbol, "normalizeCacheKey");
    assert.equal(verdict.reuseHints[0].existingPath, "src/utils/keys.ts");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
