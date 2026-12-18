import { DiscordAdapter } from "../../discord/adapter.ts";
import { ReachError } from "../../discord/errors.ts";
import type { DiscordPort } from "../../discord/port.ts";
import { loadDotEnv, readToken } from "../env.ts";
import { type CliIO, ExitCode } from "../io.ts";

export interface DiscordDeps {
  /** Builds the Discord client from a token. Tests pass a FakeDiscord. */
  connect?: (token: string) => DiscordPort;
  /**
   * Environment variables. When omitted, `.env` in the working directory is loaded
   * into process.env and process.env is used.
   */
  env?: NodeJS.ProcessEnv;
}

/** Reads the token and returns a connected DiscordPort plus the environment used. */
export function connect(
  io: CliIO,
  deps: DiscordDeps,
): { discord: DiscordPort; env: NodeJS.ProcessEnv } {
  let env = deps.env;
  if (!env) {
    loadDotEnv(io.cwd);
    env = process.env;
  }
  const token = readToken(env);
  const discord = deps.connect ? deps.connect(token) : new DiscordAdapter(token);
  return { discord, env };
}

/** Prints a ReachError (message and hint) and returns exit code 3; other errors return 1. */
export function reportReachError(err: unknown, io: CliIO): number {
  if (!(err instanceof ReachError)) {
    io.stderr(io.colors.red(`✗ ${err instanceof Error ? err.message : String(err)}`));
    return ExitCode.Failure;
  }
  io.stderr(io.colors.red(`✗ ${err.message}`));
  if (err.hint) for (const line of err.hint.split("\n")) io.stderr(`  ${line}`);
  return ExitCode.Unreachable;
}
