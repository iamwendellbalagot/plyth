import { readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, relative } from "node:path";
import type { ParsedFileDiff, ReuseHint } from "../types.ts";
import { isTestFilePath } from "./diff-parser.ts";

const SOURCE_EXTS = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".mts", ".py", ".rs", ".go"]);
const IGNORED_DIRS = new Set([
  ".git",
  ".plyth",
  "node_modules",
  "dist",
  "build",
  "target",
  "coverage",
  ".next",
  "__pycache__",
  ".venv",
]);
const GENERIC_NAMES = new Set([
  "main",
  "init",
  "test",
  "spec",
  "help",
  "setup",
  "teardown",
  "render",
  "handle",
  "execute",
  "default",
  "constructor",
]);

const MAX_SCAN_FILE_BYTES = 64 * 1024;

interface SymbolDecl {
  name: string;
  path: string;
  line: number;
  tokens: Set<string>;
}

const DECL_PATTERNS: RegExp[] = [
  /^\s*(?:export\s+(?:default\s+)?)?(?:async\s+)?function\s+([A-Za-z_][A-Za-z0-9_]*)\s*[<(]/,
  /^\s*(?:export\s+)?const\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(?:async\s+)?\([^)]*\)\s*(?::[^=]+)?=>/,
  /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+([A-Za-z_][A-Za-z0-9_]*)\s*[<(]/,
  /^\s*(?:async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/,
  /^\s*func\s+(?:\([^)]+\)\s*)?([A-Za-z_][A-Za-z0-9_]*)\s*\(/,
];

function extractDeclaredName(line: string): string | undefined {
  for (const re of DECL_PATTERNS) {
    const match = re.exec(line);
    if (match?.[1]) return match[1];
  }
  return undefined;
}

export function tokenizeIdentifier(name: string): Set<string> {
  const split = name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .map((part) => part.toLowerCase())
    .filter((part) => part.length >= 2);
  return new Set(split);
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  for (const token of a) {
    if (b.has(token)) shared += 1;
  }
  if (shared === 0) return 0;
  const union = a.size + b.size - shared;
  return union === 0 ? 0 : shared / union;
}

function collectRepoFiles(root: string, maxFiles: number): string[] {
  const results: string[] = [];
  const queue = [root];

  while (queue.length > 0 && results.length < maxFiles) {
    const dir = queue.shift()!;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (results.length >= maxFiles) break;
      if (IGNORED_DIRS.has(entry.name) || entry.name.startsWith(".")) continue;
      const fullPath = join(dir, entry.name);
      if (entry.isDirectory()) {
        queue.push(fullPath);
      } else if (entry.isFile() && SOURCE_EXTS.has(extname(entry.name))) {
        const rel = relative(root, fullPath).replace(/\\/g, "/");
        if (!isTestFilePath(rel)) results.push(rel);
      }
    }
  }

  return results;
}

function scanExistingSymbols(
  root: string,
  maxScanFiles: number,
  removedByFile: Map<string, Set<string>>,
): SymbolDecl[] {
  const symbols: SymbolDecl[] = [];
  const files = collectRepoFiles(root, maxScanFiles);

  for (const relPath of files) {
    const fullPath = join(root, relPath);
    try {
      const stats = statSync(fullPath);
      if (stats.size > MAX_SCAN_FILE_BYTES) continue;
      const content = readFileSync(fullPath, "utf8");
      const lines = content.split(/\r?\n/);
      const removed = removedByFile.get(relPath);

      for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i]!;
        if (!line || (!/^\s*(?:export|pub|def|func)/.test(line) && !relPath.includes("util") && !relPath.includes("helper") && !relPath.includes("shared"))) {
          continue;
        }
        const name = extractDeclaredName(line);
        if (!name || name.length < 4 || GENERIC_NAMES.has(name.toLowerCase())) continue;
        if (removed?.has(name)) continue;
        const tokens = tokenizeIdentifier(name);
        if (tokens.size < 2) continue;
        symbols.push({ name, path: relPath, line: i + 1, tokens });
      }
    } catch {
      // Ignore unreadable files in heuristic scan.
    }
  }

  return symbols;
}

/**
 * Surfaces concrete existing helper symbols in sibling/utility files when a diff
 * introduces a similarly named local helper instead of reusing what's already in the repo.
 */
export function findReuseHints(
  files: readonly ParsedFileDiff[],
  repoRoot?: string,
  maxScanFiles = 250,
): ReuseHint[] {
  if (!repoRoot) return [];

  const introduced: Array<{ name: string; path: string; line: number; tokens: Set<string> }> = [];
  const removedByFile = new Map<string, Set<string>>();

  for (const file of files) {
    if (file.isBinary || file.isTestFile) continue;
    for (const hunk of file.hunks) {
      for (const entry of hunk.lines) {
        const name = extractDeclaredName(entry.text);
        if (!name || name.length < 4 || GENERIC_NAMES.has(name.toLowerCase())) continue;
        if (entry.kind === "del") {
          let set = removedByFile.get(file.path);
          if (!set) {
            set = new Set<string>();
            removedByFile.set(file.path, set);
          }
          set.add(name);
        } else if (entry.kind === "add") {
          const tokens = tokenizeIdentifier(name);
          if (tokens.size >= 2) {
            introduced.push({ name, path: file.path, line: entry.lineNumber, tokens });
          }
        }
      }
    }
  }

  if (introduced.length === 0) return [];
  const existing = scanExistingSymbols(repoRoot, maxScanFiles, removedByFile);
  const hints: ReuseHint[] = [];
  const seen = new Set<string>();

  for (const item of introduced) {
    let best: { candidate: SymbolDecl; similarity: number } | undefined;
    for (const candidate of existing) {
      if (candidate.path === item.path && candidate.name === item.name) continue;
      if (candidate.path === item.path && Math.abs(candidate.line - item.line) <= 2) continue;
      const similarity =
        candidate.name.toLowerCase() === item.name.toLowerCase()
          ? 1
          : jaccard(item.tokens, candidate.tokens);
      if (similarity >= 0.5 && (!best || similarity > best.similarity)) {
        best = { candidate, similarity };
      }
    }
    if (best) {
      const dedupeKey = `${item.path}:${item.name}:${best.candidate.path}:${best.candidate.name}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      hints.push({
        symbol: item.name,
        introducedIn: item.path,
        line: item.line,
        existingSymbol: best.candidate.name,
        existingPath: best.candidate.path,
        existingLine: best.candidate.line,
        similarity: Number(best.similarity.toFixed(2)),
        reason: `New helper \`${item.name}\` resembles existing \`${best.candidate.name}\` in ${best.candidate.path}:${best.candidate.line}.`,
      });
    }
  }

  return hints;
}
