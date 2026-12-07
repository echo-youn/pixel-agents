import type { Page } from '@playwright/test';

import { expect, test } from '../../fixtures/standalone';
import { buildSeedLayout, buildSeedMaps } from '../../helpers/layout-seed';

/**
 * Several maps in one office: the Player walks through a portal to another
 * map, the map button shows a map without walking there, and the layout
 * editor adds maps.
 *
 * Which map the office shows is canvas state, read through the e2e test hooks
 * (like the Player's tile); the map button and the editor's map row are DOM.
 */

interface MapHooksWindow extends Window {
  __pixelAgentsTestHooks?: {
    getCharacters?: () => Array<{ isPlayer?: boolean; mapId: string; tileCol: number }>;
    getShownMapId?: () => string;
    getCameraMode?: () => 'player' | 'free';
    setPlayerTile?: (col: number, row: number) => void;
  };
}

// The main map's portal at (6,6) is linked with the Garden's at (3,3).
const MAIN_PORTAL = { col: 6, row: 6 };
const SEEDED_LAYOUT = buildSeedLayout({
  portals: [{ id: 'a', ...MAIN_PORTAL, to: { mapId: 'garden', portalId: 'b' } }],
});
const SEEDED_MAPS = buildSeedMaps([
  {
    id: 'garden',
    name: 'Garden',
    layout: buildSeedLayout({
      portals: [{ id: 'b', col: 3, row: 3, to: { mapId: 'main', portalId: 'a' } }],
    }),
  },
]);
// Three tiles at a third of a second each, with room to spare.
const WALK_TIMEOUT_MS = 10_000;

function shownMap(page: Page): Promise<string | undefined> {
  return page.evaluate(() => (window as MapHooksWindow).__pixelAgentsTestHooks?.getShownMapId?.());
}

/** The map the Player stands on, or null while the office draws no Player. */
function playerMap(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const hooks = (window as MapHooksWindow).__pixelAgentsTestHooks;
    return (hooks?.getCharacters?.() ?? []).find((ch) => ch.isPlayer)?.mapId ?? null;
  });
}

async function waitForPlayer(page: Page): Promise<void> {
  await expect.poll(() => playerMap(page), { timeout: 30_000 }).not.toBeNull();
}

test.describe('Standalone / maps', () => {
  test.describe('with a Garden linked to the office', () => {
    test.use({ standaloneOptions: { seedLayout: SEEDED_LAYOUT, seedMaps: SEEDED_MAPS } });

    test('the player walks onto a portal and the office shows the map it leads to @area:standalone', async ({
      page,
      standalone,
    }) => {
      void standalone;
      await waitForPlayer(page);
      expect(await shownMap(page)).toBe('main');

      // Three tiles left of the portal, then walk right onto it.
      await page.evaluate(
        ([col, row]) =>
          (window as MapHooksWindow).__pixelAgentsTestHooks?.setPlayerTile?.(col, row),
        [MAIN_PORTAL.col - 3, MAIN_PORTAL.row] as const,
      );
      await page.keyboard.down('ArrowRight');
      try {
        await expect.poll(() => shownMap(page), { timeout: WALK_TIMEOUT_MS }).toBe('garden');
      } finally {
        await page.keyboard.up('ArrowRight');
      }
      expect(await playerMap(page)).toBe('garden');
      await expect(page.getByTestId('player-name-tag')).toBeVisible();
    });

    test('the map button shows another map and frees the camera from the player @area:standalone', async ({
      page,
      standalone,
    }) => {
      void standalone;
      await waitForPlayer(page);
      const button = page.getByTestId('map-button');
      await button.click();
      await expect(button).toHaveAttribute('aria-expanded', 'true');
      await page.getByRole('menuitemradio', { name: 'Garden', exact: true }).click();

      await expect.poll(() => shownMap(page)).toBe('garden');
      await expect
        .poll(() =>
          page.evaluate(() => (window as MapHooksWindow).__pixelAgentsTestHooks?.getCameraMode?.()),
        )
        .toBe('free');
      expect(await playerMap(page)).toBe('main');
      // The Player stayed on the office map: its name tag is not on this one.
      await expect(page.getByTestId('player-name-tag')).toHaveCount(0);
    });

    test('the layout editor hides the map button: its own map row switches maps @area:standalone', async ({
      page,
      standalone,
    }) => {
      void standalone;
      await waitForPlayer(page);
      await expect(page.getByTestId('map-button')).toBeVisible();

      await page.locator('button[title="Edit office layout"]').click();
      const bar = page.getByTestId('map-bar');
      await expect(bar).toBeVisible();
      await expect(page.getByTestId('map-button')).toHaveCount(0);

      await bar.getByRole('button', { name: 'Garden', exact: true }).click();
      await expect.poll(() => shownMap(page)).toBe('garden');
    });
  });

  test('a map added in the layout editor is still there after a reload @area:standalone', async ({
    page,
    standalone,
  }) => {
    void standalone;
    await waitForPlayer(page);
    // One map: no map button.
    await expect(page.getByTestId('map-button')).toHaveCount(0);

    await page.locator('button[title="Edit office layout"]').click();
    const bar = page.getByTestId('map-bar');
    await bar.getByRole('button', { name: 'Add map' }).click();
    await expect(bar.getByRole('button', { name: 'Map 2', exact: true })).toBeVisible();
    await expect.poll(() => shownMap(page)).not.toBe('main');

    await page.reload();
    await waitForPlayer(page);
    expect(await shownMap(page)).toBe('main');
    await page.getByTestId('map-button').click();
    await expect(page.getByRole('menuitemradio', { name: 'Map 2', exact: true })).toBeVisible();
  });
});
