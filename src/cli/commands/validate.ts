import path from "node:path";
import { ConfigError, formatIssue, type Issue } from "../../config/errors.ts";
import { ConfigLoader } from "../../config/loader.ts";
import { PresetRegistry } from "../../config/presets.ts";
import { Normalizer } from "../../model/normalize.ts";
import type { ServerState } from "../../model/state.ts";
import { type CliIO, ExitCode } from "../io.ts";

export interface ValidateDeps {
  loader?: ConfigLoader;
  presets?: PresetRegistry;
}

/** Lets tests fix the time used in exports and snapshot names. */
export interface ApplyClock {
  now?: () => Date;
}

export interface CompiledConfig {
  state: ServerState;
  warnings: Issue[];
  files: string[];
}

/** Load, merge, validate and normalize a config. Throws ConfigError on any error. */
export function compileConfig(file: string, deps: ValidateDeps = {}): CompiledConfig {
  const loader = deps.loader ?? new ConfigLoader();
  const presets = deps.presets ?? PresetRegistry.builtin(loader.packageRoot);
  const loaded = loader.load(file);
  const { state, warnings } = new Normalizer(presets).normalize(loaded);
  return { state, warnings: [...loaded.warnings, ...warnings], files: loaded.files };
}

const plural = (n: number, word: string, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;

/** Prints every issue of a ConfigError and a one-line total to stderr. */
export function reportConfigError(err: ConfigError, file: string, io: CliIO): void {
  const c = io.colors;
  for (const issue of err.issues) {
    const line = formatIssue(issue, io.cwd);
    io.stderr(issue.severity === "error" ? c.red(line) : c.yellow(line));
  }
  io.stderr(c.red(`✗ ${file} has ${plural(err.errors.length, "error")}`));
}

/** `disco-seed validate <file>`: returns the process exit code. */
export function runValidate(file: string, io: CliIO, deps: ValidateDeps = {}): number {
  const c = io.colors;
  let compiled: CompiledConfig;
  try {
    compiled = compileConfig(path.resolve(io.cwd, file), deps);
  } catch (err) {
    if (!(err instanceof ConfigError)) {
      io.stderr(c.red(`✗ ${err instanceof Error ? err.message : String(err)}`));
      return ExitCode.Failure;
    }
    reportConfigError(err, file, io);
    return ExitCode.InvalidConfig;
  }

  for (const warning of compiled.warnings) io.stderr(c.yellow(formatIssue(warning, io.cwd)));
  const { state } = compiled;
  const roleCount = state.roles.length + (state.everyone ? 1 : 0);
  io.stdout(
    c.green(
      `✓ ${file} is valid: ${plural(roleCount, "role")}, ${plural(state.categories.length, "category", "categories")}, ${plural(state.channels.length, "channel")}`,
    ),
  );
  return ExitCode.Ok;
}
