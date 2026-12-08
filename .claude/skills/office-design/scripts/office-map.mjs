#!/usr/bin/env node
// office-map.mjs — read, check and edit a Pixel Agents office from the command line.
//
// The office is two files under ~/.pixel-agents/: layout.json (the main map, id "main")
// and maps.json (the maps beside it). This file is both a CLI (maps, show, catalog,
// validate, backup) and a module of edit helpers (import it from a one-off script).
// It has no dependencies and never talks to the server: it only reads and writes the files.
//
// Usage: node office-map.mjs <command> [args] [--home <dir>]
//   --home <dir>  the directory that holds .pixel-agents/ (default: the OS home directory)

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Tile values of OfficeLayout.tiles (webview-ui/src/office/types.ts TileType). */
export const WALL = 0;
export const VOID = 255;
/** Floor patterns are 1 to 9 (assets/floors/floor_0.png to floor_8.png). */
export const isFloor = (tile) => tile >= 1 && tile <= 9;
/** The main map's id; every other map has its own id in maps.json. */
export const MAIN_MAP_ID = 'main';
/** Maps an office may hold, the main one included (core/src/constants.ts MAX_MAPS). */
export const MAX_MAPS = 8;
/** Grid limits (webview-ui/src/constants.ts MAX_COLS / MAX_ROWS). */
export const MAX_SIZE = 64;

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
/** The repo's bundled assets, four levels up from .claude/skills/office-design/scripts/. */
const BUNDLED_ASSETS = path.resolve(SCRIPT_DIR, '../../../../webview-ui/public');

const rand = () => Math.random().toString(36).slice(2, 10);

/** The .pixel-agents directory under homeDir. */
export function officeDir(homeDir = os.homedir()) {
  return path.join(homeDir, '.pixel-agents');
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

/** Write JSON the way the server does: a tmp file beside the target, then a rename. */
function writeJsonAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file + '.tmp', JSON.stringify(value, null, 2));
  fs.renameSync(file + '.tmp', file);
}

/** The repo's bundled default layout with the highest revision (default-layout-<N>.json). */
function bundledDefaultLayout() {
  const assetsDir = path.join(BUNDLED_ASSETS, 'assets');
  const revisions = fs
    .readdirSync(assetsDir)
    .map((f) => /^default-layout-(\d+)\.json$/.exec(f))
    .filter(Boolean)
    .sort((a, b) => Number(b[1]) - Number(a[1]));
  if (revisions.length === 0) throw new Error('No default-layout-<N>.json under ' + assetsDir);
  return readJson(path.join(assetsDir, revisions[0][0]));
}

/**
 * Read the office: { main, mainName, maps: [{ id, name, layout }] }.
 * An office that was never saved has no layout.json (the standalone server serves the
 * bundled default without writing it): the bundled default layout is read instead, and,
 * as the server does on a first run, the bundled default maps when maps.json is absent too.
 */
export function readOffice(homeDir = os.homedir()) {
  const dir = officeDir(homeDir);
  const layoutFile = path.join(dir, 'layout.json');
  const mapsFile = path.join(dir, 'maps.json');
  const firstRun = !fs.existsSync(layoutFile);
  const main = firstRun ? bundledDefaultLayout() : readJson(layoutFile);
  const bundledMaps = path.join(BUNDLED_ASSETS, 'assets', 'default-maps.json');
  const saved = fs.existsSync(mapsFile)
    ? readJson(mapsFile)
    : firstRun && fs.existsSync(bundledMaps)
      ? readJson(bundledMaps)
      : { version: 1, maps: [] };
  return { main, mainName: saved.mainName, maps: saved.maps };
}

/**
 * Save the office back to both files. Refuses to write an office that does not validate.
 * Call backupOffice first: nothing here keeps the previous files.
 */
export function writeOffice(office, homeDir = os.homedir()) {
  const problems = validateOffice(office, loadCatalog(homeDir)).filter((p) => p.level === 'error');
  if (problems.length > 0) {
    throw new Error(
      'Not saved, the office does not validate:\n' + problems.map((p) => '  ' + p.text).join('\n'),
    );
  }
  const dir = officeDir(homeDir);
  writeJsonAtomic(path.join(dir, 'layout.json'), office.main);
  writeJsonAtomic(path.join(dir, 'maps.json'), {
    version: 1,
    ...(office.mainName !== undefined && { mainName: office.mainName }),
    maps: office.maps,
  });
}

