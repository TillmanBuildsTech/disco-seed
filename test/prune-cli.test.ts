import fs from "node:fs";
import path from "node:path";
import { ChannelType } from "discord-api-types/v10";
import { describe, expect, it } from "vitest";
import { lineProgress, runApply } from "../src/cli/commands/apply.ts";
import { runPlan } from "../src/cli/commands/plan.ts";
import { type PruneDeps, type PruneOptions, runPrune } from "../src/cli/commands/prune.ts";
import { compileConfig } from "../src/cli/commands/validate.ts";
import { createApp } from "../src/cli/index.ts";
import { ExitCode } from "../src/cli/io.ts";
import { StateReader } from "../src/discord/reader.ts";
import { diff } from "../src/plan/diff.ts";
import type { PruneOption } from "../src/prune/candidates.ts";
import { findCandidates, pruneOptions } from "../src/prune/candidates.ts";
import { BOT_USER_ID, FakeDiscord, type FakeGuild } from "./fake-discord.ts";
import { loader, memoryIO, presets, ROOT, writeFiles } from "./helpers.ts";

const GAMING = path.join(ROOT, "starters", "gaming.yaml");
const NOW = new Date("2026-12-19T08:00:00.000Z");
const STAMP = "2026-12-19T08-00-00Z";

interface Setup {
  fake: FakeDiscord;
  gid: string;
  g: FakeGuild;
  dir: string;
  io: ReturnType<typeof memoryIO>;
  questions: string[];
  offered: PruneOption[][];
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
    offered: [],
  };
}

interface Answers {
  interactive?: boolean;
  /** Labels to pick in the multiselect (matched against option labels), or "cancel". */
  pick?: string[] | "cancel";
  confirm?: boolean;
}

function deps(s: Setup, a: Answers = {}): PruneDeps {
  return {
    loader,
    presets,
    env: { DISCORD_BOT_TOKEN: "t" },
    connect: () => s.fake,
    now: () => NOW,
    ui: {
      interactive: a.interactive ?? false,
      confirm: async (q) => {
        s.questions.push(q);
        return a.confirm ?? false;
      },
      select: async (_message, options) => {
        s.offered.push(options);
        if (a.pick === "cancel") return undefined;
        const picks = a.pick ?? [];
        return options.filter((o) => picks.includes(o.label.trim())).map((o) => o.value);
      },
      progress: () => lineProgress(s.io),
    },
  };
}

/** Applies the gaming pack, so the defaults are the only unmanaged items left. */
async function applied(): Promise<Setup> {
  const s = setup();
  const d = { ...deps(s), ui: { ...deps(s).ui, progress: () => lineProgress(memoryIO()) } };
  expect(await runApply(GAMING, { yes: true, snapshot: false }, memoryIO(s.dir), d)).toBe(
    ExitCode.Ok,
  );
  s.fake.writes.length = 0;
  return s;
}

const prune = (s: Setup, options: PruneOptions, a: Answers = {}, file = GAMING) =>
  runPrune(file, options, s.io, deps(s, a));

const names = (g: FakeGuild) => ({
  roles: g.roles.map((r) => r.name),
  channels: g.channels.map((c) => c.name),
});

const snapshotDir = (s: Setup) => path.join(s.dir, ".disco-seed", "snapshots", s.gid);

async function planLines(s: Setup): Promise<string[]> {
  const io = memoryIO(s.dir);
  await runPlan(GAMING, {}, io, deps(s));
  return io.out;
}

