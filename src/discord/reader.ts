import {
  type APIGuild,
  type APIOverwrite,
  type APIRole,
  ChannelType,
  OverwriteType,
} from "discord-api-types/v10";
import { CHANNEL_TYPES } from "../model/normalize.ts";
import { sameOverwrites } from "../model/overwrites.ts";
import {
  type BotReach,
  type CategorySpec,
  type ChannelKind,
  type ChannelSpec,
  categoryKey,
  channelKey,
  EVERYONE,
  EVERYONE_KEY,
  type GuildSettings,
  type LiveState,
  type OverwriteSpec,
  type RoleSpec,
  roleKey,
} from "../model/state.ts";
import type { DiscordPort } from "./port.ts";

const KIND_BY_TYPE = new Map<number, ChannelKind>(
  Object.entries(CHANNEL_TYPES).map(([kind, type]) => [type, kind as ChannelKind]),
);

const AFK_TIMEOUTS = new Set([60, 300, 900, 1800, 3600]);

/** The fields of a guild channel the reader uses, loose enough for every channel type. */
export interface RawGuildChannel {
  id: string;
  type: ChannelType;
  name: string;
  position?: number;
  parent_id?: string | null;
  permission_overwrites?: APIOverwrite[];
  topic?: string | null;
  nsfw?: boolean;
  rate_limit_per_user?: number;
  user_limit?: number;
  bitrate?: number;
}

/** The API payloads a read was built from, as Discord returned them. */
export interface RawServer {
  guild: APIGuild;
  roles: APIRole[];
  channels: RawGuildChannel[];
}

/** Hands out unique keys: the first item with a name gets the plain key, later ones `#<id>`. */
class KeyAllocator {
  private readonly used = new Set<string>();

  take(base: string, id: string): string {
    const key = this.used.has(base) ? `${base}#${id}` : base;
    this.used.add(key);
    return key;
  }
}

const byPositionDesc = (a: APIRole, b: APIRole) =>
  b.position - a.position || compareIds(a.id, b.id);
const byPositionAsc = (a: RawGuildChannel, b: RawGuildChannel) =>
  (a.position ?? 0) - (b.position ?? 0) || compareIds(a.id, b.id);

function compareIds(a: string, b: string): number {
  const x = BigInt(a);
  const y = BigInt(b);
  return x < y ? -1 : x > y ? 1 : 0;
}

/** Reads a live server through a DiscordPort and maps it into a LiveState. */
export class StateReader {
  private readonly discord: DiscordPort;

  constructor(discord: DiscordPort) {
    this.discord = discord;
  }

  async read(guildId: string): Promise<LiveState> {
    return (await this.readWithRaw(guildId)).live;
  }

  /** Reads the server and also returns the raw API payloads it was built from. */
  async readWithRaw(guildId: string): Promise<{ live: LiveState; raw: RawServer }> {
    const guild = await this.discord.getGuild(guildId);
    const [roles, channels, me] = await Promise.all([
      this.discord.getRoles(guildId),
      this.discord.getChannels(guildId),
      this.discord.getCurrentUser(),
    ]);
    const member = await this.discord.getMember(guildId, me.id);
    const rawChannels = channels as unknown as RawGuildChannel[];
    const live = mapLiveState(guild, roles, rawChannels, me.id, member.roles);
    return { live, raw: { guild, roles, channels: rawChannels } };
  }
}