/** Copy layout.json and maps.json to <name>.backup-<timestamp>.json; returns the paths written. */
export function backupOffice(homeDir = os.homedir()) {
  const dir = officeDir(homeDir);
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '');
  const written = [];
  for (const name of ['layout', 'maps']) {
    const source = path.join(dir, name + '.json');
    if (!fs.existsSync(source)) continue;
    const target = path.join(dir, name + '.backup-' + stamp + '.json');
    fs.copyFileSync(source, target);
    written.push(target);
  }
  return written;
}

/** The layout of a map by id ("main" or a maps.json id); throws on an unknown id. */
export function layoutOf(office, mapId = MAIN_MAP_ID) {
  if (mapId === MAIN_MAP_ID) return office.main;
  const map = office.maps.find((m) => m.id === mapId || m.name === mapId);
  if (!map)
    throw new Error(
      'No map "' +
        mapId +
        '". Maps: main, ' +
        office.maps.map((m) => m.id + ' (' + m.name + ')').join(', '),
    );
  return map.layout;
}

// ── Furniture catalog ────────────────────────────────────────────────────────

function flattenManifest(node, inherited, out) {
  if (node.type === 'asset') {
    const entry = {
      ...inherited,
      id: node.id,
      footprintW: node.footprintW,
      footprintH: node.footprintH,
    };
    out.push(entry);
    // A mirrored side sprite is also placed facing left, under the type "<id>:left".
    if (node.mirrorSide) out.push({ ...entry, id: node.id + ':left' });
    return;
  }
  for (const member of node.members ?? []) flattenManifest(member, inherited, out);
}

/**
 * Every furniture type a layout may place: the repo's bundled furniture plus the external
 * asset directories listed in config.json. Map of type id to
 * { id, name, category, footprintW, footprintH, canPlaceOnWalls, canPlaceOnSurfaces, backgroundTiles }.
 */
export function loadCatalog(homeDir = os.homedir()) {
  const roots = [BUNDLED_ASSETS];
  const configFile = path.join(officeDir(homeDir), 'config.json');
  if (fs.existsSync(configFile))
    roots.push(...(readJson(configFile).externalAssetDirectories ?? []));
  const catalog = new Map();
  for (const root of roots) {
    const furnitureDir = path.join(root, 'assets', 'furniture');
    if (!fs.existsSync(furnitureDir)) continue;
    for (const folder of fs.readdirSync(furnitureDir)) {
      const manifestFile = path.join(furnitureDir, folder, 'manifest.json');
      if (!fs.existsSync(manifestFile)) continue;
      const manifest = readJson(manifestFile);
      const inherited = {
        name: manifest.name,
        category: manifest.category,
        canPlaceOnWalls: !!manifest.canPlaceOnWalls,
        canPlaceOnSurfaces: !!manifest.canPlaceOnSurfaces,
        backgroundTiles: manifest.backgroundTiles ?? 0,
      };
      const entries = [];
      flattenManifest(manifest, inherited, entries);
      for (const entry of entries) catalog.set(entry.id, entry);
    }
  }
  return catalog;
}

// ── Edit helpers ─────────────────────────────────────────────────────────────

/** A new empty layout: every tile VOID. Paint floors and walls with fillRect. */
export function newLayout(cols, rows) {
  const count = cols * rows;
  return {
    version: 1,
    cols,
    rows,
    tiles: new Array(count).fill(VOID),
    tileColors: new Array(count).fill(null),
    furniture: [],
    pets: [],
    portals: [],
    areas: [],
    areaTiles: new Array(count).fill(null),
  };
}

/** Add a map beside the main one and return it ({ id, name, layout }). */
export function addMap(office, name, cols, rows) {
  if (office.maps.length >= MAX_MAPS - 1)
    throw new Error('An office holds at most ' + MAX_MAPS + ' maps.');
  const map = { id: 'map-' + rand() + rand(), name, layout: newLayout(cols, rows) };
  office.maps.push(map);
  return map;
}

