import { execFileSync } from "node:child_process";

export function readGitDiff(
  cwd: string,
  options: { staged?: boolean; base?: string; paths?: readonly string[] } = {},
): string {
  const args = ["-c", "core.pager=cat", "diff", "--no-color", "--unified=3"];
  if (options.staged) {
    args.push("--cached");
  } else if (options.base) {
    args.push(options.base);
  } else {
    args.push("HEAD");
  }
  if (options.paths && options.paths.length > 0) {
    args.push("--", ...options.paths);
  }
  try {
    return execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      maxBuffer: 4 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (firstError) {
    // Fallback for repos without an initial commit (use working tree diff)
    if (!options.staged && !options.base) {
      try {
        return execFileSync(
          "git",
          [
            "-c",
            "core.pager=cat",
            "diff",
            "--no-color",
            "--unified=3",
            ...(options.paths?.length ? ["--", ...options.paths] : []),
          ],
          {
            cwd,
            encoding: "utf8",
            maxBuffer: 4 * 1024 * 1024,
            stdio: ["ignore", "pipe", "pipe"],
          },
        );
      } catch {
        throw firstError;
      }
    }
    throw firstError;
  }
}
