import { Button } from '../../components/ui/Button.js';
import type { PortalRef } from '../types.js';

interface PortalPanelProps {
  /** The selected portal's tile, or null when none is selected. */
  selected: { col: number; row: number } | null;
  /** What the selected portal can be linked to (mapSave.ts linkTargets). */
  targets: Array<{ ref: PortalRef; label: string }>;
  /** The portal the selected one points at, or null. */
  linkedTo: PortalRef | null;
  /** Link the selected portal with `target`, or unlink it with null. */
  onLink: (target: PortalRef | null) => void;
  onDelete: () => void;
}

const sameRef = (a: PortalRef, b: PortalRef): boolean =>
  a.mapId === b.mapId && a.portalId === b.portalId;

/**
 * The Portals tool's panel: with nothing selected, what a click does; with a
 * portal selected, the portal of another map it leads to (a pair: picking one
 * links both ways, and frees whatever either was linked with) and Delete.
 */
export function PortalPanel({ selected, targets, linkedTo, onLink, onDelete }: PortalPanelProps) {
  if (!selected) {
    return (
      <div className="fade-stagger text-sm text-text-muted py-4 px-6" data-testid="portal-panel">
        Click a floor tile to place a portal, or a portal to select it.
      </div>
    );
  }
  const linkedIndex = linkedTo ? targets.findIndex((t) => sameRef(t.ref, linkedTo)) : -1;
  return (
    <div className="fade-stagger flex gap-8 items-center flex-wrap" data-testid="portal-panel">
      <span className="text-sm text-text-muted">
        Portal ({selected.col},{selected.row}) leads to
      </span>
      <select
        aria-label="Leads to"
        value={linkedIndex >= 0 ? String(linkedIndex) : ''}
        onChange={(e) => onLink(e.target.value === '' ? null : targets[Number(e.target.value)].ref)}
        className="text-sm py-2 px-6 bg-bg-dark border-2 border-border rounded-none text-text"
      >
        <option value="">Not linked</option>
        {targets.map((target, index) => (
          <option key={`${target.ref.mapId}:${target.ref.portalId}`} value={String(index)}>
            {target.label}
          </option>
        ))}
      </select>
      <Button size="sm" variant="ghost" onClick={onDelete} title="Delete this portal (Delete)">
        Delete
      </Button>
    </div>
  );
}
