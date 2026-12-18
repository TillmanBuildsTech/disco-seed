import { CONTENT_FILTER, NOTIFICATIONS, VERIFICATION } from "../model/normalize.ts";
import { overwriteMap, sameOverwrites, targetId } from "../model/overwrites.ts";
import { permissionCodec } from "../model/permissions.ts";
import {
  type ChannelSpec,
  EVERYONE_KEY,
  type GuildSettings,
  type LiveState,
  type OverwriteSpec,
  type RoleSpec,
  type ServerState,
} from "../model/state.ts";
import { Matcher, type Matching } from "./match.ts";
import type {
  Blocked,
  Change,
  FieldChange,
  FieldValue,
  OrderItem,
  Plan,
  ReorderScope,
  Warning,
} from "./types.ts";

const enumName = <T>(table: Record<string, T>, value: T | undefined): string | null => {
  if (value === undefined) return null;
  return Object.entries(table).find(([, v]) => v === value)?.[0] ?? String(value);
};

const ADMINISTRATOR = permissionCodec.lookup("administrator") ?? 0n;
const NEEDED = ["manage_roles", "manage_channels", "manage_guild"] as const;

/**
 * Compares the desired state with the live server and returns what would change.
 * Pure: it never talks to Discord. Fields the config leaves unset are not compared.
 * Overwrites of config categories and channels are compared for the roles and users
 * the config manages; overwrites for anything else are kept as they are.
 */
export function diff(desired: ServerState, live: LiveState): Plan {
  return new Planner(desired, live).run();
}

class Planner {
  private readonly desired: ServerState;
  private readonly live: LiveState;
  private readonly m: Matching;
  private readonly changes: Change[] = [];
  private readonly warnings: Warning[] = [];
  private readonly blocked: Blocked[] = [];
  private readonly managedRoles: Set<string>;

  constructor(desired: ServerState, live: LiveState) {
    this.desired = desired;
    this.live = live;
    this.m = new Matcher().match(desired, live);
    this.managedRoles = new Set(desired.roles.map((r) => r.key));
  }

  run(): Plan {
    this.botChecks();
    this.roles();
    this.categories();
    this.channels();
    this.guild();
    this.warnings.push(...this.m.warnings);
    for (const note of this.live.notes) this.warnings.push({ kind: "note", message: note });
    if (this.desired.options.warnUnmanaged) this.unmanaged();
    const changes = [...this.changes].sort((a, b) => a.phase - b.phase);
    return { changes, warnings: this.warnings, blocked: this.blocked };
  }

  // --- roles ---------------------------------------------------------------

  private roles(): void {
    const bot = this.live.botReach;
    let creates = 0;
    for (const want of this.desired.roles) {
      const have = this.m.roles.get(want.key);
      if (!have?.id) {
        this.changes.push({ kind: "createRole", phase: 1, key: want.key, role: want });
        creates++;
        continue;
      }
      if (have.managed) {
        this.blocked.push({
          key: want.key,
          message: `role "${have.name}" is managed by an integration or bot and cannot be edited; remove it from your config`,
        });
        continue;
      }
      const fields = roleFields(want, have);
      if (fields.length === 0) continue;
      if (have.position >= bot.highestPosition) {
        this.blocked.push({ key: want.key, message: aboveBot(have.name, bot.highestRoleName) });
        continue;
      }
      this.changes.push({
        kind: "updateRole",
        phase: 1,
        key: want.key,
        id: have.id,
        name: have.name,
        fields,
      });
    }

    const everyone = this.desired.everyone;
    if (everyone?.permissions !== undefined) {
      const have = this.live.everyone;
      const before = have.permissions ?? 0n;
      if (before !== everyone.permissions) {
        this.changes.push({
          kind: "updateRole",
          phase: 1,
          key: EVERYONE_KEY,
          id: have.id ?? this.live.guildId,
          name: have.name,
          fields: [{ field: "permissions", before, after: everyone.permissions }],
        });
      }
    }

    // Order: compare only config roles the bot can move. Discord creates roles at the
    // bottom, so new roles need a reorder unless they are the only config role.
    const movable = this.desired.roles.filter((r) => {
      const have = this.m.roles.get(r.key);
      return have && !have.managed && have.position < bot.highestPosition;
    });
    const before = [...movable]
      .map((r) => this.m.roles.get(r.key) as RoleSpec)
      .sort((a, b) => b.position - a.position);
    const outOfOrder = before.some((r, i) => this.m.desiredKeyOf.get(r.key) !== movable[i]?.key);
    if (outOfOrder || (creates > 0 && this.desired.roles.length > 1)) {
      this.changes.push({
        kind: "reorderRoles",
        phase: 2,
        order: this.desired.roles
          .filter((r) => {
            const have = this.m.roles.get(r.key);
            return !have || movable.includes(r);
          })
          .map((r) => this.orderItem(r, this.m.roles.get(r.key)?.id)),
        before: before.map((r) => ({ key: r.key, name: r.name, ...(r.id ? { id: r.id } : {}) })),
      });
    }
  }

