/**
 * Several maps in one office (the OfficeState half): every map keeps its own
 * tiles, seats and pets, one is shown, and a character lives on exactly one.
 *
 * What these tests pin is what showing another map must NOT do — move, reseat
 * or lose anyone — and what happens to characters the office is not looking at.
 *
 * Run with: npm test
 */

import assert from 'node:assert/strict';

import { beforeAll, test } from 'vitest';

import {
  applyImportedMainLayout,
  applyLayoutLoaded,
  applyMapsLoaded,
  createMapsEchoGate,
} from '../src/office/engine/mapMessages.js';
import { OfficeState } from '../src/office/engine/officeState.js';
import type { LoadedAssetData } from '../src/office/layout/furnitureCatalog.js';
import { buildDynamicCatalog } from '../src/office/layout/furnitureCatalog.js';
import { isWalkable } from '../src/office/layout/tileMap.js';
import type { Character, OfficeLayout, OfficeMap } from '../src/office/types.js';
import { TILE_SIZE, TileType } from '../src/office/types.js';

beforeAll(() => {
  const catalog: LoadedAssetData['catalog'] = [
    {
      id: 'CHAIR',
      label: 'CHAIR',
      category: 'chairs',
      width: 16,
      height: 16,
      footprintW: 1,
      footprintH: 1,
      isDesk: false,
    },
  ];
  assert.ok(buildDynamicCatalog({ catalog, sprites: { CHAIR: [['']] } }));
});

/** A 9×7 floor with a chair (a seat) at each given spot, uid → [col, row]. */
function layoutWith(chairs: Record<string, [number, number]>, cols = 9, rows = 7): OfficeLayout {
  return {
    version: 1,
    cols,
    rows,
    tiles: new Array<TileType>(cols * rows).fill(TileType.FLOOR_1),
    furniture: Object.entries(chairs).map(([uid, [col, row]]) => ({
      uid,
      type: 'CHAIR',
      col,
      row,
    })),
  };
}

const mainLayout = (): OfficeLayout => layoutWith({ a: [2, 2], b: [4, 2] });
const gardenLayout = (): OfficeLayout => layoutWith({ g: [3, 3] });
const garden = (): OfficeMap => ({ id: 'm2', name: 'Garden', layout: gardenLayout() });

/** An office with the main map (seats a, b) and the Garden (seat g). */
function office(): OfficeState {
  const os = new OfficeState(mainLayout());
  os.setExtraMaps([garden()]);
  return os;
}

const ch = (os: OfficeState, id: number): Character => os.characters.get(id)!;

function run(os: OfficeState, seconds: number): void {
  for (let t = 0; t < seconds; t += 1 / 30) os.update(1 / 30);
}

/** Stand a character on a tile of map `mapId`, as a trip through a portal would. */
function park(c: Character, mapId: string, col: number, row: number): void {
  c.mapId = mapId;
  c.tileCol = col;
  c.tileRow = row;
  c.x = col * TILE_SIZE + TILE_SIZE / 2;
  c.y = row * TILE_SIZE + TILE_SIZE / 2;
  c.path = [];
}

test('the office starts on the main map and lists every map, main first', () => {
  const os = office();
  assert.equal(os.shownMapId, 'main');
  assert.deepEqual(os.getMaps(), [
    { id: 'main', name: 'Office' },
    { id: 'm2', name: 'Garden' },
  ]);
  assert.deepEqual([...os.getLayouts().keys()], ['main', 'm2']);
  os.setExtraMaps([garden()], 'HQ');
  assert.equal(os.getMaps()[0].name, 'HQ');
});

test('showing another map moves and reseats no one', () => {
  const os = office();
  os.addAgent(1, undefined, undefined, 'a', true);
  const { seatId, x, y } = ch(os, 1);

  os.setShownMap('m2');

  assert.equal(os.shownMapId, 'm2');
  assert.deepEqual(
    [ch(os, 1).seatId, ch(os, 1).x, ch(os, 1).y, ch(os, 1).mapId],
    [seatId, x, y, 'main'],
  );
  assert.deepEqual([...os.seats.keys()], ['g'], "the shown map's seats");
  assert.equal(os.getLayout().furniture[0].uid, 'g');
});

