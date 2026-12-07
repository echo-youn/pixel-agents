import { DEFAULT_COLS, DEFAULT_NEUTRAL_COLOR, DEFAULT_ROWS } from '../../constants.js';
import type { OfficeLayout, Portal, PortalRef, TileType as TileTypeVal } from '../types.js';
import { TileType } from '../types.js';
import { getPlacementBlockedTiles } from './layoutSerializer.js';

/**
 * Portals: where one may stand, how two are linked as a pair, and when a link
 * is live. Pure — the layouts are never mutated, and nothing here knows the
 * office or the editor.
 */

/** Every map's layout by map id, the main map first. */
export type Layouts = ReadonlyMap<string, OfficeLayout>;

/** The portal on tile (col, row), or null. */
export function portalAt(layout: OfficeLayout, col: number, row: number): Portal | null {
  return layout.portals?.find((p) => p.col === col && p.row === row) ?? null;
}

function findPortal(layouts: Layouts, ref: PortalRef): Portal | null {
  return layouts.get(ref.mapId)?.portals?.find((p) => p.id === ref.portalId) ?? null;
}

function pointsAt(portal: Portal, ref: PortalRef): boolean {
  return portal.to?.mapId === ref.mapId && portal.to.portalId === ref.portalId;
}

/**
 * The portal `from` leads to, with its map — only while the link is live: both
 * portals exist and each points at the other. A link written on one end only
 * (the other map's save was lost, or its portal was deleted) leads nowhere.
 */
export function linkedPortal(
  layouts: Layouts,
  from: PortalRef,
): { mapId: string; portal: Portal } | null {
  const source = findPortal(layouts, from);
  if (!source?.to) return null;
  const target = findPortal(layouts, source.to);
  if (!target || !pointsAt(target, from)) return null;
  return { mapId: source.to.mapId, portal: target };
}

/**
 * The layout with a portal `id` on tile (col, row). Returns the layout
 * unchanged when the tile is off the grid, a wall or VOID, under furniture,
 * or already holds a portal.
 */
export function addPortal(
  layout: OfficeLayout,
  col: number,
  row: number,
  id: string,
): OfficeLayout {
  if (col < 0 || col >= layout.cols || row < 0 || row >= layout.rows) return layout;
  const tile = layout.tiles[row * layout.cols + col];
  if (tile === TileType.WALL || tile === TileType.VOID) return layout;
  if (portalAt(layout, col, row)) return layout;
  if (getPlacementBlockedTiles(layout.furniture).has(`${col},${row}`)) return layout;
  return { ...layout, portals: [...(layout.portals ?? []), { id, col, row }] };
}

/** The layout without portal `portalId`; unchanged when it has none by that id. */
export function removePortal(layout: OfficeLayout, portalId: string): OfficeLayout {
  if (!layout.portals?.some((p) => p.id === portalId)) return layout;
  return { ...layout, portals: layout.portals.filter((p) => p.id !== portalId) };
}

/** `working` with portal `ref`'s link set to `to` (undefined clears it). */
function setLink(
  layouts: Layouts,
  working: Map<string, OfficeLayout>,
  ref: PortalRef,
  to: PortalRef | undefined,
): void {
  const layout = working.get(ref.mapId) ?? layouts.get(ref.mapId);
  if (!layout?.portals) return;
  working.set(ref.mapId, {
    ...layout,
    portals: layout.portals.map((p) => {
      if (p.id !== ref.portalId) return p;
      const bare: Portal = { id: p.id, col: p.col, row: p.row };
      return to ? { ...bare, to } : bare;
    }),
  });
}

/**
 * Unlink portal `a`: its link is cleared, and so is its partner's when that
 * one points back.
 *
 * @returns Only the layouts that changed, by map id. Empty when `a` has no link.
 */
export function unlinkPortal(layouts: Layouts, a: PortalRef): Map<string, OfficeLayout> {
  const changed = new Map<string, OfficeLayout>();
  const portal = findPortal(layouts, a);
  if (!portal?.to) return changed;
  const partner = findPortal(layouts, portal.to);
  if (partner && pointsAt(partner, a)) setLink(layouts, changed, portal.to, undefined);
  setLink(layouts, changed, a, undefined);
  return changed;
}

/**
 * Link portals `a` and `b` as a pair: each points at the other, and whatever
 * either was linked with before is freed.
 *
 * @returns Only the layouts that changed, by map id. Empty (nothing linked)
 *   when either portal is missing or both stand on the same map.
 */
export function linkPortals(
  layouts: Layouts,
  a: PortalRef,
  b: PortalRef,
): Map<string, OfficeLayout> {
  if (a.mapId === b.mapId || !findPortal(layouts, a) || !findPortal(layouts, b)) return new Map();
  const changed = new Map<string, OfficeLayout>();
  for (const end of [a, b]) {
    const current: Layouts = new Map([...layouts, ...changed]);
    for (const [mapId, layout] of unlinkPortal(current, end)) changed.set(mapId, layout);
  }
  setLink(layouts, changed, a, b);
  setLink(layouts, changed, b, a);
  return changed;
}

/** The layout a new map starts from: a bare floor of the default size, no furniture and no portals. */
export function newMapLayout(): OfficeLayout {
  const size = DEFAULT_COLS * DEFAULT_ROWS;
  return {
    version: 1,
    cols: DEFAULT_COLS,
    rows: DEFAULT_ROWS,
    tiles: new Array<TileTypeVal>(size).fill(TileType.FLOOR_1),
    tileColors: Array.from({ length: size }, () => ({ ...DEFAULT_NEUTRAL_COLOR })),
    furniture: [],
  };
}
