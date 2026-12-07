import * as os from 'os';

/** The Player's name when the OS user can't be read. */
const FALLBACK_PLAYER_NAME = 'player';

/**
 * The name of the Player (the character the office's user steers): the OS
 * user running this server.
 *
 * @param readUser Reads the OS user; `os.userInfo` unless a test replaces it.
 * @returns The user name, or "player" when reading it throws (a uid with no
 *   passwd entry, as in some containers) or it is empty. Never empty.
 */
export function playerName(readUser: () => { username: string } = os.userInfo): string {
  try {
    return readUser().username || FALLBACK_PLAYER_NAME;
  } catch {
    return FALLBACK_PLAYER_NAME;
  }
}
