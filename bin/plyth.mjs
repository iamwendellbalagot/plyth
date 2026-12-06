#!/usr/bin/env node
import { runCli } from "../dist/cli.js";

try {
  const code = await runCli(process.argv.slice(2));
  process.exitCode = code;
} catch (error) {
  process.stderr.write(
    `PLYTH error: ${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exitCode = 1;
}
