import { describe, expect, it } from 'vitest';

import { playerName } from '../src/playerName.js';

describe('playerName', () => {
  it("is the OS user's name", () => {
    expect(playerName(() => ({ username: 'echo' }))).toBe('echo');
  });

  it("falls back to 'player' when the OS user can't be read", () => {
    expect(
      playerName(() => {
        throw new Error('no user');
      }),
    ).toBe('player');
  });

  it("falls back to 'player' for an empty name", () => {
    expect(playerName(() => ({ username: '' }))).toBe('player');
  });

  it('reads the real OS user by default', () => {
    expect(playerName().length).toBeGreaterThan(0);
  });
});
