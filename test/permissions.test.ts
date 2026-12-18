import { PermissionFlagsBits } from "discord-api-types/v10";
import { describe, expect, it } from "vitest";
import { closestMatch, editDistance } from "../src/config/errors.ts";
import {
  PermissionCodec,
  permissionCodec,
  toSnakeCase,
  UnknownPermissionError,
} from "../src/model/permissions.ts";

describe("toSnakeCase", () => {
  it.each([
    ["ViewChannel", "view_channel"],
    ["SendTTSMessages", "send_tts_messages"],
    ["UseVAD", "use_vad"],
    ["ManageGuildExpressions", "manage_guild_expressions"],
    ["Administrator", "administrator"],
  ])("%s -> %s", (flag, name) => {
    expect(toSnakeCase(flag)).toBe(name);
  });
});

describe("PermissionCodec", () => {
  const codec = new PermissionCodec();

  it("encodes every Discord flag by its snake_case name", () => {
    for (const [flag, bit] of Object.entries(PermissionFlagsBits)) {
      expect(codec.encode([toSnakeCase(flag)])).toBe(bit);
    }
  });

  it("round-trips every flag through decode", () => {
    for (const name of codec.canonicalNames) {
      expect(codec.decode(codec.encode([name]))).toEqual([name]);
    }
    expect(codec.encode(codec.decode(codec.all))).toBe(codec.all);
    expect(codec.decode(codec.all)).toEqual(codec.canonicalNames);
  });

  it("has one canonical name per bit and hides deprecated aliases on output", () => {
    const bits = codec.canonicalNames.map((n) => codec.lookup(n));
    expect(new Set(bits).size).toBe(bits.length);
    expect(codec.lookup("manage_emojis_and_stickers")).toBe(
      PermissionFlagsBits.ManageGuildExpressions,
    );
    expect(codec.decode(PermissionFlagsBits.ManageGuildExpressions)).toEqual([
      "manage_guild_expressions",
    ]);
  });

  it("combines names into one bitfield, case-insensitively", () => {
    expect(codec.encode(["view_channel", "SEND_MESSAGES"])).toBe(
      PermissionFlagsBits.ViewChannel | PermissionFlagsBits.SendMessages,
    );
    expect(codec.encode([])).toBe(0n);
  });

  it("rejects unknown names with a suggestion", () => {
    expect(() => codec.encode(["send_mesages"])).toThrow(UnknownPermissionError);
    expect(() => codec.encode(["send_mesages"])).toThrow(
      'unknown permission "send_mesages" (did you mean "send_messages"?)',
    );
    expect(codec.suggest("veiw_channel")).toBe("view_channel");
    expect(codec.suggest("administrater")).toBe("administrator");
    expect(codec.suggest("completely_unrelated_thing")).toBeUndefined();
  });

  it("is exported as a shared instance", () => {
    expect(permissionCodec.lookup("kick_members")).toBe(PermissionFlagsBits.KickMembers);
  });
});

describe("edit distance helpers", () => {
  it("computes Levenshtein distance", () => {
    expect(editDistance("kitten", "sitting")).toBe(3);
    expect(editDistance("", "abc")).toBe(3);
    expect(editDistance("same", "same")).toBe(0);
  });

  it("only suggests close matches", () => {
    expect(closestMatch("topc", ["topic", "type", "name"])).toBe("topic");
    expect(closestMatch("zzzzzz", ["topic", "type"])).toBeUndefined();
  });
});