function ensureParallel(layout, key) {
  const count = layout.cols * layout.rows;
  if (!Array.isArray(layout[key]) || layout[key].length !== count)
    layout[key] = new Array(count).fill(null);
  return layout[key];
}

/**
 * Paint the tiles of a rectangle (corners included). tile is WALL, VOID or a floor
 * pattern 1 to 9; color is { h, s, b, c } (hue 0-360, the rest -100 to 100) or null.
 * Copy colours from tiles the office already has to stay in its palette.
 */
export function fillRect(layout, col0, row0, col1, row1, tile, color = null) {
  const colors = ensureParallel(layout, 'tileColors');
  for (let row = row0; row <= row1; row++) {
    for (let col = col0; col <= col1; col++) {
      if (col < 0 || row < 0 || col >= layout.cols || row >= layout.rows)
        throw new Error(
          'Tile ' +
            col +
            ',' +
            row +
            ' is outside the ' +
            layout.cols +
            'x' +
            layout.rows +
            ' grid.',
        );
      const i = row * layout.cols + col;
      layout.tiles[i] = tile;
      colors[i] = tile === VOID ? null : color;
    }
  }
}

/** A room in one call: a wall outline with floor inside. Cut doors afterwards with fillRect. */
export function addRoom(layout, col0, row0, col1, row1, floorTile, floorColor, wallColor = null) {
  fillRect(layout, col0, row0, col1, row1, WALL, wallColor);
  fillRect(layout, col0 + 1, row0 + 1, col1 - 1, row1 - 1, floorTile, floorColor);
}

/**
 * Name the floor tiles of a rectangle as an Area (defined on first use). Walls and VOID
 * are skipped; label null clears. A Directory is mapped to an Area in the app
 * (the Directory's settings), by this label.
 */
export function setArea(layout, col0, row0, col1, row1, label, color = '#7fd6c2') {
  const areaTiles = ensureParallel(layout, 'areaTiles');
  layout.areas ??= [];
  if (label !== null && !layout.areas.some((a) => a.label === label))
    layout.areas.push({ label, color });
  for (let row = row0; row <= row1; row++) {
    for (let col = col0; col <= col1; col++) {
      const i = row * layout.cols + col;
      if (isFloor(layout.tiles[i])) areaTiles[i] = label;
    }
  }
}

/**
 * Place a piece of furniture; col,row is the top-left tile of its footprint.
 * Returns the placed item. Placement rules are checked by validate, not here.
 */
export function addFurniture(layout, type, col, row, color) {
  const item = {
    uid: 'f-' + Date.now() + '-' + rand().slice(0, 4),
    type,
    col,
    row,
    ...(color && { color }),
  };
  layout.furniture.push(item);
  return item;
}

/** Remove every piece of furniture whose top-left tile is col,row; returns how many. */
export function removeFurnitureAt(layout, col, row) {
  const before = layout.furniture.length;
  layout.furniture = layout.furniture.filter((f) => !(f.col === col && f.row === row));
  return before - layout.furniture.length;
}

/**
 * Link two floor tiles of two different maps as a pair of portals: each end is created
 * when missing and pointed at the other. a and b are { mapId, col, row }.
 */
export function linkPortals(office, a, b) {
  if (a.mapId === b.mapId) throw new Error('A portal links two different maps.');
  const ends = [a, b].map((end) => {
    const layout = layoutOf(office, end.mapId);
    layout.portals ??= [];
    let portal = layout.portals.find((p) => p.col === end.col && p.row === end.row);
    if (!portal) {
      portal = { id: 'portal-' + rand() + rand(), col: end.col, row: end.row };
      layout.portals.push(portal);
    }
    return { mapId: end.mapId, portal };
  });
  ends[0].portal.to = { mapId: ends[1].mapId, portalId: ends[1].portal.id };
  ends[1].portal.to = { mapId: ends[0].mapId, portalId: ends[0].portal.id };
}

// ── Validation ───────────────────────────────────────────────────────────────

