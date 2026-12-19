import path from "node:path";
import { confirm, isCancel, multiselect } from "@clack/prompts";
import { describeChange, Executor } from "../../apply/executor.ts";
import { type Snapshot, writeSnapshot } from "../../apply/snapshot.ts";
import { ConfigError, formatIssue } from "../../config/errors.ts";
import { StateReader } from "../../discord/reader.ts";
import { diff } from "../../plan/diff.ts";
import { PlanRenderer } from "../../plan/render.ts";
import type { Plan } from "../../plan/types.ts";
import {
  candidateCount,
  channelLabel,
  deleteChanges,
  expandSelection,
  findCandidates,
  type PruneCandidates,
  type PruneOption,
  pruneOptions,
  resolveOnly,
} from "../../prune/candidates.ts";
import { readGuildId } from "../env.ts";
import { type CliIO, ExitCode } from "../io.ts";
import {
  type ApplyDeps,
  type ApplyProgress,
  type ApplyUI,
  lineProgress,
  spinnerProgress,
} from "./apply.ts";
import { connect, reportReachError } from "./discord.ts";
import { pickGuild } from "./plan.ts";
import { type CompiledConfig, compileConfig, reportConfigError } from "./validate.ts";

export interface PruneOptions {
  /** Server (guild) ID; falls back to DISCORD_GUILD_ID, then the bot's only server. */
  server?: string;
  /** Delete without asking. Needs --all or --only. */
  yes?: boolean;
  /** Delete every item prune offers. */
  all?: boolean;
  /** Delete only these items (`role:Name`, `category:Name`, `channel:Category/name`, or a name). */
  only?: string[];
  /** false (`--no-snapshot`) skips saving the server before the first delete. */
  snapshot?: boolean;
  /** Also show the other changes the plan has pending. */
  verbose?: boolean;
}

/** How prune talks to the person running it. Tests swap these. */
export interface PruneUI extends ApplyUI {
  /**
   * Lets the person pick items, with nothing selected to start with. Resolves the
   * selected values (Discord IDs), or undefined when the prompt was cancelled.
   */
  select(message: string, options: PruneOption[]): Promise<string[] | undefined>;
}

export type PruneDeps = ApplyDeps & { ui?: Partial<PruneUI> };

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

const ONLY_HELP = [
  "  --all            delete everything listed above",
  "  --only <name>    delete one item; repeat it for more. <name> is role:Name,",
  "                   category:Name, channel:Category/name, or just the name when",
  "                   only one item has it",
];

/**
 * `disco-seed prune <file>`: deletes roles, categories and channels that are on the
 * server but not in the config, after the person picks them (or names them with
 * --only / --all) and confirms. Protected items are never offered.
 */
