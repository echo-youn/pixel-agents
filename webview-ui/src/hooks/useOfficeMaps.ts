import { useEffect, useState } from 'react';

import type { OfficeState } from '../office/engine/officeState.js';

/** The office's maps and the one it shows, as React state. */
export interface OfficeMaps {
  /** Id and name of every map, the main one first. */
  list: Array<{ id: string; name: string }>;
  shownId: string;
}

/**
 * Follow the office's map list and shown map. Both live in OfficeState (the
 * game loop changes the shown map when the Player walks through a portal), so
 * React hears of them through its two subscriptions.
 */
export function useOfficeMaps(officeState: OfficeState): OfficeMaps {
  const [maps, setMaps] = useState<OfficeMaps>(() => ({
    list: officeState.getMaps(),
    shownId: officeState.shownMapId,
  }));
  useEffect(() => {
    const sync = () => setMaps({ list: officeState.getMaps(), shownId: officeState.shownMapId });
    sync();
    const stopShown = officeState.subscribeShownMap(sync);
    const stopList = officeState.subscribeMaps(sync);
    return () => {
      stopShown();
      stopList();
    };
  }, [officeState]);
  return maps;
}