function validateLayout(mapId, layout, office, catalog, problems) {
  const error = (text) => problems.push({ level: 'error', text: mapId + ': ' + text });
  const warn = (text) => problems.push({ level: 'warning', text: mapId + ': ' + text });
  const { cols, rows } = layout;
  if (layout.version !== 1) error('version must be 1');
  if (
    !Number.isInteger(cols) ||
    !Number.isInteger(rows) ||
    cols < 1 ||
    rows < 1 ||
    cols > MAX_SIZE ||
    rows > MAX_SIZE
  ) {
    return error('cols and rows must be whole numbers from 1 to ' + MAX_SIZE);
  }
  const count = cols * rows;
  if (!Array.isArray(layout.tiles) || layout.tiles.length !== count)
    return error(
      'tiles must hold cols*rows = ' + count + ' values, it holds ' + layout.tiles?.length,
    );
  layout.tiles.forEach((tile, i) => {
    if (tile !== WALL && tile !== VOID && !isFloor(tile))
      error('tile ' + (i % cols) + ',' + Math.floor(i / cols) + ' has the unknown value ' + tile);
  });
  for (const key of ['tileColors', 'areaTiles', 'carpetTiles']) {
    if (layout[key] !== undefined && (!Array.isArray(layout[key]) || layout[key].length !== count))
      error(key + ' must hold cols*rows = ' + count + ' values, it holds ' + layout[key]?.length);
  }
  if (!Array.isArray(layout.furniture)) return error('furniture must be an array');

  const labels = new Set((layout.areas ?? []).map((a) => a.label));
  if (labels.size !== (layout.areas ?? []).length) error('two areas share a label');
  for (const label of new Set((layout.areaTiles ?? []).filter((l) => l !== null))) {
    if (!labels.has(label))
      error('areaTiles names the area "' + label + '" that areas does not define');
  }

  const tileAt = (col, row) => layout.tiles[row * cols + col];
  const uids = new Set();
  const deskTiles = new Set();
  const placed = [];
  for (const item of layout.furniture) {
    if (uids.has(item.uid)) error('two furniture items share the uid ' + item.uid);
    uids.add(item.uid);
    const entry = catalog.get(item.type);
    if (!entry) {
      error('furniture ' + item.uid + ' has the unknown type ' + item.type + ' (see: catalog)');
      continue;
    }
    placed.push({ item, entry });
    if (entry.category === 'desks') {
      for (let dr = 0; dr < entry.footprintH; dr++)
        for (let dc = 0; dc < entry.footprintW; dc++)
          deskTiles.add(item.col + dc + ',' + (item.row + dr));
    }
  }
  // Mirrors canPlaceFurniture (webview-ui/src/office/editor/editorActions.ts): bounds, the
  // tiles under the rows that are not background rows, then overlap.
  const taken = new Map();
  for (const { item, entry } of placed) {
    const where = item.type + ' at ' + item.col + ',' + item.row;
    const bottom = item.row + entry.footprintH - 1;
    const outside = entry.canPlaceOnWalls
      ? item.col < 0 || item.col + entry.footprintW > cols || bottom < 0 || bottom >= rows
      : item.col < 0 ||
        item.row < 0 ||
        item.col + entry.footprintW > cols ||
        item.row + entry.footprintH > rows;
    if (outside) {
      error(where + ' reaches outside the grid');
      continue;
    }
    for (let dr = entry.backgroundTiles; dr < entry.footprintH; dr++) {
      const row = item.row + dr;
      if (row < 0) continue;
      const wallRowOnly = entry.canPlaceOnWalls && dr < entry.footprintH - 1;
      for (let dc = 0; dc < entry.footprintW; dc++) {
        const col = item.col + dc;
        const tile = tileAt(col, row);
        if (!wallRowOnly) {
          if (entry.canPlaceOnWalls && tile !== WALL)
            error(where + ' hangs on walls, but ' + col + ',' + row + ' is not a wall');
          if (!entry.canPlaceOnWalls && !isFloor(tile))
            error(where + ' stands on ' + col + ',' + row + ', which is not floor');
        }
        if (entry.canPlaceOnWalls) continue;
        const key = col + ',' + row;
        if (entry.canPlaceOnSurfaces && deskTiles.has(key)) continue;
        if (taken.has(key)) warn(where + ' overlaps ' + taken.get(key) + ' on ' + key);
        else taken.set(key, where);
      }
    }
  }

  const portalIds = new Set();
  for (const portal of layout.portals ?? []) {
    if (portalIds.has(portal.id)) error('two portals share the id ' + portal.id);
    portalIds.add(portal.id);
    const at = 'portal at ' + portal.col + ',' + portal.row;
    if (
      portal.col < 0 ||
      portal.row < 0 ||
      portal.col >= cols ||
      portal.row >= rows ||
      !isFloor(tileAt(portal.col, portal.row))
    )
      error(at + ' is not on a floor tile');
    if (taken.has(portal.col + ',' + portal.row))
      error(at + ' is under ' + taken.get(portal.col + ',' + portal.row));
    if (!portal.to) {
      warn(at + ' is not linked');
      continue;
    }
    let other;
    try {
      other = layoutOf(office, portal.to.mapId).portals?.find((p) => p.id === portal.to.portalId);
    } catch {
      other = undefined;
    }
    if (!other)
      error(
        at +
          ' points at a portal that does not exist (' +
          portal.to.mapId +
          ' / ' +
          portal.to.portalId +
          ')',
      );
    else if (other.to?.mapId !== mapId || other.to?.portalId !== portal.id)
      error(at + ' is linked one way only: the other end does not point back');
  }
}

