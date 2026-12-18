import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { type PermissionCodec, permissionCodec } from "../model/permissions.ts";
import { didYouMean, IssueCollector, type SourceLocation } from "./errors.ts";
import { findPackageRoot, parseYamlWithPositions, SourceMap } from "./loader.ts";

export const PRESET_PREFIX = "preset:";

const PresetsFileSchema = z.strictObject({
  version: z.literal(1),
  presets: z.record(
    z.string().regex(/^[a-z0-9_-]+$/, "preset names are lowercase letters, digits, - and _"),
    z.strictObject({
      description: z.string().optional(),
      permissions: z.array(z.string().min(1)),
    }),
  ),
});

export interface Preset {
  name: string;
  description: string | undefined;
  bits: bigint;
}

/**
 * Named permission bundles (`preset:member`) loaded from starters/presets.yaml.
 * A preset may include other presets; cycles and unknown names are errors.
 */
export class PresetRegistry {
  private readonly presets = new Map<string, Preset>();

  private constructor(presets: Iterable<Preset>) {
    for (const preset of presets) this.presets.set(preset.name, preset);
  }

  static fromFile(file: string, codec: PermissionCodec = permissionCodec): PresetRegistry {
    const issues = new IssueCollector();
    const abs = path.resolve(file);
    const sources = new SourceMap();
    const parsed = parseYamlWithPositions(fs.readFileSync(abs, "utf8"), abs, sources, issues);
    issues.throwIfErrors();
    const root = parsed.value;
    const result = PresetsFileSchema.safeParse(root);
    if (!result.success) {
      for (const issue of result.error.issues) {
        const at = issue.path.filter((p): p is string | number => typeof p !== "symbol");
        issues.error(sources.locate(root, at), `presets: ${issue.message}`);
      }
      issues.throwIfErrors();
      throw new Error("unreachable");
    }

    const defs = result.data.presets;
    const resolved = new Map<string, bigint>();
    const resolve = (name: string, stack: string[]): bigint => {
      const done = resolved.get(name);
      if (done !== undefined) return done;
      const def = defs[name];
      if (!def) return 0n;
      if (stack.includes(name)) {
        issues.error(
          sources.locate(root, ["presets", name]),
          `preset cycle: ${[...stack, name].join(" -> ")}`,
        );
        return 0n;
      }
      let bits = 0n;
      def.permissions.forEach((entry, i) => {
        const loc = (): SourceLocation => sources.locate(root, ["presets", name, "permissions", i]);
        if (entry.startsWith(PRESET_PREFIX)) {
          const ref = entry.slice(PRESET_PREFIX.length);
          if (!defs[ref]) {
            issues.error(loc(), `unknown preset "${ref}"${didYouMean(ref, Object.keys(defs))}`);
            return;
          }
          bits |= resolve(ref, [...stack, name]);
          return;
        }
        const bit = codec.lookup(entry);
        if (bit === undefined) {
          const suggestion = codec.suggest(entry);
          issues.error(
            loc(),
            `unknown permission "${entry}"${suggestion ? ` (did you mean "${suggestion}"?)` : ""}`,
          );
          return;
        }
        bits |= bit;
      });
      resolved.set(name, bits);
      return bits;
    };
    const presets = Object.entries(defs).map(([name, def]) => ({
      name,
      description: def.description,
      bits: resolve(name, []),
    }));
    issues.throwIfErrors();
    return new PresetRegistry(presets);
  }

  /** Loads the presets bundled with disco-seed. */
  static builtin(packageRoot: string = findPackageRoot()): PresetRegistry {
    return PresetRegistry.fromFile(path.join(packageRoot, "starters", "presets.yaml"));
  }

  static fromRecord(record: Record<string, bigint>): PresetRegistry {
    return new PresetRegistry(
      Object.entries(record).map(([name, bits]) => ({ name, description: undefined, bits })),
    );
  }

  get(name: string): Preset | undefined {
    return this.presets.get(name.toLowerCase());
  }

  get names(): string[] {
    return [...this.presets.keys()];
  }
}