test('a character on another map is neither drawn nor clickable', () => {
  const os = office();
  os.addAgent(1, undefined, undefined, 'a', true);
  const { x, y } = ch(os, 1);
  assert.equal(os.getCharacterAt(x, y - 4), 1);

  os.setShownMap('m2');

  assert.equal(
    os.getCharacters().some((c) => c.id === 1),
    false,
  );
  assert.equal(os.getCharacterAt(x, y - 4), null);
  assert.equal(
    os.getAllCharacters().some((c) => c.id === 1),
    true,
  );
});

test('a map that is not shown stands still', () => {
  const os = office();
  os.addAgent(1, undefined, undefined, 'a', true);
  os.setAgentActive(1, false);
  ch(os, 1).seatTimer = 0;
  os.setShownMap('m2');
  const { x, y, state } = ch(os, 1);

  run(os, 30);

  assert.deepEqual([ch(os, 1).x, ch(os, 1).y, ch(os, 1).state], [x, y, state]);
});

test('unknown map ids are ignored', () => {
  const os = office();
  os.setShownMap('nope');
  assert.equal(os.shownMapId, 'main');
  assert.equal(os.mapOfSeat('nope'), null);
  assert.equal(os.mapOfSeat(null), null);
});

test('new agents sit on the main map first, then on the next map, then stand on main', () => {
  const os = office();
  for (const id of [1, 2, 3, 4]) os.addAgent(id, undefined, undefined, undefined, true);

  assert.deepEqual(
    [1, 2, 3, 4].map((id) => ch(os, id).mapId),
    ['main', 'main', 'm2', 'main'],
  );
  assert.deepEqual(new Set([ch(os, 1).seatId, ch(os, 2).seatId]), new Set(['a', 'b']));
  assert.equal(ch(os, 3).seatId, 'g');
  assert.equal(ch(os, 4).seatId, null);
  assert.ok(isWalkable(ch(os, 4).tileCol, ch(os, 4).tileRow, os.tileMap, os.blockedTiles));
});

test('seats fill the same way whatever map is shown', () => {
  const os = office();
  os.setShownMap('m2');
  os.addAgent(1, undefined, undefined, undefined, true);
  assert.equal(ch(os, 1).mapId, 'main');
  assert.ok(['a', 'b'].includes(ch(os, 1).seatId!));
  assert.equal(os.mapOfSeat(ch(os, 1).seatId), 'main');
});

test('an agent asked onto a seat of another map appears on that map', () => {
  const os = office();
  os.addAgent(1, undefined, undefined, 'g', true);
  assert.equal(ch(os, 1).mapId, 'm2');
  assert.deepEqual([ch(os, 1).tileCol, ch(os, 1).tileRow], [3, 3]);
  assert.equal(os.mapOfSeat('g'), 'm2');
});

test("a Teammate is seated on the map of its lead's seat", () => {
  const os = new OfficeState(mainLayout());
  os.setExtraMaps([{ id: 'm2', name: 'Garden', layout: layoutWith({ g: [3, 3], h: [5, 3] }) }]);
  os.addAgent(1, undefined, undefined, 'g', true);
  os.addAgent(2, undefined, undefined, undefined, true, undefined, 1);
  assert.equal(ch(os, 2).seatId, 'h');
  assert.equal(ch(os, 2).mapId, 'm2');
});

test("a sub-agent appears on the map of its lead's seat", () => {
  const os = office();
  os.addAgent(1, undefined, undefined, 'g', true);
  const sub = os.addSubagent(1, 'tool-1');
  assert.equal(ch(os, sub).mapId, 'm2');
  assert.equal(ch(os, sub).matrixEffect, null, 'no spawn effect on a map nobody sees');
  assert.ok(Math.abs(ch(os, sub).tileCol - 3) <= 1 && Math.abs(ch(os, sub).tileRow - 3) <= 1);
});

