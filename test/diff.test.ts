import { ChannelType, OverwriteType } from "discord-api-types/v10";
import { describe, expect, it } from "vitest";
import { permissionCodec } from "../src/model/permissions.ts";
import { diff } from "../src/plan/diff.ts";
import type { UpdateChannel, UpdateRole } from "../src/plan/types.ts";
import { BOT_USER_ID, FakeDiscord } from "./fake-discord.ts";
import { brief, gaming, matchingServer, planAgainst, read, state } from "./plan-helpers.ts";

const p = (...names: string[]) => permissionCodec.encode(names);

const DEFAULT_UNMANAGED = [
  { kind: "unmanaged", item: "category", name: "Text Channels" },
  { kind: "unmanaged", item: "category", name: "Voice Channels" },
  {
    kind: "unmanaged",
    item: "channel",
    name: "general",
    parent: "Text Channels",
    channelKind: "text",
  },
  {
    kind: "unmanaged",
    item: "channel",
    name: "General",
    parent: "Voice Channels",
    channelKind: "voice",
  },
];

describe("diff: fresh server", () => {
  it("creates the gaming pack and lists Discord's defaults as unmanaged", async () => {
    const fake = new FakeDiscord();
    const gid = fake.freshServer();
    const plan = await planAgainst(gaming(), fake, gid);
    const lines = brief(plan.changes);
    expect(lines.filter((l) => l.startsWith("createRole"))).toEqual([
      "createRole Admin",
      "createRole Mod",
      "createRole Regular",
      "createRole LFG",
      "createRole Muted",
    ]);
    expect(lines.filter((l) => l.startsWith("createChannel cat:"))).toHaveLength(6);
    expect(lines.filter((l) => l.startsWith("createChannel chan:"))).toHaveLength(17);
    expect(lines.filter((l) => !l.startsWith("create"))).toEqual([
      "updateRole role:@everyone permissions",
      "reorderRoles Admin,Mod,Regular,LFG,Muted",
      "updateGuild name,verification_level,explicit_content_filter,system_channel,afk_channel",
    ]);
    // Phases are in order.
    const phases = plan.changes.map((c) => c.phase);
    expect(phases).toEqual([...phases].sort((a, b) => a - b));
    expect(plan.blocked).toEqual([]);
    expect(plan.warnings).toMatchObject(DEFAULT_UNMANAGED);
    expect(plan.warnings).toHaveLength(4);
  });

  it("does not list the bot's own managed role as unmanaged", async () => {
    const fake = new FakeDiscord();
    const gid = fake.freshServer();
    const plan = await planAgainst(gaming(), fake, gid);
    expect(plan.warnings.some((w) => w.kind === "unmanaged" && w.item === "role")).toBe(false);
  });

  it("drops unmanaged warnings when warn_unmanaged is false", async () => {
    const fake = new FakeDiscord();
    const gid = fake.freshServer();
    const desired = state(`
      version: 1
      options: { warn_unmanaged: false }
    `);
    const plan = await planAgainst(desired, fake, gid);
    expect(plan).toEqual({ changes: [], warnings: [], blocked: [] });
  });
});

describe("diff: idempotency", () => {
  it("finds nothing to do once the gaming pack is applied", async () => {
    const desired = gaming();
    const { fake, gid } = await matchingServer(desired);
    const plan = await planAgainst(desired, fake, gid);
    expect(plan.changes).toEqual([]);
    expect(plan.blocked).toEqual([]);
    expect(plan.warnings).toMatchObject(DEFAULT_UNMANAGED);
  });

  it("finds nothing to do for a config using every field", async () => {
    const desired = state(`
      version: 1
      server:
        name: Kitchen Sink
        verification_level: high
        default_notifications: all
        explicit_content_filter: members_without_roles
        system_channel: hello
        afk_channel: Sleep
        afk_timeout: 3600
      roles:
        - name: Boss
          color: "#ff0000"
          hoist: true
          mentionable: true
          permissions: [administrator]
        - name: Pal
          permissions: preset:member
        - name: "@everyone"
          permissions: [view_channel]
      categories:
        - name: Main
          private: true
          overwrites:
            Pal: { allow: [view_channel] }
            "user:123456789012345678": { allow: [manage_messages] }
          channels:
            - name: hello
              topic: Hello there
              nsfw: true
              slowmode: 60
            - name: news
              type: announcement
              topic: News
            - name: own
              sync: false
              overwrites:
                Boss: { deny: [send_messages] }
            - name: Sleep
              type: voice
              user_limit: 3
              bitrate: 32000
            - name: Talk
              type: stage
            - name: help
              type: forum
      channels:
        - name: loose
          topic: outside
    `);
    const { fake, gid } = await matchingServer(desired);
    const plan = await planAgainst(desired, fake, gid);
    expect(brief(plan.changes)).toEqual([]);
    expect(plan.blocked).toEqual([]);
  });
});

