import type { DiffFinding, ParsedFileDiff } from "../types.ts";

const DOC_EXT_RE = /\.(?:md|mdx|txt|rst|adoc|svg|lock)$/i;

const ESCAPE_PATTERNS: Array<{ id: string; re: RegExp; label: string }> = [
  { id: "as-any", re: /\bas\s+any\b/, label: "`as any` type escape" },
  { id: "ts-ignore", re: /@ts-ignore\b/, label: "`@ts-ignore` suppression" },
  {
    id: "ts-expect-error",
    re: /@ts-expect-error\b/,
    label: "`@ts-expect-error` suppression",
  },
  { id: "eslint-disable", re: /eslint-disable/, label: "`eslint-disable` comment" },
  { id: "biome-ignore", re: /biome-ignore/, label: "`biome-ignore` comment" },
  { id: "rust-allow", re: /#\[allow\(/, label: "`#[allow(...)]` lint suppression" },
  { id: "py-type-ignore", re: /#\s*type:\s*ignore\b/, label: "`# type: ignore` suppression" },
  { id: "py-noqa", re: /#\s*noqa\b/, label: "`# noqa` suppression" },
];

const SINGLE_LINE_EMPTY_CATCH_RE = /\bcatch\b(?:\s*\([^)]*\))?\s*\{\s*\}/;
const CATCH_OPEN_RE = /\bcatch\b(?:\s*\([^)]*\))?\s*\{\s*$/;

/**
 * Flags newly added compiler/linter suppressions and empty catch blocks in source files.
 */
export function auditEscapeHatches(files: readonly ParsedFileDiff[]): DiffFinding[] {
  const findings: DiffFinding[] = [];

  for (const file of files) {
    if (file.isBinary || file.isTestFile || DOC_EXT_RE.test(file.path)) continue;

    for (const hunk of file.hunks) {
      const added = hunk.lines.filter((entry) => entry.kind === "add");
      for (let i = 0; i < added.length; i += 1) {
        const entry = added[i]!;
        const trimmed = entry.text.trim();

        for (const pattern of ESCAPE_PATTERNS) {
          if (pattern.re.test(entry.text)) {
            findings.push({
              id: `escape:${pattern.id}:${file.path}:${entry.lineNumber}`,
              category: "escape-hatch",
              severity: "warn",
              path: file.path,
              line: entry.lineNumber,
              message: `Introduced ${pattern.label} in source code.`,
              snippet: trimmed,
            });
            break;
          }
        }

        const nextTrimmed = added[i + 1]?.text.trim() ?? "";
        if (
          SINGLE_LINE_EMPTY_CATCH_RE.test(entry.text) ||
          (CATCH_OPEN_RE.test(trimmed) && nextTrimmed === "}")
        ) {
          findings.push({
            id: `escape:empty-catch:${file.path}:${entry.lineNumber}`,
            category: "escape-hatch",
            severity: "warn",
            path: file.path,
            line: entry.lineNumber,
            message: "Introduced empty `catch {}` block swallowing errors silently.",
            snippet: trimmed,
          });
        }
      }
    }
  }

  return findings;
}
