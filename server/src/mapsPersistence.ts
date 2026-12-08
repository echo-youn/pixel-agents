import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { MAIN_MAP_ID, MAP_NAME_MAX_LENGTH, MAX_MAPS } from '../../core/src/constants.js';
import { isRecord } from '../../core/src/isRecord.js';
import type { MapsLoaded } from '../../core/src/messages.js';
import { DEFAULT_MAPS_FILE_NAME, MAPS_FILE_NAME, PIXEL_AGENTS_DIR } from './constants.js';
import { type JsonFileWatcher, watchJsonFile, writeJsonAtomic } from './jsonFileWatcher.js';
import { layoutFileExists } from './layoutPersistence.js';

/**
 * ~/.pixel-agents/maps.json: the maps beside the main one, shared by both surfaces. The
 * main map stays layout.json (layoutPersistence.ts), so an office saved before maps reads
 * as it always did; this file adds the others and, optionally, the main map's name.
 * Absent means no extra maps — except on a first run, which starts with the bundled ones
 * (seedDefaultMaps).
 *
 * This module is the one owner of the file for both surfaces: it validates and persists
 * saves, answers the client messages, and watches the file for changes another process
 * makes. A layout is validated as an object only — its format belongs to the webview.
 */

/** One map beside the main one, as saved. */
export interface SavedMap {
  id: string;
  name: string;
  layout: Record<string, unknown>;
}

/** The contents of maps.json. */
export interface MapsFile {
  version: 1;
  /** The main map's name, when the user gave it one. */
  mainName?: string;
  maps: SavedMap[];
}

function mapsFilePath(): string {
  return path.join(os.homedir(), PIXEL_AGENTS_DIR, MAPS_FILE_NAME);
}

/** A map name as it may be saved: 1 to MAP_NAME_MAX_LENGTH characters, not blank. */
function isMapName(value: unknown): value is string {
  return (
    typeof value === 'string' && value.trim().length > 0 && value.length <= MAP_NAME_MAX_LENGTH
  );
}

/** A plain JSON object (a layout): not null, not an array. */
function isLayoutObject(value: unknown): value is Record<string, unknown> {
  return isRecord(value) && !Array.isArray(value);
}

/**
 * `value` as a maps file, or null when it is not one: version 1, at most MAX_MAPS - 1
 * maps (the main one takes a place), each with a unique id other than the main map's, a
 * valid name and an object layout.
 */
export function parseMapsFile(value: unknown): MapsFile | null {
  if (!isRecord(value) || Array.isArray(value)) return null;
  if (value.version !== 1 || !Array.isArray(value.maps)) return null;
  if (value.mainName !== undefined && !isMapName(value.mainName)) return null;
  if (value.maps.length > MAX_MAPS - 1) return null;
  const ids = new Set<string>();
  const maps: SavedMap[] = [];
  for (const entry of value.maps as unknown[]) {
    if (!isRecord(entry)) return null;
    const { id, name, layout } = entry;
    if (typeof id !== 'string' || id === '' || id === MAIN_MAP_ID || ids.has(id)) return null;
    if (!isMapName(name) || !isLayoutObject(layout)) return null;
    ids.add(id);
    maps.push({ id, name, layout });
  }
  return {
    version: 1,
    ...(value.mainName !== undefined && { mainName: value.mainName }),
    maps,
  };
}

/**
 * The file on disk: its maps, or null when it exists but cannot be used (not JSON, or
 * not a maps file). An absent file is an empty one.
 */
function readMapsFile(): MapsFile | null {
  const filePath = mapsFilePath();
  let raw: string;
  try {
    if (!fs.existsSync(filePath)) return { version: 1, maps: [] };
    raw = fs.readFileSync(filePath, 'utf-8');
  } catch (err) {
    console.error('[Pixel Agents] Failed to read maps file:', err);
    return null;
  }
  try {
    const parsed = parseMapsFile(JSON.parse(raw));
    if (!parsed) console.warn('[Pixel Agents] Ignoring malformed maps.json');
    return parsed;
  } catch {
    console.warn('[Pixel Agents] Ignoring maps.json that is not JSON');
    return null;
  }
}

/** The saved maps; no extra maps when the file is absent or cannot be used. */
export function readMaps(): MapsFile {
  return readMapsFile() ?? { version: 1, maps: [] };
}

/**
 * Start a first run with the bundled maps: copies `<assetsRoot>/assets/default-maps.json`
 * to maps.json when this machine has neither a layout.json nor a maps.json. The bundled
 * default layout's portals lead to those maps, so the two are only ever handed out together:
 * an office that already has a main map of its own, or a maps.json (even an empty one, left
 * by deleting every map), is never given them.
 *
 * Call it at startup before anything writes layout.json (VS Code's loadLayout writes the
 * default layout on first load).
 *
 * @param assetsRoot The directory holding `assets/` (dist/ in a build).
 * @returns Whether maps.json was written.
 */