describe("prune candidates", () => {
  it("are the plan's unmanaged items, minus the protected ones", async () => {
    const s = setup();
    const desired = compileConfig(GAMING, { loader, presets }).state;
    const { live, raw } = await new StateReader(s.fake).readWithRaw(s.gid);
    const plan = diff(desired, live);
    const c = findCandidates({ plan, live, raw, desired });
    const unmanaged = plan.warnings.flatMap((w) => (w.kind === "unmanaged" ? [w.name] : []));
    expect(unmanaged).toEqual(["Text Channels", "Voice Channels", "general", "General"]);
    // On a fresh server #general is the system channel, so it and its category stay.
    expect(c.categories.map((i) => i.name)).toEqual(["Voice Channels"]);
    expect(c.channels.map((i) => i.label)).toEqual(["General (voice) in Voice Channels"]);
    expect(c.kept).toEqual([
      { label: "role Disco Seed", name: "Disco Seed", reason: "the bot's own role" },
      {
        label: "#general in Text Channels",
        name: "general",
        reason: "the server's system messages channel",
      },
      {
        label: "category Text Channels",
        name: "Text Channels",
        reason: "it holds #general, the server's system messages channel",
      },
    ]);
    const offered = [...c.roles, ...c.categories, ...c.channels].map((i) => i.name);
    const kept = c.kept.map((k) => k.name).filter((n) => n !== "Disco Seed");
    expect([...offered, ...kept].sort()).toEqual([...unmanaged].sort());
  });

  it("never offers protected items, and says why", async () => {
    const s = await applied();
    const { fake, gid, g } = s;
    const botTop = g.roles.find((r) => r.name === "Disco Seed")?.position ?? 0;
    const extraBotRole = fake.role(gid, { name: "Bot Helper", position: 1 });
    g.roles.push(
      fake.role(gid, { name: "Server Booster", position: 1, managed: true }),
      fake.role(gid, { name: "Owner", position: botTop + 1 }),
      extraBotRole,
      fake.role(gid, { name: "Old Role", position: 1 }),
    );
    g.members.get(BOT_USER_ID)?.roles.push(extraBotRole.id);
    const misc = fake.channel({ name: "Misc", type: ChannelType.GuildCategory, position: 9 });
    const ch = (name: string, parent: string | null = null, type = ChannelType.GuildText) =>
      fake.channel({ name, type, position: 0, parent_id: parent });
    const rules = ch("rules-old");
    const updates = ch("mod-updates");
    const safety = ch("safety");
    const afk = ch("Sleep", null, ChannelType.GuildVoice);
    const inMisc = ch("misc-system", misc.id);
    const spare = ch("spare");
    g.channels.push(misc, rules, updates, safety, afk, inMisc, spare);
    Object.assign(g.guild, {
      rules_channel_id: rules.id,
      public_updates_channel_id: updates.id,
      safety_alerts_channel_id: safety.id,
      afk_channel_id: afk.id,
      system_channel_id: inMisc.id,
    });

    expect(await prune(s, {}, { interactive: true, pick: [] })).toBe(ExitCode.Ok);
    const text = s.io.out.join("\n");
    expect(text).toContain(
      [
        "Kept (prune never deletes these)",
        "  role Disco Seed: the bot's own role",
        "  role Server Booster: managed by a bot or integration",
        "  role Owner: can't delete: above the bot's role",
        "  role Bot Helper: the bot's own role",
        "  #rules-old: the server's rules channel",
        "  #mod-updates: the server's community updates channel",
        "  #safety: the server's safety alerts channel",
        "  Sleep (voice): the server's AFK channel",
        "  #misc-system in Misc: the server's system messages channel",
        "  category Misc: it holds #misc-system, the server's system messages channel",
      ].join("\n"),
    );
    const offered = s.offered[0]?.map((o) => o.label.trim()) ?? [];
    expect(offered).toEqual([
      "role Old Role",
      "category Text Channels (and its 1 channel)",
      "#general in Text Channels",
      "category Voice Channels (and its 1 channel)",
      "General (voice) in Voice Channels",
      "#spare",
    ]);
    expect(s.io.out).toContain("Nothing deleted.");
    expect(s.fake.writes).toEqual([]);
  });

  it("prunes with warn_unmanaged: false too", async () => {
    const s = await applied();
    const dir = writeFiles({
      "quiet.yaml": `version: 1\nextends: ${GAMING}\noptions: { warn_unmanaged: false }\n`,
    });
    const file = path.join(dir, "quiet.yaml");
    expect(await prune(s, { yes: true, all: true }, {}, file)).toBe(ExitCode.Ok);
    expect(s.io.out.at(-1)).toBe("✓ Deleted 4 items");
  });
});

