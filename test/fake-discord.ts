import {
  type APIChannel,
  type APIGuild,
  type APIGuildMember,
  type APIOverwrite,
  type APIRole,
  type APIUser,
  ChannelType,
  GuildDefaultMessageNotifications,
  GuildExplicitContentFilter,
  GuildVerificationLevel,
  OverwriteType,
  type RESTGetAPICurrentUserGuildsResult,
  type RESTGetAPIGuildChannelsResult,
  type RESTPatchAPIChannelJSONBody,
  type RESTPatchAPIGuildChannelPositionsJSONBody,
  type RESTPatchAPIGuildJSONBody,
  type RESTPatchAPIGuildRoleJSONBody,
  type RESTPatchAPIGuildRolePositionsJSONBody,
  type RESTPostAPIGuildChannelJSONBody,
  type RESTPostAPIGuildRoleJSONBody,
} from "discord-api-types/v10";
import { notInServerError, ReachError } from "../src/discord/errors.ts";
import type { CurrentApplication, DiscordPort } from "../src/discord/port.ts";
import type { RawGuildChannel } from "../src/discord/reader.ts";
import { permissionCodec } from "../src/model/permissions.ts";
import { EVERYONE_KEY, type OverwriteSpec, type ServerState } from "../src/model/state.ts";

export interface FakeGuild {
  guild: APIGuild;
  roles: APIRole[];
  channels: RawGuildChannel[];
  members: Map<string, APIGuildMember>;
}

export const BOT_USER_ID = "900000000000000001";
export const APP_ID = "900000000000000001";

/** Permissions Discord gives @everyone on a new server (a representative subset). */
export const DEFAULT_EVERYONE = permissionCodec.encode([
  "create_instant_invite",
  "change_nickname",
  "view_channel",
  "send_messages",
  "embed_links",
  "attach_files",
  "add_reactions",
  "use_external_emojis",
  "read_message_history",
  "connect",
  "speak",
  "use_vad",
  "stream",
]);

/**
 * In-memory Discord for tests. Seed guilds with `addGuild`/`freshServer`; reads return
 * copies, writes mutate the store and are recorded in `writes`.
 */
export class FakeDiscord implements DiscordPort {
  readonly guilds = new Map<string, FakeGuild>();
  readonly writes: string[] = [];
  application: CurrentApplication = { id: APP_ID, name: "Disco Seed" };
  botUser: APIUser = {
    id: BOT_USER_ID,
    username: "Disco Seed",
    discriminator: "0000",
    global_name: null,
    avatar: null,
    bot: true,
  };
  /** Set to false to simulate a rejected token (401). */
  tokenValid = true;
  /** Called before every write runs (after failOnWrite has had its say). */
  onWrite: ((label: string) => void) | undefined;
  /** Every body sent to setRolePositions, for assertions. */
  readonly rolePositionCalls: RESTPatchAPIGuildRolePositionsJSONBody[] = [];
  private nextId = 100000000000000000n;
  private writeCount = 0;
  private failAt = 0;
  private failError: Error | undefined;

  id(): string {
    this.nextId += 1n;
    return this.nextId.toString();
  }

  /**
   * A server as Discord creates it: @everyone, the bot's managed role, category "Text
   * Channels" with #general, and category "Voice Channels" with the "General" voice channel.
   */
  freshServer(name = "My Server"): string {
    const guildId = this.id();
    const botRole = this.role(guildId, {
      name: "Disco Seed",
      position: 1,
      managed: true,
      permissions: 8n,
    });
    const text = this.channel({
      name: "Text Channels",
      type: ChannelType.GuildCategory,
      position: 0,
    });
    const general = this.channel({
      name: "general",
      type: ChannelType.GuildText,
      position: 0,
      parent_id: text.id,
      topic: null,
      nsfw: false,
      rate_limit_per_user: 0,
    });
    const voice = this.channel({
      name: "Voice Channels",
      type: ChannelType.GuildCategory,
      position: 1,
    });
    const generalVoice = this.channel({
      name: "General",
      type: ChannelType.GuildVoice,
      position: 0,
      parent_id: voice.id,
      bitrate: 64000,
      user_limit: 0,
      rate_limit_per_user: 0,
    });
    this.addGuild({
      guild: makeGuild(guildId, name, { system_channel_id: general.id }),
      roles: [
        this.role(guildId, {
          id: guildId,
          name: "@everyone",
          position: 0,
          permissions: DEFAULT_EVERYONE,
        }),
        botRole,
      ],
      channels: [text, general, voice, generalVoice],
      members: new Map([[BOT_USER_ID, member(BOT_USER_ID, [botRole.id])]]),
    });
    return guildId;
  }

