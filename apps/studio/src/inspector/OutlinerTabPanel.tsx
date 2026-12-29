import React from 'react';
import { SceneOutlinerPanel } from './SceneOutlinerPanel';
import { MaterialInspectorPanel } from './MaterialInspectorPanel';

export const OutlinerTabPanel: React.FC = () => {
  return (
    <>
      <SceneOutlinerPanel />
      <MaterialInspectorPanel />
    </>
  );
};
