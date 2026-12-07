/**
 * The Player's direction keys: which key means which way, and which of the
 * held ones wins.
 *
 * Run with: npm test
 */

import assert from 'node:assert/strict';

import { test } from 'vitest';

import {
  directionForCode,
  heldDirection,
  pressKey,
  releaseKey,
} from '../src/office/engine/playerKeys.js';
import { Direction } from '../src/office/types.js';

test('WASD and the arrow keys name the four directions, by physical key', () => {
  assert.equal(directionForCode('KeyW'), Direction.UP);
  assert.equal(directionForCode('KeyA'), Direction.LEFT);
  assert.equal(directionForCode('KeyS'), Direction.DOWN);
  assert.equal(directionForCode('KeyD'), Direction.RIGHT);
  assert.equal(directionForCode('ArrowUp'), Direction.UP);
  assert.equal(directionForCode('ArrowLeft'), Direction.LEFT);
  assert.equal(directionForCode('ArrowDown'), Direction.DOWN);
  assert.equal(directionForCode('ArrowRight'), Direction.RIGHT);
});

test('anything else is no direction — a key VALUE least of all (an IME changes those)', () => {
  assert.equal(directionForCode('KeyR'), null);
  assert.equal(directionForCode('w'), null);
  assert.equal(directionForCode('ㅈ'), null);
  assert.equal(directionForCode('Process'), null);
  assert.equal(directionForCode(''), null);
});

test('no key held, no direction', () => {
  assert.equal(heldDirection([]), null);
});

test('the key pressed last wins', () => {
  assert.equal(heldDirection(pressKey(pressKey([], 'KeyW'), 'KeyD')), Direction.RIGHT);
});

test('releasing the last key falls back to the one still held', () => {
  assert.equal(heldDirection(releaseKey(['KeyW', 'KeyD'], 'KeyD')), Direction.UP);
  assert.equal(heldDirection(releaseKey(['KeyW'], 'KeyW')), null);
});

test("a key's auto-repeat does not reorder the held keys", () => {
  assert.deepEqual(pressKey(['KeyW', 'KeyD'], 'KeyW'), ['KeyW', 'KeyD']);
});

test('W and the up arrow are separate keys: releasing one leaves the other', () => {
  assert.equal(heldDirection(releaseKey(['KeyW', 'ArrowUp'], 'KeyW')), Direction.UP);
});

test('a key that is no direction is never held', () => {
  assert.deepEqual(pressKey([], 'KeyR'), []);
  assert.deepEqual(releaseKey(['KeyW'], 'KeyR'), ['KeyW']);
});

test('pressing and releasing never change the list they are given', () => {
  const held = ['KeyW'];
  pressKey(held, 'KeyD');
  releaseKey(held, 'KeyW');
  assert.deepEqual(held, ['KeyW']);
});
