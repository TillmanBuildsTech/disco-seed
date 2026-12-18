import type {
  APIChannel,
  APIGuild,
  APIGuildMember,
  APIRole,
  APIUser,
  RESTGetAPICurrentUserGuildsResult,
  RESTGetAPIGuildChannelsResult,
  RESTGetCurrentApplicationResult,
  RESTPatchAPIChannelJSONBody,
  RESTPatchAPIGuildChannelPositionsJSONBody,
  RESTPatchAPIGuildJSONBody,
  RESTPatchAPIGuildRoleJSONBody,
  RESTPatchAPIGuildRolePositionsJSONBody,
  RESTPostAPIGuildChannelJSONBody,
  RESTPostAPIGuildRoleJSONBody,
} from "discord-api-types/v10";

export type CurrentApplication = Pick<RESTGetCurrentApplicationResult, "id" | "name">;
export type CurrentUserGuild = RESTGetAPICurrentUserGuildsResult[number];

/**
 * Everything Disco Seed needs from Discord, in raw API v10 shapes. The real
 * implementation is DiscordAdapter; tests use an in-memory fake.
 *
 * Implementations throw ReachError when the token is rejected or the bot cannot
 * see the server.
 */
export interface DiscordPort {
  // --- reads (milestone 2) ---
  /** GET /oauth2/applications/@me */
  getCurrentApplication(): Promise<CurrentApplication>;
  /** GET /users/@me */
  getCurrentUser(): Promise<APIUser>;
  /** GET /users/@me/guilds */
  getCurrentUserGuilds(): Promise<RESTGetAPICurrentUserGuildsResult>;
  /** GET /guilds/{id} */
  getGuild(guildId: string): Promise<APIGuild>;
  /** GET /guilds/{id}/roles */
  getRoles(guildId: string): Promise<APIRole[]>;
  /** GET /guilds/{id}/channels */
  getChannels(guildId: string): Promise<RESTGetAPIGuildChannelsResult>;
  /** GET /guilds/{id}/members/{user} */
  getMember(guildId: string, userId: string): Promise<APIGuildMember>;

  // --- writes (used from milestone 3) ---
  createRole(guildId: string, body: RESTPostAPIGuildRoleJSONBody): Promise<APIRole>;
  editRole(guildId: string, roleId: string, body: RESTPatchAPIGuildRoleJSONBody): Promise<APIRole>;
  setRolePositions(
    guildId: string,
    body: RESTPatchAPIGuildRolePositionsJSONBody,
  ): Promise<APIRole[]>;
  deleteRole(guildId: string, roleId: string): Promise<void>;
  createChannel(guildId: string, body: RESTPostAPIGuildChannelJSONBody): Promise<APIChannel>;
  editChannel(channelId: string, body: RESTPatchAPIChannelJSONBody): Promise<APIChannel>;
  setChannelPositions(
    guildId: string,
    body: RESTPatchAPIGuildChannelPositionsJSONBody,
  ): Promise<void>;
  deleteChannel(channelId: string): Promise<void>;
  editGuild(guildId: string, body: RESTPatchAPIGuildJSONBody): Promise<APIGuild>;
}