describe("disco-seed prune: interactive", () => {
  it("shows the options grouped, with nothing preselected, and deletes only what was picked", async () => {
    const s = await applied();
    s.g.roles.push(s.fake.role(s.gid, { name: "Old Role", position: 1 }));
    const code = await prune(s, {}, { interactive: true, pick: ["role Old Role"], confirm: true });
    expect(code).toBe(ExitCode.Ok);
    expect(s.offered).toHaveLength(1);
    expect(s.offered[0]).toEqual([
      { value: expect.any(String), label: "role Old Role" },
      {
        value: expect.any(String),
        label: "category Text Channels (and its 1 channel)",
      },
      { value: expect.any(String), label: "#general in Text Channels" },
      {
        value: expect.any(String),
        label: "category Voice Channels (and its 1 channel)",
      },
      { value: expect.any(String), label: "General (voice) in Voice Channels" },
    ]);
    expect(s.questions).toEqual([
      "Delete 1 item from Gaming Community? Messages in deleted channels can't be recovered, even from a snapshot.",
    ]);
    expect(s.fake.writes).toEqual([expect.stringMatching(/^deleteRole /)]);
    expect(names(s.g).roles).not.toContain("Old Role");
    expect(names(s.g).channels).toContain("Text Channels");
    expect(s.io.out.at(-1)).toBe("✓ Deleted 1 item");
  });

  it("deletes a category's channels along with it, channels first", async () => {
    const s = await applied();
    const code = await prune(
      s,
      { snapshot: false },
      { interactive: true, pick: ["category Text Channels (and its 1 channel)"], confirm: true },
    );
    expect(code).toBe(ExitCode.Ok);
    const out = s.io.out.join("\n");
    expect(out).toContain(
      "Prune: 2 to delete.\n  - #general in Text Channels\n  - category Text Channels",
    );
    const text = s.g.channels.find((c) => c.name === "Text Channels");
    expect(text).toBeUndefined();
    expect(s.fake.writes).toHaveLength(2);
    expect(names(s.g).channels).toContain("Voice Channels");
    expect(s.questions[0]).toMatch(/^Delete 2 items from /);
  });

  it("deletes nothing when the confirmation is declined", async () => {
    const s = await applied();
    const code = await prune(
      s,
      {},
      { interactive: true, pick: ["category Text Channels (and its 1 channel)"], confirm: false },
    );
    expect(code).toBe(ExitCode.NotConfirmed);
    expect(s.io.err.at(-1)).toBe("Cancelled. Nothing was deleted.");
    expect(s.fake.writes).toEqual([]);
    expect(fs.existsSync(snapshotDir(s))).toBe(false);
  });

  it("treats a cancelled picker as not confirmed", async () => {
    const s = await applied();
    expect(await prune(s, {}, { interactive: true, pick: "cancel" })).toBe(ExitCode.NotConfirmed);
    expect(s.questions).toEqual([]);
    expect(s.fake.writes).toEqual([]);
  });

  it("says Nothing deleted and saves no snapshot when nothing is picked", async () => {
    const s = await applied();
    expect(await prune(s, {}, { interactive: true, pick: [] })).toBe(ExitCode.Ok);
    expect(s.io.out.at(-1)).toBe("Nothing deleted.");
    expect(s.questions).toEqual([]);
    expect(fs.existsSync(snapshotDir(s))).toBe(false);
  });

  it("skips the prompts in a terminal with --yes and --only", async () => {
    const s = await applied();
    const code = await prune(
      s,
      { yes: true, only: ["channel:Text Channels/#general"] },
      { interactive: true },
    );
    expect(code).toBe(ExitCode.Ok);
    expect(s.offered).toEqual([]);
    expect(s.questions).toEqual([]);
    expect(s.g.channels.filter((c) => c.name === "general")).toHaveLength(1);
  });

  it("asks only for confirmation in a terminal with --only and no --yes", async () => {
    const s = await applied();
    const code = await prune(
      s,
      { only: ["channel:Text Channels/general"] },
      { interactive: true, confirm: true },
    );
    expect(code).toBe(ExitCode.Ok);
    expect(s.offered).toEqual([]);
    expect(s.questions).toHaveLength(1);
    expect(names(s.g).channels).toContain("General");
    expect(s.g.channels.filter((c) => c.name === "general")).toHaveLength(1);
  });
});

