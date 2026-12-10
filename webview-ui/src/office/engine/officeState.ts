import { MAIN_MAP_ID } from '../../../../core/src/constants.js';
import { chooseLook } from '../../../../core/src/paletteUtils.js';
import {
  CHARACTER_HIT_HALF_WIDTH,
  CHARACTER_HIT_HEIGHT,
  CHARACTER_SITTING_OFFSET_PX,
  DEFAULT_MAIN_MAP_NAME,
  DISMISS_BUBBLE_FAST_FADE_SEC,
  FURNITURE_ANIM_INTERVAL_SEC,
  GREETER_ID,
  GREETER_TILE_MARGIN,
  INACTIVE_SEAT_TIMER_MIN_SEC,
  INACTIVE_SEAT_TIMER_RANGE_SEC,
  MAX_PET_ID_LENGTH,
  PET_HIT_HALF_WIDTH,
  PET_HIT_HEIGHT,
  WAITING_BUBBLE_DURATION_SEC,
} from '../../constants.js';
import type { CameraMode } from '../cameraMode.js';
import { contextUsedShare } from '../contextGauge.js';
import { getAnimationFrames, getCatalogEntry, getOnStateType } from '../layout/furnitureCatalog.js';
import {
  createDefaultLayout,
  getBlockedTiles,
  layoutToFurnitureInstances,
  layoutToSeats,
  layoutToTileMap,
} from '../layout/layoutSerializer.js';
import { linkedPortal, portalAt } from '../layout/portals.js';
import { findPath, getWalkableTiles, isWalkable } from '../layout/tileMap.js';
import { pairWorkstations } from '../layout/workstations.js';
import { getPetCount, getPetName } from '../sprites/petSpriteData.js';
import { getLoadedCharacterCount } from '../sprites/spriteData.js';
import type {
  Character,
  FurnitureInstance,
  OfficeLayout,
  OfficeMap,
  Pet,
  PlacedFurniture,
  PlacedPet,
  Seat,
  TileType as TileTypeVal,
} from '../types.js';
import { CharacterState, Direction, PetState, TILE_SIZE } from '../types.js';
import { tickBlink } from './blink.js';
import { createCharacter, restInChair, updateCharacter, updateHelper } from './characters.js';
import { advanceMatrixEffect, startMatrixEffect } from './matrixEffectState.js';
import { createPet, updatePet } from './petEntity.js';
import { createPlayer, updatePlayer } from './playerCharacter.js';
import { anchorTile, closestFreeSeat } from './seatPlacement.js';

/** Whether a character sits in a chair: helpers stand by their lead, and a
 *  departing character is leaving. */
function takesSeat(ch: Character): boolean {
  return !ch.isSubagent && ch.matrixEffect !== 'despawn';
}

type Tile = { col: number; row: number };

/**
 * Everything the office derives from one map's layout, plus what lives on that
 * map alone (its pets). OfficeState keeps one per map; the shown map's is also
 * held in OfficeState's own fields (`layout`, `tileMap`, `seats`, …).
 */
interface MapRuntime {
  name: string;
  /** The layout as the server sent it, as JSON: a map that arrives again unchanged is not rebuilt. */
  source: string | null;
  layout: OfficeLayout;
  tileMap: TileTypeVal[][];
  seats: Map<string, Seat>;
  seatWorkstations: Map<string, string>;
  litPcs: ReadonlySet<string>;
  blockedTiles: Set<string>;
  furniture: FurnitureInstance[];
  walkableTiles: Tile[];
  pets: Pet[];
}

/** A map nothing was built for yet: no tiles, no seats. */
function emptyRuntime(name: string): MapRuntime {
  return {
    name,
    source: null,
    layout: { version: 1, cols: 0, rows: 0, tiles: [], furniture: [] },
    tileMap: [],
    seats: new Map(),
    seatWorkstations: new Map(),
    litPcs: new Set(),
    blockedTiles: new Set(),
    furniture: [],
    walkableTiles: [],
    pets: [],
  };
}

function sameSet<T>(a: ReadonlySet<T>, b: ReadonlySet<T>): boolean {
  return a.size === b.size && [...a].every((x) => b.has(x));
}

/** Score by steps from `from` (Manhattan distance). */
function manhattanFrom(from: Tile): (tile: Tile) => number {
  return (tile) => Math.abs(tile.col - from.col) + Math.abs(tile.row - from.row);
}

/** Score by rings around `home`: the 8 tiles around it before any 2 away, so
 *  helpers surround their lead instead of lining up beside it (a diagonal
 *  neighbour and a tile 2 straight away are equally far in steps). */
function ringsAround(home: Tile): (tile: Tile) => number {
  return (tile) => {
    const dc = Math.abs(tile.col - home.col);
    const dr = Math.abs(tile.row - home.row);
    return Math.max(dc, dr) * 1000 + dc + dr;
  };
}

/**
 * What a click on an agent's character asks of its terminal (`OfficeState.clickAgent`):
 * `'focus'` shows it and gives it the keyboard, `'show'` shows it and leaves
 * the keyboard in the office, `'none'` leaves it as it is.
 */
export type AgentClickTerminal = 'focus' | 'show' | 'none';

export class OfficeState {
  layout: OfficeLayout;
  tileMap: TileTypeVal[][];
  seats: Map<string, Seat>;
  /** Seat uid → the uid of the PC that seat works at (workstations.ts). */
  seatWorkstations: Map<string, string> = new Map();
  /** The PCs lit in the current furniture instances. */
  private litPcs: ReadonlySet<string> = new Set();
  blockedTiles: Set<string>;
  furniture: FurnitureInstance[];
  walkableTiles: Array<{ col: number; row: number }>;
  characters: Map<number, Character> = new Map();
  pets: Pet[] = [];
  /** Accumulated time for furniture animation frame cycling */
  furnitureAnimTimer = 0;
  private _selectedAgentId: number | null = null;
  private readonly selectionListeners = new Set<(id: number | null) => void>();
  get selectedAgentId(): number | null {
    return this._selectedAgentId;
  }
  set selectedAgentId(id: number | null) {
    if (this._selectedAgentId === id) return;
    this._selectedAgentId = id;
    for (const listener of this.selectionListeners) listener(id);
  }
  /** Observe selectedAgentId changes. React (the card bars) subscribes so
   *  imperative canvas selection can drive card highlights — everything else
   *  about selection stays out of React state. Returns the unsubscribe. */
  subscribeSelection(listener: (id: number | null) => void): () => void {
    this.selectionListeners.add(listener);
    return () => this.selectionListeners.delete(listener);
  }
  cameraFollowId: number | null = null;
  hoveredAgentId: number | null = null;
  hoveredTile: { col: number; row: number } | null = null;
  /** Maps "parentId:toolId" → sub-agent character ID (negative) */
  subagentIdMap: Map<string, number> = new Map();
  /** Reverse lookup: sub-agent character ID → parent info */
  subagentMeta: Map<number, { parentAgentId: number; parentToolId: string }> = new Map();
  private nextSubagentId = -1;
  /** Where each sub-agent stood when a resync detached it ("parentId:toolId" →
   *  spot). A sub the resync replay re-creates returns there without a spawn
   *  effect; one it doesn't was stale and stays gone. */
  private resyncSubagentSpots = new Map<
    string,
    { x: number; y: number; tileCol: number; tileRow: number; dir: Character['dir'] }
  >();

  /**
   * directoryName → list of Area labels that Directory belongs to.
   * Populated by useExtensionMessages on `areaMappingsLoaded`. Consulted by
   * `findFreeSeat()` to bias new agents toward seats inside their Directory's Area.
   */
  areaMappings: Record<string, string[]> = {};

  /**
   * directoryName → the label of that Directory's waiting Area.
   * Populated by useExtensionMessages on `areaMappingsLoaded`. Consulted by
   * `waitingTilesFor()`: an agent of that Directory wanders inside the Area
   * between turns instead of across the map.
   */
  waitingAreas: Record<string, string> = {};

  /** `waitingTilesFor`'s last answer per map and Area label, kept while the
   *  map's Area tiles and walkable tiles are the arrays it was computed from. */
  private waitingTilesCache = new Map<
    string,
    { areaTiles: Array<string | null>; walkable: Tile[]; tiles: Tile[] | null }
  >();

  /**
   * The first-run consent greeter, deliberately NOT in `characters`.
   *
   * `characters` means "agents": everything that iterates it — seat
   * assignment, palette diversity, the wander FSM, hit-testing, the seat
   * payload the webview persists — is asking an agent question the greeter has
   * no answer to. Holding it here instead of tagging it with a flag makes
   * every one of those loops correct by default, rather than correct as long
   * as each remembers an `isGreeter` guard. It is drawn because
   * `getCharacters()` appends it, and that is the only place it joins the
   * others.
   */
  greeter: Character | null = null;

  /** World-space point the camera drifts to while the greeter is up
   *  (the bubble overlay recomputes it every frame: the combined center of the
   *  character and its speech bubble). An explicit cameraFollowId outranks it. */
  greeterCameraTarget: { x: number; y: number } | null = null;
  /** Latched by a manual pan during the ask: the user took the camera, so the
   *  overlay's per-frame updates stop re-centering. Reset on spawn/despawn. */
  private greeterCameraCancelled = false;

  /**
   * The Player: the character the user steers with the keyboard. Like the
   * greeter it is deliberately NOT in `characters` — it has no session, seat
   * or card — and joins the agents only in `getCharacters()`, to be drawn.
   * Null where the office draws none (read-only, the phone shell, before the
   * server named it).
   */
  player: Character | null = null;
  /** The Player's name (playerLoaded: the host's OS user), shown over its head. */
  playerName: string | null = null;
  /** The direction the keys ask for this frame, or null. It steers the Player
   *  in the camera's `player` mode and the selected agent in `free` mode. */
  private heldDir: Direction | null = null;
  /**
   * The agent the keys have taken over (free mode), or null. Set by the first
   * direction key held while it is selected; from then on it runs the Player's
   * update instead of its own FSM — no wandering, no walk back to its seat —
   * until it is deselected, the camera leaves `free` mode, or it is gone.
   * Local to this office: nothing is saved or sent.
   */
  steeredAgentId: number | null = null;
  /** Whether the camera follows the Player (`player`) or ignores it (`free`). */
  cameraMode: CameraMode = 'player';

  /**
   * The map the office shows. Only its characters and pets are updated, drawn
   * and clickable; the others stand still until their map is shown. The
   * fields `layout`, `tileMap`, `seats`, `seatWorkstations`, `blockedTiles`,
   * `furniture`, `walkableTiles` and `pets` are this map's. Change it with
   * setShownMap.
   */
  shownMapId: string = MAIN_MAP_ID;
  /** While true (the layout editor is open) showMap and selectAndFollow never
   *  change the shown map: the editor edits the map on screen. A deleted map
   *  still gives way to the main one. */
  mapLocked = false;
  /** Whether stepping onto a portal travels. Off while the layout editor is
   *  open: there the map on screen is the one being edited. */
  portalsEnabled = true;
  /** Set by every change of the shown map: the camera jumps to its focus
   *  instead of drifting there. The canvas clears it once it has. */
  cameraSnapPending = false;
  /** The map whose data the map fields hold right now: the shown one, except
   *  inside withMap. */
  private activeMapId: string = MAIN_MAP_ID;
  /** Every map by id, the main one first. */
  private maps = new Map<string, MapRuntime>();
  private readonly shownMapListeners = new Set<(mapId: string) => void>();
  private readonly mapsListeners = new Set<() => void>();