describe("diff: updates", () => {
  it("detects changed topic, color, permissions and overwrites", async () => {
    const desired = gaming();
    const { fake, gid, store } = await matchingServer(desired);
    const live = await read(fake, gid);
    const id = (key: string) =>
      [...live.roles, ...live.categories, ...live.channels].find((x) => x.key === key)?.id;

    const welcome = store.channels.find((c) => c.id === id("chan:info/welcome"));
    if (welcome) welcome.topic = "old topic";
    const mod = store.roles.find((r) => r.id === id("role:mod"));
    if (mod) mod.color = 0x123456;
    if (mod) mod.colors = { primary_color: 0x123456, secondary_color: null, tertiary_color: null };
    const memberRole = store.roles.find((r) => r.id === id("role:regular"));
    if (memberRole) {
      const bits =
        (BigInt(memberRole.permissions) & ~p("use_external_stickers")) | p("ban_members");
      memberRole.permissions = bits.toString();
    }
    const chat = store.channels.find((c) => c.id === id("cat:chat"));
    if (chat) {
      chat.permission_overwrites = (chat.permission_overwrites ?? []).filter(
        (o) => o.id !== id("role:muted"),
      );
    }

    const general = store.channels.find((c) => c.id === id("chan:chat/general"));
    if (general) general.permission_overwrites = [];

    const plan = await planAgainst(desired, fake, gid);
    expect(brief(plan.changes)).toEqual([
      "updateRole role:mod color",
      "updateRole role:regular permissions",
      "updateChannel cat:chat overwrites",
      "updateChannel chan:info/welcome topic",
      // #general is synced, so its overwrites are re-synced with the category.
      "updateChannel chan:chat/general sync",
    ]);
    const memberChange = plan.changes[1] as UpdateRole;
    const field = memberChange.fields[0];
    expect(field && (field.after as bigint) & ~(field.before as bigint)).toBe(
      p("use_external_stickers"),
    );
    expect(field && (field.before as bigint) & ~(field.after as bigint)).toBe(p("ban_members"));
    const topic = (plan.changes[3] as UpdateChannel).fields[0];
    expect(topic).toEqual({
      field: "topic",
      before: "old topic",
      after: desired.channels[0]?.topic,
    });
  });

  it("leaves fields the config does not set alone", async () => {
    const live = state(`
      version: 1
      roles:
        - name: Gamer
          color: "#00ff00"
          hoist: true
          permissions: [send_messages]
      categories:
        - name: Talk
          channels:
            - name: chat
              topic: a topic
              nsfw: true
              slowmode: 30
            - name: Voice
              type: voice
              user_limit: 4
              bitrate: 96000
    `);
    const desired = state(`
      version: 1
      roles:
        - name: Gamer
      categories:
        - name: Talk
          channels:
            - name: chat
            - name: Voice
              type: voice
    `);
    const { fake, gid } = await matchingServer(live);
    const plan = await planAgainst(desired, fake, gid);
    expect(plan.changes).toEqual([]);
  });

  it("does not touch @everyone when the config does not list it", async () => {
    const fake = new FakeDiscord();
    const gid = fake.freshServer();
    const plan = await planAgainst(state("version: 1\nroles: [{ name: A }]"), fake, gid);
    expect(brief(plan.changes)).toEqual(["createRole A"]);
  });

  it("converts text to announcement in place", async () => {
    const before = state(`
      version: 1
      channels: [{ name: news }]
    `);
    const after = state(`
      version: 1
      channels: [{ name: news, type: announcement }]
    `);
    const { fake, gid } = await matchingServer(before);
    const plan = await planAgainst(after, fake, gid);
    expect(brief(plan.changes)).toEqual(["updateChannel chan:/news type"]);
  });

  it("plans a new channel when the type cannot be changed in place", async () => {
    const before = state(`
      version: 1
      categories: [{ name: Hang, channels: [{ name: lounge, type: voice }] }]
    `);
    const after = state(`
      version: 1
      categories: [{ name: Hang, channels: [{ name: lounge }] }]
    `);
    const { fake, gid } = await matchingServer(before);
    const plan = await planAgainst(after, fake, gid);
    expect(brief(plan.changes)).toEqual(["createChannel chan:hang/lounge"]);
    expect(plan.warnings).toContainEqual({
      kind: "typeMismatch",
      name: "lounge",
      parent: "Hang",
      live: "voice",
      desired: "text",
    });
    expect(plan.warnings).toContainEqual(
      expect.objectContaining({ kind: "unmanaged", item: "channel", name: "lounge" }),
    );
  });
});

