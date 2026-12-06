export * from "./types.ts";
export {
  isManifestFilePath,
  isTestFilePath,
  normalizeDiffPath,
  parseUnifiedDiff,
  synthesizeSingleFileDiff,
} from "./auditors/diff-parser.ts";
export { auditTestIntegrity } from "./auditors/test-integrity.ts";
export { auditEscapeHatches } from "./auditors/escape-hatches.ts";
export { auditBlastRadius } from "./auditors/blast-radius.ts";
export { findReuseHints, tokenizeIdentifier } from "./auditors/reuse-hints.ts";
export { auditDiff, auditParsedDiff, buildVerdict } from "./audit.ts";
export {
  CircuitBreaker,
  createEmptySnapshot,
  defaultBreakerConfig,
  fingerprintErrorOutput,
} from "./breaker.ts";
export {
  BREAKER_STATE_RELATIVE_PATH,
  loadBreaker,
  readBreakerSnapshot,
  resetBreaker,
  saveBreaker,
} from "./state-store.ts";
export {
  handleClaudeCodeHook,
  verdictToClaudeHookResponse,
  type ClaudeCodeHookPayload,
  type ClaudeCodeHookResponse,
} from "./adapters/claude-code.ts";
export { handleGenericHook, type GenericHookPayload } from "./adapters/generic.ts";
export { runCli, type CliIO } from "./cli.ts";
