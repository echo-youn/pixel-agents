import { useEffect } from 'react';

import { KEY_CARPET_PICK } from '../constants.js';
import type { EditorState } from '../office/editor/editorState.js';
import { EditTool } from '../office/types.js';

/** Whether a key event's target takes typed text or picks from a list itself. */
function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return true;
  return target instanceof HTMLInputElement && target.type === 'text';
}

export function useEditorKeyboard(
  isEditMode: boolean,
  editorState: EditorState,
  onDeleteSelected: () => void,
  onRotateSelected: () => void,
  onToggleState: () => void,
  onUndo: () => void,
  onRedo: () => void,
  onEditorTick: () => void,
  onCloseEditMode: () => void,
): void {
  useEffect(() => {
    if (!isEditMode) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        // Multi-stage Esc: deselect item → close tool → deselect placed → close editor
        if (editorState.activeTool === EditTool.COLOR_PICK) {
          // Armed colour eyedropper: back out to the tool that armed it.
          editorState.endColorPick();
        } else if (editorState.activeTool === EditTool.FURNITURE_PICK) {
          editorState.activeTool = EditTool.FURNITURE_PLACE;
          editorState.clearGhost();
        } else if (
          editorState.activeTool === EditTool.FURNITURE_PLACE &&
          editorState.placing !== null
        ) {
          editorState.placing = null;
          editorState.clearGhost();
        } else if (editorState.activeTool === EditTool.CARPET_PICK) {
          // First Esc inside carpet sub-flow: drop pick → back to paint
          editorState.activeTool = EditTool.CARPET_PAINT;
          editorState.clearGhost();
        } else if (editorState.activeTool === EditTool.CARPET_PAINT) {
          // Second Esc: close carpet sub-panel (back to furniture place)
          editorState.activeTool = EditTool.FURNITURE_PLACE;
          editorState.endStroke();
          editorState.clearGhost();
        } else if (
          editorState.activeTool === EditTool.AREA_PAINT &&
          editorState.selectedAreaLabel !== null
        ) {
          // First Esc inside Areas: drop area selection (keep AREA_PAINT active)
          editorState.selectedAreaLabel = null;
          editorState.areaDragErasing = null;
        } else if (editorState.activeTool === EditTool.AREA_PAINT) {
          // Second Esc inside Areas: close the panel (back to SELECT)
          editorState.activeTool = EditTool.SELECT;
          editorState.areaDragErasing = null;
          editorState.clearGhost();
        } else if (
          editorState.activeTool === EditTool.PORTAL &&
          editorState.selectedPortalId !== null
        ) {
          // First Esc inside Portals: drop the selected portal (keep the tool)
          editorState.selectedPortalId = null;
        } else if (editorState.activeTool !== EditTool.SELECT) {
          editorState.activeTool = EditTool.SELECT;
          editorState.clearGhost();
        } else if (editorState.selectedFurnitureUid) {
          editorState.clearSelection();
        } else {
          onCloseEditMode();
          return;
        }
        editorState.clearDrag();
        onEditorTick();
      } else if (isTyping(e.target)) {
        // A text field or a select has the keys (a map's name, a portal's
        // link): Backspace there must not delete what is selected.
        return;
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        if (editorState.selectedFurnitureUid || editorState.selectedPortalId) {
          onDeleteSelected();
        }
      } else if (e.key === 'r' || e.key === 'R') {
        onRotateSelected();
      } else if (e.key === 't' || e.key === 'T') {
        onToggleState();
      } else if (
        (e.key === KEY_CARPET_PICK || e.key === KEY_CARPET_PICK.toUpperCase()) &&
        editorState.activeTool === EditTool.CARPET_PAINT
      ) {
        e.preventDefault();
        editorState.activeTool = EditTool.CARPET_PICK;
        editorState.clearGhost();
        onEditorTick();
      } else if (e.key === 'z' && (e.ctrlKey || e.metaKey) && !e.shiftKey) {
        e.preventDefault();
        onUndo();
      } else if (
        (e.key === 'y' && (e.ctrlKey || e.metaKey)) ||
        (e.key === 'z' && (e.ctrlKey || e.metaKey) && e.shiftKey)
      ) {
        e.preventDefault();
        onRedo();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [
    isEditMode,
    editorState,
    onDeleteSelected,
    onRotateSelected,
    onToggleState,
    onUndo,
    onRedo,
    onEditorTick,
    onCloseEditMode,
  ]);
}
