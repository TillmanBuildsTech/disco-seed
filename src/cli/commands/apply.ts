import path from "node:path";
import { confirm, isCancel, spinner } from "@clack/prompts";
import {
  type ApplyEvent,
  type ApplyReport,
  describeChange,
  Executor,
} from "../../apply/executor.ts";
import { type Snapshot, writeSnapshot } from "../../apply/snapshot.ts";
import { ConfigError, formatIssue } from "../../config/errors.ts";
import { StateReader } from "../../discord/reader.ts";
import { diff } from "../../plan/diff.ts";
import { PlanRenderer } from "../../plan/render.ts";
import { readGuildId } from "../env.ts";
import { type CliIO, ExitCode } from "../io.ts";
import { connect, reportReachError } from "./discord.ts";
import { type PlanDeps, pickGuild } from "./plan.ts";
import {
  type ApplyClock,
  type CompiledConfig,
  compileConfig,
  reportConfigError,
} from "./validate.ts";

export interface ApplyOptions {
  /** Server (guild) ID; falls back to DISCORD_GUILD_ID, then the bot's only server. */
  server?: string;
  /** Apply without asking. Required when there is no terminal to ask in. */
  yes?: boolean;
  /** false (`--no-snapshot`) skips saving the server before the first write. */
  snapshot?: boolean;
  /** Show every permission name in long permission changes. */
  verbose?: boolean;
}

/** How apply talks to the person running it. Tests swap these. */
export interface ApplyUI {
  /** True when someone can answer a prompt (stdin and stdout are terminals). */
  interactive: boolean;
  /** Asks a yes/no question; resolves true only for an explicit yes. */
  confirm(message: string): Promise<boolean>;
  /** Shows progress while changes are sent. */
  progress(): ApplyProgress;
}

export interface ApplyProgress {
  event(e: ApplyEvent): void;
  /** Called once after the last event; `ok` is false when a change failed. */
  finish(ok: boolean): void;
}

export type ApplyDeps = PlanDeps & ApplyClock & { ui?: Partial<ApplyUI> };

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/**
 * `disco-seed apply <file>`: shows the plan, asks, saves a snapshot, then makes the
 * changes. Stops at the first failed write; running it again does only what is left.
 */
export async function runApply(
  file: string,
  options: ApplyOptions,
  io: CliIO,
  deps: ApplyDeps = {},
): Promise<number> {
  const c = io.colors;
  const ui = { ...defaultUI(io), ...deps.ui };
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
    const reader = new StateReader(discord);
    const { live, raw } = await reader.readWithRaw(guildId);
    const plan = diff(compiled.state, live);
    const renderer = new PlanRenderer({
      desired: compiled.state,
      source: file,
      colors: c,
      verbose: options.verbose ?? false,
    });
    const serverName = live.guild.name ?? guildId;
    io.stdout(c.bold(`Planning ${file} against "${serverName}" (${guildId})`));
    io.stdout("");
    for (const line of renderer.render(plan)) io.stdout(line);
    if (plan.changes.length === 0) return ExitCode.Ok;

    io.stdout("");
    const count = plural(plan.changes.length, "change");
    if (!options.yes) {
      if (!ui.interactive) {
        io.stderr(
          c.red("✗ apply needs a yes before it changes your server, and there is no terminal"),
        );
        io.stderr("  to ask in. Run it in a terminal, or add --yes to apply without asking.");
        return ExitCode.NotConfirmed;
      }
      if (!(await ui.confirm(`Apply ${count} to ${serverName}?`))) {
        io.stderr("Cancelled. Nothing was changed.");
        return ExitCode.NotConfirmed;
      }
    }

    let snapshot: Snapshot | undefined;
    if (options.snapshot !== false) {
      try {
        snapshot = writeSnapshot({
          live,
          raw,
          cwd: io.cwd,
          source: file,
          ...(deps.now ? { now: deps.now() } : {}),
        });
      } catch (err) {
        io.stderr(
          c.red(
            `✗ could not save the snapshot: ${err instanceof Error ? err.message : String(err)}`,
          ),
        );
        io.stderr("  Nothing was changed on Discord. Fix the problem, or use --no-snapshot.");
        return ExitCode.Failure;
      }
      io.stdout(c.dim(`Snapshot: ${path.relative(io.cwd, snapshot.yaml)}`));
    }

    const progress = ui.progress();
    const report = await new Executor(discord).execute(plan, compiled.state, live, {
      onEvent: (e) => progress.event(e),
    });
    progress.finish(report.failed === undefined);
    printReport(report, snapshot, compiled, io);
    if (report.failed) return ExitCode.ApplyFailed;

    // One more read, to catch anything Discord did differently than asked.
    const after = diff(compiled.state, await reader.read(guildId));
    if (after.changes.length > 0) {
      io.stdout("");
      io.stdout(
        c.yellow(
          `! The server still differs from ${file} after applying. This can be a Discord quirk; run apply again, and report it if it keeps happening:`,
        ),
      );
      for (const line of renderer.render(after)) io.stdout(`  ${line}`);
    }
    return ExitCode.Ok;
  } catch (err) {
    return reportReachError(err, io);
  }
}

function printReport(
  report: ApplyReport,
  snapshot: Snapshot | undefined,
  compiled: CompiledConfig,
  io: CliIO,
): void {
  const c = io.colors;
  io.stdout("");
  if (report.skipped.length > 0) {
    io.stdout(c.yellow(`! Skipped ${plural(report.skipped.length, "blocked item")} (see above).`));
  }
  if (!report.failed) {
    io.stdout(c.green(`✓ Applied ${plural(report.done.length, "change")}`));
    return;
  }
  const { change, message, hint } = report.failed;
  io.stderr(
    c.red(
      `✗ Stopped after ${report.done.length} of ${plural(report.total, "change")}: ${describeChange(change, compiled.state)} failed: ${message}`,
    ),
  );
  if (hint) io.stderr(`  ${hint}`);
  io.stderr(
    "  Nothing was rolled back; fix the problem and run apply again — it only does what's left.",
  );
  if (snapshot) io.stderr(`  Snapshot: ${path.relative(io.cwd, snapshot.yaml)}`);
}

/** Prompts and spinner from @clack/prompts in a terminal; plain lines otherwise. */
function defaultUI(io: CliIO): ApplyUI {
  const interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY);
  return {
    interactive,
    async confirm(message) {
      const answer = await confirm({ message, initialValue: false });
      return !isCancel(answer) && answer === true;
    },
    progress: () => (interactive ? spinnerProgress() : lineProgress(io)),
  };
}

/** One line per phase, for logs and tests. */
export function lineProgress(io: CliIO): ApplyProgress {
  return {
    event(e) {
      if (e.type === "phase") io.stdout(io.colors.dim(`${e.label}: ${plural(e.count, "change")}`));
    },
    finish() {},
  };
}

export function spinnerProgress(): ApplyProgress {
  const s = spinner();
  let phase: { label: string; count: number } | undefined;
  return {
    event(e) {
      if (e.type === "phase") {
        if (phase) s.stop(`${phase.label}: ${plural(phase.count, "change")}`);
        phase = { label: e.label, count: e.count };
        s.start(e.label);
      } else if (e.type === "change") {
        s.message(`${phase?.label ?? ""}: ${e.label} (${e.index + 1}/${e.total})`);
      } else if (e.type === "failed") {
        s.error(`${phase?.label ?? ""}: ${e.label} failed`);
        phase = undefined;
      }
    },
    finish(ok) {
      if (ok && phase) s.stop(`${phase.label}: ${plural(phase.count, "change")}`);
      phase = undefined;
    },
  };
}
