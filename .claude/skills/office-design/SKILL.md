---
name: office-design
description: Use when designing or changing a Pixel Agents office from Claude Code - rooms, floors and walls, furniture and seats, Areas, extra maps, portals between maps - or when refreshing the bundled default office that new installs start with.
---

# Office design

The office is two JSON files under `~/.pixel-agents/`: `layout.json` (the main map, id `main`) and `maps.json` (the maps beside it). Design by reading them as text, agreeing on a sketch with the user, and editing them through `scripts/office-map.mjs`. Never hand-edit the arrays: `tiles`, `tileColors` and `areaTiles` are parallel arrays of `cols*rows` entries, and one missing entry shifts the whole map.

Vocabulary (Map, Portal, Area, Seat, Directory) is `CONTEXT.md`'s. Answer in the user's language.

## Workflow

Run everything from the repository root.

1. **Look.** `node .claude/skills/office-design/scripts/office-map.mjs maps`, then `show [mapId|name]`, `show [mapId] --areas`, `catalog`. A free floor tile is a `.` in `show`; read its column from the rulers on top and its row from the left.
2. **Sketch and agree.** Show the user the plan as a text grid in the `show` notation (which rectangle becomes which room, where the door, the seats and the portal go) and wait for a yes. A layout is the user's taste; do not write files on a guess.
3. **Back up.** `node .claude/skills/office-design/scripts/office-map.mjs backup` copies both files to `<name>.backup-<timestamp>.json` beside them.
4. **Edit** with a one-off script that imports the helpers (example below). `writeOffice` refuses to save an office with validation errors.
5. **Check.** `validate` must print `0 error(s)`; read every warning. `show` the result and compare it with the sketch.
6. **Apply.** A `maps.json` change reaches every open office at once. A `layout.json` change does not reach an open standalone page: tell the user to reload the browser tab before touching the Layout editor there (a page that still holds the old main map saves it back over yours on its next edit). The VS Code panel watches `layout.json`.
7. **Ask the user to look** at the real office, and offer the backup paths if they want it undone (copy a backup over `layout.json` / `maps.json`).

## The helper

`scripts/office-map.mjs` is a CLI and a module, no dependencies. Every command takes `--home <dir>` (the directory that holds `.pixel-agents/`); use it with a scratch directory to rehearse an edit.

| Command                | Prints                                                                            |
| ---------------------- | --------------------------------------------------------------------------------- |
| `maps`                 | every map: id, name, size, furniture count, Areas, portals and where they lead    |
| `show [map] [--areas]` | the map as text, one character per tile, with column and row rulers               |
| `catalog`              | every furniture type that may be placed: category, id, footprint, placement flags |
| `validate`             | errors and warnings for the whole office; exit code 1 on errors                   |
| `backup`               | the backup files it wrote                                                         |

`show` notation: `#` wall, space VOID, `.` floor, `@` portal, `h` chair (a Seat), `D` desk, `e` electronics, `w` wall item, `o` other furniture. With `--areas`, floor tiles of an Area show its letter.

| Helper                                                                                 | Does                                                                 |
| -------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `readOffice(home)` / `writeOffice(office, home)`                                       | load and save `{ main, mainName, maps }`; `backupOffice(home)` first |
| `layoutOf(office, mapIdOrName)`                                                        | one map's layout                                                     |
| `addMap(office, name, cols, rows)`                                                     | a new all-VOID map (8 maps at most, the main one included)           |
| `fillRect(layout, col0, row0, col1, row1, tile, color)`                                | paint tiles: `WALL`, `VOID`, or a floor pattern 1-9                  |
| `addRoom(layout, col0, row0, col1, row1, floorTile, floorColor, wallColor)`            | a wall outline with floor inside                                     |
| `setArea(layout, col0, row0, col1, row1, label, color)`                                | name the floor tiles of a rectangle as an Area                       |
| `addFurniture(layout, type, col, row, color?)` / `removeFurnitureAt(layout, col, row)` | place by the footprint's top-left tile / remove                      |
| `linkPortals(office, {mapId, col, row}, {mapId, col, row})`                            | a pair of portals pointing at each other                             |

Example: a new map with one room, an Area, a workstation and a portal back to the main map.

