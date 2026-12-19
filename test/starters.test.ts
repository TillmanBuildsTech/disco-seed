import fs from "node:fs";
import path from "node:path";
import { PermissionFlagsBits as P } from "discord-api-types/v10";
import { describe, expect, it } from "vitest";
import { compileConfig } from "../src/cli/commands/validate.ts";
import { PresetRegistry } from "../src/config/presets.ts";
import { buildJsonSchema } from "../src/config/schema.ts";
import { permissionCodec } from "../src/model/permissions.ts";
import type { OverwriteSpec, RoleSpec } from "../src/model/state.ts";
import { errorsOf, FIXTURES, loader, presets, ROOT, writeFiles } from "./helpers.ts";

const compile = (file: string) => compileConfig(file, { loader, presets });

describe("starters/gaming.yaml", () => {
  const { state, warnings } = compile(path.join(ROOT, "starters", "gaming.yaml"));

  it("validates cleanly", () => {
    expect(warnings).toEqual([]);
    expect(state.roles.map((r) => r.name)).toEqual(["Admin", "Mod", "Regular", "LFG", "Muted"]);
    expect(state.categories.map((c) => c.name)).toEqual([
      "Info",
      "Chat",
      "LFG",
      "Games",
      "Voice",
      "Staff",
    ]);
    expect(state.channels).toHaveLength(17);
  });

  it("gives @everyone the member level, keeps Info read-only and Staff private", () => {
    const everyoneOverwrite = (cat: string) =>
      state.categories
        .find((c) => c.name === cat)
        ?.overwrites.find((o) => o.target.type === "role" && o.target.key === "role:@everyone");
    expect(state.everyone?.permissions).toBe(presets.get("member")?.bits);
    expect((state.everyone?.permissions ?? 0n) & P.ViewChannel).toBe(P.ViewChannel);
    expect((everyoneOverwrite("Info")?.deny ?? 0n) & P.ViewChannel).toBe(0n);
    expect((everyoneOverwrite("Info")?.deny ?? 0n) & P.SendMessages).toBe(P.SendMessages);
    for (const cat of ["Chat", "LFG", "Games", "Voice"]) {
      expect(everyoneOverwrite(cat)).toBeUndefined();
    }
    expect((everyoneOverwrite("Staff")?.deny ?? 0n) & P.ViewChannel).toBe(P.ViewChannel);
  });

  it("works for new joiners, regulars, muted members and mods", () => {
    const roles = new Map(state.roles.map((r) => [r.name, r]));
    const everyone = state.everyone?.permissions ?? 0n;
    const can = (who: string[], channel: string, bit: bigint) => {
      const ch = state.channels.find((c) => c.name === channel);
      if (!ch) throw new Error(channel);
      return (effective(everyone, who, roles, ch.overwrites) & bit) === bit;
    };
    const muted = presets.get("muted")?.bits ?? 0n;
    for (const channel of ["general", "looking-for-group", "minecraft"]) {
      expect(can([], channel, P.SendMessages)).toBe(true);
      expect(can(["Regular"], channel, P.AddReactions)).toBe(true);
      for (const who of [["Muted"], ["Muted", "Regular"], ["Muted", "LFG"]]) {
        expect(can(who, channel, P.ViewChannel)).toBe(true);
        for (const name of ["send_messages", "add_reactions", "create_public_threads"]) {
          const bit = permissionCodec.lookup(name) ?? 0n;
          expect(muted & bit).toBe(bit);
          expect(can(who, channel, bit)).toBe(false);
        }
      }
    }
    expect(can([], "Lobby", P.Speak)).toBe(true);
    expect(can(["Muted", "Regular"], "Lobby", P.Speak)).toBe(false);
    expect(can(["Muted"], "Lobby", P.Connect)).toBe(true);
    expect(can([], "welcome", P.ViewChannel)).toBe(true);
    expect(can([], "welcome", P.SendMessages)).toBe(false);
    expect(can(["Mod"], "welcome", P.SendMessages)).toBe(true);
    expect(can(["Regular"], "mod-chat", P.ViewChannel)).toBe(false);
    expect(can(["Mod"], "mod-chat", P.ViewChannel)).toBe(true);
    expect(can(["Mod"], "mod-log", P.SendMessages)).toBe(false);
    expect(can(["Admin"], "mod-log", P.SendMessages)).toBe(true);
  });

  it("wires up the server channels", () => {
    expect(state.guild.systemChannel).toBe("chan:info/welcome");
    expect(state.guild.afkChannel).toBe("chan:voice/afk");
    const squads = state.channels.filter((c) => c.name.startsWith("Squad"));
    expect(squads.map((c) => c.userLimit)).toEqual([5, 5]);
    expect(state.channels.find((c) => c.name === "mod-log")?.synced).toBe(false);
    // A " #" inside an unquoted YAML value starts a comment; the topic must survive it.
    expect(state.channels.find((c) => c.name === "welcome")?.topic).toBe(
      "Say hi! Read #rules, then jump into Chat or Voice.",
    );
  });
});

