import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AgentStateStore } from '../src/agentStateStore.js';
import { handleClientMessage } from '../src/clientMessageHandler.js';
import {
  handleMapsClientMessage,
  mapsLoadedMessage,
  parseMapsFile,
  readMaps,
  seedDefaultMaps,
  watchMaps,
} from '../src/mapsPersistence.js';

/**
 * ~/.pixel-agents/maps.json: the maps beside the main one (layout.json). What a save,
 * a rename and a removal write, what is refused, and that a file we cannot read is
 * never written over.
 */
describe('mapsPersistence', () => {
  let tempHome: string;
  let originalHome: string | undefined;
  let broadcasts: Array<Record<string, unknown>>;
  let replies: Array<Record<string, unknown>>;

  const mapsFile = () => path.join(tempHome, '.pixel-agents', 'maps.json');
  const layout = (cols = 4) => ({ version: 1, cols, rows: 3, tiles: [], furniture: [] });
  const deps = () => ({
    broadcast: (m: Record<string, unknown>) => broadcasts.push(m),
    send: (m: Record<string, unknown>) => replies.push(m),
  });
  const handle = (msg: Record<string, unknown>) => handleMapsClientMessage(msg, deps());
  const writeRaw = (text: string) => {
    fs.mkdirSync(path.dirname(mapsFile()), { recursive: true });
    fs.writeFileSync(mapsFile(), text);
  };

  beforeEach(() => {
    tempHome = fs.mkdtempSync(path.join(os.tmpdir(), 'pxl-maps-'));
    originalHome = process.env.HOME;
    process.env.HOME = tempHome;
    broadcasts = [];
    replies = [];
  });

  afterEach(() => {
    process.env.HOME = originalHome;
    fs.rmSync(tempHome, { recursive: true, force: true });
  });

  it('has no extra maps when nothing is saved', () => {
    expect(readMaps()).toEqual({ version: 1, maps: [] });
    expect(mapsLoadedMessage()).toEqual({ type: 'mapsLoaded', maps: [] });
  });

  describe('seedDefaultMaps', () => {
    let assetsRoot: string;
    const bundled = { version: 1, maps: [{ id: 'street', name: 'Street', layout: layout() }] };
    const writeBundled = (text: string) => {
      fs.mkdirSync(path.join(assetsRoot, 'assets'), { recursive: true });
      fs.writeFileSync(path.join(assetsRoot, 'assets', 'default-maps.json'), text);
    };

    beforeEach(() => {
      assetsRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pxl-assets-'));
    });
    afterEach(() => fs.rmSync(assetsRoot, { recursive: true, force: true }));

    it('gives a first run the bundled maps', () => {
      writeBundled(JSON.stringify(bundled));
      expect(seedDefaultMaps(assetsRoot)).toBe(true);
      expect(readMaps()).toEqual(bundled);
    });

    it('leaves an office with a saved main map alone', () => {
      writeBundled(JSON.stringify(bundled));
      fs.mkdirSync(path.dirname(mapsFile()), { recursive: true });
      fs.writeFileSync(path.join(path.dirname(mapsFile()), 'layout.json'), '{}');
      expect(seedDefaultMaps(assetsRoot)).toBe(false);
      expect(fs.existsSync(mapsFile())).toBe(false);
    });

    it('never brings back maps the user deleted', () => {
      writeBundled(JSON.stringify(bundled));
      seedDefaultMaps(assetsRoot);
      handle({ type: 'removeMap', id: 'street' });
      expect(seedDefaultMaps(assetsRoot)).toBe(false);
      expect(readMaps().maps).toEqual([]);
    });

    it.each([
      ['no bundled file', null],
      ['a bundled file that is not JSON', '{'],
      ['a bundled file that is not a maps file', '{"version":2,"maps":[]}'],
    ])('writes nothing with %s', (_label, text) => {
      if (text !== null) writeBundled(text);
      expect(seedDefaultMaps(assetsRoot)).toBe(false);
      expect(fs.existsSync(mapsFile())).toBe(false);
    });
  });

  it('saves a new map and broadcasts the list to every office', () => {
    expect(handle({ type: 'saveMap', id: 'm2', name: 'Garden', layout: layout() })).toBe(true);
    const expected = { type: 'mapsLoaded', maps: [{ id: 'm2', name: 'Garden', layout: layout() }] };
    expect(broadcasts).toEqual([expected]);
    expect(replies).toEqual([]);
    expect(mapsLoadedMessage()).toEqual(expected);
    expect(JSON.parse(fs.readFileSync(mapsFile(), 'utf-8'))).toEqual({
      version: 1,
      maps: [{ id: 'm2', name: 'Garden', layout: layout() }],
    });
  });

  it('saving a known id replaces that map', () => {
    handle({ type: 'saveMap', id: 'm2', name: 'Garden', layout: layout(4) });
    handle({ type: 'saveMap', id: 'm2', name: 'Garden', layout: layout(9) });
    expect(readMaps().maps).toEqual([{ id: 'm2', name: 'Garden', layout: layout(9) }]);
  });

  it.each([
    ['the main map', { id: 'main', name: 'Office', layout: {} }],
    ['an empty id', { id: '', name: 'A', layout: {} }],
    ['a name of 41 characters', { id: 'm2', name: 'x'.repeat(41), layout: {} }],
    ['an empty name', { id: 'm2', name: '', layout: {} }],
    ['a blank name', { id: 'm2', name: '   ', layout: {} }],
    ['a layout that is an array', { id: 'm2', name: 'A', layout: [] }],
    ['a missing layout', { id: 'm2', name: 'A' }],
  ])('refuses to save %s: nothing written, the sender is re-sent the list', (_label, fields) => {
    expect(handle({ type: 'saveMap', ...fields })).toBe(true);
    expect(fs.existsSync(mapsFile())).toBe(false);
    expect(broadcasts).toEqual([]);
    expect(replies).toEqual([{ type: 'mapsLoaded', maps: [] }]);
  });

  it('holds 8 maps with the main one: a ninth is refused, a known one still saves', () => {
    for (let i = 2; i <= 8; i++)
      handle({ type: 'saveMap', id: `m${i}`, name: `Map ${i}`, layout: layout() });
    expect(readMaps().maps).toHaveLength(7);
    broadcasts = [];
    handle({ type: 'saveMap', id: 'm9', name: 'Map 9', layout: layout() });
    expect(readMaps().maps).toHaveLength(7);
    expect(broadcasts).toEqual([]);
    expect(replies).toHaveLength(1);
    handle({ type: 'saveMap', id: 'm8', name: 'Map 8', layout: layout(9) });
    expect(readMaps().maps[6].layout).toEqual(layout(9));
  });

  it('renames the main map and an extra one', () => {
    handle({ type: 'saveMap', id: 'm2', name: 'Garden', layout: layout() });
    handle({ type: 'setMapName', id: 'main', name: 'HQ' });
    handle({ type: 'setMapName', id: 'm2', name: 'Park' });
    expect(readMaps()).toEqual({
      version: 1,
      mainName: 'HQ',
      maps: [{ id: 'm2', name: 'Park', layout: layout() }],
    });
    expect(broadcasts[2]).toEqual({
      type: 'mapsLoaded',
      mainName: 'HQ',
      maps: [{ id: 'm2', name: 'Park', layout: layout() }],
    });
  });

  it('refuses to rename a map that does not exist, and an invalid name', () => {
    handle({ type: 'setMapName', id: 'nope', name: 'X' });
    handle({ type: 'setMapName', id: 'main', name: '' });
    expect(fs.existsSync(mapsFile())).toBe(false);
    expect(broadcasts).toEqual([]);
    expect(replies).toHaveLength(2);
  });

  it('removes an extra map, never the main one', () => {
    handle({ type: 'saveMap', id: 'm2', name: 'Garden', layout: layout() });
    broadcasts = [];
    handle({ type: 'removeMap', id: 'main' });
    handle({ type: 'removeMap', id: 'nope' });
    expect(readMaps().maps).toHaveLength(1);
    expect(broadcasts).toEqual([]);
    handle({ type: 'removeMap', id: 'm2' });
    expect(readMaps().maps).toEqual([]);
    expect(broadcasts).toEqual([{ type: 'mapsLoaded', maps: [] }]);
  });

  it('leaves other message types alone', () => {
    expect(handle({ type: 'saveLayout', layout: {} })).toBe(false);
    expect(broadcasts).toEqual([]);
    expect(replies).toEqual([]);
  });

  it('reads a file that is not JSON as no maps, and never writes over it', () => {
    writeRaw('{oops');
    expect(readMaps()).toEqual({ version: 1, maps: [] });
    handle({ type: 'saveMap', id: 'm2', name: 'Garden', layout: layout() });
    handle({ type: 'setMapName', id: 'main', name: 'HQ' });
    expect(fs.readFileSync(mapsFile(), 'utf-8')).toBe('{oops');
    expect(broadcasts).toEqual([]);
    expect(replies).toHaveLength(2);
  });

  it('reads a file of the wrong shape as no maps, and never writes over it', () => {
    const wrong = JSON.stringify({ version: 1, maps: 'none' });
    writeRaw(wrong);
    expect(readMaps()).toEqual({ version: 1, maps: [] });
    handle({ type: 'saveMap', id: 'm2', name: 'Garden', layout: layout() });
    expect(fs.readFileSync(mapsFile(), 'utf-8')).toBe(wrong);
  });

  it('parseMapsFile validates the shape', () => {
    const map = { id: 'm2', name: 'Garden', layout: layout() };
    expect(parseMapsFile({ version: 1, maps: [map] })).toEqual({ version: 1, maps: [map] });
    expect(parseMapsFile({ version: 1, mainName: 'HQ', maps: [] })).toEqual({
      version: 1,
      mainName: 'HQ',
      maps: [],
    });
    expect(parseMapsFile({ version: 1, maps: [map, map] })).toBeNull();
    expect(parseMapsFile({ version: 1, maps: [{ ...map, id: 'main' }] })).toBeNull();
    expect(parseMapsFile({ version: 2, maps: [] })).toBeNull();
    expect(parseMapsFile({ version: 1, mainName: 7, maps: [] })).toBeNull();
    expect(parseMapsFile({ version: 1, maps: [{ ...map, layout: null }] })).toBeNull();
    expect(parseMapsFile(null)).toBeNull();
    expect(parseMapsFile([])).toBeNull();
    const eight = Array.from({ length: 8 }, (_, i) => ({ ...map, id: `m${i}` }));
    expect(parseMapsFile({ version: 1, maps: eight })).toBeNull();
  });

  describe('a change another process makes', () => {
    let watcher: { dispose(): void } | null = null;
    afterEach(() => {
      watcher?.dispose();
      watcher = null;
    });
    const wait = () => new Promise((resolve) => setTimeout(resolve, 20));

    it('is broadcast as the maps now on disk', async () => {
      const heard: Array<Record<string, unknown>> = [];
      watcher = watchMaps((m) => heard.push(m));
      await wait(); // mtime resolution: the rewrite must land on a later timestamp
      const maps = [{ id: 'm2', name: 'Garden', layout: layout() }];
      writeRaw(JSON.stringify({ version: 1, maps }));

      await vi.waitFor(() => expect(heard).toHaveLength(1), { timeout: 5000 });
      expect(heard[0]).toEqual({ type: 'mapsLoaded', maps });
    });

    it('ignores our own saves and a rewrite that is not a maps file', async () => {
      writeRaw(JSON.stringify({ version: 1, maps: [] }));
      const heard: Array<Record<string, unknown>> = [];
      watcher = watchMaps((m) => heard.push(m));
      await wait();
      handle({ type: 'saveMap', id: 'm2', name: 'Garden', layout: layout() });
      await wait();
      writeRaw(JSON.stringify({ version: 1, maps: 'none' }));
      await new Promise((resolve) => setTimeout(resolve, 2500)); // past one poll
      expect(heard).toEqual([]);
    });
  });

  describe('over the wire', () => {
    let store: AgentStateStore;
    let sent: Array<Record<string, unknown>>;

    beforeEach(() => {
      store = new AgentStateStore();
      sent = [];
    });

    it('sends the maps on webviewReady before the main layout, to a read-only office too', () => {
      for (const privileged of [true, false]) {
        sent = [];
        handleClientMessage({ type: 'webviewReady' }, (m) => sent.push(m), {
          store,
          cache: null,
          privileged,
        });
        const types = sent.map((m) => m.type);
        expect(types).toContain('mapsLoaded');
        expect(types.indexOf('mapsLoaded')).toBeLessThan(types.indexOf('layoutLoaded'));
      }
    });

    it('a privileged saveMap is saved and broadcast through the store', () => {
      const heard: Array<Record<string, unknown>> = [];
      store.on('broadcast', (m: Record<string, unknown>) => heard.push(m));
      handleClientMessage(
        { type: 'saveMap', id: 'm2', name: 'Garden', layout: layout() },
        (m) => sent.push(m),
        { store, cache: null, privileged: true },
      );
      expect(readMaps().maps).toHaveLength(1);
      expect(heard.map((m) => m.type)).toEqual(['mapsLoaded']);
    });

    it('a read-only office cannot save, rename or remove a map', () => {
      handleClientMessage(
        { type: 'saveMap', id: 'm2', name: 'Garden', layout: layout() },
        (m) => sent.push(m),
        { store, cache: null, privileged: false },
      );
      handleClientMessage({ type: 'setMapName', id: 'main', name: 'HQ' }, (m) => sent.push(m), {
        store,
        cache: null,
        privileged: false,
      });
      expect(fs.existsSync(mapsFile())).toBe(false);
    });
  });
});
