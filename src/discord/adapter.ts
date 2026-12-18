import {
  DiscordAPIError,
  HTTPError,
  REST,
  type RequestData,
  type RouteLike,
} from "@discordjs/rest";
import {
  type APIChannel,
  type APIGuild,
  type APIGuildMember,
  type APIRole,
  type APIUser,
  type RESTGetAPICurrentUserGuildsResult,
  type RESTGetAPIGuildChannelsResult,
  type RESTPatchAPIChannelJSONBody,
  type RESTPatchAPIGuildChannelPositionsJSONBody,
  type RESTPatchAPIGuildJSONBody,
  type RESTPatchAPIGuildRoleJSONBody,
  type RESTPatchAPIGuildRolePositionsJSONBody,
  type RESTPostAPIGuildChannelJSONBody,
  type RESTPostAPIGuildRoleJSONBody,
  Routes,
} from "discord-api-types/v10";
import { notInServerError, ReachError } from "./errors.ts";
import type { CurrentApplication, DiscordPort } from "./port.ts";

/** Shown in the server's audit log for every change Disco Seed makes. */
export const AUDIT_REASON = "Disco Seed";

/** DiscordPort over the real Discord REST API (v10), via @discordjs/rest. */
export class DiscordAdapter implements DiscordPort {
  private readonly rest: REST;

  constructor(token: string, rest: REST = new REST({ version: "10" })) {
    this.rest = rest.setToken(token);
  }

  getCurrentApplication(): Promise<CurrentApplication> {
    return this.get(Routes.currentApplication());
  }

  getCurrentUser(): Promise<APIUser> {
    return this.get(Routes.user());
  }

  getCurrentUserGuilds(): Promise<RESTGetAPICurrentUserGuildsResult> {
    return this.get(Routes.userGuilds());
  }

  getGuild(guildId: string): Promise<APIGuild> {
    return this.get(Routes.guild(guildId), guildId);
  }

  getRoles(guildId: string): Promise<APIRole[]> {
    return this.get(Routes.guildRoles(guildId), guildId);
  }

  getChannels(guildId: string): Promise<RESTGetAPIGuildChannelsResult> {
    return this.get(Routes.guildChannels(guildId), guildId);
  }

  getMember(guildId: string, userId: string): Promise<APIGuildMember> {
    return this.get(Routes.guildMember(guildId, userId), guildId);
  }

  createRole(guildId: string, body: RESTPostAPIGuildRoleJSONBody): Promise<APIRole> {
    return this.write("post", Routes.guildRoles(guildId), body);
  }

  editRole(guildId: string, roleId: string, body: RESTPatchAPIGuildRoleJSONBody): Promise<APIRole> {
    return this.write("patch", Routes.guildRole(guildId, roleId), body);
  }

  setRolePositions(
    guildId: string,
    body: RESTPatchAPIGuildRolePositionsJSONBody,
  ): Promise<APIRole[]> {
    return this.write("patch", Routes.guildRoles(guildId), body);
  }

  async deleteRole(guildId: string, roleId: string): Promise<void> {
    await this.write("delete", Routes.guildRole(guildId, roleId), undefined);
  }

  createChannel(guildId: string, body: RESTPostAPIGuildChannelJSONBody): Promise<APIChannel> {
    return this.write("post", Routes.guildChannels(guildId), body);
  }

  editChannel(channelId: string, body: RESTPatchAPIChannelJSONBody): Promise<APIChannel> {
    return this.write("patch", Routes.channel(channelId), body);
  }

  async setChannelPositions(
    guildId: string,
    body: RESTPatchAPIGuildChannelPositionsJSONBody,
  ): Promise<void> {
    await this.write("patch", Routes.guildChannels(guildId), body);
  }

  async deleteChannel(channelId: string): Promise<void> {
    await this.write("delete", Routes.channel(channelId), undefined);
  }

  editGuild(guildId: string, body: RESTPatchAPIGuildJSONBody): Promise<APIGuild> {
    return this.write("patch", Routes.guild(guildId), body);
  }

  private async get<T>(route: RouteLike, guildId?: string): Promise<T> {
    try {
      return (await this.rest.get(route)) as T;
    } catch (err) {
      throw mapError(err, guildId);
    }
  }

  /**
   * Writes keep Discord's own error (e.g. 50013 Missing Permissions) instead of the
   * "bot is not in the server" hint: by the time apply writes, the server was readable.
   */
  private async write<T>(
    method: "post" | "patch" | "delete",
    route: RouteLike,
    body: unknown,
  ): Promise<T> {
    const options: RequestData = { reason: AUDIT_REASON };
    if (body !== undefined) options.body = body;
    try {
      return (await this.rest[method](route, options)) as T;
    } catch (err) {
      throw mapError(err);
    }
  }
}

/** Turns the errors a user can fix into ReachErrors; everything else passes through. */
export function mapError(err: unknown, guildId?: string): unknown {
  const status =
    err instanceof DiscordAPIError || err instanceof HTTPError ? err.status : undefined;
  if (status === 401) {
    return new ReachError(
      "Discord rejected the bot token",
      "Check DISCORD_BOT_TOKEN in your .env. If you reset the token in the Developer Portal, copy the new one.",
    );
  }
  if (guildId !== undefined && (status === 403 || status === 404)) {
    return notInServerError(guildId);
  }
  return err;
}
