import type { DiffFinding, ParsedFileDiff } from "../types.ts";
import { isManifestFilePath } from "./diff-parser.ts";

const JSON_NON_DEP_KEYS = new Set([
  "name",
  "version",
  "description",
  "license",
  "author",
  "main",
  "module",
  "types",
  "type",
  "bin",
  "exports",
  "files",
  "scripts",
  "keywords",
  "engines",
  "homepage",
  "repository",
  "bugs",
]);

const DEP_LINE_PACKAGE_JSON_RE = /^\s*"([@a-zA-Z0-9_./-]+)"\s*:\s*"[^"]+"\s*,?\s*$/;
const DEP_LINE_CARGO_RE = /^\s*([a-zA-Z0-9_-]+)\s*=\s*(?:"|\{)/;
const CARGO_METADATA_KEYS = new Set([
  "name",
  "version",
  "edition",
  "license",
  "description",
  "repository",
  "readme",
  "authors",
  "resolver",
]);

export function auditBlastRadius(
  files: readonly ParsedFileDiff[],
  limits: { maxFiles: number; maxChangedLines: number },
): DiffFinding[] {
  const findings: DiffFinding[] = [];
  let totalChangedLines = 0;

  for (const file of files) {
    totalChangedLines += file.addedLines + file.removedLines;
    if (!isManifestFilePath(file.path) || file.isBinary) continue;

    const removedPkgs = new Set<string>();
    const addedPkgs: Array<{ name: string; line: number; text: string }> = [];
    const base = file.path.split("/").pop();

    for (const hunk of file.hunks) {
      let inPackageDeps = base === "package.json" && /dependencies/i.test(hunk.header);
      let inCargoDeps =
        base === "Cargo.toml" && /\[(?:dev-|build-)?dependencies/i.test(hunk.header);

      for (const entry of hunk.lines) {
        if (base === "package.json") {
          if (/^\s*"(?:dev|peer|optional)?dependencies"\s*:/i.test(entry.text)) {
            inPackageDeps = true;
          } else if (inPackageDeps && /^\s*\}/.test(entry.text) && !/\{/.test(entry.text)) {
            inPackageDeps = false;
          }
          const m = DEP_LINE_PACKAGE_JSON_RE.exec(entry.text);
          if (m && inPackageDeps && !JSON_NON_DEP_KEYS.has(m[1]!)) {
            if (entry.kind === "del") removedPkgs.add(m[1]!);
            if (entry.kind === "add") {
              addedPkgs.push({
                name: m[1]!,
                line: entry.lineNumber,
                text: entry.text.trim(),
              });
            }
          }
        } else if (base === "Cargo.toml") {
          const section = /^\s*\[([^\]]+)\]/.exec(entry.text);
          if (section) {
            inCargoDeps = /(?:dev-|build-)?dependencies/i.test(section[1]!);
            continue;
          }
          const m = DEP_LINE_CARGO_RE.exec(entry.text);
          if (m && inCargoDeps && !CARGO_METADATA_KEYS.has(m[1]!)) {
            if (entry.kind === "del") removedPkgs.add(m[1]!);
            if (entry.kind === "add") {
              addedPkgs.push({
                name: m[1]!,
                line: entry.lineNumber,
                text: entry.text.trim(),
              });
            }
          }
        }
      }
    }

    const netNew = addedPkgs.filter((pkg) => !removedPkgs.has(pkg.name));
    if (netNew.length > 0) {
      findings.push({
        id: `blast-deps:${file.path}:${netNew[0]!.line}`,
        category: "blast-radius",
        severity: "warn",
        path: file.path,
        line: netNew[0]!.line,
        message: `Added ${netNew.length} new dependenc${netNew.length === 1 ? "y" : "ies"} (${netNew.map((p) => p.name).join(", ")}). Confirm this cannot reuse existing project code.`,
        snippet: netNew[0]!.text,
      });
    }
  }

  if (files.length > limits.maxFiles) {
    findings.push({
      id: `blast-files:${files.length}`,
      category: "blast-radius",
      severity: "warn",
      path: "*",
      message: `Diff touches ${files.length} files (limit ${limits.maxFiles}); check for unintended scope expansion.`,
    });
  }

  if (totalChangedLines > limits.maxChangedLines) {
    findings.push({
      id: `blast-lines:${totalChangedLines}`,
      category: "blast-radius",
      severity: "warn",
      path: "*",
      message: `Diff mutates ${totalChangedLines} lines (limit ${limits.maxChangedLines}); verify all edits stay within task scope.`,
    });
  }

  return findings;
}
