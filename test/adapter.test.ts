import { DiscordAPIError, HTTPError, type REST } from "@discordjs/rest";
import { Routes } from "discord-api-types/v10";
import { describe, expect, it } from "vitest";
import { AUDIT_REASON, DiscordAdapter, mapError } from "../src/discord/adapter.ts";
import { describeDiscordError, ReachError } from "../src/discord/errors.ts";

const apiError = (status: number) =>
  new DiscordAPIError(
    { code: 0, message: "x" },
    0,
    status,
    "GET",
    "https://discord.com/api/v10/x",
    {},
  );

/** A stand-in for @discordjs/rest that records calls; no network. */
function stubRest(respond: (method: string, route: string) => unknown = () => ({})) {
  const calls: Array<{ method: string; route: string; options: unknown }> = [];
  const call = (method: string) => async (route: string, options?: unknown) => {
    calls.push({ method, route, options });
    const result = respond(method, route);
    if (result instanceof Error) throw result;
    return result;
  };
  const rest = {
    token: "",
    setToken(token: string) {
      this.token = token;
      return this;
    },
    get: call("get"),
    post: call("post"),
    patch: call("patch"),
    delete: call("delete"),
  };
  return { rest: rest as unknown as REST & { token: string }, calls };
}

describe("mapError", () => {
  it("turns a 401 into a token error", () => {
    const err = mapError(apiError(401));
    expect(err).toBeInstanceOf(ReachError);
    expect((err as ReachError).message).toBe("Discord rejected the bot token");
  });

  it("turns 403 and 404 on a guild into an invite hint", () => {
    for (const status of [403, 404]) {
      const err = mapError(apiError(status), "123") as ReachError;
      expect(err).toBeInstanceOf(ReachError);
      expect(err.message).toBe("the bot is not in server 123 or lacks access to it");
      expect(err.hint).toMatch(/disco-seed invite/);
    }
    expect(mapError(new HTTPError(403, "Forbidden", "GET", "u", {}), "1")).toBeInstanceOf(
      ReachError,
    );
  });

  it("passes other errors through", () => {
    const err = apiError(500);
    expect(mapError(err, "1")).toBe(err);
    expect(mapError(apiError(404))).not.toBeInstanceOf(ReachError);
  });
});

describe("DiscordAdapter", () => {
  it("sets the token and calls v10 routes", async () => {
    const { rest, calls } = stubRest(() => [{ id: "1" }]);
    const adapter = new DiscordAdapter("secret", rest);
    expect(rest.token).toBe("secret");
    await adapter.getRoles("9");
    await adapter.getCurrentUserGuilds();
    expect(calls.map((c) => [c.method, c.route])).toEqual([
      ["get", Routes.guildRoles("9")],
      ["get", Routes.userGuilds()],
    ]);
  });

  it("sends the audit log reason on writes", async () => {
    const { rest, calls } = stubRest();
    const adapter = new DiscordAdapter("secret", rest);
    await adapter.createRole("9", { name: "A" });
    await adapter.deleteChannel("5");
    expect(calls).toEqual([
      {
        method: "post",
        route: Routes.guildRoles("9"),
        options: { reason: AUDIT_REASON, body: { name: "A" } },
      },
      { method: "delete", route: Routes.channel("5"), options: { reason: AUDIT_REASON } },
    ]);
  });

  it("maps errors from reads", async () => {
    const { rest } = stubRest(() => apiError(404));
    await expect(new DiscordAdapter("t", rest).getGuild("77")).rejects.toThrow(
      "the bot is not in server 77",
    );
  });

  it("keeps Discord's own error on writes", async () => {
    const missing = new DiscordAPIError(
      { code: 50013, message: "Missing Permissions" },
      50013,
      403,
      "PATCH",
      "https://discord.com/api/v10/x",
      {},
    );
    const { rest } = stubRest(() => missing);
    const err = await new DiscordAdapter("t", rest).editRole("77", "1", {}).catch((e) => e);
    expect(err).toBe(missing);
    expect(describeDiscordError(err)).toEqual({
      message: "Missing Permissions (Discord error 50013, HTTP 403)",
      hint: expect.stringMatching(/Administrator/),
    });
  });
});
