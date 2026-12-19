import { ChannelType, OverwriteType } from "discord-api-types/v10";
import { describe, expect, it } from "vitest";
import { describeChange, Executor } from "../src/apply/executor.ts";
import { permissionCodec } from "../src/model/permissions.ts";
import type { ServerState } from "../src/model/state.ts";
import { diff } from "../src/plan/diff.ts";
import { FakeDiscord as Fake, type FakeDiscord, type FakeGuild } from "./fake-discord.ts";
import { brief, gaming, planAgainst, read, state } from "./plan-helpers.ts";

const p = (...names: string[]) => permissionCodec.encode(names);

async function apply(fake: FakeDiscord, gid: string, desired: ServerState) {
  const live = await read(fake, gid);
  const plan = diff(desired, live);
  const report = await new Executor(fake).execute(plan, desired, live);
  return { plan, report };
}

/** Role names on the fake, highest first, the way Discord lists them. */
function roleOrder(g: FakeGuild): string[] {
  return [...g.roles]
    .sort((a, b) => b.position - a.position || (BigInt(a.id) < BigInt(b.id) ? -1 : 1))
    .map((r) => r.name);
}

function store(fake: FakeDiscord, gid: string): FakeGuild {
  return fake.guilds.get(gid) as FakeGuild;
}

describe("Executor: the gaming pack on a fresh server", () => {
  it("applies everything, then plans zero changes", async () => {
    const fake = new Fake();
    const gid = fake.freshServer();
    const desired = gaming();
    const { plan, report } = await apply(fake, gid, desired);
    expect(report.failed).toBeUndefined();
    expect(report.done).toHaveLength(plan.changes.length);
    expect(report.total).toBe(31);
    expect(report.skipped).toEqual([]);
    const again = await planAgainst(desired, fake, gid);
    expect(brief(again.changes)).toEqual([]);
    expect(again.blocked).toEqual([]);
  });

  it("orders roles like the config, right below the bot's role", async () => {
    const fake = new Fake();
    const gid = fake.freshServer();
    await apply(fake, gid, gaming());
    expect(roleOrder(store(fake, gid))).toEqual([
      "Disco Seed",
      "Admin",
      "Mod",
      "Regular",
      "LFG",
      "Muted",
      "@everyone",
    ]);
  });

  it("sends Discord payloads: string permissions, int colors, typed overwrites", async () => {
    const fake = new Fake();
    const gid = fake.freshServer();
    await apply(fake, gid, gaming());
    const g = store(fake, gid);
    const admin = g.roles.find((r) => r.name === "Admin");
    expect(admin?.permissions).toBe(p("administrator").toString());
    expect(admin?.color).toBe(0xe74c3c);
    const info = g.channels.find((c) => c.name === "Info");
    const muted = g.roles.find((r) => r.name === "Muted");
    expect(info?.type).toBe(ChannelType.GuildCategory);
    expect(info?.permission_overwrites).toContainEqual({
      id: gid, // @everyone's overwrite uses the guild ID
      type: OverwriteType.Role,
      allow: "0",
      deny: p("send_messages", "create_public_threads", "send_messages_in_threads").toString(),
    });
    expect(info?.permission_overwrites?.some((o) => o.id === muted?.id)).toBe(true);
    const welcome = g.channels.find((c) => c.name === "welcome");
    expect(welcome?.parent_id).toBe(info?.id);
    // Synced channels get exactly the category's overwrites.
    expect(welcome?.permission_overwrites).toEqual(info?.permission_overwrites);
    expect(g.guild.system_channel_id).toBe(welcome?.id);
    expect(g.guild.afk_channel_id).toBe(g.channels.find((c) => c.name === "AFK")?.id);
    expect(g.channels.find((c) => c.name === "Squad 1")?.user_limit).toBe(5);
    expect(g.channels.find((c) => c.name === "memes")?.rate_limit_per_user).toBe(5);
  });

  it("reports progress per phase", async () => {
    const fake = new Fake();
    const gid = fake.freshServer();
    const desired = gaming();
    const live = await read(fake, gid);
    const phases: string[] = [];
    await new Executor(fake).execute(diff(desired, live), desired, live, {
      onEvent: (e) => {
        if (e.type === "phase") phases.push(`${e.label} ${e.count}`);
      },
    });
    expect(phases).toEqual([
      "Roles 6",
      "Role order 1",
      "Categories 6",
      "Channels 17",
      "Server settings 1",
    ]);
  });
});

