import { Direction } from '../types.js';

/**
 * The Player's direction keys (pure): which physical key means which way, and
 * which of the keys held at once wins.
 *
 * Keys are told apart by `KeyboardEvent.code`, the physical key, never by
 * `key`: with a Hangul (or any other) input method on, W arrives as "ㅈ" or
 * "Process" and the Player would stand still.
 */

const DIRECTION_BY_CODE: Readonly<Record<string, Direction>> = {
  KeyW: Direction.UP,
  KeyA: Direction.LEFT,
  KeyS: Direction.DOWN,
  KeyD: Direction.RIGHT,
  ArrowUp: Direction.UP,
  ArrowLeft: Direction.LEFT,
  ArrowDown: Direction.DOWN,
  ArrowRight: Direction.RIGHT,
};

/** The direction a `KeyboardEvent.code` steers the Player in, or null when it is not a direction key. */
export function directionForCode(code: string): Direction | null {
  return Object.hasOwn(DIRECTION_BY_CODE, code) ? DIRECTION_BY_CODE[code] : null;
}

/**
 * The held keys after `code` went down: appended as the newest, unless it is
 * already held (a key's auto-repeat) or is no direction key.
 *
 * @param held The codes held so far, oldest first. Not modified.
 */
export function pressKey(held: readonly string[], code: string): string[] {
  if (directionForCode(code) === null || held.includes(code)) return [...held];
  return [...held, code];
}

/** The held keys after `code` went up. `held` is not modified. */
export function releaseKey(held: readonly string[], code: string): string[] {
  return held.filter((c) => c !== code);
}

/** The direction the held keys ask for: the one pressed last, or null when none is held. */
export function heldDirection(held: readonly string[]): Direction | null {
  return held.length > 0 ? directionForCode(held[held.length - 1]) : null;
}