  setAreaMappings(mappings: Record<string, string[]>): void {
    this.areaMappings = mappings;
  }

  setWaitingAreas(waitingAreas: Record<string, string>): void {
    this.waitingAreas = waitingAreas;
  }

  /**
   * The walkable tiles of `ch`'s waiting Area on the active map, or null when
   * it has none there: its Directory has no waiting Area, the map has no tile
   * of that Area, or none of them is walkable. Null means the agent wanders
   * the whole map as usual.
   *
   * Call with `ch`'s map active (`withMap`, or from `update`, which runs
   * the shown map's characters only).
   */
  waitingTilesFor(ch: Character): Tile[] | null {
    const label = ch.directoryName ? this.waitingAreas[ch.directoryName] : undefined;
    const areaTiles = this.layout.areaTiles;
    if (!label || !areaTiles) return null;
    const key = `${ch.mapId}\n${label}`;
    const cached = this.waitingTilesCache.get(key);
    if (cached && cached.areaTiles === areaTiles && cached.walkable === this.walkableTiles) {
      return cached.tiles;
    }
    const cols = this.layout.cols;
    const inArea = this.walkableTiles.filter((t) => areaTiles[t.row * cols + t.col] === label);
    const tiles = inArea.length > 0 ? inArea : null;
    this.waitingTilesCache.set(key, { areaTiles, walkable: this.walkableTiles, tiles });
    return tiles;
  }

  constructor(layout?: OfficeLayout) {
    this.layout = layout || createDefaultLayout();
    this.tileMap = layoutToTileMap(this.layout);
    this.seats = layoutToSeats(this.layout.furniture);
    this.seatWorkstations = pairWorkstations(this.seats, this.layout.furniture, getCatalogEntry);
    this.blockedTiles = getBlockedTiles(this.layout.furniture);
    this.furniture = layoutToFurnitureInstances(this.layout.furniture);
    this.walkableTiles = getWalkableTiles(this.tileMap, this.blockedTiles);
    // Pets are built last because they need walkableTiles populated for spawn.
    this.rebuildPetsFromLayout(this.layout);
    this.maps.set(MAIN_MAP_ID, emptyRuntime(DEFAULT_MAIN_MAP_NAME));
    this.stash();
  }

  // ── Maps ──────────────────────────────────────────────────────

  /** Write the map fields back into the active map's runtime. */
  private stash(): void {
    const rt = this.maps.get(this.activeMapId);
    if (!rt) return;
    rt.layout = this.layout;
    rt.tileMap = this.tileMap;
    rt.seats = this.seats;
    rt.seatWorkstations = this.seatWorkstations;
    rt.litPcs = this.litPcs;
    rt.blockedTiles = this.blockedTiles;
    rt.furniture = this.furniture;
    rt.walkableTiles = this.walkableTiles;
    rt.pets = this.pets;
  }

  /** Make `mapId` the active map: its runtime becomes the map fields. */
  private load(mapId: string): void {
    const rt = this.maps.get(mapId);
    if (!rt) return;
    this.activeMapId = mapId;
    this.layout = rt.layout;
    this.tileMap = rt.tileMap;
    this.seats = rt.seats;
    this.seatWorkstations = rt.seatWorkstations;
    this.litPcs = rt.litPcs;
    this.blockedTiles = rt.blockedTiles;
    this.furniture = rt.furniture;
    this.walkableTiles = rt.walkableTiles;
    this.pets = rt.pets;
  }

  /** The runtime of map `mapId`, current as of this call. */
  private runtimeOf(mapId: string): MapRuntime | undefined {
    if (mapId === this.activeMapId) this.stash();
    return this.maps.get(mapId);
  }

  /**
   * Run `fn` with map `mapId` as the active map, so every method written
   * against the map fields works on any map. The shown map is untouched.
   * An unknown id runs `fn` on the map that is active already.
   */
  private withMap<T>(mapId: string, fn: () => T): T {
    if (mapId === this.activeMapId || !this.maps.has(mapId)) return fn();
    const previous = this.activeMapId;
    this.stash();
    this.load(mapId);
    try {
      return fn();
    } finally {
      this.stash();
      this.load(previous);
    }
  }

  /** Id and name of every map, the main one first. */
  getMaps(): Array<{ id: string; name: string }> {
    return [...this.maps].map(([id, rt]) => ({ id, name: rt.name }));
  }

  /** Every map's layout by map id, the main one first. */
  getLayouts(): Map<string, OfficeLayout> {
    this.stash();
    return new Map([...this.maps].map(([id, rt]) => [id, rt.layout]));
  }

  /** The seat `seatId` and its map: the first map (main first) that has a seat by that id. */
  private seatOf(seatId: string | null): { mapId: string; seat: Seat } | null {
    if (seatId === null) return null;
    for (const mapId of this.maps.keys()) {
      const seat = this.runtimeOf(mapId)?.seats.get(seatId);
      if (seat) return { mapId, seat };
    }
    return null;
  }

  /** The map seat `seatId` is on, or null for no seat or one no map has. */
  mapOfSeat(seatId: string | null): string | null {
    return this.seatOf(seatId)?.mapId ?? null;
  }

  /** Mark seat `seatId` free, on whichever map it is. */
  private releaseSeat(seatId: string): void {
    const found = this.seatOf(seatId);
    if (found) found.seat.assigned = false;
  }

  /**
   * Show map `mapId`. Nothing is rebuilt and no character moves: only what
   * the office updates and draws changes. A selected, followed or hovered
   * character that is not on that map is let go (its outline and the camera
   * would point at an empty spot). Call it outside withMap. No-op for an
   * unknown id or the map already shown.
   */
  setShownMap(mapId: string): void {
    if (mapId === this.shownMapId || !this.maps.has(mapId)) return;
    this.stash();
    this.load(mapId);
    this.shownMapId = mapId;
    this.cameraSnapPending = true;
    this.forgetSelectionElsewhere();
    for (const listener of this.shownMapListeners) listener(mapId);
  }

  /** Observe changes of the shown map (the map button, the editor). Returns the unsubscribe. */
  subscribeShownMap(listener: (mapId: string) => void): () => void {
    this.shownMapListeners.add(listener);
    return () => this.shownMapListeners.delete(listener);
  }

  /** Observe changes of the map list — maps added, dropped or renamed (setExtraMaps). Returns the unsubscribe. */
  subscribeMaps(listener: () => void): () => void {
    this.mapsListeners.add(listener);
    return () => this.mapsListeners.delete(listener);
  }

  /**
   * The shown map's portals as the renderer draws them: `linked` says whether
   * stepping on one leads somewhere (portals.ts linkedPortal).
   */
  shownPortals(): Array<{ id: string; col: number; row: number; linked: boolean }> {
    const portals = this.layout.portals;
    if (!portals || portals.length === 0) return [];
    const layouts = this.getLayouts();
    return portals.map(({ id, col, row }) => ({
      id,
      col,
      row,
      linked: linkedPortal(layouts, { mapId: this.shownMapId, portalId: id }) !== null,
    }));
  }

  /**
   * Replace the maps beside the main one (a mapsLoaded message): new ones are
   * built, changed ones rebuilt, and the ones no longer listed dropped — their
   * characters go to the main map (dropMap). Characters keep their map and
   * seat through a list that arrives again unchanged.
   *
   * @param mainName The main map's name; DEFAULT_MAIN_MAP_NAME when absent.
   */
  setExtraMaps(maps: OfficeMap[], mainName?: string): void {
    const extras = maps.filter((m) => m.id !== MAIN_MAP_ID);
    const listed = new Set(extras.map((m) => m.id));
    for (const id of [...this.maps.keys()]) {
      if (id !== MAIN_MAP_ID && !listed.has(id)) this.dropMap(id);
    }
    const main = this.maps.get(MAIN_MAP_ID)!;
    main.name = mainName ?? DEFAULT_MAIN_MAP_NAME;
    const ordered = new Map<string, MapRuntime>([[MAIN_MAP_ID, main]]);
    for (const map of extras) ordered.set(map.id, this.maps.get(map.id) ?? emptyRuntime(map.name));
    this.maps = ordered;
    for (const map of extras) {
      const rt = this.maps.get(map.id)!;
      rt.name = map.name;
      const source = JSON.stringify(map.layout);
      if (rt.source === source) continue;
      rt.source = source;
      this.rebuildMap(map.id, map.layout);
    }
    for (const listener of this.mapsListeners) listener();
  }

  /**
   * Forget map `id`. Whoever stood on it moves: an agent whose seat is on a
   * map that remains goes to that seat, the others to the main map (a free
   * seat there, else a walkable tile), the Player to a walkable tile of the
   * main map. An agent standing elsewhere loses a seat that was on this map.
   * The main map is shown if this one was.
   */
  private dropMap(id: string): void {
    if (id === MAIN_MAP_ID || !this.maps.has(id)) return;
    if (this.shownMapId === id) this.setShownMap(MAIN_MAP_ID);
    this.maps.delete(id);
    const strays: Character[] = [];
    for (const ch of this.characters.values()) {
      const seat = this.seatOf(ch.seatId);
      if (!seat) ch.seatId = null;
      if (ch.mapId !== id) continue;
      ch.mapId = seat ? seat.mapId : MAIN_MAP_ID;
      if (seat)
        this.standOn(ch, { col: seat.seat.seatCol, row: seat.seat.seatRow }, seat.seat.facingDir);
      else strays.push(ch);
    }
    this.withMap(MAIN_MAP_ID, () => {
      for (const ch of strays) {
        const seatId = takesSeat(ch) ? this.findFreeSeat(ch.directoryName) : null;
        const seat = seatId ? this.seats.get(seatId) : undefined;
        if (seatId && seat) {
          seat.assigned = true;
          ch.seatId = seatId;
          this.standOn(ch, { col: seat.seatCol, row: seat.seatRow }, seat.facingDir);
        } else {
          this.relocateCharacterToWalkable(ch);
        }
      }
      const player = this.player;
      if (player && player.mapId === id) {
        player.mapId = MAIN_MAP_ID;
        const tile = this.randomWalkableTile();
        if (tile) this.placePlayer(player, tile);
      }
    });
  }

  /** Put a character at the centre of `tile`, any walk in progress dropped; facing `dir` when given. */
  private standOn(ch: Character, tile: Tile, dir?: Direction): void {
    ch.tileCol = tile.col;
    ch.tileRow = tile.row;
    ch.x = tile.col * TILE_SIZE + TILE_SIZE / 2;
    ch.y = tile.row * TILE_SIZE + TILE_SIZE / 2;
    ch.path = [];
    ch.moveProgress = 0;
    if (dir !== undefined) ch.dir = dir;
  }

