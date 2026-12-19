import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { type ApplyDeps, lineProgress, runApply } from "../src/cli/commands/apply.ts";
import { runPlan } from "../src/cli/commands/plan.ts";
import { createApp } from "../src/cli/index.ts";
import { ExitCode } from "../src/cli/io.ts";
import { FakeDiscord, type FakeGuild } from "./fake-discord.ts";
import { loader, memoryIO, presets, ROOT, writeFiles } from "./helpers.ts";

const GAMING = path.join(ROOT, "starters", "gaming.yaml");
const NOW = new Date("2026-12-18T23:25:09.000Z");
const STAMP = "2026-12-18T23-25-09Z";

interface Setup {
  fake: FakeDiscord;
  gid: string;
  g: FakeGuild;
  dir: string;
  io: ReturnType<typeof memoryIO>;
  questions: string[];
}

function setup(): Setup {
  const fake = new FakeDiscord();
  const gid = fake.freshServer();
  const dir = writeFiles({});
  return {
    fake,
    gid,
    g: fake.guilds.get(gid) as FakeGuild,
    dir,
    io: memoryIO(dir),
    questions: [],
  };
}

function deps(
  s: Setup,
  ui: { interactive?: boolean; answer?: boolean } = {},
  now: Date = NOW,
): ApplyDeps {
  return {
    loader,
    presets,
    env: { DISCORD_BOT_TOKEN: "t" },
    connect: () => s.fake,
    now: () => now,
    ui: {
      interactive: ui.interactive ?? false,
      confirm: async (q) => {
        s.questions.push(q);
        return ui.answer ?? false;
      },
      progress: () => lineProgress(s.io),
    },
  };
}

const snapshotDir = (s: Setup) => path.join(s.dir, ".disco-seed", "snapshots", s.gid);

async function plan(s: Setup, file = GAMING): Promise<string> {
  const io = memoryIO(s.dir);
  await runPlan(file, {}, io, deps(s));
  return io.out.find((l) => /^(Plan: |No changes\.)/.test(l)) ?? "";
}

describe("disco-seed apply", () => {
  it("applies the gaming pack with --yes and then plans zero changes", async () => {
    const s = setup();
    expect(await runApply(GAMING, { yes: true }, s.io, deps(s))).toBe(ExitCode.Ok);
    const out = s.io.out;
    expect(out).toContain(
      "Plan: 28 to create, 2 to update (6 fields), 1 reorder, 0 to delete. 4 unmanaged items.",
    );
    expect(out).toContain(
      `Snapshot: ${path.join(".disco-seed", "snapshots", s.gid, `${STAMP}.yaml`)}`,
    );
    expect(out.filter((l) => /^[A-Z][a-z ]+: \d+ changes?$/.test(l))).toEqual([
      "Roles: 6 changes",
      "Role order: 1 change",
      "Categories: 6 changes",
      "Channels: 17 changes",
      "Server settings: 1 change",
    ]);
    expect(out.at(-1)).toBe("✓ Applied 31 changes");
    expect(s.questions).toEqual([]);
    expect(await plan(s)).toMatch(/^No changes\. Server matches /);
  });

  it("asks first in a terminal, and does nothing when the answer is no", async () => {
    const s = setup();
    expect(await runApply(GAMING, {}, s.io, deps(s, { interactive: true }))).toBe(
      ExitCode.NotConfirmed,
    );
    expect(s.questions).toEqual(["Apply 31 changes to My Server?"]);
    expect(s.io.err.at(-1)).toBe("Cancelled. Nothing was changed.");
    expect(s.fake.writes).toEqual([]);
    expect(fs.existsSync(snapshotDir(s))).toBe(false);
  });

  it("applies when the answer is yes", async () => {
    const s = setup();
    const d = deps(s, { interactive: true, answer: true });
    expect(await runApply(GAMING, {}, s.io, d)).toBe(ExitCode.Ok);
    expect(s.questions).toHaveLength(1);
    expect(s.io.out.at(-1)).toBe("✓ Applied 31 changes");
  });

  it("refuses without a terminal unless --yes is given", async () => {
    const s = setup();
    expect(await runApply(GAMING, {}, s.io, deps(s))).toBe(ExitCode.NotConfirmed);
    expect(s.io.err.join("\n")).toMatch(/there is no terminal[\s\S]*add --yes/);
    expect(s.questions).toEqual([]);
    expect(s.fake.writes).toEqual([]);
  });

  it("says No changes and writes nothing when the server already matches", async () => {
    const s = setup();
    await runApply(GAMING, { yes: true }, memoryIO(s.dir), deps(s));
    fs.rmSync(path.join(s.dir, ".disco-seed"), { recursive: true });
    const writes = s.fake.writes.length;
    expect(await runApply(GAMING, {}, s.io, deps(s, { interactive: true }))).toBe(ExitCode.Ok);
    expect(s.io.out.at(-1)).toMatch(/^No changes\. Server matches /);
    expect(s.questions).toEqual([]);
    expect(s.fake.writes).toHaveLength(writes);
    expect(fs.existsSync(path.join(s.dir, ".disco-seed"))).toBe(false);
  });

  it("checks the config and the token before anything else", async () => {
    const s = setup();
    const bad = writeFiles({ "bad.yaml": "version: 1\nroles: [{ name: A, permissions: [x] }]\n" });
    expect(await runApply(path.join(bad, "bad.yaml"), { yes: true }, s.io, deps(s))).toBe(
      ExitCode.InvalidConfig,
    );
    const noToken = { ...deps(s), env: {} };
    expect(await runApply(GAMING, { yes: true }, memoryIO(s.dir), noToken)).toBe(
      ExitCode.Unreachable,
    );
    expect(s.fake.writes).toEqual([]);
  });

  it("runs through commander with --yes and --no-snapshot", async () => {
    const s = setup();
    const previous = process.exitCode;
    try {
      await createApp(s.io, deps(s)).parseAsync([
        "node",
        "disco-seed",
        "apply",
        GAMING,
        "--yes",
        "--no-snapshot",
        "--server",
        s.gid,
      ]);
      expect(process.exitCode).toBe(ExitCode.Ok);
    } finally {
      process.exitCode = previous;
    }
    expect(s.io.out.at(-1)).toBe("✓ Applied 31 changes");
    expect(s.io.out.some((l) => l.startsWith("Snapshot:"))).toBe(false);
    expect(fs.existsSync(path.join(s.dir, ".disco-seed"))).toBe(false);
  });

  it("warns when the server still differs after applying", async () => {
    const s = setup();
    // A Discord that silently ignores topics.
    const edit = s.fake.createChannel.bind(s.fake);
    s.fake.createChannel = (gid, body) => edit(gid, { ...body, topic: null });
    expect(await runApply(GAMING, { yes: true }, s.io, deps(s))).toBe(ExitCode.Ok);
    const text = s.io.out.join("\n");
    expect(text).toContain("✓ Applied 31 changes");
    expect(text).toMatch(/! The server still differs from .*gaming\.yaml after applying/);
    expect(text).toContain("    ~ #welcome in Info");
  });
});

