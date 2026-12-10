/**
 * The app's context menu: where it is placed, which targets keep the
 * browser's own menu, and the open menu's state.
 */

import { beforeEach, describe, expect, it } from 'vitest';

import {
  BROWSER_MENU_SELECTOR,
  CONTEXT_MENU_MARGIN_PX,
  NON_TEXT_INPUT_TYPES,
} from '../src/constants.js';
import { keepsBrowserMenu, placeMenu } from '../src/contextMenu/contextMenuRules.js';
import {
  contextMenu,
  contextMenuHandler,
  handleWindowContextMenu,
} from '../src/contextMenu/contextMenuStore.js';

const viewport = { width: 800, height: 600 };
const size = { width: 120, height: 60 };
const M = CONTEXT_MENU_MARGIN_PX;

describe('placeMenu', () => {
  it('puts the menu at the pointer when it fits', () => {
    expect(placeMenu({ x: 100, y: 200 }, size, viewport, M)).toEqual({ left: 100, top: 200 });
  });

  it('moves a menu that would run off the right or the bottom back inside', () => {
    expect(placeMenu({ x: 790, y: 200 }, size, viewport, M)).toEqual({
      left: 800 - 120 - M,
      top: 200,
    });
    expect(placeMenu({ x: 100, y: 595 }, size, viewport, M)).toEqual({
      left: 100,
      top: 600 - 60 - M,
    });
  });

  it('keeps to the margin when the menu is larger than the viewport', () => {
    expect(placeMenu({ x: 50, y: 50 }, { width: 900, height: 700 }, viewport, M)).toEqual({
      left: M,
      top: M,
    });
  });
});

/** A target whose `closest` finds an ancestor only for the selector given. */
const within = (found: boolean) => ({
  closest: (selector: string) => (found && selector === BROWSER_MENU_SELECTOR ? {} : null),
});

describe('keepsBrowserMenu', () => {
  it('keeps it inside a text field or the terminal, and nowhere else', () => {
    expect(keepsBrowserMenu(within(true))).toBe(true);
    expect(keepsBrowserMenu(within(false))).toBe(false);
  });

  it('takes a target that is no element (the window, a text node)', () => {
    expect(keepsBrowserMenu(null)).toBe(false);
    expect(keepsBrowserMenu({})).toBe(false);
  });

  it('names text inputs, editable content and the terminal, not sliders or pickers', () => {
    expect(BROWSER_MENU_SELECTOR).toBe(
      `input:not(${NON_TEXT_INPUT_TYPES.map((t) => `[type="${t}"]`).join(', ')}), textarea, [contenteditable="true"], .xterm`,
    );
    for (const type of ['range', 'color', 'checkbox', 'radio', 'file']) {
      expect(NON_TEXT_INPUT_TYPES).toContain(type);
    }
  });
});

/** A right-click as the handlers see it. */
function rightClick(target: unknown = within(false)) {
  const native = { target, prevented: false, preventDefault: () => (native.prevented = true) };
  return {
    native,
    react: {
      clientX: 10,
      clientY: 20,
      nativeEvent: native,
      preventDefault: () => native.preventDefault(),
    },
  };
}

describe('contextMenu', () => {
  const items = [{ label: 'Hide', onPress: () => {} }];

  beforeEach(() => {
    contextMenu.close();
    contextMenu.notePointer('mouse');
  });

  it("opens at the pointer with the target's items, tells subscribers, and closes", () => {
    let calls = 0;
    const unsubscribe = contextMenu.subscribe(() => calls++);
    const click = rightClick();
    contextMenuHandler(() => items)(click.react);
    expect(click.native.prevented).toBe(true);
    expect(contextMenu.getState()).toEqual({ x: 10, y: 20, items });
    expect(calls).toBe(1);
    contextMenu.close();
    expect(contextMenu.getState()).toBeNull();
    expect(calls).toBe(2);
    // Closing a closed menu tells no one.
    contextMenu.close();
    expect(calls).toBe(2);
    unsubscribe();
  });

  it('opens nothing after a touch (a long press has its own meaning), yet blocks the browser menu', () => {
    contextMenu.notePointer('touch');
    const click = rightClick();
    contextMenuHandler(() => items)(click.react);
    expect(click.native.prevented).toBe(true);
    expect(contextMenu.getState()).toBeNull();
  });

  it('opens nothing for a target with no items', () => {
    const click = rightClick();
    contextMenuHandler(() => [])(click.react);
    expect(click.native.prevented).toBe(true);
    expect(contextMenu.getState()).toBeNull();
  });

  it('the window handler keeps the menu its own event opened', () => {
    const click = rightClick();
    contextMenuHandler(() => items)(click.react);
    handleWindowContextMenu(click.native);
    expect(contextMenu.getState()).not.toBeNull();
  });

  it('a right-click no target claimed blocks the browser menu and closes the open one', () => {
    contextMenuHandler(() => items)(rightClick().react);
    const elsewhere = rightClick();
    handleWindowContextMenu(elsewhere.native);
    expect(elsewhere.native.prevented).toBe(true);
    expect(contextMenu.getState()).toBeNull();
  });

  it('a right-click in a text field or the terminal is left to the browser, and closes ours', () => {
    contextMenuHandler(() => items)(rightClick().react);
    const inField = rightClick(within(true));
    handleWindowContextMenu(inField.native);
    expect(inField.native.prevented).toBe(false);
    expect(contextMenu.getState()).toBeNull();
  });
});
