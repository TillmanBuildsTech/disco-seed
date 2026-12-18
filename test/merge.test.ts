import path from "node:path";
import { describe, expect, it } from "vitest";
import { brief, errorsOf, FIXTURES, loader, writeFiles } from "./helpers.ts";

const BASE = `
  version: 1
  server:
    name: Base Server
    verification_level: low
    afk_timeout: 300
  roles:
    - name: Admin
      color: "#ff0000"
      hoist: true
      permissions: [administrator]
    - name: Member
      permissions: [send_messages]
    - name: Guest
  categories:
    - name: Info
      overwrites:
        "@everyone": { deny: [send_messages] }
      channels:
        - name: welcome
          topic: Hello
        - name: rules
    - name: Chat
      channels:
        - name: general
        - name: memes
  channels:
    - name: loose
`;

function loadWithBase(overlay: string) {
  const dir = writeFiles({ "base.yaml": BASE, "config.yaml": overlay });
  return loader.load(path.join(dir, "config.yaml"));
}

describe("extends merge", () => {
  it("shallow-merges server settings, overlay wins", () => {
    const { config } = loadWithBase(`
      version: 1
      extends: base.yaml
      server:
        name: My Server
    `);
    expect(config.server).toEqual({
      name: "My Server",
      verification_level: "low",
      afk_timeout: 300,
    });
    expect(config).not.toHaveProperty("extends");
  });

  it("deep-merges items matched by name (case-insensitive), keeping base order", () => {
    const { config } = loadWithBase(`
      version: 1
      extends: base.yaml
      roles:
        - name: member
          color: "#00ff00"
        - name: Admin
          hoist: false
    `);
    expect(config.roles.map((r) => r.name)).toEqual(["Admin", "member", "Guest"]);
    expect(config.roles[0]).toEqual({
      name: "Admin",
      color: "#ff0000",
      hoist: false,
      permissions: ["administrator"],
    });
    expect(config.roles[1]).toEqual({
      name: "member",
      color: "#00ff00",
      permissions: ["send_messages"],
    });
  });

  it("replaces lists that are not merged by name (permissions)", () => {
    const { config } = loadWithBase(`
      version: 1
      extends: base.yaml
      roles:
        - name: Member
          permissions: [view_channel]
    `);
    expect(config.roles[1]?.permissions).toEqual(["view_channel"]);
  });

  it("appends new items in overlay order", () => {
    const { config } = loadWithBase(`
      version: 1
      extends: base.yaml
      roles:
        - name: VIP
        - name: Bot
      categories:
        - name: Music
          channels:
            - name: requests
        - name: Chat
          channels:
            - name: clips
            - name: general
              slowmode: 10
    `);
    expect(config.roles.map((r) => r.name)).toEqual(["Admin", "Member", "Guest", "VIP", "Bot"]);
    expect(config.categories.map((c) => c.name)).toEqual(["Info", "Chat", "Music"]);
    expect(config.categories[1]?.channels.map((c) => [c.name, c.slowmode])).toEqual([
      ["general", 10],
      ["memes", undefined],
      ["clips", undefined],
    ]);
  });

  it("deep-merges overwrites by target", () => {
    const { config } = loadWithBase(`
      version: 1
      extends: base.yaml
      categories:
        - name: Info
          overwrites:
            "@everyone": { allow: [add_reactions] }
            Admin: { allow: [send_messages] }
    `);
    expect(config.categories[0]?.overwrites).toEqual({
      "@everyone": { deny: ["send_messages"], allow: ["add_reactions"] },
      Admin: { allow: ["send_messages"] },
    });
  });

  it("removes items marked remove: true at every level", () => {
    const { config } = loadWithBase(`
      version: 1
      extends: base.yaml
      roles:
        - name: guest
          remove: true
      categories:
        - name: Info
          channels:
            - name: rules
              remove: true
        - name: Chat
          remove: true
      channels:
        - name: loose
          remove: true
    `);
    expect(config.roles.map((r) => r.name)).toEqual(["Admin", "Member"]);
    expect(config.categories.map((c) => c.name)).toEqual(["Info"]);
    expect(config.categories[0]?.channels.map((c) => c.name)).toEqual(["welcome"]);
    expect(config.channels).toEqual([]);
  });

  it("errors when remove: true matches nothing", () => {
    const dir = writeFiles({
      "base.yaml": BASE,
      "config.yaml": "version: 1\nextends: base.yaml\nroles:\n  - name: Nobody\n    remove: true\n",
    });
    expect(errorsOf(() => loader.load(path.join(dir, "config.yaml"))).map(brief)).toEqual([
      'config.yaml:5:5 role "Nobody" has remove: true, but no role with that name exists in the extended config',
    ]);
  });

  it("renames a base item with was:", () => {
    const { config } = loadWithBase(`
      version: 1
      extends: base.yaml
      categories:
        - name: Chat
          channels:
            - name: chit-chat
              was: general
    `);
    expect(config.categories[1]?.channels.map((c) => c.name)).toEqual(["chit-chat", "memes"]);
  });

  it("follows chains of extends", () => {
    const dir = writeFiles({
      "c.yaml": "version: 1\nroles:\n  - name: C\n",
      "b.yaml": "version: 1\nextends: c.yaml\nroles:\n  - name: B\n",
      "a.yaml": "version: 1\nextends: b.yaml\nroles:\n  - name: A\n  - name: c\n    hoist: true\n",
    });
    const { config, files } = loader.load(path.join(dir, "a.yaml"));
    expect(config.roles).toEqual([{ name: "c", hoist: true }, { name: "B" }, { name: "A" }]);
    expect(files.map((f) => path.basename(f))).toEqual(["a.yaml", "b.yaml", "c.yaml"]);
  });

  it("detects extends cycles", () => {
    const issues = errorsOf(() => loader.load(path.join(FIXTURES, "chain", "a.yaml")));
    expect(issues.map(brief)).toEqual([
      "c.yaml:2:10 extends cycle: a.yaml -> b.yaml -> c.yaml -> a.yaml",
    ]);
  });

  it("detects a file extending itself", () => {
    const dir = writeFiles({ "self.yaml": "version: 1\nextends: self.yaml\n" });
    expect(errorsOf(() => loader.load(path.join(dir, "self.yaml"))).map(brief)).toEqual([
      "self.yaml:2:10 extends cycle: self.yaml -> self.yaml",
    ]);
  });

  it("points errors inside an extended pack at the pack file", () => {
    const dir = writeFiles({
      "pack.yaml": "version: 1\nroles:\n  - name: Admin\n    hoist: maybe\n",
      "config.yaml": "version: 1\nextends: pack.yaml\nroles:\n  - name: Extra\n    colr: red\n",
    });
    expect(errorsOf(() => loader.load(path.join(dir, "config.yaml"))).map(brief)).toEqual([
      'config.yaml:5:5 roles[1]: unknown key "colr" (did you mean "color"?)',
      "pack.yaml:4:12 roles[0].hoist: Invalid input: expected boolean, received string",
    ]);
  });

  it("points overridden values at the overlay and untouched values at the base", () => {
    const loaded = loadWithBase(`
      version: 1
      extends: base.yaml
      server:
        name: Mine
    `);
    expect(path.basename(loaded.locate(["server", "name"]).file)).toBe("config.yaml");
    expect(path.basename(loaded.locate(["server", "afk_timeout"]).file)).toBe("base.yaml");
    expect(loaded.locate(["server", "afk_timeout"]).line).toBe(5);
  });
});
