import { PermissionFlagsBits } from "discord-api-types/v10";
import { closestMatch } from "../config/errors.ts";

/** Old flag names kept by discord-api-types for compatibility. Accepted on input, never output. */
const DEPRECATED_FLAGS = new Set(["ManageEmojisAndStickers"]);

/** `SendTTSMessages` -> `send_tts_messages`, `UseVAD` -> `use_vad`. */
export function toSnakeCase(flag: string): string {
  return flag
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
    .toLowerCase();
}

export class UnknownPermissionError extends Error {
  readonly permission: string;
  readonly suggestion: string | undefined;

  constructor(permission: string, suggestion: string | undefined) {
    super(
      `unknown permission "${permission}"${suggestion ? ` (did you mean "${suggestion}"?)` : ""}`,
    );
    this.name = "UnknownPermissionError";
    this.permission = permission;
    this.suggestion = suggestion;
  }
}

/** Converts between snake_case permission names and Discord permission bitfields. */
export class PermissionCodec {
  private readonly byName = new Map<string, bigint>();
  /** Canonical (non-deprecated) name for each bit, in flag-definition order. */
  private readonly canonical: Array<[name: string, bit: bigint]> = [];

  constructor(flags: Readonly<Record<string, bigint>> = PermissionFlagsBits) {
    for (const [flag, bit] of Object.entries(flags)) {
      const name = toSnakeCase(flag);
      this.byName.set(name, bit);
      if (!DEPRECATED_FLAGS.has(flag)) this.canonical.push([name, bit]);
    }
  }

  /** Every accepted name, including deprecated aliases. */
  get names(): string[] {
    return [...this.byName.keys()];
  }

  /** Canonical names, one per bit. */
  get canonicalNames(): string[] {
    return this.canonical.map(([name]) => name);
  }

  /** The bit for one name, or undefined if the name is unknown. Case-insensitive. */
  lookup(name: string): bigint | undefined {
    return this.byName.get(name.trim().toLowerCase());
  }

  suggest(name: string): string | undefined {
    return closestMatch(name.trim().toLowerCase(), this.canonicalNames);
  }

  /** Encodes names into a bitfield. Throws UnknownPermissionError on the first unknown name. */
  encode(names: Iterable<string>): bigint {
    let bits = 0n;
    for (const name of names) {
      const bit = this.lookup(name);
      if (bit === undefined) throw new UnknownPermissionError(name, this.suggest(name));
      bits |= bit;
    }
    return bits;
  }

  /** Decodes a bitfield into canonical names. Unknown bits are ignored. */
  decode(bits: bigint): string[] {
    return this.canonical.filter(([, bit]) => (bits & bit) === bit).map(([name]) => name);
  }

  /** Every known bit OR-ed together. */
  get all(): bigint {
    return this.canonical.reduce((acc, [, bit]) => acc | bit, 0n);
  }
}

export const permissionCodec = new PermissionCodec();