test('an agent that leaves a map nobody sees is gone at once', () => {
  const os = office();
  os.addAgent(1, undefined, undefined, 'a', true);
  os.selectedAgentId = 1;
  os.setShownMap('m2');

  os.removeAgent(1);

  assert.equal(os.characters.has(1), false);
  assert.equal(os.getLayouts().size, 2);
  os.setShownMap('main');
  assert.equal(os.seats.get('a')!.assigned, false);
});

test('sub-agents that leave a map nobody sees are gone at once', () => {
  const os = office();
  os.addAgent(1, undefined, undefined, 'a', true);
  const one = os.addSubagent(1, 'tool-1');
  const two = os.addSubagent(1, 'tool-2');
  const three = os.addSubagent(1, 'tool-3');
  os.setShownMap('m2');

  os.removeSubagent(1, 'tool-1');
  assert.equal(os.characters.has(one), false);
  assert.equal(os.getSubagentId(1, 'tool-1'), null);

  os.removeAllSubagents(1);
  assert.equal(os.characters.has(two), false);
  assert.equal(os.characters.has(three), false);
  assert.equal(os.subagentMeta.size, 0);
  assert.equal(os.subagentIdMap.size, 0);
});

test('an agent that appears on a map nobody sees skips the spawn effect', () => {
  const os = office();
  os.setShownMap('m2');
  os.addAgent(9);
  assert.equal(ch(os, 9).mapId, 'main');
  assert.equal(ch(os, 9).matrixEffect, null);
  os.addAgent(10, undefined, undefined, 'g');
  assert.equal(ch(os, 10).matrixEffect, 'spawn', 'the shown map still plays it');
});

test('showing another map drops the selection of a character left behind', () => {
  const os = office();
  os.addAgent(1, undefined, undefined, 'a', true);
  os.addAgent(2, undefined, undefined, 'g', true);
  os.selectedAgentId = 1;
  os.cameraFollowId = 1;
  os.hoveredAgentId = 1;

  os.setShownMap('m2');
  assert.deepEqual([os.selectedAgentId, os.cameraFollowId, os.hoveredAgentId], [null, null, null]);

  os.selectedAgentId = 2;
  os.cameraFollowId = 2;
  os.setShownMap('m2');
  assert.deepEqual([os.selectedAgentId, os.cameraFollowId], [2, 2], 'same map: kept');
});

test('showing another map asks the camera to snap', () => {
  const os = office();
  assert.equal(os.cameraSnapPending, false);
  os.setShownMap('m2');
  assert.equal(os.cameraSnapPending, true);
});

test('a layout that arrives again leaves everyone on their map and seat', () => {
  const os = office();
  os.addAgent(1, undefined, undefined, 'a', true);
  os.addAgent(2, undefined, undefined, 'g', true);
  os.addAgent(3, undefined, undefined, 'b', true);
  park(ch(os, 3), 'm2', 6, 5); // steered out through a portal; its seat stays on main
  os.addAgent(4, undefined, undefined, undefined, true); // seatless, on main
  park(ch(os, 4), 'm2', 7, 5);
  os.spawnPlayer('echo');
  park(os.player!, 'm2', 1, 5);
  os.setShownMap('m2');
  const before = [1, 2, 3, 4].map((id) => [ch(os, id).mapId, ch(os, id).seatId]);

  os.rebuildMap('main', mainLayout());
  os.setExtraMaps([garden()]);

  assert.deepEqual(
    [1, 2, 3, 4].map((id) => [ch(os, id).mapId, ch(os, id).seatId]),
    before,
  );
  assert.deepEqual([ch(os, 3).tileCol, ch(os, 3).tileRow], [6, 5], 'not pulled back to its seat');
  assert.equal(os.shownMapId, 'm2');
  assert.equal(os.player!.mapId, 'm2');
  os.setShownMap('main');
  assert.equal(os.seats.get('b')!.assigned, true, 'its seat is still its own');
});

