import { createColors } from "picocolors";

export interface CliIO {
  stdout(line: string): void;
  stderr(line: string): void;
  cwd: string;
  colors: ReturnType<typeof createColors>;
}

export function processIO(): CliIO {
  return {
    stdout: (line) => process.stdout.write(`${line}\n`),
    stderr: (line) => process.stderr.write(`${line}\n`),
    cwd: process.cwd(),
    colors: createColors(),
  };
}

/** Exit codes shared by every command. */
export const ExitCode = {
  Ok: 0,
  Failure: 1,
  InvalidConfig: 2,
  /** Could not reach Discord: missing or rejected token, or the bot is not in the server. */
  Unreachable: 3,
  /** `apply`: a change failed; the ones before it were made. Run apply again after fixing it. */
  ApplyFailed: 4,
  /** `apply`: not confirmed (declined at the prompt, or no terminal and no --yes). */
  NotConfirmed: 5,
  /** `plan --detailed-exitcode`: the plan has changes. */
  Changes: 10,
} as const;
