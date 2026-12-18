import path from "node:path";
import { ChannelType, OverwriteType } from "discord-api-types/v10";
import { describe, expect, it } from "vitest";
import { Executor } from "../src/apply/executor.ts";
import { compileConfig } from "../src/cli/commands/validate.ts";
import { ConfigError } from "../src/config/errors.ts";
import { exportConfig } from "../src/export/exporter.ts";
import { permissionCodec } from "../src/model/permissions.ts";
import type { LiveState } from "../src/model/state.ts";
import { diff } from "../src/plan/diff.ts";
import { FakeDiscord, type FakeGuild } from "./fake-discord.ts";
import { loader, presets, writeFiles } from "./helpers.ts";
import { brief, gaming, read } from "./plan-helpers.ts";

const p = (...names: string[]) => permissionCodec.encode(names).toString();

function compileText(yaml: string) {
  const dir = writeFiles({ "export.yaml": yaml });
  return compileConfig(path.join(dir, "export.yaml"), { loader, presets });
}

function roundTrip(live: LiveState, explicit = false) {
  const { yaml, notes } = exportConfig(live, { explicit });
  const compiled = compileText(yaml);
  const plan = diff(compiled.state, live);
  return { yaml, notes, plan, compiled };
}

const ow = (id: string, type: OverwriteType, allow: string, deny = "0") => ({
  id,
  type,
  allow,
  deny,
});

/** A server that has been lived in: duplicates, bots, members, unsynced and loose channels. */
function messyServer() {
  const fake = new FakeDiscord();
  const gid = fake.freshServer("Messy Place");
  const g = fake.guilds.get(gid) as FakeGuild;
  const bot = g.roles.find((r) => r.managed);
  if (bot) bot.position = 5;
  const owner = fake.role(gid, {
    name: "Owner",
    position: 6,
    color: 0xff0000,
    hoist: true,
    permissions: permissionCodec.encode(["administrator"]),
  });
  const helpers = fake.role(gid, {
    name: "Helpers",
    position: 4,
    mentionable: true,
    permissions: permissionCodec.encode(["manage_messages", "kick_members"]),
  });
  const dupHelpers = fake.role(gid, { name: "helpers", position: 3 });
  const otherBot = fake.role(gid, { name: "Other Bot", position: 2, managed: true });
  const fans = fake.role(gid, { name: "Fans", position: 1 });
  g.roles.push(owner, helpers, dupHelpers, otherBot, fans);

  const member = "123456789012345678";
  const text = g.channels.find((c) => c.name === "Text Channels");
  const lounge = fake.channel({
    name: "Lounge",
    type: ChannelType.GuildCategory,
    position: 2,
    permission_overwrites: [
      ow(gid, OverwriteType.Role, "0", p("view_channel")),
      ow(helpers.id, OverwriteType.Role, p("view_channel")),
      ow(member, OverwriteType.Member, p("view_channel")),
      ow(otherBot.id, OverwriteType.Role, p("view_channel", "send_messages")),
    ],
  });
  const loungeOverwrites = lounge.permission_overwrites ?? [];
  g.channels.push(
    lounge,
    fake.channel({
      name: "chill",
      type: ChannelType.GuildText,
      position: 0,
      parent_id: lounge.id,
      topic: "Relax",
      permission_overwrites: structuredClone(loungeOverwrites),
    }),
    fake.channel({
      name: "chill",
      type: ChannelType.GuildText,
      position: 1,
      parent_id: lounge.id,
      permission_overwrites: structuredClone(loungeOverwrites),
    }),
    fake.channel({
      name: "secret",
      type: ChannelType.GuildText,
      position: 2,
      parent_id: lounge.id,
      nsfw: true,
      rate_limit_per_user: 10,
      permission_overwrites: [
        ow(gid, OverwriteType.Role, "0", p("view_channel")),
        ow(fans.id, OverwriteType.Role, p("view_channel"), p("add_reactions")),
        ow(otherBot.id, OverwriteType.Role, p("view_channel")),
      ],
    }),
    fake.channel({
      name: "open",
      type: ChannelType.GuildText,
      position: 3,
      parent_id: lounge.id,
    }),
    fake.channel({
      name: "Jam Room",
      type: ChannelType.GuildVoice,
      position: 4,
      parent_id: lounge.id,
      bitrate: 96000,
      user_limit: 10,
      permission_overwrites: structuredClone(loungeOverwrites),
    }),
    fake.channel({
      name: "Lounge",
      type: ChannelType.GuildCategory,
      position: 3,
    }),
    fake.channel({
      name: "📢-news",
      type: ChannelType.GuildAnnouncement,
      position: 1,
      parent_id: text?.id ?? null,
      topic: "Neuigkeiten",
    }),
    fake.channel({
      name: "café",
      type: ChannelType.GuildText,
      position: 2,
      parent_id: text?.id ?? null,
      permission_overwrites: [ow(member, OverwriteType.Member, p("manage_messages"))],
    }),
    fake.channel({
      name: "help",
      type: ChannelType.GuildForum,
      position: 3,
      parent_id: text?.id ?? null,
      topic: "Ask here",
    }),
    fake.channel({
      name: "Stage",
      type: ChannelType.GuildStageVoice,
      position: 4,
      parent_id: text?.id ?? null,
      bitrate: 64000,
      user_limit: 0,
    }),
    fake.channel({
      name: "rules",
      type: ChannelType.GuildText,
      position: 0,
      topic: "Be nice",
      permission_overwrites: [ow(gid, OverwriteType.Role, "0", p("send_messages"))],
    }),
    fake.channel({
      name: "lobby",
      type: ChannelType.GuildVoice,
      position: 1,
      bitrate: 64000,
      user_limit: 0,
    }),
    fake.channel({
      name: "a thread",
      type: ChannelType.PublicThread,
      position: 0,
      parent_id: text?.id ?? null,
    }),
  );
  const rules = g.channels.find((c) => c.name === "rules");
  const lobby = g.channels.find((c) => c.name === "lobby");
  g.guild.system_channel_id = rules?.id ?? null;
  g.guild.afk_channel_id = lobby?.id ?? null;
  g.guild.afk_timeout = 900;
  return { fake, gid, g };
}