  addGuild(g: FakeGuild): void {
    this.guilds.set(g.guild.id, g);
  }

  /** Builds an APIRole with defaults. */
  role(
    _guildId: string,
    r: {
      id?: string;
      name: string;
      position: number;
      permissions?: bigint;
      color?: number;
      hoist?: boolean;
      mentionable?: boolean;
      managed?: boolean;
    },
  ): APIRole {
    const color = r.color ?? 0;
    return {
      id: r.id ?? this.id(),
      name: r.name,
      color,
      colors: { primary_color: color, secondary_color: null, tertiary_color: null },
      hoist: r.hoist ?? false,
      position: r.position,
      permissions: (r.permissions ?? 0n).toString(),
      managed: r.managed ?? false,
      mentionable: r.mentionable ?? false,
      flags: 0,
    };
  }

  /** Builds a raw guild channel with defaults. */
  channel(c: Omit<RawGuildChannel, "id"> & { id?: string }): RawGuildChannel {
    return { permission_overwrites: [], parent_id: null, ...c, id: c.id ?? this.id() };
  }

  // --- DiscordPort reads ---

  async getCurrentApplication(): Promise<CurrentApplication> {
    this.auth();
    return { ...this.application };
  }

  async getCurrentUser(): Promise<APIUser> {
    this.auth();
    return { ...this.botUser };
  }

  async getCurrentUserGuilds(): Promise<RESTGetAPICurrentUserGuildsResult> {
    this.auth();
    return [...this.guilds.values()].map((g) => ({
      id: g.guild.id,
      name: g.guild.name,
      icon: null,
      banner: null,
      owner: false,
      permissions: "8",
      features: [],
    }));
  }

  async getGuild(guildId: string): Promise<APIGuild> {
    return structuredClone(this.store(guildId).guild);
  }

  async getRoles(guildId: string): Promise<APIRole[]> {
    return structuredClone(this.store(guildId).roles);
  }

  async getChannels(guildId: string): Promise<RESTGetAPIGuildChannelsResult> {
    return structuredClone(
      this.store(guildId).channels,
    ) as unknown as RESTGetAPIGuildChannelsResult;
  }

  async getMember(guildId: string, userId: string): Promise<APIGuildMember> {
    const m = this.store(guildId).members.get(userId);
    if (!m) throw new Error(`unknown member ${userId}`);
    return structuredClone(m);
  }

  // --- DiscordPort writes ---
  //
  // Writes behave like Discord where apply depends on it: new roles appear at position 1
  // (just above @everyone) and push the others up; new channels go to the bottom of their
  // category and inherit its overwrites unless given their own; text channel names are
  // slugified; the bot cannot edit or move roles at or above its own highest role.

  /** Makes the `n`-th write from now (1 = the next one) throw `error` instead of running. */
  failOnWrite(n: number, error: Error = missingPermissions()): void {
    this.failAt = this.writeCount + n;
    this.failError = error;
  }

  async createRole(guildId: string, body: RESTPostAPIGuildRoleJSONBody): Promise<APIRole> {
    const g = this.store(guildId);
    this.beginWrite(`createRole ${body.name}`);
    for (const r of g.roles) if (r.id !== guildId) r.position += 1;
    const everyone = g.roles.find((r) => r.id === guildId);
    const role = this.role(guildId, {
      name: body.name ?? "new role",
      position: 1,
      // Like Discord: a role created without permissions gets @everyone's.
      permissions: BigInt(body.permissions ?? everyone?.permissions ?? "0"),
      color: body.color ?? 0,
      hoist: body.hoist ?? false,
      mentionable: body.mentionable ?? false,
    });
    g.roles.push(role);
    return structuredClone(role);
  }