describe("disco-seed prune: non-interactive", () => {
  it("refuses without a terminal unless --yes is given, and explains the flags", async () => {
    const s = await applied();
    expect(await prune(s, {})).toBe(ExitCode.NotConfirmed);
    const err = s.io.err.join("\n");
    expect(err).toContain("there is no terminal to ask in");
    expect(err).toContain("--all");
    expect(err).toContain("--only <name>");
    expect(s.fake.writes).toEqual([]);
  });

  it("refuses --yes without --all or --only", async () => {
    const s = await applied();
    expect(await prune(s, { yes: true }, { interactive: true })).toBe(ExitCode.NotConfirmed);
    expect(s.io.err.join("\n")).toMatch(
      /prune --yes also needs to know what to delete[\s\S]*--only/,
    );
    expect(s.fake.writes).toEqual([]);
  });

  it("deletes everything offered with --yes --all, and the plan has no unmanaged items left", async () => {
    const s = await applied();
    const defaults = s.g.channels.filter((c) =>
      ["Text Channels", "general", "Voice Channels", "General"].includes(c.name),
    );
    expect(defaults).toHaveLength(5); // the gaming pack's #general in Chat too
    expect(await prune(s, { yes: true, all: true })).toBe(ExitCode.Ok);
    expect(s.io.out).toContain("Deletions: 4 changes");
    expect(s.io.out.at(-1)).toBe("✓ Deleted 4 items");
    for (const name of ["Text Channels", "Voice Channels", "General"]) {
      expect(names(s.g).channels).not.toContain(name);
    }
    const generals = s.g.channels.filter((c) => c.name === "general");
    expect(generals.map((c) => s.g.channels.find((p) => p.id === c.parent_id)?.name)).toEqual([
      "Chat",
    ]);
    expect(names(s.g).roles).toContain("Disco Seed");
    const plan = await planLines(s);
    expect(plan.join("\n")).not.toContain("Not in your config");
    expect(plan.at(-1)).toMatch(/^No changes\. Server matches /);

    const again = memoryIO(s.dir);
    expect(await runPrune(GAMING, { yes: true, all: true }, again, deps(s))).toBe(ExitCode.Ok);
    expect(again.out.at(-1)).toBe(
      "Nothing to prune: every role, category and channel on Gaming Community is in your config.",
    );
  });

  it("deletes only the named items with --yes --only", async () => {
    const s = await applied();
    s.g.roles.push(s.fake.role(s.gid, { name: "Old Role", position: 1 }));
    const code = await prune(s, {
      yes: true,
      only: ["role:old role", "channel:Voice Channels/General"],
    });
    expect(code).toBe(ExitCode.Ok);
    expect(s.io.out.join("\n")).toContain(
      "Prune: 2 to delete.\n  - General (voice) in Voice Channels\n  - role Old Role",
    );
    expect(names(s.g).roles).not.toContain("Old Role");
    expect(names(s.g).channels).not.toContain("General");
    expect(names(s.g).channels).toContain("general");
  });

  it("rejects an ambiguous bare name and lists what it matches", async () => {
    const s = await applied();
    s.g.roles.push(s.fake.role(s.gid, { name: "Voice Channels", position: 1 }));
    expect(await prune(s, { yes: true, only: ["voice channels"] })).toBe(ExitCode.NotConfirmed);
    expect(s.io.err).toContain(
      '✗ --only "voice channels" matches 2 items; use one of: role:Voice Channels, category:Voice Channels',
    );
    expect(s.fake.writes).toEqual([]);
  });

  it("rejects names that match nothing, or something protected", async () => {
    const s = await applied();
    expect(await prune(s, { yes: true, only: ["nope", "Disco Seed"] })).toBe(ExitCode.NotConfirmed);
    expect(s.io.err).toContain('✗ --only "nope" does not match anything prune can delete');
    expect(s.io.err).toContain(
      "✗ --only \"Disco Seed\": role Disco Seed can't be pruned (the bot's own role)",
    );
    expect(s.fake.writes).toEqual([]);
  });

  it("runs through commander with repeated --only", async () => {
    const s = await applied();
    const previous = process.exitCode;
    try {
      await createApp(s.io, deps(s)).parseAsync([
        "node",
        "disco-seed",
        "prune",
        GAMING,
        "--yes",
        "--only",
        "category:Text Channels",
        "--only",
        "channel:Voice Channels/General",
        "--no-snapshot",
        "--server",
        s.gid,
      ]);
      expect(process.exitCode).toBe(ExitCode.Ok);
    } finally {
      process.exitCode = previous;
    }
    expect(s.io.out.at(-1)).toBe("✓ Deleted 3 items");
    expect(fs.existsSync(path.join(s.dir, ".disco-seed"))).toBe(false);
  });
});

