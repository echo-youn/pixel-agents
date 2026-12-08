/**
 * Saving maps from the layout editor (office/editor/mapSave.ts): which message
 * saves which map, what a portal may be linked to, and the debounced saver
 * that must never save one map's layout under another map's id.
 *
 * Run with: npm test
 */

import assert from 'node:assert/strict';

import { afterEach, beforeEach, test, vi } from 'vitest';

import type { ClientMessage } from '../../core/src/messages.js';
import { createLayoutSaver, linkTargets, saveMessageFor } from '../src/office/editor/mapSave.js';
import type { OfficeLayout, Portal } from '../src/office/types.js';
import { TileType } from '../src/office/types.js';

function layout(portals: Portal[] = [], cols = 6): OfficeLayout {
  return {
    version: 1,
    cols,
    rows: 6,
    tiles: new Array<TileType>(cols * 6).fill(TileType.FLOOR_1),
    furniture: [],
    portals,
  };
}

const DEBOUNCE = 500;
let sent: ClientMessage[];

beforeEach(() => {
  vi.useFakeTimers();
  sent = [];
});
afterEach(() => vi.useRealTimers());

test('the main map is saved as the layout, any other as a map', () => {
  const l = layout();
  assert.deepEqual(saveMessageFor('main', 'Office', l), { type: 'saveLayout', layout: l });
  assert.deepEqual(saveMessageFor('m2', 'Garden', l), {
    type: 'saveMap',
    id: 'm2',
    name: 'Garden',
    layout: l,
  });
});

test('a portal can be linked to the portals of the other maps, named by map and tile', () => {
  const layouts = new Map([
    [
      'main',
      layout([
        { id: 'a', col: 1, row: 1 },
        { id: 'a2', col: 4, row: 4 },
      ]),
    ],
    ['m2', layout([{ id: 'b', col: 2, row: 2 }])],
    ['m3', layout([{ id: 'c', col: 0, row: 5 }])],
  ]);
  const names = new Map([
    ['main', 'Office'],
    ['m2', 'Garden'],
    ['m3', 'Roof'],
  ]);
  assert.deepEqual(linkTargets(layouts, names, { mapId: 'main', portalId: 'a' }), [
    { ref: { mapId: 'm2', portalId: 'b' }, label: 'Garden (2,2)' },
    { ref: { mapId: 'm3', portalId: 'c' }, label: 'Roof (0,5)' },
  ]);
  assert.deepEqual(
    linkTargets(new Map([['main', layout()]]), names, { mapId: 'main', portalId: 'a' }),
    [],
  );
});

test('a scheduled save goes out after the debounce, as scheduled', () => {
  const saver = createLayoutSaver((m) => sent.push(m), DEBOUNCE);
  const l1 = layout([], 6);
  saver.schedule('m2', 'Garden', l1);
  vi.advanceTimersByTime(DEBOUNCE - 1);
  assert.deepEqual(sent, []);
  vi.advanceTimersByTime(1);
  assert.deepEqual(sent, [{ type: 'saveMap', id: 'm2', name: 'Garden', layout: l1 }]);
});

test('a newer save of the same map replaces the pending one', () => {
  const saver = createLayoutSaver((m) => sent.push(m), DEBOUNCE);
  const l1 = layout([], 6);
  const l2 = layout([], 7);
  saver.schedule('m2', 'Garden', l1);
  vi.advanceTimersByTime(DEBOUNCE - 1);
  saver.schedule('m2', 'Garden', l2);
  vi.advanceTimersByTime(DEBOUNCE);
  assert.deepEqual(sent, [{ type: 'saveMap', id: 'm2', name: 'Garden', layout: l2 }]);
});

test("a save pending for one map is never sent under another map's id", () => {
  const saver = createLayoutSaver((m) => sent.push(m), DEBOUNCE);
  const garden = layout([], 6);
  const office = layout([], 7);
  saver.schedule('m2', 'Garden', garden);
  saver.schedule('main', 'Office', office);
  assert.deepEqual(
    sent,
    [{ type: 'saveMap', id: 'm2', name: 'Garden', layout: garden }],
    'the first goes out at once',
  );
  vi.advanceTimersByTime(DEBOUNCE);
  assert.deepEqual(sent[1], { type: 'saveLayout', layout: office });
  assert.equal(sent.length, 2);
});

test('flush sends the pending save now, once', () => {
  const saver = createLayoutSaver((m) => sent.push(m), DEBOUNCE);
  saver.schedule('m2', 'Garden', layout());
  saver.flush();
  assert.equal(sent.length, 1);
  vi.advanceTimersByTime(DEBOUNCE * 2);
  assert.equal(sent.length, 1);
  saver.flush();
  assert.equal(sent.length, 1, 'nothing pending: nothing sent');
});