describe("Executor: a lived-in server", () => {
  async function messyServer() {
    const fake = new Fake();
    const gid = fake.freshServer("Old Place");
    const g = store(fake, gid);
    const bot = g.roles.find((r) => r.managed);
    if (bot) bot.position = 3;
    const oldGuard = fake.role(gid, { name: "Old Guard", position: 2, color: 0x123456 });
    const mod = fake.role(gid, { name: "mod", position: 1 });
    g.roles.push(oldGuard, mod);
    const memberOverwrite = {
      id: "123456789012345678",
      type: OverwriteType.Member,
      allow: p("manage_messages").toString(),
      deny: "0",
    };
    const guardOverwrite = {
      id: oldGuard.id,
      type: OverwriteType.Role,
      allow: p("view_channel").toString(),
      deny: "0",
    };
    const hangout = fake.channel({
      name: "Hangout",
      type: ChannelType.GuildCategory,
      position: 2,
      permission_overwrites: [guardOverwrite],
    });
    const banter = fake.channel({
      name: "banter",
      type: ChannelType.GuildText,
      position: 0,
      parent_id: hangout.id,
      topic: "old topic",
      permission_overwrites: [guardOverwrite],
    });
    const clips = fake.channel({
      name: "clips",
      type: ChannelType.GuildText,
      position: 1,
      parent_id: hangout.id,
      permission_overwrites: [guardOverwrite, memberOverwrite],
    });
    const botSpam = fake.channel({ name: "bot-spam", type: ChannelType.GuildText, position: 0 });
    g.channels.push(hangout, banter, clips, botSpam);
    return { fake, gid, g, oldGuard, hangout, banter, clips, botSpam, memberOverwrite };
  }

  const config = () =>
    state(`
      version: 1
      roles:
        - name: Mod
          color: "#3498db"
          permissions: [kick_members]
        - name: Muted
          permissions: []
      categories:
        - name: Chat
          was: Hangout
          overwrites:
            Muted: { deny: [send_messages] }
          channels:
            - name: general
              was: banter
              topic: Anything goes.
            - name: clips
              sync: false
              overwrites:
                Mod: { allow: [manage_messages] }
            - name: memes
    `);

  it("renames with was:, keeps IDs, unmanaged items and unlisted overwrites", async () => {
    const s = await messyServer();
    const desired = config();
    const { report } = await apply(s.fake, s.gid, desired);
    expect(report.failed).toBeUndefined();

    const chat = s.g.channels.find((c) => c.id === s.hangout.id);
    expect(chat?.name).toBe("Chat");
    const general = s.g.channels.find((c) => c.id === s.banter.id);
    expect(general?.name).toBe("general");
    expect(general?.topic).toBe("Anything goes.");
    // The category keeps the Old Guard overwrite next to the managed Muted one.
    expect(chat?.permission_overwrites?.map((o) => o.id)).toContain(s.oldGuard.id);
    // The unsynced channel keeps the member and Old Guard overwrites.
    const clips = s.g.channels.find((c) => c.id === s.clips.id);
    expect(clips?.permission_overwrites).toContainEqual(s.memberOverwrite);
    expect(clips?.permission_overwrites?.map((o) => o.id)).toContain(s.oldGuard.id);
    // Unmanaged things are untouched.
    expect(s.g.channels.find((c) => c.id === s.botSpam.id)).toEqual(s.botSpam);
    const oldGuard = s.g.roles.find((r) => r.id === s.oldGuard.id);
    expect(oldGuard?.color).toBe(0x123456);
    expect(s.g.channels.find((c) => c.name === "Text Channels")).toBeDefined();
    // "mod" was matched case-insensitively and renamed, not recreated.
    expect(s.g.roles.filter((r) => r.name.toLowerCase() === "mod")).toHaveLength(1);
    // Role order: config order below the bot; Old Guard stays above the config roles it was above.
    expect(roleOrder(s.g)).toEqual(["Disco Seed", "Old Guard", "Mod", "Muted", "@everyone"]);

    expect(brief((await planAgainst(desired, s.fake, s.gid)).changes)).toEqual([]);
  });

  it("puts new channels after existing ones and orders a mixed scope", async () => {
    const s = await messyServer();
    const desired = state(`
      version: 1
      categories:
        - name: Hangout
          channels:
            - name: memes
            - name: clips
            - name: banter
    `);
    await apply(s.fake, s.gid, desired);
    const inHangout = s.g.channels
      .filter((c) => c.parent_id === s.hangout.id)
      .sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
      .map((c) => c.name);
    expect(inHangout).toEqual(["memes", "clips", "banter"]);
    expect(brief((await planAgainst(desired, s.fake, s.gid)).changes)).toEqual([]);
  });

  it("reorders config roles in the slots they hold, leaving unmanaged roles in place", async () => {
    const fake = new Fake();
    const gid = fake.freshServer();
    const g = store(fake, gid);
    const bot = g.roles.find((r) => r.managed);
    if (bot) bot.position = 4;
    g.roles.push(
      fake.role(gid, { name: "B", position: 3 }),
      fake.role(gid, { name: "Streamer", position: 2 }),
      fake.role(gid, { name: "A", position: 1 }),
    );
    const desired = state("version: 1\nroles: [{ name: A }, { name: B }]");
    const { plan } = await apply(fake, gid, desired);
    expect(brief(plan.changes)).toEqual(["reorderRoles A,B"]);
    expect(fake.rolePositionCalls).toHaveLength(1);
    expect(roleOrder(g)).toEqual(["Disco Seed", "A", "Streamer", "B", "@everyone"]);
    expect((await planAgainst(desired, fake, gid)).changes).toEqual([]);
  });

  it("skips blocked roles and reports them", async () => {
    const s = await messyServer();
    const bot = s.g.roles.find((r) => r.managed);
    const guard = s.g.roles.find((r) => r.id === s.oldGuard.id);
    if (bot && guard) [bot.position, guard.position] = [2, 3];
    const desired = state(`
      version: 1
      roles:
        - name: Old Guard
          color: "#ffffff"
        - name: Fresh
    `);
    const { plan, report } = await apply(s.fake, s.gid, desired);
    expect(plan.blocked).toHaveLength(1);
    expect(report.skipped).toEqual(plan.blocked);
    expect(report.failed).toBeUndefined();
    expect(s.fake.writes).toEqual(["createRole Fresh"]);
    expect(guard?.color).toBe(0x123456);
  });
});

