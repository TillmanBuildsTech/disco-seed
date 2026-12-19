import path from "node:path";
import {
  ChannelType,
  GuildDefaultMessageNotifications,
  GuildExplicitContentFilter,
  GuildVerificationLevel,
} from "discord-api-types/v10";
import { didYouMean, type Issue, IssueCollector, type SourceLocation } from "../config/errors.ts";
import type { LoadedConfig } from "../config/loader.ts";
import { PRESET_PREFIX, type PresetRegistry } from "../config/presets.ts";
import type { RawChannel, RawConfig, RawOverwrites, RawPermissionList } from "../config/schema.ts";
import { SNOWFLAKE_PATTERN } from "../config/schema.ts";
import { type PermissionCodec, permissionCodec } from "./permissions.ts";
import {
  type CategorySpec,
  type ChannelKind,
  type ChannelSpec,
  categoryKey,
  channelKey,
  EVERYONE,
  EVERYONE_KEY,
  type GuildSettings,
  type OverwriteSpec,
  type RoleSpec,
  roleKey,
  type ServerState,
} from "./state.ts";

type Path = readonly (string | number)[];

export type NormalizeInput = Pick<LoadedConfig, "config" | "locate" | "locateKey">;

export interface NormalizeResult {
  state: ServerState;
  warnings: Issue[];
}

export const CHANNEL_TYPES: Record<ChannelKind, ChannelType> = {
  text: ChannelType.GuildText,
  voice: ChannelType.GuildVoice,
  announcement: ChannelType.GuildAnnouncement,
  stage: ChannelType.GuildStageVoice,
  forum: ChannelType.GuildForum,
};

export const VERIFICATION: Record<string, GuildVerificationLevel> = {
  none: GuildVerificationLevel.None,
  low: GuildVerificationLevel.Low,
  medium: GuildVerificationLevel.Medium,
  high: GuildVerificationLevel.High,
  very_high: GuildVerificationLevel.VeryHigh,
};

export const NOTIFICATIONS: Record<string, GuildDefaultMessageNotifications> = {
  all: GuildDefaultMessageNotifications.AllMessages,
  mentions: GuildDefaultMessageNotifications.OnlyMentions,
};

export const CONTENT_FILTER: Record<string, GuildExplicitContentFilter> = {
  disabled: GuildExplicitContentFilter.Disabled,
  members_without_roles: GuildExplicitContentFilter.MembersWithoutRoles,
  all_members: GuildExplicitContentFilter.AllMembers,
};

/** Channel kinds whose names Discord lowercases and slugifies. */
const SLUG_KINDS = new Set<ChannelKind>(["text", "announcement", "forum"]);
const VOICE_KINDS = new Set<ChannelKind>(["voice", "stage"]);
const TOPIC_KINDS = new Set<ChannelKind>(["text", "announcement", "forum"]);

const where = (loc: SourceLocation): string => `${path.basename(loc.file)}:${loc.line}:${loc.col}`;

/**
 * Turns a validated RawConfig into the desired ServerState: expands presets,
 * encodes permissions, applies `private` and `sync`, assigns keys and positions,
 * and checks every cross-reference. Collects all errors before throwing.
 */
export class Normalizer {
  private readonly presets: PresetRegistry;
  private readonly codec: PermissionCodec;

  constructor(presets: PresetRegistry, codec: PermissionCodec = permissionCodec) {
    this.presets = presets;
    this.codec = codec;
  }

  normalize(input: NormalizeInput): NormalizeResult {
    return new NormalizeRun(input, this.presets, this.codec).run();
  }
}

class NormalizeRun {
  private readonly issues = new IssueCollector();
  private readonly config: RawConfig;
  private readonly input: NormalizeInput;
  private readonly presets: PresetRegistry;
  private readonly codec: PermissionCodec;
  /** lowercase role name -> canonical name, for overwrite targets. */
  private readonly roleNames = new Map<string, string>();

  constructor(input: NormalizeInput, presets: PresetRegistry, codec: PermissionCodec) {
    this.input = input;
    this.config = input.config;
    this.presets = presets;
    this.codec = codec;
  }

