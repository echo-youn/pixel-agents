/**
 * Walking through a portal, and going back to work from another map.
 *
 * Only the Player and the agent the keys steer travel, and only by stepping
 * onto a linked portal. The shown map follows whoever the camera is on. An
 * agent that starts working away from its seat's map returns to it.
 *
 * Run with: npm test
 */

import assert from 'node:assert/strict';

import { beforeAll, test } from 'vitest';

import { OfficeState } from '../src/office/engine/officeState.js';
import type { LoadedAssetData } from '../src/office/layout/furnitureCatalog.js';
import { buildDynamicCatalog } from '../src/office/layout/furnitureCatalog.js';
import type { Character, OfficeLayout, PlacedFurniture, Portal } from '../src/office/types.js';
import { CharacterState, Direction, TILE_SIZE, TileType } from '../src/office/types.js';

beforeAll(() => {
  const item = (id: string, category: string): LoadedAssetData['catalog'][number] => ({
    id,
    label: id,
    category,
    width: 16,
    height: 16,
    footprintW: 1,
    footprintH: 1,
    isDesk: false,
  });
  const catalog = [item('CHAIR', 'chairs'), item('CRATE', 'misc')];
  assert.ok(buildDynamicCatalog({ catalog, sprites: { CHAIR: [['']], CRATE: [['']] } }));
});

function layoutWith(portals: Portal[], furniture: PlacedFurniture[] = []): OfficeLayout {
  const cols = 9;
  const rows = 7;
  return {
    version: 1,
    cols,
    rows,
    tiles: new Array<TileType>(cols * rows).fill(TileType.FLOOR_1),
    furniture,
    portals,
  };
}

const chair = (uid: string, col: number, row: number): PlacedFurniture => ({
  uid,
  type: 'CHAIR',
  col,
  row,
});

const A: Portal = { id: 'a', col: 5, row: 5, to: { mapId: 'm2', portalId: 'b' } };
const B: Portal = { id: 'b', col: 3, row: 3, to: { mapId: 'main', portalId: 'a' } };

/**
 * The main map (seat s at 2,2; portal a at 5,5) linked with the Garden (portal
 * b at 3,3), and a Player parked at (1,1) of the main map.
 */
function office(opts: { main?: OfficeLayout; garden?: OfficeLayout } = {}): {
  os: OfficeState;
  player: Character;
} {
  const os = new OfficeState(opts.main ?? layoutWith([A], [chair('s', 2, 2)]));
  os.setExtraMaps([{ id: 'm2', name: 'Garden', layout: opts.garden ?? layoutWith([B]) }]);
  os.spawnPlayer('echo');
  const player = os.player!;
  put(player, 1, 1);
  os.cameraSnapPending = false;
  return { os, player };
}

function put(c: Character, col: number, row: number, mapId?: string): void {
  if (mapId) c.mapId = mapId;
  c.tileCol = col;
  c.tileRow = row;
  c.x = col * TILE_SIZE + TILE_SIZE / 2;
  c.y = row * TILE_SIZE + TILE_SIZE / 2;
  c.path = [];
  c.moveProgress = 0;
}

function run(os: OfficeState, seconds: number): void {
  for (let t = 0; t < seconds; t += 1 / 30) os.update(1 / 30);
}

/** Run until `done`, at most `seconds`. */
function runUntil(os: OfficeState, done: () => boolean, seconds = 5): void {
  for (let t = 0; t < seconds && !done(); t += 1 / 30) os.update(1 / 30);
}

const ch = (os: OfficeState, id: number): Character => os.characters.get(id)!;
const at = (c: Character): [number, number] => [c.tileCol, c.tileRow];

/** An agent seated on `s` (main), standing idle and at rest on tile (col,row) of `mapId`. */
function agentAt(os: OfficeState, id: number, col: number, row: number, mapId = 'main'): Character {
  os.addAgent(id, undefined, undefined, 's', true);
  const c = ch(os, id);
  os.setAgentActive(id, false);
  c.state = CharacterState.IDLE;
  c.seatTimer = 0;
  c.wanderTimer = 1e6; // stays put unless told otherwise
  put(c, col, row, mapId);
  return c;
}