  async editRole(
    guildId: string,
    roleId: string,
    body: RESTPatchAPIGuildRoleJSONBody,
  ): Promise<APIRole> {
    const g = this.store(guildId);
    const role = g.roles.find((r) => r.id === roleId);
    if (!role) throw apiError("Unknown Role", 10011, 404);
    this.beginWrite(`editRole ${role.name}`);
    if (roleId !== guildId && role.position >= this.botTop(g)) throw missingPermissions();
    if (body.name != null) role.name = body.name;
    if (body.permissions != null) role.permissions = body.permissions;
    if (body.color != null) {
      role.color = body.color;
      role.colors = { primary_color: body.color, secondary_color: null, tertiary_color: null };
    }
    if (body.hoist != null) role.hoist = body.hoist;
    if (body.mentionable != null) role.mentionable = body.mentionable;
    return structuredClone(role);
  }

  async setRolePositions(
    guildId: string,
    body: RESTPatchAPIGuildRolePositionsJSONBody,
  ): Promise<APIRole[]> {
    const g = this.store(guildId);
    this.beginWrite("setRolePositions");
    const top = this.botTop(g);
    for (const { id, position } of body) {
      const role = g.roles.find((r) => r.id === id);
      if (!role) throw apiError("Unknown Role", 10011, 404);
      if (id === guildId || role.position >= top || (position ?? 0) >= top) {
        throw missingPermissions();
      }
    }
    for (const { id, position } of body) {
      const role = g.roles.find((r) => r.id === id);
      if (role && position != null) role.position = position;
    }
    this.rolePositionCalls.push(structuredClone(body));
    return structuredClone(g.roles);
  }

  async deleteRole(guildId: string, roleId: string): Promise<void> {
    const g = this.store(guildId);
    this.beginWrite(`deleteRole ${roleId}`);
    g.roles = g.roles.filter((r) => r.id !== roleId);
  }

  async createChannel(guildId: string, body: RESTPostAPIGuildChannelJSONBody): Promise<APIChannel> {
    const g = this.store(guildId);
    this.beginWrite(`createChannel ${body.name}`);
    const b = body as RESTPostAPIGuildChannelJSONBody & Partial<RawGuildChannel>;
    const type = (b.type ?? ChannelType.GuildText) as ChannelType;
    const isCategory = type === ChannelType.GuildCategory;
    const parentId = isCategory ? null : (b.parent_id ?? null);
    const parent = parentId ? g.channels.find((c) => c.id === parentId) : undefined;
    if (parentId && !parent) throw apiError("Invalid Form Body", 50035, 400);
    const siblings = g.channels.filter((c) =>
      isCategory ? c.type === ChannelType.GuildCategory : (c.parent_id ?? null) === parentId,
    );
    const bottom = Math.max(-1, ...siblings.map((c) => c.position ?? 0)) + 1;
    const overwrites =
      b.permission_overwrites ?? (parent ? structuredClone(parent.permission_overwrites) : []);
    const channel = this.channel({
      name: SLUG_TYPES.has(type) ? slug(b.name) : b.name,
      type,
      position: b.position ?? bottom,
      parent_id: parentId,
      permission_overwrites: normalizeOverwrites(overwrites ?? []),
      ...(b.topic !== undefined ? { topic: b.topic } : {}),
      ...(b.nsfw !== undefined ? { nsfw: b.nsfw } : {}),
      ...(b.rate_limit_per_user !== undefined
        ? { rate_limit_per_user: b.rate_limit_per_user }
        : {}),
      ...(b.user_limit !== undefined ? { user_limit: b.user_limit } : {}),
      ...(b.bitrate !== undefined
        ? { bitrate: b.bitrate }
        : type === ChannelType.GuildVoice || type === ChannelType.GuildStageVoice
          ? { bitrate: 64000 }
          : {}),
    } as RawGuildChannel);
    g.channels.push(channel);
    return structuredClone(channel) as unknown as APIChannel;
  }

  async editChannel(channelId: string, body: RESTPatchAPIChannelJSONBody): Promise<APIChannel> {
    const channel = this.findChannel(channelId);
    this.beginWrite(`editChannel ${channel.name}`);
    const { permission_overwrites, name, ...rest } = body as RESTPatchAPIChannelJSONBody & {
      permission_overwrites?: APIOverwrite[];
    };
    Object.assign(channel, rest);
    if (name != null) channel.name = SLUG_TYPES.has(channel.type) ? slug(name) : name;
    if (permission_overwrites) {
      channel.permission_overwrites = normalizeOverwrites(permission_overwrites);
    }
    return structuredClone(channel) as unknown as APIChannel;
  }

