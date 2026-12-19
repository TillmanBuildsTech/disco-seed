import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { inviteUrl, runInvite } from "../src/cli/commands/invite.ts";
import { nextStep, type PlanDeps, runPlan } from "../src/cli/commands/plan.ts";
import { loadDotEnv, readGuildId, readToken } from "../src/cli/env.ts";
import { createApp } from "../src/cli/index.ts";
import { ExitCode } from "../src/cli/io.ts";
import { ReachError } from "../src/discord/errors.ts";
import { APP_ID, FakeDiscord } from "./fake-discord.ts";
import { loader, memoryIO, presets, ROOT, writeFiles } from "./helpers.ts";
import { gaming, matchingServer } from "./plan-helpers.ts";

const TOKEN = "fake-token-value";

function deps(
  fake: FakeDiscord,
  env: NodeJS.ProcessEnv = { DISCORD_BOT_TOKEN: TOKEN },
): PlanDeps & { tokens: string[] } {
  const tokens: string[] = [];
  return {
    loader,
    presets,
    env,
    tokens,
    connect: (token) => {
      tokens.push(token);
      return fake;
    },
  };
}

describe("disco-seed plan", () => {
  it("plans against the only server the bot is in", async () => {
    const fake = new FakeDiscord();
    const gid = fake.freshServer("Squad");
    const io = memoryIO();
    const d = deps(fake);
    expect(await runPlan("starters/gaming.yaml", {}, io, d)).toBe(ExitCode.Ok);
    expect(d.tokens).toEqual([TOKEN]);
    expect(io.err).toEqual([`Using "Squad" (${gid}), the only server the bot is in.`]);
    expect(io.out[0]).toBe(`Planning starters/gaming.yaml against "Squad" (${gid})`);
    expect(io.out.slice(-3)).toEqual([
      "",
      "Looks good? Apply it with:",
      `  disco-seed apply starters/gaming.yaml --server ${gid}`,
    ]);
    expect(io.out.at(-4)).toBe(
      "Plan: 28 to create, 2 to update (6 fields), 1 reorder, 0 to delete. 4 unmanaged items.",
    );
    expect(fake.writes).toEqual([]);
  });

  it("explains how to invite the bot when it is in no server", async () => {
    const io = memoryIO();
    expect(await runPlan("starters/gaming.yaml", {}, io, deps(new FakeDiscord()))).toBe(
      ExitCode.Unreachable,
    );
    expect(io.err[0]).toBe("✗ the bot is not in any server yet");
    expect(io.err[1]).toMatch(/disco-seed invite/);
  });

  it("lists the servers when the bot is in several", async () => {
    const fake = new FakeDiscord();
    const a = fake.freshServer("Alpha");
    const b = fake.freshServer("Beta");
    const io = memoryIO();
    expect(await runPlan("starters/gaming.yaml", {}, io, deps(fake))).toBe(ExitCode.Unreachable);
    expect(io.err).toEqual([
      "✗ the bot is in 2 servers; choose one with --server <id> or DISCORD_GUILD_ID",
      `  ${a}  Alpha`,
      `  ${b}  Beta`,
    ]);
  });

  it("uses --server, then DISCORD_GUILD_ID", async () => {
    const fake = new FakeDiscord();
    fake.freshServer("Alpha");
    const b = fake.freshServer("Beta");
    let io = memoryIO();
    expect(await runPlan("starters/gaming.yaml", { server: b }, io, deps(fake))).toBe(ExitCode.Ok);
    expect(io.out[0]).toContain('"Beta"');
    io = memoryIO();
    const env = { DISCORD_BOT_TOKEN: TOKEN, DISCORD_GUILD_ID: b };
    expect(await runPlan("starters/gaming.yaml", {}, io, deps(fake, env))).toBe(ExitCode.Ok);
    expect(io.out[0]).toContain('"Beta"');
  });

  it("reports a server the bot is not in", async () => {
    const fake = new FakeDiscord();
    fake.freshServer();
    const io = memoryIO();
    expect(await runPlan("starters/gaming.yaml", { server: "42" }, io, deps(fake))).toBe(
      ExitCode.Unreachable,
    );
    expect(io.err[0]).toBe("✗ the bot is not in server 42 or lacks access to it");
  });

  it("exits 3 with setup help when the token is missing", async () => {
    const io = memoryIO();
    const d = deps(new FakeDiscord(), {});
    expect(await runPlan("starters/gaming.yaml", {}, io, d)).toBe(ExitCode.Unreachable);
    expect(d.tokens).toEqual([]);
    expect(io.err[0]).toBe("✗ DISCORD_BOT_TOKEN is not set");
    expect(io.err.join("\n")).toMatch(/Create your bot/);
  });

  it("exits 3 when the token is rejected, without printing it", async () => {
    const fake = new FakeDiscord();
    fake.freshServer();
    fake.tokenValid = false;
    const io = memoryIO();
    expect(await runPlan("starters/gaming.yaml", {}, io, deps(fake))).toBe(ExitCode.Unreachable);
    expect([...io.out, ...io.err].join("\n")).not.toContain(TOKEN);
  });

  it("checks the config before touching Discord", async () => {
    const dir = writeFiles({
      "bad.yaml": "version: 1\nroles: [{ name: A, permissions: [nope] }]\n",
    });
    const io = memoryIO(dir);
    const d = deps(new FakeDiscord());
    expect(await runPlan("bad.yaml", {}, io, d)).toBe(ExitCode.InvalidConfig);
    expect(d.tokens).toEqual([]);
  });

  it("suggests prune when only unmanaged items are left", async () => {
    const { fake, gid } = await matchingServer(gaming());
    const io = memoryIO();
    expect(await runPlan("starters/gaming.yaml", {}, io, deps(fake))).toBe(ExitCode.Ok);
    expect(io.out.slice(-3)).toEqual([
      "",
      "To remove the items not in your config:",
      `  disco-seed prune starters/gaming.yaml --server ${gid}`,
    ]);
  });

  it("suggests nothing when the server matches, and quotes paths with spaces", () => {
    const empty = { changes: [], warnings: [], blocked: [] };
    expect(nextStep(empty, "servers/x.yaml", "1")).toEqual([]);
    const changed = { ...empty, changes: [{} as never] };
    expect(nextStep(changed, "my servers/x.yaml", "1").at(-1)).toBe(
      '  disco-seed apply "my servers/x.yaml" --server 1',
    );
  });

  it("supports --detailed-exitcode", async () => {
    const desired = gaming();
    const { fake } = await matchingServer(desired);
    expect(
      await runPlan("starters/gaming.yaml", { detailedExitcode: true }, memoryIO(), deps(fake)),
    ).toBe(ExitCode.Ok);
    const fresh = new FakeDiscord();
    fresh.freshServer();
    expect(
      await runPlan("starters/gaming.yaml", { detailedExitcode: true }, memoryIO(), deps(fresh)),
    ).toBe(ExitCode.Changes);
  });

  it("runs through commander", async () => {
    const fake = new FakeDiscord();
    const gid = fake.freshServer();
    const io = memoryIO(ROOT);
    const previous = process.exitCode;
    try {
      await createApp(io, deps(fake)).parseAsync([
        "node",
        "disco-seed",
        "plan",
        "starters/gaming.yaml",
        "--server",
        gid,
      ]);
      expect(process.exitCode).toBe(ExitCode.Ok);
      expect(io.out.some((l) => l.startsWith("Plan: "))).toBe(true);
    } finally {
      process.exitCode = previous;
    }
  });
});

