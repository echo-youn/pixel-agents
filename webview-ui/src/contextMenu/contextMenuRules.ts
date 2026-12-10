import { BROWSER_MENU_SELECTOR } from '../constants.js';

/**
 * The context menu's pure rules: where it goes, and where the browser's own
 * menu is kept instead. DOM-free, so both run under the Node test runner.
 */

interface Point {
  x: number;
  y: number;
}

interface Size {
  width: number;
  height: number;
}

/**
 * Where a menu of `size` opened at `point` is drawn: its top-left corner at
 * the pointer, moved back inside the viewport when it would run off the right
 * or the bottom, and never closer than `margin` to the left or the top (a
 * menu larger than the viewport starts at the margin).
 */
export function placeMenu(
  point: Point,
  size: Size,
  viewport: Size,
  margin: number,
): { left: number; top: number } {
  const fit = (at: number, length: number, room: number) =>
    Math.max(margin, Math.min(at, room - length - margin));
  return {
    left: fit(point.x, size.width, viewport.width),
    top: fit(point.y, size.height, viewport.height),
  };
}

/**
 * Whether a right-click on `target` keeps the browser's own menu: inside a
 * text field or the terminal (BROWSER_MENU_SELECTOR), where copy and paste
 * are the browser's. A target that is no element (the window, a text node)
 * keeps nothing.
 */
export function keepsBrowserMenu(target: unknown): boolean {
  const element = target as { closest?: (selector: string) => unknown } | null;
  if (!element || typeof element.closest !== 'function') return false;
  return Boolean(element.closest(BROWSER_MENU_SELECTOR));
}