  // --- categories and channels -------------------------------------------

  private categories(): void {
    const matched: OrderItem[] = [];
    let creates = 0;
    for (const want of this.desired.categories) {
      const have = this.m.categories.get(want.key);
      if (!have?.id) {
        this.changes.push({
          kind: "createChannel",
          phase: 3,
          key: want.key,
          channelKind: "category",
          category: want,
        });
        creates++;
        continue;
      }
      matched.push(this.orderItem(want, have.id));
      const fields: FieldChange[] = [];
      if (want.name !== have.name)
        fields.push({ field: "name", before: have.name, after: want.name });
      const ow = this.overwrites(have.overwrites, want.overwrites);
      if (ow.changed) {
        fields.push({ field: "overwrites", before: ow.before, after: ow.after });
      }
      if (fields.length > 0) {
        this.changes.push({
          kind: "updateChannel",
          phase: 3,
          key: want.key,
          id: have.id,
          name: have.name,
          channelKind: "category",
          parent: null,
          fields,
        });
      }
    }
    this.reorder({ type: "categories" }, this.desired.categories, this.m.categories, creates);
  }

  private channels(): void {
    const scopes = new Map<string | null, ChannelSpec[]>();
    for (const want of this.desired.channels) {
      const list = scopes.get(want.parent) ?? [];
      list.push(want);
      scopes.set(want.parent, list);
    }
    for (const [parent, wanted] of scopes) {
      let creates = 0;
      for (const want of wanted) {
        const have = this.m.channels.get(want.key);
        if (!have?.id) {
          this.changes.push({
            kind: "createChannel",
            phase: 4,
            key: want.key,
            channelKind: want.kind,
            channel: want,
          });
          creates++;
          continue;
        }
        const fields = this.channelFields(want, have);
        if (fields.length > 0) {
          this.changes.push({
            kind: "updateChannel",
            phase: 4,
            key: want.key,
            id: have.id,
            name: have.name,
            channelKind: want.kind,
            parent,
            fields,
          });
        }
      }
      this.reorder({ type: "channels", parent }, wanted, this.m.channels, creates);
    }
  }

  private channelFields(want: ChannelSpec, have: ChannelSpec): FieldChange[] {
    const fields: FieldChange[] = [];
    const add = (field: string, before: FieldValue, after: FieldValue | undefined) => {
      if (after !== undefined && before !== after) fields.push({ field, before, after });
    };
    add("name", have.name, want.name);
    add("type", have.kind, want.kind);
    add("topic", have.topic ?? "", want.topic);
    add("nsfw", have.nsfw ?? false, want.nsfw);
    add("slowmode", have.slowmode ?? 0, want.slowmode);
    add("user_limit", have.userLimit ?? 0, want.userLimit);
    add("bitrate", have.bitrate ?? null, want.bitrate);
    const ow = this.overwrites(have.overwrites, want.overwrites);
    if (ow.changed) {
      // A synced channel shows as "sync with category"; the renderer reads the field name.
      fields.push({
        field: want.synced ? "sync" : "overwrites",
        before: ow.before,
        after: ow.after,
      });
    }
    return fields;
  }

