import { auditDiff } from "../audit.ts";
import { loadBreaker, resetBreaker, saveBreaker } from "../state-store.ts";
import type { AuditOptions, CircuitVerdict } from "../types.ts";

export type GenericHookPayload =
  | {
      event: "edit";
      cwd?: string;
      file: string;
      diffText?: string;
      addedText?: string;
      removedText?: string;
      lineRange?: [number, number];
    }
  | {
      event: "check";
      cwd?: string;
      command: string;
      outcome: "pass" | "fail";
      errorFingerprint?: string;
      output?: string;
    }
  | {
      event: "stop";
      cwd?: string;
      diffText?: string;
    }
  | {
      event: "audit";
      cwd?: string;
      diffText: string;
      options?: AuditOptions;
    }
  | {
      event: "reset";
      cwd?: string;
    };

/**
 * Agent-agnostic JSON hook handler for Codex, Rook, custom scripts, or CI adapters.
 */
export async function handleGenericHook(
  payload: GenericHookPayload,
  defaultCwd = process.cwd(),
): Promise<CircuitVerdict> {
  const cwd = payload.cwd ?? defaultCwd;

  if (payload.event === "reset") {
    await resetBreaker(cwd);
    return {
      state: "ok",
      trips: [],
      findings: [],
      reuseHints: [],
      summary: "PLYTH circuit breaker state reset.",
      guidance: "",
    };
  }

  if (payload.event === "audit") {
    return auditDiff(payload.diffText, cwd, payload.options);
  }

  const breaker = await loadBreaker(cwd);
  let verdict: CircuitVerdict;

  if (payload.event === "edit") {
    verdict = breaker.recordEdit(
      {
        file: payload.file,
        diffText: payload.diffText,
        addedText: payload.addedText,
        removedText: payload.removedText,
        lineRange: payload.lineRange,
      },
      cwd,
    );
  } else if (payload.event === "check") {
    verdict = breaker.recordCheck({
      command: payload.command,
      outcome: payload.outcome,
      errorFingerprint: payload.errorFingerprint,
      output: payload.output,
    });
  } else {
    verdict = breaker.evaluateStop(payload.diffText ?? "", cwd);
  }

  await saveBreaker(cwd, breaker);
  return verdict;
}