  run(): NormalizeResult {
    const { roles, everyone } = this.roles();
    const categories: CategorySpec[] = [];
    const channels: ChannelSpec[] = [];
    const seenCategories = new Map<string, SourceLocation>();

    this.config.categories.forEach((raw, i) => {
      const at = ["categories", i] as const;
      const key = categoryKey(raw.name);
      this.checkUnique(
        seenCategories,
        raw.name.toLowerCase(),
        [...at, "name"],
        `category "${raw.name}"`,
      );
      const overwrites = this.overwrites(raw.overwrites, [...at, "overwrites"]);
      if (raw.private) this.makePrivate(overwrites, raw.overwrites, [...at, "private"]);
      categories.push({ key, name: raw.name, position: i, overwrites, ...opt("was", raw.was) });

      const seenChannels = new Map<string, SourceLocation>();
      raw.channels.forEach((channel, j) => {
        channels.push(
          this.channel(channel, [...at, "channels", j], raw.name, j, overwrites, seenChannels),
        );
      });
    });

    const seenLoose = new Map<string, SourceLocation>();
    this.config.channels.forEach((channel, j) => {
      channels.push(this.channel(channel, ["channels", j], null, j, null, seenLoose));
    });

    const guild = this.guild(channels);
    this.issues.throwIfErrors();
    return {
      state: {
        guild,
        roles,
        everyone,
        categories,
        channels,
        options: { warnUnmanaged: this.config.options.warn_unmanaged },
      },
      warnings: this.issues.warnings,
    };
  }

  private roles(): { roles: RoleSpec[]; everyone: RoleSpec | undefined } {
    const seen = new Map<string, SourceLocation>();
    // Register names first so overwrites can reference any role.
    for (const role of this.config.roles) {
      if (!this.roleNames.has(role.name.toLowerCase())) {
        this.roleNames.set(role.name.toLowerCase(), role.name);
      }
    }
    const managed = this.config.roles.filter((r) => r.name.toLowerCase() !== EVERYONE);
    const roles: RoleSpec[] = [];
    let everyone: RoleSpec | undefined;

    this.config.roles.forEach((raw, i) => {
      const at = ["roles", i] as const;
      const lower = raw.name.toLowerCase();
      this.checkUnique(seen, lower, [...at, "name"], `role "${raw.name}"`);
      const permissions =
        raw.permissions === undefined
          ? undefined
          : this.permissions(raw.permissions, [...at, "permissions"]);

      if (lower === EVERYONE) {
        for (const field of ["color", "hoist", "mentionable", "was"] as const) {
          if (raw[field] !== undefined) {
            this.issues.error(
              this.input.locateKey(at, field),
              `the @everyone role cannot set "${field}"; only its permissions are managed`,
            );
          }
        }
        everyone = {
          key: EVERYONE_KEY,
          name: EVERYONE,
          position: 0,
          ...opt("permissions", permissions),
        };
        return;
      }
      if (lower === "@here") {
        this.issues.error(this.input.locate([...at, "name"]), `"@here" is not a valid role name`);
      }
      const position = managed.length - managed.indexOf(raw);
      roles.push({
        key: roleKey(raw.name),
        name: raw.name,
        position,
        ...opt("color", parseColor(raw.color)),
        ...opt("hoist", raw.hoist),
        ...opt("mentionable", raw.mentionable),
        ...opt("permissions", permissions),
        ...opt("was", raw.was),
      });
    });
    return { roles, everyone };
  }

