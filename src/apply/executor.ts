import {
  type APIOverwrite,
  type APIRole,
  ChannelType,
  OverwriteType,
  type RESTPatchAPIChannelJSONBody,
  type RESTPatchAPIGuildChannelPositionsJSONBody,
  type RESTPatchAPIGuildJSONBody,
  type RESTPatchAPIGuildRoleJSONBody,
  type RESTPostAPIGuildChannelJSONBody,
  type RESTPostAPIGuildRoleJSONBody,
} from "discord-api-types/v10";
import { describeDiscordError } from "../discord/errors.ts";
import type { DiscordPort } from "../discord/port.ts";
import type { RawGuildChannel } from "../discord/reader.ts";
import { CHANNEL_TYPES, CONTENT_FILTER, NOTIFICATIONS, VERIFICATION } from "../model/normalize.ts";
import {
  type ChannelKind,
  type ChannelSpec,
  EVERYONE_KEY,
  type LiveState,
  type OverwriteSpec,
  type ServerState,
} from "../model/state.ts";
import { Matcher } from "../plan/match.ts";
import type {
  Blocked,
  Change,
  CreateChannel,
  CreateRole,
  FieldChange,
  Phase,
  Plan,
  ReorderChannels,
  ReorderRoles,
  UpdateChannel,
  UpdateGuild,
  UpdateRole,
} from "../plan/types.ts";

export const PHASE_LABELS: Record<Phase, string> = {
  1: "Roles",
  2: "Role order",
  3: "Categories",
  4: "Channels",
  5: "Channel order",
  6: "Server settings",
  7: "Deletions",
};

export interface ApplyFailure {
  change: Change;
  /** What was thrown. */
  error: unknown;
  /** One readable line, e.g. "Missing Permissions (Discord error 50013, HTTP 403)". */
  message: string;
  /** How to fix it, when known. */
  hint?: string;
}

export interface ApplyReport {
  /** Changes that were sent successfully, in order. */
  done: Change[];
  /** The change that failed; nothing after it was attempted. */
  failed?: ApplyFailure;
  /** Items the plan marked as blocked; never attempted. */
  skipped: Blocked[];
  /** Number of changes in the plan. */
  total: number;
}

export type ApplyEvent =
  | { type: "phase"; phase: Phase; label: string; count: number }
  | { type: "change"; change: Change; label: string; index: number; total: number }
  | { type: "done"; change: Change; label: string; index: number; total: number }
  | {
      type: "failed";
      change: Change;
      label: string;
      index: number;
      total: number;
      message: string;
    };

export interface ExecuteOptions {
  /** Progress callback: phase starts, each change before it is sent and after it succeeds. */
  onEvent?: (event: ApplyEvent) => void;
}

/** Thrown when a plan refers to something the executor cannot resolve to a Discord ID. */
export class UnresolvedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnresolvedError";
  }
}

/** Desired keys → Discord IDs: seeded from the live server, filled in as items are created. */
export class IdMap {
  private readonly ids = new Map<string, string>();

  set(key: string, id: string): void {
    this.ids.set(key, id);
  }

  get(key: string): string | undefined {
    return this.ids.get(key);
  }

  require(key: string, what: string): string {
    const id = this.ids.get(key);
    if (!id) throw new UnresolvedError(`cannot find the Discord ID of ${what}`);
    return id;
  }
}

const compareIds = (a: string, b: string): number => {
  const x = BigInt(a);
  const y = BigInt(b);
  return x < y ? -1 : x > y ? 1 : 0;
};

/**
 * Runs a Plan against Discord through a DiscordPort, in phase order. It stops at the
 * first failed write and reports what was done; nothing is rolled back. Running the same
 * config again only does what is left, because the next plan is computed from scratch.
 */
export class Executor {
  private readonly discord: DiscordPort;

  constructor(discord: DiscordPort) {
    this.discord = discord;
  }

