import fs from "node:fs";
import path from "node:path";
import { PermissionFlagsBits as P } from "discord-api-types/v10";
import { describe, expect, it } from "vitest";
import { compileConfig } from "../src/cli/commands/validate.ts";
import { PresetRegistry } from "../src/config/presets.ts";
import { buildJsonSchema } from "../src/config/schema.ts";
import { errorsOf, FIXTURES, loader, presets, ROOT, writeFiles } from "./helpers.ts";

const compile = (file: string) => compileConfig(file, { loader, presets });

describe("starters/gaming.yaml", () => {
  const { state, warnings } = compile(path.join(ROOT, "starters", "gaming.yaml"));

  it("validates cleanly", () => {
    expect(warnings).toEqual([]);
    expect(state.roles.map((r) => r.name)).toEqual(["Admin", "Mod", "Member", "LFG", "Muted"]);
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

  it("lets @everyone read Info but hides the member categories", () => {
    const everyoneOverwrite = (cat: string) =>
      state.categories
        .find((c) => c.name === cat)
        ?.overwrites.find((o) => o.target.type === "role" && o.target.key === "role:@everyone");
    expect((everyoneOverwrite("Info")?.deny ?? 0n) & P.ViewChannel).toBe(0n);
    expect((everyoneOverwrite("Info")?.deny ?? 0n) & P.SendMessages).toBe(P.SendMessages);
    for (const cat of ["Chat", "LFG", "Games", "Voice", "Staff"]) {
      expect((everyoneOverwrite(cat)?.deny ?? 0n) & P.ViewChannel).toBe(P.ViewChannel);
    }
  });

  it("wires up the server channels", () => {
    expect(state.guild.systemChannel).toBe("chan:info/welcome");
    expect(state.guild.afkChannel).toBe("chan:voice/afk");
    const squads = state.channels.filter((c) => c.name.startsWith("Squad"));
    expect(squads.map((c) => c.userLimit)).toEqual([5, 5]);
    expect(state.channels.find((c) => c.name === "mod-log")?.synced).toBe(false);
  });
});

describe("a personal config extending the gaming pack", () => {
  it("validates and applies the tweaks", () => {
    const { state, files } = compile(path.join(FIXTURES, "personal.yaml"));
    expect(path.relative(ROOT, files[1] ?? "")).toBe(path.join("starters", "gaming.yaml"));
    expect(state.guild.name).toBe("The Hangout");
    expect(state.roles.map((r) => r.name)).toEqual(["Admin", "Mod", "Member", "Muted", "VIP"]);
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