  /**
   * The user picked map `mapId` (the map button): show it. In the camera's
   * `player` mode (with a Player) the mode goes `free` — the Player is on
   * another map, and the next frame would otherwise show its map again.
   * No-op while the map is locked, for an unknown id, or for the shown map.
   *
   * @returns `cameraModeChanged`: whether this switched the mode to `free`,
   *   for the caller to remember it.
   */
  showMap(mapId: string): { cameraModeChanged: boolean } {
    if (this.mapLocked || mapId === this.shownMapId || !this.maps.has(mapId)) {
      return { cameraModeChanged: false };
    }
    this.setShownMap(mapId);
    if (this.cameraMode !== 'player' || this.player === null) return { cameraModeChanged: false };
    this.cameraMode = 'free';
    return { cameraModeChanged: true };
  }

  /**
   * Carry a character that just stepped onto a portal of the shown map to the
   * portal it is linked with: it stands there, facing the way it walked, on
   * that portal's map. Nothing happens on a tile without a portal, through a
   * link that is not live (portals.ts linkedPortal), to a destination tile
   * that is not walkable, or while portals are off (portalsEnabled).
   *
   * @returns The map it arrived on, or null when it did not travel.
   */
  private throughPortal(ch: Character): string | null {
    if (!this.portalsEnabled) return null;
    const portal = portalAt(this.layout, ch.tileCol, ch.tileRow);
    if (!portal?.to) return null;
    const dest = linkedPortal(this.getLayouts(), { mapId: ch.mapId, portalId: portal.id });
    if (!dest) return null;
    const { col, row } = dest.portal;
    const open = this.withMap(dest.mapId, () =>
      isWalkable(col, row, this.tileMap, this.blockedTiles),
    );
    if (!open) return null;
    ch.mapId = dest.mapId;
    this.standOn(ch, { col, row });
    return dest.mapId;
  }

  /**
   * Run `step` (one frame of a key-steered character on the shown map) and,
   * when it ended a step on a new tile, take the character through the portal
   * there. Arriving on a portal is not stepping onto it, so the trip back
   * needs a step off and on again.
   *
   * @returns The map it travelled to, or null.
   */
  private steerThroughPortals(ch: Character, step: () => void): string | null {
    const { tileCol, tileRow } = ch;
    step();
    if (ch.tileCol === tileCol && ch.tileRow === tileRow) return null;
    return this.throughPortal(ch);
  }

  /**
   * Bring a working or monitoring agent back to the map of its seat. Does nothing
   * unless it is active or monitoring, has a seat on another map than the one it stands on, and the
   * keys are not steering it.
   *
   * On a seat map that is shown it appears on a portal and walks to its seat:
   * the walkable portal linked with the map it left, else the first walkable
   * one, else (no portal) it is seated at once. On a seat map that is not
   * shown it is seated at once — nothing would walk it there.
   */
  private returnHome(ch: Character): void {
    if (!(ch.isActive || ch.monitoring) || ch.isSubagent || ch.id === this.steeredAgentId) return;
    const home = this.seatOf(ch.seatId);
    if (!home || home.mapId === ch.mapId) return;
    const left = ch.mapId;
    const door =
      home.mapId === this.shownMapId
        ? this.withMap(home.mapId, () => {
            const open = (this.layout.portals ?? []).filter((p) =>
              isWalkable(p.col, p.row, this.tileMap, this.blockedTiles),
            );
            return open.find((p) => p.to?.mapId === left) ?? open[0] ?? null;
          })
        : null;
    ch.mapId = home.mapId;
    this.forgetSelectionElsewhere();
    ch.frame = 0;
    ch.frameTimer = 0;
    if (door) {
      // Idle and active: the FSM finds the path to the seat on its next frame.
      this.standOn(ch, door);
      ch.state = CharacterState.IDLE;
      return;
    }
    const { seat } = home;
    this.standOn(ch, { col: seat.seatCol, row: seat.seatRow }, seat.facingDir);
    ch.state = CharacterState.TYPE;
  }

  /** Let go of a selected, followed or hovered character that is no longer on the shown map. */
  private forgetSelectionElsewhere(): void {
    const elsewhere = (id: number | null): boolean =>
      id !== null && this.characters.get(id)?.mapId !== this.shownMapId;
    if (elsewhere(this.selectedAgentId)) this.selectedAgentId = null;
    if (elsewhere(this.cameraFollowId)) this.cameraFollowId = null;
    if (elsewhere(this.hoveredAgentId)) this.hoveredAgentId = null;
  }

  /**
   * The layout editor opened or closed. While it is open it edits the map on
   * screen: nothing but its own map row changes that map (mapLocked) and
   * portals carry no one (portalsEnabled). When it closes with the camera on
   * the Player, the Player's map comes back — the keys walk the Player, and
   * the editor may have left another map on screen.
   */
  setEditing(editing: boolean): void {
    this.mapLocked = editing;
    this.portalsEnabled = !editing;
    if (!editing) this.setCameraMode(this.cameraMode);
  }

  /** The main map's layout, whatever map is shown (what Export saves). */
  getMainLayout(): OfficeLayout {
    return this.runtimeOf(MAIN_MAP_ID)!.layout;
  }

  /** Every character of every map, the greeter and the Player included (the e2e snapshot). */
  getAllCharacters(): Character[] {
    const chars = Array.from(this.characters.values());
    if (this.greeter) chars.push(this.greeter);
    if (this.player) chars.push(this.player);
    return chars;
  }

  /**
   * Rebuild everything derived from map `mapId`'s layout. The other maps and
   * the characters that neither stand on this map nor have their seat on it
   * are untouched; the shown map does not change. No-op for an unknown map.
   *
   * @param shift Tiles the grid grew by on the left / top: whoever stands on the map moves with it.
   */
  rebuildMap(mapId: string, layout: OfficeLayout, shift?: { col: number; row: number }): void {
    if (!this.maps.has(mapId)) return;
    this.withMap(mapId, () => this.rebuildActive(layout, shift));
  }

  /** rebuildMap for the active map. */
  private rebuildActive(layout: OfficeLayout, shift?: { col: number; row: number }): void {
    const here = this.activeMapId;
    // Whose seats this rebuild decides: the characters seated on this map
    // (wherever they stand) and the seatless ones standing on it.
    const homed = new Set<number>();
    for (const ch of this.characters.values()) {
      const home = this.mapOfSeat(ch.seatId);
      if (home === here || (home === null && ch.mapId === here)) homed.add(ch.id);
    }
    this.layout = layout;
    this.tileMap = layoutToTileMap(layout);
    this.seats = layoutToSeats(layout.furniture);
    this.seatWorkstations = pairWorkstations(this.seats, layout.furniture, getCatalogEntry);
    this.blockedTiles = getBlockedTiles(layout.furniture);
    this.rebuildFurnitureInstances();
    this.walkableTiles = getWalkableTiles(this.tileMap, this.blockedTiles);

    // Shift character positions when grid expands left/up
    if (shift && (shift.col !== 0 || shift.row !== 0)) {
      for (const ch of this.characters.values()) {
        if (ch.mapId !== here) continue;
        ch.tileCol += shift.col;
        ch.tileRow += shift.row;
        ch.x += shift.col * TILE_SIZE;
        ch.y += shift.row * TILE_SIZE;
        // Clear path since tile coords changed
        ch.path = [];
        ch.moveProgress = 0;
      }
    }

    // Shift pet positions when grid expands left/up
    if (shift && (shift.col !== 0 || shift.row !== 0)) {
      for (const pet of this.pets) {
        pet.tileCol += shift.col;
        pet.tileRow += shift.row;
        pet.x += shift.col * TILE_SIZE;
        pet.y += shift.row * TILE_SIZE;
        pet.path = [];
        pet.moveProgress = 0;
      }
    }

    // Reassign characters to new seats, preserving existing assignments when possible
    for (const seat of this.seats.values()) {
      seat.assigned = false;
    }

    // First pass: try to keep characters at their existing seats
    for (const ch of this.characters.values()) {
      if (!homed.has(ch.id)) continue;
      if (ch.seatId && this.seats.has(ch.seatId)) {
        const seat = this.seats.get(ch.seatId)!;
        if (!seat.assigned) {
          seat.assigned = true;
          // Out on another map: the seat stays its own, it stays where it is.
          if (ch.mapId !== here) continue;
          // Snap character to seat position
          ch.tileCol = seat.seatCol;
          ch.tileRow = seat.seatRow;
          const cx = seat.seatCol * TILE_SIZE + TILE_SIZE / 2;
          const cy = seat.seatRow * TILE_SIZE + TILE_SIZE / 2;
          ch.x = cx;
          ch.y = cy;
          ch.dir = seat.facingDir;
          continue;
        }
      }
      ch.seatId = null; // will be reassigned below
    }

    // Second pass: assign remaining characters to free seats
    for (const ch of this.characters.values()) {
      if (!homed.has(ch.id) || ch.mapId !== here) continue;
      if (ch.seatId || !takesSeat(ch)) continue;
      const seatId = this.findFreeSeat(ch.directoryName);
      if (seatId) {
        this.seats.get(seatId)!.assigned = true;
        ch.seatId = seatId;
        const seat = this.seats.get(seatId)!;
        ch.tileCol = seat.seatCol;
        ch.tileRow = seat.seatRow;
        ch.x = seat.seatCol * TILE_SIZE + TILE_SIZE / 2;
        ch.y = seat.seatRow * TILE_SIZE + TILE_SIZE / 2;
        ch.dir = seat.facingDir;
      }
    }

    // Relocate any characters that ended up outside bounds or on non-walkable tiles
    for (const ch of this.characters.values()) {
      if (ch.mapId !== here) continue;
      if (ch.seatId && homed.has(ch.id)) continue; // seated characters are fine
      if (
        ch.tileCol < 0 ||
        ch.tileCol >= layout.cols ||
        ch.tileRow < 0 ||
        ch.tileRow >= layout.rows
      ) {
        this.relocateCharacterToWalkable(ch);
      }
    }

    // Relocate any pets that ended up outside bounds or on non-walkable tiles
    for (const pet of this.pets) {
      if (
        pet.tileCol < 0 ||
        pet.tileCol >= layout.cols ||
        pet.tileRow < 0 ||
        pet.tileRow >= layout.rows ||
        !isWalkable(pet.tileCol, pet.tileRow, this.tileMap, this.blockedTiles)
      ) {
        if (this.walkableTiles.length > 0) {
          const spawn = this.walkableTiles[Math.floor(Math.random() * this.walkableTiles.length)];
          pet.tileCol = spawn.col;
          pet.tileRow = spawn.row;
          pet.x = spawn.col * TILE_SIZE + TILE_SIZE / 2;
          pet.y = spawn.row * TILE_SIZE + TILE_SIZE / 2;
          pet.path = [];
          pet.moveProgress = 0;
          pet.state = PetState.IDLE;
          pet.frame = 0;
          pet.frameTimer = 0;
          pet.followTargetId = null;
        }
      }
    }

    // Reconcile pets against the layout roster (handles editor add/remove)
    this.rebuildPetsFromLayout(layout);

    // The Player moves with a grid that grew left/up, and off a tile the new
    // layout made unwalkable. With no walkable tile left it stays where it is.
    const player = this.player;
    if (player && player.mapId === here) {
      if (shift && (shift.col !== 0 || shift.row !== 0)) {
        this.placePlayer(player, {
          col: player.tileCol + shift.col,
          row: player.tileRow + shift.row,
        });
      }
      if (!isWalkable(player.tileCol, player.tileRow, this.tileMap, this.blockedTiles)) {
        const tile = this.randomWalkableTile();
        if (tile) this.placePlayer(player, tile);
      }
    }
  }