  private channel(
    raw: RawChannel,
    at: Path,
    category: string | null,
    position: number,
    categoryOverwrites: OverwriteSpec[] | null,
    seen: Map<string, SourceLocation>,
  ): ChannelSpec {
    const kind = raw.type;
    const scope = category === null ? "outside any category" : `in category "${category}"`;
    this.checkUnique(
      seen,
      raw.name.toLowerCase(),
      [...at, "name"],
      `channel "${raw.name}" ${scope}`,
    );

    // Discord lowercases these names and turns spaces into dashes; anything else it keeps,
    // including emoji, accents and other scripts.
    if (SLUG_KINDS.has(kind) && (raw.name !== raw.name.toLowerCase() || / /.test(raw.name))) {
      const slug = raw.name.trim().toLowerCase().replace(/ +/g, "-");
      this.issues.error(
        this.input.locate([...at, "name"]),
        `${kind} channel names must be lowercase with no spaces; Discord would rename "${raw.name}" to "${slug}" (use name: ${slug})`,
      );
    }
    for (const field of ["user_limit", "bitrate"] as const) {
      if (raw[field] !== undefined && !VOICE_KINDS.has(kind)) {
        this.issues.error(
          this.input.locateKey(at, field),
          `${field} only applies to voice and stage channels, not ${kind}`,
        );
      }
    }
    if (raw.topic !== undefined && !TOPIC_KINDS.has(kind)) {
      this.issues.error(
        this.input.locateKey(at, "topic"),
        `topic only applies to text, announcement and forum channels, not ${kind}`,
      );
    }
    if (raw.slowmode !== undefined && kind === "announcement") {
      this.issues.error(
        this.input.locateKey(at, "slowmode"),
        "announcement channels do not support slowmode",
      );
    }
    if (kind === "announcement" || kind === "stage") {
      this.issues.warn(
        this.input.locateKey(at, "type"),
        `${kind} channels need the server's Community feature enabled`,
      );
    }

    const ownOverwrites = raw.overwrites ?? {};
    const hasOwn = Object.keys(ownOverwrites).length > 0;
    // Uncategorized channels have nothing to sync with, so they always use their own overwrites.
    const synced = categoryOverwrites !== null && raw.sync !== false;
    if (synced && hasOwn) {
      this.issues.error(
        this.input.locateKey(at, "overwrites"),
        "channel overwrites are ignored while the channel syncs with its category; set sync: false to use channel overwrites",
      );
    }
    const overwrites =
      synced && categoryOverwrites
        ? categoryOverwrites.map((o) => ({ ...o }))
        : this.overwrites(ownOverwrites, [...at, "overwrites"]);

    return {
      key: channelKey(category, raw.name),
      name: raw.name,
      kind,
      type: CHANNEL_TYPES[kind],
      parent: category === null ? null : categoryKey(category),
      position,
      synced,
      overwrites,
      ...opt("topic", raw.topic),
      ...opt("nsfw", raw.nsfw),
      ...opt("slowmode", raw.slowmode),
      ...opt("userLimit", raw.user_limit),
      ...opt("bitrate", raw.bitrate),
      ...opt("was", raw.was),
    };
  }

  private guild(channels: ChannelSpec[]): GuildSettings {
    const server = this.config.server;
    const guild: GuildSettings = {};
    if (server.name !== undefined) guild.name = server.name;
    if (server.icon !== undefined) {
      const from = this.input.locate(["server", "icon"]).file;
      guild.icon = path.resolve(path.dirname(from), server.icon);
    }
    if (server.verification_level)
      guild.verificationLevel = VERIFICATION[server.verification_level];
    if (server.default_notifications) {
      guild.defaultNotifications = NOTIFICATIONS[server.default_notifications];
    }
    if (server.explicit_content_filter) {
      guild.explicitContentFilter = CONTENT_FILTER[server.explicit_content_filter];
    }
    if (server.afk_timeout !== undefined) guild.afkTimeout = server.afk_timeout;

    const system = this.channelRef(channels, "system_channel", new Set(["text"]), "a text");
    if (system) guild.systemChannel = system;
    const afk = this.channelRef(channels, "afk_channel", new Set(["voice"]), "a voice");
    if (afk) guild.afkChannel = afk;
    return guild;
  }

  private channelRef(
    channels: ChannelSpec[],
    field: "system_channel" | "afk_channel",
    kinds: Set<ChannelKind>,
    article: string,
  ): string | undefined {
    const name = this.config.server[field];
    if (name === undefined) return undefined;
    const loc = this.input.locate(["server", field]);
    const matches = channels.filter((c) => c.name.toLowerCase() === name.toLowerCase());
    const first = matches[0];
    if (!first) {
      const names = channels.filter((c) => kinds.has(c.kind)).map((c) => c.name);
      this.issues.error(
        loc,
        `${field} "${name}" does not match any channel${didYouMean(name, names)}`,
      );
      return undefined;
    }
    const ofKind = matches.filter((c) => kinds.has(c.kind));
    if (ofKind.length === 0) {
      this.issues.error(loc, `${field} "${name}" must be ${article} channel, not ${first.kind}`);
      return undefined;
    }
    if (ofKind.length > 1) {
      this.issues.error(
        loc,
        `${field} "${name}" is ambiguous: ${ofKind.length} channels share that name; rename one`,
      );
      return undefined;
    }
    return ofKind[0]?.key;
  }

