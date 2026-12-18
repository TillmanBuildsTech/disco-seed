import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { runExport } from "../src/cli/commands/export.ts";
import { runPlan } from "../src/cli/commands/plan.ts";
import { createApp } from "../src/cli/index.ts";
import { ExitCode } from "../src/cli/io.ts";
import { FakeDiscord, type FakeGuild } from "./fake-discord.ts";
import { loader, memoryIO, presets, writeFiles } from "./helpers.ts";
import { gaming, matchingServer } from "./plan-helpers.ts";

const NOW = new Date("2026-12-18T23:25:09.123Z");

function deps(fake: FakeDiscord, env: NodeJS.ProcessEnv = { DISCORD_BOT_TOKEN: "t" }) {
  return { loader, presets, env, connect: () => fake, now: () => NOW };
}

describe("disco-seed export", () => {
  it("prints the server as a config that plans zero changes", async () => {
    const { fake, gid } = await matchingServer(gaming());
    const io = memoryIO();
    expect(await runExport({}, io, deps(fake))).toBe(ExitCode.Ok);
    const yaml = `${io.out.join("\n")}\n`;
    expect(yaml.split("\n").slice(0, 2)).toEqual([
      `# Exported from "Gaming Community" (${gid}) by disco-seed export`,
      "# on 2026-12-18T23:25:09Z.",
    ]);
    expect(fake.writes.length).toBeGreaterThan(0); // from matchingServer's setup
    const before = fake.writes.length;

    const dir = writeFiles({ "exported.yaml": yaml });
    const planIO = memoryIO(dir);
    expect(await runPlan("exported.yaml", {}, planIO, deps(fake))).toBe(ExitCode.Ok);
    expect(planIO.out.at(-1)).toBe("No changes. Server matches exported.yaml.");
    expect(fake.writes).toHaveLength(before);
    expect(io.err.filter((l) => !l.startsWith("Using "))).toEqual([]);
  });

  it("writes to a file with -o", async () => {
    const { fake } = await matchingServer(gaming());
    const dir = writeFiles({});
    const io = memoryIO(dir);
    const previous = process.exitCode;
    try {
      await createApp(io, deps(fake)).parseAsync([
        "node",
        "disco-seed",
        "export",
        "-o",
        "servers/mine.yaml",
      ]);
      expect(process.exitCode).toBe(ExitCode.Ok);
    } finally {
      process.exitCode = previous;
    }
    expect(io.out).toEqual([]);
    expect(io.err.at(-1)).toBe(`✓ wrote ${path.join("servers", "mine.yaml")}`);
    expect(fs.readFileSync(path.join(dir, "servers", "mine.yaml"), "utf8")).toMatch(/^# Exported/);
  });

  it("warns when the export would not validate as is", async () => {
    const fake = new FakeDiscord();
    const gid = fake.freshServer();
    const g = fake.guilds.get(gid) as FakeGuild;
    const general = g.channels.find((c) => c.name === "general");
    if (general) general.name = "General";
    const io = memoryIO();
    expect(await runExport({}, io, deps(fake))).toBe(ExitCode.Ok);
    expect(io.out.join("\n")).toContain("- name: General\n");
    expect(io.err).toContainEqual(
      expect.stringMatching(/^! The export does not pass `disco-seed validate` as is/),
    );
    expect(io.err).toContainEqual(
      expect.stringMatching(/text channel names must be lowercase with no spaces/),
    );
  });

  it("exits 3 without a token", async () => {
    const io = memoryIO();
    expect(await runExport({}, io, deps(new FakeDiscord(), {}))).toBe(ExitCode.Unreachable);
  });
});
