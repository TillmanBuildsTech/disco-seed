import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isAlias, isMap, isScalar, isSeq, LineCounter, type Node, parseDocument } from "yaml";
import {
  ConfigError,
  didYouMean,
  IssueCollector,
  type SourceLocation,
  sortIssues,
} from "./errors.ts";
import { ConfigSchema, knownKeysAt, type RawConfig } from "./schema.ts";

type PathSegment = string | number;
type Path = readonly PathSegment[];

interface KeyLocation {
  /** Where the key itself is (`name:` in `name: foo`). For sequence items this is the item. */
  key: SourceLocation;
  /** Where the value starts. */
  value: SourceLocation;
}

interface ContainerLocation {
  self: SourceLocation;
  keys: Map<PathSegment, KeyLocation>;
}

type PlainObject = Record<string, unknown>;

function isPlainObject(value: unknown): value is PlainObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Remembers where every object and array in a loaded config came from. Containers
 * are keyed by identity, so the map survives `extends` merging: merged containers
 * get fresh entries pointing at whichever file supplied each key.
 */
export class SourceMap {
  private readonly table = new WeakMap<object, ContainerLocation>();

  get(container: object): ContainerLocation | undefined {
    return this.table.get(container);
  }

  set(container: object, entry: ContainerLocation): void {
    this.table.set(container, entry);
  }

  /** Best-known location of the value at `path`; falls back to the nearest ancestor. */
  locate(root: unknown, at: Path): SourceLocation {
    return this.walk(root, at).value;
  }

  /** Location of `key` inside the container at `at` (e.g. an unknown key). */
  locateKey(root: unknown, at: Path, key: PathSegment): SourceLocation {
    const found = this.walk(root, at);
    if (found.complete && typeof found.container === "object" && found.container !== null) {
      const entry = this.table.get(found.container);
      const k = entry?.keys.get(key);
      if (k) return k.key;
    }
    return found.value;
  }

  /** Flattens the map into `roles[0].name`-style paths. */
  paths(root: unknown): Map<string, SourceLocation> {
    const out = new Map<string, SourceLocation>();
    const visit = (value: unknown, prefix: string) => {
      if (typeof value !== "object" || value === null) return;
      const entry = this.table.get(value);
      if (!entry) return;
      for (const [key, loc] of entry.keys) {
        const p = typeof key === "number" ? `${prefix}[${key}]` : prefix ? `${prefix}.${key}` : key;
        out.set(p, loc.value);
        visit((value as Record<PathSegment, unknown>)[key], p);
      }
    };
    visit(root, "");
    return out;
  }

  private walk(
    root: unknown,
    at: Path,
  ): { value: SourceLocation; container: unknown; complete: boolean } {
    const rootEntry = typeof root === "object" && root !== null ? this.table.get(root) : undefined;
    let best: SourceLocation = rootEntry?.self ?? { file: "<unknown>", line: 1, col: 1 };
    let current: unknown = root;
    for (const seg of at) {
      if (typeof current !== "object" || current === null) {
        return { value: best, container: current, complete: false };
      }
      const k = this.table
        .get(current)
        ?.keys.get(Array.isArray(current) ? Number(seg) : String(seg));
      if (!k) return { value: best, container: current, complete: false };
      best = k.value;
      current = (current as Record<PathSegment, unknown>)[seg];
    }
    return { value: best, container: current, complete: true };
  }
}

/** Walks up from this module to the directory holding disco-seed's package.json. */
export function findPackageRoot(start = path.dirname(fileURLToPath(import.meta.url))): string {
  let dir = start;
  for (;;) {
    const pkg = path.join(dir, "package.json");
    if (fs.existsSync(pkg)) {
      try {
        if (JSON.parse(fs.readFileSync(pkg, "utf8")).name === "disco-seed") return dir;
      } catch {
        // keep walking
      }
    }
    const parent = path.dirname(dir);
    if (parent === dir) throw new Error(`could not find the disco-seed package root from ${start}`);
    dir = parent;
  }
}

