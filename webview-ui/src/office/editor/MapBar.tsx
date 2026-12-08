import { useState } from 'react';

import { MAIN_MAP_ID, MAP_NAME_MAX_LENGTH } from '../../../../core/src/constants.js';
import { Button } from '../../components/ui/Button.js';

interface MapBarProps {
  /** Id and name of every map, the main one first. */
  maps: Array<{ id: string; name: string }>;
  /** The map on screen: the one the editor edits. */
  shownId: string;
  /** False once the office holds as many maps as it may. */
  canAdd: boolean;
  onSelect: (mapId: string) => void;
  onAdd: () => void;
  onRename: (mapId: string, name: string) => void;
  onRemove: (mapId: string) => void;
}

/** The shown map's name as an editable field; a new map or name remounts it (see its key). */
function MapNameField({ name, onRename }: { name: string; onRename: (name: string) => void }) {
  const [draft, setDraft] = useState(name);
  const commit = () => {
    const trimmed = draft.trim();
    if (trimmed && trimmed !== name) onRename(trimmed);
    else setDraft(name);
  };
  return (
    <input
      type="text"
      aria-label="Map name"
      title="Rename this map"
      value={draft}
      maxLength={MAP_NAME_MAX_LENGTH}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur();
        if (e.key === 'Escape') setDraft(name);
      }}
      className="w-120 text-sm py-2 px-6 bg-bg-dark border-2 border-border rounded-none text-text"
    />
  );
}

/**
 * The layout editor's map row: one button per map (a press shows that map,
 * which is the map the editor then edits), a button that adds a map, the
 * shown map's name to rename it, and Delete for every map but the main one.
 */
export function MapBar({
  maps,
  shownId,
  canAdd,
  onSelect,
  onAdd,
  onRename,
  onRemove,
}: MapBarProps) {
  const shown = maps.find((m) => m.id === shownId);
  return (
    <div className="flex gap-4 items-center flex-wrap" data-testid="map-bar">
      <span className="text-sm text-text-muted">Map</span>
      {maps.map((map) => (
        <Button
          key={map.id}
          size="sm"
          variant={map.id === shownId ? 'active' : 'ghost'}
          aria-pressed={map.id === shownId}
          onClick={() => onSelect(map.id)}
          title={`Edit ${map.name}`}
        >
          {map.name}
        </Button>
      ))}
      <Button
        size="sm"
        variant={canAdd ? 'ghost' : 'disabled'}
        disabled={!canAdd}
        onClick={onAdd}
        aria-label="Add map"
        title={canAdd ? 'Add a map' : 'This office holds no more maps'}
        icon="plus"
      />
      {shown && (
        <MapNameField
          key={`${shown.id}:${shown.name}`}
          name={shown.name}
          onRename={(name) => onRename(shown.id, name)}
        />
      )}
      {shown && shown.id !== MAIN_MAP_ID && (
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            if (window.confirm(`Delete map '${shown.name}'?`)) onRemove(shown.id);
          }}
          title="Delete this map"
        >
          Delete
        </Button>
      )}
    </div>
  );
}
