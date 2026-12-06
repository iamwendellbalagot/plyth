import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { CircuitBreaker } from "./breaker.ts";
import type { BreakerConfig, BreakerSnapshot } from "./types.ts";

export const BREAKER_STATE_RELATIVE_PATH = join(".plyth", "state.json");

export async function readBreakerSnapshot(
  cwd: string,
): Promise<BreakerSnapshot | undefined> {
  try {
    const raw = await readFile(join(cwd, BREAKER_STATE_RELATIVE_PATH), "utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (
      !parsed ||
      typeof parsed !== "object" ||
      (parsed as { version?: unknown }).version !== 1
    ) {
      return undefined;
    }
    return parsed as BreakerSnapshot;
  } catch {
    return undefined;
  }
}

export async function loadBreaker(
  cwd: string,
  config: Partial<BreakerConfig> = {},
): Promise<CircuitBreaker> {
  const snapshot = await readBreakerSnapshot(cwd);
  return snapshot
    ? CircuitBreaker.fromJSON(snapshot, config)
    : new CircuitBreaker(config);
}

export async function saveBreaker(
  cwd: string,
  breaker: CircuitBreaker,
): Promise<void> {
  const dir = join(cwd, ".plyth");
  await mkdir(dir, { recursive: true });
  const target = join(cwd, BREAKER_STATE_RELATIVE_PATH);
  const tmp = join(dir, `.state-${randomUUID()}.tmp`);
  await writeFile(tmp, `${JSON.stringify(breaker.toJSON(), null, 2)}\n`, "utf8");
  await rename(tmp, target);
}

export async function resetBreaker(cwd: string): Promise<void> {
  await rm(join(cwd, BREAKER_STATE_RELATIVE_PATH), { force: true });
}
