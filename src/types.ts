export type FindingSeverity = "info" | "warn" | "error";

export type FindingCategory =
  | "test-integrity"
  | "escape-hatch"
  | "blast-radius"
  | "reuse-hint";

export interface DiffFinding {
  id: string;
  category: FindingCategory;
  severity: FindingSeverity;
  path: string;
  line?: number;
  message: string;
  snippet?: string;
}

export interface ReuseHint {
  symbol: string;
  introducedIn: string;
  line?: number;
  existingSymbol: string;
  existingPath: string;
  existingLine: number;
  similarity: number;
  reason: string;
}

export interface ParsedHunkLine {
  kind: "add" | "del" | "ctx";
  lineNumber: number;
  text: string;
}

export interface ParsedHunk {
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  header: string;
  lines: ParsedHunkLine[];
}

export interface ParsedFileDiff {
  path: string;
  oldPath?: string;
  status: "added" | "modified" | "deleted" | "renamed";
  isBinary: boolean;
  isTestFile: boolean;
  addedLines: number;
  removedLines: number;
  hunks: ParsedHunk[];
}

export type CircuitState = "ok" | "soft_trip" | "hard_trip";

export type TripKind =
  | "edit-churn"
  | "edit-oscillation"
  | "repeated-failure"
  | "error-ping-pong"
  | "post-failure-integrity"
  | "blast-radius";

export interface CircuitTrip {
  kind: TripKind;
  severity: "soft" | "hard";
  path?: string;
  message: string;
  evidence?: string;
}

export interface CircuitVerdict {
  state: CircuitState;
  trips: CircuitTrip[];
  findings: DiffFinding[];
  reuseHints: ReuseHint[];
  summary: string;
  guidance: string;
}

export interface AuditOptions {
  maxFiles?: number;
  maxChangedLines?: number;
  includeReuseHints?: boolean;
  maxReuseScanFiles?: number;
}

export interface BreakerConfig {
  maxRegionEdits: number;
  maxSameError: number;
  maxFiles: number;
  maxChangedLines: number;
  maxReuseScanFiles: number;
  strictIntegrity: boolean;
}

export interface EditEvent {
  file: string;
  diffText?: string;
  addedText?: string;
  removedText?: string;
  lineRange?: [number, number];
  timestamp?: number;
}

export interface CheckEvent {
  command: string;
  outcome: "pass" | "fail";
  errorFingerprint?: string;
  output?: string;
  timestamp?: number;
}

export interface FileEditRecord {
  count: number;
  ranges: [number, number][];
  signatures: string[];
  lastTimestamp: number;
}

export interface FailureRecord {
  command: string;
  fingerprint: string;
  timestamp: number;
}

export interface BreakerSnapshot {
  version: 1;
  lastCheck?: {
    command: string;
    outcome: "pass" | "fail";
    errorFingerprint?: string;
    timestamp: number;
  };
  recentFailures: FailureRecord[];
  fileEdits: Record<string, FileEditRecord>;
  totalEditsSincePass: number;
  trippedCount: number;
}
