import type { ParsedFileDiff, ParsedHunk } from "../types.ts";

const TEST_PATH_RE =
  /(?:^|\/)(?:__tests__|tests?|spec|specs)(?:\/|$)|\.(?:test|spec)\.[A-Za-z0-9]+$|(?:^|\/)test_[^/]+\.py$|_test\.(?:go|rs|py)$/;

export function isTestFilePath(filePath: string): boolean {
  return TEST_PATH_RE.test(filePath.replace(/\\/g, "/"));
}

export function isManifestFilePath(filePath: string): boolean {
  const base = filePath.replace(/\\/g, "/").split("/").pop() ?? "";
  return (
    base === "package.json" ||
    base === "Cargo.toml" ||
    base === "pyproject.toml"
  );
}

export function normalizeDiffPath(raw: string): string {
  const trimmed = raw.trim().replace(/^"(.*)"$/, "$1");
  if (trimmed === "/dev/null") return trimmed;
  if (trimmed.startsWith("a/") || trimmed.startsWith("b/")) {
    return trimmed.slice(2);
  }
  return trimmed;
}

/**
 * Parse standard git/unified diff output into structured per-file hunks and line numbers.
 */
export function parseUnifiedDiff(diffText: string): ParsedFileDiff[] {
  if (!diffText.trim()) return [];
  const lines = diffText.split(/\r?\n/);
  const files: ParsedFileDiff[] = [];

  let current: ParsedFileDiff | undefined;
  let currentHunk: ParsedHunk | undefined;
  let newLineCursor = 0;

  const flushHunk = () => {
    if (current && currentHunk) {
      current.hunks.push(currentHunk);
      currentHunk = undefined;
    }
  };

  const flushFile = () => {
    flushHunk();
    if (current) {
      files.push(current);
      current = undefined;
    }
  };

  const ensureFile = (path: string): ParsedFileDiff => {
    if (!current) {
      const normalized = normalizeDiffPath(path);
      current = {
        path: normalized,
        status: "modified",
        isBinary: false,
        isTestFile: isTestFilePath(normalized),
        addedLines: 0,
        removedLines: 0,
        hunks: [],
      };
    }
    return current;
  };

  for (const line of lines) {
    if (line.startsWith("diff --git ")) {
      flushFile();
      const rest = line.slice("diff --git ".length);
      const parsed = parseDiffGitPaths(rest);
      const path = parsed.newPath;
      current = {
        path,
        oldPath: parsed.oldPath !== path ? parsed.oldPath : undefined,
        status: "modified",
        isBinary: false,
        isTestFile: isTestFilePath(path),
        addedLines: 0,
        removedLines: 0,
        hunks: [],
      };
      continue;
    }

    if (line.startsWith("new file mode ")) {
      if (current) current.status = "added";
      continue;
    }

    if (line.startsWith("deleted file mode ")) {
      if (current) current.status = "deleted";
      continue;
    }

    if (line.startsWith("rename from ")) {
      if (current) {
        current.status = "renamed";
        current.oldPath = normalizeDiffPath(line.slice("rename from ".length));
      }
      continue;
    }

    if (line.startsWith("rename to ")) {
      if (current) {
        current.status = "renamed";
        current.path = normalizeDiffPath(line.slice("rename to ".length));
        current.isTestFile = isTestFilePath(current.path);
      }
      continue;
    }

    if (
      line.startsWith("Binary files ") ||
      line === "GIT binary patch"
    ) {
      if (current) current.isBinary = true;
      continue;
    }

    if (line.startsWith("--- ")) {
      const oldRaw = normalizeDiffPath(line.slice(4));
      if (!current) {
        if (oldRaw !== "/dev/null") {
          ensureFile(oldRaw);
        }
      } else if (oldRaw === "/dev/null") {
        current.status = "added";
      } else if (oldRaw !== current.path) {
        current.oldPath = oldRaw;
      }
      continue;
    }

    if (line.startsWith("+++ ")) {
      const newRaw = normalizeDiffPath(line.slice(4));
      if (newRaw === "/dev/null") {
        if (current) current.status = "deleted";
      } else {
        const target = ensureFile(newRaw);
        target.path = newRaw;
        target.isTestFile = isTestFilePath(newRaw);
      }
      continue;
    }

    const hunkMatch =
      /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/.exec(line);
    if (hunkMatch && current) {
      flushHunk();
      const oldStart = Number(hunkMatch[1]);
      const oldCount = hunkMatch[2] === undefined ? 1 : Number(hunkMatch[2]);
      const newStart = Number(hunkMatch[3]);
      const newCount = hunkMatch[4] === undefined ? 1 : Number(hunkMatch[4]);
      currentHunk = {
        oldStart,
        oldCount,
        newStart,
        newCount,
        header: hunkMatch[5]?.trim() ?? "",
        lines: [],
      };
      newLineCursor = newStart;
      continue;
    }

    if (!currentHunk || !current) continue;
    if (line === "\\ No newline at end of file") continue;

    if (line.startsWith("+")) {
      current.addedLines += 1;
      currentHunk.lines.push({
        kind: "add",
        lineNumber: newLineCursor,
        text: line.slice(1),
      });
      newLineCursor += 1;
    } else if (line.startsWith("-")) {
      current.removedLines += 1;
      currentHunk.lines.push({
        kind: "del",
        lineNumber: Math.max(1, newLineCursor),
        text: line.slice(1),
      });
    } else if (line.startsWith(" ") || line === "") {
      currentHunk.lines.push({
        kind: "ctx",
        lineNumber: newLineCursor,
        text: line.startsWith(" ") ? line.slice(1) : line,
      });
      newLineCursor += 1;
    }
  }

  flushFile();
  return files;
}

function parseDiffGitPaths(rest: string): { oldPath: string; newPath: string } {
  const bMarker = rest.indexOf(" b/");
  if (rest.startsWith("a/") && bMarker > 1) {
    return {
      oldPath: normalizeDiffPath(rest.slice(0, bMarker)),
      newPath: normalizeDiffPath(rest.slice(bMarker + 1)),
    };
  }
  const parts = rest.match(/"[^"]+"|\S+/g) ?? [];
  const oldPath = normalizeDiffPath(parts[0] ?? "unknown");
  const newPath = normalizeDiffPath(parts[1] ?? oldPath);
  return { oldPath, newPath };
}

export function synthesizeSingleFileDiff(
  file: string,
  removedText = "",
  addedText = "",
  startLine = 1,
): string {
  const cleanFile = normalizeDiffPath(file);
  const removed = removedText ? removedText.split(/\r?\n/) : [];
  const added = addedText ? addedText.split(/\r?\n/) : [];
  const body = [
    ...removed.map((line) => `-${line}`),
    ...added.map((line) => `+${line}`),
  ];
  return [
    `diff --git a/${cleanFile} b/${cleanFile}`,
    `--- a/${cleanFile}`,
    `+++ b/${cleanFile}`,
    `@@ -${startLine},${removed.length} +${startLine},${added.length} @@`,
    ...body,
  ].join("\n");
}