describe("a personal config extending the gaming pack", () => {
  it("validates and applies the tweaks", () => {
    const { state, files } = compile(path.join(FIXTURES, "personal.yaml"));
    expect(path.relative(ROOT, files[1] ?? "")).toBe(path.join("starters", "gaming.yaml"));
    expect(state.guild.name).toBe("The Hangout");
    expect(state.roles.map((r) => r.name)).toEqual(["Admin", "Mod", "Regular", "Muted", "VIP"]);
    expect(state.categories.map((c) => c.name)).toEqual([
      "Info",
      "Chat",
      "Games",
      "Voice",
      "Staff",
      "Music",
    ]);
    expect(state.channels.filter((c) => c.parent === "cat:games").map((c) => c.name)).toEqual([
      "minecraft",
      "valorant",
      "rocket-league",
    ]);
    expect(state.channels.find((c) => c.name === "Jam Room")?.bitrate).toBe(96000);
  });

  it("reports pack-relative positions when the overlay breaks a pack reference", () => {
    const dir = writeFiles({
      "mine.yaml": `
        version: 1
        extends: starters/gaming.yaml
        roles:
          - name: Mod
            remove: true
      `,
    });
    const issues = errorsOf(() => compile(path.join(dir, "mine.yaml")));
    expect(issues.length).toBeGreaterThan(0);
    for (const issue of issues) {
      expect(path.relative(ROOT, issue.file)).toBe(path.join("starters", "gaming.yaml"));
      expect(issue.message).toMatch(/unknown overwrite target "Mod"/);
    }
  });
});

describe("starters/presets.yaml", () => {
  it("defines member, mod and muted", () => {
    expect(presets.names.sort()).toEqual(["member", "mod", "muted"]);
    const memberBits = presets.get("member")?.bits ?? 0n;
    expect(memberBits & P.SendMessages).toBe(P.SendMessages);
    expect(memberBits & P.Administrator).toBe(0n);
    expect((presets.get("mod")?.bits ?? 0n) & memberBits).toBe(memberBits);
  });

  it("reports unknown names and cycles in a presets file", () => {
    const dir = writeFiles({
      "presets.yaml": `
        version: 1
        presets:
          a:
            permissions: [preset:b, veiw_channel]
          b:
            permissions: [preset:a]
      `,
    });
    const issues = errorsOf(() => PresetRegistry.fromFile(path.join(dir, "presets.yaml")));
    expect(issues.map((i) => i.message)).toEqual([
      "preset cycle: a -> b -> a",
      'unknown permission "veiw_channel" (did you mean "view_channel"?)',
    ]);
  });
});

describe("schema/disco-seed.schema.json", () => {
  it("is up to date (run `disco-seed schema` to regenerate)", () => {
    const committed = JSON.parse(
      fs.readFileSync(path.join(ROOT, "schema", "disco-seed.schema.json"), "utf8"),
    );
    expect(committed).toEqual(buildJsonSchema());
  });
});

/** Discord's permission algorithm for a member with `roleNames` in a channel. */
function effective(
  everyone: bigint,
  roleNames: string[],
  roles: Map<string, RoleSpec>,
  overwrites: readonly OverwriteSpec[],
): bigint {
  const keys = new Set(roleNames.map((n) => roles.get(n)?.key));
  let base = everyone;
  for (const name of roleNames) base |= roles.get(name)?.permissions ?? 0n;
  if (base & P.Administrator) return permissionCodec.all;
  const ofRole = (key: string | undefined) =>
    overwrites.find((o) => o.target.type === "role" && o.target.key === key);
  const ev = ofRole("role:@everyone");
  if (ev) base = (base & ~ev.deny) | ev.allow;
  let allow = 0n;
  let deny = 0n;
  for (const o of overwrites) {
    if (o.target.type !== "role" || !keys.has(o.target.key)) continue;
    allow |= o.allow;
    deny |= o.deny;
  }
  return (base & ~deny) | allow;
}