describe("diff: renames", () => {
  it("renames roles, categories and channels named with was:", async () => {
    const before = state(`
      version: 1
      roles: [{ name: Helper, color: "#111111" }]
      categories:
        - name: Hangout
          overwrites: { Helper: { allow: [view_channel] } }
          channels: [{ name: chill }]
    `);
    const after = state(`
      version: 1
      roles: [{ name: Helpers, was: Helper, color: "#111111" }]
      categories:
        - name: Lounge
          was: Hangout
          overwrites: { Helpers: { allow: [view_channel] } }
          channels: [{ name: relax, was: chill }]
    `);
    const { fake, gid } = await matchingServer(before);
    const plan = await planAgainst(after, fake, gid);
    expect(brief(plan.changes)).toEqual([
      "updateRole role:helpers name",
      "updateChannel cat:lounge name",
      "updateChannel chan:lounge/relax name",
    ]);
    expect((plan.changes[0] as UpdateRole).fields).toEqual([
      { field: "name", before: "Helper", after: "Helpers" },
    ]);
    expect(plan.warnings.filter((w) => w.kind === "unmanaged" && w.name === "Helper")).toEqual([]);
  });

  it("prefers an item that already has the new name", async () => {
    const before = state("version: 1\nroles: [{ name: New }, { name: Old }]");
    const after = state("version: 1\nroles: [{ name: New, was: Old }]");
    const { fake, gid } = await matchingServer(before);
    const plan = await planAgainst(after, fake, gid);
    expect(plan.changes).toEqual([]);
    expect(plan.warnings).toContainEqual(
      expect.objectContaining({ kind: "unmanaged", name: "Old" }),
    );
  });

  it("updates a case-only name change", async () => {
    const { fake, gid } = await matchingServer(state("version: 1\nroles: [{ name: mod }]"));
    const plan = await planAgainst(state("version: 1\nroles: [{ name: Mod }]"), fake, gid);
    expect(brief(plan.changes)).toEqual(["updateRole role:mod name"]);
  });
});

