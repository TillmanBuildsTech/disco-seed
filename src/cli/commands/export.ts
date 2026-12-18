import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ConfigError } from "../../config/errors.ts";
import { StateReader } from "../../discord/reader.ts";
import { exportConfig } from "../../export/exporter.ts";
import { readGuildId } from "../env.ts";
import { type CliIO, ExitCode } from "../io.ts";
import { connect, type DiscordDeps, reportReachError } from "./discord.ts";
import { pickGuild } from "./plan.ts";
import { type ApplyClock, compileConfig, type ValidateDeps } from "./validate.ts";

export interface ExportOptions {
  /** Server (guild) ID; falls back to DISCORD_GUILD_ID, then the bot's only server. */
  server?: string;
  /** File to write; stdout when omitted or "-". */
  out?: string;
}

export type ExportDeps = ValidateDeps & DiscordDeps & ApplyClock;

/** `disco-seed export`: writes the server as a Disco Seed config. Read-only on Discord. */
export async function runExport(
  options: ExportOptions,
  io: CliIO,
  deps: ExportDeps = {},
): Promise<number> {
  const c = io.colors;
  try {
    const { discord, env } = connect(io, deps);
    const guildId = await pickGuild(discord, options.server ?? readGuildId(env), io);
    const live = await new StateReader(discord).read(guildId);
    const now = (deps.now ?? (() => new Date()))();
    const { yaml, notes } = exportConfig(live, {
      header: [
        `Exported from "${live.guild.name}" (${guildId}) by disco-seed export`,
        `on ${now.toISOString().replace(/\.\d{3}Z$/, "Z")}.`,
      ],
    });
    for (const note of notes) io.stderr(c.yellow(`! ${note}`));

    const toFile = options.out !== undefined && options.out !== "-";
    const target = toFile ? path.resolve(io.cwd, options.out as string) : undefined;
    if (target) {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, yaml);
    } else {
      io.stdout(yaml.trimEnd());
    }
    checkExport(yaml, io, deps);
    if (target) io.stderr(c.green(`✓ wrote ${path.relative(io.cwd, target) || target}`));
    return ExitCode.Ok;
  } catch (err) {
    return reportReachError(err, io);
  }
}

/**
 * Validates the export and warns when it would not pass `disco-seed validate` as is,
 * e.g. a text channel name Discord kept with capitals. The export is written either way.
 */
function checkExport(yaml: string, io: CliIO, deps: ValidateDeps): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "disco-seed-export-"));
  try {
    const file = path.join(dir, "export.yaml");
    fs.writeFileSync(file, yaml);
    compileConfig(file, deps);
  } catch (err) {
    if (!(err instanceof ConfigError)) throw err;
    io.stderr(
      io.colors.yellow(
        "! The export does not pass `disco-seed validate` as is; fix these before applying it:",
      ),
    );
    for (const issue of err.errors) {
      io.stderr(io.colors.yellow(`  line ${issue.line}:${issue.col} ${issue.message}`));
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