  /** Adds a reorder when the config items in a scope are out of order on the server. */
  private reorder<T extends { key: string; name: string }>(
    scope: ReorderScope,
    wanted: readonly T[],
    matches: Map<string, { key: string; name: string; position: number; id?: string }>,
    creates: number,
  ): void {
    const matched = wanted.filter((w) => matches.has(w.key));
    if (matched.length === 0) return;
    const live = matched
      .map(
        (w) => matches.get(w.key) as { key: string; name: string; position: number; id?: string },
      )
      .sort((a, b) => a.position - b.position);
    const outOfOrder = live.some((l, i) => this.m.desiredKeyOf.get(l.key) !== matched[i]?.key);
    // New items are created at their config position, but that position counts unmanaged
    // neighbours too, so a scope that mixes new and existing items is reordered afterwards.
    if (!outOfOrder && creates === 0) return;
    this.changes.push({
      kind: "reorderChannels",
      phase: 5,
      scope,
      order: wanted.map((w) => this.orderItem(w, matches.get(w.key)?.id)),
      before: live.map((l) => ({ key: l.key, name: l.name, ...(l.id ? { id: l.id } : {}) })),
    });
  }

  // --- server settings -----------------------------------------------------

  private guild(): void {
    const want = this.desired.guild;
    const have = this.live.guild;
    const fields: FieldChange[] = [];
    const add = (field: string, before: FieldValue, after: FieldValue | undefined) => {
      if (after !== undefined && before !== after) fields.push({ field, before, after });
    };
    add("name", have.name ?? null, want.name);
    add(
      "verification_level",
      enumName(VERIFICATION, have.verificationLevel),
      want.verificationLevel === undefined
        ? undefined
        : enumName(VERIFICATION, want.verificationLevel),
    );
    add(
      "default_notifications",
      enumName(NOTIFICATIONS, have.defaultNotifications),
      want.defaultNotifications === undefined
        ? undefined
        : enumName(NOTIFICATIONS, want.defaultNotifications),
    );
    add(
      "explicit_content_filter",
      enumName(CONTENT_FILTER, have.explicitContentFilter),
      want.explicitContentFilter === undefined
        ? undefined
        : enumName(CONTENT_FILTER, want.explicitContentFilter),
    );
    this.channelRef(fields, "system_channel", have, want, "systemChannel");
    this.channelRef(fields, "afk_channel", have, want, "afkChannel");
    add("afk_timeout", have.afkTimeout ?? null, want.afkTimeout);
    if (want.icon !== undefined) {
      this.warnings.push({
        kind: "note",
        message: "server icon is not compared yet; plan leaves it out",
      });
    }
    if (fields.length > 0) this.changes.push({ kind: "updateGuild", phase: 6, fields });
  }

  private channelRef(
    fields: FieldChange[],
    field: string,
    have: GuildSettings,
    want: GuildSettings,
    prop: "systemChannel" | "afkChannel",
  ): void {
    const wantKey = want[prop];
    if (wantKey === undefined) return;
    const haveKey = have[prop];
    const matched = this.m.channels.get(wantKey);
    if (matched && matched.key === haveKey) return;
    const liveName = haveKey ? this.live.channels.find((c) => c.key === haveKey)?.name : undefined;
    const wantName = this.desired.channels.find((c) => c.key === wantKey)?.name ?? wantKey;
    fields.push({ field, before: liveName ?? null, after: wantName });
  }

  // --- warnings ------------------------------------------------------------

  private botChecks(): void {
    const perms = this.live.botReach.permissions;
    if (perms & ADMINISTRATOR) return;
    const missing = NEEDED.filter((p) => !(perms & (permissionCodec.lookup(p) ?? 0n)));
    this.warnings.push({
      kind: "note",
      message:
        missing.length > 0
          ? `the bot lacks ${missing.join(", ")}; re-invite it with Administrator (disco-seed invite)`
          : "the bot does not have Administrator; it can only grant permissions it has itself",
    });
  }

