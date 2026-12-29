import React from 'react';
import type { Kn5Node } from '@ac-studio/core';
import { removeOverlayObjectById } from '../objects/ac-object-placer';
import { useStudioStore } from '../store/studioStore';

interface FlattenedOutlinerNode {
  key: string;
  node: Kn5Node;
  depth: number;
  testId: string | undefined;
}

function flattenKn5Nodes(
  node: Kn5Node,
  depth: number,
  pathKey: string,
  emittedTestIds: Set<string>,
  out: FlattenedOutlinerNode[],
): void {
  const testId = `outliner-node-${node.name}`;
  const shouldEmitTestId = !emittedTestIds.has(testId);
  if (shouldEmitTestId) {
    emittedTestIds.add(testId);
  }
  out.push({
    key: pathKey,
    node,
    depth,
    testId: shouldEmitTestId ? testId : undefined,
  });
  for (let idx = 0; idx < node.children.length; idx += 1) {
    const child = node.children[idx]!;
    flattenKn5Nodes(child, depth + 1, `${pathKey}/${child.name}-${idx}`, emittedTestIds, out);
  }
}

export const SceneOutlinerPanel: React.FC = () => {
  const mode = useStudioStore((s) => s.mode);
  const project = useStudioStore((s) => s.project);
  const kn5Scene = useStudioStore((s) => s.m4.kn5Scene);
  const kn5Encrypted = useStudioStore((s) => s.m4.kn5Encrypted);
  const existingBundle = useStudioStore((s) => s.m4.existingBundle);
  const overlayObjects = useStudioStore((s) => s.m4.overlayObjects);
  const selectedSceneNodeName = useStudioStore((s) => s.m4.selectedSceneNodeName);
  const patchM4State = useStudioStore((s) => s.patchM4State);

  const handleSelectNode = (name: string, materialId: number | null) => {
    patchM4State({
      selectedSceneNodeName: name,
      ...(materialId !== null ? { selectedMaterialIndex: materialId } : {}),
    });
  };

  const handleRemoveOverlay = (id: string) => {
    removeOverlayObjectById(id);
  };

  const isEdit = mode === 'edit';
  const hasLoadedEditTrack = existingBundle !== null || kn5Scene !== null || kn5Encrypted;
  const emittedTestIds = new Set<string>();
  const placedCreateObjects = project.placedObjects ?? [];

  const kn5Rows: FlattenedOutlinerNode[] = [];
  if (isEdit && kn5Scene) {
    flattenKn5Nodes(kn5Scene.root, 0, `${kn5Scene.root.name}-0`, emittedTestIds, kn5Rows);
  }

  return (
    <section
      className="inspector-section"
      data-testid={!isEdit || hasLoadedEditTrack ? 'scene-outliner' : undefined}
    >
      <div className="inspector-section-header">
        <h3 className="inspector-section-title">Scene Outliner</h3>
        <span className="inspector-badge">
          {isEdit
            ? kn5Scene
              ? `${kn5Scene.materials.length} mats · ${kn5Scene.textures.length} tex`
              : kn5Encrypted
                ? 'KN5ENC'
                : 'No KN5'
            : 'Create'}
        </span>
      </div>

      {isEdit && kn5Scene ? (
        <div className="outliner-tree" role="tree" aria-label="KN5 Scene Hierarchy">
          {kn5Rows.map(({ key, node, depth, testId }) => {
            const isSelected = selectedSceneNodeName === node.name;
            const matId = node.nodeClass === 2 || node.nodeClass === 3 ? node.materialId : null;
            const kindLabel = node.nodeClass === 1 ? 'DUM' : node.nodeClass === 3 ? 'SKN' : 'MSH';
            return (
              <button
                key={key}
                type="button"
                data-testid={testId}
                data-selected={isSelected ? 'true' : 'false'}
                className="outliner-row"
                style={{ paddingLeft: `${8 + Math.min(depth, 8) * 12}px` }}
                onClick={() => handleSelectNode(node.name, matId)}
                title={`${node.name} (${kindLabel}${matId !== null ? `, mat #${matId}` : ''})`}
              >
                <span className="outliner-kind-tag" data-kind={kindLabel}>
                  {kindLabel}
                </span>
                <span className="outliner-node-name">{node.name}</span>
                {!node.active && <span className="outliner-flag">OFF</span>}
              </button>
            );
          })}
        </div>
      ) : isEdit && kn5Encrypted ? (
        <p className="empty-hint">
          Base KN5 geometry ({existingBundle?.trackId}) is encrypted (KN5ENC). Additive overlay
          objects placed below will still compile into overlay.kn5.
        </p>
      ) : isEdit ? (
        <p className="empty-hint">
          Import an existing AC track (.zip / .kn5 / folder) to inspect its KN5 scene tree, or
          place AC objects in the viewport.
        </p>
      ) : (
        <div className="outliner-tree" role="tree" aria-label="Create Track Objects">
          <div className="outliner-group-label">Create Track: {project.id}</div>
          {placedCreateObjects.length > 0 ? (
            placedCreateObjects.map((obj) => {
              const testId = `outliner-node-${obj.name}`;
              const emit = !emittedTestIds.has(testId);
              if (emit) emittedTestIds.add(testId);
              return (
                <button
                  key={obj.id}
                  type="button"
                  data-testid={emit ? testId : undefined}
                  data-selected={selectedSceneNodeName === obj.name ? 'true' : 'false'}
                  className="outliner-row"
                  onClick={() => handleSelectNode(obj.name, null)}
                >
                  <span className="outliner-kind-tag" data-kind="OVL">
                    AC
                  </span>
                  <span className="outliner-node-name">{obj.name}</span>
                </button>
              );
            })
          ) : (
            <p className="empty-hint">
              Import an existing AC track (.zip / .kn5 / folder) to inspect its KN5 scene tree, or
              place AC objects in the viewport.
            </p>
          )}
        </div>
      )}

      {isEdit && overlayObjects.length > 0 && (
        <div className="outliner-overlay-section">
          <div className="outliner-group-label">
            Overlay Objects ({overlayObjects.length})
          </div>
          <div className="outliner-tree">
            {overlayObjects.map((ov) => {
              const baseTestId = `outliner-node-${ov.name}`;
              let testId = baseTestId;
              if (emittedTestIds.has(testId)) {
                testId = `${baseTestId}-overlay`;
                let suffix = 2;
                while (emittedTestIds.has(testId)) {
                  testId = `${baseTestId}-overlay-${suffix}`;
                  suffix += 1;
                }
              }
              emittedTestIds.add(testId);
              return (
                <div key={ov.id} className="outliner-overlay-row">
                  <button
                    type="button"
                    data-testid={testId}
                    data-selected={selectedSceneNodeName === ov.name ? 'true' : 'false'}
                    className="outliner-row"
                    onClick={() => handleSelectNode(ov.name, null)}
                  >
                    <span className="outliner-kind-tag" data-kind="OVL">
                      OVL
                    </span>
                    <span className="outliner-node-name">{ov.name}</span>
                  </button>
                  <button
                    type="button"
                    className="studio-btn studio-btn--compact studio-btn--danger"
                    onClick={() => handleRemoveOverlay(ov.id)}
                    title={`Remove overlay object ${ov.name}`}
                  >
                    ×
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
};
