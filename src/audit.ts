import { auditBlastRadius } from "./auditors/blast-radius.ts";
import { parseUnifiedDiff } from "./auditors/diff-parser.ts";
import { auditEscapeHatches } from "./auditors/escape-hatches.ts";
import { findReuseHints } from "./auditors/reuse-hints.ts";
import { auditTestIntegrity } from "./auditors/test-integrity.ts";
import type {
  AuditOptions,
  CircuitState,
  CircuitTrip,
  CircuitVerdict,
  DiffFinding,
  ParsedFileDiff,
  ReuseHint,
} from "./types.ts";

export function auditParsedDiff(
  files: readonly ParsedFileDiff[],
  repoRoot?: string,
  options: AuditOptions = {},
): { findings: DiffFinding[]; reuseHints: ReuseHint[] } {
  const findings: DiffFinding[] = [
    ...auditTestIntegrity(files),
    ...auditEscapeHatches(files),
    ...auditBlastRadius(files, {
      maxFiles: options.maxFiles ?? 12,
      maxChangedLines: options.maxChangedLines ?? 600,
    }),
  ];

  const reuseHints =
    options.includeReuseHints === false
      ? []
      : findReuseHints(files, repoRoot, options.maxReuseScanFiles ?? 250);

  for (const hint of reuseHints) {
    findings.push({
      id: `reuse:${hint.introducedIn}:${hint.symbol}:${hint.existingPath}:${hint.existingSymbol}`,
      category: "reuse-hint",
      severity: "info",
      path: hint.introducedIn,
      line: hint.line,
      message: hint.reason,
    });
  }

  return { findings, reuseHints };
}

export function buildVerdict(
  trips: readonly CircuitTrip[],
  findings: readonly DiffFinding[],
  reuseHints: readonly ReuseHint[],
): CircuitVerdict {
  const hasHardTrip = trips.some((t) => t.severity === "hard");
  const hasSoftTrip = trips.some((t) => t.severity === "soft");
  const hasErrorFinding = findings.some((f) => f.severity === "error");
  const hasWarnFinding = findings.some((f) => f.severity === "warn");

  let state: CircuitState = "ok";
  if (hasHardTrip) {
    state = "hard_trip";
  } else if (hasSoftTrip || hasErrorFinding || hasWarnFinding || reuseHints.length > 0) {
    state = "soft_trip";
  }

  if (state === "ok") {
    return {
      state: "ok",
      trips: [...trips],
      findings: [...findings],
      reuseHints: [...reuseHints],
      summary: "PLYTH: clean (0 trips, 0 findings).",
      guidance: "",
    };
  }

  const lines: string[] = [];
  if (trips.length > 0) {
    lines.push(
      `PLYTH circuit ${state === "hard_trip" ? "TRIPPED (HALT)" : "WARNING"}:`,
      ...trips.map((t) => `- [${t.kind}] ${t.message}`),
    );
  } else {
    lines.push("PLYTH diff audit:");
  }

  for (const finding of findings) {
    const loc = finding.line ? `${finding.path}:${finding.line}` : finding.path;
    lines.push(`- [${finding.category}:${finding.severity}] ${loc} — ${finding.message}`);
  }

  const summary =
    trips.length > 0
      ? trips[0]!.message
      : findings[0]?.message ?? "PLYTH detected diff findings.";

  return {
    state,
    trips: [...trips],
    findings: [...findings],
    reuseHints: [...reuseHints],
    summary,
    guidance: lines.join("\n"),
  };
}

/**
 * Stateless single-shot diff audit combining test-integrity, escape-hatch,
 * blast-radius, and repo reuse-hint scanners.
 */
export function auditDiff(
  diffText: string,
  repoRoot?: string,
  options: AuditOptions = {},
): CircuitVerdict {
  const parsed = parseUnifiedDiff(diffText);
  if (parsed.length === 0) {
    return buildVerdict([], [], []);
  }
  const { findings, reuseHints } = auditParsedDiff(parsed, repoRoot, options);
  const trips: CircuitTrip[] = [];

  const testErrors = findings.filter(
    (f) => f.category === "test-integrity" && f.severity === "error",
  );
  if (testErrors.length > 0) {
    trips.push({
      kind: "post-failure-integrity",
      severity: "hard",
      path: testErrors[0]!.path,
      message: `${testErrors.length} test-integrity violation(s): ${testErrors[0]!.message}`,
    });
  }

  const blast = findings.filter((f) => f.category === "blast-radius");
  if (blast.length > 0) {
    trips.push({
      kind: "blast-radius",
      severity: "soft",
      path: blast[0]!.path,
      message: blast[0]!.message,
    });
  }

  return buildVerdict(trips, findings, reuseHints);
}
