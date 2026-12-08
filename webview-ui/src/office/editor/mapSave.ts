import { MAIN_MAP_ID } from '../../../../core/src/constants.js';
import type { ClientMessage } from '../../../../core/src/messages.js';
import type { Layouts } from '../layout/portals.js';
import type { OfficeLayout, PortalRef } from '../types.js';

/**
 * Saving maps from the layout editor. Pure (the saver takes its `send`), so
 * the one rule that matters — a layout is saved under the id of the map it
 * was edited on — is testable without a transport.
 */

/** The message that saves one map's layout: `saveLayout` for the main map, `saveMap` for the others. */
export function saveMessageFor(mapId: string, name: string, layout: OfficeLayout): ClientMessage {
  const wire = layout as unknown as Record<string, unknown>;
  return mapId === MAIN_MAP_ID
    ? { type: 'saveLayout', layout: wire }
    : { type: 'saveMap', id: mapId, name, layout: wire };
}

/**
 * What portal `from` can be linked to: every portal of every other map, in
 * map order, labelled "<map name> (col,row)".
 */
export function linkTargets(
  layouts: Layouts,
  names: ReadonlyMap<string, string>,
  from: PortalRef,
): Array<{ ref: PortalRef; label: string }> {
  const targets: Array<{ ref: PortalRef; label: string }> = [];
  for (const [mapId, layout] of layouts) {
    if (mapId === from.mapId) continue;
    for (const portal of layout.portals ?? []) {
      targets.push({
        ref: { mapId, portalId: portal.id },
        label: `${names.get(mapId) ?? mapId} (${portal.col},${portal.row})`,
      });
    }
  }
  return targets;
}

/** A debounced saver of map layouts (createLayoutSaver). */
export interface LayoutSaver {
  /** Save `layout` as map `mapId` once the debounce has passed. */
  schedule(mapId: string, name: string, layout: OfficeLayout): void;
  /** Send the pending save now, if any. */
  flush(): void;
}

/**
 * A debounced saver that fixes the map id, name and layout when a save is
 * scheduled — never when the timer fires, by which time the editor may be on
 * another map. A new save of the same map replaces the pending one; a save of
 * another map sends the pending one first.
 *
 * @param send Where the save messages go (the transport).
 * @param debounceMs How long a scheduled save waits for a newer one.
 */
export function createLayoutSaver(
  send: (message: ClientMessage) => void,
  debounceMs: number,
): LayoutSaver {
  let pending: { mapId: string; message: ClientMessage } | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const flush = (): void => {
    if (timer) clearTimeout(timer);
    timer = null;
    if (!pending) return;
    const { message } = pending;
    pending = null;
    send(message);
  };

  return {
    schedule(mapId, name, layout) {
      if (pending && pending.mapId !== mapId) flush();
      if (timer) clearTimeout(timer);
      pending = { mapId, message: saveMessageFor(mapId, name, layout) };
      timer = setTimeout(flush, debounceMs);
    },
    flush,
  };
}
