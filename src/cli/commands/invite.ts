import { type CliIO, ExitCode } from "../io.ts";
import { connect, type DiscordDeps, reportReachError } from "./discord.ts";

/** Administrator: the bot creates and edits roles, channels and permissions. */
export const INVITE_PERMISSIONS = "8";

export function inviteUrl(applicationId: string): string {
  return `https://discord.com/oauth2/authorize?client_id=${applicationId}&scope=bot&permissions=${INVITE_PERMISSIONS}`;
}

/** `disco-seed invite`: prints the link that adds your bot to a server. */
export async function runInvite(io: CliIO, deps: DiscordDeps = {}): Promise<number> {
  try {
    const { discord } = connect(io, deps);
    const app = await discord.getCurrentApplication();
    io.stdout(`Open this link to add ${app.name} to your server:`);
    io.stdout("");
    io.stdout(`  ${inviteUrl(app.id)}`);
    io.stdout("");
    io.stdout(
      io.colors.dim(
        "It asks for Administrator so the bot can manage roles, channels and permissions. You can kick the bot after applying your config.",
      ),
    );
    return ExitCode.Ok;
  } catch (err) {
    return reportReachError(err, io);
  }
}
