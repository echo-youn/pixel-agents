import { MAIN_MAP_ID } from '../../../../core/src/constants.js';
import { isRecord } from '../../../../core/src/isRecord.js';
import { migrateLayoutColors } from '../layout/layoutSerializer.js';
import type { OfficeLayout, OfficeMap } from '../types.js';
import type { OfficeState } from './officeState.js';

/**
 * The two messages that bring layouts into the office, applied to an
 * OfficeState. Kept out of the React message hook so the rule they share —
 * each names its map, whatever map is shown — is testable without a DOM.
 */

/** `value` as a layout this build draws (version 1), migrated; null otherwise. */
function readLayout(value: unknown): OfficeLayout | null {
  if (!isRecord(value) || value.version !== 1) return null;
  return migrateLayoutColors(value as unknown as OfficeLayout);
}

/**
 * Apply a `layoutLoaded` layout: it is the MAIN map's, whatever map is shown.
 *
 * @returns The layout as applied (migrated), or null when `layout` is absent
 *   or of an unknown version and nothing changed.
 */
export function applyLayoutLoaded(os: OfficeState, layout: unknown): OfficeLayout | null {
  const migrated = readLayout(layout);
  if (migrated) os.rebuildMap(MAIN_MAP_ID, migrated);
  return migrated;
}

/**
 * Apply a layout the user imported from a file: like `layoutLoaded`, it
 * replaces the MAIN map, whatever map is shown.
 *
 * @param layout A version 1 layout, already checked by the caller.
 * @returns Whether the main map is the one on screen — only then is the
 *   imported layout the editor's new saved checkpoint.
 */
export function applyImportedMainLayout(os: OfficeState, layout: OfficeLayout): boolean {
  os.rebuildMap(MAIN_MAP_ID, layout);
  return os.shownMapId === MAIN_MAP_ID;
}

/**
 * Apply a `mapsLoaded` message: the maps beside the main one, and the main
 * map's name. Entries that are not a map with a layout this build draws are
 * left out (a map this office then has no room for is dropped like a deleted
 * one, see OfficeState.setExtraMaps).
 */
export function applyMapsLoaded(os: OfficeState, maps: unknown, mainName: unknown): void {
  const valid: OfficeMap[] = [];
  for (const entry of Array.isArray(maps) ? (maps as unknown[]) : []) {
    if (!isRecord(entry) || typeof entry.id !== 'string' || typeof entry.name !== 'string') {
      continue;
    }
    const layout = readLayout(entry.layout);
    if (layout) valid.push({ id: entry.id, name: entry.name, layout });
  }
  os.setExtraMaps(valid, typeof mainName === 'string' ? mainName : undefined);
}