export interface ParsedYaml {
  value: unknown;
  /** True when the YAML itself could not be parsed. */
  failed: boolean;
}

/** Parses one YAML file into plain values, recording positions in `sources`. */
export function parseYamlWithPositions(
  text: string,
  file: string,
  sources: SourceMap,
  issues: IssueCollector,
): ParsedYaml {
  const lineCounter = new LineCounter();
  const doc = parseDocument(text, { lineCounter, prettyErrors: false, uniqueKeys: true });
  const at = (offset: number | undefined): SourceLocation => {
    const pos = lineCounter.linePos(offset ?? 0);
    return { file, line: pos.line, col: pos.col };
  };
  for (const err of doc.errors) {
    const pos = err.linePos?.[0];
    issues.error(
      pos ? { file, line: pos.line, col: pos.col } : at(err.pos[0]),
      `YAML: ${err.message.split("\n")[0]}`,
    );
  }
  for (const warning of doc.warnings) {
    issues.warn(at(warning.pos[0]), `YAML: ${warning.message.split("\n")[0]}`);
  }
  if (doc.errors.length) return { value: undefined, failed: true };

  const convert = (node: unknown, depth: number): unknown => {
    if (depth > 64) return null;
    if (isAlias(node)) return convert(node.resolve(doc), depth + 1);
    if (isMap(node)) {
      const out: PlainObject = {};
      const entry: ContainerLocation = { self: at(node.range?.[0]), keys: new Map() };
      for (const pair of node.items) {
        const keyNode = pair.key as Node | null;
        const key = isScalar(keyNode) ? String(keyNode.value) : String(keyNode);
        const keyLoc = at(keyNode?.range?.[0]);
        if (key === "__proto__") {
          issues.error(keyLoc, `"__proto__" is not allowed as a key`);
          continue;
        }
        const valueNode = pair.value as Node | null;
        out[key] = convert(valueNode, depth + 1);
        entry.keys.set(key, {
          key: keyLoc,
          value: valueNode?.range ? at(valueNode.range[0]) : keyLoc,
        });
      }
      sources.set(out, entry);
      return out;
    }
    if (isSeq(node)) {
      const out: unknown[] = [];
      const entry: ContainerLocation = { self: at(node.range?.[0]), keys: new Map() };
      node.items.forEach((item, i) => {
        out.push(convert(item, depth + 1));
        const loc = at((item as Node | null)?.range?.[0] ?? node.range?.[0]);
        entry.keys.set(i, { key: loc, value: loc });
      });
      sources.set(out, entry);
      return out;
    }
    if (isScalar(node)) return node.value;
    return null;
  };

  return { value: convert(doc.contents, 0), failed: false };
}

/** Lists that are merged item-by-item (matched by `name`) when a config extends another. */
function isNamedList(at: Path): boolean {
  if (at.length === 1) return at[0] === "roles" || at[0] === "categories" || at[0] === "channels";
  return at.length === 3 && at[0] === "categories" && at[2] === "channels";
}

const itemKind = (at: Path): string =>
  at[0] === "roles" ? "role" : at[0] === "categories" && at.length === 1 ? "category" : "channel";

const nameOf = (item: unknown): string | undefined =>
  isPlainObject(item) && typeof item.name === "string" ? item.name.toLowerCase() : undefined;

/** Merges an overlay config onto a base config, keeping the SourceMap in step. */
class ConfigMerger {
  private readonly sources: SourceMap;
  private readonly issues: IssueCollector;

  constructor(sources: SourceMap, issues: IssueCollector) {
    this.sources = sources;
    this.issues = issues;
  }

  merge(base: unknown, overlay: unknown, at: Path): unknown {
    if (isPlainObject(base) && isPlainObject(overlay)) return this.mergeObjects(base, overlay, at);
    if (Array.isArray(base) && Array.isArray(overlay) && isNamedList(at)) {
      return this.mergeNamedList(base, overlay, at);
    }
    return overlay;
  }