  private overwrites(raw: RawOverwrites | undefined, at: Path): OverwriteSpec[] {
    const out: OverwriteSpec[] = [];
    if (!raw) return out;
    const seen = new Map<string, string>();
    for (const [target, value] of Object.entries(raw)) {
      const keyLoc = this.input.locateKey(at, target);
      const resolved = this.target(target, keyLoc);
      if (!resolved) continue;
      const id = resolved.type === "role" ? resolved.key : `user:${resolved.id}`;
      const dup = seen.get(id);
      if (dup !== undefined) {
        this.issues.error(keyLoc, `overwrite target "${target}" is the same as "${dup}"`);
        continue;
      }
      seen.set(id, target);
      const allow =
        value.allow === undefined ? 0n : this.permissions(value.allow, [...at, target, "allow"]);
      const deny =
        value.deny === undefined ? 0n : this.permissions(value.deny, [...at, target, "deny"]);
      const both = allow & deny;
      if (both) {
        this.issues.error(
          keyLoc,
          `overwrite for "${target}" both allows and denies: ${this.codec.decode(both).join(", ")}`,
        );
      }
      out.push({ target: resolved, allow, deny });
    }
    return out;
  }

  private target(target: string, loc: SourceLocation): OverwriteSpec["target"] | undefined {
    const lower = target.toLowerCase();
    if (lower === EVERYONE) return { type: "role", key: EVERYONE_KEY, name: EVERYONE };
    if (lower.startsWith("user:")) {
      const id = target.slice("user:".length);
      if (SNOWFLAKE_PATTERN.test(id)) return { type: "member", id };
      this.issues.error(loc, `"${target}" is not a valid user target; use user:<17-20 digit id>`);
      return undefined;
    }
    const name = this.roleNames.get(lower);
    if (name !== undefined && lower !== EVERYONE) return { type: "role", key: roleKey(name), name };
    this.issues.error(
      loc,
      `unknown overwrite target "${target}"; use a role defined under roles, "@everyone" or "user:<id>"${didYouMean(target, [...this.roleNames.values(), EVERYONE])}`,
    );
    return undefined;
  }

  /** `private: true` denies @everyone view_channel on the category. */
  private makePrivate(overwrites: OverwriteSpec[], raw: RawOverwrites | undefined, at: Path) {
    const view = this.codec.lookup("view_channel") ?? 0n;
    const existing = overwrites.find(
      (o) => o.target.type === "role" && o.target.key === EVERYONE_KEY,
    );
    if (existing) {
      if (existing.allow & view) {
        const rawKey = Object.keys(raw ?? {}).find((k) => k.toLowerCase() === EVERYONE) ?? EVERYONE;
        this.issues.error(
          this.input.locate(at),
          `private: true denies @everyone view_channel, but overwrites."${rawKey}" allows it`,
        );
      }
      existing.deny |= view;
      return;
    }
    overwrites.unshift({
      target: { type: "role", key: EVERYONE_KEY, name: EVERYONE },
      allow: 0n,
      deny: view,
    });
  }

  private permissions(value: RawPermissionList, at: Path): bigint {
    const entries: Array<[string, Path]> =
      typeof value === "string" ? [[value, at]] : value.map((v, i) => [v, [...at, i]]);
    let bits = 0n;
    for (const [entry, entryPath] of entries) {
      if (entry.startsWith(PRESET_PREFIX)) {
        const name = entry.slice(PRESET_PREFIX.length);
        const preset = this.presets.get(name);
        if (!preset) {
          this.issues.error(
            this.input.locate(entryPath),
            `unknown preset "${name}"${didYouMean(name, this.presets.names)}`,
          );
          continue;
        }
        bits |= preset.bits;
        continue;
      }
      const bit = this.codec.lookup(entry);
      if (bit === undefined) {
        const suggestion = this.codec.suggest(entry);
        this.issues.error(
          this.input.locate(entryPath),
          `unknown permission "${entry}"${suggestion ? ` (did you mean "${suggestion}"?)` : ""}`,
        );
        continue;
      }
      bits |= bit;
    }
    return bits;
  }

  private checkUnique(
    seen: Map<string, SourceLocation>,
    lower: string,
    at: Path,
    label: string,
  ): void {
    const loc = this.input.locate(at);
    const previous = seen.get(lower);
    if (previous) {
      this.issues.error(loc, `duplicate ${label} (first defined at ${where(previous)})`);
      return;
    }
    seen.set(lower, loc);
  }
}

function parseColor(color: string | number | undefined): number | undefined {
  if (color === undefined) return undefined;
  return typeof color === "number" ? color : Number.parseInt(color.slice(1), 16);
}

/** `{ [key]: value }` when value is defined, else `{}`; keeps optional fields truly absent. */
function opt<K extends string, V>(key: K, value: V | undefined): { [P in K]?: V } {
  return (value === undefined ? {} : { [key]: value }) as { [P in K]?: V };
}
