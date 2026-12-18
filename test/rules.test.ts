import { describe, expect, it } from "vitest";
import { brief, errorsOf, normalizeYaml } from "./helpers.ts";

const errors = (yaml: string) => errorsOf(() => normalizeYaml(yaml)).map(brief);

describe("validation rules", () => {
  it("rejects duplicate role, category and channel names", () => {
    expect(
      errors(`
        version: 1
        roles:
          - name: Mod
          - name: mod
        categories:
          - name: Chat
            channels:
              - name: general
              - name: general
          - name: chat
          - name: Other
            channels:
              - name: general
      `),
    ).toEqual([
      'config.yaml:4:11 duplicate role "mod" (first defined at config.yaml:3:11)',
      'config.yaml:9:15 duplicate channel "general" in category "Chat" (first defined at config.yaml:8:15)',
      'config.yaml:10:11 duplicate category "chat" (first defined at config.yaml:6:11)',
    ]);
  });

  it("rejects bad overwrite targets", () => {
    expect(
      errors(`
        version: 1
        roles:
          - name: Moderator
        categories:
          - name: Chat
            overwrites:
              Moderater: { allow: [view_channel] }
              "user:abc": { allow: [view_channel] }
              moderator: { deny: [send_messages] }
              Moderator: { deny: [add_reactions] }
      `),
    ).toEqual([
      'config.yaml:7:7 unknown overwrite target "Moderater"; use a role defined under roles, "@everyone" or "user:<id>" (did you mean "Moderator"?)',
      'config.yaml:8:7 "user:abc" is not a valid user target; use user:<17-20 digit id>',
      'config.yaml:10:7 overwrite target "Moderator" is the same as "moderator"',
    ]);
  });

  it("rejects a bad system_channel or afk_channel", () => {
    expect(
      errors(`
        version: 1
        server:
          system_channel: welcom
          afk_channel: general
        categories:
          - name: Info
            channels:
              - name: welcome
              - name: general
      `),
    ).toEqual([
      'config.yaml:3:19 system_channel "welcom" does not match any channel (did you mean "welcome"?)',
      'config.yaml:4:16 afk_channel "general" must be a voice channel, not text',
    ]);
  });

  it("rejects an ambiguous channel reference", () => {
    expect(
      errors(`
        version: 1
        server:
          system_channel: general
        categories:
          - name: A
            channels: [{ name: general }]
          - name: B
            channels: [{ name: general }]
      `),
    ).toEqual([
      'config.yaml:3:19 system_channel "general" is ambiguous: 2 channels share that name; rename one',
    ]);
  });

  it("requires lowercase, space-free text channel names", () => {
    expect(
      errors(`
        version: 1
        channels:
          - name: General Chat
          - name: Voice Room
            type: voice
      `),
    ).toEqual([
      'config.yaml:3:11 text channel names must be lowercase with no spaces; Discord would rename "General Chat" to "general-chat" (use name: general-chat)',
    ]);
  });

  it("accepts the text channel names Discord allows: emoji, accents, other scripts", () => {
    const names = [
      "📢-news",
      "café-chat",
      "général",
      "ｇｅｎｅｒａｌ",
      "聊天",
      "chat│main",
      "𝗴𝗮𝗺𝗶𝗻𝗴",
    ];
    const yaml = `version: 1\nchannels:\n${names.map((n) => `  - name: "${n}"`).join("\n")}\n`;
    expect(normalizeYaml(yaml).channels.map((c) => c.name)).toEqual(names);
    expect(errors('version: 1\nchannels: [{ name: "Café" }]')).toEqual([
      'config.yaml:2:20 text channel names must be lowercase with no spaces; Discord would rename "Café" to "café" (use name: café)',
    ]);
  });

  it("rejects fields that do not fit the channel type", () => {
    expect(
      errors(`
        version: 1
        channels:
          - name: chat
            user_limit: 5
            bitrate: 64000
          - name: Lobby
            type: voice
            topic: nope
      `),
    ).toEqual([
      "config.yaml:4:5 user_limit only applies to voice and stage channels, not text",
      "config.yaml:5:5 bitrate only applies to voice and stage channels, not text",
      "config.yaml:8:5 topic only applies to text, announcement and forum channels, not voice",
    ]);
  });

  it("rejects channel overwrites on a synced channel", () => {
    expect(
      errors(`
        version: 1
        categories:
          - name: Chat
            channels:
              - name: general
                overwrites:
                  "@everyone": { deny: [send_messages] }
              - name: empty-is-fine
                overwrites: {}
      `),
    ).toEqual([
      "config.yaml:6:9 channel overwrites are ignored while the channel syncs with its category; set sync: false to use channel overwrites",
    ]);
  });

  it("rejects unknown permissions and presets, with suggestions", () => {
    expect(
      errors(`
        version: 1
        roles:
          - name: A
            permissions: [view_channel, send_mesages]
          - name: B
            permissions: preset:membr
        categories:
          - name: Chat
            overwrites:
              A: { allow: [kick_member] }
      `),
    ).toEqual([
      'config.yaml:4:33 unknown permission "send_mesages" (did you mean "send_messages"?)',
      'config.yaml:6:18 unknown preset "membr" (did you mean "member"?)',
      'config.yaml:10:20 unknown permission "kick_member" (did you mean "kick_members"?)',
    ]);
  });

  it("rejects allowing and denying the same permission", () => {
    expect(
      errors(`
        version: 1
        categories:
          - name: Chat
            private: true
            overwrites:
              "@everyone": { allow: [view_channel, speak], deny: [speak] }
      `),
    ).toEqual([
      'config.yaml:4:14 private: true denies @everyone view_channel, but overwrites."@everyone" allows it',
      'config.yaml:6:7 overwrite for "@everyone" both allows and denies: speak',
    ]);
  });

  it("limits what the @everyone role can set", () => {
    expect(
      errors(`
        version: 1
        roles:
          - name: "@everyone"
            color: "#ffffff"
            permissions: [view_channel]
      `),
    ).toEqual([
      'config.yaml:4:5 the @everyone role cannot set "color"; only its permissions are managed',
    ]);
  });
});
