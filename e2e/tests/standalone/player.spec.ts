import type { Page } from '@playwright/test';

import { expect, test } from '../../fixtures/standalone';
import {
  arrangeNextClaudeInvocation,
  claudeScenario,
  waitForClaudeHookSetup,
} from '../../helpers/mock-claude';
import { sendHookEvent, sessionStartStartup } from '../../helpers/hooks';
import { clickAddAgent, openSettingsModal, setSettings } from '../../helpers/webview';

/**
 * The Player: the character the office's user steers with WASD / the arrow
 * keys, named after the OS user running the server, and the camera's two modes
 * (following the Player, or free — where the keys steer the selected agent).
 *
 * The Player is drawn on the canvas only, so its tile and the camera mode are
 * read through the e2e test hooks; the name tag and the camera button are DOM.
 */

interface PlayerHooksWindow extends Window {
  __pixelAgentsTestHooks?: {
    getCharacters?: () => Array<{
      id: number;
      isPlayer?: boolean;
      tileCol: number;
      tileRow: number;
    }>;
    selectAgent?: (id: number) => void;
    getCameraMode?: () => 'player' | 'free';
    getTiles?: () => { tiles: number[] };
  };
}

type Tile = { col: number; row: number };

const WASD = ['KeyW', 'KeyA', 'KeyS', 'KeyD'];
const ARROWS = ['ArrowUp', 'ArrowLeft', 'ArrowDown', 'ArrowRight'];
// One tile takes a third of a second (16 px at 48 px/s).
const STEP_TIMEOUT_MS = 2_000;
// Long enough for a step to have shown, had the key steered.
const NO_STEP_WAIT_MS = 800;

/** The Player's tile, or null while the office draws no Player. */
function playerTile(page: Page): Promise<Tile | null> {
  return page.evaluate(() => {
    const hooks = (window as PlayerHooksWindow).__pixelAgentsTestHooks;
    const player = (hooks?.getCharacters?.() ?? []).find((ch) => ch.isPlayer);
    return player ? { col: player.tileCol, row: player.tileRow } : null;
  });
}

async function waitForPlayer(page: Page): Promise<Tile> {
  await expect.poll(() => playerTile(page), { timeout: 30_000 }).not.toBeNull();
  return (await playerTile(page))!;
}

function cameraMode(page: Page): Promise<string | undefined> {
  return page.evaluate(() =>
    (window as PlayerHooksWindow).__pixelAgentsTestHooks?.getCameraMode?.(),
  );
}

/** Hold `code` until the Player leaves its tile (or the timeout), then release. Whether it moved. */
async function holdKeyMoves(page: Page, code: string): Promise<boolean> {
  const from = (await playerTile(page))!;
  await page.keyboard.down(code);
  let moved = false;
  const deadline = Date.now() + STEP_TIMEOUT_MS;
  while (!moved && Date.now() < deadline) {
    await page.waitForTimeout(50);
    const at = (await playerTile(page))!;
    moved = at.col !== from.col || at.row !== from.row;
  }
  await page.keyboard.up(code);
  // Let the step in progress finish, so the next key starts from a tile.
  await page.waitForTimeout(400);
  return moved;
}

/** How many of `codes` moved the Player. Wherever it stands, a wall can block some, never all four. */
async function keysThatMove(page: Page, codes: string[]): Promise<number> {
  let moved = 0;
  for (const code of codes) if (await holdKeyMoves(page, code)) moved++;
  return moved;
}

