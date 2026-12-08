/**
 * Unit tests for the pure portal rules (office/layout/portals.ts): where a
 * portal may stand, how two are linked as a pair, and when a link is live.
 *
 * Run with: npm test
 */

import assert from 'node:assert/strict';

import { beforeAll, describe, test } from 'vitest';

import { DEFAULT_COLS, DEFAULT_ROWS } from '../src/constants.js';
import type { LoadedAssetData } from '../src/office/layout/furnitureCatalog.js';
import { buildDynamicCatalog } from '../src/office/layout/furnitureCatalog.js';
import {
  addPortal,
  linkedPortal,
  linkPortals,
  newMapLayout,
  portalAt,
  removePortal,
  unlinkPortal,
} from '../src/office/layout/portals.js';
import type { OfficeLayout, PlacedFurniture, Portal } from '../src/office/types.js';
import { TileType } from '../src/office/types.js';

beforeAll(() => {
  const catalog: LoadedAssetData['catalog'] = [
    {
      id: 'COFFEE',
      label: 'COFFEE',
      category: 'misc',
      width: 16,
      height: 16,
      footprintW: 1,
      footprintH: 1,
      isDesk: false,
    },
  ];
  assert.ok(buildDynamicCatalog({ catalog, sprites: { COFFEE: [['']] } }));
});

function floorLayout(portals: Portal[] = [], furniture: PlacedFurniture[] = []): OfficeLayout {
  const cols = 6;
  const rows = 6;
  const tiles = new Array(cols * rows).fill(TileType.FLOOR_1);
  tiles[0] = TileType.WALL;
  return { version: 1, cols, rows, tiles, furniture, portals };
}

const refA = { mapId: 'main', portalId: 'a' };
const refB = { mapId: 'm2', portalId: 'b' };
const refC = { mapId: 'm2', portalId: 'c' };

function twoMaps(): Map<string, OfficeLayout> {
  return new Map([
    ['main', floorLayout([{ id: 'a', col: 1, row: 1 }])],
    [
      'm2',
      floorLayout([
        { id: 'b', col: 2, row: 2 },
        { id: 'c', col: 3, row: 3 },
      ]),
    ],
  ]);
}

/** The layouts with the changed ones swapped in. */
function applied(
  layouts: Map<string, OfficeLayout>,
  changed: Map<string, OfficeLayout>,
): Map<string, OfficeLayout> {
  const next = new Map(layouts);
  for (const [id, layout] of changed) next.set(id, layout);
  return next;
}

describe('linking portals as a pair', () => {
  test('an unlinked portal has no other end', () => {
    assert.equal(linkedPortal(twoMaps(), refA), null);
  });

  test('linking writes both ends and makes the link live both ways', () => {
    const layouts = twoMaps();
    const changed = linkPortals(layouts, refA, refB);
    assert.deepEqual([...changed.keys()].sort(), ['m2', 'main']);
    const after = applied(layouts, changed);
    assert.deepEqual(linkedPortal(after, refA), {
      mapId: 'm2',
      portal: { id: 'b', col: 2, row: 2, to: refA },
    });
    assert.deepEqual(linkedPortal(after, refB), {
      mapId: 'main',
      portal: { id: 'a', col: 1, row: 1, to: refB },
    });
  });

  test('a link only one end points at is not live', () => {
    const layouts = twoMaps();
    layouts.set('main', floorLayout([{ id: 'a', col: 1, row: 1, to: refB }]));
    assert.equal(linkedPortal(layouts, refA), null);
    assert.equal(linkedPortal(layouts, refB), null);
  });

  test('a link to a portal or map that is gone is not live', () => {
    const layouts = twoMaps();
    layouts.set(
      'main',
      floorLayout([{ id: 'a', col: 1, row: 1, to: { mapId: 'gone', portalId: 'x' } }]),
    );
    assert.equal(linkedPortal(layouts, refA), null);
    assert.equal(linkedPortal(layouts, { mapId: 'gone', portalId: 'x' }), null);
  });

  test('relinking frees the previous partner', () => {
    const layouts = twoMaps();
    const linked = applied(layouts, linkPortals(layouts, refA, refB));
    const changed = linkPortals(linked, refA, refC);
    assert.deepEqual([...changed.keys()].sort(), ['m2', 'main']);
    const after = applied(linked, changed);
    assert.equal(after.get('m2')!.portals!.find((p) => p.id === 'b')!.to, undefined);
    assert.deepEqual(linkedPortal(after, refA)?.portal.id, 'c');
    assert.equal(linkedPortal(after, refB), null);
  });

  test('unlinking clears both ends', () => {
    const layouts = twoMaps();
    const linked = applied(layouts, linkPortals(layouts, refA, refB));
    const after = applied(linked, unlinkPortal(linked, refA));
    assert.equal(after.get('main')!.portals![0].to, undefined);
    assert.equal(after.get('m2')!.portals![0].to, undefined);
  });

  test('unlinking a portal with no link changes nothing', () => {
    assert.equal(unlinkPortal(twoMaps(), refA).size, 0);
  });

  test('two portals of one map are not linked', () => {
    assert.equal(linkPortals(twoMaps(), refB, refC).size, 0);
  });

  test('linking a portal that does not exist changes nothing', () => {
    assert.equal(linkPortals(twoMaps(), refA, { mapId: 'm2', portalId: 'nope' }).size, 0);
  });
});

describe('placing portals', () => {
  test('a portal goes on a floor tile and is found there', () => {
    const layout = addPortal(floorLayout(), 2, 3, 'p');
    assert.deepEqual(layout.portals, [{ id: 'p', col: 2, row: 3 }]);
    assert.deepEqual(portalAt(layout, 2, 3), { id: 'p', col: 2, row: 3 });
    assert.equal(portalAt(layout, 3, 3), null);
  });

  test('not on a wall, off the grid, or under furniture', () => {
    const layout = floorLayout([], [{ uid: 'f', type: 'COFFEE', col: 4, row: 4 }]);
    assert.equal(addPortal(layout, 0, 0, 'p'), layout);
    assert.equal(addPortal(layout, -1, 2, 'p'), layout);
    assert.equal(addPortal(layout, 6, 2, 'p'), layout);
    assert.equal(addPortal(layout, 4, 4, 'p'), layout);
  });

  test('one portal per tile', () => {
    const once = addPortal(floorLayout(), 1, 1, 'p');
    assert.equal(addPortal(once, 1, 1, 'q'), once);
  });

  test('removing a portal, and removing one that is not there', () => {
    const layout = floorLayout([{ id: 'p', col: 1, row: 1 }]);
    assert.deepEqual(removePortal(layout, 'p').portals, []);
    assert.equal(removePortal(layout, 'nope'), layout);
  });

  test('a layout saved before portals has none', () => {
    const layout = floorLayout();
    delete layout.portals;
    assert.equal(portalAt(layout, 1, 1), null);
    assert.equal(removePortal(layout, 'p'), layout);
  });
});

describe('a new map', () => {
  test('is a bare floor of the default size', () => {
    const layout = newMapLayout();
    assert.equal(layout.cols, DEFAULT_COLS);
    assert.equal(layout.rows, DEFAULT_ROWS);
    assert.equal(layout.tiles.length, DEFAULT_COLS * DEFAULT_ROWS);
    assert.ok(layout.tiles.every((t) => t === TileType.FLOOR_1));
    assert.deepEqual(layout.tileColors![0], { h: 0, s: 0, b: 0, c: 0 });
    assert.deepEqual(layout.furniture, []);
  });
});