test('the Player steps onto a portal and stands on the linked one, and the office shows that map', () => {
  const { os, player } = office();
  put(player, 4, 5);
  os.setHeldDirection(Direction.RIGHT);

  runUntil(os, () => player.mapId === 'm2');

  assert.equal(player.mapId, 'm2');
  assert.deepEqual(at(player), [3, 3]);
  assert.equal(player.dir, Direction.RIGHT, 'keeps the way it faced');
  assert.equal(os.shownMapId, 'm2');
  assert.equal(os.cameraSnapPending, true);
  assert.ok(os.getCharacters().includes(player));
});

test('a held key walks on from the arrival portal instead of bouncing back', () => {
  const { os, player } = office();
  put(player, 4, 5);
  os.setHeldDirection(Direction.RIGHT);
  runUntil(os, () => player.mapId === 'm2');

  run(os, 2);

  assert.equal(player.mapId, 'm2');
  assert.ok(player.tileCol >= 5, `walked on to the right (col ${player.tileCol})`);
  assert.equal(player.tileRow, 3);
});

test('standing on the arrival portal does nothing; walking back onto it returns', () => {
  const { os, player } = office();
  put(player, 4, 5);
  os.setHeldDirection(Direction.RIGHT);
  runUntil(os, () => player.mapId === 'm2');
  os.setHeldDirection(null);
  run(os, 2);
  assert.equal(player.mapId, 'm2', 'arriving is not walking onto it');
  assert.deepEqual(at(player), [3, 3]);

  os.setHeldDirection(Direction.RIGHT);
  runUntil(os, () => player.tileCol === 4);
  os.setHeldDirection(Direction.LEFT);
  runUntil(os, () => player.mapId === 'main');

  assert.equal(player.mapId, 'main');
  assert.deepEqual(at(player), [5, 5]);
  assert.equal(os.shownMapId, 'main');
});

test('a portal with no link, or a link only one end holds, is plain floor', () => {
  for (const main of [
    layoutWith([{ id: 'a', col: 5, row: 5 }]),
    layoutWith([{ id: 'a', col: 5, row: 5, to: { mapId: 'm2', portalId: 'nope' } }]),
  ]) {
    const { os, player } = office({ main });
    put(player, 4, 5);
    os.setHeldDirection(Direction.RIGHT);
    run(os, 1.5);
    assert.equal(player.mapId, 'main');
    assert.ok(player.tileCol > 5, 'walked across it');
  }
  const { os, player } = office({ garden: layoutWith([{ id: 'b', col: 3, row: 3 }]) });
  put(player, 4, 5);
  os.setHeldDirection(Direction.RIGHT);
  run(os, 1.5);
  assert.equal(player.mapId, 'main');
});

test('a destination under furniture or a wall is not entered', () => {
  const walled = layoutWith([B]);
  walled.tiles[3 * walled.cols + 3] = TileType.WALL;
  for (const garden of [layoutWith([B], [{ uid: 'c', type: 'CRATE', col: 3, row: 3 }]), walled]) {
    const { os, player } = office({ garden });
    put(player, 4, 5);
    // One step: a step that has begun always finishes, on the portal.
    os.setHeldDirection(Direction.RIGHT);
    os.update(1 / 30);
    os.setHeldDirection(null);
    assert.doesNotThrow(() => run(os, 1));
    assert.equal(player.mapId, 'main');
    assert.deepEqual(at(player), [5, 5]);
    assert.equal(os.shownMapId, 'main');
  }
});

test('an agent walking on its own crosses a portal without travelling', () => {
  const { os } = office();
  const c = agentAt(os, 1, 4, 5);
  c.state = CharacterState.WALK;
  c.path = [
    { col: 5, row: 5 },
    { col: 6, row: 5 },
  ];

  run(os, 2);

  assert.equal(c.mapId, 'main');
  assert.equal(os.shownMapId, 'main');
});

test('a sub-agent standing on a portal stays', () => {
  const { os } = office();
  os.addAgent(1, undefined, undefined, 's', true);
  const sub = ch(os, os.addSubagent(1, 'tool-1'));
  put(sub, 5, 5);
  run(os, 2);
  assert.equal(sub.mapId, 'main');
});