describe("diff: order", () => {
  it("reorders roles when config roles are out of order", async () => {
    const desired = gaming();
    const { fake, gid, store } = await matchingServer(desired);
    const admin = store.roles.find((r) => r.name === "Admin");
    const mod = store.roles.find((r) => r.name === "Mod");
    if (admin && mod) [admin.position, mod.position] = [mod.position, admin.position];
    const plan = await planAgainst(desired, fake, gid);
    expect(brief(plan.changes)).toEqual(["reorderRoles Admin,Mod,Regular,LFG,Muted"]);
    const change = plan.changes[0];
    expect(change?.kind === "reorderRoles" && change.before.map((b) => b.name)).toEqual([
      "Mod",
      "Admin",
      "Regular",
      "LFG",
      "Muted",
    ]);
  });

  it("ignores where unmanaged roles sit", async () => {
    const desired = gaming();
    const { fake, gid, store } = await matchingServer(desired);
    const member = store.roles.find((r) => r.name === "Regular");
    for (const r of store.roles) if (member && r.position > member.position) r.position += 1;
    if (member)
      store.roles.push(fake.role(gid, { name: "Streamer", position: member.position + 1 }));
    const plan = await planAgainst(desired, fake, gid);
    expect(plan.changes).toEqual([]);
    expect(plan.warnings).toContainEqual(
      expect.objectContaining({ kind: "unmanaged", item: "role", name: "Streamer" }),
    );
  });

  it("reorders channels within a category and categories", async () => {
    const desired = gaming();
    const { fake, gid, store } = await matchingServer(desired);
    const general = store.channels.find(
      (c) => c.name === "general" && c.type === ChannelType.GuildText && c.topic,
    );
    const memes = store.channels.find((c) => c.name === "memes");
    if (general && memes) [general.position, memes.position] = [memes.position, general.position];
    const info = store.channels.find((c) => c.name === "Info");
    const staff = store.channels.find((c) => c.name === "Staff");
    if (info && staff) [info.position, staff.position] = [staff.position, info.position];
    const plan = await planAgainst(desired, fake, gid);
    expect(brief(plan.changes)).toEqual([
      "reorderChannels categories Info,Chat,LFG,Games,Voice,Staff",
      "reorderChannels cat:chat general,memes,clips,off-topic",
    ]);
  });

  it("reorders a scope that mixes new and existing channels", async () => {
    const before = state("version: 1\nchannels: [{ name: b }]");
    const after = state("version: 1\nchannels: [{ name: a }, { name: b }]");
    const { fake, gid } = await matchingServer(before);
    const plan = await planAgainst(after, fake, gid);
    expect(brief(plan.changes)).toEqual(["createChannel chan:/a", "reorderChannels (none) a,b"]);
  });
});

describe("diff: what the bot cannot do", () => {
  it("blocks updates to roles at or above the bot's highest role", async () => {
    const desired = gaming();
    const { fake, gid, store } = await matchingServer(desired);
    const bot = store.roles.find((r) => r.managed);
    const mod = store.roles.find((r) => r.name === "Mod");
    const admin = store.roles.find((r) => r.name === "Admin");
    // Bot sits between Mod and Regular: Admin and Mod are out of reach.
    if (bot && mod && admin) {
      bot.position = 3;
      mod.position = 4;
      admin.position = 5;
      mod.color = 0x000001;
      mod.colors = { primary_color: 1, secondary_color: null, tertiary_color: null };
    }
    const plan = await planAgainst(desired, fake, gid);
    expect(plan.changes).toEqual([]);
    expect(plan.blocked).toEqual([
      {
        key: "role:mod",
        message: expect.stringContaining(
          'role "Mod" is at or above the bot\'s highest role "Disco Seed"',
        ),
      },
    ]);
  });

  it("refuses to manage an integration's role", async () => {
    const fake = new FakeDiscord();
    const gid = fake.freshServer();
    const plan = await planAgainst(
      state('version: 1\nroles: [{ name: Disco Seed, color: "#ffffff" }]'),
      fake,
      gid,
    );
    expect(plan.changes).toEqual([]);
    expect(plan.blocked[0]?.message).toMatch(/managed by an integration/);
  });

  it("warns when the bot lacks Administrator", async () => {
    const fake = new FakeDiscord();
    const gid = fake.freshServer();
    const bot = fake.guilds.get(gid)?.roles.find((r) => r.managed);
    if (bot) bot.permissions = "0";
    const plan = await planAgainst(state("version: 1"), fake, gid);
    expect(plan.warnings[0]).toEqual({
      kind: "note",
      message:
        "the bot lacks manage_roles, manage_channels, manage_guild; re-invite it with Administrator (disco-seed invite)",
    });
  });
});