/** Pure mapping from raw API objects to a LiveState. Exported for tests. */
export function mapLiveState(
  guild: APIGuild,
  apiRoles: readonly APIRole[],
  apiChannels: readonly RawGuildChannel[],
  botUserId: string,
  botRoleIds: readonly string[],
): LiveState {
  const notes: string[] = [];

  // --- roles ---
  const everyoneApi = apiRoles.find((r) => r.id === guild.id);
  const roleKeys = new KeyAllocator();
  roleKeys.take(EVERYONE_KEY, guild.id);
  const roleById = new Map<string, RoleSpec>();
  const roles: RoleSpec[] = [];
  for (const r of [...apiRoles].sort(byPositionDesc)) {
    if (r.id === guild.id) continue;
    const role: RoleSpec = {
      key: roleKeys.take(roleKey(r.name), r.id),
      id: r.id,
      name: r.name,
      position: r.position,
      color: r.colors?.primary_color ?? r.color,
      hoist: r.hoist,
      mentionable: r.mentionable,
      permissions: BigInt(r.permissions),
      managed: r.managed,
    };
    roles.push(role);
    roleById.set(r.id, role);
  }
  const everyone: RoleSpec = {
    key: EVERYONE_KEY,
    id: guild.id,
    name: EVERYONE,
    position: 0,
    permissions: BigInt(everyoneApi?.permissions ?? "0"),
  };

  const overwrites = (raw: readonly APIOverwrite[] | undefined): OverwriteSpec[] =>
    (raw ?? []).map((o) => {
      const allow = BigInt(o.allow);
      const deny = BigInt(o.deny);
      if (o.type === OverwriteType.Member)
        return { target: { type: "member", id: o.id }, allow, deny };
      if (o.id === guild.id) {
        return {
          target: { type: "role", key: EVERYONE_KEY, name: EVERYONE, id: o.id },
          allow,
          deny,
        };
      }
      const role = roleById.get(o.id);
      return {
        target: {
          type: "role",
          key: role?.key ?? `role:#${o.id}`,
          name: role?.name ?? `<deleted role ${o.id}>`,
          id: o.id,
        },
        allow,
        deny,
      };
    });

  // --- categories ---
  const categoryKeys = new KeyAllocator();
  const categoryById = new Map<string, CategorySpec>();
  const categories: CategorySpec[] = apiChannels
    .filter((c) => c.type === ChannelType.GuildCategory)
    .sort(byPositionAsc)
    .map((c, i) => {
      const spec: CategorySpec = {
        key: categoryKeys.take(categoryKey(c.name), c.id),
        id: c.id,
        name: c.name,
        position: i,
        overwrites: overwrites(c.permission_overwrites),
      };
      categoryById.set(c.id, spec);
      return spec;
    });

  // --- channels ---
  const channelKeys = new KeyAllocator();
  const channels: ChannelSpec[] = [];
  const channelById = new Map<string, ChannelSpec>();
  const indexInParent = new Map<string, number>();
  for (const c of [...apiChannels].sort(byPositionAsc)) {
    if (c.type === ChannelType.GuildCategory) continue;
    const kind = KIND_BY_TYPE.get(c.type);
    if (!kind) {
      notes.push(skipNote(c));
      continue;
    }
    const parentSpec = c.parent_id ? categoryById.get(c.parent_id) : undefined;
    const parentKey = parentSpec?.key ?? null;
    const position = indexInParent.get(parentKey ?? "") ?? 0;
    indexInParent.set(parentKey ?? "", position + 1);
    const own = overwrites(c.permission_overwrites);
    const spec: ChannelSpec = {
      key: channelKeys.take(channelKey(parentSpec?.name ?? null, c.name), c.id),
      id: c.id,
      name: c.name,
      kind,
      type: c.type,
      parent: parentKey,
      position,
      synced: parentSpec !== undefined && sameOverwrites(own, parentSpec.overwrites),
      overwrites: own,
      ...channelFields(kind, c),
    };
    channels.push(spec);
    channelById.set(c.id, spec);
  }

  return {
    guildId: guild.id,
    guild: guildSettings(guild, channelById),
    roles,
    everyone,
    categories,
    channels,
    options: { warnUnmanaged: true },
    botReach: botReach(botUserId, botRoleIds, roleById, everyone),
    notes,
  };
}

const THREAD_TYPES = new Set<number>([
  ChannelType.AnnouncementThread,
  ChannelType.PublicThread,
  ChannelType.PrivateThread,
]);
const TYPE_LABELS = new Map<number, string>([
  [ChannelType.GuildDirectory, "directory"],
  [ChannelType.GuildMedia, "media"],
]);

function skipNote(c: RawGuildChannel): string {
  if (THREAD_TYPES.has(c.type)) return `skipped thread "${c.name}": threads are not managed`;
  const label = TYPE_LABELS.get(c.type) ?? `type ${c.type}`;
  return `skipped "${c.name}": ${label} channels are not supported yet`;
}

function channelFields(kind: ChannelKind, c: RawGuildChannel): Partial<ChannelSpec> {
  const fields: Partial<ChannelSpec> = {};
  if (kind === "text" || kind === "announcement" || kind === "forum") {
    fields.topic = c.topic ?? "";
  }
  if (kind !== "stage" && kind !== "voice") fields.nsfw = c.nsfw ?? false;
  else if (c.nsfw !== undefined) fields.nsfw = c.nsfw;
  if (kind !== "announcement") fields.slowmode = c.rate_limit_per_user ?? 0;
  if (kind === "voice" || kind === "stage") {
    fields.userLimit = c.user_limit ?? 0;
    if (c.bitrate !== undefined) fields.bitrate = c.bitrate;
  }
  return fields;
}

function guildSettings(guild: APIGuild, channels: Map<string, ChannelSpec>): GuildSettings {
  const settings: GuildSettings = {
    name: guild.name,
    verificationLevel: guild.verification_level,
    defaultNotifications: guild.default_message_notifications,
    explicitContentFilter: guild.explicit_content_filter,
  };
  if (guild.icon) settings.icon = guild.icon;
  if (AFK_TIMEOUTS.has(guild.afk_timeout)) {
    settings.afkTimeout = guild.afk_timeout as GuildSettings["afkTimeout"];
  }
  const system = guild.system_channel_id ? channels.get(guild.system_channel_id) : undefined;
  if (system) settings.systemChannel = system.key;
  const afk = guild.afk_channel_id ? channels.get(guild.afk_channel_id) : undefined;
  if (afk) settings.afkChannel = afk.key;
  return settings;
}

function botReach(
  userId: string,
  roleIds: readonly string[],
  roleById: Map<string, RoleSpec>,
  everyone: RoleSpec,
): BotReach {
  let highest: RoleSpec | undefined;
  let permissions = everyone.permissions ?? 0n;
  for (const id of roleIds) {
    const role = roleById.get(id);
    if (!role) continue;
    permissions |= role.permissions ?? 0n;
    if (!highest || role.position > highest.position) highest = role;
  }
  return {
    userId,
    roleIds: [...roleIds],
    highestPosition: highest?.position ?? 0,
    highestRoleName: highest?.name ?? EVERYONE,
    permissions,
  };
}