/**
 * Check every map of the office. Returns [{ level: 'error' | 'warning', text }]:
 * an error is a file the app would misread or an item it would refuse to place,
 * a warning is legal but usually a mistake.
 */
export function validateOffice(office, catalog) {
  const problems = [];
  if (!Array.isArray(office.maps))
    return [{ level: 'error', text: 'maps.json: maps must be an array' }];
  if (office.maps.length > MAX_MAPS - 1)
    problems.push({
      level: 'error',
      text: 'maps.json holds more than ' + (MAX_MAPS - 1) + ' maps',
    });
  const ids = new Set([MAIN_MAP_ID]);
  for (const map of office.maps) {
    if (typeof map.id !== 'string' || map.id === '' || ids.has(map.id))
      problems.push({
        level: 'error',
        text: 'maps.json: the map id "' + map.id + '" is empty, "main" or used twice',
      });
    ids.add(map.id);
    if (typeof map.name !== 'string' || map.name.trim() === '' || map.name.length > 40)
      problems.push({
        level: 'error',
        text: 'maps.json: the name of ' + map.id + ' must be 1 to 40 characters',
      });
  }
  validateLayout(MAIN_MAP_ID, office.main, office, catalog, problems);
  for (const map of office.maps) validateLayout(map.id, map.layout, office, catalog, problems);
  return problems;
}

// ── Rendering ────────────────────────────────────────────────────────────────

const CATEGORY_CHAR = { chairs: 'h', desks: 'D', electronics: 'e', wall: 'w' };

/**
 * A map as text, one character per tile: '#' wall, ' ' VOID, '.' floor, '@' portal,
 * 'h' chair (a seat), 'D' desk, 'e' electronics, 'w' wall item, 'o' other furniture.
 * With areas: floor tiles of an Area show its letter instead of '.' (legend below).
 */
