import path from "node:path";
import { describe, expect, it } from "vitest";
import { brief, errorsOf, loader, loadYaml, writeFiles } from "./helpers.ts";

describe("ConfigLoader: schema errors with positions", () => {
  it("reports unknown keys at the key, with a suggestion", () => {
    const issues = errorsOf(() =>
      loadYaml(`
        version: 1
        server:
          name: Test Server
          verfication_level: low
        roles:
          - name: Admin
            colour: "#ffffff"
      `),
    );
    expect(issues.map(brief)).toEqual([
      'config.yaml:4:3 server: unknown key "verfication_level" (did you mean "verification_level"?)',
      'config.yaml:7:5 roles[0]: unknown key "colour" (did you mean "color"?)',
    ]);
  });

  it("collects every error in one pass, at the offending value", () => {
    const issues = errorsOf(() =>
      loadYaml(`
        version: 1
        server:
          verification_level: extreme
          afk_timeout: 42
        categories:
          - name: Chat
            channels:
              - name: general
                slowmode: 999999
              - type: text
      `),
    );
    expect(issues.map((i) => `${i.line}:${i.col}`)).toEqual(["3:23", "4:16", "9:19", "10:9"]);
    expect(issues[0]?.message).toContain("server.verification_level");
    expect(issues[1]?.message).toContain("afk_timeout must be one of 60, 300, 900, 1800, 3600");
    expect(issues[2]?.message).toContain("categories[0].channels[0].slowmode");
    expect(issues[3]?.message).toBe('categories[0].channels[1]: missing required key "name"');
  });

  it("reports YAML syntax errors with their position", () => {
    const issues = errorsOf(() => loadYaml(`version: 1\nroles:\n  - name: "unterminated\n`));
    expect(issues).toHaveLength(1);
    expect(issues[0]?.message).toMatch(/^YAML: /);
    expect(issues[0]?.line).toBeGreaterThanOrEqual(3);
  });

  it("reports duplicate YAML keys", () => {
    const issues = errorsOf(() => loadYaml(`version: 1\nserver:\n  name: A1\n  name: B2\n`));
    expect(issues[0]?.line).toBe(4);
    expect(issues[0]?.message).toMatch(/unique/i);
  });

  it("requires version: 1 and a mapping at the top level", () => {
    expect(errorsOf(() => loadYaml("roles: []\n")).map(brief)).toEqual([
      'config.yaml:1:1 missing "version: 1"',
    ]);
    expect(errorsOf(() => loadYaml("version: 2\n")).map(brief)).toEqual([
      "config.yaml:1:10 unsupported version 2; this Disco Seed understands version 1",
    ]);
    expect(errorsOf(() => loadYaml("- just\n- a list\n")).map(brief)).toEqual([
      "config.yaml:1:1 config must be a YAML mapping (key: value pairs)",
    ]);
  });

  it("reports a missing file", () => {
    const issues = errorsOf(() => loader.load("/nonexistent/disco-seed.yaml"));
    expect(issues[0]?.message).toContain("file not found");
  });

  it("applies schema defaults", () => {
    const loaded = loadYaml("version: 1\n");
    expect(loaded.config).toEqual({
      version: 1,
      server: {},
      roles: [],
      categories: [],
      channels: [],
      options: { warn_unmanaged: true },
    });
  });

  it("keeps a path -> position map", () => {
    const loaded = loadYaml(`
      version: 1
      roles:
        - name: Admin
          permissions: [administrator]
    `);
    const paths = loaded.sources.paths(loaded.raw);
    expect(paths.get("roles[0].name")).toMatchObject({ line: 3, col: 11 });
    expect(paths.get("roles[0].permissions[0]")).toMatchObject({ line: 4, col: 19 });
    expect(loaded.locate(["roles", 0, "permissions"])).toMatchObject({ line: 4, col: 18 });
  });
});

describe("ConfigLoader: extends resolution", () => {
  it("resolves relative to the config file first", () => {
    const dir = writeFiles({
      "packs/base.yaml": "version: 1\nserver:\n  name: Base Name\n",
      "config.yaml": "version: 1\nextends: packs/base.yaml\n",
    });
    const loaded = loader.load(path.join(dir, "config.yaml"));
    expect(loaded.config.server.name).toBe("Base Name");
    expect(loaded.files.map((f) => path.relative(dir, f))).toEqual([
      "config.yaml",
      path.join("packs", "base.yaml"),
    ]);
  });

  it("falls back to bundled starters/<name>.yaml", () => {
    const loaded = loadYaml("version: 1\nextends: starters/gaming.yaml\n");
    expect(loaded.files[1]).toBe(path.join(loader.packageRoot, "starters", "gaming.yaml"));
  });

  it("reports an unknown extends target with a suggestion", () => {
    const issues = errorsOf(() => loadYaml("version: 1\nextends: starters/gamng.yaml\n"));
    expect(issues.map(brief)).toEqual([
      'config.yaml:2:10 cannot find extended config "starters/gamng.yaml" (looked next to this file and in the bundled starters) (did you mean "starters/gaming.yaml"?)',
    ]);
  });
});

describe("ConfigLoader: friendly messages", () => {
  it.each([["red"], ["#12345"], [16777216], [true]])("explains bad color %s", (color) => {
    const issues = errorsOf(() =>
      loadYaml(`version: 1\nroles:\n  - name: A\n    color: ${JSON.stringify(color)}\n`),
    );
    expect(issues.map(brief)).toEqual([
      'config.yaml:4:12 roles[0].color: color must look like "#rrggbb" (or be an integer 0-16777215)',
    ]);
  });

  it("explains a bad permission list", () => {
    const issues = errorsOf(() =>
      loadYaml("version: 1\nroles:\n  - name: A\n    permissions: { view_channel: true }\n"),
    );
    expect(issues[0]?.message).toBe(
      'roles[0].permissions: expected a permission name, "preset:<name>", or a list of them',
    );
  });
});
