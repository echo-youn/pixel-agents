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
import { CharacterState, Direction, TILE_SIZE, TileType } from '../src/office/types.js';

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
  os.setHeldDirection(Direction.RIGHT);
  run(os, 1);
  assert.ok(player.tileCol > 1, 'walked right');
  assert.equal(player.tileRow, 1);
  os.setHeldDirection(null);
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
  os.setHeldDirection(Direction.RIGHT);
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
  os.setHeldDirection(Direction.DOWN);
  run(os, 1);
  os.setCameraMode('free');
  os.setCameraMode('player');
  assert.equal(os.selectedAgentId, 1);
});

test('a layout edit under the player relocates it to a walkable tile', () => {
  const { os, player } = office();
  const layout = floorLayout();
  layout.tiles[1 * layout.cols + 1] = TileType.WALL;
  os.setHeldDirection(Direction.RIGHT);
  run(os, 0.1); // mid-step when the layout changes
  os.setHeldDirection(null);
  os.rebuildMap('main', layout);
  layout.tiles[1 * layout.cols + 2] = TileType.WALL;
  os.rebuildMap('main', layout);
  assert.ok(isWalkable(player.tileCol, player.tileRow, os.tileMap, os.blockedTiles));
  assert.equal(player.x, player.tileCol * TILE_SIZE + TILE_SIZE / 2);
  assert.equal(player.y, player.tileRow * TILE_SIZE + TILE_SIZE / 2);
  assert.deepEqual(player.path, []);
});

test('a grid that grows left and up moves the player with the office', () => {
  const { os, player } = office();
  os.rebuildMap('main', floorLayout(10, 8), { col: 1, row: 1 });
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
  assert.doesNotThrow(() => os.rebuildMap('main', layout));
  os.setHeldDirection(Direction.RIGHT);
  assert.doesNotThrow(() => run(os, 0.5));
  assert.deepEqual([player.tileCol, player.tileRow], [1, 1]);
});

// ── Free mode: the keys steer the selected agent ─────────────────────────

/** A free-camera office: Player at (1,1), agent 1 standing idle at (4,3). */
function freeOffice(): { os: OfficeState; player: Character; agent: Character } {
  const { os, player } = office();
  os.setCameraMode('free');
  const agent = os.characters.get(1)!;
  teleport(agent, 4, 3);
  agent.isActive = false;
  agent.state = CharacterState.IDLE;
  return { os, player, agent };
}

test('free mode: the keys do not move the player', () => {
  const { os, player } = freeOffice();
  os.setHeldDirection(Direction.RIGHT);
  run(os, 1);
  assert.deepEqual([player.tileCol, player.tileRow], [1, 1]);
});

test('switching to free mode mid-step lets the player finish its step, then stand', () => {
  const { os, player } = office();
  os.setHeldDirection(Direction.RIGHT);
  run(os, 0.1);
  os.setCameraMode('free');
  run(os, 2);
  assert.deepEqual([player.tileCol, player.tileRow], [2, 1]);
  assert.equal(player.state, CharacterState.IDLE);
});

test('free mode: the keys steer the selected agent, which then stays where it is left', () => {
  const { os, agent } = freeOffice();
  os.selectedAgentId = 1;
  os.setHeldDirection(Direction.RIGHT);
  run(os, 0.5);
  os.setHeldDirection(null);
  run(os, 1);
  assert.equal(agent.tileRow, 3);
  assert.ok(agent.tileCol > 4, 'walked right');
  assert.equal(os.steeredAgentId, 1);
  // No wandering and no walk back to work while it stays selected.
  const at = [agent.tileCol, agent.tileRow];
  os.setAgentActive(1, true);
  run(os, 30);
  assert.deepEqual([agent.tileCol, agent.tileRow], at);
  assert.equal(agent.state, CharacterState.IDLE);
});

test('free mode: with no agent selected the keys steer nothing', () => {
  const { os, agent } = freeOffice();
  agent.wanderTimer = 1000; // keep the idle agent from wandering off by itself
  os.setHeldDirection(Direction.RIGHT);
  run(os, 1);
  assert.equal(os.steeredAgentId, null);
  assert.deepEqual([agent.tileCol, agent.tileRow], [4, 3]);
});

