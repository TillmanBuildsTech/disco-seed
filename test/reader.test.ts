import {
  ChannelType,
  GuildDefaultMessageNotifications,
  GuildExplicitContentFilter,
  GuildVerificationLevel,
  OverwriteType,
} from "discord-api-types/v10";
import { describe, expect, it } from "vitest";
import { StateReader } from "../src/discord/reader.ts";
import { permissionCodec } from "../src/model/permissions.ts";
import { BOT_USER_ID, FakeDiscord, makeGuild, member } from "./fake-discord.ts";

const p = (...names: string[]) => permissionCodec.encode(names);

/** A lived-in server: managed roles, every channel type, a thread, a member overwrite. */
function realisticServer() {
  const fake = new FakeDiscord();
  const gid = "500000000000000000";
  const everyone = fake.role(gid, {
    id: gid,
    name: "@everyone",
    position: 0,
    permissions: p("view_channel"),
  });
  const bot = fake.role(gid, { name: "Disco Seed", position: 4, managed: true, permissions: 8n });
  const admin = fake.role(gid, {
    name: "Admin",
    position: 3,
    color: 0xe74c3c,
    hoist: true,
    permissions: 8n,
  });
  const memberRole = fake.role(gid, {
    name: "Member",
    position: 2,
    mentionable: true,
    permissions: p("send_messages"),
  });
  const booster = fake.role(gid, { name: "Server Booster", position: 1, managed: true });
  const infoOverwrites = [
    { id: gid, type: OverwriteType.Role, allow: "0", deny: p("send_messages").toString() },
    { id: admin.id, type: OverwriteType.Role, allow: p("send_messages").toString(), deny: "0" },
  ];
  const info = fake.channel({
    name: "Info",
    type: ChannelType.GuildCategory,
    position: 0,
    permission_overwrites: infoOverwrites,
  });
  const welcome = fake.channel({
    name: "welcome",
    type: ChannelType.GuildText,
    position: 0,
    parent_id: info.id,
    topic: "Hi",
    nsfw: false,
    rate_limit_per_user: 10,
    permission_overwrites: infoOverwrites,
  });
  const news = fake.channel({
    name: "news",
    type: ChannelType.GuildAnnouncement,
    position: 1,
    parent_id: info.id,
    topic: null,
    permission_overwrites: [],
  });
  const voice = fake.channel({ name: "Voice", type: ChannelType.GuildCategory, position: 1 });
  const lobby = fake.channel({
    name: "Lobby",
    type: ChannelType.GuildVoice,
    position: 0,
    parent_id: voice.id,
    user_limit: 5,
    bitrate: 96000,
    permission_overwrites: [
      {
        id: "123456789012345678",
        type: OverwriteType.Member,
        allow: p("speak").toString(),
        deny: "0",
      },
    ],
  });
  const stage = fake.channel({
    name: "Stage",
    type: ChannelType.GuildStageVoice,
    position: 1,
    parent_id: voice.id,
    bitrate: 64000,
  });
  const forum = fake.channel({
    name: "help",
    type: ChannelType.GuildForum,
    position: 5,
    topic: "Ask here",
  });
  const loose = fake.channel({ name: "lobby-text", type: ChannelType.GuildText, position: 2 });
  const thread = fake.channel({
    name: "a thread",
    type: ChannelType.PublicThread,
    position: 0,
    parent_id: welcome.id,
  });
  const media = fake.channel({ name: "pics", type: ChannelType.GuildMedia, position: 9 });
  fake.addGuild({
    guild: makeGuild(gid, "Lived In", {
      verification_level: GuildVerificationLevel.Medium,
      default_message_notifications: GuildDefaultMessageNotifications.AllMessages,
      explicit_content_filter: GuildExplicitContentFilter.AllMembers,
      system_channel_id: welcome.id,
      afk_channel_id: lobby.id,
      afk_timeout: 900,
    }),
    roles: [booster, everyone, memberRole, bot, admin],
    channels: [lobby, forum, welcome, info, news, voice, stage, loose, thread, media],
    members: new Map([[BOT_USER_ID, member(BOT_USER_ID, [bot.id, memberRole.id])]]),
  });
  return { fake, gid, admin, bot, memberRole, welcome, lobby };
}

