import { useCallback, useEffect, useRef, useState } from 'react';

import { MAIN_MAP_ID, MAP_NAME_MAX_LENGTH, MAX_MAPS } from '../../../core/src/constants.js';
import { newLocalId } from '../../../core/src/localId.js';
import type { ClientMessage } from '../../../core/src/messages.js';
import type { ColorValue } from '../components/ui/types.js';
import {
  CARPET_DEFAULT_ACCENT_COLOR,
  CARPET_DEFAULT_COLOR,
  LAYOUT_SAVE_DEBOUNCE_MS,
  ZOOM_DEFAULT_DPR_FACTOR,
  ZOOM_MAX,
  ZOOM_MIN,
} from '../constants.js';
import type { ExpandDirection } from '../office/editor/editorActions.js';
import {
  addArea,
  areaStrokeErases,
  dropFurniture,
  eraseArea,
  eraseCarpet,
  eraseTile,
  expandLayout,
  furnitureAt,
  isFloorTile,
  paintArea,
  paintCarpet,
  paintTile,
  placeNewFurniture,
  recolorWalls,
  removeArea,
  removeFurniture,
  renameArea,
  rotateFurniture,
  toggleFurnitureState,
  updateAreaColor,
  wallStrokeAdds,
  wallStrokeTile,
} from '../office/editor/editorActions.js';
import type { EditorState } from '../office/editor/editorState.js';
import { createLayoutSaver, type LayoutSaver, saveMessageFor } from '../office/editor/mapSave.js';
import { mapsEchoGate } from '../office/engine/mapMessages.js';
import type { OfficeState } from '../office/engine/officeState.js';
import { getRotatedType, getToggledType } from '../office/layout/furnitureCatalog.js';
import {
  addPortal,
  linkPortals,
  newMapLayout,
  portalAt,
  removePortal,
  unlinkPortal,
} from '../office/layout/portals.js';
import type {
  EditTool as EditToolType,
  OfficeLayout,
  OfficeMap,
  PlacedPet,
  PortalRef,
  TileType as TileTypeVal,
} from '../office/types.js';
import { EditTool } from '../office/types.js';
import { TileType } from '../office/types.js';
import { transport } from '../transport/index.js';
import type { FurnitureColorActions } from './useFurnitureColorActions.js';
import { useFurnitureColorActions } from './useFurnitureColorActions.js';

interface EditorActions extends Omit<FurnitureColorActions, 'pickColorAt'> {
  isEditMode: boolean;
  editorTick: number;
  isDirty: boolean;
  zoom: number;
  panRef: React.MutableRefObject<{ x: number; y: number }>;
  setLastSavedLayout: (layout: OfficeLayout) => void;
  /** Clear the dirty flag (used after a browser import applies a new saved baseline). */
  markClean: () => void;
  handleToggleEditMode: () => void;
  handleToolChange: (tool: EditToolType) => void;
  handleTileTypeChange: (type: TileTypeVal) => void;
  handleFloorColorChange: (color: ColorValue) => void;
  handleWallColorChange: (color: ColorValue) => void;
  handleWallSetChange: (setIndex: number) => void;
  handleFurnitureTypeChange: (type: string) => void; // FurnitureType enum or asset ID
  handleDeleteSelected: () => void;
  handleRotateSelected: () => void;
  handleToggleState: () => void;
  handleUndo: () => void;
  handleRedo: () => void;
  handleReset: () => void;
  handleSave: () => void;
  handleZoomChange: (zoom: number) => void;
  handleEditorTileAction: (col: number, row: number) => void;
  handleEditorEraseAction: (col: number, row: number) => void;
  handleEditorSelectionChange: () => void;
  /** A furniture drag released at (col,row): move it there, or drop a copy with `duplicate`. */
  handleDrop: (uid: string, col: number, row: number, opts: { duplicate: boolean }) => void;
  handlePetToggle: (petType: number, active: boolean) => void;
  // Carpet state + handlers
  carpetVariant: number;
  carpetColor: ColorValue;
  carpetAccentColor: ColorValue;
  handleCarpetVariantChange: (variant: number) => void;
  handleCarpetColorChange: (color: ColorValue) => void;
  handleCarpetAccentColorChange: (color: ColorValue) => void;
  handleResetCarpetColor: () => void;
  handleResetCarpetAccentColor: () => void;
  // Area state + handlers (selection lives on editorState for imperative access)
  selectedAreaLabel: string | null;
  handleSelectArea: (label: string | null) => void;
  handleAddArea: (label: string, color: string) => void;
  handleRemoveArea: (label: string) => void;
  handleRenameArea: (oldLabel: string, newLabel: string) => void;
  handleAreaColorChange: (label: string, color: string) => void;
  // Maps (the editor edits the map on screen)
  /** Show map `mapId` and edit it. Pending edits of the map left are saved first. */
  handleSelectMap: (mapId: string) => void;
  /** Add a map (a bare floor), save it and edit it. No-op once the office holds MAX_MAPS. */
  handleAddMap: () => void;
  /** Rename a map (the main one included). A blank name is ignored. */
  handleRenameMap: (mapId: string, name: string) => void;
  /** Delete a map beside the main one; whoever stood on it goes to the main map. */
  handleRemoveMap: (mapId: string) => void;
  // Portals
  /** Link the selected portal with `target` (both ways), or unlink it with null. Saved at once on
   *  every map it changes; not an undo step. */
  handleLinkPortal: (target: PortalRef | null) => void;
  /** Delete the selected portal (an undo step). */
  handleDeletePortal: () => void;
}

