import { createColors } from "picocolors";
import { describe, expect, it } from "vitest";
import { PlanRenderer, summarizeChanges } from "../src/plan/render.ts";
import type { Change, Plan } from "../src/plan/types.ts";
import { FakeDiscord } from "./fake-discord.ts";
import { gaming, matchingServer, planAgainst, state } from "./plan-helpers.ts";

const plain = createColors(false);

function render(plan: Plan, desired = gaming(), source = "servers/x.yaml"): string {
  return new PlanRenderer({ desired, source, colors: plain }).render(plan).join("\n");
}

describe("PlanRenderer", () => {
  it("renders the gaming pack against a fresh server", async () => {
    const fake = new FakeDiscord();
    const gid = fake.freshServer();
    const desired = gaming();
    const text = render(await planAgainst(desired, fake, gid), desired);
    expect(text).toMatchSnapshot();
    expect(text.split("\n").at(-1)).toBe(
      "Plan: 28 to create, 2 to update (6 fields), 1 reorder, 0 to delete. 4 unmanaged items.",
    );
  });

  it("says when there is nothing to do", async () => {
    const desired = state("version: 1\noptions: { warn_unmanaged: false }");
    const fake = new FakeDiscord();
    const gid = fake.freshServer();
    expect(render(await planAgainst(desired, fake, gid), desired)).toBe(
      "No changes. Server matches servers/x.yaml.",
    );
  });

  it("shows field changes, permission names and overwrite deltas", async () => {
    const before = state(`
      version: 1
      roles:
        - name: Mod
          color: "#3498db"
          permissions: [kick_members, send_messages]
      categories:
        - name: Hangout
          overwrites:
            Mod: { allow: [view_channel] }
          channels:
            - name: chat
              topic: Old
    `);
    const after = state(`
      version: 1
      roles:
        - name: Mod
          color: "#e74c3c"
          permissions: [ban_members, send_messages]
      categories:
        - name: Hangout
          overwrites:
            Mod: { allow: [view_channel, send_messages] }
            "@everyone": { deny: [view_channel] }
          channels:
            - name: chat
              topic: New
    `);
    const { fake, gid } = await matchingServer(before);
    const text = render(await planAgainst(after, fake, gid), after);
    expect(text).toBe(
      [
        "Roles",
        "  ~ Mod",
        "      color: #3498db → #e74c3c",
        "      permissions: +ban_members -kick_members",
        "",
        "Categories",
        "  ~ Hangout",
        "      overwrites:",
        "        ~ Mod: allow +send_messages",
        "        + @everyone: deny view_channel",
        "",
        "Channels",
        "  ~ #chat in Hangout",
        '      topic: "Old" → "New"',
        "      permissions: sync with category",
        "",
        "Not in your config (left alone — review by hand, or remove with `disco-seed prune`)",
        "  ! category Text Channels",
        "  ! category Voice Channels",
        "  ! channel #general in Text Channels",
        "  ! channel General (voice) in Voice Channels",
        "",
        "Plan: 0 to create, 3 to update (5 fields), 0 to delete. 4 unmanaged items.",
      ].join("\n"),
    );
  });

  it("summarizes long permission changes unless verbose", async () => {
    const before = state(`
      version: 1
      roles:
        - name: "@everyone"
          permissions: [preset:member, create_instant_invite, stream]
      categories:
        - name: Hangout
          overwrites:
            "@everyone": { deny: [view_channel] }
          channels: [{ name: chat }]
    `);
    const after = state(`
      version: 1
      roles:
        - name: "@everyone"
          permissions: [view_channel, read_message_history, manage_events]
      categories:
        - name: Hangout
          overwrites:
            "@everyone": { allow: [preset:member] }
          channels: [{ name: chat }]
    `);
    const { fake, gid } = await matchingServer(before);
    const plan = await planAgainst(after, fake, gid);
    const lines = render(plan, after).split("\n");
    expect(lines.slice(0, 9)).toEqual([
      "Roles",
      "  ~ @everyone",
      "      permissions: +1 -14 (adds manage_events; removes send_messages, connect, speak, … 11 more)",
      "",
      "Categories",
      "  ~ Hangout",
      "      overwrites:",
      "        ~ @everyone: allow +15 (adds view_channel, send_messages, connect, … 12 more); deny -view_channel",
      "",
    ]);
    const verbose = new PlanRenderer({ desired: after, source: "x", colors: plain, verbose: true })
      .render(plan)
      .join("\n");
    expect(verbose).toContain(
      "permissions: +manage_events -create_instant_invite -add_reactions -stream -send_messages",
    );
    expect(verbose).toContain("allow +add_reactions +stream +view_channel +send_messages");
  });

  it("keeps short permission changes as full lists", async () => {
    const before = state("version: 1\nroles: [{ name: A, permissions: [kick_members] }]");
    const after = state("version: 1\nroles: [{ name: A, permissions: preset:member }]");
    const { fake, gid } = await matchingServer(before);
    const text = render(await planAgainst(after, fake, gid), after);
    expect(text).toContain(
      "permissions: +15 -1 (adds view_channel, send_messages, connect, … 12 more; removes kick_members)",
    );
    const small = state("version: 1\nroles: [{ name: A, permissions: [ban_members, speak] }]");
    expect(render(await planAgainst(small, fake, gid), small)).toContain(
      "permissions: +ban_members +speak -kick_members",
    );
  });

  it("lists blocked changes and warnings", () => {
    const desired = state("version: 1");
    const plan: Plan = {
      changes: [],
      blocked: [{ key: "role:mod", message: 'role "Mod" is above the bot' }],
      warnings: [
        { kind: "note", message: "server icon is not compared yet; plan leaves it out" },
        { kind: "typeMismatch", name: "lounge", parent: "Hang", live: "voice", desired: "text" },
      ],
    };
    expect(render(plan, desired)).toBe(
      [
        "Blocked (the bot cannot make these changes)",
        '  ✗ role "Mod" is above the bot',
        "",
        "Warnings",
        "  ! server icon is not compared yet; plan leaves it out",
        '  ! "lounge" in Hang is a voice channel on the server but text in your config; Discord cannot change that in place, so a new channel is planned and the old one is left alone',
        "",
        "No changes can be made. 1 blocked.",
      ].join("\n"),
    );
  });

  it("uses color when enabled", () => {
    const desired = state("version: 1");
    const plan: Plan = {
      changes: [
        {
          kind: "createRole",
          phase: 1,
          key: "role:a",
          role: { key: "role:a", name: "A", position: 1 },
        },
      ],
      warnings: [],
      blocked: [],
    };
    const lines = new PlanRenderer({ desired, source: "x", colors: createColors(true) }).render(
      plan,
    );
    expect(lines.join("\n")).toContain("\u001b[32m  + A\u001b[39m");
  });
});