  async execute(
    plan: Plan,
    desired: ServerState,
    live: LiveState,
    options: ExecuteOptions = {},
  ): Promise<ApplyReport> {
    return new ExecuteRun(this.discord, plan, desired, live, options).run();
  }
}

class ExecuteRun {
  private readonly discord: DiscordPort;
  private readonly plan: Plan;
  private readonly desired: ServerState;
  private readonly live: LiveState;
  private readonly onEvent: (event: ApplyEvent) => void;
  private readonly guildId: string;
  private readonly ids = new IdMap();
  /** Desired category key → the overwrites the category has (or will have) on Discord. */
  private readonly categoryOverwrites = new Map<string, OverwriteSpec[]>();
  /** Next free position per scope (`categories` or a parent ID / ""), for new channels. */
  private nextPosition: Map<string, number> | undefined;

  constructor(
    discord: DiscordPort,
    plan: Plan,
    desired: ServerState,
    live: LiveState,
    options: ExecuteOptions,
  ) {
    this.discord = discord;
    this.plan = plan;
    this.desired = desired;
    this.live = live;
    this.onEvent = options.onEvent ?? (() => {});
    this.guildId = live.guildId;

    const m = new Matcher().match(desired, live);
    this.ids.set(EVERYONE_KEY, live.guildId);
    for (const [key, role] of m.roles) if (role.id) this.ids.set(key, role.id);
    for (const [key, cat] of m.categories) {
      if (cat.id) this.ids.set(key, cat.id);
      this.categoryOverwrites.set(key, cat.overwrites);
    }
    for (const [key, ch] of m.channels) if (ch.id) this.ids.set(key, ch.id);
  }

  async run(): Promise<ApplyReport> {
    const changes = [...this.plan.changes].sort((a, b) => a.phase - b.phase);
    const report: ApplyReport = { done: [], skipped: this.plan.blocked, total: changes.length };
    let phase: Phase | undefined;
    for (const [index, change] of changes.entries()) {
      if (change.phase !== phase) {
        phase = change.phase;
        const count = changes.filter((c) => c.phase === phase).length;
        this.onEvent({ type: "phase", phase, label: PHASE_LABELS[phase], count });
      }
      const total = changes.length;
      const label = describeChange(change, this.desired);
      this.onEvent({ type: "change", change, label, index, total });
      try {
        await this.send(change);
      } catch (error) {
        const { message, hint } = describeDiscordError(error);
        report.failed = { change, error, message, ...(hint ? { hint } : {}) };
        this.onEvent({ type: "failed", change, label, index, total, message });
        return report;
      }
      report.done.push(change);
      this.onEvent({ type: "done", change, label, index, total });
    }
    return report;
  }

  private async send(change: Change): Promise<void> {
    switch (change.kind) {
      case "createRole":
        return this.createRole(change);
      case "updateRole":
        return this.updateRole(change);
      case "reorderRoles":
        return this.reorderRoles(change);
      case "createChannel":
        return this.createChannel(change);
      case "updateChannel":
        return this.updateChannel(change);
      case "reorderChannels":
        return this.reorderChannels(change);
      case "updateGuild":
        return this.updateGuild(change);
      case "deleteRole":
        return this.discord.deleteRole(this.guildId, change.id);
      case "deleteChannel":
        return this.discord.deleteChannel(change.id);
    }
  }

  // --- roles ---------------------------------------------------------------

  private async createRole(change: CreateRole): Promise<void> {
    const r = change.role;
    const body: RESTPostAPIGuildRoleJSONBody = { name: r.name };
    if (r.color !== undefined) body.color = r.color;
    if (r.hoist !== undefined) body.hoist = r.hoist;
    if (r.mentionable !== undefined) body.mentionable = r.mentionable;
    if (r.permissions !== undefined) body.permissions = r.permissions.toString();
    const created = await this.discord.createRole(this.guildId, body);
    this.ids.set(change.key, created.id);
  }