  async setChannelPositions(
    guildId: string,
    body: RESTPatchAPIGuildChannelPositionsJSONBody,
  ): Promise<void> {
    const g = this.store(guildId);
    this.beginWrite("setChannelPositions");
    for (const { id, position } of body) {
      const channel = g.channels.find((c) => c.id === id);
      if (!channel) throw apiError("Unknown Channel", 10003, 404);
      if (position != null) channel.position = position;
    }
  }

  async deleteChannel(channelId: string): Promise<void> {
    this.beginWrite(`deleteChannel ${channelId}`);
    for (const g of this.guilds.values()) g.channels = g.channels.filter((c) => c.id !== channelId);
  }

  async editGuild(guildId: string, body: RESTPatchAPIGuildJSONBody): Promise<APIGuild> {
    const g = this.store(guildId);
    this.beginWrite("editGuild");
    for (const key of ["system_channel_id", "afk_channel_id"] as const) {
      const id = body[key];
      if (id && !g.channels.some((c) => c.id === id)) throw apiError("Invalid Form Body", 50035);
    }
    Object.assign(g.guild, body);
    return structuredClone(g.guild);
  }

  // --- helpers ---

  /** Counts a write, records it and throws when failOnWrite asked for this one. */
  private beginWrite(label: string): void {
    this.writeCount += 1;
    if (this.writeCount === this.failAt && this.failError) {
      const err = this.failError;
      this.failError = undefined;
      throw err;
    }
    this.onWrite?.(label);
    this.writes.push(label);
  }

  /** Position of the bot's highest role. */
  private botTop(g: FakeGuild): number {
    const ids = g.members.get(this.botUser.id)?.roles ?? [];
    return Math.max(0, ...g.roles.filter((r) => ids.includes(r.id)).map((r) => r.position));
  }

  private auth(): void {
    if (!this.tokenValid) throw new ReachError("Discord rejected the bot token");
  }

  private store(guildId: string): FakeGuild {
    this.auth();
    const g = this.guilds.get(guildId);
    if (!g) throw notInServerError(guildId);
    return g;
  }

  private findChannel(channelId: string): RawGuildChannel {
    this.auth();
    for (const g of this.guilds.values()) {
      const c = g.channels.find((ch) => ch.id === channelId);
      if (c) return c;
    }
    throw new Error(`unknown channel ${channelId}`);
  }
}

const SLUG_TYPES = new Set<ChannelType>([
  ChannelType.GuildText,
  ChannelType.GuildAnnouncement,
  ChannelType.GuildForum,
]);

/** Discord lowercases text channel names and turns spaces into dashes. */
function slug(name: string): string {
  return name.trim().toLowerCase().replace(/ +/g, "-");
}

function normalizeOverwrites(
  list: ReadonlyArray<{ id: string; type: number; allow?: string | null; deny?: string | null }>,
): APIOverwrite[] {
  return list.map((o) => ({
    id: o.id,
    type: o.type as OverwriteType,
    allow: String(o.allow ?? "0"),
    deny: String(o.deny ?? "0"),
  }));
}

/** An error shaped like @discordjs/rest's DiscordAPIError. */
export function apiError(message: string, code: number, status = 400): Error {
  return Object.assign(new Error(message), { name: "DiscordAPIError", code, status });
}

export function missingPermissions(): Error {
  return apiError("Missing Permissions", 50013, 403);
}

export function makeGuild(id: string, name: string, extra: Partial<APIGuild> = {}): APIGuild {
  return {
    id,
    name,
    icon: null,
    splash: null,
    discovery_splash: null,
    owner_id: "1",
    region: "",
    afk_channel_id: null,
    afk_timeout: 300,
    verification_level: GuildVerificationLevel.None,
    default_message_notifications: GuildDefaultMessageNotifications.OnlyMentions,
    explicit_content_filter: GuildExplicitContentFilter.Disabled,
    roles: [],
    emojis: [],
    features: [],
    mfa_level: 0,
    application_id: null,
    system_channel_id: null,
    system_channel_flags: 0,
    rules_channel_id: null,
    vanity_url_code: null,
    description: null,
    banner: null,
    premium_tier: 0,
    preferred_locale: "en-US",
    public_updates_channel_id: null,
    nsfw_level: 0,
    stickers: [],
    premium_progress_bar_enabled: false,
    hub_type: null,
    safety_alerts_channel_id: null,
    incidents_data: null,
    ...extra,
  } as APIGuild;
}

