/**
 * The camera mode a browser remembers: following the Player, or free.
 *
 * Run with: npm test
 */

import assert from 'node:assert/strict';

import { test } from 'vitest';

import { loadCameraMode, parseCameraMode, saveCameraMode } from '../src/office/cameraMode.js';

test("only a stored 'free' is free; anything else follows the Player", () => {
  assert.equal(parseCameraMode('free'), 'free');
  assert.equal(parseCameraMode('player'), 'player');
  assert.equal(parseCameraMode(null), 'player');
  assert.equal(parseCameraMode('x'), 'player');
});

test('without a usable localStorage, loading is the default and saving does not throw', () => {
  // The Node runner has no localStorage (and a browser may refuse it).
  assert.equal(loadCameraMode(), 'player');
  assert.doesNotThrow(() => saveCameraMode('free'));
});
