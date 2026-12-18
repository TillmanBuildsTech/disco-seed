import path from "node:path";
import {
  ChannelType,
  GuildDefaultMessageNotifications,
  GuildExplicitContentFilter,
  GuildVerificationLevel,
  PermissionFlagsBits as P,
} from "discord-api-types/v10";
import { describe, expect, it } from "vitest";
import { normalizeYaml, presets } from "./helpers.ts";

const member = () => presets.get("member")?.bits ?? 0n;

describe("Normalizer", () => {
  it("assigns keys and positions (roles: top is highest)", () => {
    const state = normalizeYaml(`
      version: 1
      roles:
        - name: Admin
        - name: "@everyone"
          permissions: [view_channel]
        - name: Mod
        - name: Member
      categories:
        - name: Info
          channels:
            - name: welcome
            - name: Lobby
              type: voice
        - name: Chat
          channels:
            - name: general
      channels:
        - name: loose
    `);
    expect(state.roles.map((r) => [r.key, r.position])).toEqual([
      ["role:admin", 3],
      ["role:mod", 2],
      ["role:member", 1],
    ]);
    expect(state.everyone).toEqual({
      key: "role:@everyone",
      name: "@everyone",
      position: 0,
      permissions: P.ViewChannel,
    });
    expect(state.categories.map((c) => [c.key, c.position])).toEqual([
      ["cat:info", 0],
      ["cat:chat", 1],
    ]);
    expect(state.channels.map((c) => [c.key, c.parent, c.position, c.type])).toEqual([
      ["chan:info/welcome", "cat:info", 0, ChannelType.GuildText],
      ["chan:info/lobby", "cat:info", 1, ChannelType.GuildVoice],
      ["chan:chat/general", "cat:chat", 0, ChannelType.GuildText],
      ["chan:/loose", null, 0, ChannelType.GuildText],
    ]);
  });

  it("expands presets, alone or mixed into lists", () => {
    const state = normalizeYaml(`
      version: 1
      roles:
        - name: A
          permissions: preset:member
        - name: B
          permissions: [preset:member, manage_threads]
        - name: C
          permissions: [preset:mod]
        - name: D
    `);
    expect(state.roles[0]?.permissions).toBe(member());
    expect(state.roles[1]?.permissions).toBe(member() | P.ManageThreads);
    expect((state.roles[2]?.permissions ?? 0n) & member()).toBe(member());
    expect((state.roles[2]?.permissions ?? 0n) & P.KickMembers).toBe(P.KickMembers);
    expect(state.roles[3]).not.toHaveProperty("permissions");
  });

  it("private: true denies @everyone view_channel, merging with an existing overwrite", () => {
    const state = normalizeYaml(`
      version: 1
      roles:
        - name: Member
      categories:
        - name: Secret
          private: true
          overwrites:
            Member: { allow: [view_channel] }
        - name: Quiet
          private: true
          overwrites:
            "@everyone": { deny: [send_messages] }
    `);
    expect(state.categories[0]?.overwrites).toEqual([
      {
        target: { type: "role", key: "role:@everyone", name: "@everyone" },
        allow: 0n,
        deny: P.ViewChannel,
      },
      {
        target: { type: "role", key: "role:member", name: "Member" },
        allow: P.ViewChannel,
        deny: 0n,
      },
    ]);
    expect(state.categories[1]?.overwrites).toEqual([
      {
        target: { type: "role", key: "role:@everyone", name: "@everyone" },
        allow: 0n,
        deny: P.SendMessages | P.ViewChannel,
      },
    ]);
  });

  it("synced channels inherit category overwrites; sync: false uses only their own", () => {
    const state = normalizeYaml(`
      version: 1
      roles:
        - name: Mod
      categories:
        - name: Staff
          private: true
          overwrites:
            Mod: { allow: [view_channel] }
          channels:
            - name: mod-chat
            - name: mod-log
              sync: false
              overwrites:
                Mod: { allow: [view_channel], deny: [send_messages] }
                "user:123456789012345678": { allow: [view_channel] }
    `);
    const [chat, log] = state.channels;
    expect(chat?.synced).toBe(true);
    expect(chat?.overwrites).toEqual(state.categories[0]?.overwrites);
    expect(log?.synced).toBe(false);
    expect(log?.overwrites).toEqual([
      {
        target: { type: "role", key: "role:mod", name: "Mod" },
        allow: P.ViewChannel,
        deny: P.SendMessages,
      },
      { target: { type: "member", id: "123456789012345678" }, allow: P.ViewChannel, deny: 0n },
    ]);
  });

  it("maps server settings to Discord values and channel names to keys", () => {
    const state = normalizeYaml(`
      version: 1
      server:
        name: The Hangout
        icon: ./assets/icon.png
        verification_level: very_high
        default_notifications: mentions
        explicit_content_filter: members_without_roles
        system_channel: welcome
        afk_channel: afk
        afk_timeout: 900
      categories:
        - name: Info
          channels:
            - name: welcome
        - name: Voice
          channels:
            - name: AFK
              type: voice
    `);
    expect(state.guild).toMatchObject({
      name: "The Hangout",
      verificationLevel: GuildVerificationLevel.VeryHigh,
      defaultNotifications: GuildDefaultMessageNotifications.OnlyMentions,
      explicitContentFilter: GuildExplicitContentFilter.MembersWithoutRoles,
      systemChannel: "chan:info/welcome",
      afkChannel: "chan:voice/afk",
      afkTimeout: 900,
    });
    expect(path.isAbsolute(state.guild.icon ?? "")).toBe(true);
    expect(state.guild.icon?.endsWith(path.join("assets", "icon.png"))).toBe(true);
  });

  it("converts colors and keeps optional fields absent", () => {
    const state = normalizeYaml(`
      version: 1
      roles:
        - name: Red
          color: "#ff0000"
        - name: Blue
          color: 255
        - name: Plain
    `);
    expect(state.roles.map((r) => r.color)).toEqual([0xff0000, 255, undefined]);
    expect(Object.keys(state.roles[2] ?? {})).toEqual(["key", "name", "position"]);
    expect(state.options).toEqual({ warnUnmanaged: true });
  });
});