  private mergeObjects(base: PlainObject, overlay: PlainObject, at: Path): PlainObject {
    const baseEntry = this.sources.get(base);
    const overlayEntry = this.sources.get(overlay);
    const out: PlainObject = { ...base };
    const entry: ContainerLocation = {
      self: overlayEntry?.self ?? baseEntry?.self ?? { file: "<unknown>", line: 1, col: 1 },
      keys: new Map(baseEntry?.keys),
    };
    for (const [key, value] of Object.entries(overlay)) {
      out[key] = key in base ? this.merge(base[key], value, [...at, key]) : value;
      const loc = overlayEntry?.keys.get(key);
      if (loc) entry.keys.set(key, loc);
    }
    this.sources.set(out, entry);
    return out;
  }

  private mergeNamedList(base: unknown[], overlay: unknown[], at: Path): unknown[] {
    const baseEntry = this.sources.get(base);
    const overlayEntry = this.sources.get(overlay);
    const items: Array<{ value: unknown; loc: KeyLocation | undefined } | null> = base.map(
      (value, i) => ({ value, loc: baseEntry?.keys.get(i) }),
    );
    const indexByName = new Map<string, number>();
    items.forEach((item, i) => {
      const name = nameOf(item?.value);
      if (name !== undefined && !indexByName.has(name)) indexByName.set(name, i);
    });

    overlay.forEach((value, j) => {
      const loc = overlayEntry?.keys.get(j);
      const name = nameOf(value);
      let index = name === undefined ? undefined : indexByName.get(name);
      // `was: old-name` lets an overlay rename an item from the base pack.
      if (index === undefined && isPlainObject(value) && typeof value.was === "string") {
        index = indexByName.get(value.was.toLowerCase());
      }
      const existing = index === undefined ? null : items[index];
      if (index !== undefined && existing) {
        if (isPlainObject(value) && value.remove === true) {
          items[index] = null;
          if (name !== undefined) indexByName.delete(name);
          return;
        }
        items[index] = { value: this.merge(existing.value, value, [...at, index]), loc };
        return;
      }
      // Unmatched `remove: true` items are reported by stripUnmatchedRemovals().
      items.push({ value, loc });
      if (name !== undefined) indexByName.set(name, items.length - 1);
    });

    const out: unknown[] = [];
    const entry: ContainerLocation = {
      self: overlayEntry?.self ?? baseEntry?.self ?? { file: "<unknown>", line: 1, col: 1 },
      keys: new Map(),
    };
    for (const item of items) {
      if (!item) continue;
      if (item.loc) entry.keys.set(out.length, item.loc);
      out.push(item.value);
    }
    this.sources.set(out, entry);
    return out;
  }

  /** Drops `remove: true` items that matched nothing, reporting each one. */
  stripUnmatchedRemovals(root: PlainObject): void {
    const strip = (owner: PlainObject, key: string, at: Path) => {
      const list = owner[key];
      if (!Array.isArray(list)) return;
      const entry = this.sources.get(list);
      const kept: unknown[] = [];
      const keys = new Map<PathSegment, KeyLocation>();
      list.forEach((item, i) => {
        if (isPlainObject(item) && item.remove === true) {
          const label = typeof item.name === "string" ? `"${item.name}"` : `#${i + 1}`;
          this.issues.error(
            this.sources.locateKey(root, [...at, i], "remove"),
            `${itemKind(at)} ${label} has remove: true, but no ${itemKind(at)} with that name exists in the extended config`,
          );
          return;
        }
        const loc = entry?.keys.get(i);
        if (loc) keys.set(kept.length, loc);
        kept.push(item);
      });
      if (kept.length !== list.length) {
        owner[key] = kept;
        this.sources.set(kept, { self: entry?.self ?? this.fallback(root), keys });
      }
    };
    strip(root, "roles", ["roles"]);
    strip(root, "channels", ["channels"]);
    strip(root, "categories", ["categories"]);
    const categories = root.categories;
    if (Array.isArray(categories)) {
      categories.forEach((category, i) => {
        if (isPlainObject(category)) strip(category, "channels", ["categories", i, "channels"]);
      });
    }
  }

