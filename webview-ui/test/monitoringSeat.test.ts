/**
 * A monitoring agent (its session has a live monitor) stays in its seat between turns:
 * it does not go to its waiting Area or wander, until its last monitor ends.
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
const SEAT = [1, 1];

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

/** The right-hand columns, away from the chair. */
const lounge = (col: number): boolean => col >= 7;

/** A floor with a chair at SEAT and `AREA` painted on the lounge columns when `withArea`. */
function layout(withArea: boolean): OfficeLayout {
  const areaTiles: Array<string | null> = [];
  for (let row = 0; row < ROWS; row++) {
    for (let col = 0; col < COLS; col++) areaTiles.push(withArea && lounge(col) ? AREA : null);
  }
  return {
    version: 1,
    cols: COLS,
    rows: ROWS,
    tiles: new Array<TileType>(COLS * ROWS).fill(TileType.FLOOR_1),
    furniture: [{ uid: 'a', type: 'TEST_CHAIR', col: SEAT[0], row: SEAT[1] }],
    areas: [{ label: AREA, color: AREA_DEFAULT_COLORS[0] }],
    areaTiles,
  };
}

/** Run the office for `seconds` in 1/30 s frames, calling `each` after every frame. */
function run(os: OfficeState, seconds: number, each?: () => void): void {
  for (let t = 0; t < seconds; t += 1 / 30) {
    os.update(1 / 30);
    each?.();
  }
}

/** An office whose agent 1 sits on the chair; with `withArea` its Directory waits in the lounge. */
function officeWithAgent(withArea = true): OfficeState {
  const os = new OfficeState(layout(withArea));
  os.setWaitingAreas({ app: AREA });
  os.addAgent(1, 0, 0, 'a', true, 'app');
  return os;
}

const atSeat = (ch: { tileCol: number; tileRow: number }): boolean =>
  ch.tileCol === SEAT[0] && ch.tileRow === SEAT[1];

test('a turn that ends while a monitor lives leaves the agent in its seat', () => {
  for (const withArea of [true, false]) {
    const os = officeWithAgent(withArea);
    const ch = os.characters.get(1)!;
    run(os, 1);
    os.setAgentMonitoring(1, true);
    os.setAgentActive(1, false);

    // Ten minutes: longer than any seat rest, more wander pauses than any roaming cycle.
    let left = false;
    run(os, 600, () => {
      if (ch.state !== CharacterState.TYPE || !atSeat(ch)) left = true;
    });
    assert.equal(left, false, `never leaves its seat (waiting Area: ${withArea})`);
    assert.equal(ch.isActive, false, 'seated, not working');
  }
});

test('a monitor started while the agent waits in its Area walks it back to its seat', () => {
  const os = officeWithAgent();
  const ch = os.characters.get(1)!;
  os.setAgentActive(1, false);
  run(os, 20);
  assert.ok(lounge(ch.tileCol), 'waiting in the Area');

  os.setAgentMonitoring(1, true);
  run(os, 20);
  assert.equal(ch.state, CharacterState.TYPE);
  assert.ok(atSeat(ch));
});

test('a turn that ends on the way to the seat still ends in the seat', () => {
  const os = officeWithAgent();
  const ch = os.characters.get(1)!;
  os.setAgentActive(1, false);
  run(os, 20);
  os.setAgentMonitoring(1, true);
  os.setAgentActive(1, true);
  run(os, 0.5);
  assert.equal(ch.state, CharacterState.WALK, 'walking back to work');

  os.setAgentActive(1, false);
  run(os, 20);
  assert.equal(ch.state, CharacterState.TYPE);
  assert.ok(atSeat(ch));
});

test('the last monitor ending between turns sends the agent to its waiting Area at once', () => {
  const os = officeWithAgent();
  const ch = os.characters.get(1)!;
  os.setAgentMonitoring(1, true);
  os.setAgentActive(1, false);
  run(os, 5);
  assert.ok(atSeat(ch));

  os.setAgentMonitoring(1, false);
  run(os, 0.2);
  assert.equal(ch.state, CharacterState.WALK, 'no pause before it leaves');
  run(os, 15);
  assert.ok(lounge(ch.tileCol), `in the Area (col ${ch.tileCol})`);
});

test('a monitor ending during a turn leaves the working agent in its seat', () => {
  const os = officeWithAgent();
  const ch = os.characters.get(1)!;
  os.setAgentMonitoring(1, true);
  run(os, 1);
  os.setAgentMonitoring(1, false);
  run(os, 5);
  assert.equal(ch.state, CharacterState.TYPE);
  assert.ok(atSeat(ch));
});
