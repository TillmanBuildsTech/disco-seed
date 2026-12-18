import path from "node:path";
import { compileConfig } from "../src/cli/commands/validate.ts";
import { StateReader } from "../src/discord/reader.ts";
import type { LiveState, ServerState } from "../src/model/state.ts";
import { diff } from "../src/plan/diff.ts";
import type { Change, Plan } from "../src/plan/types.ts";
import { applyState, FakeDiscord } from "./fake-discord.ts";
import { loader, normalizeYaml, presets, ROOT } from "./helpers.ts";

export function gaming(): ServerState {
  return compileConfig(path.join(ROOT, "starters/gaming.yaml"), { loader, presets }).state;
}

export function state(yaml: string): ServerState {
  return normalizeYaml(yaml);
}

/** A fake with a fresh default server that already matches `desired`. */
export async function matchingServer(desired: ServerState) {
  const fake = new FakeDiscord();
  const gid = fake.freshServer();
  await applyState(fake, gid, desired);
  return {
    fake,
    gid,
    store: fake.guilds.get(gid) as NonNullable<ReturnType<typeof fake.guilds.get>>,
  };
}

export async function read(fake: FakeDiscord, gid: string): Promise<LiveState> {
  return new StateReader(fake).read(gid);
}

export async function planAgainst(
  desired: ServerState,
  fake: FakeDiscord,
  gid: string,
): Promise<Plan> {
  return diff(desired, await read(fake, gid));
}

/** Compact view of changes for assertions. */
export function brief(changes: Change[]): string[] {
  return changes.map((c) => {
    switch (c.kind) {
      case "createRole":
        return `createRole ${c.role.name}`;
      case "createChannel":
        return `createChannel ${c.key}`;
      case "updateRole":
      case "updateChannel":
        return `${c.kind} ${c.key} ${c.fields.map((f) => f.field).join(",")}`;
      case "updateGuild":
        return `updateGuild ${c.fields.map((f) => f.field).join(",")}`;
      case "reorderRoles":
        return `reorderRoles ${c.order.map((o) => o.name).join(",")}`;
      case "reorderChannels":
        return `reorderChannels ${c.scope.type === "categories" ? "categories" : (c.scope.parent ?? "(none)")} ${c.order.map((o) => o.name).join(",")}`;
      default:
        return c.kind;
    }
  });
}
