import { createColors } from "picocolors";
import { describe, expect, it } from "vitest";
import { PlanRenderer } from "../src/plan/render.ts";
import type { Plan } from "../src/plan/types.ts";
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
      "Plan: 28 to create, 3 to update, 0 to delete. 4 unmanaged items.",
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
        "Not in your config (left alone — review by hand; `disco-seed prune` comes later)",
        "  ! category Text Channels",
        "  ! category Voice Channels",
        "  ! channel #general in Text Channels",
        "  ! channel General (voice) in Voice Channels",
        "",
        "Plan: 0 to create, 3 to update, 0 to delete. 4 unmanaged items.",
      ].join("\n"),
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
