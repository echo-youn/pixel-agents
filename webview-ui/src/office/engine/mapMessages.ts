import { MAIN_MAP_ID } from '../../../../core/src/constants.js';
import { isRecord } from '../../../../core/src/isRecord.js';
import { MAPS_ECHO_TIMEOUT_MS } from '../../constants.js';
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

/** Tells the answers to this office's own map changes from news (createMapsEchoGate). */
export interface MapsEchoGate {
  /** This office sent a map change (saveMap, setMapName or removeMap). */
  sent(): void;
  /** A `mapsLoaded` arrived. Returns whether to apply it. */
  received(): boolean;
}

/**
 * Holds back the maps lists that are older than what this office already
 * shows. The server answers every map change with one `mapsLoaded` — the
 * whole list as of that change — and the office applies its own changes at
 * once, so with two changes on their way the answer to the first lists the
 * maps WITHOUT the second: applied, it dropped a map the editor had just
 * added. A list is therefore applied only when no change of this office is
 * still unanswered; the answer to the last one carries them all.
 *
 * An answer that never comes (a connection lost in between) would hold lists
 * back for good, so unanswered changes are forgotten `timeoutMs` after the
 * last one was sent.
 *
 * @param now The clock, in milliseconds.
 */
export function createMapsEchoGate(
  now: () => number = Date.now,
  timeoutMs = MAPS_ECHO_TIMEOUT_MS,
): MapsEchoGate {
  let unanswered = 0;
  let lastSentAt = 0;
  return {
    sent() {
      unanswered++;
      lastSentAt = now();
    },
    received() {
      if (unanswered > 0 && now() - lastSentAt > timeoutMs) unanswered = 0;
      if (unanswered === 0) return true;
      unanswered--;
      return unanswered === 0;
    },
  };
}

/** The gate between the editor (which sends map changes) and the message hook (which receives the lists). */
export const mapsEchoGate = createMapsEchoGate();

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
