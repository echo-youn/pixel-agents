import {
  PLAYER_ID,
  PLAYER_WALK_SPEED_PX_PER_SEC,
  WALK_FRAME_DURATION_SEC,
  WALK_SPEED_PX_PER_SEC,
} from '../../constants.js';
import { isWalkable } from '../layout/tileMap.js';
import type { Character, TileType } from '../types.js';
import { CharacterState, Direction } from '../types.js';
import { createCharacter, stepAlongPath } from './characters.js';

/**
 * The Player: the character the office's user steers with the keyboard, one
 * tile per step. DOM-free; `OfficeState` owns the instance and the keys come
 * from `playerKeys.ts` through `usePlayerKeys`.
 *
 * Not an agent: it has no session, no seat and no tool, never wanders and
 * never sits, so it runs this update instead of the agents' FSM.
 */

/** Tile offset of one step in each direction. */
const STEP: Record<Direction, { col: number; row: number }> = {
  [Direction.UP]: { col: 0, row: -1 },
  [Direction.DOWN]: { col: 0, row: 1 },
  [Direction.LEFT]: { col: -1, row: 0 },
  [Direction.RIGHT]: { col: 1, row: 0 },
};

/**
 * A Player standing idle at the centre of `tile`, facing down, wearing the
 * first character of the cast. It appears without a spawn effect.
 */
export function createPlayer(tile: { col: number; row: number }): Character {
  const ch = createCharacter(PLAYER_ID, 0, null, {
    uid: '',
    seatCol: tile.col,
    seatRow: tile.row,
    facingDir: Direction.DOWN,
    assigned: false,
  });
  ch.isPlayer = true;
  ch.state = CharacterState.IDLE;
  ch.isActive = false;
  return ch;
}

/**
 * The Player for one frame.
 *
 * A step in progress always finishes: a direction is only taken up at a tile's
 * centre. There, a held direction turns the Player to face it and, when the
 * next tile that way is walkable, starts a step onto it; with no direction
 * held (or nowhere to go) the Player stands idle. Holding a key therefore
 * walks tile after tile without a pause.
 *
 * The Player walks at PLAYER_WALK_SPEED_PX_PER_SEC; an agent the keys steer
 * keeps the agents' WALK_SPEED_PX_PER_SEC.
 *
 * @param heldDir The direction asked for this frame, or null for none.
 * @param blockedTiles Tiles furniture stands on, chairs included ("col,row").
 */
export function updatePlayer(
  ch: Character,
  dt: number,
  heldDir: Direction | null,
  tileMap: TileType[][],
  blockedTiles: Set<string>,
): void {
  ch.frameTimer += dt;

  if (ch.path.length > 0) {
    if (ch.frameTimer >= WALK_FRAME_DURATION_SEC) {
      ch.frameTimer -= WALK_FRAME_DURATION_SEC;
      ch.frame = (ch.frame + 1) % 4;
    }
    stepAlongPath(ch, dt, ch.isPlayer ? PLAYER_WALK_SPEED_PX_PER_SEC : WALK_SPEED_PX_PER_SEC);
    if (ch.path.length > 0) return;
  }

  // At a tile's centre: take up the held direction, or stop.
  if (heldDir !== null) {
    ch.dir = heldDir;
    const next = { col: ch.tileCol + STEP[heldDir].col, row: ch.tileRow + STEP[heldDir].row };
    if (isWalkable(next.col, next.row, tileMap, blockedTiles)) {
      ch.path = [next];
      ch.moveProgress = 0;
      if (ch.state !== CharacterState.WALK) {
        ch.state = CharacterState.WALK;
        ch.frame = 0;
        ch.frameTimer = 0;
      }
      return;
    }
  }
  if (ch.state !== CharacterState.IDLE) {
    ch.state = CharacterState.IDLE;
    ch.frame = 0;
    ch.frameTimer = 0;
  }
}
