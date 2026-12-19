import fs from "node:fs";
import path from "node:path";
import type { RawServer } from "../discord/reader.ts";
import { exportConfig } from "../export/exporter.ts";
import type { LiveState } from "../model/state.ts";

/** Where snapshots go, relative to the working directory. */
export const SNAPSHOT_DIR = path.join(".disco-seed", "snapshots");
/** Snapshots kept per server; older ones are deleted. */
export const SNAPSHOT_KEEP = 20;

const STAMP = /^(\d{4}-\d\d-\d\dT\d\d-\d\d-\d\dZ)(?:-(\d+))?\.(yaml|json)$/;

export interface SnapshotInput {
  live: LiveState;
  raw: RawServer;
  /** Directory the snapshot folder is relative to. */
  cwd: string;
  /** The config about to be applied, for the header. */
  source?: string;
  /** What is about to happen, for the header: "applying" (default) or "pruning". */
  action?: string;
  now?: Date;
  keep?: number;
}

export interface Snapshot {
  /** Absolute path of the YAML config. */
  yaml: string;
  /** Absolute path of the raw API data. */
  json: string;
  /** Snapshots deleted to stay within the limit (absolute paths). */
  pruned: string[];
}

/** `2026-12-18T23-25-09Z`: an ISO time without milliseconds, safe in file names. */
export function snapshotStamp(date: Date): string {
  return date
    .toISOString()
    .replace(/\.\d{3}Z$/, "Z")
    .replace(/:/g, "-");
}

/**
 * Saves the live server before apply changes it: a config that restores it (the
 * exporter's output in explicit mode) and the raw API data it was read from. Throws if
 * anything cannot be written, so apply can stop before touching Discord.
 */
export function writeSnapshot(input: SnapshotInput): Snapshot {
  const now = input.now ?? new Date();
  const guildId = input.live.guildId;
  const dir = path.join(input.cwd, SNAPSHOT_DIR, guildId);
  fs.mkdirSync(dir, { recursive: true });

  const stamp = snapshotStamp(now);
  let base = stamp;
  for (let n = 2; fs.existsSync(path.join(dir, `${base}.yaml`)); n++) base = `${stamp}-${n}`;
  const yamlPath = path.join(dir, `${base}.yaml`);
  const jsonPath = path.join(dir, `${base}.json`);
  const shown = path.relative(input.cwd, yamlPath) || yamlPath;
  const iso = now.toISOString().replace(/\.\d{3}Z$/, "Z");

  const { yaml } = exportConfig(input.live, {
    explicit: true,
    header: [
      `Disco Seed snapshot of "${input.live.guild.name}" (${guildId})`,
      `Taken ${iso}${input.source ? `, before ${input.action ?? "applying"} ${input.source}` : ""}.`,
      `Restore with: disco-seed apply ${shown} --server ${guildId}`,
      `Raw API data: ${path.basename(jsonPath)} next to this file.`,
    ],
  });
  const json = {
    taken_at: iso,
    guild: input.raw.guild,
    roles: input.raw.roles,
    channels: input.raw.channels,
  };
  fs.writeFileSync(jsonPath, `${JSON.stringify(json, null, 2)}\n`);
  fs.writeFileSync(yamlPath, yaml);
  const pruned = pruneSnapshots(dir, input.keep ?? SNAPSHOT_KEEP);
  return { yaml: yamlPath, json: jsonPath, pruned };
}

/** Deletes all but the newest `keep` snapshots (YAML and JSON pairs) in `dir`. */
export function pruneSnapshots(dir: string, keep: number): string[] {
  const groups = new Map<string, { stamp: string; n: number; files: string[] }>();
  for (const name of fs.readdirSync(dir)) {
    const m = STAMP.exec(name);
    if (!m) continue;
    const [, stamp = "", n = "1"] = m;
    const key = `${stamp}-${n}`;
    const group = groups.get(key) ?? { stamp, n: Number(n), files: [] };
    group.files.push(path.join(dir, name));
    groups.set(key, group);
  }
  const sorted = [...groups.values()].sort((a, b) =>
    a.stamp === b.stamp ? a.n - b.n : a.stamp < b.stamp ? -1 : 1,
  );
  const old = sorted.slice(0, Math.max(0, sorted.length - keep)).flatMap((g) => g.files);
  for (const file of old) fs.rmSync(file, { force: true });
  return old;
}