test('an agent only selected (no key yet) keeps its own behaviour', () => {
  const { os, agent } = freeOffice();
  os.selectedAgentId = 1;
  os.setAgentActive(1, true); // no seat in this office: it works where it stands
  run(os, 1);
  assert.equal(os.steeredAgentId, null);
  assert.equal(agent.state, CharacterState.TYPE);
});

test('deselecting hands a steered agent back to its own behaviour', () => {
  const { os, agent } = freeOffice();
  os.selectedAgentId = 1;
  os.setAgentActive(1, true);
  os.setHeldDirection(Direction.RIGHT);
  run(os, 0.5);
  os.setHeldDirection(null);
  run(os, 2);
  assert.equal(agent.state, CharacterState.IDLE, 'still steered: standing, not working');
  os.selectedAgentId = null;
  run(os, 2);
  assert.equal(os.steeredAgentId, null);
  assert.equal(agent.state, CharacterState.TYPE, 'back to work');
});

test('switching back to player mode releases the steered agent and the keys move the player again', () => {
  const { os, player, agent } = freeOffice();
  os.selectedAgentId = 1;
  os.setHeldDirection(Direction.RIGHT);
  run(os, 0.5);
  os.setCameraMode('player');
  const col = agent.tileCol;
  agent.wanderTimer = 1000;
  run(os, 1);
  assert.equal(os.steeredAgentId, null);
  assert.ok(agent.tileCol <= col + 1, 'the agent only finishes its step');
  assert.ok(player.tileCol > 1, 'the player walks');
});

test('taking over an agent mid-walk drops the rest of its own path', () => {
  const { os, agent } = freeOffice();
  agent.state = CharacterState.WALK;
  agent.path = [
    { col: 5, row: 3 },
    { col: 6, row: 3 },
    { col: 7, row: 3 },
  ];
  os.selectedAgentId = 1;
  os.setHeldDirection(Direction.UP);
  run(os, 1);
  os.setHeldDirection(null);
  run(os, 1);
  assert.equal(agent.tileCol, 5, 'finished the step in progress only');
  assert.ok(agent.tileRow < 3, 'then walked up');
});

// ── Clicking a character ─────────────────────────────────────────────────

test('player mode: a click on an agent frees the camera and selects it for the keys', () => {
  const { os } = office();
  const click = os.clickAgent(1);
  assert.equal(os.cameraMode, 'free');
  assert.equal(os.selectedAgentId, 1);
  assert.equal(os.cameraFollowId, 1);
  assert.deepEqual(click, { terminal: 'show', cameraModeChanged: true });
  // The keys now walk it.
  const agent = os.characters.get(1)!;
  teleport(agent, 4, 3);
  os.setHeldDirection(Direction.RIGHT);
  run(os, 0.5);
  assert.equal(os.steeredAgentId, 1);
});

test('player mode: a click on an agent already selected (from its card) still takes it over', () => {
  const { os } = office();
  os.selectAndFollow(1);
  os.clickAgent(1);
  assert.equal(os.cameraMode, 'free');
  assert.equal(os.selectedAgentId, 1, 'not toggled off');
});

test('free mode: a click selects and shows the terminal unfocused; a second click deselects and leaves it', () => {
  const { os } = office();
  os.setCameraMode('free');
  assert.deepEqual(os.clickAgent(1), { terminal: 'show', cameraModeChanged: false });
  assert.equal(os.selectedAgentId, 1);
  assert.deepEqual(os.clickAgent(1), { terminal: 'none', cameraModeChanged: false });
  assert.equal(os.selectedAgentId, null);
  assert.equal(os.cameraFollowId, null);
});

test('player mode: a click on a sub-agent keeps the mode and raises its terminal', () => {
  const { os } = office();
  const subId = os.addSubagent(1, 'tool-1');
  assert.deepEqual(os.clickAgent(subId), { terminal: 'focus', cameraModeChanged: false });
  assert.equal(os.cameraMode, 'player');
  assert.equal(os.selectedAgentId, subId);
});