```js
// run: node /tmp/add-lab.mjs   (import by the repository's absolute path)
import * as om from '/abs/path/to/repo/.claude/skills/office-design/scripts/office-map.mjs';

om.backupOffice(); // every helper takes the home directory as its last argument, default: yours
const office = om.readOffice();
// Reuse colours the office already has, so the new room matches.
const floorColor = office.main.tileColors[office.main.tiles.indexOf(7)];
const wallColor = office.main.tileColors[office.main.tiles.indexOf(om.WALL)];

const lab = om.addMap(office, 'Lab', 12, 10);
// The map is one row taller than the room: row 0 stays VOID, for the top rows of wall items.
om.addRoom(lab.layout, 0, 1, 11, 9, 7, floorColor, wallColor);
// addRoom closes the wall all round. A door to another room of the same map is one floor
// tile painted into the wall: om.fillRect(lab.layout, 11, 5, 11, 5, 7, floorColor);
om.setArea(lab.layout, 1, 2, 10, 8, 'Lab', '#54a0ff');
om.addFurniture(lab.layout, 'DESK_FRONT', 2, 3); // 3x2, its top row is a background row
om.addFurniture(lab.layout, 'PC_FRONT_OFF', 3, 3); // on the desk, screen facing down
om.addFurniture(lab.layout, 'CUSHIONED_CHAIR_BACK', 3, 5); // the Seat, facing up at the PC
om.addFurniture(lab.layout, 'CLOCK', 5, 0); // 1x2 wall item: its bottom row is the wall row
om.linkPortals(office, { mapId: 'main', col: 14, row: 24 }, { mapId: lab.id, col: 6, row: 8 });
om.writeOffice(office);
```

## Rules the office follows

- **Grid**: `col` runs left to right from 0, `row` top to bottom from 0; a tile's index is `row * cols + col`. At most 64x64.
- **Tiles**: `0` wall, `1`-`9` floor pattern, `255` VOID (nothing, not walkable). `tileColors[i]` is `{ h, s, b, c }` or `null`; all wall tiles of a map share one colour.
- **A door** is a floor tile in a wall line, painted with `fillRect` after `addRoom`. Rooms of one map need doors between them; a map reached only through a portal needs none.
- **Seats are chairs.** Every footprint tile of a `chairs` item is a Seat; agents sit nowhere else. Count Seats against the agents the user runs at once.
- **Workstations**: a Seat is paired with a PC when the tile in front of the chair is a desk and the PC stands on that desk with its screen facing the chair (`PC_FRONT_OFF` with `*_CHAIR_BACK`, `PC_BACK` with `*_CHAIR_FRONT`, `PC_SIDE` with a `*_CHAIR_SIDE`). Agents prefer paired Seats.
- **Footprint and background rows**: `col,row` is the footprint's top-left tile. The top `background-rows` rows of an item are passable and may overlap other things; only the rows below them need free floor.
- **Wall items** (`on-walls`): the footprint's bottom row must lie on wall tiles; rows above it may hang over VOID or outside the top edge (row -1).
- **Surface items** (`on-desks`): may stand on any `desks` item.
- **Facing**: `*_FRONT` faces down (toward the viewer), `*_BACK` faces up, `*_SIDE` faces right, and its mirrored twin `*_SIDE:left` faces left. A character sits facing the way its chair does, so the chair left of a table is `*_SIDE` and the one right of it `*_SIDE:left`.
- **Areas** hold floor tiles only. A Directory is mapped to Areas in the app (the Directory's settings, by label); its agents then prefer Seats inside them. The mapping is kept by label, so keep the labels of Areas you do not mean to replace.
- **Portals** sit on floor tiles with no furniture and work only as a pair pointing at each other, on two different maps. The Player, or an agent steered with the keys, crosses; agents walking on their own never do.
- **Keep** `layoutRevision` and the ids (`uid`, portal `id`, map `id`) of whatever you do not replace: seat assignments and portal links refer to them.

## New furniture art

Furniture the catalog lacks is added as an external asset directory (`docs/external-assets.md`: one folder per item with a PNG and a `manifest.json`), registered under **Settings → Add Asset Directory**. `catalog` and `validate` read the directories listed in `config.json`.

## Refreshing the bundled default office

What a first run starts with is `webview-ui/public/assets/default-layout-1.json` (the main map) and `default-maps.json` (the maps beside it); the server copies the maps only on a machine with neither `layout.json` nor `maps.json`.

1. Copy `~/.pixel-agents/layout.json` over `default-layout-1.json` and `~/.pixel-agents/maps.json` to `default-maps.json`.
2. Copy every external furniture folder those maps use into `webview-ui/public/assets/furniture/`; a fresh install has no external directories.
3. Keep `layoutRevision` at the number in the file name. A higher-numbered `default-layout-<N>.json` replaces the saved main map of every existing install.
4. Check from a scratch HOME after `npm run build`: `HOME=<empty dir> node dist/cli.js --port <free port>`, then `validate --home <that dir>` prints `0 error(s)`.

## Common mistakes

| Mistake                                              | What happens                                                                                                                 |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Editing while the Layout editor is open in a browser | the editor's next save overwrites the files; have the user close the editor and reload after your edit                       |
| A portal linked from one side                        | it leads nowhere; use `linkPortals`                                                                                          |
| Wall item placed on its top row                      | `validate`: "hangs on walls, but ... is not a wall"; `row` is the footprint's top row, one above the wall row for a 1x2 item |
| Deleting a map the main map's portals point at       | the portals stay and lead nowhere; remove them too                                                                           |
