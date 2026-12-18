import fs from "node:fs";
import path from "node:path";
import { ReachError } from "../discord/errors.ts";

export interface EnvSource {
  /** Directory searched for `.env`. */
  cwd: string;
  /** Environment variables; defaults to process.env. */
  env?: NodeJS.ProcessEnv;
}

/**
 * Loads `.env` from the working directory into process.env (when present;
 * existing variables win, as with Node's loader). Only used for the real CLI.
 */
export function loadDotEnv(cwd: string): void {
  const file = path.join(cwd, ".env");
  if (!fs.existsSync(file)) return;
  process.loadEnvFile(file);
}

/** Reads DISCORD_BOT_TOKEN. Never logs or echoes the value. */
export function readToken(env: NodeJS.ProcessEnv = process.env): string {
  const token = env.DISCORD_BOT_TOKEN?.trim();
  if (!token) {
    throw new ReachError(
      "DISCORD_BOT_TOKEN is not set",
      [
        "Disco Seed talks to Discord through your own bot. Create one (about 5 minutes) by",
        'following "Create your bot" in the README, then copy .env.example to .env and put',
        "the token after DISCORD_BOT_TOKEN=.",
      ].join("\n"),
    );
  }
  return token;
}

/** The server ID from DISCORD_GUILD_ID, if set. */
export function readGuildId(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const id = env.DISCORD_GUILD_ID?.trim();
  return id ? id : undefined;
}
