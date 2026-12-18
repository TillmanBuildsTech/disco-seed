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