export async function runPrune(
  file: string,
  options: PruneOptions,
  io: CliIO,
  deps: PruneDeps = {},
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
  // Prune needs the unmanaged list even when the config hides it from plan.
  const desired = {
    ...compiled.state,
    options: { ...compiled.state.options, warnUnmanaged: true },
  };

  try {
    const { discord, env } = connect(io, deps);
    const guildId = await pickGuild(discord, options.server ?? readGuildId(env), io);
    const reader = new StateReader(discord);
    const { live, raw } = await reader.readWithRaw(guildId);
    const plan = diff(desired, live);
    const serverName = live.guild.name ?? guildId;
    io.stdout(c.bold(`Pruning ${file} against "${serverName}" (${guildId})`));
    io.stdout("");

    const candidates = findCandidates({ plan, live, raw, desired });
    const total = candidateCount(candidates);
    if (candidates.unmanaged === 0) {
      io.stdout(
        c.green(
          `Nothing to prune: every role, category and channel on ${serverName} is in your config.`,
        ),
      );
      return ExitCode.Ok;
    }
    printCandidates(candidates, io);
    pendingNote(plan, compiled, file, options, io);
    if (total === 0) {
      io.stdout("");
      io.stdout(
        c.green(
          `Nothing to prune: the items on ${serverName} that are not in your config can't be deleted (see above).`,
        ),
      );
      return ExitCode.Ok;
    }

    // --- what to delete ---
    const only = options.only ?? [];
    const named = options.all === true || only.length > 0;
    if (options.yes && !named) {
      io.stderr("");
      io.stderr(c.red("✗ prune --yes also needs to know what to delete. Add one of:"));
      for (const line of ONLY_HELP) io.stderr(line);
      return ExitCode.NotConfirmed;
    }
    if (!options.yes && !ui.interactive) {
      io.stderr("");
      io.stderr(
        c.red(
          "✗ prune needs a yes before it deletes anything, and there is no terminal to ask in.",
        ),
      );
      io.stderr("  Run it in a terminal, or add --yes together with one of:");
      for (const line of ONLY_HELP) io.stderr(line);
      return ExitCode.NotConfirmed;
    }

    let ids: string[];
    if (options.all) {
      ids = [...candidates.roles, ...candidates.categories, ...candidates.channels].map(
        (i) => i.id,
      );
    } else if (only.length > 0) {
      const resolved = resolveOnly(candidates, only);
      if (resolved.errors.length > 0) {
        io.stderr("");
        for (const e of resolved.errors) io.stderr(c.red(`✗ ${e}`));
        io.stderr("  Nothing was deleted.");
        return ExitCode.NotConfirmed;
      }
      ids = resolved.ids;
    } else {
      const picked = await ui.select(
        "Pick what to delete (space to select, enter to continue)",
        pruneOptions(candidates),
      );
      if (picked === undefined) {
        io.stderr("Cancelled. Nothing was deleted.");
        return ExitCode.NotConfirmed;
      }
      ids = picked;
    }
    const selected = expandSelection(candidates, ids);
    if (selected.length === 0) {
      io.stdout("Nothing deleted.");
      return ExitCode.Ok;
    }

    io.stdout("");
    io.stdout(c.bold(`Prune: ${selected.length} to delete.`));
    for (const item of selected) io.stdout(c.red(`  - ${item.label}`));
    io.stdout("");
    if (!options.yes) {
      const question = `Delete ${plural(selected.length, "item")} from ${serverName}? Messages in deleted channels can't be recovered, even from a snapshot.`;
      if (!(await ui.confirm(question))) {
        io.stderr("Cancelled. Nothing was deleted.");
        return ExitCode.NotConfirmed;
      }
    }

    // --- snapshot, then delete ---
    let snapshot: Snapshot | undefined;
    if (options.snapshot !== false) {
      try {
        snapshot = writeSnapshot({
          live,
          raw,
          cwd: io.cwd,
          source: file,
          action: "pruning",
          ...(deps.now ? { now: deps.now() } : {}),
        });
      } catch (err) {
        io.stderr(
          c.red(
            `✗ could not save the snapshot: ${err instanceof Error ? err.message : String(err)}`,
          ),
        );
        io.stderr("  Nothing was deleted. Fix the problem, or use --no-snapshot.");
        return ExitCode.Failure;
      }
      io.stdout(c.dim(`Snapshot: ${path.relative(io.cwd, snapshot.yaml)}`));
    }

    const deletePlan: Plan = { changes: deleteChanges(selected), warnings: [], blocked: [] };
    const progress = ui.progress();
    const report = await new Executor(discord).execute(deletePlan, desired, live, {
      onEvent: (e) => progress.event(e),
    });
    progress.finish(report.failed === undefined);
    io.stdout("");
    if (report.failed) {
      const { change, message, hint } = report.failed;
      io.stderr(
        c.red(
          `✗ Stopped after ${report.done.length} of ${plural(report.total, "deletion")}: ${describeChange(change, desired)} failed: ${message}`,
        ),
      );
      if (hint) io.stderr(`  ${hint}`);
      io.stderr(
        "  Nothing was rolled back; fix the problem and run prune again — it only offers what's left.",
      );
      if (snapshot) io.stderr(`  Snapshot: ${path.relative(io.cwd, snapshot.yaml)}`);
      return ExitCode.ApplyFailed;
    }

    // One more read, to confirm the items are really gone.
    const after = await reader.read(guildId);
    const present = new Set(
      [...after.roles, ...after.categories, ...after.channels].map((i) => i.id),
    );
    const left = selected.filter((i) => present.has(i.id));
    if (left.length > 0) {
      io.stdout(
        c.yellow(
          `! Discord still lists ${plural(left.length, "item")} after deleting; run prune again, and report it if it keeps happening:`,
        ),
      );
      for (const item of left) io.stdout(c.yellow(`  ! ${item.label}`));
    }
    io.stdout(c.green(`✓ Deleted ${plural(report.done.length, "item")}`));
    return ExitCode.Ok;
  } catch (err) {
    return reportReachError(err, io);
  }
}

