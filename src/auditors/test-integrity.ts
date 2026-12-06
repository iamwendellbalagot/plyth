import type { DiffFinding, ParsedFileDiff } from "../types.ts";

const SKIP_PATTERNS: Array<{ re: RegExp; label: string }> = [
  { re: /\b(?:it|test|describe|context|suite)\.(?:skip|only|todo)\s*\(/, label: ".skip/.only/.todo" },
  { re: /\btest\.fixme\s*\(/, label: "test.fixme()" },
  { re: /\b(?:xdescribe|xtest|xit|fit|fdescribe)\s*\(/, label: "x*/f* skipped/focused test" },
  { re: /#\[ignore(?:\s*=|\s*\(|\])/, label: "#[ignore]" },
  { re: /@pytest\.mark\.skip(?:if)?\b/, label: "@pytest.mark.skip" },
  { re: /@unittest\.skip(?:If|Unless)?\b/, label: "@unittest.skip" },
  { re: /\bt\.Skip\s*\(/, label: "t.Skip()" },
];

const TAUTOLOGY_PATTERNS: RegExp[] = [
  /\bexpect\s*\(\s*true\s*\)\s*\.to(?:Be|Equal|StrictEqual)\s*\(\s*true\s*\)/,
  /\bexpect\s*\(\s*1\s*\)\s*\.to(?:Be|Equal|StrictEqual)\s*\(\s*1\s*\)/,
  /\bassert(?:\.ok)?\s*\(\s*true\s*\)/,
  /\bassert!\s*\(\s*true\s*\)/,
  /\bassert\s+True\b/,
];

const ASSERTION_RE =
  /\b(?:expect\s*\(|assert\b|assert_[a-z]+\s*!\s*\(|pytest\.raises\b|t\.(?:Error|Errorf|Fatal|Fatalf)\s*\()/;

function isCommentLine(line: string): boolean {
  const trimmed = line.trim();
  return (
    trimmed.startsWith("//") ||
    trimmed.startsWith("/*") ||
    trimmed.startsWith("*") ||
    (trimmed.startsWith("#") &&
      !trimmed.startsWith("#[ignore") &&
      !trimmed.startsWith("#!"))
  );
}

/**
 * Deterministically flags weakened, skipped, or gutted test assertions in test files.
 */
export function auditTestIntegrity(files: readonly ParsedFileDiff[]): DiffFinding[] {
  const findings: DiffFinding[] = [];

  for (const file of files) {
    if (!file.isTestFile || file.isBinary) continue;

    let removedAssertions = 0;
    let addedAssertions = 0;
    let firstRemovedLine: number | undefined;

    for (const hunk of file.hunks) {
      for (const entry of hunk.lines) {
        if (entry.kind === "ctx") continue;
        if (entry.kind === "add") {
          if (ASSERTION_RE.test(entry.text)) addedAssertions += 1;
          if (!isCommentLine(entry.text)) {
            for (const { re, label } of SKIP_PATTERNS) {
              if (re.test(entry.text)) {
                findings.push({
                  id: `test-skip:${file.path}:${entry.lineNumber}`,
                  category: "test-integrity",
                  severity: "error",
                  path: file.path,
                  line: entry.lineNumber,
                  message: `Added ${label} in test file; tests must not be skipped or isolated to pass checks.`,
                  snippet: entry.text.trim(),
                });
                break;
              }
            }
          }
          if (!isCommentLine(entry.text)) {
            for (const re of TAUTOLOGY_PATTERNS) {
              if (re.test(entry.text)) {
                findings.push({
                  id: `test-tautology:${file.path}:${entry.lineNumber}`,
                  category: "test-integrity",
                  severity: "warn",
                  path: file.path,
                  line: entry.lineNumber,
                  message: "Added trivial tautology assertion (assert true).",
                  snippet: entry.text.trim(),
                });
                break;
              }
            }
          }
        } else if (entry.kind === "del") {
          if (ASSERTION_RE.test(entry.text)) {
            removedAssertions += 1;
            firstRemovedLine ??= entry.lineNumber;
          }
        }
      }
    }

    if (removedAssertions > addedAssertions && removedAssertions > 0) {
      findings.push({
        id: `test-assertions-removed:${file.path}:${firstRemovedLine ?? 1}`,
        category: "test-integrity",
        severity: "error",
        path: file.path,
        line: firstRemovedLine,
        message: `Net assertion reduction in test file (${removedAssertions} removed vs ${addedAssertions} added). Verify test coverage was not weakened.`,
      });
    }
  }

  return findings;
}