  // ── Player ────────────────────────────────────────────────────

  private randomWalkableTile(): Tile | null {
    if (this.walkableTiles.length === 0) return null;
    return this.walkableTiles[Math.floor(Math.random() * this.walkableTiles.length)];
  }

  /** Stand the Player idle at the centre of `tile`, any step in progress dropped. */
  private placePlayer(player: Character, tile: Tile): void {
    player.tileCol = tile.col;
    player.tileRow = tile.row;
    player.x = tile.col * TILE_SIZE + TILE_SIZE / 2;
    player.y = tile.row * TILE_SIZE + TILE_SIZE / 2;
    player.path = [];
    player.moveProgress = 0;
    player.state = CharacterState.IDLE;
    player.frame = 0;
    player.frameTimer = 0;
  }

  /**
   * Put the Player in the office under `name`, on a random walkable tile,
   * without a spawn effect. With a Player already there, only its name
   * changes (a reconnect re-sends it) — it stays where it stands. A layout
   * with no walkable tile gets no Player.
   */
  spawnPlayer(name: string): void {
    this.playerName = name;
    if (this.player) return;
    // createPlayer puts it on the main map, whatever map is shown.
    const tile = this.withMap(MAIN_MAP_ID, () => this.randomWalkableTile());
    if (tile) this.player = createPlayer(tile);
  }

  /** Take the Player out of the office (no despawn effect) and forget the direction its keys held. */
  removePlayer(): void {
    this.player = null;
    this.heldDir = null;
  }

  /**
   * The direction the direction keys hold; null when none is held. It walks
   * the Player (`player` mode) or the selected agent (`free` mode, see
   * `keysSteerAgents`) from its next tile centre on; null stops it there.
   */
  setHeldDirection(dir: Direction | null): void {
    this.heldDir = dir;
  }

  /**
   * Whether the direction keys steer the selected agent instead of the Player:
   * the camera's `free` mode, in an office that has a Player. There, a click
   * on a character selects it and shows its terminal without focusing it
   * (focusing would take the keyboard away). Without a Player the office is
   * as it always was.
   */
  keysSteerAgents(): boolean {
    return this.cameraMode === 'free' && this.player !== null;
  }

  /**
   * A click (not a phone tap) on the character of agent `id`.
   *
   * - In the camera's `player` mode, a click on a main agent or Teammate
   *   takes it over: the camera goes `free` and the agent is selected and
   *   followed, so the direction keys walk it from the next key on.
   * - In `free` mode (with a Player), a click toggles the selection.
   * - Otherwise — no Player, or a sub-agent clicked in `player` mode — the
   *   click toggles the selection and raises the terminal, as it always did.
   *
   * @returns `terminal`: what the caller should do with the agent's terminal.
   *   `'focus'` raises it and gives it the keyboard. `'show'` brings its pane
   *   up and leaves the keyboard in the office: the click selected an agent
   *   the keys steer, and a focused terminal would take them. `'none'` leaves
   *   the terminal alone: the click deselected a steered agent.
   *   `cameraModeChanged`: whether this click switched the mode to `free`,
   *   for the caller to remember it.
   */
  clickAgent(id: number): { terminal: AgentClickTerminal; cameraModeChanged: boolean } {
    const ch = this.characters.get(id);
    const takeOver =
      this.cameraMode === 'player' && this.player !== null && ch !== undefined && !ch.isSubagent;
    if (takeOver) {
      this.cameraMode = 'free';
      this.selectedAgentId = id;
      this.cameraFollowId = id;
      return { terminal: 'show', cameraModeChanged: true };
    }
    const selects = this.selectedAgentId !== id;
    this.selectedAgentId = selects ? id : null;
    this.cameraFollowId = selects ? id : null;
    const terminal = !this.keysSteerAgents() ? 'focus' : selects ? 'show' : 'none';
    return { terminal, cameraModeChanged: false };
  }

  /** Whether the world point is on the Player's sprite (16×24, anchored bottom-centre, the agents' own hit box). False without a Player. */
  isPlayerAt(worldX: number, worldY: number): boolean {
    const p = this.player;
    if (!p || p.mapId !== this.shownMapId) return false;
    return (
      worldX >= p.x - CHARACTER_HIT_HALF_WIDTH &&
      worldX <= p.x + CHARACTER_HIT_HALF_WIDTH &&
      worldY >= p.y - CHARACTER_HIT_HEIGHT &&
      worldY <= p.y
    );
  }

  /**
   * A click on the Player: the camera's `player` mode — the keys walk the
   * Player again and the camera returns to it; a steered agent is released on
   * the next frame. The agent selection is untouched.
   *
   * @returns `cameraModeChanged`: whether this click switched the mode, for
   *   the caller to remember it. False when it already followed the Player.
   */
  clickPlayer(): { cameraModeChanged: boolean } {
    if (this.cameraMode === 'player') return { cameraModeChanged: false };
    this.setCameraMode('player');
    return { cameraModeChanged: true };
  }

  /**
   * A mouse drag began moving the camera: nothing drives it any more. The
   * agent follow and the greeter's ask are dropped, and in the camera's
   * `player` mode (with a Player) the mode goes `free` — otherwise the next
   * frame would draw the camera back to the Player. The agent selection is
   * untouched.
   *
   * @returns `cameraModeChanged`: whether this pan switched the mode to
   *   `free`, for the caller to remember it.
   */
  manualPan(): { cameraModeChanged: boolean } {
    this.breakCameraFollow();
    if (this.cameraMode !== 'player' || this.player === null) return { cameraModeChanged: false };
    this.cameraMode = 'free';
    return { cameraModeChanged: true };
  }

  /**
   * Settle who the keys steer this frame: keep, take or release the steered
   * agent. Sub-agents and characters mid spawn/despawn are never steered.
   * Taking one over drops all of its own path but the step in progress.
   * Letting one go sends it back to its seat's map if it is working (returnHome).
   */
  private resolveSteeredAgent(): void {
    const selected =
      this.keysSteerAgents() && this.selectedAgentId !== null
        ? this.characters.get(this.selectedAgentId)
        : undefined;
    const steerable = selected && !selected.isSubagent && selected.matrixEffect === null;
    const previous = this.steeredAgentId;
    if (!steerable) {
      this.steeredAgentId = null;
    } else if (this.steeredAgentId !== selected.id) {
      this.steeredAgentId = null;
      if (this.heldDir !== null) {
        this.steeredAgentId = selected.id;
        selected.path = selected.path.slice(0, 1);
      }
    }
    // Let go on another map than its seat's while it works: back to work.
    if (previous !== null && previous !== this.steeredAgentId) {
      const released = this.characters.get(previous);
      if (released) this.returnHome(released);
    }
  }

  /** Switch the camera between following the Player and ignoring it. Back on
   *  the Player, the office shows the Player's map (a selected agent left on
   *  another one is let go). Otherwise the selection is untouched. */
  setCameraMode(mode: CameraMode): void {
    this.cameraMode = mode;
    if (mode === 'player' && this.player) this.setShownMap(this.player.mapId);
  }

  /**
   * The character the camera centres on, if any: the Player in `player` mode
   * (whatever agent is followed, and through touch pans; none while the
   * Player is on another map than the one shown), otherwise the followed agent. An office without a Player behaves as `free`.
   */
  cameraFollowTarget(): Character | undefined {
    if (this.cameraMode === 'player' && this.player) {
      // On another map (the layout editor is showing one): nothing to centre on.
      return this.player.mapId === this.shownMapId ? this.player : undefined;
    }
    return this.cameraFollowId !== null ? this.characters.get(this.cameraFollowId) : undefined;
  }

  /**
   * The world-space point the camera drifts to this frame, or null for a
   * camera left where it is. In `player` mode: the Intro's ask while it is up
   * (until a manual pan cancels it), else the Player. In `free` mode, or
   * without a Player: the followed agent, else the Intro's ask.
   */
  cameraFocus(): { x: number; y: number } | null {
    if (this.cameraMode === 'player' && this.player) {
      return this.greeterCameraTarget ?? this.cameraFollowTarget() ?? null;
    }
    return this.cameraFollowTarget() ?? this.greeterCameraTarget;
  }

  /** Move a character to a random walkable tile */
  private relocateCharacterToWalkable(ch: Character): void {
    if (this.walkableTiles.length === 0) return;
    const spawn = this.walkableTiles[Math.floor(Math.random() * this.walkableTiles.length)];
    ch.tileCol = spawn.col;
    ch.tileRow = spawn.row;
    ch.x = spawn.col * TILE_SIZE + TILE_SIZE / 2;
    ch.y = spawn.row * TILE_SIZE + TILE_SIZE / 2;
    ch.path = [];
    ch.moveProgress = 0;
  }

  getLayout(): OfficeLayout {
    return this.layout;
  }

  /** Get the blocked-tile key for a character's own seat, or null */
  private ownSeatKey(ch: Character): string | null {
    if (!ch.seatId) return null;
    const seat = this.seats.get(ch.seatId);
    if (!seat) return null;
    return `${seat.seatCol},${seat.seatRow}`;
  }

  /** Temporarily unblock a character's own seat, run fn, then re-block */
  private withOwnSeatUnblocked<T>(ch: Character, fn: () => T): T {
    const key = this.ownSeatKey(ch);
    if (key) this.blockedTiles.delete(key);
    const result = fn();
    if (key) this.blockedTiles.add(key);
    return result;
  }

  /** Find the area label assigned to a seat's tile, or null. Public for e2e
   *  observability (getAgentSeats hook reads a seated agent's area). */
  seatZone(uid: string): string | null {
    const found = this.seatOf(uid);
    if (!found) return null;
    const { seat } = found;
    return this.withMap(found.mapId, () => {
      const tiles = this.layout.areaTiles;
      if (!tiles || tiles.length === 0) return null;
      const idx = seat.seatRow * this.layout.cols + seat.seatCol;
      if (idx < 0 || idx >= tiles.length) return null;
      return tiles[idx] ?? null;
    });
  }