  private async updateRole(change: UpdateRole): Promise<void> {
    const body: RESTPatchAPIGuildRoleJSONBody = {};
    for (const f of change.fields) {
      if (f.field === "name") body.name = f.after as string;
      else if (f.field === "color") body.color = f.after as number;
      else if (f.field === "hoist") body.hoist = f.after as boolean;
      else if (f.field === "mentionable") body.mentionable = f.after as boolean;
      else if (f.field === "permissions") body.permissions = (f.after as bigint).toString();
      else throw new UnresolvedError(`unknown role field "${f.field}"`);
    }
    await this.discord.editRole(this.guildId, change.id, body);
  }

  /**
   * Puts the config roles in config order (highest first) using the slots config roles
   * already occupy below the bot's highest role, so unmanaged roles keep their places.
   * Roles are re-read first because creating roles shifts everyone's position.
   */
  private async reorderRoles(change: ReorderRoles): Promise<void> {
    const [roles, me] = await Promise.all([
      this.discord.getRoles(this.guildId),
      this.discord.getMember(this.guildId, this.live.botReach.userId),
    ]);
    const top = Math.max(0, ...roles.filter((r) => me.roles.includes(r.id)).map((r) => r.position));
    const below = roles
      .filter((r) => r.id !== this.guildId && r.position < top)
      .sort((a, b) => b.position - a.position || compareIds(a.id, b.id));
    const belowIds = new Set(below.map((r) => r.id));
    const wanted = change.order
      .map((o) => o.id ?? this.ids.require(o.key, `role "${o.name}"`))
      .filter((id) => belowIds.has(id));
    const wantedSet = new Set(wanted);
    const byId = new Map(below.map((r) => [r.id, r]));
    const next: APIRole[] = [];
    let w = 0;
    for (const role of below) {
      next.push(wantedSet.has(role.id) ? (byId.get(wanted[w++] as string) as APIRole) : role);
    }
    const body = next.map((r, i) => ({ id: r.id, position: next.length - i }));
    if (body.every(({ id, position }) => byId.get(id)?.position === position)) return;
    await this.discord.setRolePositions(this.guildId, body);
  }

  // --- channels ------------------------------------------------------------

  private async createChannel(change: CreateChannel): Promise<void> {
    if (change.channelKind === "category") {
      const cat = change.category;
      const created = await this.discord.createChannel(this.guildId, {
        name: cat.name,
        type: ChannelType.GuildCategory,
        permission_overwrites: this.toApi(cat.overwrites),
        position: await this.takePosition("categories"),
      });
      this.ids.set(change.key, created.id);
      this.categoryOverwrites.set(change.key, cat.overwrites);
      return;
    }
    const ch = change.channel;
    const parentId =
      ch.parent === null ? null : this.ids.require(ch.parent, `category of #${ch.name}`);
    const body: RESTPostAPIGuildChannelJSONBody & Record<string, unknown> = {
      name: ch.name,
      type: ch.type as RESTPostAPIGuildChannelJSONBody["type"],
      parent_id: parentId,
      permission_overwrites: this.toApi(this.channelOverwrites(ch)),
      position: await this.takePosition(parentId ?? ""),
    };
    Object.assign(body, channelFields(ch));
    const created = await this.discord.createChannel(this.guildId, body);
    this.ids.set(change.key, created.id);
  }

