import path from "node:path";
import { ConfigError, formatIssue } from "../../config/errors.ts";
import { INVITE_HINT, ReachError } from "../../discord/errors.ts";
import type { DiscordPort } from "../../discord/port.ts";
import { StateReader } from "../../discord/reader.ts";
import { diff } from "../../plan/diff.ts";
import { PlanRenderer } from "../../plan/render.ts";
import type { Plan } from "../../plan/types.ts";
import { readGuildId } from "../env.ts";
import { type CliIO, ExitCode } from "../io.ts";
import { connect, type DiscordDeps, reportReachError } from "./discord.ts";
import {
  type CompiledConfig,
  compileConfig,
  reportConfigError,
  type ValidateDeps,
} from "./validate.ts";

export interface PlanOptions {
  /** Server (guild) ID; falls back to DISCORD_GUILD_ID, then the bot's only server. */
  server?: string;
  /** Exit with 10 instead of 0 when the plan has changes. */
  detailedExitcode?: boolean;
  /** Show every permission name in long permission changes. */
  verbose?: boolean;
}

export type PlanDeps = ValidateDeps & DiscordDeps;

/** `disco-seed plan <file>`: shows what apply would change. Never writes to Discord. */
export async function runPlan(
  file: string,
  options: PlanOptions,
  io: CliIO,
  deps: PlanDeps = {},
): Promise<number> {
  const c = io.colors;
  let compiled: CompiledConfig;
  try {
    compiled = compileConfig(path.resolve(io.cwd, file), deps);
  } catch (err) {
    if (err instanceof ConfigError) {
      reportConfigError(err, file, io);
      return ExitCode.InvalidConfig;
    }
    return reportReachError(err, io);
  }
  for (const warning of compiled.warnings) io.stderr(c.yellow(formatIssue(warning, io.cwd)));

  try {
    const { discord, env } = connect(io, deps);
    const guildId = await pickGuild(discord, options.server ?? readGuildId(env), io);
    const live = await new StateReader(discord).read(guildId);
    const plan = diff(compiled.state, live);
    io.stdout(c.bold(`Planning ${file} against "${live.guild.name}" (${guildId})`));
    io.stdout("");
    const renderer = new PlanRenderer({
      desired: compiled.state,
      source: file,
      colors: c,
      verbose: options.verbose ?? false,
    });
    for (const line of renderer.render(plan)) io.stdout(line);
    for (const line of nextStep(plan, file, guildId)) io.stdout(c.dim(line));
    if (options.detailedExitcode && plan.changes.length > 0) return ExitCode.Changes;
    return ExitCode.Ok;
  } catch (err) {
    return reportReachError(err, io);
  }
}

/** The command to run next: apply when there are changes, else prune when items are unmanaged. */
export function nextStep(plan: Plan, file: string, guildId: string): string[] {
  const target = `${shellArg(file)} --server ${guildId}`;
  if (plan.changes.length > 0) {
    return ["", "Looks good? Apply it with:", `  disco-seed apply ${target}`];
  }
  if (plan.warnings.some((w) => w.kind === "unmanaged")) {
    return ["", "To remove the items not in your config:", `  disco-seed prune ${target}`];
  }
  return [];
}

/** Quotes a path for copy-paste when it holds spaces or quotes. */
function shellArg(value: string): string {
  return /[\s"']/.test(value) ? `"${value.replaceAll('"', '\\"')}"` : value;
}

/** Resolves which server to plan against. */
export async function pickGuild(
  discord: DiscordPort,
  explicit: string | undefined,
  io: CliIO,
): Promise<string> {
  if (explicit) return explicit;
  const guilds = await discord.getCurrentUserGuilds();
  const [only] = guilds;
  if (guilds.length === 0) {
    throw new ReachError("the bot is not in any server yet", INVITE_HINT);
  }
  if (guilds.length === 1 && only) {
    io.stderr(io.colors.dim(`Using "${only.name}" (${only.id}), the only server the bot is in.`));
    return only.id;
  }
  throw new ReachError(
    `the bot is in ${guilds.length} servers; choose one with --server <id> or DISCORD_GUILD_ID`,
    guilds.map((g) => `${g.id}  ${g.name}`).join("\n"),
  );
}