describe("disco-seed prune: snapshots and failures", () => {
  it("writes the snapshot before the first delete", async () => {
    const s = await applied();
    const seen: boolean[] = [];
    s.fake.onWrite = () => {
      if (seen.length === 0) seen.push(fs.existsSync(path.join(snapshotDir(s), `${STAMP}.yaml`)));
    };
    expect(await prune(s, { yes: true, all: true })).toBe(ExitCode.Ok);
    expect(seen).toEqual([true]);
    const yaml = fs.readFileSync(path.join(snapshotDir(s), `${STAMP}.yaml`), "utf8");
    expect(yaml).toContain(`before pruning ${GAMING}`);
    expect(yaml).toContain("Text Channels");
    expect(s.io.out).toContain(
      `Snapshot: ${path.join(".disco-seed", "snapshots", s.gid, `${STAMP}.yaml`)}`,
    );
  });

  it("skips the snapshot with --no-snapshot", async () => {
    const s = await applied();
    expect(await prune(s, { yes: true, all: true, snapshot: false })).toBe(ExitCode.Ok);
    expect(fs.existsSync(path.join(s.dir, ".disco-seed"))).toBe(false);
    expect(s.io.out.some((l) => l.startsWith("Snapshot:"))).toBe(false);
  });

  it("stops at the first failed delete, exits 4, and a re-run finishes", async () => {
    const s = await applied();
    s.fake.failOnWrite(2);
    expect(await prune(s, { yes: true, all: true })).toBe(ExitCode.ApplyFailed);
    expect(s.io.err).toEqual([
      expect.stringMatching(/^Using "Gaming Community"/),
      "✗ Stopped after 1 of 4 deletions: delete General (voice) in Voice Channels failed: Missing Permissions (Discord error 50013, HTTP 403)",
      expect.stringMatching(/^ {2}The bot lacks a permission/),
      "  Nothing was rolled back; fix the problem and run prune again — it only offers what's left.",
      `  Snapshot: ${path.join(".disco-seed", "snapshots", s.gid, `${STAMP}.yaml`)}`,
    ]);
    expect(s.g.channels.filter((c) => c.name === "general")).toHaveLength(1);

    const io = memoryIO(s.dir);
    expect(await runPrune(GAMING, { yes: true, all: true }, io, deps(s))).toBe(ExitCode.Ok);
    expect(io.out.at(-1)).toBe("✓ Deleted 3 items");
    expect((await planLines(s)).at(-1)).toMatch(/^No changes\. /);
  });

  it("warns when Discord still lists a deleted item", async () => {
    const s = await applied();
    s.fake.deleteRole = async () => {};
    s.g.roles.push(s.fake.role(s.gid, { name: "Sticky", position: 1 }));
    expect(await prune(s, { yes: true, only: ["Sticky"] })).toBe(ExitCode.Ok);
    expect(s.io.out.join("\n")).toContain(
      "! Discord still lists 1 item after deleting; run prune again, and report it if it keeps happening:\n  ! role Sticky",
    );
  });
});

describe("disco-seed prune: messages", () => {
  it("notes pending changes when the config has not been applied", async () => {
    const s = setup();
    expect(await prune(s, { yes: true, only: ["Voice Channels"] })).toBe(ExitCode.Ok);
    const out = s.io.out.join("\n");
    expect(out).toContain(
      "! Your server has 31 other changes pending; run apply first (disco-seed apply",
    );
    expect(out).toContain("Channels are matched by name within their category");
    expect(names(s.g).channels).not.toContain("Voice Channels");
    expect(names(s.g).channels).not.toContain("General");
  });

  it("says when everything not in the config is protected", async () => {
    const s = setup();
    const dir = writeFiles({
      "keep.yaml": `
        version: 1
        categories:
          - name: Voice Channels
            channels: [{ name: General, type: voice }]
      `,
    });
    expect(await prune(s, { yes: true, all: true }, {}, path.join(dir, "keep.yaml"))).toBe(
      ExitCode.Ok,
    );
    expect(s.io.out.at(-1)).toBe(
      "Nothing to prune: the items on My Server that are not in your config can't be deleted (see above).",
    );
    expect(s.fake.writes).toEqual([]);
  });

  it("checks the config and the token before anything else", async () => {
    const s = setup();
    const bad = writeFiles({ "bad.yaml": "version: 1\nroles: [{ name: A, permissions: [x] }]\n" });
    expect(await prune(s, { yes: true, all: true }, {}, path.join(bad, "bad.yaml"))).toBe(
      ExitCode.InvalidConfig,
    );
    const noToken = { ...deps(s), env: {} };
    expect(await runPrune(GAMING, { yes: true, all: true }, memoryIO(s.dir), noToken)).toBe(
      ExitCode.Unreachable,
    );
    expect(s.fake.writes).toEqual([]);
  });
});

describe("pruneOptions", () => {
  it("lists roles, then each category with its channels underneath, then other channels", async () => {
    const s = await applied();
    const loose = s.fake.channel({ name: "loose", type: ChannelType.GuildText, position: 5 });
    s.g.channels.push(loose);
    const desired = compileConfig(GAMING, { loader, presets }).state;
    const { live, raw } = await new StateReader(s.fake).readWithRaw(s.gid);
    const c = findCandidates({ plan: diff(desired, live), live, raw, desired });
    expect(pruneOptions(c).map((o) => [o.label, o.hint ?? ""])).toEqual([
      ["category Text Channels (and its 1 channel)", ""],
      ["#general in Text Channels", ""],
      ["category Voice Channels (and its 1 channel)", ""],
      ["General (voice) in Voice Channels", ""],
      ["#loose", ""],
    ]);
  });
});
