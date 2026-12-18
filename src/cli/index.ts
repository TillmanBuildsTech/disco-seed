import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Command } from "commander";
import { findPackageRoot } from "../config/loader.ts";
import { buildJsonSchema } from "../config/schema.ts";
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

export function createApp(io: CliIO = processIO()): Command {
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
      process.exitCode = runValidate(file, io);
    });

  program
    .command("schema")
    .description("write the JSON Schema used for editor autocompletion")
    .option("-o, --out <path>", 'output file, or "-" for stdout', DEFAULT_SCHEMA_PATH)
    .action((options: { out: string }) => {
      process.exitCode = runSchema(options.out, io);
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
