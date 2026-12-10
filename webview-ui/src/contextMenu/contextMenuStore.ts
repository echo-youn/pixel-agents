import { keepsBrowserMenu } from './contextMenuRules.js';

/**
 * The app's one context menu, as state outside React: a right-clicked target
 * opens it with its own items (contextMenuHandler), ContextMenuHost draws it,
 * and the window's handler (handleWindowContextMenu) blocks the browser's
 * menu everywhere else. A target only declares items; placement and closing
 * live in the host.
 */

/** One line of the menu: pressing it runs `onPress` and closes the menu. */
export interface ContextMenuItem {
  label: string;
  onPress: () => void;
}

/** The open menu: the pointer's client position and the target's items. */
export interface ContextMenuState {
  x: number;
  y: number;
  items: ContextMenuItem[];
}

let state: ContextMenuState | null = null;
/** The event that opened the menu, so the window's handler can tell it from
 *  a right-click no target claimed. */
let openedBy: object | null = null;
/** The last pointer pressed: a touch long-press fires `contextmenu` too
 *  (Android), and there the press already means something else. */
let lastPointerType = 'mouse';
const listeners = new Set<() => void>();

function set(next: ContextMenuState | null): void {
  if (next === state) return;
  state = next;
  for (const listener of listeners) listener();
}

export const contextMenu = {
  getState: (): ContextMenuState | null => state,
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  /** Open the menu at `at` for `event` (the native contextmenu event). */
  open(at: { x: number; y: number }, items: ContextMenuItem[], event: object): void {
    openedBy = event;
    set({ ...at, items });
  },
  close(): void {
    openedBy = null;
    set(null);
  },
  /** Record the pointer type of every press (the host listens on window). */
  notePointer(pointerType: string): void {
    lastPointerType = pointerType;
  },
  /** Whether a contextmenu event now may open the menu: not after a touch. */
  opensMenus: (): boolean => lastPointerType !== 'touch',
  /** Whether `event` is the one that opened the menu. */
  claimed: (event: object): boolean => openedBy === event,
};

/** A React contextmenu event, as far as the handler reads it. */
interface ContextMenuEvent {
  clientX: number;
  clientY: number;
  nativeEvent: object;
  preventDefault: () => void;
}

/**
 * A target's `onContextMenu`: opens the app's menu with `items()` at the
 * pointer. The browser's menu is always blocked; nothing opens after a touch
 * (the long press keeps its own meaning) or when there are no items.
 */
export function contextMenuHandler(items: () => ContextMenuItem[]): (e: ContextMenuEvent) => void {
  return (e) => {
    e.preventDefault();
    if (!contextMenu.opensMenus()) return;
    const list = items();
    if (list.length === 0) return;
    contextMenu.open({ x: e.clientX, y: e.clientY }, list, e.nativeEvent);
  };
}

/**
 * The window's contextmenu handler (bubble phase, so every target's own
 * handler ran first). Inside a text field or the terminal the browser's menu
 * is left alone; everywhere else it is blocked. A right-click that opened no
 * menu of ours closes the one that was open.
 */
export function handleWindowContextMenu(e: { target: unknown; preventDefault: () => void }): void {
  if (!keepsBrowserMenu(e.target)) e.preventDefault();
  if (!contextMenu.claimed(e)) contextMenu.close();
}