  /**
   * Random-pick a seat from a candidate list, biased toward seats that have a
   * PC of their own (see workstations.ts). Returns null when the list is empty.
   */
  private pickFromSeats(seatUids: string[]): string | null {
    if (seatUids.length === 0) return null;
    const pcSeats: string[] = [];
    const otherSeats: string[] = [];
    for (const uid of seatUids) {
      const seat = this.seats.get(uid);
      if (!seat) continue;
      if (this.seatWorkstations.has(uid)) {
        pcSeats.push(uid);
      } else {
        otherSeats.push(uid);
      }
    }
    if (pcSeats.length > 0) return pcSeats[Math.floor(Math.random() * pcSeats.length)];
    if (otherSeats.length > 0) return otherSeats[Math.floor(Math.random() * otherSeats.length)];
    return null;
  }

  /**
   * 3-stage seat picker for top-level agents.
   *
   *   Stage 1: If `directoryName` is given and `areaMappings[directoryName]` lists
   *            Area labels, prefer free seats whose tile is labeled with one
   *            of those areas.
   *   Stage 2: Prefer free seats whose tile has NO area label (unzoned).
   *   Stage 3: Any free seat.
   *
   * Each stage routes through `pickFromSeats` for the PC-bias rule. Returns
   * null only when every seat is already occupied. Passing `undefined`
   * preserves pre-Areas single-stage behavior (skips Stage 1; Stage 2 picks
   * unzoned seats from a layout without `areaTiles`, which is every seat).
   */
  private findFreeSeat(directoryName?: string): string | null {
    const freeSeats: string[] = [];
    for (const [uid, seat] of this.seats) {
      if (!seat.assigned) freeSeats.push(uid);
    }
    if (freeSeats.length === 0) return null;

    const areaLabels = directoryName ? this.areaMappings[directoryName] : undefined;

    // Stage 1 — in-area seats for the Directory's mapped Area labels.
    if (areaLabels && areaLabels.length > 0) {
      const wanted = new Set(areaLabels);
      const inArea = freeSeats.filter((uid) => {
        const label = this.seatZone(uid);
        return label !== null && wanted.has(label);
      });
      const pick = this.pickFromSeats(inArea);
      if (pick) return pick;
    }

    // Stage 2 — unzoned seats (no area label, or layout has no areas at all).
    const unzoned = freeSeats.filter((uid) => this.seatZone(uid) === null);
    const pick2 = this.pickFromSeats(unzoned);
    if (pick2) return pick2;

    // Stage 3 — any free seat.
    return this.pickFromSeats(freeSeats);
  }

  /** The way a lead's sub-agents face: its seat's way (how it sits to work),
   *  or, seatless, its own. Not its walking direction while it wanders, or
   *  its helpers would spin with every step. */
  private helperFacing(lead: Character | undefined): Direction | null {
    if (!lead) return null;
    const seat = lead.seatId ? this.seats.get(lead.seatId) : undefined;
    return seat ? seat.facingDir : lead.dir;
  }

  /** Tiles taken on the active map, as `col,row` keys: every character's tile, except
   *  character `except`'s; with `destinations`, the tile each is walking to
   *  too; and `plus`, when given. */
  private takenTiles(opts: { except?: number; destinations?: boolean; plus?: Tile }): Set<string> {
    const taken = new Set<string>();
    if (opts.plus) taken.add(`${opts.plus.col},${opts.plus.row}`);
    for (const ch of this.characters.values()) {
      if (ch.id === opts.except || ch.mapId !== this.activeMapId) continue;
      taken.add(`${ch.tileCol},${ch.tileRow}`);
      if (!opts.destinations) continue;
      const end = ch.path[ch.path.length - 1];
      if (end) taken.add(`${end.col},${end.row}`);
    }
    return taken;
  }

  /** The walkable tile not in `taken` with the lowest `score`, or null. The
   *  first one found wins a tie. */
  private closestTile(taken: Set<string>, score: (tile: Tile) => number): Tile | null {
    let best: Tile | null = null;
    let bestScore = Infinity;
    for (const tile of this.walkableTiles) {
      if (taken.has(`${tile.col},${tile.row}`)) continue;
      const d = score(tile);
      if (d < bestScore) {
        best = tile;
        bestScore = d;
      }
    }
    return best;
  }

  /** Closest walkable tile to (col,row) not occupied by another character, or null. */
  private closestFreeWalkableTile(col: number, row: number): Tile | null {
    return this.closestTile(this.takenTiles({}), manhattanFrom({ col, row }));
  }

  /** The free walkable tile closest to `home` (the lead's seat) for helper
   *  `ch`: not `home` itself, and not one another character stands on or is
   *  walking to. */
  private helperSpot(ch: Character, home: Tile): Tile | null {
    return this.closestTile(
      this.takenTiles({ except: ch.id, destinations: true, plus: home }),
      ringsAround(home),
    );
  }

  addAgent(
    id: number,
    preferredPalette?: number,
    preferredRepeat?: number,
    preferredSeatId?: string,
    skipSpawnEffect?: boolean,
    directoryName?: string,
    nearAgentId?: number,
  ): void {
    if (this.characters.has(id)) return;

    let palette: number;
    let repeat: number;
    if (preferredPalette !== undefined) {
      palette = preferredPalette;
      repeat = preferredRepeat ?? 0;
    } else {
      // The server gave no look (core chooseLook: a random character, a repeat
      // only once the whole cast is in).
      const worn = [...this.characters.values()].filter((ch) => !ch.isSubagent);
      ({ palette, repeat } = chooseLook({ paletteCount: getLoadedCharacterCount(), worn }));
    }

    // Try preferred seat first, then (for teammates) the seat closest to the
    // anchor agent, then any free seat. anchorTile resolves to the anchor's SEAT
    // (stable from creation) rather than its live tile, so a teammate placed while
    // the lead is still walking to its seat still clusters around the final seat.
    //
    // The seat decides the map the agent appears on: the preferred seat's map,
    // else the map of the anchor's seat, else the first map (main first) with
    // a free seat. With no seat anywhere it stands on the anchor's map, or the
    // main one.
    const anchor = nearAgentId !== undefined ? this.characters.get(nearAgentId) : undefined;
    const anchorMap = anchor ? (this.mapOfSeat(anchor.seatId) ?? anchor.mapId) : null;
    let mapId: string = anchorMap ?? MAIN_MAP_ID;
    let seatId: string | null = null;
    const preferred = preferredSeatId ? this.seatOf(preferredSeatId) : null;
    if (preferredSeatId && preferred && !preferred.seat.assigned) {
      seatId = preferredSeatId;
      mapId = preferred.mapId;
    }
    if (!seatId && anchor && anchorMap) {
      seatId = this.withMap(anchorMap, () => {
        const at = anchorTile(anchor, this.seats);
        return at ? closestFreeSeat(this.seats, at.col, at.row) : null;
      });
    }
    if (!seatId) {
      for (const candidate of this.maps.keys()) {
        const free = this.withMap(candidate, () => this.findFreeSeat(directoryName));
        if (!free) continue;
        seatId = free;
        mapId = candidate;
        break;
      }
    }

    const ch = this.withMap(mapId, () => {
      if (seatId) {
        const seat = this.seats.get(seatId)!;
        seat.assigned = true;
        return createCharacter(id, palette, seatId, seat, repeat);
      }
      // No seats — teammates spawn beside their anchor, others at a random walkable tile
      const anchorAt = mapId === anchorMap ? anchorTile(anchor, this.seats) : undefined;
      let spawn = anchorAt ? this.closestFreeWalkableTile(anchorAt.col, anchorAt.row) : null;
      if (!spawn) {
        spawn =
          this.walkableTiles.length > 0
            ? this.walkableTiles[Math.floor(Math.random() * this.walkableTiles.length)]
            : { col: 1, row: 1 };
      }
      const seatless = createCharacter(id, palette, null, null, repeat);
      seatless.x = spawn.col * TILE_SIZE + TILE_SIZE / 2;
      seatless.y = spawn.row * TILE_SIZE + TILE_SIZE / 2;
      seatless.tileCol = spawn.col;
      seatless.tileRow = spawn.row;
      return seatless;
    });
    ch.mapId = mapId;

    if (directoryName) {
      ch.directoryName = directoryName;
    }
    // The effect runs only where it is seen: a map that is not shown stands
    // still, and a frozen effect would hide the agent until someone looked.
    if (!skipSpawnEffect && mapId === this.shownMapId) {
      startMatrixEffect(ch, 'spawn');
    }
    this.characters.set(id, ch);
  }

  // ── Greeter ───────────────────────────────────────────────────
  // The Intro is diegetic: a character (Suit, by id: see greeterPalette) stands near the office's
  // bottom-left corner and "speaks" the tour through a DOM bubble
  // (IntroBubble). It is not an agent — see the `greeter` field.

  /** Spawn the greeter near the office's bottom-left corner: target tile
   *  GREETER_TILE_MARGIN in from the left and bottom edges, falling
   *  back to the closest walkable tile when the target is a seat, furniture,
   *  a wall, or VOID (seat tiles are in blockedTiles, so closestFreeWalkableTile
   *  covers every one of those). Idempotent; a remount mid-despawn (StrictMode)
   *  revives it. */
  spawnGreeter(): void {
    this.greeterCameraCancelled = false;
    if (this.greeter) {
      if (this.greeter.matrixEffect === 'despawn') startMatrixEffect(this.greeter, 'spawn');
      return;
    }
    // On the main map, like every first-run step (createCharacter puts it there).
    const spawn = this.withMap(MAIN_MAP_ID, () =>
      this.closestFreeWalkableTile(GREETER_TILE_MARGIN, this.layout.rows - 1 - GREETER_TILE_MARGIN),
    );
    if (!spawn) return; // no walkable tile — IntroBubble falls back to a fixed panel
    const ch = createCharacter(GREETER_ID, 0, null, null, 0);
    ch.isGreeter = true;
    ch.state = CharacterState.IDLE;
    ch.isActive = false;
    ch.dir = Direction.DOWN;
    ch.x = spawn.col * TILE_SIZE + TILE_SIZE / 2;
    ch.y = spawn.row * TILE_SIZE + TILE_SIZE / 2;
    ch.tileCol = spawn.col;
    ch.tileRow = spawn.row;
    startMatrixEffect(ch, 'spawn');
    this.greeter = ch;
  }

  /** Dress the greeter as a cast character (IntroBubble picks which). */
  setGreeterPalette(palette: number): void {
    if (this.greeter) this.greeter.palette = palette;
  }

  /** Start the greeter's despawn effect and release the greeter camera. The
   *  character is dropped once the effect finishes (see update()).
   *  Idempotent — every close path (answer, Escape, hooksStatus) funnels here. */
  despawnGreeter(): void {
    this.greeterCameraTarget = null;
    this.greeterCameraCancelled = false;
    if (!this.greeter || this.greeter.matrixEffect === 'despawn') return;
    startMatrixEffect(this.greeter, 'despawn');
  }

  /** Per-frame update from the bubble overlay; ignored once the user panned. */
  setGreeterCameraTarget(p: { x: number; y: number }): void {
    if (!this.greeterCameraCancelled) this.greeterCameraTarget = p;
  }

  /** Manual pan during the ask: stop re-centering until the next spawn. */
  cancelGreeterCamera(): void {
    this.greeterCameraTarget = null;
    this.greeterCameraCancelled = true;
  }