describe("disco-seed invite", () => {
  it("prints the invite link for the bot's application", async () => {
    const io = memoryIO();
    expect(await runInvite(io, deps(new FakeDiscord()))).toBe(ExitCode.Ok);
    expect(io.out).toContain(
      `  https://discord.com/oauth2/authorize?client_id=${APP_ID}&scope=bot&permissions=8`,
    );
    expect(io.out.join("\n")).toMatch(/Administrator/);
    expect(inviteUrl("1")).toBe(
      "https://discord.com/oauth2/authorize?client_id=1&scope=bot&permissions=8",
    );
  });

  it("exits 3 without a token", async () => {
    const io = memoryIO();
    expect(await runInvite(io, deps(new FakeDiscord(), {}))).toBe(ExitCode.Unreachable);
  });
});

describe("env", () => {
  it("reads and trims the token, and rejects a blank one", () => {
    expect(readToken({ DISCORD_BOT_TOKEN: "  abc \n" })).toBe("abc");
    expect(() => readToken({ DISCORD_BOT_TOKEN: "   " })).toThrow(ReachError);
    expect(() => readToken({})).toThrow("DISCORD_BOT_TOKEN is not set");
  });

  it("reads an optional guild id", () => {
    expect(readGuildId({})).toBeUndefined();
    expect(readGuildId({ DISCORD_GUILD_ID: "" })).toBeUndefined();
    expect(readGuildId({ DISCORD_GUILD_ID: " 123 " })).toBe("123");
  });

  it("loads .env from the working directory and ignores a missing one", () => {
    const name = "DISCO_SEED_TEST_VAR";
    const dir = writeFiles({ ".env": `${name}=from-file\n` });
    try {
      loadDotEnv(path.join(dir, "missing"));
      expect(process.env[name]).toBeUndefined();
      loadDotEnv(dir);
      expect(process.env[name]).toBe("from-file");
    } finally {
      delete process.env[name];
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