export function member(userId: string, roles: string[]): APIGuildMember {
  return {
    user: { id: userId, username: "bot", discriminator: "0000", global_name: null, avatar: null },
    roles,
    joined_at: "2026-01-01T00:00:00.000Z",
    deaf: false,
    mute: false,
    flags: 0,
  } as APIGuildMember;
}

/**
 * Test helper: makes the fake server match `desired` by writing through the port,
 * the way `apply` will. Roles are placed below the bot's role.
 */
export async function applyState(
  fake: FakeDiscord,
  guildId: string,
  desired: ServerState,
): Promise<void> {
  const roleIds = new Map<string, string>([[EVERYONE_KEY, guildId]]);
  for (const role of desired.roles) {
    const created = await fake.createRole(guildId, {
      name: role.name,
      color: role.color ?? 0,
      hoist: role.hoist ?? false,
      mentionable: role.mentionable ?? false,
      permissions: (role.permissions ?? 0n).toString(),
    });
    roleIds.set(role.key, created.id);
  }
  const g = fake.guilds.get(guildId) as FakeGuild;
  const botRoleIds = g.members.get(BOT_USER_ID)?.roles ?? [];
  // Set up by hand (an owner dragging roles), so the bot's own role can move too.
  for (const role of g.roles) {
    const wanted = desired.roles.find((r) => roleIds.get(r.key) === role.id);
    if (wanted) role.position = wanted.position;
    else if (botRoleIds.includes(role.id)) role.position = desired.roles.length + 1;
  }
  if (desired.everyone?.permissions !== undefined) {
    await fake.editRole(guildId, guildId, { permissions: desired.everyone.permissions.toString() });
  }

  const toApi = (overwrites: OverwriteSpec[]): APIOverwrite[] =>
    overwrites.map((o) => ({
      id: o.target.type === "role" ? (roleIds.get(o.target.key) as string) : o.target.id,
      type: o.target.type === "role" ? OverwriteType.Role : OverwriteType.Member,
      allow: o.allow.toString(),
      deny: o.deny.toString(),
    }));

  const base = g.channels.length;
  const categoryIds = new Map<string, string>();
  for (const cat of desired.categories) {
    const created = await fake.createChannel(guildId, {
      name: cat.name,
      type: ChannelType.GuildCategory,
      position: base + cat.position,
      permission_overwrites: toApi(cat.overwrites),
    });
    categoryIds.set(cat.key, created.id);
  }
  const channelIds = new Map<string, string>();
  for (const ch of desired.channels) {
    const created = await fake.createChannel(guildId, {
      name: ch.name,
      type: ch.type,
      position: ch.position,
      parent_id: ch.parent === null ? null : (categoryIds.get(ch.parent) ?? null),
      permission_overwrites: toApi(ch.overwrites),
      ...(ch.topic !== undefined ? { topic: ch.topic } : {}),
      ...(ch.nsfw !== undefined ? { nsfw: ch.nsfw } : {}),
      ...(ch.slowmode !== undefined ? { rate_limit_per_user: ch.slowmode } : {}),
      ...(ch.userLimit !== undefined ? { user_limit: ch.userLimit } : {}),
      ...(ch.bitrate !== undefined ? { bitrate: ch.bitrate } : {}),
    } as RESTPostAPIGuildChannelJSONBody);
    channelIds.set(ch.key, created.id);
  }

  const guild = desired.guild;
  await fake.editGuild(guildId, {
    ...(guild.name !== undefined ? { name: guild.name } : {}),
    ...(guild.verificationLevel !== undefined
      ? { verification_level: guild.verificationLevel }
      : {}),
    ...(guild.defaultNotifications !== undefined
      ? { default_message_notifications: guild.defaultNotifications }
      : {}),
    ...(guild.explicitContentFilter !== undefined
      ? { explicit_content_filter: guild.explicitContentFilter }
      : {}),
    ...(guild.afkTimeout !== undefined ? { afk_timeout: guild.afkTimeout } : {}),
    ...(guild.systemChannel !== undefined
      ? { system_channel_id: channelIds.get(guild.systemChannel) ?? null }
      : {}),
    ...(guild.afkChannel !== undefined
      ? { afk_channel_id: channelIds.get(guild.afkChannel) ?? null }
      : {}),
  });
}