describe("Executor: failures", () => {
  it("stops at the first failed write, and a re-run finishes the job", async () => {
    const fake = new Fake();
    const gid = fake.freshServer();
    const desired = gaming();
    fake.failOnWrite(12);
    const first = await apply(fake, gid, desired);
    // Roles are created top-down, so they already end up in order and the reorder
    // needs no write: 12 changes done with 11 writes, the 12th write failed.
    expect(first.report.done).toHaveLength(12);
    expect(first.report.failed?.change.kind).toBe("createChannel");
    expect(first.report.failed?.message).toBe(
      "Missing Permissions (Discord error 50013, HTTP 403)",
    );
    expect(first.report.failed?.hint).toMatch(/Administrator/);
    expect(fake.writes).toHaveLength(11);

    const second = await apply(fake, gid, desired);
    expect(second.report.failed).toBeUndefined();
    expect(second.report.done.length).toBeLessThan(first.plan.changes.length);
    expect(brief((await planAgainst(desired, fake, gid)).changes)).toEqual([]);
  });
});

describe("describeChange", () => {
  it("names each change", async () => {
    const fake = new Fake();
    const gid = fake.freshServer();
    const desired = gaming();
    const plan = await planAgainst(desired, fake, gid);
    const labels = plan.changes.map((c) => describeChange(c, desired));
    expect(labels).toContain("create role Admin");
    expect(labels).toContain("update role @everyone");
    expect(labels).toContain("reorder roles");
    expect(labels).toContain("create category Info");
    expect(labels).toContain("create #welcome in Info");
    expect(labels).toContain("create Squad 1 (voice) in Voice");
    expect(labels).toContain("update server settings");
  });
});