test('a reconnect naming the same seat leaves an agent on the map it walked to', () => {
  const os = office();
  os.addAgent(1, undefined, undefined, 'a', true);
  park(ch(os, 1), 'm2', 6, 5);
  os.syncAgent(1, 0, 0, 'a');
  assert.equal(ch(os, 1).mapId, 'm2');
  assert.deepEqual([ch(os, 1).tileCol, ch(os, 1).tileRow], [6, 5]);
});

test('rebuilding one map reseats only the characters of that map', () => {
  const os = office();
  os.addAgent(1, undefined, undefined, 'a', true);
  os.addAgent(2, undefined, undefined, 'g', true);

  // The Garden loses its chair and gains another.
  os.rebuildMap('m2', layoutWith({ k: [5, 5] }));

  assert.equal(ch(os, 1).seatId, 'a');
  assert.equal(ch(os, 2).seatId, 'k');
  assert.equal(ch(os, 2).mapId, 'm2');
});

test('a grid that grows left shifts only the characters of that map', () => {
  const os = office();
  os.addAgent(1, undefined, undefined, undefined, true);
  os.addAgent(2, undefined, undefined, undefined, true);
  os.addAgent(3, undefined, undefined, undefined, true);
  os.addAgent(4, undefined, undefined, undefined, true); // seatless on main
  park(ch(os, 4), 'main', 6, 5);
  const gardenCol = ch(os, 3).tileCol;

  os.rebuildMap('main', layoutWith({ a: [3, 2], b: [5, 2] }, 10, 7), { col: 1, row: 0 });

  assert.equal(ch(os, 4).tileCol, 7);
  assert.equal(ch(os, 3).tileCol, gardenCol);
});

test('a deleted map sends its characters to the main map', () => {
  const os = office();
  os.addAgent(1, undefined, undefined, 'a', true);
  os.addAgent(2, undefined, undefined, 'g', true); // seated in the Garden
  os.addAgent(3, undefined, undefined, 'b', true);
  park(ch(os, 3), 'm2', 6, 5); // visiting the Garden, seat on main
  os.spawnPlayer('echo');
  park(os.player!, 'm2', 1, 5);
  os.setShownMap('m2');
  os.selectedAgentId = 2;

  os.setExtraMaps([]);

  assert.equal(os.shownMapId, 'main');
  assert.deepEqual(os.getMaps(), [{ id: 'main', name: 'Office' }]);
  assert.equal(os.player!.mapId, 'main');
  assert.ok(isWalkable(os.player!.tileCol, os.player!.tileRow, os.tileMap, os.blockedTiles));
  assert.equal(ch(os, 2).mapId, 'main');
  assert.equal(ch(os, 2).seatId, null, 'main has no free seat left');
  assert.ok(isWalkable(ch(os, 2).tileCol, ch(os, 2).tileRow, os.tileMap, os.blockedTiles));
  assert.equal(ch(os, 3).mapId, 'main');
  assert.equal(ch(os, 3).seatId, 'b');
  assert.deepEqual([ch(os, 3).tileCol, ch(os, 3).tileRow], [4, 2], 'back on its seat');
  assert.equal(ch(os, 1).seatId, 'a');
});

test("a deleted map's seat is given up by an agent standing elsewhere", () => {
  const os = office();
  os.addAgent(1, undefined, undefined, 'g', true);
  park(ch(os, 1), 'main', 6, 5);
  os.setExtraMaps([]);
  assert.equal(ch(os, 1).mapId, 'main');
  assert.equal(ch(os, 1).seatId, null);
  assert.deepEqual([ch(os, 1).tileCol, ch(os, 1).tileRow], [6, 5]);
});