  private async updateChannel(change: UpdateChannel): Promise<void> {
    const body: RESTPatchAPIChannelJSONBody & Record<string, unknown> = {};
    for (const f of change.fields) {
      switch (f.field) {
        case "name":
          body.name = f.after as string;
          break;
        case "type":
          body.type = CHANNEL_TYPES[f.after as ChannelKind] as RESTPatchAPIChannelJSONBody["type"];
          break;
        case "topic":
          body.topic = f.after as string;
          break;
        case "nsfw":
          body.nsfw = f.after as boolean;
          break;
        case "slowmode":
          body.rate_limit_per_user = f.after as number;
          break;
        case "user_limit":
          body.user_limit = f.after as number;
          break;
        case "bitrate":
          body.bitrate = f.after as number;
          break;
        case "overwrites":
          body.permission_overwrites = this.toApi(f.after as OverwriteSpec[]);
          if (change.channelKind === "category") {
            this.categoryOverwrites.set(change.key, f.after as OverwriteSpec[]);
          }
          break;
        case "sync":
          body.permission_overwrites = this.toApi(this.syncedOverwrites(change.parent, f));
          break;
        default:
          throw new UnresolvedError(`unknown channel field "${f.field}"`);
      }
    }
    await this.discord.editChannel(change.id, body);
  }

  /**
   * Puts the config items of one scope in config order, using the slots config items
   * already occupy, so unmanaged channels keep their places. Channels are re-read
   * because creates in this run added new ones.
   */
  private async reorderChannels(change: ReorderChannels): Promise<void> {
    const channels = (await this.discord.getChannels(this.guildId)) as unknown as RawGuildChannel[];
    const parentId =
      change.scope.type === "channels" && change.scope.parent !== null
        ? this.ids.require(change.scope.parent, "the category")
        : null;
    const siblings = channels
      .filter((c) =>
        change.scope.type === "categories"
          ? c.type === ChannelType.GuildCategory
          : c.type !== ChannelType.GuildCategory && (c.parent_id ?? null) === parentId,
      )
      .sort((a, b) => (a.position ?? 0) - (b.position ?? 0) || compareIds(a.id, b.id));
    const siblingIds = new Set(siblings.map((c) => c.id));
    const wanted = change.order
      .map((o) => o.id ?? this.ids.require(o.key, `"${o.name}"`))
      .filter((id) => siblingIds.has(id));
    const wantedSet = new Set(wanted);
    let w = 0;
    const next = siblings.map((c) => (wantedSet.has(c.id) ? (wanted[w++] as string) : c.id));
    const current = new Map(siblings.map((c) => [c.id, c.position ?? 0]));
    const body: RESTPatchAPIGuildChannelPositionsJSONBody = next.map((id, position) => ({
      id,
      position,
    }));
    if (body.every(({ id, position }) => current.get(id) === position)) return;
    await this.discord.setChannelPositions(this.guildId, body);
  }

  // --- server settings -----------------------------------------------------

  private async updateGuild(change: UpdateGuild): Promise<void> {
    const body: RESTPatchAPIGuildJSONBody = {};
    const want = this.desired.guild;
    for (const f of change.fields) {
      switch (f.field) {
        case "name":
          body.name = f.after as string;
          break;
        case "verification_level":
          body.verification_level = VERIFICATION[f.after as string] ?? null;
          break;
        case "default_notifications":
          body.default_message_notifications = NOTIFICATIONS[f.after as string] ?? null;
          break;
        case "explicit_content_filter":
          body.explicit_content_filter = CONTENT_FILTER[f.after as string] ?? null;
          break;
        case "system_channel":
          body.system_channel_id = this.ids.require(
            want.systemChannel ?? "",
            `system channel "${String(f.after)}"`,
          );
          break;
        case "afk_channel":
          body.afk_channel_id = this.ids.require(
            want.afkChannel ?? "",
            `AFK channel "${String(f.after)}"`,
          );
          break;
        case "afk_timeout":
          body.afk_timeout = f.after as NonNullable<RESTPatchAPIGuildJSONBody["afk_timeout"]>;
          break;
        default:
          throw new UnresolvedError(`unknown server field "${f.field}"`);
      }
    }
    await this.discord.editGuild(this.guildId, body);
  }

  // --- helpers -------------------------------------------------------------

  /** A synced channel gets exactly its category's overwrites, so Discord shows it as synced. */
  private channelOverwrites(ch: ChannelSpec): OverwriteSpec[] {
    if (!ch.synced || ch.parent === null) return ch.overwrites;
    return this.categoryOverwrites.get(ch.parent) ?? ch.overwrites;
  }