describe("diff: duplicates on the server", () => {
  it("matches the first by position and warns", async () => {
    const fake = new FakeDiscord();
    const gid = fake.freshServer();
    const store = fake.guilds.get(gid);
    const parent = store?.channels.find((c) => c.name === "Text Channels");
    store?.channels.push(
      fake.channel({
        name: "general",
        type: ChannelType.GuildText,
        position: 5,
        parent_id: parent?.id ?? null,
      }),
    );
    const desired = state(`
      version: 1
      categories: [{ name: Text Channels, channels: [{ name: general }] }]
    `);
    const plan = await planAgainst(desired, fake, gid);
    expect(plan.changes).toEqual([]);
    expect(plan.warnings).toContainEqual({
      kind: "duplicate",
      item: "channel",
      name: "general",
      count: 2,
      parent: "Text Channels",
    });
    expect(
      plan.warnings.filter((w) => w.kind === "unmanaged" && w.name === "general"),
    ).toHaveLength(1);
  });
});

describe("diff: overwrites", () => {
  it("compares overwrites as sets keyed by target, including members", async () => {
    const desired = state(`
      version: 1
      roles: [{ name: A }, { name: B }]
      categories:
        - name: C
          overwrites:
            A: { allow: [view_channel] }
            B: { deny: [view_channel] }
    `);
    const { fake, gid, store } = await matchingServer(desired);
    const cat = store.channels.find((c) => c.name === "C");
    cat?.permission_overwrites?.reverse();
    expect((await planAgainst(desired, fake, gid)).changes).toEqual([]);

    cat?.permission_overwrites?.push({
      id: "123456789012345678",
      type: OverwriteType.Member,
      allow: "1024",
      deny: "0",
    });
    // A member the config does not name is left alone.
    expect((await planAgainst(desired, fake, gid)).changes).toEqual([]);
  });

  it("keeps overwrites for roles and users not in the config, and still manages listed ones", async () => {
    const desired = state(`
      version: 1
      roles: [{ name: A }, { name: B }]
      categories:
        - name: C
          overwrites:
            A: { allow: [view_channel] }
    `);
    const { fake, gid, store } = await matchingServer(desired);
    const cat = store.channels.find((c) => c.name === "C");
    const extraRole = { id: "999999999999999991", name: "Old Role" };
    store.roles.push({ ...store.roles.at(-1), ...extraRole } as (typeof store.roles)[number]);
    const member = {
      id: "123456789012345678",
      type: OverwriteType.Member,
      allow: "1024",
      deny: "0",
    };
    const unlistedRole = { id: extraRole.id, type: OverwriteType.Role, allow: "0", deny: "1024" };
    cat?.permission_overwrites?.push(member, unlistedRole);
    expect((await planAgainst(desired, fake, gid)).changes).toEqual([]);

    // B is a role the config manages, so an overwrite for it that the config omits is removed,
    // while the unlisted role's and the member's overwrites are carried over untouched.
    const roleB = store.roles.find((r) => r.name === "B");
    cat?.permission_overwrites?.push({
      id: roleB?.id ?? "",
      type: OverwriteType.Role,
      allow: "1024",
      deny: "0",
    });
    const plan = await planAgainst(desired, fake, gid);
    expect(brief(plan.changes)).toEqual(["updateChannel cat:c overwrites"]);
    const change = plan.changes[0];
    const field =
      change?.kind === "updateChannel"
        ? change.fields.find((f) => f.field === "overwrites")
        : undefined;
    const after = (field?.after ?? []) as Array<{
      target: { type: string; key?: string; id?: string };
    }>;
    const targets = after.map((o) =>
      o.target.type === "role" ? o.target.key : `user:${o.target.id}`,
    );
    expect(targets).toContain("role:a");
    expect(targets).toContain(`user:${member.id}`);
    expect(targets).not.toContain("role:b");
    expect(targets).toHaveLength(3);
  });

  it("is a pure function of its inputs", async () => {
    const fake = new FakeDiscord();
    const gid = fake.freshServer();
    const live = await read(fake, gid);
    const desired = gaming();
    expect(diff(desired, live)).toEqual(diff(desired, live));
    expect(fake.writes).toEqual([]);
    expect(live.botReach.userId).toBe(BOT_USER_ID);
  });
});