test('the saved seats are the same whatever map is shown', () => {
  const os = office();
  os.addAgent(1, undefined, undefined, 'a', true);
  os.addAgent(2, undefined, undefined, 'g', true);
  const onMain = os.getPersistableSeats();
  os.setShownMap('m2');
  assert.deepEqual(os.getPersistableSeats(), onMain);
});

test('the Player appears on the main map whatever map is shown', () => {
  const os = office();
  os.setShownMap('m2');
  os.spawnPlayer('echo');
  assert.equal(os.player!.mapId, 'main');
  assert.equal(os.getCharacters().includes(os.player!), false);
  assert.equal(os.isPlayerAt(os.player!.x, os.player!.y - 4), false);
  os.setShownMap('main');
  assert.equal(os.getCharacters().includes(os.player!), true);
});

test('each map keeps its own pets out of the other', () => {
  const os = office();
  assert.deepEqual(os.pets, []);
  os.setShownMap('m2');
  assert.deepEqual(os.pets, []);
  assert.deepEqual(os.getLayouts().get('main')!.pets, []);
});

test('shown-map listeners hear each change once', () => {
  const os = office();
  const heard: string[] = [];
  const stop = os.subscribeShownMap((id) => heard.push(id));
  os.setShownMap('m2');
  os.setShownMap('m2');
  os.setShownMap('nope');
  assert.deepEqual(heard, ['m2']);
  os.setExtraMaps([]); // the shown map is deleted
  assert.deepEqual(heard, ['m2', 'main']);
  stop();
  os.setExtraMaps([garden()]);
  os.setShownMap('m2');
  assert.deepEqual(heard, ['m2', 'main']);
});

test('a main layout that arrives while another map is shown changes the main map only', () => {
  const os = office();
  os.addAgent(1, undefined, undefined, 'g', true);
  os.setShownMap('m2');
  const shownBefore = os.getLayouts().get('m2');
  const changedMain = layoutWith({ a: [2, 2], b: [4, 2], c: [6, 2] });

  const applied = applyLayoutLoaded(os, changedMain);

  assert.ok(applied);
  assert.equal(os.getLayouts().get('m2'), shownBefore);
  assert.equal(os.getLayout(), shownBefore, 'the shown map is still the Garden');
  assert.equal(os.getLayouts().get('main')!.furniture.length, 3);
  assert.equal(os.shownMapId, 'm2');
  assert.equal(ch(os, 1).seatId, 'g');
  assert.equal(os.mapOfSeat('c'), 'main');
});

test('a main layout of an unknown version is not applied', () => {
  const os = office();
  const before = os.getLayouts().get('main');
  assert.equal(applyLayoutLoaded(os, { ...mainLayout(), version: 2 }), null);
  assert.equal(applyLayoutLoaded(os, null), null);
  assert.equal(os.getLayouts().get('main'), before);
});

test("mapsLoaded brings in the valid maps and the main map's name", () => {
  const os = new OfficeState(mainLayout());
  applyMapsLoaded(
    os,
    [
      { id: 'm2', name: 'Garden', layout: gardenLayout() },
      { id: 'm3', name: 'Broken', layout: { version: 9 } },
      { id: 'm4', name: 'No layout' },
      'junk',
    ],
    'HQ',
  );
  assert.deepEqual(os.getMaps(), [
    { id: 'main', name: 'HQ' },
    { id: 'm2', name: 'Garden' },
  ]);
  assert.equal(os.mapOfSeat('g'), 'm2');
  assert.doesNotThrow(() => applyMapsLoaded(os, 'junk', undefined));
  assert.deepEqual(os.getMaps(), [{ id: 'main', name: 'Office' }]);
});

test('the layout editor locks the map and stills the portals while it is open', () => {
  const os = office();
  os.setEditing(true);
  assert.deepEqual([os.mapLocked, os.portalsEnabled], [true, false]);
  os.setEditing(false);
  assert.deepEqual([os.mapLocked, os.portalsEnabled], [false, true]);
});

