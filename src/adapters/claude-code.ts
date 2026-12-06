import { isAbsolute, relative } from "node:path";
import { synthesizeSingleFileDiff } from "../auditors/diff-parser.ts";
import { readGitDiff } from "../git-diff.ts";
import { loadBreaker, saveBreaker } from "../state-store.ts";
import type { CircuitVerdict } from "../types.ts";

export interface ClaudeCodeHookPayload {
  hook_event_name?: string;
  tool_name?: string;
  tool_input?: Record<string, unknown>;
  tool_response?: Record<string, unknown>;
  cwd?: string;
}

export interface ClaudeCodeHookResponse {
  decision?: "block";
  reason?: string;
  hookSpecificOutput?: {
    hookEventName: string;
    additionalContext: string;
  };
}

const VERIFICATION_CMD_RE =
  /(?:^|\s|&&|\|\||;)(?:npm\s+(?:test|run\s+(?:test|typecheck|build|lint|check))\b|pnpm\s+(?:test|typecheck|build|lint|check|vitest|exec\s+vitest)\b|yarn\s+(?:test|typecheck|build|lint)\b|npx\s+(?:vitest|jest|tsc|eslint|prettier)\b|vitest\b|jest\b|pytest\b|python3?\s+-m\s+pytest\b|cargo\s+(?:test|check|clippy|build)\b|go\s+test\b|tsc\b|eslint\b|ruff\b)/i;

function relPathForCwd(filePath: string, cwd: string): string {
  const rel = isAbsolute(filePath) ? relative(cwd, filePath) : filePath;
  return rel.replace(/\\/g, "/");
}

function buildDiffFromClaudeInput(
  file: string,
  toolName: string,
  input: Record<string, unknown>,
  cwd: string,
): string {
  try {
    const live = readGitDiff(cwd, { paths: [file] });
    if (live.trim()) return live;
  } catch {
    // Non-git workspace or untracked file: synthesize directly from hook input.
  }

  if (toolName === "Edit") {
    return synthesizeSingleFileDiff(
      file,
      typeof input.old_string === "string" ? input.old_string : "",
      typeof input.new_string === "string" ? input.new_string : "",
    );
  }
  if (toolName === "MultiEdit" && Array.isArray(input.edits)) {
    const removed = input.edits
      .map((e) =>
        e && typeof e === "object" && typeof (e as Record<string, unknown>).old_string === "string"
          ? ((e as Record<string, unknown>).old_string as string)
          : "",
      )
      .filter(Boolean)
      .join("\n");
    const added = input.edits
      .map((e) =>
        e && typeof e === "object" && typeof (e as Record<string, unknown>).new_string === "string"
          ? ((e as Record<string, unknown>).new_string as string)
          : "",
      )
      .filter(Boolean)
      .join("\n");
    return synthesizeSingleFileDiff(file, removed, added);
  }
  const content = typeof input.content === "string" ? input.content : "";
  return synthesizeSingleFileDiff(file, "", content);
}

function extractBashFailure(
  response: Record<string, unknown> | undefined,
): { failed: boolean; output: string } {
  if (!response) return { failed: false, output: "" };
  const exitCode =
    typeof response.exit_code === "number"
      ? response.exit_code
      : typeof response.exitCode === "number"
        ? response.exitCode
        : typeof response.code === "number"
          ? response.code
          : 0;
  const isError = response.is_error === true || exitCode !== 0;
  const stderr = typeof response.stderr === "string" ? response.stderr : "";
  const stdout = typeof response.stdout === "string" ? response.stdout : "";
  const text = typeof response.text === "string" ? response.text : "";
  return {
    failed: isError,
    output: [stderr, stdout, text].filter(Boolean).join("\n"),
  };
}

export function verdictToClaudeHookResponse(
  hookEventName: string,
  verdict: CircuitVerdict,
): ClaudeCodeHookResponse {
  if (verdict.state === "ok") return {};
  if (verdict.state === "hard_trip") {
    return {
      decision: "block",
      reason: verdict.guidance,
      hookSpecificOutput: {
        hookEventName,
        additionalContext: verdict.guidance,
      },
    };
  }
  return {
    hookSpecificOutput: {
      hookEventName,
      additionalContext: verdict.guidance,
    },
  };
}

/**
 * Process one Claude Code hook invocation (`PostToolUse` or `Stop`) and persist
 * `.plyth/state.json` under the target project directory.
 */
export async function handleClaudeCodeHook(
  payload: ClaudeCodeHookPayload,
  defaultCwd = process.cwd(),
): Promise<{ verdict: CircuitVerdict; response: ClaudeCodeHookResponse }> {
  const cwd = payload.cwd ?? defaultCwd;
  const hookEventName =
    payload.hook_event_name ?? (payload.tool_name ? "PostToolUse" : "Stop");
  const breaker = await loadBreaker(cwd);
  let verdict: CircuitVerdict;

  if (hookEventName === "Stop") {
    let diffText = "";
    try {
      diffText = readGitDiff(cwd);
    } catch {
      diffText = "";
    }
    verdict = breaker.evaluateStop(diffText, cwd);
    await saveBreaker(cwd, breaker);
    return {
      verdict,
      response: verdictToClaudeHookResponse(hookEventName, verdict),
    };
  }

  const toolName = payload.tool_name ?? "";
  const input = payload.tool_input ?? {};

  if (
    toolName === "Edit" ||
    toolName === "MultiEdit" ||
    toolName === "Write"
  ) {
    const rawPath =
      typeof input.file_path === "string"
        ? input.file_path
        : typeof input.path === "string"
          ? input.path
          : undefined;
    if (rawPath) {
      const file = relPathForCwd(rawPath, cwd);
      const diffText = buildDiffFromClaudeInput(file, toolName, input, cwd);
      verdict = breaker.recordEdit({ file, diffText }, cwd);
      await saveBreaker(cwd, breaker);
      return {
        verdict,
        response: verdictToClaudeHookResponse(hookEventName, verdict),
      };
    }
  }

  if (toolName === "Bash" && typeof input.command === "string") {
    const command = input.command.trim();
    if (VERIFICATION_CMD_RE.test(command)) {
      const { failed, output } = extractBashFailure(payload.tool_response);
      verdict = breaker.recordCheck({
        command,
        outcome: failed ? "fail" : "pass",
        output,
      });
      await saveBreaker(cwd, breaker);
      return {
        verdict,
        response: verdictToClaudeHookResponse(hookEventName, verdict),
      };
    }
  }

  return {
    verdict: {
      state: "ok",
      trips: [],
      findings: [],
      reuseHints: [],
      summary: "PLYTH: ignored non-mutating tool event.",
      guidance: "",
    },
    response: {},
  };
}
