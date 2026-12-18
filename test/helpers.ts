import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createColors } from "picocolors";
import type { CliIO } from "../src/cli/io.ts";
import { ConfigError, type Issue } from "../src/config/errors.ts";
import { ConfigLoader, type LoadedConfig } from "../src/config/loader.ts";
import { PresetRegistry } from "../src/config/presets.ts";
import { Normalizer } from "../src/model/normalize.ts";
import type { ServerState } from "../src/model/state.ts";

export const ROOT = path.resolve(import.meta.dirname, "..");
export const FIXTURES = path.join(ROOT, "test", "fixtures");

export const loader = new ConfigLoader({ packageRoot: ROOT });
export const presets = PresetRegistry.builtin(ROOT);

/** Writes files into a fresh temp dir and returns its path. Leading indentation is stripped. */
export function writeFiles(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "disco-seed-"));
  for (const [name, text] of Object.entries(files)) {
    const target = path.join(dir, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, dedent(text));
  }
  return dir;
}

export function dedent(text: string): string {
  const lines = text.replace(/^\n/, "").split("\n");
  const indent = Math.min(
    ...lines.filter((l) => l.trim()).map((l) => l.match(/^ */)?.[0].length ?? 0),
  );
  return lines.map((l) => l.slice(indent)).join("\n");
}

export function loadYaml(text: string, extra: Record<string, string> = {}): LoadedConfig {
  const dir = writeFiles({ "config.yaml": text, ...extra });
  return loader.load(path.join(dir, "config.yaml"));
}

export function normalizeYaml(text: string, extra: Record<string, string> = {}): ServerState {
  return new Normalizer(presets).normalize(loadYaml(text, extra)).state;
}

/** Runs `fn`, expecting a ConfigError, and returns its error issues. */
export function errorsOf(fn: () => unknown): Issue[] {
  try {
    fn();
  } catch (err) {
    if (err instanceof ConfigError) return err.errors;
    throw err;
  }
  throw new Error("expected a ConfigError, but nothing was thrown");
}

/** Short form for assertions: `config.yaml:3:5 message`. */
export function brief(issue: Issue): string {
  return `${path.basename(issue.file)}:${issue.line}:${issue.col} ${issue.message}`;
}

export function memoryIO(cwd = ROOT): CliIO & { out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    cwd,
    stdout: (line) => out.push(line),
    stderr: (line) => err.push(line),
    colors: createColors(false),
  };
}