test('an office without a player: a click toggles the selection and raises the terminal, as ever', () => {
  const { os } = office();
  os.removePlayer();
  assert.deepEqual(os.clickAgent(1), { terminal: 'focus', cameraModeChanged: false });
  assert.equal(os.selectedAgentId, 1);
  assert.deepEqual(os.clickAgent(1), { terminal: 'focus', cameraModeChanged: false });
  assert.equal(os.selectedAgentId, null);
  assert.equal(os.cameraMode, 'player', 'the stored mode is untouched');
});

test('the player is hit where its sprite is drawn, and nowhere else', () => {
  const { os, player } = office();
  assert.equal(os.isPlayerAt(player.x, player.y - 8), true);
  assert.equal(os.isPlayerAt(player.x + 3 * TILE_SIZE, player.y - 8), false);
  assert.equal(os.isPlayerAt(player.x, player.y - 3 * TILE_SIZE), false);
  os.removePlayer();
  assert.equal(os.isPlayerAt(player.x, player.y - 8), false, 'no player, no hit');
});

test('free mode: a click on the player gives it the keys and the camera back', () => {
  const { os, player } = freeOffice();
  os.selectedAgentId = 1;
  os.setHeldDirection(Direction.RIGHT);
  run(os, 0.5);
  os.setHeldDirection(null);
  assert.equal(os.steeredAgentId, 1);

  assert.deepEqual(os.clickPlayer(), { cameraModeChanged: true });
  assert.equal(os.cameraMode, 'player');
  assert.equal(os.cameraFocus(), player, 'the camera goes to the player');
  os.setHeldDirection(Direction.DOWN);
  run(os, 0.5);
  assert.equal(os.steeredAgentId, null, 'the agent is released');
  assert.ok(player.tileRow > 1, 'the keys walk the player');
});

test('player mode: a click on the player changes nothing', () => {
  const { os } = office();
  os.selectedAgentId = 1;
  assert.deepEqual(os.clickPlayer(), { cameraModeChanged: false });
  assert.equal(os.cameraMode, 'player');
  assert.equal(os.selectedAgentId, 1);
});

test('the player is outlined exactly while the keys and the camera are on it', () => {
  const { os, player } = office();
  run(os, 0.1);
  assert.equal(player.keysFocus, true, 'player mode');
  os.clickAgent(1);
  run(os, 0.1);
  assert.equal(player.keysFocus, false, 'free mode: the keys are on the agent');
  os.clickPlayer();
  run(os, 0.1);
  assert.equal(player.keysFocus, true);
});

test('a sub-agent is never steered', () => {
  const { os } = freeOffice();
  const subId = os.addSubagent(1, 'tool-1');
  os.selectedAgentId = subId;
  os.setHeldDirection(Direction.RIGHT);
  run(os, 1);
  assert.equal(os.steeredAgentId, null);
});

test('keys steer agents only in free mode, in an office with a player', () => {
  const { os } = office();
  assert.equal(os.keysSteerAgents(), false, 'player mode');
  os.setCameraMode('free');
  assert.equal(os.keysSteerAgents(), true);
  os.removePlayer();
  assert.equal(os.keysSteerAgents(), false, 'no player: the office as it always was');
});

test('player mode: a manual pan frees the camera and keeps the selection', () => {
  const { os } = office();
  os.selectedAgentId = 1;
  os.cameraFollowId = 1;
  assert.deepEqual(os.manualPan(), { cameraModeChanged: true });
  assert.equal(os.cameraMode, 'free');
  assert.equal(os.cameraFollowId, null);
  assert.equal(os.selectedAgentId, 1);
  assert.equal(os.cameraFocus(), null);
});

test('free mode: a manual pan only stops the follow', () => {
  const { os } = office();
  os.setCameraMode('free');
  os.cameraFollowId = 1;
  assert.deepEqual(os.manualPan(), { cameraModeChanged: false });
  assert.equal(os.cameraFollowId, null);
});

test('an office without a player: a manual pan leaves the mode alone', () => {
  const os = new OfficeState(floorLayout());
  assert.deepEqual(os.manualPan(), { cameraModeChanged: false });
  assert.equal(os.cameraMode, 'player');
});
