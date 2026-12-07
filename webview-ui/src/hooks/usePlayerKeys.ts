import { useEffect } from 'react';

import type { OfficeState } from '../office/engine/officeState.js';
import {
  directionForCode,
  heldDirection,
  pressKey,
  releaseKey,
} from '../office/engine/playerKeys.js';

/** Whether typing into `el` writes text or moves a control: a text field, a slider, a select, a terminal's input, an editable region. */
function takesKeys(el: Element | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  return (
    el.tagName === 'INPUT' ||
    el.tagName === 'TEXTAREA' ||
    el.tagName === 'SELECT' ||
    el.isContentEditable
  );
}

/**
 * Steer with WASD and the arrow keys: the Player in the camera's player
 * mode, the selected agent in free mode (`OfficeState` decides which).
 *
 * Listens on the window and hands `officeState` the direction the held keys
 * ask for (`setHeldDirection`); the characters move in the office's update. A direction key that steers is `preventDefault`ed, so the arrows do
 * not scroll the page.
 *
 * Keys never steer — and every held key is dropped — while:
 * - `enabled` is false (no Player, the layout editor, a modal or the Intro);
 * - the focus is in a text field, slider, select, terminal or editable region;
 * - Ctrl, Meta or Alt is down (shortcuts);
 * - the window lost focus or the page was hidden (the key-up would never
 *   arrive, and the Player would walk on by itself).
 *
 * @param enabled Whether the keys may steer right now.
 */
export function usePlayerKeys(officeState: OfficeState, enabled: boolean): void {
  useEffect(() => {
    if (!enabled) return;
    let held: string[] = [];
    const apply = (next: string[]) => {
      held = next;
      officeState.setHeldDirection(heldDirection(held));
    };
    const drop = () => apply([]);

    const onKeyDown = (e: KeyboardEvent) => {
      if (directionForCode(e.code) === null) return;
      if (e.ctrlKey || e.metaKey || e.altKey || takesKeys(document.activeElement)) {
        drop();
        return;
      }
      e.preventDefault();
      apply(pressKey(held, e.code));
    };
    const onKeyUp = (e: KeyboardEvent) => apply(releaseKey(held, e.code));
    const onVisibility = () => {
      if (document.hidden) drop();
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', drop);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', drop);
      document.removeEventListener('visibilitychange', onVisibility);
      drop();
    };
  }, [officeState, enabled]);
}
