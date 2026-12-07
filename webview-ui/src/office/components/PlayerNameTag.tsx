import { useEffect, useState } from 'react';

import { OVERLAY_LABEL_Z_INDEX, PLAYER_NAME_TAG_OFFSET_PX } from '../../constants.js';
import type { OfficeState } from '../engine/officeState.js';
import { overlayProjection } from '../projection.js';

interface PlayerNameTagProps {
  officeState: OfficeState;
  /** The office's container: the tag is positioned inside it. */
  containerRef: React.RefObject<HTMLDivElement | null>;
  zoom: number;
  panRef: React.RefObject<{ x: number; y: number }>;
}

/**
 * The Player's name, always shown over its head (DOM, in the office's overlay
 * layer beside the agents' labels). Re-projected every frame, since the Player
 * and the camera both move. Draws nothing while the office has no Player or
 * shows a map the Player is not on.
 * Never takes pointer events: clicks reach the office under it.
 */
export function PlayerNameTag({ officeState, containerRef, zoom, panRef }: PlayerNameTagProps) {
  const [, setTick] = useState(0);
  useEffect(() => {
    let rafId = 0;
    const tick = () => {
      setTick((n) => n + 1);
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, []);

  const el = containerRef.current;
  const player = officeState.player;
  const name = officeState.playerName;
  if (!el || !player || !name || player.mapId !== officeState.shownMapId) return null;
  const project = overlayProjection(
    officeState.getLayout(),
    el.getBoundingClientRect(),
    zoom,
    panRef.current,
    window.devicePixelRatio || 1,
  );

  return (
    <div
      className="absolute -translate-x-1/2 -translate-y-full border-border px-8 pt-2 pb-4 pixel-panel whitespace-nowrap pointer-events-none"
      style={{
        left: project.toScreenX(player.x),
        top: project.toScreenY(player.y - PLAYER_NAME_TAG_OFFSET_PX),
        zIndex: OVERLAY_LABEL_Z_INDEX,
      }}
      data-testid="player-name-tag"
    >
      {name}
    </div>
  );
}