test("closing the layout editor brings the Player's map back while the camera is on the Player", () => {
  const os = office();
  os.spawnPlayer('echo');
  os.setEditing(true);
  os.setShownMap('m2'); // the editor's map row
  assert.equal(os.cameraMode, 'player');

  os.setEditing(false);

  assert.equal(os.shownMapId, 'main', 'the keys walk the Player: its map is the one shown');
  assert.ok(os.getCharacters().includes(os.player!));
});

test('closing the layout editor with a free camera leaves the edited map on screen', () => {
  const os = office();
  os.spawnPlayer('echo');
  os.setCameraMode('free');
  os.setEditing(true);
  os.setShownMap('m2');
  os.setEditing(false);
  assert.equal(os.shownMapId, 'm2');
});

test('the camera does not chase a Player that is on another map', () => {
  const os = office();
  os.spawnPlayer('echo');
  os.setEditing(true);
  os.setShownMap('m2');
  assert.equal(os.cameraMode, 'player');
  assert.equal(os.cameraFocus(), null);
  assert.equal(os.cameraFollowTarget(), undefined);
});

test("the main layout is the main map's whatever map is shown", () => {
  const os = office();
  os.setShownMap('m2');
  assert.equal(os.getMainLayout().furniture[0].uid, 'a');
  assert.equal(os.getLayout().furniture[0].uid, 'g');
});

test('an imported layout replaces the main map and says whether that is the map on screen', () => {
  const os = office();
  const imported = layoutWith({ z: [1, 1] });
  assert.equal(applyImportedMainLayout(os, imported), true);
  assert.equal(os.getMainLayout().furniture[0].uid, 'z');

  os.setShownMap('m2');
  const shown = os.getLayout();
  assert.equal(applyImportedMainLayout(os, layoutWith({ y: [1, 1] })), false);
  assert.equal(os.getLayout(), shown, 'the Garden on screen is untouched');
  assert.equal(os.getMainLayout().furniture[0].uid, 'y');
});

test('a maps list is applied only once every change this office sent has been answered', () => {
  const gate = createMapsEchoGate(() => 0, 5000);
  assert.equal(gate.received(), true, "nothing sent: another office's change");
  gate.sent();
  gate.sent();
  assert.equal(
    gate.received(),
    false,
    'the answer to the first: older than what this office shows',
  );
  assert.equal(gate.received(), true, 'the answer to the last');
  assert.equal(gate.received(), true);
});

test('an answer that never comes stops holding lists back after the timeout', () => {
  let now = 0;
  const gate = createMapsEchoGate(() => now, 5000);
  gate.sent();
  gate.sent();
  now = 5000;
  assert.equal(gate.received(), false, 'one answer still owed, and not yet late');
  gate.sent();
  now = 10_001;
  assert.equal(gate.received(), true, 'two owed, but the last change is older than the timeout');
  assert.equal(gate.received(), true);
});

test('a map just added survives the answer to the save that went out before it', () => {
  // The editor saved the Garden, then added a map: two answers are on their way.
  const os = office();
  const gate = createMapsEchoGate(() => 0, 5000);
  const added: OfficeMap = { id: 'm3', name: 'Map 3', layout: gardenLayout() };
  gate.sent(); // saveMap(Garden)
  gate.sent(); // saveMap(Map 3)
  os.setExtraMaps([garden(), added]);
  os.setShownMap('m3');

  // The first answer lists the maps as they were before the new one.
  if (gate.received()) applyMapsLoaded(os, [garden()], undefined);
  assert.equal(os.shownMapId, 'm3', 'not dropped by the stale list');

  if (gate.received()) applyMapsLoaded(os, [garden(), added], undefined);
  assert.equal(os.shownMapId, 'm3');
  assert.equal(os.getMaps().length, 3);
});
