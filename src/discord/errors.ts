/**
 * Disco Seed could not reach what it needs on Discord: no token, a rejected
 * token, or a server the bot is not in. Shown to the user without a stack
 * trace; the CLI exits with code 3.
 */
export class ReachError extends Error {
  /** Extra lines explaining how to fix it. */
  readonly hint: string | undefined;

  constructor(message: string, hint?: string) {
    super(message);
    this.name = "ReachError";
    this.hint = hint;
  }
}

export const INVITE_HINT =
  "Invite your bot with `disco-seed invite` (open the link and pick the server), then try again.";

/** The bot cannot see a server: it was never invited, was kicked, or the ID is wrong. */
export function notInServerError(guildId: string): ReachError {
  return new ReachError(`the bot is not in server ${guildId} or lacks access to it`, INVITE_HINT);
}

/** Hints for Discord error codes a user can act on. */
const ERROR_HINTS: Record<number, string> = {
  50013:
    "The bot lacks a permission it needs here. Re-invite it with Administrator (disco-seed invite) and drag its role to the top of Server Settings → Roles.",
  50001:
    "The bot cannot see this channel. Give it Administrator, or remove the overwrite hiding the channel from it.",
  50028: "Discord rejected a role (it may be above the bot's role, or deleted).",
  30005: "The server has reached Discord's limit of 250 roles.",
  30013: "The server has reached Discord's limit of 500 channels.",
  50024: "Discord cannot do this to that type of channel.",
};

/**
 * One readable line (plus an optional hint) for an error thrown by a DiscordPort write.
 * Recognizes Discord API errors by shape (`code`, `status`), so it works with
 * @discordjs/rest's DiscordAPIError and with test doubles.
 */
export function describeDiscordError(err: unknown): { message: string; hint?: string } {
  if (err instanceof ReachError) {
    return { message: err.message, ...(err.hint ? { hint: err.hint } : {}) };
  }
  if (err instanceof Error) {
    const { code, status } = err as Error & { code?: unknown; status?: unknown };
    const parts: string[] = [];
    if (typeof code === "number" && code > 0) parts.push(`Discord error ${code}`);
    if (typeof status === "number") parts.push(`HTTP ${status}`);
    const message = parts.length > 0 ? `${err.message} (${parts.join(", ")})` : err.message;
    const hint = typeof code === "number" ? ERROR_HINTS[code] : undefined;
    return { message, ...(hint ? { hint } : {}) };
  }
  return { message: String(err) };
}