export function renderLayout(layout, catalog, { areas = false } = {}) {
  const { cols, rows } = layout;
  const grid = [];
  const letters = new Map(
    (layout.areas ?? []).map((a, i) => [a.label, String.fromCharCode(65 + i)]),
  );
  for (let row = 0; row < rows; row++) {
    const line = [];
    for (let col = 0; col < cols; col++) {
      const i = row * cols + col;
      const tile = layout.tiles[i];
      const label = areas ? layout.areaTiles?.[i] : null;
      line.push(
        tile === WALL ? '#' : tile === VOID ? ' ' : label ? (letters.get(label) ?? '?') : '.',
      );
    }
    grid.push(line);
  }
  if (!areas) {
    for (const item of layout.furniture) {
      const entry = catalog.get(item.type);
      if (!entry) continue;
      const char = CATEGORY_CHAR[entry.category] ?? 'o';
      for (let dr = entry.backgroundTiles; dr < entry.footprintH; dr++) {
        for (let dc = 0; dc < entry.footprintW; dc++) {
          const row = item.row + dr;
          const col = item.col + dc;
          if (row >= 0 && row < rows && col >= 0 && col < cols) grid[row][col] = char;
        }
      }
    }
    for (const portal of layout.portals ?? [])
      if (grid[portal.row]?.[portal.col] !== undefined) grid[portal.row][portal.col] = '@';
  }
  const tens =
    '    ' +
    Array.from({ length: cols }, (_, c) => (c % 10 === 0 ? String(Math.floor(c / 10)) : ' ')).join(
      '',
    );
  const ones = '    ' + Array.from({ length: cols }, (_, c) => String(c % 10)).join('');
  const lines = [
    tens,
    ones,
    ...grid.map((line, row) => String(row).padStart(3) + ' ' + line.join('')),
  ];
  if (areas) for (const [label, letter] of letters) lines.push(letter + ' = ' + label);
  return lines.join('\n');
}

// ── CLI ──────────────────────────────────────────────────────────────────────

function main(argv) {
  const args = [...argv];
  const homeAt = args.indexOf('--home');
  const homeDir = homeAt >= 0 ? args.splice(homeAt, 2)[1] : os.homedir();
  const areas = args.includes('--areas');
  const [command, target] = args.filter((a) => a !== '--areas');
  switch (command) {
    case 'maps': {
      const office = readOffice(homeDir);
      const rows = [
        { id: MAIN_MAP_ID, name: office.mainName ?? '(main)', layout: office.main },
        ...office.maps,
      ];
      for (const { id, name, layout } of rows) {
        const links = (layout.portals ?? [])
          .map((p) => p.col + ',' + p.row + (p.to ? '->' + p.to.mapId : ' (unlinked)'))
          .join(' ');
        const areaNames = (layout.areas ?? []).map((a) => a.label).join(', ');
        console.log(
          id +
            '  "' +
            name +
            '"  ' +
            layout.cols +
            'x' +
            layout.rows +
            '  furniture ' +
            layout.furniture.length +
            '  areas [' +
            areaNames +
            ']  portals [' +
            links +
            ']',
        );
      }
      return 0;
    }
    case 'show': {
      const office = readOffice(homeDir);
      console.log(
        renderLayout(layoutOf(office, target ?? MAIN_MAP_ID), loadCatalog(homeDir), { areas }),
      );
      return 0;
    }
    case 'catalog': {
      for (const e of [...loadCatalog(homeDir).values()].sort(
        (a, b) => a.category.localeCompare(b.category) || a.id.localeCompare(b.id),
      )) {
        const flags = [
          e.canPlaceOnWalls && 'on-walls',
          e.canPlaceOnSurfaces && 'on-desks',
          e.backgroundTiles && 'background-rows=' + e.backgroundTiles,
        ]
          .filter(Boolean)
          .join(' ');
        console.log(
          e.category.padEnd(12) +
            e.id.padEnd(30) +
            (e.footprintW + 'x' + e.footprintH).padEnd(6) +
            flags,
        );
      }
      return 0;
    }
    case 'validate': {
      const problems = validateOffice(readOffice(homeDir), loadCatalog(homeDir));
      for (const p of problems) console.log(p.level.toUpperCase() + '  ' + p.text);
      const errors = problems.filter((p) => p.level === 'error').length;
      console.log(errors + ' error(s), ' + (problems.length - errors) + ' warning(s)');
      return errors > 0 ? 1 : 0;
    }
    case 'backup': {
      for (const file of backupOffice(homeDir)) console.log(file);
      return 0;
    }
    default:
      console.log(
        'Usage: node office-map.mjs <maps | show [mapId] [--areas] | catalog | validate | backup> [--home <dir>]',
      );
      return command ? 1 : 0;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (err) {
    console.error(err.message);
    process.exitCode = 1;
  }
}