  private syncedOverwrites(parent: string | null, f: FieldChange): OverwriteSpec[] {
    if (parent !== null) {
      const cat = this.categoryOverwrites.get(parent);
      if (cat) return cat;
    }
    return f.after as OverwriteSpec[];
  }

  /** Discord overwrites: role targets by ID (`@everyone` is the guild ID), members as type 1. */
  private toApi(overwrites: readonly OverwriteSpec[]): APIOverwrite[] {
    return overwrites
      .filter((o) => o.allow !== 0n || o.deny !== 0n)
      .map((o) => ({
        id:
          o.target.type === "member"
            ? o.target.id
            : (o.target.id ?? this.ids.require(o.target.key, `role "${o.target.name}"`)),
        type: o.target.type === "member" ? OverwriteType.Member : OverwriteType.Role,
        allow: o.allow.toString(),
        deny: o.deny.toString(),
      }));
  }

  /** The bottom of a scope: new channels are appended there, in plan order. */
  private async takePosition(scope: string): Promise<number> {
    if (!this.nextPosition) {
      const channels = (await this.discord.getChannels(
        this.guildId,
      )) as unknown as RawGuildChannel[];
      this.nextPosition = new Map();
      for (const c of channels) {
        const key = c.type === ChannelType.GuildCategory ? "categories" : (c.parent_id ?? "");
        const next = (c.position ?? 0) + 1;
        this.nextPosition.set(key, Math.max(this.nextPosition.get(key) ?? 0, next));
      }
    }
    const position = this.nextPosition.get(scope) ?? 0;
    this.nextPosition.set(scope, position + 1);
    return position;
  }
}

/** Optional channel fields the config sets, in API names. */
function channelFields(ch: ChannelSpec): Record<string, unknown> {
  const fields: Record<string, unknown> = {};
  if (ch.topic !== undefined) fields.topic = ch.topic;
  if (ch.nsfw !== undefined) fields.nsfw = ch.nsfw;
  if (ch.slowmode !== undefined) fields.rate_limit_per_user = ch.slowmode;
  if (ch.userLimit !== undefined) fields.user_limit = ch.userLimit;
  if (ch.bitrate !== undefined) fields.bitrate = ch.bitrate;
  return fields;
}

/** A short description of a change, e.g. `create role Admin`, `update #general in Chat`. */
export function describeChange(change: Change, desired?: ServerState): string {
  const catName = (key: string | null) =>
    key === null ? null : (desired?.categories.find((c) => c.key === key)?.name ?? key);
  const channel = (name: string, kind: string, parent: string | null) => {
    const label = kind === "voice" || kind === "stage" ? `${name} (${kind})` : `#${name}`;
    const p = catName(parent);
    return p ? `${label} in ${p}` : label;
  };
  switch (change.kind) {
    case "createRole":
      return `create role ${change.role.name}`;
    case "updateRole":
      return `update role ${change.name}`;
    case "reorderRoles":
      return "reorder roles";
    case "createChannel":
      return change.channelKind === "category"
        ? `create category ${change.category.name}`
        : `create ${channel(change.channel.name, change.channelKind, change.channel.parent)}`;
    case "updateChannel":
      return change.channelKind === "category"
        ? `update category ${change.name}`
        : `update ${channel(change.name, change.channelKind, change.parent)}`;
    case "reorderChannels":
      return change.scope.type === "categories"
        ? "reorder categories"
        : `reorder channels ${change.scope.parent === null ? "outside categories" : `in ${catName(change.scope.parent)}`}`;
    case "updateGuild":
      return "update server settings";
    case "deleteRole":
      return `delete role ${change.name}`;
    case "deleteChannel":
      if (change.channelKind === "category") return `delete category ${change.name}`;
      return `delete ${channel(change.name, change.channelKind, null)}${change.parentName ? ` in ${change.parentName}` : ""}`;
  }
}