test.describe('Standalone / player', () => {
  test('the player wears the OS user name and walks with WASD and the arrow keys, until the camera is free @area:standalone', async ({
    page,
    standalone,
  }) => {
    void standalone;
    await waitForPlayer(page);
    await expect(page.getByTestId('player-name-tag')).toHaveText(/\S/);

    expect(await keysThatMove(page, WASD)).toBeGreaterThan(0);
    expect(await keysThatMove(page, ARROWS)).toBeGreaterThan(0);

    // A free camera: the keys no longer walk the player.
    await page.getByTestId('camera-mode-button').click();
    await expect.poll(() => cameraMode(page)).toBe('free');
    expect(await keysThatMove(page, [...WASD, ...ARROWS])).toBe(0);
  });

  test('the camera mode button switches modes and the choice survives a reload @area:standalone', async ({
    page,
    standalone,
  }) => {
    void standalone;
    await waitForPlayer(page);
    const button = page.getByTestId('camera-mode-button');
    await expect.poll(() => cameraMode(page)).toBe('player');
    await expect(button).toHaveAttribute('aria-pressed', 'true');

    await button.click();
    await expect.poll(() => cameraMode(page)).toBe('free');
    await expect(button).toHaveAttribute('aria-pressed', 'false');

    await page.reload();
    await waitForPlayer(page);
    await expect.poll(() => cameraMode(page)).toBe('free');
    await expect(page.getByTestId('camera-mode-button')).toHaveAttribute('aria-pressed', 'false');
  });

  test('an open modal takes the keys: the player stands still until it closes @area:standalone', async ({
    page,
    standalone,
  }) => {
    void standalone;
    const start = await waitForPlayer(page);
    const settings = await openSettingsModal(page);
    for (const code of WASD) {
      await page.keyboard.down(code);
      await page.waitForTimeout(NO_STEP_WAIT_MS / 2);
      await page.keyboard.up(code);
    }
    expect(await playerTile(page)).toEqual(start);

    await settings.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(settings).toBeHidden();
    expect(await keysThatMove(page, WASD)).toBeGreaterThan(0);
  });

  test('a read-only office has no player and no camera button @area:standalone', async ({
    page,
    standalone,
  }) => {
    void standalone;
    await waitForPlayer(page);
    const bareUrl = new URL(page.url());
    bareUrl.search = '';
    const spectator = await page.context().newPage();
    await spectator.addInitScript(() => {
      (window as unknown as { __PIXEL_AGENTS_E2E?: boolean }).__PIXEL_AGENTS_E2E = true;
    });
    try {
      await spectator.goto(bareUrl.toString());
      await expect
        .poll(
          () =>
            spectator.evaluate(
              () =>
                (window as PlayerHooksWindow).__pixelAgentsTestHooks?.getTiles?.()?.tiles.length ??
                0,
            ),
          { timeout: 30_000 },
        )
        .toBeGreaterThan(0);
      // Settle before the negative assertions: the name, were it coming,
      // rides the webviewReady handshake that just completed.
      await spectator.waitForTimeout(2_000);
      expect(await playerTile(spectator)).toBeNull();
      await expect(spectator.getByTestId('camera-mode-button')).toHaveCount(0);
      await expect(spectator.getByTestId('player-name-tag')).toHaveCount(0);
    } finally {
      await spectator.close();
    }
  });
});

test.describe('Standalone / steering an agent', () => {
  test('with a free camera the keys walk the selected agent, not the player @area:standalone', async ({
    page,
    standalone,
  }) => {
    await setSettings(page, { hooksEnabled: true, watchAllSessions: true, debugView: false });
    const playerStart = await waitForPlayer(page);
    await sendHookEvent(
      standalone.hookServerConfig,
      sessionStartStartup('steered-agent-session', standalone.workspaceDir),
    );

    /** The first agent's id and tile, or null while the office shows none. */
    const agent = () =>
      page.evaluate(() => {
        const hooks = (window as PlayerHooksWindow).__pixelAgentsTestHooks;
        const ch = (hooks?.getCharacters?.() ?? []).find((c) => c.id > 0);
        return ch ? { id: ch.id, col: ch.tileCol, row: ch.tileRow } : null;
      });
    await expect.poll(agent, { timeout: 15_000 }).not.toBeNull();
    const agentId = (await agent())!.id;

    await page.getByTestId('camera-mode-button').click();
    await expect.poll(() => cameraMode(page)).toBe('free');
    await page.evaluate(
      (id) => (window as PlayerHooksWindow).__pixelAgentsTestHooks?.selectAgent?.(id),
      agentId,
    );

    // Held long enough to leave any tile: a wall can block one way, never all four.
    const visited = new Set<string>();
    for (const code of WASD) {
      await page.keyboard.down(code);
      await page.waitForTimeout(NO_STEP_WAIT_MS);
      await page.keyboard.up(code);
      await page.waitForTimeout(400);
      const at = (await agent())!;
      visited.add(`${at.col},${at.row}`);
    }
    expect(visited.size).toBeGreaterThan(1);
    expect(await playerTile(page)).toEqual(playerStart);

    // Left alone, a steered agent stays where the keys put it.
    const left = await agent();
    await page.waitForTimeout(3_000);
    expect(await agent()).toEqual(left);
  });
});

test.describe('Standalone / player and the terminal', () => {
  // Same platform limit as terminal.spec.ts: the PTY spawns the mock's bash wrapper.
  test.skip(process.platform === 'win32', 'PTY spawn of the .cmd mock shim is untested on Windows');
  test.use({ standaloneOptions: { mockClaude: true } });

  test('typing in a terminal does not move the player @area:standalone', async ({
    page,
    standalone,
  }) => {
    await waitForClaudeHookSetup(standalone.tmpHome);
    await arrangeNextClaudeInvocation(
      standalone.tmpHome,
      claudeScenario('player terminal typing').holdOpenFor(60_000).build(),
    );
    await waitForPlayer(page);

    await clickAddAgent(page);
    const terminal = page.locator('.xterm').first();
    await expect(terminal).toContainText('mock claude session', { timeout: 15_000 });
    await terminal.click();
    await expect(page.locator('.xterm-helper-textarea').first()).toBeFocused();

    const start = (await playerTile(page))!;
    await page.keyboard.type('wasd');
    for (const code of [...WASD, ...ARROWS]) {
      await page.keyboard.down(code);
      await page.waitForTimeout(NO_STEP_WAIT_MS / 4);
      await page.keyboard.up(code);
    }
    await page.waitForTimeout(NO_STEP_WAIT_MS);
    expect(await playerTile(page)).toEqual(start);
  });
});
