import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Command } from "commander";
import { findPackageRoot } from "../config/loader.ts";
import { buildJsonSchema } from "../config/schema.ts";
import { type ApplyOptions, runApply } from "./commands/apply.ts";
import { type ExportOptions, runExport } from "./commands/export.ts";
import { runInvite } from "./commands/invite.ts";
import { type PlanOptions, runPlan } from "./commands/plan.ts";
import { type PruneDeps, type PruneOptions, runPrune } from "./commands/prune.ts";
import { runValidate } from "./commands/validate.ts";
import { type CliIO, ExitCode, processIO } from "./io.ts";

export const DEFAULT_SCHEMA_PATH = "schema/disco-seed.schema.json";

function packageVersion(): string {
  try {
    const pkg = path.join(findPackageRoot(), "package.json");
    return JSON.parse(fs.readFileSync(pkg, "utf8")).version ?? "0.0.0";
  } catch {
    return "0.0.0";
  }
}

/** Writes the JSON Schema to `out` (or stdout for "-"). */
export function runSchema(out: string, io: CliIO): number {
  const json = `${JSON.stringify(buildJsonSchema(), null, 2)}\n`;
  if (out === "-") {
    io.stdout(json.trimEnd());
    return ExitCode.Ok;
  }
  const target = path.resolve(io.cwd, out);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, json);
  io.stdout(io.colors.green(`✓ wrote ${path.relative(io.cwd, target) || target}`));
  return ExitCode.Ok;
}

/** Dependencies tests can swap: config loading, the Discord client, the clock, prompts. */
export type AppDeps = PruneDeps;

export function createApp(io: CliIO = processIO(), deps: AppDeps = {}): Command {
  const program = new Command();
  program
    .name("disco-seed")
    .description("Configure a Discord server from one YAML file.")
    .version(packageVersion())
    .showHelpAfterError();

  program
    .command("validate")
    .description("check a config file (and everything it extends) without touching Discord")
    .argument("<file>", "path to the YAML config")
    .action((file: string) => {
      process.exitCode = runValidate(file, io, deps);
    });

  program
    .command("schema")
    .description("write the JSON Schema used for editor autocompletion")
    .option("-o, --out <path>", 'output file, or "-" for stdout', DEFAULT_SCHEMA_PATH)
    .action((options: { out: string }) => {
      process.exitCode = runSchema(options.out, io);
    });

  program
    .command("plan")
    .description("show what apply would change on your server (read-only)")
    .argument("<file>", "path to the YAML config")
    .option("-s, --server <id>", "server ID (default: DISCORD_GUILD_ID, or the bot's only server)")
    .option("--detailed-exitcode", "exit with 10 when there are changes, 0 when there are none")
    .option("-v, --verbose", "list every permission in long permission changes")
    .action(async (file: string, options: PlanOptions) => {
      process.exitCode = await runPlan(file, options, io, deps);
    });

  program
    .command("apply")
    .description("make the changes plan shows (asks first, saves a snapshot)")
    .argument("<file>", "path to the YAML config")
    .option("-s, --server <id>", "server ID (default: DISCORD_GUILD_ID, or the bot's only server)")
    .option("-y, --yes", "apply without asking (needed when not run in a terminal)")
    .option("--no-snapshot", "do not save the server to .disco-seed/snapshots first")
    .option("-v, --verbose", "list every permission in long permission changes")
    .action(async (file: string, options: ApplyOptions) => {
      process.exitCode = await runApply(file, options, io, deps);
    });

  program
    .command("prune")
    .description("delete roles, categories and channels that are not in your config (asks first)")
    .argument("<file>", "path to the YAML config")
    .option("-s, --server <id>", "server ID (default: DISCORD_GUILD_ID, or the bot's only server)")
    .option("-y, --yes", "delete without asking; needs --all or --only")
    .option("--all", "delete every item prune lists")
    .option(
      "--only <name>",
      "delete this item (role:Name, category:Name, channel:Category/name, or a unique name); repeatable",
      (value: string, previous: string[] = []) => [...previous, value],
    )
    .option("--no-snapshot", "do not save the server to .disco-seed/snapshots first")
    .option("-v, --verbose", "also show the other changes your config has pending")
    .action(async (file: string, options: PruneOptions) => {
      process.exitCode = await runPrune(file, options, io, deps);
    });

  program
    .command("export")
    .description("write your server as a Disco Seed config (read-only)")
    .option("-s, --server <id>", "server ID (default: DISCORD_GUILD_ID, or the bot's only server)")
    .option("-o, --out <file>", 'output file, or "-" for stdout (default)')
    .action(async (options: ExportOptions) => {
      process.exitCode = await runExport(options, io, deps);
    });

  program
    .command("invite")
    .description("print the link that adds your bot to a server")
    .action(async () => {
      process.exitCode = await runInvite(io, deps);
    });

  return program;
}

function isEntryPoint(): boolean {
  const argv1 = process.argv[1];
  if (!argv1) return false;
  try {
    return fs.realpathSync(argv1) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isEntryPoint()) {
  await createApp().parseAsync(process.argv);
}