test('the agent the keys steer travels, the office follows it, and it keeps its seat', () => {
  const { os } = office();
  const c = agentAt(os, 1, 4, 5);
  os.setCameraMode('free');
  os.selectedAgentId = 1;
  os.cameraFollowId = 1;
  os.setHeldDirection(Direction.RIGHT);

  runUntil(os, () => c.mapId === 'm2');

  assert.equal(c.mapId, 'm2');
  assert.deepEqual(at(c), [3, 3]);
  assert.equal(os.shownMapId, 'm2');
  assert.equal(c.seatId, 's');
  assert.equal(os.mapOfSeat('s'), 'main');
  assert.equal(os.selectedAgentId, 1, 'still selected');
  assert.equal(os.steeredAgentId, 1, 'still steered');
});

test('in free mode a Player finishing a step onto a portal does not change the shown map', () => {
  const { os, player } = office();
  put(player, 4, 5);
  os.setHeldDirection(Direction.RIGHT);
  os.update(1 / 30); // the step has begun
  os.setCameraMode('free');

  run(os, 1.5);

  assert.equal(player.mapId, 'm2', 'the step it had begun still ends on the portal');
  assert.equal(os.shownMapId, 'main');
  os.setCameraMode('player');
  assert.equal(os.shownMapId, 'm2', 'back on the Player: its map');
});

test('an agent that starts working on a shown seat map appears at the portal it came through and walks to its seat', () => {
  const { os } = office();
  const c = agentAt(os, 1, 6, 5, 'm2');

  os.setAgentActive(1, true);

  assert.equal(c.mapId, 'main');
  assert.deepEqual(at(c), [5, 5]);
  assert.notEqual(c.state, CharacterState.TYPE);
  runUntil(os, () => c.state === CharacterState.TYPE, 10);
  assert.deepEqual(at(c), [2, 2]);
});

test('the portal linked with the map it left wins over the first one', () => {
  const first: Portal = { id: 'z', col: 7, row: 1 };
  const { os } = office({ main: layoutWith([first, A], [chair('s', 2, 2)]) });
  const c = agentAt(os, 1, 6, 5, 'm2');
  os.setAgentActive(1, true);
  assert.deepEqual(at(c), [5, 5]);
});

test('with no portal linked to the map it left, it appears at the first walkable portal', () => {
  const blocked: Portal = { id: 'y', col: 7, row: 1 };
  const open: Portal = { id: 'z', col: 7, row: 3 };
  const main = layoutWith(
    [blocked, open],
    [chair('s', 2, 2), { uid: 'c', type: 'CRATE', col: 7, row: 1 }],
  );
  const { os } = office({ main });
  const c = agentAt(os, 1, 6, 5, 'm2');
  os.setAgentActive(1, true);
  assert.deepEqual(at(c), [7, 3]);
});

test('with no portal on its seat map it sits down at once', () => {
  const { os } = office({ main: layoutWith([], [chair('s', 2, 2)]) });
  const c = agentAt(os, 1, 6, 5, 'm2');
  os.setAgentActive(1, true);
  assert.equal(c.mapId, 'main');
  assert.deepEqual(at(c), [2, 2]);
  assert.equal(c.state, CharacterState.TYPE);
});

test('an agent that starts working while another map is shown sits down at once', () => {
  const { os } = office();
  const c = agentAt(os, 1, 6, 5, 'm2');
  os.setShownMap('m2');

  os.setAgentActive(1, true);

  assert.equal(c.mapId, 'main');
  assert.deepEqual(at(c), [2, 2]);
  assert.equal(c.state, CharacterState.TYPE);
  assert.equal(os.getCharacters().includes(c), false, 'left the shown map');
});

test('a steered agent that starts working returns only once the keys let it go', () => {
  const { os } = office();
  const c = agentAt(os, 1, 4, 5);
  os.setCameraMode('free');
  os.selectedAgentId = 1;
  os.setHeldDirection(Direction.RIGHT);
  runUntil(os, () => c.mapId === 'm2');

  os.setAgentActive(1, true);
  os.update(1 / 30);
  assert.equal(c.mapId, 'm2', 'still steered');

  os.selectedAgentId = null;
  os.update(1 / 30);
  assert.equal(c.mapId, 'main');
  assert.deepEqual(at(c), [2, 2], 'the Garden is shown: seated at once');
});

