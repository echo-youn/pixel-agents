import { useCallback, useRef, useState } from 'react';

import { useDismiss } from '../hooks/useDismiss.js';
import { Button } from './ui/Button.js';
import { PixelIcon } from './ui/PixelIcon.js';

/** What the map picker lists and reports: the office's maps, the one shown, and the user's pick. */
export interface MapPickerModel {
  list: Array<{ id: string; name: string }>;
  shownId: string;
  onPick: (mapId: string) => void;
}

interface MapPickerProps extends MapPickerModel {
  /** Classes of the wrapper (the button's place; the list hangs right of it). */
  className?: string;
}

/**
 * The map button: a press lists the office's maps by name (the shown one
 * marked), a press on one shows that map. Draws nothing in an office with one
 * map. The list closes on a pick, a press outside it, or Escape.
 */
export function MapPicker({ list, shownId, onPick, className = '' }: MapPickerProps) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useDismiss(open, ref, close);

  if (list.length < 2) return null;
  return (
    <div ref={ref} className={`relative ${className}`}>
      <Button
        size="icon_lg"
        variant={open ? 'active' : 'default'}
        onClick={() => setOpen((o) => !o)}
        aria-label="Map"
        aria-expanded={open}
        data-testid="map-button"
        className="border-border! shadow-pixel"
        title="Maps"
      >
        <PixelIcon name="map" />
      </Button>
      {open && (
        <div
          role="menu"
          aria-label="Maps"
          className="absolute left-full top-0 ml-8 flex flex-col gap-2 p-4 pixel-panel"
        >
          {list.map((map) => (
            <Button
              key={map.id}
              role="menuitemradio"
              aria-checked={map.id === shownId}
              size="sm"
              variant={map.id === shownId ? 'active' : 'default'}
              className="text-left whitespace-nowrap"
              onClick={() => {
                onPick(map.id);
                close();
              }}
            >
              {map.name}
            </Button>
          ))}
        </div>
      )}
    </div>
  );
}
