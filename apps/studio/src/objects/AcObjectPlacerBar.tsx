import React from 'react';
import { useStudioStore } from '../store/studioStore';
import type { AcPlacementSelectType } from '../store/types';
import { AC_PLACER_OPTIONS } from './ac-object-placer';

export const AcObjectPlacerBar: React.FC = () => {
  const selectedPlacementType = useStudioStore((s) => s.m4.selectedPlacementType);
  const isPlacementActive = useStudioStore((s) => s.m4.isPlacementActive);
  const setSelectedPlacementType = useStudioStore((s) => s.setSelectedPlacementType);
  const togglePlacementActive = useStudioStore((s) => s.togglePlacementActive);

  return (
    <div className="viewport-hud-cluster ac-placer-bar" role="toolbar" aria-label="AC Object Placer">
      <select
        data-testid="ac-object-type-select"
        className="toolbar-select toolbar-select--compact"
        aria-label="AC Special Object Type"
        value={selectedPlacementType}
        onChange={(e) => setSelectedPlacementType(e.target.value as AcPlacementSelectType)}
      >
        {AC_PLACER_OPTIONS.map((opt) => (
          <option key={opt.value} value={opt.value}>
            {opt.label}
          </option>
        ))}
      </select>

      <button
        type="button"
        data-testid="btn-place-ac-object"
        className="studio-btn studio-btn--compact studio-btn--violet"
        aria-pressed={isPlacementActive ? 'true' : 'false'}
        data-active={isPlacementActive ? 'true' : 'false'}
        onClick={togglePlacementActive}
        title="Toggle click-to-snap AC special-object road placement"
      >
        {isPlacementActive ? 'Placing: Click Road' : 'Place AC Object'}
      </button>
    </div>
  );
};