function printCandidates(candidates: PruneCandidates, io: CliIO): void {
  const c = io.colors;
  const nested = new Set(candidates.categories.flatMap((cat) => cat.children.map((ch) => ch.id)));
  const sections: Array<[string, string[]]> = [
    ["Roles", candidates.roles.map((r) => c.red(`  - ${r.name}`))],
    [
      "Categories",
      candidates.categories.flatMap((cat) => [
        c.red(`  - ${cat.name}`),
        ...cat.children.map((ch) =>
          c.red(`      └ ${channelLabel(ch.name, ch.channelKind, null)}`),
        ),
      ]),
    ],
    [
      "Channels",
      candidates.channels.filter((ch) => !nested.has(ch.id)).map((ch) => c.red(`  - ${ch.label}`)),
    ],
  ];
  let first = true;
  for (const [title, lines] of sections) {
    if (lines.length === 0) continue;
    if (!first) io.stdout("");
    first = false;
    io.stdout(c.bold(title));
    for (const line of lines) io.stdout(line);
  }
  if (candidates.kept.length > 0) {
    if (!first) io.stdout("");
    io.stdout(c.bold(c.gray("Kept (prune never deletes these)")));
    for (const k of candidates.kept) io.stdout(c.gray(`  ${k.label}: ${k.reason}`));
  }
  if (candidateCount(candidates) > 0) {
    io.stdout("");
    // Kept under 80 columns: a wrapped line throws off the picker's redraw in some terminals.
    io.stdout(c.dim("Deleting a category also deletes its channels."));
    io.stdout(c.dim("A channel can also be deleted on its own."));
  }
}

function pendingNote(
  plan: Plan,
  compiled: CompiledConfig,
  file: string,
  options: PruneOptions,
  io: CliIO,
): void {
  const pending = plan.changes.length;
  if (pending === 0) return;
  const c = io.colors;
  io.stdout("");
  io.stdout(
    c.yellow(
      `! Your server has ${plural(pending, "other change")} pending; run apply first (disco-seed apply ${file}).`,
    ),
  );
  io.stdout(
    c.yellow(
      "  Channels are matched by name within their category: a channel your config puts in a different category counts as not in your config here, and apply creates a new one rather than moving it.",
    ),
  );
  if (options.verbose) {
    const renderer = new PlanRenderer({
      desired: compiled.state,
      source: file,
      colors: c,
      verbose: true,
    });
    const pendingOnly: Plan = { ...plan, warnings: [] };
    for (const line of renderer.render(pendingOnly)) io.stdout(`  ${line}`);
  }
}

/** Prompts from @clack/prompts in a terminal; plain lines otherwise. */
function defaultUI(io: CliIO): PruneUI {
  const interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY);
  return {
    interactive,
    async confirm(message) {
      const answer = await confirm({ message, initialValue: false });
      return !isCancel(answer) && answer === true;
    },
    async select(message, options) {
      const answer = await multiselect<string>({
        message,
        options,
        initialValues: [],
        required: false,
      });
      return isCancel(answer) ? undefined : answer;
    },
    progress: (): ApplyProgress => (interactive ? spinnerProgress() : lineProgress(io)),
  };
}
