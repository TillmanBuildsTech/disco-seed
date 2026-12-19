import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { runValidate } from "../src/cli/commands/validate.ts";
import { createApp, runSchema } from "../src/cli/index.ts";
import { ExitCode } from "../src/cli/io.ts";
import { loader, memoryIO, presets, ROOT, writeFiles } from "./helpers.ts";

const deps = { loader, presets };

describe("disco-seed validate", () => {
  it("prints a summary and exits 0 for a valid config", () => {
    const io = memoryIO();
    expect(runValidate("starters/gaming.yaml", io, deps)).toBe(ExitCode.Ok);
    expect(io.out).toEqual(["✓ starters/gaming.yaml is valid: 6 roles, 6 categories, 17 channels"]);
    expect(io.err).toEqual([]);
  });

  it("prints every error as file:line:col and exits 2", () => {
    const dir = writeFiles({
      "bad.yaml": `
        version: 1
        server:
          system_channel: nowhere
        roles:
          - name: Admin
            permissions: [adminstrator]
      `,
    });
    const io = memoryIO(dir);
    expect(runValidate(path.join(dir, "bad.yaml"), io, deps)).toBe(ExitCode.InvalidConfig);
    expect(io.out).toEqual([]);
    expect(io.err).toEqual([
      'bad.yaml:3:19 system_channel "nowhere" does not match any channel',
      'bad.yaml:6:19 unknown permission "adminstrator" (did you mean "administrator"?)',
      `✗ ${path.join(dir, "bad.yaml")} has 2 errors`,
    ]);
  });

  it("prints warnings but still succeeds", () => {
    const dir = writeFiles({
      "ok.yaml": `
        version: 1
        channels:
          - name: news
            type: announcement
      `,
    });
    const io = memoryIO(dir);
    expect(runValidate("ok.yaml", io, deps)).toBe(ExitCode.Ok);
    expect(io.err).toEqual([
      "ok.yaml:4:5 warning: announcement channels need the server's Community feature enabled",
    ]);
    expect(io.out).toEqual(["✓ ok.yaml is valid: 0 roles, 0 categories, 1 channel"]);
  });

  it("exits 2 for a missing file", () => {
    const io = memoryIO();
    expect(runValidate("does-not-exist.yaml", io, deps)).toBe(ExitCode.InvalidConfig);
    expect(io.err[0]).toContain("file not found");
  });
});

describe("disco-seed schema", () => {
  it("writes the JSON schema", () => {
    const dir = writeFiles({});
    const io = memoryIO(dir);
    expect(runSchema("out/schema.json", io)).toBe(ExitCode.Ok);
    const schema = JSON.parse(fs.readFileSync(path.join(dir, "out", "schema.json"), "utf8"));
    expect(schema.title).toBe("Disco Seed config");
    expect(schema.properties.roles.type).toBe("array");
    expect(io.out).toEqual(["✓ wrote out/schema.json"]);
  });
});

describe("createApp", () => {
  it("registers every command", () => {
    const app = createApp(memoryIO());
    expect(app.name()).toBe("disco-seed");
    expect(app.commands.map((c) => c.name())).toEqual([
      "validate",
      "schema",
      "plan",
      "apply",
      "prune",
      "export",
      "invite",
    ]);
  });

  it("runs validate through commander and sets the exit code", async () => {
    const io = memoryIO(ROOT);
    const previous = process.exitCode;
    try {
      await createApp(io).parseAsync(["node", "disco-seed", "validate", "starters/gaming.yaml"]);
      expect(process.exitCode).toBe(ExitCode.Ok);
      expect(io.out[0]).toMatch(/is valid/);
    } finally {
      process.exitCode = previous;
    }
  });
});
