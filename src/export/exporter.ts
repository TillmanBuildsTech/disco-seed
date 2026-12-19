import { Document, isMap, isPair, isScalar, visit } from "yaml";
import { CONTENT_FILTER, NOTIFICATIONS, VERIFICATION } from "../model/normalize.ts";
import { type PermissionCodec, permissionCodec } from "../model/permissions.ts";
import {
  type CategorySpec,
  type ChannelSpec,
  EVERYONE,
  EVERYONE_KEY,
  type LiveState,
  type OverwriteSpec,
} from "../model/state.ts";

export interface ExportOptions {
  /**
   * Write every field, including defaults (`hoist: false`, `topic: ""`, `slowmode: 0`, ...).
   * Snapshots use this so applying them also resets fields that were at their default.
   */
  explicit?: boolean;
  /** Comment lines written at the top of the file (without the leading `#`). */
  header?: string[];
  codec?: PermissionCodec;
}

export interface ExportResult {
  yaml: string;
  /** Things that could not be written as config, e.g. a duplicate name. Also in the file. */
  notes: string[];
}

const DEFAULT_BITRATE = 64000;
/** Lists and overwrites up to about this many characters are written on one line. */
const FLOW_WIDTH = 72;
const TOPIC_KINDS = new Set(["text", "announcement", "forum"]);
const VOICE_KINDS = new Set(["voice", "stage"]);

const enumName = <T>(table: Record<string, T>, value: T | undefined): string | undefined =>
  value === undefined ? undefined : Object.entries(table).find(([, v]) => v === value)?.[0];

type Overwrites = Record<string, { allow?: string[]; deny?: string[] }>;
type Obj = Record<string, unknown>;

/**
 * Turns a live server into a Disco Seed config (YAML text). Compiling the result and
 * planning it against the same server finds no changes.
 *
 * - Roles are listed highest first, then `@everyone`; roles managed by bots and
 *   integrations are left out (Disco Seed cannot edit them), and so are their overwrites,
 *   which apply keeps as they are.
 * - Channels whose overwrites match their category's are synced (no overwrites written);
 *   others get `sync: false` and their own overwrites.
 * - A second item with the same name in one scope cannot be expressed; it is left out and
 *   noted.
 */
export function exportConfig(live: LiveState, options: ExportOptions = {}): ExportResult {
  return new ExportRun(live, options).run();
}

class ExportRun {
  private readonly live: LiveState;
  private readonly explicit: boolean;
  private readonly codec: PermissionCodec;
  private readonly header: string[];
  private readonly notes: string[] = [];
  /** Live role ID → name, for the roles written to the config. */
  private readonly roleNames = new Map<string, string>();
  /** Live channels written to the config. */
  private readonly exportedChannels: ChannelSpec[] = [];

  constructor(live: LiveState, options: ExportOptions) {
    this.live = live;
    this.explicit = options.explicit ?? false;
    this.codec = options.codec ?? permissionCodec;
    this.header = options.header ?? [];
  }

  run(): ExportResult {
    const roles = this.roles();
    const categories = this.categories();
    const channels = this.channelsIn(null, undefined);
    const config: Obj = { version: 1, server: this.server(), roles };
    if (categories.length > 0) config.categories = categories;
    if (channels.length > 0) config.channels = channels;

    const doc = new Document(config);
    // Short lists and overwrites on one line (`[view_channel]`, `{ deny: [send_messages] }`),
    // long ones as block lists, one permission per line.
    const width = (node: unknown): number => String(node).length;
    visit(doc, {
      Seq(_, node) {
        if (node.items.every((item) => isScalar(item)) && width(node.toJSON()) <= FLOW_WIDTH) {
          node.flow = true;
        }
      },
      Pair(_, pair) {
        if (isScalar(pair.key) && pair.key.value === "overwrites" && isMap(pair.value)) {
          for (const item of pair.value.items) {
            if (isPair(item) && isMap(item.value)) {
              const short = JSON.stringify(item.value.toJSON()).length <= FLOW_WIDTH;
              if (short) item.value.flow = true;
            }
          }
        }
      },
    });
    const comment = [...this.header, ...this.notes.map((n) => `Note: ${n}`)];
    if (comment.length > 0) doc.commentBefore = comment.map((l) => (l ? ` ${l}` : "")).join("\n");
    const yaml = doc.toString({ lineWidth: 100, flowCollectionPadding: false });
    return { yaml, notes: this.notes };
  }

  // --- sections ------------------------------------------------------------

  private server(): Obj {
    const g = this.live.guild;
    const server: Obj = {};
    if (g.name !== undefined) server.name = g.name;
    set(server, "verification_level", enumName(VERIFICATION, g.verificationLevel));
    set(server, "default_notifications", enumName(NOTIFICATIONS, g.defaultNotifications));
    set(server, "explicit_content_filter", enumName(CONTENT_FILTER, g.explicitContentFilter));
    set(server, "system_channel", this.channelRef(g.systemChannel, "system_channel"));
    set(server, "afk_channel", this.channelRef(g.afkChannel, "afk_channel"));
    set(server, "afk_timeout", g.afkTimeout);
    return server;
  }