export function seedDefaultMaps(assetsRoot: string): boolean {
  const filePath = mapsFilePath();
  try {
    if (layoutFileExists() || fs.existsSync(filePath)) return false;
    const bundledPath = path.join(assetsRoot, 'assets', DEFAULT_MAPS_FILE_NAME);
    if (!fs.existsSync(bundledPath)) return false;
    const bundled = parseMapsFile(JSON.parse(fs.readFileSync(bundledPath, 'utf-8')));
    if (!bundled) {
      console.warn('[Pixel Agents] Ignoring malformed bundled default maps');
      return false;
    }
    writeJsonAtomic(filePath, bundled);
    console.log(
      `[Pixel Agents] First run: wrote ${bundled.maps.length} bundled map(s) to maps.json`,
    );
    return true;
  } catch (err) {
    console.error('[Pixel Agents] Failed to seed the default maps:', err);
    return false;
  }
}

/** The saved maps as the protocol message, built only here so every path sends the same shape. */
export function mapsLoadedMessage(file: MapsFile = readMaps()) {
  return {
    type: 'mapsLoaded',
    maps: file.maps,
    ...(file.mainName !== undefined && { mainName: file.mainName }),
  } satisfies MapsLoaded;
}

type MapsMessage = ReturnType<typeof mapsLoadedMessage>;

/** What a host must supply to dispatch the map client messages. */
export interface MapsMessageDeps {
  /** Fan the saved maps out to every connected office. */
  broadcast: (message: MapsMessage) => void;
  /** Point-to-point reply to the client whose change was refused. */
  send: (message: MapsMessage) => void;
}

/**
 * The file after `msg` is applied, or null when the change is refused: an id or name
 * that is not valid, a layout that is not an object, one map too many, a rename or
 * removal of a map that is not there.
 */
function applied(file: MapsFile, msg: Record<string, unknown>): MapsFile | null {
  const { id, name, layout } = msg;
  if (typeof id !== 'string' || id === '') return null;
  const index = file.maps.findIndex((m) => m.id === id);
  switch (msg.type) {
    case 'saveMap': {
      if (id === MAIN_MAP_ID || !isMapName(name) || !isLayoutObject(layout)) return null;
      const saved = { id, name, layout };
      if (index >= 0) return { ...file, maps: file.maps.map((m, i) => (i === index ? saved : m)) };
      if (file.maps.length >= MAX_MAPS - 1) return null;
      return { ...file, maps: [...file.maps, saved] };
    }
    case 'setMapName':
      if (!isMapName(name)) return null;
      if (id === MAIN_MAP_ID) return { ...file, mainName: name };
      if (index < 0) return null;
      return { ...file, maps: file.maps.map((m, i) => (i === index ? { ...m, name } : m)) };
    case 'removeMap':
      if (index < 0) return null;
      return { ...file, maps: file.maps.filter((m) => m.id !== id) };
    default:
      return null;
  }
}

/**
 * Handle `saveMap`, `setMapName` and `removeMap`, shared by both hosts.
 *
 * A change that persisted is broadcast as `mapsLoaded` to everyone. A refused one — an
 * invalid change, a failed write, or a maps.json on disk that cannot be read (it is never
 * written over: it may be a hand edit in progress) — is answered to the sender alone with
 * the maps still saved.
 *
 * @returns Whether `msg` was one of the three map messages.
 */
export function handleMapsClientMessage(
  msg: Record<string, unknown>,
  deps: MapsMessageDeps,
): boolean {
  if (msg.type !== 'saveMap' && msg.type !== 'setMapName' && msg.type !== 'removeMap') {
    return false;
  }
  const current = readMapsFile();
  const next = current && applied(current, msg);
  if (!next) {
    deps.send(mapsLoadedMessage());
    return true;
  }
  try {
    writeJsonAtomic(mapsFilePath(), next);
  } catch (err) {
    console.error('[Pixel Agents] Failed to write maps file:', err);
    deps.send(mapsLoadedMessage());
    return true;
  }
  deps.broadcast(mapsLoadedMessage(next));
  return true;
}

/**
 * Follow maps.json for changes another process makes (another window, the other surface,
 * a hand edit) and hand the maps then on disk to `broadcast`. A rewrite that is not a
 * valid maps file is ignored. Both surfaces watch, like characters.json. Dispose on shutdown.
 */
export function watchMaps(broadcast: (message: MapsMessage) => void): JsonFileWatcher {
  return watchJsonFile(mapsFilePath(), 'maps', (value) => {
    const file = parseMapsFile(value);
    if (!file) {
      console.warn('[Pixel Agents] Ignoring malformed maps.json change');
      return;
    }
    broadcast(mapsLoadedMessage(file));
  });
}
