/**
 * The Player: the character the user steers, one tile per step.
 *
 * Run with: npm test
 */

import assert from 'node:assert/strict';

import { test } from 'vitest';

import { PLAYER_ID, PLAYER_WALK_SPEED_PX_PER_SEC } from '../src/constants.js';
import { createPlayer, updatePlayer } from '../src/office/engine/playerCharacter.js';
import type { Character } from '../src/office/types.js';
import { CharacterState, Direction, TILE_SIZE, TileType } from '../src/office/types.js';

const FRAME = 1 / 60;
/** A little more than the time one tile takes. */
const ONE_TILE_SEC = (TILE_SIZE / PLAYER_WALK_SPEED_PX_PER_SEC) * 1.1;
const NONE = new Set<string>();

function floor(cols: number, rows: number): TileType[][] {
  return Array.from({ length: rows }, () => new Array<TileType>(cols).fill(TileType.FLOOR_1));
}

/** Run the player for `seconds`, the held direction asked for every frame. */
function run(
  p: Character,
  seconds: number,
  held: () => Direction | null,
  map: TileType[][],
  blocked = NONE,
): void {
  for (let t = 0; t < seconds; t += FRAME) updatePlayer(p, FRAME, held(), map, blocked);
}

function centre(col: number, row: number): { x: number; y: number } {
  return { x: col * TILE_SIZE + TILE_SIZE / 2, y: row * TILE_SIZE + TILE_SIZE / 2 };
}

test('a new player stands idle on its tile, facing down, and is no agent', () => {
  const p = createPlayer({ col: 1, row: 2 });
  assert.equal(p.id, PLAYER_ID);
  assert.equal(p.isPlayer, true);
  assert.equal(p.state, CharacterState.IDLE);
  assert.equal(p.dir, Direction.DOWN);
  assert.equal(p.isActive, false);
  assert.equal(p.seatId, null);
  assert.equal(p.matrixEffect, null);
  assert.deepEqual({ x: p.x, y: p.y }, centre(1, 2));
  assert.equal(p.palette, 0);
  assert.equal(p.repeat, 0);
});

test('walks one tile toward the held direction', () => {
  const map = floor(3, 3);
  const p = createPlayer({ col: 1, row: 1 });
  updatePlayer(p, FRAME, Direction.RIGHT, map, NONE);
  assert.equal(p.state, CharacterState.WALK);
  assert.equal(p.dir, Direction.RIGHT);
  let held: Direction | null = Direction.RIGHT;
  run(p, ONE_TILE_SEC, () => held, map);
  held = null;
  run(p, ONE_TILE_SEC, () => held, map);
  assert.deepEqual([p.tileCol, p.tileRow], [2, 1]);
});

test('stops at the tile centre when the key is released mid-step', () => {
  const map = floor(3, 3);
  const p = createPlayer({ col: 1, row: 1 });
  updatePlayer(p, FRAME, Direction.RIGHT, map, NONE);
  run(p, ONE_TILE_SEC * 2, () => null, map);
  assert.deepEqual([p.tileCol, p.tileRow], [2, 1]);
  assert.equal(p.state, CharacterState.IDLE);
  assert.deepEqual({ x: p.x, y: p.y }, centre(2, 1));
  assert.equal(p.frame, 0);
});

test('turns but does not move into a wall, VOID, a blocked tile or off the grid', () => {
  const map = floor(3, 3);
  map[1][2] = TileType.WALL; // right of (1,1)
  map[0][1] = TileType.VOID; // above (1,1)
  const blocked = new Set(['0,1']); // left of (1,1): furniture or a chair
  for (const dir of [Direction.RIGHT, Direction.UP, Direction.LEFT]) {
    const p = createPlayer({ col: 1, row: 1 });
    run(p, ONE_TILE_SEC, () => dir, map, blocked);
    assert.equal(p.dir, dir);
    assert.deepEqual([p.tileCol, p.tileRow], [1, 1]);
    assert.equal(p.state, CharacterState.IDLE);
    assert.deepEqual({ x: p.x, y: p.y }, centre(1, 1));
  }
  const edge = createPlayer({ col: 1, row: 2 });
  run(edge, ONE_TILE_SEC, () => Direction.DOWN, map);
  assert.deepEqual([edge.tileCol, edge.tileRow], [1, 2]);
  assert.equal(edge.state, CharacterState.IDLE);
});

test('a new direction mid-step waits for the tile: the step in progress finishes first', () => {
  const map = floor(3, 3);
  const p = createPlayer({ col: 1, row: 1 });
  updatePlayer(p, FRAME, Direction.RIGHT, map, NONE);
  // Half a tile in, the key changes to up.
  run(p, ONE_TILE_SEC / 2.2, () => Direction.UP, map);
  assert.equal(p.dir, Direction.RIGHT);
  assert.equal(p.tileRow, 1);
  run(p, ONE_TILE_SEC * 2, () => Direction.UP, map);
  assert.deepEqual([p.tileCol, p.tileRow], [2, 0]);
});

test('keeps walking while the key stays held, at the walking speed', () => {
  const map = floor(3, 1);
  const p = createPlayer({ col: 0, row: 0 });
  run(p, ONE_TILE_SEC * 2, () => Direction.RIGHT, map);
  assert.equal(p.tileCol, 2);
  assert.equal(p.state, CharacterState.IDLE); // the grid ends there
});

test('cycles the four walk frames while walking', () => {
  const map = floor(12, 1);
  const p = createPlayer({ col: 0, row: 0 });
  const seen = new Set<number>();
  for (let t = 0; t < 2; t += FRAME) {
    updatePlayer(p, FRAME, Direction.RIGHT, map, NONE);
    if (p.state === CharacterState.WALK) seen.add(p.frame);
  }
  assert.deepEqual([...seen].sort(), [0, 1, 2, 3]);
});