  private roles(): Obj[] {
    const out: Obj[] = [];
    const seen = new Set<string>();
    for (const role of this.live.roles) {
      const lower = role.name.toLowerCase();
      if (role.managed) continue;
      if (lower === EVERYONE || lower === "@here") {
        this.notes.push(`left out role "${role.name}": the name is reserved by Discord`);
        continue;
      }
      if (seen.has(lower)) {
        this.notes.push(`left out a second role named "${role.name}" (${role.id})`);
        continue;
      }
      seen.add(lower);
      if (role.id) this.roleNames.set(role.id, role.name);
      const entry: Obj = { name: role.name };
      const color = role.color ?? 0;
      if (color !== 0) entry.color = `#${color.toString(16).padStart(6, "0")}`;
      else if (this.explicit) entry.color = 0;
      if (role.hoist || this.explicit) entry.hoist = role.hoist ?? false;
      if (role.mentionable || this.explicit) entry.mentionable = role.mentionable ?? false;
      entry.permissions = this.permissions(role.permissions ?? 0n, `role "${role.name}"`);
      out.push(entry);
    }
    out.push({
      name: EVERYONE,
      permissions: this.permissions(this.live.everyone.permissions ?? 0n, "@everyone"),
    });
    return out;
  }

  private categories(): Obj[] {
    const out: Obj[] = [];
    const seen = new Set<string>();
    for (const cat of this.live.categories) {
      const lower = cat.name.toLowerCase();
      if (seen.has(lower)) {
        this.notes.push(
          `left out a second category named "${cat.name}" (${cat.id}) and its channels`,
        );
        continue;
      }
      seen.add(lower);
      const entry: Obj = { name: cat.name };
      const overwrites = this.overwrites(cat.overwrites);
      if (Object.keys(overwrites).length > 0) entry.overwrites = overwrites;
      entry.channels = this.channelsIn(cat.key, cat);
      out.push(entry);
    }
    return out;
  }

  private channelsIn(parent: string | null, category: CategorySpec | undefined): Obj[] {
    const out: Obj[] = [];
    const seen = new Set<string>();
    for (const ch of this.live.channels) {
      if (ch.parent !== parent) continue;
      const lower = ch.name.toLowerCase();
      if (seen.has(lower)) {
        const where = category ? ` in "${category.name}"` : " outside categories";
        this.notes.push(`left out a second channel named "${ch.name}"${where} (${ch.id})`);
        continue;
      }
      seen.add(lower);
      this.exportedChannels.push(ch);
      out.push(this.channel(ch, category));
    }
    return out;
  }

  private channel(ch: ChannelSpec, category: CategorySpec | undefined): Obj {
    const e: Obj = { name: ch.name };
    const explicit = this.explicit;
    if (ch.kind !== "text") e.type = ch.kind;
    if (TOPIC_KINDS.has(ch.kind) && (ch.topic || explicit)) e.topic = ch.topic ?? "";
    if (ch.nsfw !== undefined && (ch.nsfw || explicit)) e.nsfw = ch.nsfw;
    if (ch.slowmode !== undefined && (ch.slowmode > 0 || explicit)) e.slowmode = ch.slowmode;
    if (VOICE_KINDS.has(ch.kind)) {
      const limit = ch.userLimit ?? 0;
      if (limit > 99) {
        this.notes.push(`left out user_limit ${limit} of "${ch.name}": the config allows 0-99`);
      } else if (limit > 0 || explicit) {
        e.user_limit = limit;
      }
      const bitrate = ch.bitrate;
      if (bitrate !== undefined && (bitrate !== DEFAULT_BITRATE || explicit)) {
        if (bitrate < 8000 || bitrate > 384000) {
          this.notes.push(
            `left out bitrate ${bitrate} of "${ch.name}": the config allows 8000-384000`,
          );
        } else {
          e.bitrate = bitrate;
        }
      }
    }
    const overwrites = this.overwrites(ch.overwrites);
    if (category && !ch.synced) e.sync = false;
    if ((!category || !ch.synced) && Object.keys(overwrites).length > 0) e.overwrites = overwrites;
    return e;
  }

  // --- helpers -------------------------------------------------------------

  private overwrites(list: readonly OverwriteSpec[]): Overwrites {
    const out: Overwrites = {};
    for (const o of list) {
      if (o.allow === 0n && o.deny === 0n) continue;
      let target: string | undefined;
      if (o.target.type === "member") target = `user:${o.target.id}`;
      else if (o.target.key === EVERYONE_KEY) target = EVERYONE;
      else if (o.target.id) target = this.roleNames.get(o.target.id);
      // Overwrites for roles left out (bot roles, deleted roles) are kept by apply as they are.
      if (target === undefined) continue;
      const entry: { allow?: string[]; deny?: string[] } = {};
      if (o.allow) entry.allow = this.permissions(o.allow, `an overwrite for ${target}`);
      if (o.deny) entry.deny = this.permissions(o.deny, `an overwrite for ${target}`);
      out[target] = entry;
    }
    return out;
  }

  private permissions(bits: bigint, what: string): string[] {
    const unknown = bits & ~this.codec.all;
    if (unknown) {
      this.notes.push(
        `${what} has permission bits Disco Seed does not know (${unknown}); they are left out`,
      );
    }
    return this.codec.decode(bits);
  }

  /** The config name for a server channel reference, if it is unambiguous. */
  private channelRef(key: string | undefined, field: string): string | undefined {
    if (key === undefined) return undefined;
    // Only channels written to the config can be referenced (not a left-out duplicate).
    const ch = this.exportedChannels.find((c) => c.key === key);
    if (!ch) return undefined;
    const kind = field === "afk_channel" ? "voice" : "text";
    const sameName = this.live.channels.filter(
      (c) => c.kind === kind && c.name.toLowerCase() === ch.name.toLowerCase(),
    );
    if (sameName.length > 1) {
      this.notes.push(
        `left out ${field}: ${sameName.length} ${kind} channels are named "${ch.name}", so the config cannot say which`,
      );
      return undefined;
    }
    return ch.name;
  }
}

function set(obj: Obj, key: string, value: unknown): void {
  if (value !== undefined) obj[key] = value;
}