test('an agent with no seat stays where it is when it starts working', () => {
  const { os } = office({ main: layoutWith([A]) });
  os.addAgent(1, undefined, undefined, undefined, true);
  const c = ch(os, 1);
  put(c, 6, 5, 'm2');
  os.setAgentActive(1, false);
  os.setAgentActive(1, true);
  assert.equal(c.mapId, 'm2');
});

test('an agent at rest away from its seat map wanders there and never sits', () => {
  const { os } = office();
  const c = agentAt(os, 1, 6, 5, 'm2');
  c.wanderTimer = 0;
  c.wanderLimit = 1;
  os.setShownMap('m2');
  let sat = false;
  assert.doesNotThrow(() => {
    for (let t = 0; t < 120; t += 1 / 30) {
      os.update(1 / 30);
      if (c.state === CharacterState.TYPE) sat = true;
    }
  });
  assert.equal(sat, false);
  assert.equal(c.mapId, 'm2');
  assert.equal(c.seatId, 's');
});

test('picking a map shows it and takes the camera off the Player', () => {
  const { os } = office();
  assert.deepEqual(os.showMap('m2'), { cameraModeChanged: true });
  assert.equal(os.cameraMode, 'free');
  assert.equal(os.shownMapId, 'm2');

  assert.deepEqual(os.showMap('main'), { cameraModeChanged: false }, 'already free');
  assert.equal(os.shownMapId, 'main');
  assert.deepEqual(os.showMap('nope'), { cameraModeChanged: false });
  assert.deepEqual(os.showMap('main'), { cameraModeChanged: false });
  assert.equal(os.shownMapId, 'main');
});

test("a click on the Player shows the Player's map", () => {
  const { os } = office();
  os.showMap('m2');
  assert.deepEqual(os.clickPlayer(), { cameraModeChanged: true });
  assert.equal(os.shownMapId, 'main');
});

test('opening an agent on another map shows that map', () => {
  const { os } = office();
  agentAt(os, 1, 6, 5, 'm2');
  assert.deepEqual(os.selectAndFollow(1), { cameraModeChanged: true });
  assert.equal(os.shownMapId, 'm2');
  assert.deepEqual([os.selectedAgentId, os.cameraFollowId], [1, 1]);

  agentAt(os, 2, 6, 5, 'm2');
  assert.deepEqual(os.selectAndFollow(2), { cameraModeChanged: false }, 'same map, already free');
  assert.equal(os.selectedAgentId, 2);
  assert.deepEqual(os.selectAndFollow(99), { cameraModeChanged: false });
});

test('a launch does not pull the office to another map', () => {
  const { os } = office();
  agentAt(os, 1, 6, 5, 'm2');
  assert.deepEqual(os.selectAndFollow(1, { switchMap: false }), { cameraModeChanged: false });
  assert.equal(os.shownMapId, 'main');
  assert.equal(os.selectedAgentId, null);
  assert.equal(os.cameraMode, 'player');
});

test('while the map is locked nothing but a deleted map changes what is shown', () => {
  const { os } = office();
  agentAt(os, 1, 6, 5, 'm2');
  os.mapLocked = true;

  assert.deepEqual(os.showMap('m2'), { cameraModeChanged: false });
  assert.deepEqual(os.selectAndFollow(1), { cameraModeChanged: false });
  assert.equal(os.shownMapId, 'main');
  assert.equal(os.selectedAgentId, null);
  assert.equal(os.cameraMode, 'player');

  os.mapLocked = false;
  os.showMap('m2');
  os.mapLocked = true;
  os.setExtraMaps([]);
  assert.equal(os.shownMapId, 'main');
});

test('while portals are off (the layout editor is open) nobody travels', () => {
  const { os, player } = office();
  os.portalsEnabled = false;
  put(player, 4, 5);
  os.setHeldDirection(Direction.RIGHT);
  os.update(1 / 30);
  os.setHeldDirection(null);
  run(os, 1);
  assert.deepEqual(at(player), [5, 5]);
  assert.equal(player.mapId, 'main');
  assert.equal(os.shownMapId, 'main');
});