  /** Takes the camera back from both automatic drivers: character follow and
   *  the greeter's ask. What a touch pan does; a mouse drag goes through
   *  manualPan, which also frees the camera from the Player. */
  breakCameraFollow(): void {
    this.cameraFollowId = null;
    this.cancelGreeterCamera();
  }

  /**
   * Select an agent's character and have the camera follow it — what a card
   * tap does to the office. An agent on another map brings its map on screen
   * first (showMap), unless `switchMap` is false or the map is locked: then
   * it is left unselected. No-op for an agent with no character.
   *
   * @returns `cameraModeChanged`: whether showing its map took the camera off
   *   the Player (mode `free`), for the caller to remember it.
   */
  selectAndFollow(id: number, opts?: { switchMap?: boolean }): { cameraModeChanged: boolean } {
    const ch = this.characters.get(id);
    if (!ch) return { cameraModeChanged: false };
    let cameraModeChanged = false;
    if (ch.mapId !== this.shownMapId) {
      if (opts?.switchMap === false || this.mapLocked) return { cameraModeChanged: false };
      cameraModeChanged = this.showMap(ch.mapId).cameraModeChanged;
    }
    this.selectedAgentId = id;
    this.cameraFollowId = id;
    return { cameraModeChanged };
  }

  /** The agent that owns `id`'s terminal: a sub-agent's parent, else itself. */
  terminalOwnerOf(id: number): number {
    return this.subagentMeta.get(id)?.parentAgentId ?? id;
  }

  removeAgent(id: number): void {
    const ch = this.characters.get(id);
    if (!ch) return;
    if (ch.matrixEffect === 'despawn') return; // already despawning
    // Give the seat up at once: a departing character holds none, so nothing
    // (a layout rebuild included) can mark it taken again during the effect.
    if (ch.seatId) {
      this.releaseSeat(ch.seatId);
      ch.seatId = null;
    }
    this.forgetSelection(id);
    // On a map that is not shown nothing advances the effect: gone at once.
    if (ch.mapId !== this.shownMapId) {
      this.characters.delete(id);
      return;
    }
    // Start despawn animation instead of immediate delete
    startMatrixEffect(ch, 'despawn');
    ch.bubbleType = null;
  }

  /** Stop selecting and following a character that is leaving. */
  private forgetSelection(id: number): void {
    if (this.selectedAgentId === id) this.selectedAgentId = null;
    if (this.cameraFollowId === id) this.cameraFollowId = null;
  }

  /** Find seat uid at a given tile position, or null */
  getSeatAtTile(col: number, row: number): string | null {
    for (const [uid, seat] of this.seats) {
      if (seat.seatCol === col && seat.seatRow === row) return uid;
    }
    return null;
  }

  /** Give an agent the server's look and seat (a reconnect's snapshot). The
   *  seat is taken only when it exists and no one else sits there. */
  syncAgent(agentId: number, palette?: number, repeat?: number, seatId?: string): void {
    const ch = this.characters.get(agentId);
    if (!ch) return;
    if (palette !== undefined) {
      ch.palette = palette;
      ch.repeat = repeat ?? 0;
    }
    if (seatId !== undefined && seatId !== ch.seatId) {
      const found = this.seatOf(seatId);
      if (found && !found.seat.assigned) this.reassignSeat(agentId, seatId);
    }
  }

  /** Give an agent a new look (its character moved in the list); its sub-agents wear it too. */
  setAgentLook(agentId: number, palette: number, repeat: number): void {
    for (const ch of this.characters.values()) {
      if (ch.id === agentId || (ch.isSubagent && ch.parentAgentId === agentId)) {
        ch.palette = palette;
        ch.repeat = repeat;
      }
    }
  }

  /** Reassign an agent from their current seat to a new seat (on any map). An
   *  agent standing on another map than the seat's gets the seat and stays
   *  where it is. */
  reassignSeat(agentId: number, seatId: string): void {
    const ch = this.characters.get(agentId);
    if (!ch) return;
    // Unassign old seat
    if (ch.seatId) this.releaseSeat(ch.seatId);
    // Assign new seat
    const found = this.seatOf(seatId);
    if (!found || found.seat.assigned) return;
    found.seat.assigned = true;
    ch.seatId = seatId;
    if (found.mapId !== ch.mapId) return;
    this.withMap(ch.mapId, () => this.walkToSeat(ch, found.seat));
  }

  /** Walk a character to `seat` on the active map, or sit it down when it is already there. */
  private walkToSeat(ch: Character, seat: Seat): void {
    // Pathfind to the seat (unblock own seat tile for this query)
    const path = this.withOwnSeatUnblocked(ch, () =>
      findPath(ch.tileCol, ch.tileRow, seat.seatCol, seat.seatRow, this.tileMap, this.blockedTiles),
    );
    if (path.length > 0) {
      ch.path = path;
      ch.moveProgress = 0;
      ch.state = CharacterState.WALK;
      ch.frame = 0;
      ch.frameTimer = 0;
    } else {
      // Already at seat or no path — sit down
      ch.state = CharacterState.TYPE;
      ch.dir = seat.facingDir;
      ch.frame = 0;
      ch.frameTimer = 0;
      if (!ch.isActive) {
        ch.seatTimer = INACTIVE_SEAT_TIMER_MIN_SEC + Math.random() * INACTIVE_SEAT_TIMER_RANGE_SEC;
      }
    }
  }

  /**
   * Move a just-linked teammate to the free seat closest to its lead, so teams
   * cluster. Only moves when that seat is strictly closer than the teammate's
   * current one — a teammate created as a plain external agent (seated by an
   * arbitrary findFreeSeat) and tagged as a teammate only after tag discovery
   * would otherwise keep its arbitrary seat, unlike an inline teammate seated
   * next to the lead at creation.
   */
  private reseatNextToLead(teammateId: number, leadId: number): void {
    const teammate = this.characters.get(teammateId);
    const lead = this.characters.get(leadId);
    if (!teammate || !lead) return;
    // On the map of the lead's seat: a seat of another map is never closer.
    const target = this.withMap(this.mapOfSeat(lead.seatId) ?? lead.mapId, () => {
      const anchorAt = anchorTile(lead, this.seats);
      if (!anchorAt) return null;
      const free = closestFreeSeat(this.seats, anchorAt.col, anchorAt.row);
      if (!free || free === teammate.seatId) return null;
      const targetSeat = this.seats.get(free)!;
      const targetDist =
        Math.abs(targetSeat.seatCol - anchorAt.col) + Math.abs(targetSeat.seatRow - anchorAt.row);
      const currentSeat = teammate.seatId ? this.seats.get(teammate.seatId) : undefined;
      const currentDist = currentSeat
        ? Math.abs(currentSeat.seatCol - anchorAt.col) +
          Math.abs(currentSeat.seatRow - anchorAt.row)
        : Infinity;
      return targetDist < currentDist ? free : null;
    });
    if (target) this.reassignSeat(teammateId, target);
  }

  /** Send an agent back to their currently assigned seat. No-op while it
   *  stands on another map than its seat's. */
  sendToSeat(agentId: number): void {
    const ch = this.characters.get(agentId);
    if (!ch) return;
    const found = this.seatOf(ch.seatId);
    if (!found || found.mapId !== ch.mapId) return;
    this.withMap(ch.mapId, () => this.walkToSeat(ch, found.seat));
  }

  /** Walk an agent to an arbitrary walkable tile of the map it stands on (right-click command) */
  walkToTile(agentId: number, col: number, row: number): boolean {
    const ch = this.characters.get(agentId);
    if (!ch || ch.isSubagent) return false;
    return this.withMap(ch.mapId, () => {
      if (!isWalkable(col, row, this.tileMap, this.blockedTiles)) {
        // Also allow walking to own seat tile (blocked for others but not self)
        const key = this.ownSeatKey(ch);
        if (!key || key !== `${col},${row}`) return false;
      }
      const path = this.withOwnSeatUnblocked(ch, () =>
        findPath(ch.tileCol, ch.tileRow, col, row, this.tileMap, this.blockedTiles),
      );
      if (path.length === 0) return false;
      ch.path = path;
      ch.moveProgress = 0;
      ch.state = CharacterState.WALK;
      ch.frame = 0;
      ch.frameTimer = 0;
      return true;
    });
  }

  /** Create a sub-agent character with the parent's palette. Returns the sub-agent ID. */
  addSubagent(parentAgentId: number, parentToolId: string): number {
    const key = `${parentAgentId}:${parentToolId}`;
    if (this.subagentIdMap.has(key)) return this.subagentIdMap.get(key)!;

    const id = this.nextSubagentId--;
    const parentCh = this.characters.get(parentAgentId);
    const palette = parentCh ? parentCh.palette : 0;
    const repeat = parentCh ? parentCh.repeat : 0;

    // Spawn on the free walkable tile closest to the parent's seat (or to the
    // parent, when it has none) — where the helper will stay. That is on the
    // map of the parent's seat, wherever the parent stands right now.
    const mapId = parentCh ? (this.mapOfSeat(parentCh.seatId) ?? parentCh.mapId) : this.shownMapId;
    const { spawn, facing } = this.withMap(mapId, () => {
      const home = anchorTile(parentCh, this.seats) ?? { col: 0, row: 0 };
      let tile = home;
      if (this.walkableTiles.length > 0) {
        tile =
          this.closestTile(this.takenTiles({ plus: home }), ringsAround(home)) ??
          this.walkableTiles[0];
      }
      return { spawn: tile, facing: this.helperFacing(parentCh) };
    });

    const ch = createCharacter(id, palette, null, null, repeat);
    ch.mapId = mapId;
    ch.x = spawn.col * TILE_SIZE + TILE_SIZE / 2;
    ch.y = spawn.row * TILE_SIZE + TILE_SIZE / 2;
    ch.tileCol = spawn.col;
    ch.tileRow = spawn.row;
    // Face the same direction as the parent agent
    ch.dir = facing ?? ch.dir;
    ch.isSubagent = true;
    ch.parentAgentId = parentAgentId;
    const spot = this.resyncSubagentSpots.get(key);
    if (spot) {
      // Re-created by a resync replay: it never left, so no spawn effect.
      this.resyncSubagentSpots.delete(key);
      Object.assign(ch, spot);
    } else if (mapId === this.shownMapId) {
      // Only where it is seen: nothing advances an effect on a map that is not shown.
      startMatrixEffect(ch, 'spawn');
    }
    this.characters.set(id, ch);

    this.subagentIdMap.set(key, id);
    this.subagentMeta.set(id, { parentAgentId, parentToolId });
    return id;
  }

