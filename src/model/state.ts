import type {
  ChannelType,
  GuildDefaultMessageNotifications,
  GuildExplicitContentFilter,
  GuildVerificationLevel,
} from "discord-api-types/v10";

/**
 * The desired state of a server, independent of YAML. The same shape will
 * describe the live server (fetched from Discord) so the two can be diffed.
 *
 * Keys are stable identifiers used to match desired and live objects:
 * - roles:      `role:<lowercase name>` (`role:@everyone` for the everyone role)
 * - categories: `cat:<lowercase name>`
 * - channels:   `chan:<lowercase category name or ''>/<lowercase name>`
 */
export interface ServerState {
  guild: GuildSettings;
  /** Managed roles, highest first. Excludes @everyone. */
  roles: RoleSpec[];
  /** The @everyone role, when the config sets its permissions. */
  everyone: RoleSpec | undefined;
  categories: CategorySpec[];
  /** Every channel, categorized or not, in config order. */
  channels: ChannelSpec[];
  options: StateOptions;
}

export interface StateOptions {
  warnUnmanaged: boolean;
}

export interface GuildSettings {
  name?: string;
  /** Path to the icon, resolved against the config file that set it. */
  icon?: string;
  verificationLevel?: GuildVerificationLevel;
  defaultNotifications?: GuildDefaultMessageNotifications;
  explicitContentFilter?: GuildExplicitContentFilter;
  /** Key of the system messages channel. */
  systemChannel?: string;
  /** Key of the AFK voice channel. */
  afkChannel?: string;
  afkTimeout?: 60 | 300 | 900 | 1800 | 3600;
}

export interface RoleSpec {
  key: string;
  name: string;
  /** Discord role position: higher is more powerful. @everyone is 0. */
  position: number;
  /** RGB integer; undefined leaves the color alone. */
  color?: number;
  hoist?: boolean;
  mentionable?: boolean;
  /** undefined leaves the role's permissions alone. */
  permissions?: bigint;
  /** Previous name, used to rename instead of recreate. */
  was?: string;
}

export type OverwriteTarget =
  { type: "role"; key: string; name: string } | { type: "member"; id: string };

export interface OverwriteSpec {
  target: OverwriteTarget;
  allow: bigint;
  deny: bigint;
}

export interface CategorySpec {
  key: string;
  name: string;
  position: number;
  overwrites: OverwriteSpec[];
  was?: string;
}

export type ChannelKind = "text" | "voice" | "announcement" | "stage" | "forum";

export interface ChannelSpec {
  key: string;
  name: string;
  kind: ChannelKind;
  type: ChannelType;
  /** Key of the parent category, or null when uncategorized. */
  parent: string | null;
  /** Position within the parent (or among uncategorized channels). */
  position: number;
  /** True when the channel inherits its category's overwrites. */
  synced: boolean;
  /** Effective overwrites: the category's when synced, otherwise the channel's own. */
  overwrites: OverwriteSpec[];
  topic?: string;
  nsfw?: boolean;
  slowmode?: number;
  userLimit?: number;
  bitrate?: number;
  was?: string;
}

export const roleKey = (name: string): string => `role:${name.toLowerCase()}`;
export const categoryKey = (name: string): string => `cat:${name.toLowerCase()}`;
export const channelKey = (category: string | null, name: string): string =>
  `chan:${(category ?? "").toLowerCase()}/${name.toLowerCase()}`;
export const EVERYONE = "@everyone";
export const EVERYONE_KEY = roleKey(EVERYONE);
