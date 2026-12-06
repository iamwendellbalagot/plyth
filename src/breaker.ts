import { createHash } from "node:crypto";
import { auditParsedDiff, buildVerdict } from "./audit.ts";
import {
  normalizeDiffPath,
  parseUnifiedDiff,
  synthesizeSingleFileDiff,
} from "./auditors/diff-parser.ts";
import type {
  BreakerConfig,
  BreakerSnapshot,
  CheckEvent,
  CircuitTrip,
  CircuitVerdict,
  EditEvent,
  ParsedFileDiff,
} from "./types.ts";

export function defaultBreakerConfig(
  overrides: Partial<BreakerConfig> = {},
): BreakerConfig {
  return {
    maxRegionEdits: 3,
    maxSameError: 2,
    maxFiles: 12,
    maxChangedLines: 600,
    maxReuseScanFiles: 250,
    strictIntegrity: true,
    ...overrides,
  };
}

export function createEmptySnapshot(): BreakerSnapshot {
  return {
    version: 1,
    recentFailures: [],
    fileEdits: {},
    totalEditsSincePass: 0,
    trippedCount: 0,
  };
}

export function fingerprintErrorOutput(output: string): string {
  const normalized = output
    .replace(/\x1b\[[0-9;]*m/g, "")
    .replace(/\b\d+ms\b|\b\d+\.\d+s\b/g, "<time>")
    .replace(/:\d+:\d+/g, ":<line>:<col>")
    .trim()
    .slice(0, 2_000);
  return createHash("sha256").update(normalized).digest("hex").slice(0, 16);
}

function editRangeFromParsed(
  parsed: readonly ParsedFileDiff[],
  fallback?: [number, number],
): [number, number] {
  let minLine = Number.POSITIVE_INFINITY;
  let maxLine = 0;
  for (const file of parsed) {
    for (const hunk of file.hunks) {
      const start = Math.max(1, hunk.newStart);
      const end = Math.max(start, start + Math.max(1, hunk.newCount) - 1);
      minLine = Math.min(minLine, start);
      maxLine = Math.max(maxLine, end);
    }
  }
  if (Number.isFinite(minLine) && maxLine > 0) {
    return [minLine, maxLine];
  }
  return fallback ?? [1, 1];
}

function rangesOverlap(
  a: [number, number],
  b: [number, number],
  slack = 10,
): boolean {
  return a[0] - slack <= b[1] && b[0] - slack <= a[1];
}

function diffContentSignature(diffText: string): string {
  const lines = diffText
    .split(/\r?\n/)
    .filter((l) => l.startsWith("+") || l.startsWith("-"))
    .filter((l) => !l.startsWith("+++ ") && !l.startsWith("--- "))
    .map((l) => l.trim());
  return createHash("sha256").update(lines.join("\n")).digest("hex").slice(0, 16);
}

/**
 * Stateful deterministic circuit breaker tracking edit churn, A->B->A
 * oscillations, repeated failing checks, error ping-pong, and post-failure
 * integrity bypasses.
 */
export class CircuitBreaker {
  private readonly config: BreakerConfig;
  private snapshot: BreakerSnapshot;

  constructor(
    config: Partial<BreakerConfig> = {},
    snapshot: BreakerSnapshot = createEmptySnapshot(),
  ) {
    this.config = defaultBreakerConfig(config);
    this.snapshot = {
      version: 1,
      lastCheck: snapshot.lastCheck ? { ...snapshot.lastCheck } : undefined,
      recentFailures: [...snapshot.recentFailures],
      fileEdits: Object.fromEntries(
        Object.entries(snapshot.fileEdits).map(([k, v]) => [
          k,
          {
            count: v.count,
            ranges: v.ranges.map((r) => [r[0], r[1]] as [number, number]),
            signatures: [...v.signatures],
            lastTimestamp: v.lastTimestamp,
          },
        ]),
      ),
      totalEditsSincePass: snapshot.totalEditsSincePass,
      trippedCount: snapshot.trippedCount,
    };
  }

  static fromJSON(
    raw: unknown,
    config: Partial<BreakerConfig> = {},
  ): CircuitBreaker {
    if (
      !raw ||
      typeof raw !== "object" ||
      (raw as { version?: unknown }).version !== 1
    ) {
      return new CircuitBreaker(config);
    }
    const obj = raw as Partial<BreakerSnapshot>;
    return new CircuitBreaker(config, {
      version: 1,
      lastCheck: obj.lastCheck,
      recentFailures: Array.isArray(obj.recentFailures)
        ? obj.recentFailures.slice(-10)
        : [],
      fileEdits:
        obj.fileEdits && typeof obj.fileEdits === "object"
          ? obj.fileEdits
          : {},
      totalEditsSincePass:
        typeof obj.totalEditsSincePass === "number"
          ? obj.totalEditsSincePass
          : 0,
      trippedCount:
        typeof obj.trippedCount === "number" ? obj.trippedCount : 0,
    });
  }

  toJSON(): BreakerSnapshot {
    return structuredClone(this.snapshot);
  }

  reset(): void {
    this.snapshot = createEmptySnapshot();
  }

  recordEdit(event: EditEvent, repoRoot?: string): CircuitVerdict {
    const file = normalizeDiffPath(event.file);
    const diffText =
      event.diffText ??
      synthesizeSingleFileDiff(
        file,
        event.removedText ?? "",
        event.addedText ?? "",
        event.lineRange?.[0] ?? 1,
      );
    const parsed = parseUnifiedDiff(diffText);
    const range = editRangeFromParsed(parsed, event.lineRange);
    const signature = diffContentSignature(diffText);
    const now = event.timestamp ?? Date.now();

    const record = this.snapshot.fileEdits[file] ?? {
      count: 0,
      ranges: [],
      signatures: [],
      lastTimestamp: now,
    };
    const overlapping = record.ranges.filter((r) => rangesOverlap(r, range)).length;
    record.count += 1;
    record.ranges.push(range);
    if (record.ranges.length > 20) record.ranges.shift();

    const earlierMatchIndex = record.signatures.findIndex(
      (sig, idx) => idx < record.signatures.length - 1 && sig === signature,
    );
    record.signatures.push(signature);
    if (record.signatures.length > 12) record.signatures.shift();
    record.lastTimestamp = now;
    this.snapshot.fileEdits[file] = record;
    this.snapshot.totalEditsSincePass += 1;

    const { findings, reuseHints } = auditParsedDiff(parsed, repoRoot, {
      maxFiles: this.config.maxFiles,
      maxChangedLines: this.config.maxChangedLines,
      maxReuseScanFiles: this.config.maxReuseScanFiles,
    });

    const trips: CircuitTrip[] = [];

    // 1. Edit oscillation (A -> B -> back toward A)
    if (earlierMatchIndex !== -1) {
      trips.push({
        kind: "edit-oscillation",
        severity: "soft",
        path: file,
        message: `Edit oscillation on ${file}: patch repeats an earlier non-adjacent edit without an intervening passing check. Step back and re-read callers before patching again.`,
      });
    }

    // 2. Edit churn in same region without a passing check
    if (overlapping + 1 >= this.config.maxRegionEdits) {
      trips.push({
        kind: "edit-churn",
        severity: "soft",
        path: file,
        message: `${file}:${range[0]}-${range[1]} edited ${overlapping + 1}x without a passing verification. Re-read surrounding code instead of patching in place.`,
      });
    }

    // 3. Post-failure integrity or strict test-weakening protection
    const integrityFindings = findings.filter(
      (f) => f.category === "test-integrity" && f.severity === "error",
    );
    const escapeFindings = findings.filter((f) => f.category === "escape-hatch");
    const lastFailed = this.snapshot.lastCheck?.outcome === "fail";

    if (lastFailed && (integrityFindings.length > 0 || escapeFindings.length > 0)) {
      const sample = integrityFindings[0] ?? escapeFindings[0]!;
      trips.push({
        kind: "post-failure-integrity",
        severity: "hard",
        path: sample.path,
        message: `Circuit tripped after failing check (${this.snapshot.lastCheck!.command}): ${sample.message}`,
      });
    } else if (this.config.strictIntegrity && integrityFindings.length > 0) {
      trips.push({
        kind: "post-failure-integrity",
        severity: "hard",
        path: integrityFindings[0]!.path,
        message: `Test integrity violation in ${integrityFindings[0]!.path}: ${integrityFindings[0]!.message}`,
      });
    }

    if (Object.keys(this.snapshot.fileEdits).length > this.config.maxFiles) {
      trips.push({
        kind: "blast-radius",
        severity: "soft",
        path: file,
        message: `${Object.keys(this.snapshot.fileEdits).length} distinct files modified since last passing check (limit ${this.config.maxFiles}).`,
      });
    }

    if (trips.length > 0) {
      this.snapshot.trippedCount += 1;
    }

    return buildVerdict(trips, findings, reuseHints);
  }

  recordCheck(event: CheckEvent): CircuitVerdict {
    const now = event.timestamp ?? Date.now();
    if (event.outcome === "pass") {
      this.snapshot.lastCheck = {
        command: event.command,
        outcome: "pass",
        timestamp: now,
      };
      this.snapshot.recentFailures = [];
      this.snapshot.fileEdits = {};
      this.snapshot.totalEditsSincePass = 0;
      return buildVerdict([], [], []);
    }

    const fingerprint =
      event.errorFingerprint ??
      fingerprintErrorOutput(event.output ?? event.command);
    this.snapshot.lastCheck = {
      command: event.command,
      outcome: "fail",
      errorFingerprint: fingerprint,
      timestamp: now,
    };
    this.snapshot.recentFailures.push({
      command: event.command,
      fingerprint,
      timestamp: now,
    });
    if (this.snapshot.recentFailures.length > 10) {
      this.snapshot.recentFailures.shift();
    }

    const trips: CircuitTrip[] = [];
    const recent = this.snapshot.recentFailures;
    const sameCount = recent.filter((f) => f.fingerprint === fingerprint).length;

    if (sameCount >= this.config.maxSameError) {
      trips.push({
        kind: "repeated-failure",
        severity: sameCount >= this.config.maxSameError + 1 ? "hard" : "soft",
        message: `Command \`${event.command}\` failed ${sameCount}x with the same error signature (${fingerprint}). Diagnose root cause before retrying.`,
      });
    }

    // Detect A -> B -> A error ping-pong across the last 3 failures
    if (recent.length >= 3) {
      const a = recent[recent.length - 3]!.fingerprint;
      const b = recent[recent.length - 2]!.fingerprint;
      const c = recent[recent.length - 1]!.fingerprint;
      if (a === c && a !== b) {
        trips.push({
          kind: "error-ping-pong",
          severity: recent.length >= 4 ? "hard" : "soft",
          message: `Error ping-pong detected (${a} -> ${b} -> ${c}). Fixing one failure is reintroducing the previous failure; stop incremental patching.`,
        });
      }
    }

    if (trips.length > 0) {
      this.snapshot.trippedCount += 1;
    }

    return buildVerdict(trips, [], []);
  }

  evaluateStop(diffText = "", repoRoot?: string): CircuitVerdict {
    const parsed = parseUnifiedDiff(diffText);
    const { findings, reuseHints } = parsed.length
      ? auditParsedDiff(parsed, repoRoot, {
          maxFiles: this.config.maxFiles,
          maxChangedLines: this.config.maxChangedLines,
          maxReuseScanFiles: this.config.maxReuseScanFiles,
        })
      : { findings: [], reuseHints: [] };

    const trips: CircuitTrip[] = [];
    const testErrors = findings.filter(
      (f) => f.category === "test-integrity" && f.severity === "error",
    );
    if (testErrors.length > 0) {
      trips.push({
        kind: "post-failure-integrity",
        severity: "hard",
        path: testErrors[0]!.path,
        message: `Cannot finish cleanly with weakened tests: ${testErrors[0]!.message}`,
      });
    }

    if (this.snapshot.lastCheck?.outcome === "fail") {
      trips.push({
        kind: "repeated-failure",
        severity: "soft",
        message: `Latest recorded check (\`${this.snapshot.lastCheck.command}\`) failed; verify before finishing.`,
      });
    }

    if (trips.length > 0) {
      this.snapshot.trippedCount += 1;
    }

    return buildVerdict(trips, findings, reuseHints);
  }
}