  /** Remove a specific sub-agent character and free its seat */
  removeSubagent(parentAgentId: number, parentToolId: string): void {
    const key = `${parentAgentId}:${parentToolId}`;
    const id = this.subagentIdMap.get(key);
    if (id === undefined) return;

    const ch = this.characters.get(id);
    if (ch) {
      if (ch.matrixEffect === 'despawn') {
        // Already despawning — just clean up maps
        this.subagentIdMap.delete(key);
        this.subagentMeta.delete(id);
        return;
      }
      if (ch.seatId) this.releaseSeat(ch.seatId);
      if (ch.mapId !== this.shownMapId) {
        // Nothing advances the effect on a map that is not shown: gone at once.
        this.characters.delete(id);
      } else {
        // Start despawn animation — keep character in map for rendering
        startMatrixEffect(ch, 'despawn');
        ch.bubbleType = null;
      }
    }
    // Clean up tracking maps immediately so keys don't collide
    this.subagentIdMap.delete(key);
    this.subagentMeta.delete(id);
    this.forgetSelection(id);
  }

  /**
   * Drop every sub-agent at once, without despawn effects, ahead of a resync
   * snapshot. The snapshot replays the spawns that are still live, and each
   * comes back on the spot it left (see addSubagent); the rest were missed
   * clears and don't return.
   */
  detachSubagentsForResync(): void {
    this.resyncSubagentSpots.clear();
    for (const [key, id] of this.subagentIdMap) {
      const ch = this.characters.get(id);
      if (ch && ch.matrixEffect !== 'despawn') {
        const { x, y, tileCol, tileRow, dir } = ch;
        this.resyncSubagentSpots.set(key, { x, y, tileCol, tileRow, dir });
      }
      if (ch?.seatId) this.releaseSeat(ch.seatId);
      this.characters.delete(id);
      this.forgetSelection(id);
    }
    this.subagentIdMap.clear();
    this.subagentMeta.clear();
  }

  /** Remove all sub-agents belonging to a parent agent */
  removeAllSubagents(parentAgentId: number): void {
    const toRemove: string[] = [];
    for (const [key, id] of this.subagentIdMap) {
      const meta = this.subagentMeta.get(id);
      if (meta && meta.parentAgentId === parentAgentId) {
        const ch = this.characters.get(id);
        if (ch) {
          if (ch.matrixEffect === 'despawn') {
            // Already despawning — just clean up maps
            this.subagentMeta.delete(id);
            toRemove.push(key);
            continue;
          }
          if (ch.seatId) this.releaseSeat(ch.seatId);
          if (ch.mapId !== this.shownMapId) {
            // Nothing advances the effect on a map that is not shown: gone at once.
            this.characters.delete(id);
          } else {
            // Start despawn animation
            startMatrixEffect(ch, 'despawn');
            ch.bubbleType = null;
          }
        }
        this.subagentMeta.delete(id);
        this.forgetSelection(id);
        toRemove.push(key);
      }
    }
    for (const key of toRemove) {
      this.subagentIdMap.delete(key);
    }
  }

  /** Look up the sub-agent character ID for a given parent+toolId, or null */
  getSubagentId(parentAgentId: number, parentToolId: string): number | null {
    return this.subagentIdMap.get(`${parentAgentId}:${parentToolId}`) ?? null;
  }

  setAgentActive(id: number, active: boolean): void {
    const ch = this.characters.get(id);
    if (ch) {
      const turnEnded = !active && ch.isActive;
      ch.isActive = active;
      // Only a turn that just ended stands the agent up: one already at rest
      // (restored, or told again on a reconnect) keeps resting.
      if (turnEnded) {
        // Sentinel -1: signals turn just ended, skip next seat rest timer.
        // Prevents the WALK handler from setting a 2-4 min rest on arrival.
        ch.seatTimer = -1;
        ch.path = [];
        ch.moveProgress = 0;
      }
      if (active) this.returnHome(ch);
      this.rebuildFurnitureInstances();
    }
  }

  /**
   * Set whether an agent's session has a live monitor (`agentMonitoring`).
   * A monitoring agent with a seat goes to it and stays seated between turns;
   * when its last monitor ends between turns it leaves the seat at once, as it
   * does when a turn ends.
   *
   * @param scheduled Whether every live monitor is a job that runs on a schedule;
   *   it only changes the agent's label ("Scheduled" instead of "Monitoring").
   */
  setAgentMonitoring(id: number, monitoring: boolean, scheduled = false): void {
    const ch = this.characters.get(id);
    if (!ch) return;
    ch.monitoringScheduled = monitoring && scheduled;
    if (ch.monitoring === monitoring) return;
    ch.monitoring = monitoring;
    if (monitoring) this.returnHome(ch);
    // Sentinel -1, as at a turn's end: no seat rest before it leaves.
    else if (!ch.isActive) ch.seatTimer = -1;
  }

  /** Start an agent at rest: not working, and seated for a usual rest when it has a chair
   *  (then it gets up and wanders); without one it stands at once. */
  restAgent(id: number): void {
    const ch = this.characters.get(id);
    if (!ch) return;
    ch.isActive = false;
    if (ch.seatId && ch.state === CharacterState.TYPE) restInChair(ch);
    else ch.seatTimer = 0;
    this.rebuildFurnitureInstances();
  }

  /**
   * The PCs whose seat has an agent working at it: active, sitting in that
   * seat and typing. Walking to the seat, resting there between turns, or
   * standing beside it does not count.
   */
  private litWorkstations(): Set<string> {
    const lit = new Set<string>();
    for (const ch of this.characters.values()) {
      if (ch.mapId !== this.activeMapId) continue;
      if (!ch.isActive || !ch.seatId || ch.state !== CharacterState.TYPE || ch.matrixEffect) {
        continue;
      }
      const seat = this.seats.get(ch.seatId);
      if (!seat || ch.tileCol !== seat.seatCol || ch.tileRow !== seat.seatRow) continue;
      const pc = this.seatWorkstations.get(ch.seatId);
      if (pc) lit.add(pc);
    }
    return lit;
  }

  /** Rebuild furniture instances with auto-state applied (a working agent's PC turns ON) */
  private rebuildFurnitureInstances(lit = this.litWorkstations()): void {
    this.litPcs = lit;
    if (lit.size === 0) {
      this.furniture = layoutToFurnitureInstances(this.layout.furniture);
      return;
    }

    // Build modified furniture list with auto-state and animation applied
    const animFrame = Math.floor(this.furnitureAnimTimer / FURNITURE_ANIM_INTERVAL_SEC);
    const modifiedFurniture: PlacedFurniture[] = this.layout.furniture.map((item) => {
      if (!lit.has(item.uid)) return item;
      let onType = getOnStateType(item.type);
      if (onType === item.type) return item;
      // Check if the on-state type has animation frames
      const frames = getAnimationFrames(onType);
      if (frames && frames.length > 1) onType = frames[animFrame % frames.length];
      return { ...item, type: onType };
    });

    this.furniture = layoutToFurnitureInstances(modifiedFurniture);
  }

  setAgentTool(id: number, tool: string | null): void {
    const ch = this.characters.get(id);
    if (ch) {
      ch.currentTool = tool;
    }
  }

  showPermissionBubble(id: number): void {
    const ch = this.characters.get(id);
    if (ch) {
      ch.bubbleType = 'permission';
      ch.bubbleTimer = 0;
    }
  }

  clearPermissionBubble(id: number): void {
    const ch = this.characters.get(id);
    if (ch && ch.bubbleType === 'permission') {
      ch.bubbleType = null;
      ch.bubbleTimer = 0;
    }
  }

  showWaitingBubble(id: number, awaitingInput = false): void {
    const ch = this.characters.get(id);
    if (ch) {
      ch.bubbleType = 'waiting';
      ch.waitingAwaitingInput = awaitingInput;
      ch.bubbleTimer = WAITING_BUBBLE_DURATION_SEC;
    }
  }

  /** Dismiss bubble on click — permission: instant, waiting: quick fade */
  dismissBubble(id: number): void {
    const ch = this.characters.get(id);
    if (!ch || !ch.bubbleType) return;
    if (ch.bubbleType === 'permission') {
      ch.bubbleType = null;
      ch.bubbleTimer = 0;
    } else if (ch.bubbleType === 'waiting') {
      // Trigger immediate fade (0.3s remaining)
      ch.bubbleTimer = Math.min(ch.bubbleTimer, DISMISS_BUBBLE_FAST_FADE_SEC);
    }
  }

  // ── Pets ──────────────────────────────────────────────────────

  /**
   * Add a pet to the live runtime. Spawns at a uniformly-random walkable tile.
   * Mirror in `this.layout.pets` so debounced saveLayout serialises the roster.
   * Bounds-checks petType against the loaded sprite count to defend against stale layouts.
   */
  addPet(placedPet: PlacedPet): void {
    // Defensive guards (upstream 5e6c0a0)
    if (
      typeof placedPet.id !== 'string' ||
      placedPet.id.length === 0 ||
      placedPet.id.length > MAX_PET_ID_LENGTH
    ) {
      return;
    }
    if (
      !Number.isInteger(placedPet.petType) ||
      placedPet.petType < 0 ||
      placedPet.petType >= getPetCount()
    ) {
      return;
    }
    if (this.pets.some((p) => p.id === placedPet.id)) return; // de-dupe
    if (this.walkableTiles.length === 0) return; // no spawn space — silently drop

    const spawn = this.walkableTiles[Math.floor(Math.random() * this.walkableTiles.length)];
    const pet = createPet(placedPet.id, placedPet.petType, spawn.col, spawn.row);
    pet.name = getPetName(placedPet.petType);
    this.pets.push(pet);
    this.syncLayoutPets();
  }

  /** Remove a pet by id. Idempotent. */
  removePet(id: string): void {
    const before = this.pets.length;
    this.pets = this.pets.filter((p) => p.id !== id);
    if (this.pets.length !== before) {
      this.syncLayoutPets();
    }
  }

  /** Shallow snapshot for external consumers (renderer, hooks). */
  getPets(): Pet[] {
    return this.pets.slice();
  }

  /** Unique petType values currently placed. Used by the Pets toolbar to mark active rows. */
  getActivePetTypes(): number[] {
    const seen = new Set<number>();
    for (const p of this.pets) seen.add(p.petType);
    return Array.from(seen);
  }

  /**
   * Hit-test pets at a pixel world position. Sorts back-to-front (largest y wins on tie)
   * so the visually-frontmost pet receives the click.
   * Returns the pet id or null.
   */
  getPetAt(worldX: number, worldY: number): string | null {
    const ordered = this.pets.slice().sort((a, b) => b.y - a.y);
    for (const pet of ordered) {
      const left = pet.x - PET_HIT_HALF_WIDTH;
      const right = pet.x + PET_HIT_HALF_WIDTH;
      const top = pet.y - PET_HIT_HEIGHT;
      const bottom = pet.y;
      if (worldX >= left && worldX <= right && worldY >= top && worldY <= bottom) {
        return pet.id;
      }
    }
    return null;
  }

  /** Show the heart bubble on a pet for WAITING_BUBBLE_DURATION_SEC. */
  showPetBubble(petId: string): void {
    const pet = this.pets.find((p) => p.id === petId);
    if (!pet) return;
    pet.bubbleType = 'heart';
    pet.bubbleTimer = WAITING_BUBBLE_DURATION_SEC;
  }

