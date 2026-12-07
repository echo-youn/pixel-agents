/**
 * The Player in the office (the OfficeState half): the character the user
 * steers, and the two camera modes.
 *
 * Like the greeter, the Player is deliberately NOT an agent — it is drawn, but
 * absent from `characters`, from the saved seats and from hit-testing — and
 * those absences are what these tests pin (e2e cannot see them; player.spec.ts
 * covers what a user sees).
 *
 * Run with: npm test
 */

import assert from 'node:assert/strict';

import { test } from 'vitest';

import { PLAYER_ID } from '../src/constants.js';
import { OfficeState } from '../src/office/engine/officeState.js';
import { isWalkable } from '../src/office/layout/tileMap.js';
import type { Character, OfficeLayout } from '../src/office/types.js';
import { Direction, TILE_SIZE, TileType } from '../src/office/types.js';

function floorLayout(cols = 9, rows = 7): OfficeLayout {
  return {
    version: 1,
    cols,
    rows,
    tiles: new Array<TileType>(cols * rows).fill(TileType.FLOOR_1),
    furniture: [],
  };
}

/** Run the office for `seconds` in 1/30 s frames. */
function run(os: OfficeState, seconds: number): void {
  for (let t = 0; t < seconds; t += 1 / 30) os.update(1 / 30);
}

function teleport(ch: Character, col: number, row: number): void {
  ch.tileCol = col;
  ch.tileRow = row;
  ch.x = col * TILE_SIZE + TILE_SIZE / 2;
  ch.y = row * TILE_SIZE + TILE_SIZE / 2;
  ch.path = [];
}

/** An office with a Player at (1,1) and one agent (id 1). */
function office(): { os: OfficeState; player: Character } {
  const os = new OfficeState(floorLayout());
  os.addAgent(1, undefined, undefined, undefined, true);
  os.spawnPlayer('echo');
  const player = os.player!;
  teleport(player, 1, 1);
  return { os, player };
}

test('the player is drawn, on a walkable tile, but is not an agent', () => {
  const os = new OfficeState(floorLayout());
  os.spawnPlayer('echo');
  const player = os.player;
  assert.ok(player, 'player exists after spawn');
  assert.equal(os.playerName, 'echo');
  assert.equal(player.isPlayer, true);
  assert.equal(player.matrixEffect, null, 'appears without a spawn effect');
  assert.ok(isWalkable(player.tileCol, player.tileRow, os.tileMap, os.blockedTiles));
  assert.ok(os.getCharacters().includes(player), 'the renderer draws it');
  assert.equal(os.characters.has(PLAYER_ID), false, 'absent from the agent map');
  assert.equal(String(PLAYER_ID) in os.getPersistableSeats(), false, 'absent from the saved seats');
});

test('a click passes through the player', () => {
  const { os, player } = office();
  assert.notEqual(os.getCharacterAt(player.x, player.y - 8), PLAYER_ID);
});

test('spawnPlayer twice keeps one player where it stands, under the new name', () => {
  const { os, player } = office();
  os.spawnPlayer('root');
  assert.equal(os.player, player);
  assert.deepEqual([player.tileCol, player.tileRow], [1, 1]);
  assert.equal(os.playerName, 'root');
  assert.equal(os.getCharacters().filter((c) => c.isPlayer).length, 1);
});

test('a held direction walks the player; releasing it stops the player on a tile', () => {
  const { os, player } = office();
  os.setPlayerHeldDirection(Direction.RIGHT);
  run(os, 1);
  assert.ok(player.tileCol > 1, 'walked right');
  assert.equal(player.tileRow, 1);
  os.setPlayerHeldDirection(null);
  run(os, 1);
  const col = player.tileCol;
  run(os, 1);
  assert.equal(player.tileCol, col, 'stays put with no key held');
  assert.equal(player.x, col * TILE_SIZE + TILE_SIZE / 2);
});

test('player mode: the camera target is the player, whatever is followed', () => {
  const { os, player } = office();
  assert.equal(os.cameraMode, 'player', 'the default mode');
  assert.equal(os.cameraFollowTarget(), player);
  os.selectAndFollow(1);
  assert.equal(os.cameraFollowTarget(), player);
  assert.equal(os.selectedAgentId, 1, 'the agent is still selected');
  os.breakCameraFollow();
  assert.equal(os.cameraFollowTarget(), player, 'a manual pan does not take the camera');
});

