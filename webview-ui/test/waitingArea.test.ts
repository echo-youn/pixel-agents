/**
 * A Directory's waiting Area: between turns its agents leave their chairs at once and
 * wander inside the Area only, until their next turn sends them back to their seat.
 *
 * Run with: npm test
 */

import assert from 'node:assert/strict';

import { beforeAll, test } from 'vitest';

import { AREA_DEFAULT_COLORS } from '../src/constants.js';
import { OfficeState } from '../src/office/engine/officeState.js';
import type { LoadedAssetData } from '../src/office/layout/furnitureCatalog.js';
import { buildDynamicCatalog } from '../src/office/layout/furnitureCatalog.js';
import type { OfficeLayout } from '../src/office/types.js';
import { CharacterState, TileType } from '../src/office/types.js';

const COLS = 10;
const ROWS = 6;
const AREA = 'Lounge';

beforeAll(() => {
  const chair: LoadedAssetData['catalog'][number] = {
    id: 'TEST_CHAIR',
    label: 'chair',
    category: 'chairs',
    width: 16,
    height: 16,
    footprintW: 1,
    footprintH: 1,
    isDesk: false,
  };
  assert.ok(buildDynamicCatalog({ catalog: [chair], sprites: { TEST_CHAIR: [['c']] } }));
});

/** A floor with a chair at (1,1) and `AREA` painted on the tiles `inArea` accepts. */
function layout(inArea: (col: number, row: number) => boolean): OfficeLayout {
  const areaTiles: Array<string | null> = [];
  for (let row = 0; row < ROWS; row++) {
    for (let col = 0; col < COLS; col++) areaTiles.push(inArea(col, row) ? AREA : null);
  }
  return {
    version: 1,
    cols: COLS,
    rows: ROWS,
    tiles: new Array<TileType>(COLS * ROWS).fill(TileType.FLOOR_1),
    furniture: [{ uid: 'a', type: 'TEST_CHAIR', col: 1, row: 1 }],
    areas: [{ label: AREA, color: AREA_DEFAULT_COLORS[0] }],
    areaTiles,
  };
}

/** The right-hand columns, away from the chair. */
const lounge = (col: number): boolean => col >= 7;

/** Run the office for `seconds` in 1/30 s frames, calling `each` after every frame. */
function run(os: OfficeState, seconds: number, each?: () => void): void {
  for (let t = 0; t < seconds; t += 1 / 30) {
    os.update(1 / 30);
    each?.();
  }
}

function officeWithAgent(directoryName: string | undefined, l = layout(lounge)): OfficeState {
  const os = new OfficeState(l);
  os.setWaitingAreas({ app: AREA });
  os.addAgent(1, 0, 0, 'a', true, directoryName);
  return os;
}

test('a turn that ends sends the agent straight to its waiting Area, where it stays', () => {
  const os = officeWithAgent('app');
  const ch = os.characters.get(1)!;
  run(os, 1);
  assert.equal(ch.state, CharacterState.TYPE, 'working in its chair');

  os.setAgentActive(1, false);
  run(os, 0.2);
  assert.equal(ch.state, CharacterState.WALK, 'no pause before it leaves');

  run(os, 15);
  assert.ok(lounge(ch.tileCol), `in the Area (col ${ch.tileCol})`);

  // Ten minutes: more wander moves than ever sent an agent back to its chair.
  let left = false;
  run(os, 600, () => {
    if (ch.state !== CharacterState.WALK && !lounge(ch.tileCol)) left = true;
    if (ch.state === CharacterState.TYPE) left = true;
  });
  assert.equal(left, false, 'never rests outside the Area, never sits back down');
});

test('its next turn walks it back to its seat', () => {
  const os = officeWithAgent('app');
  const ch = os.characters.get(1)!;
  os.setAgentActive(1, false);
  run(os, 20);
  os.setAgentActive(1, true);
  run(os, 20);
  assert.equal(ch.state, CharacterState.TYPE);
  assert.deepEqual([ch.tileCol, ch.tileRow], [1, 1]);
});

test('a restored agent at rest goes to its waiting Area too', () => {
  const os = officeWithAgent('app');
  const ch = os.characters.get(1)!;
  os.restAgent(1);
  run(os, 20);
  assert.ok(lounge(ch.tileCol));
});

test('without a waiting Area the agent has none', () => {
  const other = officeWithAgent('other');
  assert.equal(other.waitingTilesFor(other.characters.get(1)!), null, 'another Directory');
  const none = officeWithAgent(undefined);
  assert.equal(none.waitingTilesFor(none.characters.get(1)!), null, 'no Directory');
});

test('an Area the map does not have, or with no walkable tile, means the whole map', () => {
  const absent = officeWithAgent(
    'app',
    layout(() => false),
  );
  assert.equal(absent.waitingTilesFor(absent.characters.get(1)!), null);
  // The Area covers the chair's tile only: a chair is not walkable.
  const blocked = officeWithAgent(
    'app',
    layout((col, row) => col === 1 && row === 1),
  );
  assert.equal(blocked.waitingTilesFor(blocked.characters.get(1)!), null);
});

test('the Area repainted in the editor moves where the agent waits', () => {
  const os = officeWithAgent('app');
  const ch = os.characters.get(1)!;
  assert.ok(os.waitingTilesFor(ch)!.every((t) => lounge(t.col)));
  os.rebuildMap(
    ch.mapId,
    layout((col) => col === 5),
  );
  assert.ok(os.waitingTilesFor(ch)!.every((t) => t.col === 5));
});