describe("disco-seed apply: failures", () => {
  it("stops at the first failed write, exits 4, and a re-run finishes", async () => {
    const s = setup();
    s.fake.failOnWrite(12);
    expect(await runApply(GAMING, { yes: true }, s.io, deps(s))).toBe(ExitCode.ApplyFailed);
    expect(s.io.err).toEqual([
      expect.stringMatching(/^Using "My Server"/),
      "✗ Stopped after 12 of 31 changes: create category Staff failed: Missing Permissions (Discord error 50013, HTTP 403)",
      expect.stringMatching(/^ {2}The bot lacks a permission/),
      "  Nothing was rolled back; fix the problem and run apply again — it only does what's left.",
      `  Snapshot: ${path.join(".disco-seed", "snapshots", s.gid, `${STAMP}.yaml`)}`,
    ]);

    const again = setup();
    Object.assign(again, { fake: s.fake, gid: s.gid, dir: s.dir });
    expect(await runApply(GAMING, { yes: true }, again.io, deps(again))).toBe(ExitCode.Ok);
    expect(again.io.out.at(-1)).toMatch(/^✓ Applied \d+ changes$/);
    expect(await plan(again)).toMatch(/^No changes\. /);
  });

  it("reports blocked roles as skipped", async () => {
    const s = setup();
    // A human "Admin" role above the bot, with a different color than the pack.
    s.g.roles.push(s.fake.role(s.gid, { name: "Admin", position: 5, color: 1 }));
    expect(await runApply(GAMING, { yes: true }, s.io, deps(s))).toBe(ExitCode.Ok);
    expect(s.io.out).toContain("! Skipped 1 blocked item (see above).");
    expect(s.fake.writes).not.toContain("editRole Admin");
  });
});