test("the Intro's camera target outranks the player; a followed agent outranks it in free mode", () => {
  const { os, player } = office();
  const ask = { x: 40, y: 50 };
  os.greeterCameraTarget = ask;
  assert.equal(os.cameraFocus(), ask);
  os.greeterCameraTarget = null;
  assert.equal(os.cameraFocus(), player);

  os.setCameraMode('free');
  assert.equal(os.cameraFocus(), null);
  os.greeterCameraTarget = ask;
  assert.equal(os.cameraFocus(), ask);
  os.selectAndFollow(1);
  assert.equal(os.cameraFocus(), os.characters.get(1));
});

test('free mode: the camera ignores the player', () => {
  const { os } = office();
  os.setCameraMode('free');
  assert.equal(os.cameraFollowTarget(), undefined);
  os.setPlayerHeldDirection(Direction.RIGHT);
  run(os, 1);
  assert.equal(os.cameraFollowTarget(), undefined, 'walking does not take the camera');
  os.selectAndFollow(1);
  assert.equal(os.cameraFollowTarget(), os.characters.get(1));
  os.breakCameraFollow();
  assert.equal(os.cameraFollowTarget(), undefined);
});

test('player mode without a player behaves as free', () => {
  const { os } = office();
  os.removePlayer();
  assert.equal(os.player, null);
  assert.equal(os.cameraFollowTarget(), undefined);
  os.selectAndFollow(1);
  assert.equal(os.cameraFollowTarget(), os.characters.get(1));
});

test('removePlayer drops the held direction: a player spawned later stands still', () => {
  const { os } = office();
  os.setPlayerHeldDirection(Direction.RIGHT);
  os.removePlayer();
  os.spawnPlayer('echo');
  const player = os.player!;
  teleport(player, 1, 1);
  run(os, 1);
  assert.deepEqual([player.tileCol, player.tileRow], [1, 1]);
});

test('walking and switching modes do not change the selected agent', () => {
  const { os } = office();
  os.selectedAgentId = 1;
  os.setPlayerHeldDirection(Direction.DOWN);
  run(os, 1);
  os.setCameraMode('free');
  os.setCameraMode('player');
  assert.equal(os.selectedAgentId, 1);
});

test('a layout edit under the player relocates it to a walkable tile', () => {
  const { os, player } = office();
  const layout = floorLayout();
  layout.tiles[1 * layout.cols + 1] = TileType.WALL;
  os.setPlayerHeldDirection(Direction.RIGHT);
  run(os, 0.1); // mid-step when the layout changes
  os.setPlayerHeldDirection(null);
  os.rebuildFromLayout(layout);
  layout.tiles[1 * layout.cols + 2] = TileType.WALL;
  os.rebuildFromLayout(layout);
  assert.ok(isWalkable(player.tileCol, player.tileRow, os.tileMap, os.blockedTiles));
  assert.equal(player.x, player.tileCol * TILE_SIZE + TILE_SIZE / 2);
  assert.equal(player.y, player.tileRow * TILE_SIZE + TILE_SIZE / 2);
  assert.deepEqual(player.path, []);
});

test('a grid that grows left and up moves the player with the office', () => {
  const { os, player } = office();
  os.rebuildFromLayout(floorLayout(10, 8), { col: 1, row: 1 });
  assert.deepEqual([player.tileCol, player.tileRow], [2, 2]);
  assert.equal(player.x, 2 * TILE_SIZE + TILE_SIZE / 2);
  assert.equal(player.y, 2 * TILE_SIZE + TILE_SIZE / 2);
});

test('no walkable tile, no player', () => {
  const layout = floorLayout();
  layout.tiles.fill(TileType.VOID);
  const os = new OfficeState(layout);
  assert.doesNotThrow(() => os.spawnPlayer('echo'));
  assert.equal(os.player, null);
  assert.doesNotThrow(() => run(os, 0.5));
});

test('a layout that loses every walkable tile leaves the player where it is, without throwing', () => {
  const { os, player } = office();
  const layout = floorLayout();
  layout.tiles.fill(TileType.VOID);
  assert.doesNotThrow(() => os.rebuildFromLayout(layout));
  os.setPlayerHeldDirection(Direction.RIGHT);
  assert.doesNotThrow(() => run(os, 0.5));
  assert.deepEqual([player.tileCol, player.tileRow], [1, 1]);
});
