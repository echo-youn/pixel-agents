import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';

import { CONTEXT_MENU_MARGIN_PX, CONTEXT_MENU_Z_INDEX } from '../constants.js';
import { placeMenu } from './contextMenuRules.js';
import { contextMenu, handleWindowContextMenu } from './contextMenuStore.js';

/**
 * The app's one context menu, and the window listeners that make a
 * right-click ours: mounted once at App's top level (the phone's sliding
 * track would re-anchor `position: fixed` anywhere lower). It draws the menu
 * the right-clicked target opened (contextMenuStore) at the pointer, kept
 * inside the viewport, and closes it on an item press, a press outside it,
 * Escape, a wheel turn, a resize or the window losing focus. While the menu
 * is open Escape closes only the menu: the key is stopped before a modal
 * under it sees it.
 */
export function ContextMenuHost() {
  const menu = useSyncExternalStore(contextMenu.subscribe, contextMenu.getState);
  const panelRef = useRef<HTMLDivElement>(null);
  // Null until the open menu is measured: it is drawn unseen first, since
  // its size decides whether it fits where the pointer is.
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null);

  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      contextMenu.notePointer(e.pointerType);
      if (!panelRef.current?.contains(e.target as Node)) contextMenu.close();
    };
    // Registered at mount, before any modal's own capture listener, so it
    // runs first and can keep Escape from closing the modal too.
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || contextMenu.getState() === null) return;
      e.stopImmediatePropagation();
      contextMenu.close();
    };
    const close = () => contextMenu.close();
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('contextmenu', handleWindowContextMenu);
    window.addEventListener('resize', close);
    window.addEventListener('blur', close);
    window.addEventListener('wheel', close, { capture: true, passive: true });
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('contextmenu', handleWindowContextMenu);
      window.removeEventListener('resize', close);
      window.removeEventListener('blur', close);
      window.removeEventListener('wheel', close, true);
    };
  }, []);

  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!menu || !panel) {
      setPlace(null);
      return;
    }
    const { width, height } = panel.getBoundingClientRect();
    setPlace(
      placeMenu(
        menu,
        { width, height },
        { width: window.innerWidth, height: window.innerHeight },
        CONTEXT_MENU_MARGIN_PX,
      ),
    );
  }, [menu]);

  if (!menu) return null;
  return (
    <div
      ref={panelRef}
      role="menu"
      data-testid="context-menu"
      className="fixed bg-bg border-2 border-border rounded-none shadow-pixel p-4"
      style={{
        left: place?.left ?? menu.x,
        top: place?.top ?? menu.y,
        zIndex: CONTEXT_MENU_Z_INDEX,
        visibility: place ? 'visible' : 'hidden',
      }}
    >
      {menu.items.map((item) => (
        <button
          key={item.label}
          type="button"
          role="menuitem"
          onClick={() => {
            contextMenu.close();
            item.onPress();
          }}
          className="block w-full text-left py-2 px-12 bg-transparent border-none rounded-none cursor-pointer whitespace-nowrap text-sm text-text hover:bg-btn-bg"
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}