/**
 * Send a message of the layout editor. A map change (answered with one
 * mapsLoaded each) is reported to mapsEchoGate first, so the answers to this
 * office's own changes are told from news.
 */
function sendEdit(message: ClientMessage): void {
  if (message.type === 'saveMap' || message.type === 'setMapName' || message.type === 'removeMap') {
    mapsEchoGate.sent();
  }
  transport.send(message);
}

/** The maps beside the main one as the office holds them now. */
function extraMapsOf(os: OfficeState): OfficeMap[] {
  const layouts = os.getLayouts();
  return os
    .getMaps()
    .filter((m) => m.id !== MAIN_MAP_ID)
    .map((m) => ({ id: m.id, name: m.name, layout: layouts.get(m.id)! }));
}

/** The name of map `mapId` ('' for an unknown one). */
function mapNameOf(os: OfficeState, mapId: string): string {
  return os.getMaps().find((m) => m.id === mapId)?.name ?? '';
}

/** Default integer zoom (device pixels per sprite pixel) for a fresh session.
 *  Lives here, with the zoom state it seeds, rather than in the office modules:
 *  it reads `devicePixelRatio`, and a viewport concern in a state module drags
 *  the DOM into every graph that imports it (OfficeState's included). */
function defaultZoom(): number {
  const dpr = window.devicePixelRatio || 1;
  return Math.max(ZOOM_MIN, Math.round(ZOOM_DEFAULT_DPR_FACTOR * dpr));
}