describe("disco-seed apply: snapshots", () => {
  it("writes the snapshot before the first write", async () => {
    const s = setup();
    const seen: boolean[] = [];
    s.fake.onWrite = () => {
      if (seen.length === 0) {
        seen.push(fs.existsSync(path.join(snapshotDir(s), `${STAMP}.yaml`)));
        seen.push(fs.existsSync(path.join(snapshotDir(s), `${STAMP}.json`)));
      }
    };
    expect(await runApply(GAMING, { yes: true }, s.io, deps(s))).toBe(ExitCode.Ok);
    expect(seen).toEqual([true, true]);

    const yaml = fs.readFileSync(path.join(snapshotDir(s), `${STAMP}.yaml`), "utf8");
    const shown = path.join(".disco-seed", "snapshots", s.gid, `${STAMP}.yaml`);
    expect(yaml.split("\n").slice(0, 5)).toEqual([
      `# Disco Seed snapshot of "My Server" (${s.gid})`,
      `# Taken 2026-12-18T23:25:09Z, before applying ${GAMING}.`,
      `# Restore with: disco-seed apply ${shown} --server ${s.gid}`,
      `# Raw API data: ${STAMP}.json next to this file.`,
      "",
    ]);
    const json = JSON.parse(fs.readFileSync(path.join(snapshotDir(s), `${STAMP}.json`), "utf8"));
    expect(Object.keys(json)).toEqual(["taken_at", "guild", "roles", "channels"]);
    expect(json.guild.id).toBe(s.gid);
    expect(json.channels.map((c: { name: string }) => c.name)).toContain("Text Channels");
  });

  it("is not written by plan", async () => {
    const s = setup();
    await plan(s);
    expect(fs.existsSync(path.join(s.dir, ".disco-seed"))).toBe(false);
  });

  it("aborts before any Discord write when the snapshot cannot be saved", async () => {
    const s = setup();
    fs.writeFileSync(path.join(s.dir, ".disco-seed"), "not a folder");
    expect(await runApply(GAMING, { yes: true }, s.io, deps(s))).toBe(ExitCode.Failure);
    expect(s.io.err.join("\n")).toMatch(
      /✗ could not save the snapshot: .*\n {2}Nothing was changed on Discord/,
    );
    expect(s.fake.writes).toEqual([]);
  });

  it("keeps the newest 20 per server", async () => {
    const s = setup();
    fs.mkdirSync(snapshotDir(s), { recursive: true });
    for (let i = 0; i < 25; i++) {
      const stamp = `2026-01-${String(i + 1).padStart(2, "0")}T00-00-00Z`;
      fs.writeFileSync(path.join(snapshotDir(s), `${stamp}.yaml`), "version: 1\n");
      fs.writeFileSync(path.join(snapshotDir(s), `${stamp}.json`), "{}\n");
    }
    fs.writeFileSync(path.join(snapshotDir(s), "notes.txt"), "mine");
    expect(await runApply(GAMING, { yes: true }, s.io, deps(s))).toBe(ExitCode.Ok);
    const files = fs.readdirSync(snapshotDir(s)).sort();
    expect(files.filter((f) => f.endsWith(".yaml"))).toHaveLength(20);
    expect(files.filter((f) => f.endsWith(".json"))).toHaveLength(20);
    expect(files).toContain(`${STAMP}.yaml`);
    expect(files).toContain("notes.txt");
    expect(files[0]).toBe("2026-01-07T00-00-00Z.json");
  });

  it("restores the server: apply the snapshot to undo a later apply", async () => {
    const s = setup();
    await runApply(GAMING, { yes: true }, memoryIO(s.dir), deps(s));

    // A later config changes things, including fields that were at their defaults.
    const later = writeFiles({
      "later.yaml": `
        version: 1
        extends: ${GAMING}
        server:
          name: Renamed Server
          verification_level: high
        roles:
          - name: Admin
            hoist: false
          - name: Regular
            hoist: true
            color: "#000001"
        categories:
          - name: Chat
            overwrites:
              Regular: { allow: [mention_everyone] }
            channels:
              - name: off-topic
                topic: Something new
                slowmode: 60
      `,
    });
    const laterNow = new Date("2026-12-19T10:00:00.000Z");
    const io = memoryIO(s.dir);
    expect(
      await runApply(path.join(later, "later.yaml"), { yes: true }, io, deps(s, {}, laterNow)),
    ).toBe(ExitCode.Ok);
    const snapshot = path.join(".disco-seed", "snapshots", s.gid, "2026-12-19T10-00-00Z.yaml");
    expect(io.out).toContain(`Snapshot: ${snapshot}`);
    expect(s.g.guild.name).toBe("Renamed Server");

    // The command from the snapshot's header puts everything back.
    const restoreIO = memoryIO(s.dir);
    expect(
      await runApply(snapshot, { yes: true, server: s.gid }, restoreIO, deps(s, {}, laterNow)),
    ).toBe(ExitCode.Ok);
    expect(restoreIO.out.join("\n")).not.toContain("still differs");
    expect(await plan(s, snapshot)).toMatch(/^No changes\. /);
    expect(await plan(s)).toMatch(/^No changes\. /);
    const regular = s.g.roles.find((r) => r.name === "Regular");
    expect(regular?.hoist).toBe(false);
    const offTopic = s.g.channels.find((c) => c.name === "off-topic");
    expect(offTopic?.topic).toBe("");
    expect(offTopic?.rate_limit_per_user).toBe(0);
  });
});