describe("plan summary line", () => {
  const field = { field: "name", before: "a", after: "b" };
  const create: Change = {
    kind: "createRole",
    phase: 1,
    key: "role:a",
    role: { key: "role:a", name: "A", position: 1 },
  };
  const update = (n: number): Change => ({
    kind: "updateRole",
    phase: 1,
    key: "role:b",
    id: "1",
    name: "B",
    fields: Array.from({ length: n }, () => field),
  });
  const reorderRoles: Change = { kind: "reorderRoles", phase: 2, order: [], before: [] };
  const reorderCategories: Change = {
    kind: "reorderChannels",
    phase: 5,
    scope: { type: "categories" },
    order: [],
    before: [],
  };
  const reorderChannels: Change = {
    kind: "reorderChannels",
    phase: 5,
    scope: { type: "channels", parent: null },
    order: [],
    before: [],
  };
  const guild: Change = { kind: "updateGuild", phase: 6, fields: [field, field, field] };
  const del: Change = { kind: "deleteRole", phase: 7, key: "role:c", id: "2", name: "C" };

  it("leaves out fields when nothing is updated, and reorders when there are none", () => {
    expect(summarizeChanges([create])).toBe("1 to create, 0 to update, 0 to delete");
  });

  it("says 1 field and 1 reorder in the singular", () => {
    expect(summarizeChanges([update(1), reorderRoles])).toBe(
      "0 to create, 1 to update (1 field), 1 reorder, 0 to delete",
    );
  });

  it("adds up fields across updates and counts every reorder", () => {
    expect(
      summarizeChanges([
        create,
        update(2),
        guild,
        reorderRoles,
        reorderCategories,
        reorderChannels,
        del,
      ]),
    ).toBe("1 to create, 2 to update (5 fields), 3 reorders, 1 to delete");
  });

  it("is the last line of a rendered plan", () => {
    const plan: Plan = { changes: [update(1), reorderRoles], warnings: [], blocked: [] };
    expect(render(plan, state("version: 1")).split("\n").at(-1)).toBe(
      "Plan: 0 to create, 1 to update (1 field), 1 reorder, 0 to delete.",
    );
  });
});