  private fallback(root: PlainObject): SourceLocation {
    return this.sources.get(root)?.self ?? { file: "<unknown>", line: 1, col: 1 };
  }
}

export interface LoadedConfig {
  /** Absolute path of the entry file. */
  file: string;
  /** Every file read, entry first, then each extended pack in chain order. */
  files: string[];
  /** Validated config with schema defaults applied. */
  config: RawConfig;
  /** The merged config before schema defaults; what positions refer to. */
  raw: unknown;
  sources: SourceMap;
  /** Non-fatal issues found while loading. */
  warnings: ConfigError["issues"];
  locate(at: Path): SourceLocation;
  locateKey(at: Path, key: PathSegment): SourceLocation;
}

export interface ConfigLoaderOptions {
  /** Where `starters/<name>.yaml` is looked up when not found next to the config. */
  packageRoot?: string;
}

/**
 * Reads a config file, resolves its `extends` chain, merges it and validates it
 * against ConfigSchema. Throws ConfigError carrying every issue found.
 */
export class ConfigLoader {
  readonly packageRoot: string;

  constructor(options: ConfigLoaderOptions = {}) {
    this.packageRoot = options.packageRoot ?? findPackageRoot();
  }

  load(file: string): LoadedConfig {
    const abs = path.resolve(file);
    const sources = new SourceMap();
    const issues = new IssueCollector();
    const files: string[] = [];
    const merger = new ConfigMerger(sources, issues);
    const raw = this.loadFile(abs, [], undefined, { sources, issues, files, merger });
    issues.throwIfErrors();
    if (!isPlainObject(raw)) throw new ConfigError(sortIssues(issues.issues));

    merger.stripUnmatchedRemovals(raw);
    const locate = (at: Path) => sources.locate(raw, at);
    const locateKey = (at: Path, key: PathSegment) => sources.locateKey(raw, at, key);

    const result = ConfigSchema.safeParse(raw);
    if (!result.success) {
      for (const issue of result.error.issues) {
        const at = issue.path.filter((p): p is PathSegment => typeof p !== "symbol");
        if (issue.code === "unrecognized_keys") {
          const known = knownKeysAt(at);
          for (const key of issue.keys) {
            issues.error(
              locateKey(at, key),
              `${describePath(at, "unknown key")} "${key}"${didYouMean(key, known)}`,
            );
          }
          continue;
        }
        if (issue.code === "invalid_type" && valueAt(raw, at) === undefined) {
          const key = at[at.length - 1];
          issues.error(
            locate(at),
            `${describePath(at.slice(0, -1), "missing")} required key "${String(key)}"`,
          );
          continue;
        }
        issues.error(locate(at), `${describePath(at)}: ${issue.message}`);
      }
    }
    issues.throwIfErrors();
    if (!result.success) throw new ConfigError(sortIssues(issues.issues));

    return {
      file: abs,
      files,
      config: result.data,
      raw,
      sources,
      warnings: issues.warnings,
      locate,
      locateKey,
    };
  }

  /** Where `extends: <spec>` written in `fromFile` points, or undefined if nowhere. */
  resolveExtends(spec: string, fromFile: string): string | undefined {
    const local = path.resolve(path.dirname(fromFile), spec);
    if (fs.existsSync(local) && fs.statSync(local).isFile()) return local;
    if (/^starters\/[\w.-]+\.ya?ml$/.test(spec)) {
      const bundled = path.join(this.packageRoot, spec);
      if (fs.existsSync(bundled)) return bundled;
    }
    return undefined;
  }