describe("exportConfig", () => {
  it("round-trips the gaming pack applied to a fresh server", async () => {
    const fake = new FakeDiscord();
    const gid = fake.freshServer();
    const desired = gaming();
    const before = await read(fake, gid);
    await new Executor(fake).execute(diff(desired, before), desired, before);
    const live = await read(fake, gid);
    const { yaml, notes, plan, compiled } = roundTrip(live);
    expect(notes).toEqual([]);
    expect(compiled.warnings).toEqual([]);
    expect(brief(plan.changes)).toEqual([]);
    expect(plan.blocked).toEqual([]);
    // The export describes the same server as the pack.
    expect(brief(diff(compiled.state, live).changes)).toEqual([]);
    expect(compiled.state.roles.map((r) => r.name)).toEqual([
      "Admin",
      "Mod",
      "Regular",
      "LFG",
      "Muted",
    ]);
    expect(yaml).toContain('  - name: "@everyone"\n    permissions:\n      - add_reactions\n');
    expect(yaml).toContain("      Mod: {allow: [send_messages]}\n");
    expect(yaml).toContain('        topic: "Say hi! Read #rules, then jump into Chat or Voice."');
    expect(yaml).toContain("        sync: false\n");
    expect(yaml).not.toContain("Disco Seed"); // the bot's managed role is left out
    expect(yaml).not.toContain("hoist: false");
  });

  it("round-trips a lived-in server", async () => {
    const { fake, gid } = messyServer();
    const live = await read(fake, gid);
    const { yaml, notes, plan } = roundTrip(live);
    expect(brief(plan.changes)).toEqual([]);
    expect(plan.blocked).toEqual([]);
    expect(notes).toEqual([
      expect.stringMatching(/^left out a second role named "helpers"/),
      expect.stringMatching(/^left out a second channel named "chill" in "Lounge"/),
      expect.stringMatching(/^left out a second category named "Lounge" \(\d+\) and its channels$/),
    ]);
    // Notes are also written into the file.
    expect(yaml).toMatch(/^# Note: left out a second role named "helpers"/m);
    expect(yaml).toContain("user:123456789012345678: {allow: [view_channel]}");
    expect(yaml).toContain("  - name: 📢-news\n        type: announcement");
    expect(yaml).not.toContain("Other Bot");
    expect(yaml).toContain("system_channel: rules");
    expect(yaml).toContain("afk_channel: lobby");
    expect(yaml).toContain("afk_timeout: 900");
  });

  it("round-trips in explicit mode, which writes defaults too", async () => {
    const { fake, gid } = messyServer();
    const live = await read(fake, gid);
    const { yaml, plan } = roundTrip(live, true);
    expect(brief(plan.changes)).toEqual([]);
    expect(yaml).toContain("hoist: false");
    expect(yaml).toContain('topic: ""');
    expect(yaml).toContain("slowmode: 0");
    expect(yaml).toContain("bitrate: 64000");
    expect(yaml).toContain("color: 0");
  });

  it("writes names Discord allows but the config rule rejects, and says so on compile", async () => {
    const fake = new FakeDiscord();
    const gid = fake.freshServer();
    const g = fake.guilds.get(gid) as FakeGuild;
    const general = g.channels.find((c) => c.name === "general");
    if (general) general.name = "General Chat";
    const { yaml } = exportConfig(await read(fake, gid));
    expect(yaml).toContain("- name: General Chat");
    expect(() => compileText(yaml)).toThrow(ConfigError);
  });

  it("leaves out a system channel the config cannot name unambiguously", async () => {
    const fake = new FakeDiscord();
    const gid = fake.freshServer();
    const g = fake.guilds.get(gid) as FakeGuild;
    g.channels.push(fake.channel({ name: "general", type: ChannelType.GuildText, position: 0 }));
    const { yaml, notes } = exportConfig(await read(fake, gid));
    expect(yaml).not.toContain("  system_channel:");
    expect(notes).toEqual([
      'left out system_channel: 2 text channels are named "general", so the config cannot say which',
    ]);
  });
});