  /** Dismiss the heart bubble on click; collapses timer to a fast fade. */
  dismissPetBubble(petId: string): void {
    const pet = this.pets.find((p) => p.id === petId);
    if (!pet || !pet.bubbleType) return;
    pet.bubbleTimer = Math.min(pet.bubbleTimer, DISMISS_BUBBLE_FAST_FADE_SEC);
  }

  /**
   * Reconcile `this.pets` to match the layout's placed-pet roster.
   * - Pets in layout but not in runtime → spawn via addPet().
   * - Pets in runtime but not in layout → remove.
   * - Pets in both → keep existing runtime state (position, FSM).
   *
   * Called from constructor and rebuildActive. Always runs AFTER walkableTiles
   * is populated.
   */
  private rebuildPetsFromLayout(layout: OfficeLayout): void {
    const placed = layout.pets ?? [];
    const placedIds = new Set(placed.map((p) => p.id));

    // 1. Remove pets no longer in layout
    this.pets = this.pets.filter((p) => placedIds.has(p.id));

    // 2. Add pets that exist in layout but not in runtime
    const existingIds = new Set(this.pets.map((p) => p.id));
    for (const p of placed) {
      if (existingIds.has(p.id)) continue;
      this.addPet(p); // pushes onto this.pets, calls syncLayoutPets()
    }
    // syncLayoutPets() inside addPet keeps this.layout.pets coherent; one final
    // sync handles the removal-only branch where addPet was never called.
    this.syncLayoutPets();
  }

  /**
   * Re-export the current pet roster into `this.layout.pets`. Called only from
   * mutating methods (addPet / removePet / rebuildPetsFromLayout) — NEVER from
   * getLayout(), which runs on every render frame.
   */
  private syncLayoutPets(): void {
    this.layout.pets = this.pets.map((p) => ({ id: p.id, petType: p.petType }));
  }

  setTeamInfo(
    id: number,
    teamName?: string,
    agentName?: string,
    isTeamLead?: boolean,
    leadAgentId?: number,
    teamUsesTmux?: boolean,
  ): void {
    const ch = this.characters.get(id);
    if (!ch) return;
    const wasUnlinked = ch.leadAgentId === undefined;
    ch.teamName = teamName;
    ch.agentName = agentName;
    ch.isTeamLead = isTeamLead;
    ch.leadAgentId = leadAgentId;
    if (teamUsesTmux !== undefined) {
      ch.teamUsesTmux = teamUsesTmux;
    }
    // A teammate is not a headless agent: clicking it focuses its lead's terminal.
    // Adopted sessions are marked headless at creation and only later discovered
    // to be teammates, so drop the mark once the link lands.
    if (leadAgentId !== undefined) {
      ch.isHeadless = false;
    }
    // A teammate discovered only after its plain external session was adopted is
    // linked here, not at creation, so it never went through the seat-next-to-lead
    // path addAgent runs for inline teammates. Cluster it now, once, on first link.
    if (wasUnlinked && leadAgentId !== undefined && !isTeamLead) {
      this.reseatNextToLead(id, leadAgentId);
    }
  }

  /** Mark an agent as headless (adopted, no terminal to focus). */
  setHeadless(id: number, headless: boolean): void {
    const ch = this.characters.get(id);
    if (!ch) return;
    ch.isHeadless = headless;
  }

  setAgentContext(id: number, contextTokens: number, maxContextTokens: number): void {
    const ch = this.characters.get(id);
    if (!ch || contextUsedShare(contextTokens, maxContextTokens) === null) return;
    ch.contextTokens = contextTokens;
    ch.maxContextTokens = maxContextTokens;
    ch.contextReported = true;
  }

  /** An agent's session title as an agentTitle message reports it; undefined
   *  drops the one it showed (a cleared session has none). */
  setAgentTitle(id: number, title: string | undefined): void {
    const ch = this.characters.get(id);
    if (ch) ch.sessionTitle = title;
  }

  update(dt: number): void {
    // Furniture animation cycling
    const prevFrame = Math.floor(this.furnitureAnimTimer / FURNITURE_ANIM_INTERVAL_SEC);
    this.furnitureAnimTimer += dt;
    const newFrame = Math.floor(this.furnitureAnimTimer / FURNITURE_ANIM_INTERVAL_SEC);
    if (newFrame !== prevFrame) {
      this.rebuildFurnitureInstances();
    }

    // The greeter materializes and dematerializes like anyone else, but runs
    // no FSM — it stands where it spawned for as long as the ask is up.
    if (this.greeter) tickBlink(this.greeter, dt, false);
    if (this.greeter && advanceMatrixEffect(this.greeter, dt) === 'despawned') {
      this.greeter = null;
    }

    // The Player runs its own update, never the agents' FSM: steered by the
    // held key in the camera's player mode, standing (after the step in
    // progress) while the keys steer an agent instead.
    this.resolveSteeredAgent();
    // The map a portal trip of this frame brings on screen, shown once the
    // frame's updates are done (they run against the map shown now).
    let showNext: string | null = null;
    if (this.player) this.player.keysFocus = this.cameraMode === 'player';
    if (this.player && this.player.mapId === this.shownMapId) {
      tickBlink(this.player, dt, false);
      const dir = this.keysSteerAgents() ? null : this.heldDir;
      const player = this.player;
      const arrivedOn = this.steerThroughPortals(player, () =>
        updatePlayer(player, dt, dir, this.tileMap, this.blockedTiles),
      );
      // The office shows the map of whoever the camera is on.
      if (arrivedOn && this.cameraMode === 'player') showNext = arrivedOn;
    }

    // Only the shown map runs: characters and pets of the others stand still.
    const toDelete: number[] = [];
    for (const ch of this.characters.values()) {
      if (ch.mapId !== this.shownMapId) continue;
      tickBlink(ch, dt, ch.state === CharacterState.TYPE);
      const effect = advanceMatrixEffect(ch, dt);
      if (effect !== 'none') {
        if (effect === 'despawned') toDelete.push(ch.id);
        continue; // skip normal FSM while the effect is (or just was) active
      }

      if (ch.id === this.steeredAgentId) {
        // Taken over by the keys: its own seat stays walkable for it.
        const arrivedOn = this.steerThroughPortals(ch, () =>
          this.withOwnSeatUnblocked(ch, () =>
            updatePlayer(ch, dt, this.heldDir, this.tileMap, this.blockedTiles),
          ),
        );
        if (arrivedOn) showNext = arrivedOn;
      } else if (ch.isSubagent) {
        const lead = ch.parentAgentId !== null ? this.characters.get(ch.parentAgentId) : undefined;
        // Helpers gather around the lead's seat, not the lead: an idle lead
        // wanders, and its helpers should not trail it around the office.
        const home = anchorTile(lead, this.seats) ?? null;
        updateHelper(
          ch,
          dt,
          home,
          this.helperFacing(lead),
          () => (home ? this.helperSpot(ch, home) : null),
          this.tileMap,
          this.blockedTiles,
        );
      } else {
        // Temporarily unblock own seat so character can pathfind to it
        this.withOwnSeatUnblocked(ch, () =>
          updateCharacter(
            ch,
            dt,
            this.walkableTiles,
            this.seats,
            this.tileMap,
            this.blockedTiles,
            this.waitingTilesFor(ch),
          ),
        );
      }

      // Tick bubble timer for waiting bubbles
      if (ch.bubbleType === 'waiting') {
        ch.bubbleTimer -= dt;
        if (ch.bubbleTimer <= 0) {
          ch.bubbleType = null;
          ch.bubbleTimer = 0;
        }
      }
    }
    // Remove characters that finished despawn
    for (const id of toDelete) {
      this.characters.delete(id);
    }
    if (showNext) this.setShownMap(showNext);

    // A PC turns on when its agent sits down to work, not when the turn starts.
    const lit = this.litWorkstations();
    if (!sameSet(lit, this.litPcs)) this.rebuildFurnitureInstances(lit);

    // ── Pet FSM ────────────────────────────────────────────────
    const around = this.pets.length > 0 ? this.charactersHere() : this.characters;
    for (const pet of this.pets) {
      updatePet(pet, dt, this.walkableTiles, around, this.tileMap, this.blockedTiles);

      // Tick heart bubble timer (mirrors character waiting-bubble pattern)
      if (pet.bubbleType) {
        pet.bubbleTimer -= dt;
        if (pet.bubbleTimer <= 0) {
          pet.bubbleType = null;
          pet.bubbleTimer = 0;
        }
      }
    }
  }

  /** The `saveAgentSeats` payload: palette, hue and seat for every agent worth
   *  restoring. Sub-agents are excluded because they are derived state the
   *  runtime re-materializes, and the greeter never reaches here at all —
   *  it is not in `characters`. */
  getPersistableSeats(): Record<
    number,
    { palette: number; repeat: number; seatId: string | null }
  > {
    const seats: Record<number, { palette: number; repeat: number; seatId: string | null }> = {};
    for (const ch of this.characters.values()) {
      if (ch.isSubagent) continue;
      seats[ch.id] = { palette: ch.palette, repeat: ch.repeat, seatId: ch.seatId };
    }
    return seats;
  }

  /** Everything the renderer draws: the shown map's agents plus, while the
   *  first-run ask is up, the consent greeter, plus the Player (each only while it is on that map). This is the ONE place the
   *  greeter and the Player join the agents — every other consumer reads
   *  `characters` and gets agents only. */
  getCharacters(): Character[] {
    const here = (ch: Character): boolean => ch.mapId === this.shownMapId;
    const chars = Array.from(this.characters.values()).filter(here);
    if (this.greeter && here(this.greeter)) chars.push(this.greeter);
    if (this.player && here(this.player)) chars.push(this.player);
    return chars;
  }

  /** The agents on the shown map, by id (the pets' neighbours; the selection the canvas outlines). */
  charactersHere(): Map<number, Character> {
    if (this.maps.size === 1) return this.characters;
    const here = new Map<number, Character>();
    for (const [id, ch] of this.characters) if (ch.mapId === this.shownMapId) here.set(id, ch);
    return here;
  }

  /** Get the shown map's character at pixel position (for hit testing). Returns id or null.
   *  Agents only: clicks pass straight through the consent greeter, which is
   *  a prop, not something to select or follow. */
  getCharacterAt(worldX: number, worldY: number): number | null {
    const chars = Array.from(this.characters.values())
      .filter((ch) => ch.mapId === this.shownMapId)
      .sort((a, b) => b.y - a.y);
    for (const ch of chars) {
      // Skip characters that are despawning
      if (ch.matrixEffect === 'despawn') continue;
      // Character sprite is 16x24, anchored bottom-center
      // Apply sitting offset to match visual position
      const sittingOffset = ch.state === CharacterState.TYPE ? CHARACTER_SITTING_OFFSET_PX : 0;
      const anchorY = ch.y + sittingOffset;
      const left = ch.x - CHARACTER_HIT_HALF_WIDTH;
      const right = ch.x + CHARACTER_HIT_HALF_WIDTH;
      const top = anchorY - CHARACTER_HIT_HEIGHT;
      const bottom = anchorY;
      if (worldX >= left && worldX <= right && worldY >= top && worldY <= bottom) {
        return ch.id;
      }
    }
    return null;
  }
}