  /** Names of the bundled starter packs, e.g. `starters/gaming.yaml`. */
  listStarters(): string[] {
    const dir = path.join(this.packageRoot, "starters");
    if (!fs.existsSync(dir)) return [];
    return fs
      .readdirSync(dir)
      .filter((f) => /\.ya?ml$/.test(f) && f !== "presets.yaml")
      .map((f) => `starters/${f}`);
  }

  private loadFile(
    abs: string,
    stack: readonly string[],
    from: SourceLocation | undefined,
    ctx: { sources: SourceMap; issues: IssueCollector; files: string[]; merger: ConfigMerger },
  ): unknown {
    const { sources, issues } = ctx;
    const fileStart: SourceLocation = { file: abs, line: 1, col: 1 };
    if (stack.includes(abs)) {
      const chain = [...stack, abs].map((f) => path.basename(f)).join(" -> ");
      issues.error(from ?? fileStart, `extends cycle: ${chain}`);
      return undefined;
    }
    let text: string;
    try {
      text = fs.readFileSync(abs, "utf8");
    } catch (err) {
      const reason =
        (err as NodeJS.ErrnoException).code === "ENOENT" ? "file not found" : String(err);
      issues.error(from ?? fileStart, `cannot read ${abs}: ${reason}`);
      return undefined;
    }
    ctx.files.push(abs);

    const parsed = parseYamlWithPositions(text, abs, sources, issues);
    if (parsed.failed) return undefined;
    const doc = parsed.value;
    if (!isPlainObject(doc)) {
      issues.error(fileStart, "config must be a YAML mapping (key: value pairs)");
      return undefined;
    }
    const docEntry = sources.get(doc);
    if (doc.version === undefined) {
      issues.error(fileStart, 'missing "version: 1"');
    } else if (doc.version !== 1) {
      issues.error(
        docEntry?.keys.get("version")?.value ?? fileStart,
        `unsupported version ${JSON.stringify(doc.version)}; this Disco Seed understands version 1`,
      );
    }

    const spec = doc.extends;
    if (spec === undefined) return doc;
    const specLoc = docEntry?.keys.get("extends")?.value ?? fileStart;
    if (typeof spec !== "string" || !spec) {
      issues.error(specLoc, "extends must be a file path such as starters/gaming.yaml");
      return undefined;
    }
    const target = this.resolveExtends(spec, abs);
    if (!target) {
      issues.error(
        specLoc,
        `cannot find extended config "${spec}" (looked next to this file and in the bundled starters)${didYouMean(spec, this.listStarters())}`,
      );
      return undefined;
    }
    const base = this.loadFile(target, [...stack, abs], specLoc, ctx);
    if (base === undefined) return undefined;

    const { extends: _drop, ...overlay } = doc;
    if (docEntry) {
      const keys = new Map(docEntry.keys);
      keys.delete("extends");
      sources.set(overlay, { self: docEntry.self, keys });
    }
    const baseObject = { ...(base as PlainObject) };
    delete baseObject.extends;
    const baseEntry = sources.get(base as object);
    if (baseEntry) sources.set(baseObject, baseEntry);
    return ctx.merger.merge(baseObject, overlay, []);
  }
}

function valueAt(root: unknown, at: Path): unknown {
  let current: unknown = root;
  for (const seg of at) {
    if (typeof current !== "object" || current === null) return undefined;
    current = (current as Record<PathSegment, unknown>)[seg];
  }
  return current;
}

/** `["roles", 2, "color"]` -> `roles[2].color`. */
export function formatPath(at: Path): string {
  let out = "";
  for (const seg of at) {
    out += typeof seg === "number" ? `[${seg}]` : out ? `.${seg}` : seg;
  }
  return out;
}

function describePath(at: Path, prefix?: string): string {
  const p = formatPath(at);
  if (!prefix) return p || "config";
  return p ? `${p}: ${prefix}` : prefix;
}
