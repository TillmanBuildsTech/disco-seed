import { z } from "zod";

/**
 * The shape of a Disco Seed YAML file after `extends` has been merged.
 * Cross-references (channel names, overwrite targets, permission names) are
 * checked later by the Normalizer, which knows the whole config.
 */

const snowflake = /^\d{17,20}$/;

/** A list of permission names and `preset:<name>` references, or a single one of either. */
export const PermissionListSchema = z
  .union([z.string().min(1), z.array(z.string().min(1))], {
    error: 'expected a permission name, "preset:<name>", or a list of them',
  })
  .describe('Permission names (snake_case) or "preset:<name>" references.');

export const OverwriteSchema = z.strictObject({
  allow: PermissionListSchema.optional(),
  deny: PermissionListSchema.optional(),
});

export const OverwritesSchema = z
  .record(z.string().min(1), OverwriteSchema)
  .describe('Keyed by role name, "@everyone" or "user:<snowflake>".');

const COLOR_MESSAGE = 'color must look like "#rrggbb" (or be an integer 0-16777215)';
export const ColorSchema = z.union(
  [
    z.string().regex(/^#[0-9a-fA-F]{6}$/, { error: COLOR_MESSAGE }),
    z
      .int({ error: COLOR_MESSAGE })
      .min(0, { error: COLOR_MESSAGE })
      .max(0xffffff, { error: COLOR_MESSAGE }),
  ],
  { error: COLOR_MESSAGE },
);

export const VerificationLevel = z.enum(["none", "low", "medium", "high", "very_high"]);
export const DefaultNotifications = z.enum(["all", "mentions"]);
export const ExplicitContentFilter = z.enum(["disabled", "members_without_roles", "all_members"]);
export const AfkTimeout = z.union(
  [z.literal(60), z.literal(300), z.literal(900), z.literal(1800), z.literal(3600)],
  { error: "afk_timeout must be one of 60, 300, 900, 1800, 3600" },
);
export const ChannelType = z.enum(["text", "voice", "announcement", "stage", "forum"]);

export const ServerSchema = z.strictObject({
  name: z.string().min(2).max(100).optional(),
  icon: z.string().min(1).optional().describe("Path to an image, relative to the config file."),
  verification_level: VerificationLevel.optional(),
  default_notifications: DefaultNotifications.optional(),
  explicit_content_filter: ExplicitContentFilter.optional(),
  system_channel: z.string().min(1).optional().describe("Name of a text channel."),
  afk_channel: z.string().min(1).optional().describe("Name of a voice channel."),
  afk_timeout: AfkTimeout.optional(),
});

const itemFields = {
  was: z
    .string()
    .min(1)
    .optional()
    .describe("Previous name, so a rename is not a delete + create."),
  remove: z.boolean().optional().describe("Drop this item from the extended pack."),
};

export const RoleSchema = z.strictObject({
  name: z.string().min(1).max(100),
  color: ColorSchema.optional(),
  hoist: z.boolean().optional(),
  mentionable: z.boolean().optional(),
  permissions: PermissionListSchema.optional(),
  ...itemFields,
});

export const ChannelSchema = z.strictObject({
  name: z.string().min(1).max(100),
  type: ChannelType.default("text"),
  topic: z.string().max(1024).optional(),
  nsfw: z.boolean().optional(),
  slowmode: z.int().min(0).max(21600).optional().describe("Seconds between messages."),
  sync: z.boolean().optional().describe("Inherit the category's overwrites (default true)."),
  overwrites: OverwritesSchema.optional(),
  user_limit: z.int().min(0).max(99).optional(),
  bitrate: z.int().min(8000).max(384000).optional(),
  ...itemFields,
});

export const CategorySchema = z.strictObject({
  name: z.string().min(1).max(100),
  private: z.boolean().optional().describe("Deny @everyone view_channel."),
  overwrites: OverwritesSchema.optional(),
  channels: z.array(ChannelSchema).default([]),
  ...itemFields,
});

export const OptionsSchema = z.strictObject({
  warn_unmanaged: z.boolean().default(true),
});

export const ConfigSchema = z.strictObject({
  version: z.literal(1),
  extends: z.string().min(1).optional(),
  server: ServerSchema.default({}),
  roles: z.array(RoleSchema).default([]).describe("Highest role first."),
  categories: z.array(CategorySchema).default([]),
  channels: z.array(ChannelSchema).default([]).describe("Channels outside any category."),
  options: OptionsSchema.default({ warn_unmanaged: true }),
});

export type RawConfig = z.output<typeof ConfigSchema>;
export type RawRole = z.output<typeof RoleSchema>;
export type RawCategory = z.output<typeof CategorySchema>;
export type RawChannel = z.output<typeof ChannelSchema>;
export type RawOverwrites = z.output<typeof OverwritesSchema>;
export type RawPermissionList = z.output<typeof PermissionListSchema>;

export const SNOWFLAKE_PATTERN = snowflake;

/** JSON Schema for editor autocompletion (yaml-language-server, VS Code). */
export function buildJsonSchema(): Record<string, unknown> {
  const schema = z.toJSONSchema(ConfigSchema, { io: "input", target: "draft-2020-12" });
  return {
    $schema: schema.$schema,
    $id: "disco-seed.schema.json",
    title: "Disco Seed config",
    description: "One YAML file describing a whole Discord server.",
    ...schema,
  };
}

type ZodDef = {
  type: string;
  shape?: Record<string, { _zod: { def: ZodDef } }>;
  element?: { _zod: { def: ZodDef } };
  innerType?: { _zod: { def: ZodDef } };
  valueType?: { _zod: { def: ZodDef } };
  options?: Array<{ _zod: { def: ZodDef } }>;
};

/** Keys allowed on the object found at `path` in the schema; used for "did you mean". */
export function knownKeysAt(path: readonly PropertyKey[]): string[] {
  let def: ZodDef | undefined = (ConfigSchema as unknown as { _zod: { def: ZodDef } })._zod.def;
  const unwrap = (d: ZodDef | undefined): ZodDef | undefined => {
    let cur = d;
    while (cur && (cur.type === "optional" || cur.type === "default") && cur.innerType) {
      cur = cur.innerType._zod.def;
    }
    return cur;
  };
  for (const seg of path) {
    def = unwrap(def);
    if (!def) return [];
    if (def.type === "object" && def.shape) def = def.shape[String(seg)]?._zod.def;
    else if (def.type === "array" && def.element) def = def.element._zod.def;
    else if (def.type === "record" && def.valueType) def = def.valueType._zod.def;
    else return [];
  }
  def = unwrap(def);
  return def?.type === "object" && def.shape ? Object.keys(def.shape) : [];
}