  private unmanaged(): void {
    const parentName = (key: string | null) =>
      key === null ? null : (this.live.categories.find((c) => c.key === key)?.name ?? null);
    for (const role of this.m.unmatched.roles) {
      if (role.managed || !role.id) continue;
      this.warnings.push({ kind: "unmanaged", item: "role", name: role.name, id: role.id });
    }
    for (const cat of this.m.unmatched.categories) {
      if (!cat.id) continue;
      this.warnings.push({ kind: "unmanaged", item: "category", name: cat.name, id: cat.id });
    }
    for (const ch of this.m.unmatched.channels) {
      if (!ch.id) continue;
      this.warnings.push({
        kind: "unmanaged",
        item: "channel",
        name: ch.name,
        id: ch.id,
        parent: parentName(ch.parent),
        channelKind: ch.kind,
      });
    }
  }

  // --- helpers -------------------------------------------------------------

  /**
   * Compares overwrites for the targets the config manages: roles it lists, @everyone,
   * and any user the item names. Live overwrites for other roles or users are left alone:
   * they are not compared, and `after` carries them over so applying keeps them.
   */
  private overwrites(
    live: readonly OverwriteSpec[],
    wanted: readonly OverwriteSpec[],
  ): { changed: boolean; before: OverwriteSpec[]; after: OverwriteSpec[] } {
    const named = new Set(wanted.map((o) => targetId(o.target)));
    const managed = (o: OverwriteSpec): boolean =>
      named.has(targetId(o.target)) ||
      (o.target.type === "role" &&
        (o.target.key === EVERYONE_KEY || this.managedRoles.has(o.target.key)));
    const resolved = this.resolve(live);
    const before = resolved.filter(managed);
    const kept = resolved.filter((o) => !managed(o));
    return {
      changed: !sameOverwrites(before, wanted),
      before,
      after: [...wanted, ...kept],
    };
  }

  /** Rewrites live overwrite targets to desired role keys, so they compare with the config. */
  private resolve(overwrites: readonly OverwriteSpec[]): OverwriteSpec[] {
    return overwrites.map((o) => {
      if (o.target.type !== "role") return o;
      const key = this.m.desiredKeyOf.get(o.target.key) ?? o.target.key;
      return { ...o, target: { ...o.target, key } };
    });
  }

  private orderItem(item: { key: string; name: string }, id: string | undefined): OrderItem {
    return { key: item.key, name: item.name, ...(id ? { id } : {}) };
  }
}

function roleFields(want: RoleSpec, have: RoleSpec): FieldChange[] {
  const fields: FieldChange[] = [];
  const add = (field: string, before: FieldValue, after: FieldValue | undefined) => {
    if (after !== undefined && before !== after) fields.push({ field, before, after });
  };
  add("name", have.name, want.name);
  add("color", have.color ?? 0, want.color);
  add("hoist", have.hoist ?? false, want.hoist);
  add("mentionable", have.mentionable ?? false, want.mentionable);
  add("permissions", have.permissions ?? 0n, want.permissions);
  return fields;
}

function aboveBot(role: string, botRole: string): string {
  return `role "${role}" is at or above the bot's highest role "${botRole}", so the bot cannot edit it. In Server Settings → Roles, drag "${botRole}" above "${role}" and run plan again.`;
}

/** Overwrite differences per target, for display: [targetId, before, after]. */
export function overwriteDelta(
  before: readonly OverwriteSpec[],
  after: readonly OverwriteSpec[],
): Array<{ target: string; name: string; before?: OverwriteSpec; after?: OverwriteSpec }> {
  const left = overwriteMap(before);
  const right = overwriteMap(after);
  const ids = [...new Set([...right.keys(), ...left.keys()])];
  const out: Array<{
    target: string;
    name: string;
    before?: OverwriteSpec;
    after?: OverwriteSpec;
  }> = [];
  for (const id of ids) {
    const b = left.get(id);
    const a = right.get(id);
    if (b && a && b.allow === a.allow && b.deny === a.deny) continue;
    const spec = (a ?? b) as OverwriteSpec;
    const name = spec.target.type === "role" ? spec.target.name : targetId(spec.target);
    out.push({ target: id, name, ...(b ? { before: b } : {}), ...(a ? { after: a } : {}) });
  }
  return out;
}