describe("StateReader", () => {
  it("maps roles highest first, with ids, managed flags and bigint permissions", async () => {
    const { fake, gid, admin } = realisticServer();
    const live = await new StateReader(fake).read(gid);
    expect(live.guildId).toBe(gid);
    expect(live.roles.map((r) => [r.key, r.position, r.managed])).toEqual([
      ["role:disco seed", 4, true],
      ["role:admin", 3, false],
      ["role:member", 2, false],
      ["role:server booster", 1, true],
    ]);
    expect(live.roles[1]).toMatchObject({
      id: admin.id,
      color: 0xe74c3c,
      hoist: true,
      mentionable: false,
      permissions: 8n,
    });
    expect(live.everyone).toMatchObject({
      key: "role:@everyone",
      id: gid,
      permissions: p("view_channel"),
    });
  });

  it("works out the bot's reach from its roles", async () => {
    const { fake, gid, bot, memberRole } = realisticServer();
    const live = await new StateReader(fake).read(gid);
    expect(live.botReach).toEqual({
      userId: BOT_USER_ID,
      roleIds: [bot.id, memberRole.id],
      highestPosition: 4,
      highestRoleName: "Disco Seed",
      permissions: 8n | p("send_messages", "view_channel"),
    });
  });

  it("maps categories and channels with types, parents, positions and fields", async () => {
    const { fake, gid } = realisticServer();
    const live = await new StateReader(fake).read(gid);
    expect(live.categories.map((c) => [c.key, c.position])).toEqual([
      ["cat:info", 0],
      ["cat:voice", 1],
    ]);
    expect(live.channels.map((c) => [c.key, c.kind, c.parent, c.position])).toEqual([
      ["chan:info/welcome", "text", "cat:info", 0],
      ["chan:voice/lobby", "voice", "cat:voice", 0],
      ["chan:info/news", "announcement", "cat:info", 1],
      ["chan:voice/stage", "stage", "cat:voice", 1],
      ["chan:/lobby-text", "text", null, 0],
      ["chan:/help", "forum", null, 1],
    ]);
    const byKey = new Map(live.channels.map((c) => [c.key, c]));
    expect(byKey.get("chan:info/welcome")).toMatchObject({
      topic: "Hi",
      nsfw: false,
      slowmode: 10,
      synced: true,
    });
    expect(byKey.get("chan:info/news")).toMatchObject({ topic: "", synced: false });
    expect(byKey.get("chan:voice/lobby")).toMatchObject({
      userLimit: 5,
      bitrate: 96000,
      synced: false,
    });
    expect(byKey.get("chan:/help")).toMatchObject({
      topic: "Ask here",
      type: ChannelType.GuildForum,
    });
  });

  it("maps overwrite targets to role keys, @everyone and user ids", async () => {
    const { fake, gid, admin } = realisticServer();
    const live = await new StateReader(fake).read(gid);
    expect(live.categories[0]?.overwrites).toEqual([
      {
        target: { type: "role", key: "role:@everyone", name: "@everyone", id: gid },
        allow: 0n,
        deny: p("send_messages"),
      },
      {
        target: { type: "role", key: "role:admin", name: "Admin", id: admin.id },
        allow: p("send_messages"),
        deny: 0n,
      },
    ]);
    const lobby = live.channels.find((c) => c.key === "chan:voice/lobby");
    expect(lobby?.overwrites).toEqual([
      { target: { type: "member", id: "123456789012345678" }, allow: p("speak"), deny: 0n },
    ]);
  });

  it("maps guild settings back to channel keys and enum values", async () => {
    const { fake, gid } = realisticServer();
    const live = await new StateReader(fake).read(gid);
    expect(live.guild).toEqual({
      name: "Lived In",
      verificationLevel: GuildVerificationLevel.Medium,
      defaultNotifications: GuildDefaultMessageNotifications.AllMessages,
      explicitContentFilter: GuildExplicitContentFilter.AllMembers,
      systemChannel: "chan:info/welcome",
      afkChannel: "chan:voice/lobby",
      afkTimeout: 900,
    });
  });

  it("skips threads and unsupported channel types with a note", async () => {
    const { fake, gid } = realisticServer();
    const live = await new StateReader(fake).read(gid);
    expect(live.channels.some((c) => c.name === "a thread" || c.name === "pics")).toBe(false);
    expect(live.notes).toEqual([
      'skipped thread "a thread": threads are not managed',
      'skipped "pics": media channels are not supported yet',
    ]);
  });

  it("gives duplicate names unique keys", async () => {
    const fake = new FakeDiscord();
    const gid = fake.freshServer();
    const store = fake.guilds.get(gid);
    store?.roles.push(
      fake.role(gid, { name: "Twin", position: 1 }),
      fake.role(gid, { name: "twin", position: 1 }),
    );
    const live = await new StateReader(fake).read(gid);
    const twins = live.roles.filter((r) => r.name.toLowerCase() === "twin");
    expect(twins.map((r) => r.key)).toEqual(["role:twin", `role:twin#${twins[1]?.id}`]);
  });

  it("throws ReachError for a server the bot is not in", async () => {
    const fake = new FakeDiscord();
    await expect(new StateReader(fake).read("123")).rejects.toThrow(/not in server 123/);
  });
});