export function useEditorActions(
  getOfficeState: () => OfficeState,
  editorState: EditorState,
): EditorActions {
  const [isEditMode, setIsEditMode] = useState(false);
  const [editorTick, setEditorTick] = useState(0);
  const [isDirty, setIsDirty] = useState(false);
  const [zoom, setZoom] = useState(defaultZoom);
  const [carpetVariant, setCarpetVariantState] = useState<number>(editorState.carpetVariant);
  const [carpetColor, setCarpetColorState] = useState<ColorValue>(editorState.carpetColor);
  const [carpetAccentColor, setCarpetAccentColorState] = useState<ColorValue>(
    editorState.carpetAccentColor,
  );
  const [selectedAreaLabel, setSelectedAreaLabelState] = useState<string | null>(
    editorState.selectedAreaLabel,
  );
  // Saves name their map when scheduled, so a pending one survives a map switch intact.
  const saverRef = useRef<LayoutSaver | null>(null);
  saverRef.current ??= createLayoutSaver(sendEdit, LAYOUT_SAVE_DEBOUNCE_MS);
  const saver = saverRef.current;
  const panRef = useRef({ x: 0, y: 0 });
  const lastSavedLayoutRef = useRef<OfficeLayout | null>(null);

  // Called by useExtensionMessages on layoutLoaded to set the initial checkpoint
  const setLastSavedLayout = useCallback((layout: OfficeLayout) => {
    lastSavedLayoutRef.current = structuredClone(layout);
  }, []);

  // Clear the dirty flag after a browser layout import: the imported layout is the
  // new saved baseline (already persisted via saveLayout). setIsDirty also forces a
  // re-render so dirty-gated UI (EditActionBar, areasAvailable) reflects the import.
  const markClean = useCallback(() => {
    editorState.isDirty = false;
    setIsDirty(false);
  }, [editorState]);

  // Debounced save of the map on screen (the one the editor edits)
  const saveLayout = useCallback(
    (layout: OfficeLayout) => {
      const os = getOfficeState();
      saver.schedule(os.shownMapId, mapNameOf(os, os.shownMapId), layout);
    },
    [getOfficeState, saver],
  );

  const bumpTick = useCallback(() => setEditorTick((n) => n + 1), []);

  /**
   * Apply a layout edit: rebuild state, save, mark dirty — and push undo
   * unless the edit continues the undo session the newest entry already
   * covers (a stroke, a slider run; see EditorState.beginEdit). An edit that
   * returns the current layout unchanged is a no-op.
   */
  const commitLayout = useCallback(
    (newLayout: OfficeLayout, session: string | null) => {
      const os = getOfficeState();
      if (newLayout === os.getLayout()) return; // the edit changed nothing
      if (editorState.beginEdit(session)) {
        editorState.pushUndo(os.getLayout());
        editorState.clearRedo();
      }
      editorState.isDirty = true;
      setIsDirty(true);
      os.rebuildMap(os.shownMapId, newLayout);
      saveLayout(newLayout);
      bumpTick();
    },
    [getOfficeState, editorState, saveLayout, bumpTick],
  );

  /** A discrete edit: always its own undo entry. */
  const applyEdit = useCallback(
    (newLayout: OfficeLayout) => commitLayout(newLayout, null),
    [commitLayout],
  );

  /**
   * One tile of a click-drag stroke (floor, wall, erase, carpet): the whole
   * stroke shares one undo entry. The stroke is closed on mouse up / mouse
   * leave / tool change / Esc via `editorState.endStroke()`.
   */
  const applyStrokeEdit = useCallback(
    (newLayout: OfficeLayout) => commitLayout(newLayout, 'stroke'),
    [commitLayout],
  );

  const colorActions = useFurnitureColorActions(
    getOfficeState,
    editorState,
    commitLayout,
    bumpTick,
  );

  const handleToggleEditMode = useCallback(() => {
    setIsEditMode((prev) => {
      const next = !prev;
      editorState.isEditMode = next;
      // The editor edits the map on screen (OfficeState.setEditing).
      getOfficeState().setEditing(next);
      if (next) {
        // Initialize wallColor from existing wall tiles so new walls match
        const os = getOfficeState();
        const layout = os.getLayout();
        if (layout.tileColors) {
          for (let i = 0; i < layout.tiles.length; i++) {
            if (layout.tiles[i] === TileType.WALL && layout.tileColors[i]) {
              editorState.wallColor = { ...layout.tileColors[i]! };
              break;
            }
          }
        }
      } else {
        editorState.clearSelection();
        editorState.clearGhost();
        editorState.clearDrag();
        editorState.endStroke();
      }
      return next;
    });
  }, [editorState, getOfficeState]);

  // Tool toggle: clicking already-active tool deselects it (returns to SELECT)
  const handleToolChange = useCallback(
    (tool: EditToolType) => {
      const next = editorState.activeTool === tool ? EditTool.SELECT : tool;
      editorState.activeTool = next;
      editorState.clearSelection();
      editorState.clearGhost();
      editorState.clearDrag();
      // A stroke (or slider run) never spans a tool change — close it so the
      // next edit starts a fresh undo entry.
      editorState.endStroke();
      setEditorTick((n) => n + 1);
    },
    [editorState],
  );

  // ── Carpet handlers ──────────────────────────────────────────────
  const handleCarpetVariantChange = useCallback(
    (variant: number) => {
      editorState.carpetVariant = variant;
      setCarpetVariantState(variant);
    },
    [editorState],
  );

  const handleCarpetColorChange = useCallback(
    (color: ColorValue) => {
      editorState.carpetColor = color;
      setCarpetColorState(color);
    },
    [editorState],
  );

  const handleCarpetAccentColorChange = useCallback(
    (color: ColorValue) => {
      editorState.carpetAccentColor = color;
      setCarpetAccentColorState(color);
    },
    [editorState],
  );

  const handleResetCarpetColor = useCallback(() => {
    const next: ColorValue = { ...CARPET_DEFAULT_COLOR };
    editorState.carpetColor = next;
    setCarpetColorState(next);
  }, [editorState]);

  const handleResetCarpetAccentColor = useCallback(() => {
    const next: ColorValue = { ...CARPET_DEFAULT_ACCENT_COLOR };
    editorState.carpetAccentColor = next;
    setCarpetAccentColorState(next);
  }, [editorState]);

  // ── Area handlers ──────────────────────────────────────────────
  const handleSelectArea = useCallback(
    (label: string | null) => {
      editorState.selectedAreaLabel = label;
      setSelectedAreaLabelState(label);
      // Reset stroke direction so the next drag re-decides paint vs erase.
      editorState.areaDragErasing = null;
      setEditorTick((n) => n + 1);
    },
    [editorState],
  );

  const handleAddArea = useCallback(
    (label: string, color: string) => {
      const os = getOfficeState();
      const layout = os.getLayout();
      const next = addArea(layout, label, color);
      if (next !== layout) {
        applyEdit(next);
      }
    },
    [getOfficeState, applyEdit],
  );

  const handleRemoveArea = useCallback(
    (label: string) => {
      const os = getOfficeState();
      const layout = os.getLayout();
      const next = removeArea(layout, label);
      if (next !== layout) {
        if (editorState.selectedAreaLabel === label) {
          editorState.selectedAreaLabel = null;
          setSelectedAreaLabelState(null);
        }
        applyEdit(next);
      }
    },
    [getOfficeState, editorState, applyEdit],
  );

  const handleRenameArea = useCallback(
    (oldLabel: string, newLabel: string) => {
      const os = getOfficeState();
      const layout = os.getLayout();
      const next = renameArea(layout, oldLabel, newLabel);
      if (next !== layout) {
        const trimmed = newLabel.trim();
        if (editorState.selectedAreaLabel === oldLabel) {
          editorState.selectedAreaLabel = trimmed;
          setSelectedAreaLabelState(trimmed);
        }
        applyEdit(next);
      }
    },
    [getOfficeState, editorState, applyEdit],
  );

  const handleAreaColorChange = useCallback(
    (label: string, color: string) => {
      const os = getOfficeState();
      const layout = os.getLayout();
      const next = updateAreaColor(layout, label, color);
      if (next !== layout) {
        applyEdit(next);
      }
    },
    [getOfficeState, applyEdit],
  );

  const handleTileTypeChange = useCallback(
    (type: TileTypeVal) => {
      editorState.selectedTileType = type;
      setEditorTick((n) => n + 1);
    },
    [editorState],
  );

  const handleFloorColorChange = useCallback(
    (color: ColorValue) => {
      editorState.floorColor = color;
      setEditorTick((n) => n + 1);
    },
    [editorState],
  );

  // Recolours every existing wall; a slider run is one undo entry.
  const handleWallColorChange = useCallback(
    (color: ColorValue) => {
      editorState.wallColor = color;
      const layout = getOfficeState().getLayout();
      const newLayout = recolorWalls(layout, color);
      if (newLayout !== layout) {
        commitLayout(newLayout, 'wallColor');
      } else {
        bumpTick();
      }
    },
    [editorState, getOfficeState, commitLayout, bumpTick],
  );

  const handleWallSetChange = useCallback(
    (setIndex: number) => {
      editorState.selectedWallSet = setIndex;
      setEditorTick((n) => n + 1);
    },
    [editorState],
  );

  const handleFurnitureTypeChange = useCallback(
    (type: string) => {
      // Clicking the same item deselects it (no ghost), stays in furniture mode.
      // A catalog item is placed in the palette colour — any colour the Copy
      // tool lifted leaves with the item it was lifted for.
      if (editorState.placingType === type) {
        editorState.placing = null;
        editorState.clearGhost();
      } else {
        editorState.placing = { type };
        // Picking from the catalog means "place this", not "edit that" — drop any
        // placed selection so R/T have exactly one target.
        editorState.clearSelection();
      }
      setEditorTick((n) => n + 1);
    },
    [editorState],
  );

  const handleDeletePortal = useCallback(() => {
    const portalId = editorState.selectedPortalId;
    if (!portalId) return;
    const os = getOfficeState();
    editorState.selectedPortalId = null;
    applyEdit(removePortal(os.getLayout(), portalId));
    bumpTick();
  }, [getOfficeState, editorState, applyEdit, bumpTick]);

  /** Delete what is selected: the placed item, else the portal. */
  const handleDeleteSelected = useCallback(() => {
    const uid = editorState.selectedFurnitureUid;
    if (!uid) {
      handleDeletePortal();
      return;
    }
    const os = getOfficeState();
    const newLayout = removeFurniture(os.getLayout(), uid);
    if (newLayout !== os.getLayout()) {
      applyEdit(newLayout);
      editorState.clearSelection();
    }
  }, [getOfficeState, editorState, applyEdit, handleDeletePortal]);

  const handleRotateSelected = useCallback(() => {
    // A placed item is only ever selected when no catalog item is (picking one
    // clears the selection), so selection wins: rotating with the Furniture tab
    // open must still turn the item the rotate button is pointing at.
    const uid = editorState.selectedFurnitureUid;
    // In furniture placement mode with nothing selected, cycle the catalog type
    // through its rotation group instead (rotates the ghost preview).
    if (!uid && editorState.activeTool === EditTool.FURNITURE_PLACE) {
      const rotated = editorState.placing && getRotatedType(editorState.placing.type, 'cw');
      if (editorState.placing && rotated) {
        editorState.placing = { ...editorState.placing, type: rotated };
        bumpTick();
      }
      return;
    }
    if (!uid) return;
    const os = getOfficeState();
    const newLayout = rotateFurniture(os.getLayout(), uid, 'cw');
    if (newLayout !== os.getLayout()) {
      applyEdit(newLayout);
    }
  }, [getOfficeState, editorState, applyEdit, bumpTick]);

  const handleToggleState = useCallback(() => {
    // Same precedence as rotate: a selected placed item wins over the catalog
    // type, so T works with the Furniture tab open.
    const uid = editorState.selectedFurnitureUid;
    if (!uid && editorState.activeTool === EditTool.FURNITURE_PLACE) {
      const toggled = editorState.placing && getToggledType(editorState.placing.type);
      if (editorState.placing && toggled) {
        editorState.placing = { ...editorState.placing, type: toggled };
        bumpTick();
      }
      return;
    }
    if (!uid) return;
    const os = getOfficeState();
    const newLayout = toggleFurnitureState(os.getLayout(), uid);
    if (newLayout !== os.getLayout()) {
      applyEdit(newLayout);
    }
  }, [getOfficeState, editorState, applyEdit, bumpTick]);

  const handleUndo = useCallback(() => {
    const prev = editorState.popUndo();
    if (!prev) return;
    editorState.endStroke(); // the next edit can't extend an entry that's been undone
    const os = getOfficeState();
    // Push current layout to redo stack before restoring
    editorState.pushRedo(os.getLayout());
    os.rebuildMap(os.shownMapId, prev);
    saveLayout(prev);
    editorState.isDirty = true;
    setIsDirty(true);
    setEditorTick((n) => n + 1);
  }, [getOfficeState, editorState, saveLayout]);

  const handleRedo = useCallback(() => {
    const next = editorState.popRedo();
    if (!next) return;
    editorState.endStroke();
    const os = getOfficeState();
    // Push current layout to undo stack before restoring
    editorState.pushUndo(os.getLayout());
    os.rebuildMap(os.shownMapId, next);
    saveLayout(next);
    editorState.isDirty = true;
    setIsDirty(true);
    setEditorTick((n) => n + 1);
  }, [getOfficeState, editorState, saveLayout]);

  const handleReset = useCallback(() => {
    if (!lastSavedLayoutRef.current) return;
    const saved = structuredClone(lastSavedLayoutRef.current);
    applyEdit(saved);
    editorState.reset();
    setIsDirty(false);
  }, [editorState, applyEdit]);

  const handleSave = useCallback(() => {
    // Save the map on screen now (this replaces any pending debounced save of it)
    const os = getOfficeState();
    const layout = os.getLayout();
    lastSavedLayoutRef.current = structuredClone(layout);
    saver.schedule(os.shownMapId, mapNameOf(os, os.shownMapId), layout);
    saver.flush();
    editorState.isDirty = false;
    setIsDirty(false);
  }, [getOfficeState, editorState, saver]);

  // The editor edits the map on screen, so its undo history, selection and
  // Reset checkpoint belong to that map: whenever another map is shown they
  // start over from that map's layout. A pending save still goes out, under
  // the id of the map it was scheduled for.
  useEffect(
    () =>
      getOfficeState().subscribeShownMap(() => {
        saver.flush();
        editorState.undoStack = [];
        editorState.redoStack = [];
        editorState.endStroke();
        editorState.clearSelection();
        editorState.clearGhost();
        editorState.clearDrag();
        editorState.isDirty = false;
        setIsDirty(false);
        lastSavedLayoutRef.current = structuredClone(getOfficeState().getLayout());
        setEditorTick((n) => n + 1);
      }),
    [getOfficeState, editorState, saver],
  );

  /** Save what is unsaved on the map on screen, as the Save button does. */
  const saveIfDirty = useCallback(() => {
    if (editorState.isDirty) handleSave();
  }, [editorState, handleSave]);

  const handleSelectMap = useCallback(
    (mapId: string) => {
      saveIfDirty();
      // Straight to setShownMap: showMap is the user's map button, which the open editor locks.
      getOfficeState().setShownMap(mapId);
    },
    [getOfficeState, saveIfDirty],
  );

  const handleAddMap = useCallback(() => {
    const os = getOfficeState();
    const maps = os.getMaps();
    if (maps.length >= MAX_MAPS) return;
    saveIfDirty();
    const taken = new Set(maps.map((m) => m.name));
    let n = maps.length + 1;
    while (taken.has(`Map ${n}`)) n++;
    const added: OfficeMap = { id: newLocalId('map-'), name: `Map ${n}`, layout: newMapLayout() };
    sendEdit(saveMessageFor(added.id, added.name, added.layout));
    os.setExtraMaps([...extraMapsOf(os), added], mapNameOf(os, MAIN_MAP_ID));
    os.setShownMap(added.id);
  }, [getOfficeState, saveIfDirty]);

  const handleRenameMap = useCallback(
    (mapId: string, name: string) => {
      const trimmed = name.trim().slice(0, MAP_NAME_MAX_LENGTH);
      if (!trimmed) return;
      const os = getOfficeState();
      sendEdit({ type: 'setMapName', id: mapId, name: trimmed });
      os.setExtraMaps(
        extraMapsOf(os).map((m) => (m.id === mapId ? { ...m, name: trimmed } : m)),
        mapId === MAIN_MAP_ID ? trimmed : mapNameOf(os, MAIN_MAP_ID),
      );
    },
    [getOfficeState],
  );

  const handleRemoveMap = useCallback(
    (mapId: string) => {
      if (mapId === MAIN_MAP_ID) return;
      const os = getOfficeState();
      saveIfDirty();
      sendEdit({ type: 'removeMap', id: mapId });
      os.setExtraMaps(
        extraMapsOf(os).filter((m) => m.id !== mapId),
        mapNameOf(os, MAIN_MAP_ID),
      );
    },
    [getOfficeState, saveIfDirty],
  );

  const handleLinkPortal = useCallback(
    (target: PortalRef | null) => {
      const portalId = editorState.selectedPortalId;
      if (!portalId) return;
      const os = getOfficeState();
      saveIfDirty();
      const from: PortalRef = { mapId: os.shownMapId, portalId };
      const layouts = os.getLayouts();
      const changed = target ? linkPortals(layouts, from, target) : unlinkPortal(layouts, from);
      if (changed.size === 0) return;
      // A link lives on two maps, so it is saved on both at once and is not
      // an undo step: undoing one map's half would leave a link only one end holds.
      for (const [mapId, layout] of changed) {
        os.rebuildMap(mapId, layout);
        sendEdit(saveMessageFor(mapId, mapNameOf(os, mapId), layout));
      }
      editorState.undoStack = [];
      editorState.redoStack = [];
      editorState.endStroke();
      lastSavedLayoutRef.current = structuredClone(os.getLayout());
      setEditorTick((n) => n + 1);
    },
    [getOfficeState, editorState, saveIfDirty],
  );

  // Notify React that imperative editor selection changed (e.g., from OfficeCanvas mouseUp)
  const handleEditorSelectionChange = bumpTick;

  const handleZoomChange = useCallback((newZoom: number) => {
    setZoom(Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, newZoom)));
  }, []);

  /**
   * A furniture drag released at (col,row): validate, commit, and settle the
   * selection in one place — a copy is left selected so R / T / the colour
   * sliders act on what was just dropped; a move (or a refused drop) leaves
   * nothing selected.
   */
  const handleDrop = useCallback(
    (uid: string, col: number, row: number, opts: { duplicate: boolean }) => {
      const result = dropFurniture(getOfficeState().getLayout(), uid, col, row, opts);
      if (result) applyEdit(result.layout);
      editorState.setSelection(result?.selectedUid ?? null);
      bumpTick();
    },
    [getOfficeState, editorState, applyEdit, bumpTick],
  );

  /**
   * Expand layout if click is on a ghost border tile (outside current bounds).
   * Returns the expanded layout and adjusted col/row, or null if no expansion needed.
   */
  const maybeExpand = useCallback(
    (
      layout: OfficeLayout,
      col: number,
      row: number,
    ): {
      layout: OfficeLayout;
      col: number;
      row: number;
      shift: { col: number; row: number };
    } | null => {
      if (col >= 0 && col < layout.cols && row >= 0 && row < layout.rows) return null;

      // Determine which directions to expand
      const directions: ExpandDirection[] = [];
      if (col < 0) directions.push('left');
      if (col >= layout.cols) directions.push('right');
      if (row < 0) directions.push('up');
      if (row >= layout.rows) directions.push('down');

      let current = layout;
      let totalShiftCol = 0;
      let totalShiftRow = 0;
      for (const dir of directions) {
        const result = expandLayout(current, dir);
        if (!result) return null; // exceeded max
        current = result.layout;
        totalShiftCol += result.shift.col;
        totalShiftRow += result.shift.row;
      }

      return {
        layout: current,
        col: col + totalShiftCol,
        row: row + totalShiftRow,
        shift: { col: totalShiftCol, row: totalShiftRow },
      };
    },
    [],
  );

  const handlePetToggle = useCallback(
    (petType: number, active: boolean) => {
      const os = getOfficeState();
      const layout = os.getLayout();
      const currentPets: PlacedPet[] = layout.pets ?? [];

      let newPets: PlacedPet[];
      if (active) {
        // Idempotent: if this pet type is already placed, no-op (prevent double-write).
        if (currentPets.some((p) => p.petType === petType)) {
          return;
        }
        newPets = [...currentPets, { id: crypto.randomUUID(), petType }];
      } else {
        newPets = currentPets.filter((p) => p.petType !== petType);
        // Idempotent: nothing to remove → no-op.
        if (newPets.length === currentPets.length) {
          return;
        }
      }

      const newLayout: OfficeLayout = { ...layout, pets: newPets };
      applyEdit(newLayout);
    },
    [getOfficeState, applyEdit],
  );

  /**
   * The active tool acting on (col,row): a click, or a tile crossed while
   * dragging. Selecting and dragging placed items never get here — the canvas
   * resolves those itself — so each case is a tool applying its edit.
   */
  const handleEditorTileAction = useCallback(
    (col: number, row: number) => {
      const os = getOfficeState();
      const layout = os.getLayout();
      switch (editorState.activeTool) {
        case EditTool.TILE_PAINT:
        case EditTool.WALL_PAINT: {
          // Floor and wall tools grow the grid when they hit the ghost border;
          // rebuild from the expanded layout first, shifting characters along.
          const expansion = maybeExpand(layout, col, row);
          if (expansion) os.rebuildMap(os.shownMapId, expansion.layout, expansion.shift);
          const base = expansion?.layout ?? layout;
          const c = expansion?.col ?? col;
          const r = expansion?.row ?? row;
          const floor = { type: editorState.selectedTileType, color: editorState.floorColor };
          if (editorState.activeTool === EditTool.TILE_PAINT) {
            applyStrokeEdit(paintTile(base, c, r, floor.type, floor.color));
          } else {
            // The stroke's first tile decides whether it adds or removes walls.
            editorState.wallDragAdding ??= wallStrokeAdds(base, c, r);
            const adding = editorState.wallDragAdding;
            applyStrokeEdit(wallStrokeTile(base, c, r, adding, editorState.wallColor, floor));
          }
          return;
        }
        case EditTool.ERASE:
          applyStrokeEdit(eraseTile(layout, col, row));
          return;
        case EditTool.PORTAL: {
          // A click on a portal selects it; on a free floor tile it places one, selected.
          const hit = portalAt(layout, col, row);
          if (hit) {
            editorState.selectedPortalId = hit.id;
          } else {
            const id = newLocalId('portal-');
            const placed = addPortal(layout, col, row, id);
            if (placed !== layout) {
              applyEdit(placed);
              editorState.selectedPortalId = id;
            }
          }
          bumpTick();
          return;
        }
        case EditTool.CARPET_PAINT:
          applyStrokeEdit(
            paintCarpet(
              layout,
              col,
              row,
              editorState.carpetVariant,
              editorState.carpetColor,
              editorState.carpetAccentColor,
            ),
          );
          return;
        case EditTool.FURNITURE_PLACE: {
          const placing = editorState.placing;
          if (!placing) return;
          applyEdit(
            placeNewFurniture(layout, placing.type, col, row, editorState.placementColor()),
          );
          return;
        }
        case EditTool.FURNITURE_PICK: {
          const hit = furnitureAt(layout, col, row);
          if (hit) {
            editorState.pickUpCopy(hit);
            editorState.activeTool = EditTool.FURNITURE_PLACE;
          }
          bumpTick();
          return;
        }
        case EditTool.COLOR_PICK:
          colorActions.pickColorAt(col, row);
          return;
        case EditTool.EYEDROPPER: {
          const idx = row * layout.cols + col;
          const tile = layout.tiles[idx];
          const color = layout.tileColors?.[idx];
          if (tile === TileType.WALL) {
            // Pick wall color and switch to wall tool
            if (color) editorState.wallColor = { ...color };
            editorState.activeTool = EditTool.WALL_PAINT;
          } else if (tile !== undefined && tile !== TileType.VOID) {
            editorState.selectedTileType = tile;
            if (color) editorState.floorColor = { ...color };
            editorState.activeTool = EditTool.TILE_PAINT;
          }
          bumpTick();
          return;
        }
        case EditTool.AREA_PAINT: {
          // The first tile of a drag decides whether the stroke paints (default)
          // or erases (when that tile already had this label). Each tile is its
          // own undo entry — area painting is deliberate and low-velocity.
          const label = editorState.selectedAreaLabel;
          if (!label || !isFloorTile(layout, col, row)) return;
          editorState.areaDragErasing ??= areaStrokeErases(layout, col, row, label);
          applyEdit(
            editorState.areaDragErasing
              ? eraseArea(layout, col, row)
              : paintArea(layout, col, row, label),
          );
          return;
        }
        case EditTool.CARPET_PICK: {
          const tile = isFloorTile(layout, col, row)
            ? layout.carpetTiles?.[row * layout.cols + col]
            : null;
          if (!tile) return;
          editorState.carpetVariant = tile.variant;
          setCarpetVariantState(tile.variant);
          if (tile.color) {
            const next = { ...tile.color };
            editorState.carpetColor = next;
            setCarpetColorState(next);
          }
          if (tile.accentColor) {
            const next = { ...tile.accentColor };
            editorState.carpetAccentColor = next;
            setCarpetAccentColorState(next);
          }
          editorState.activeTool = EditTool.CARPET_PAINT;
          bumpTick();
          return;
        }
      }
    },
    [getOfficeState, editorState, applyEdit, applyStrokeEdit, maybeExpand, colorActions, bumpTick],
  );

  /**
   * Right-click / right-drag on (col,row): erase with the active tool's own
   * meaning — area and carpet tools clear their layer, everything else erases
   * the tile and the furniture it crosses.
   */
  const handleEditorEraseAction = useCallback(
    (col: number, row: number) => {
      const layout = getOfficeState().getLayout();
      if (col < 0 || col >= layout.cols || row < 0 || row >= layout.rows) return;
      switch (editorState.activeTool) {
        case EditTool.AREA_PAINT:
          // Clears whatever area is on the tile, regardless of the selected label.
          // Per-tile undo, matching left-click area paint.
          applyEdit(eraseArea(layout, col, row));
          return;
        case EditTool.CARPET_PAINT:
          applyStrokeEdit(eraseCarpet(layout, col, row));
          return;
        default:
          applyStrokeEdit(eraseTile(layout, col, row));
      }
    },
    [getOfficeState, editorState, applyEdit, applyStrokeEdit],
  );

  return {
    isEditMode,
    editorTick,
    isDirty,
    zoom,
    panRef,
    setLastSavedLayout,
    markClean,
    handleToggleEditMode,
    handleToolChange,
    handleTileTypeChange,
    handleFloorColorChange,
    handleWallColorChange,
    handleWallSetChange,
    handleSelectedFurnitureColorChange: colorActions.handleSelectedFurnitureColorChange,
    handlePickedFurnitureColorChange: colorActions.handlePickedFurnitureColorChange,
    handleColorPickToggle: colorActions.handleColorPickToggle,
    handleFurnitureTypeChange,
    handleDeleteSelected,
    handleRotateSelected,
    handleToggleState,
    handleUndo,
    handleRedo,
    handleReset,
    handleSave,
    handleZoomChange,
    handleEditorTileAction,
    handleEditorEraseAction,
    handleEditorSelectionChange,
    handleDrop,
    handlePetToggle,
    carpetVariant,
    carpetColor,
    carpetAccentColor,
    handleCarpetVariantChange,
    handleCarpetColorChange,
    handleCarpetAccentColorChange,
    handleResetCarpetColor,
    handleResetCarpetAccentColor,
    selectedAreaLabel,
    handleSelectArea,
    handleAddArea,
    handleRemoveArea,
    handleRenameArea,
    handleAreaColorChange,
    handleSelectMap,
    handleAddMap,
    handleRenameMap,
    handleRemoveMap,
    handleLinkPortal,
    handleDeletePortal,
  };
}
