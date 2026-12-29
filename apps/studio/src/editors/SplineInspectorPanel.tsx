import React from 'react';
import { DOMAIN_BOUNDS } from '../store/types';
import { selectSelectedNode, useStudioStore } from '../store/studioStore';
import { NumericInput } from './NumericInput';
import { PitLaneEditor } from './PitLaneEditor';
import { RangePainter } from './RangePainter';

export const SplineInspectorPanel: React.FC = () => {
  const project = useStudioStore((s) => s.project);
  const selectedNodeIndex = useStudioStore((s) => s.selectedNodeIndex);
  const selectedNode = useStudioStore(selectSelectedNode);

  const selectNode = useStudioStore((s) => s.selectNode);
  const updateNode = useStudioStore((s) => s.updateNode);
  const addNode = useStudioStore((s) => s.addNode);
  const deleteSelectedNode = useStudioStore((s) => s.deleteSelectedNode);
  const toggleClosedLoop = useStudioStore((s) => s.toggleClosedLoop);

  const nodes = project.mainSpline.nodes;
  const closed = project.mainSpline.closed;
  const minNodes = closed ? 3 : 2;
  const canDeleteNode = nodes.length > minNodes;

  return (
    <>
      <section className="inspector-section" aria-label="Track Spline Topology">
        <div className="inspector-section-header">
          <h3 className="inspector-section-title">Spline Topology</h3>
          <span className="inspector-badge">{nodes.length} nodes</span>
        </div>

        <div className="inspector-row">
          <span className="field-label">
            Mode: {closed ? 'Closed Circuit' : 'Point-to-Point (A→B)'}
          </span>
          <button
            type="button"
            data-testid="toggle-closed-loop"
            className="studio-btn studio-btn--compact"
            aria-pressed={closed ? 'true' : 'false'}
            data-active={closed ? 'true' : 'false'}
            onClick={toggleClosedLoop}
          >
            {closed ? 'Closed Loop' : 'Open A-to-B'}
          </button>
        </div>

        <div className="inspector-btn-row">
          <button
            type="button"
            data-testid="btn-add-node"
            className="studio-btn"
            onClick={addNode}
          >
            + Add Node
          </button>
          <button
            type="button"
            data-testid="btn-delete-node"
            className="studio-btn studio-btn--danger"
            disabled={!canDeleteNode}
            onClick={deleteSelectedNode}
            title={
              canDeleteNode
                ? 'Delete selected control node'
                : `Minimum ${minNodes} nodes required`
            }
          >
            Delete Node
          </button>
        </div>

        <div className="node-chip-strip" role="listbox" aria-label="Control Nodes">
          {nodes.map((node, index) => (
            <button
              key={node.id}
              type="button"
              role="option"
              aria-selected={index === selectedNodeIndex}
              data-selected={index === selectedNodeIndex ? 'true' : 'false'}
              className="node-chip"
              onClick={() => selectNode(index)}
            >
              #{index}
            </button>
          ))}
        </div>
      </section>

      <section className="inspector-section" aria-label="Selected Node Inspector">
        <div className="inspector-section-header">
          <h3 className="inspector-section-title">Node Inspector</h3>
          <span className="inspector-badge">
            #{selectedNodeIndex} {selectedNode?.id ?? ''}
          </span>
        </div>

        {selectedNode ? (
          <>
            <div className="inspector-field-grid inspector-field-grid--3">
              <div className="field-group">
                <label className="field-label" htmlFor="node-x">
                  X (m)
                </label>
                <NumericInput
                  id="node-x"
                  testId="node-inspector-x"
                  ariaLabel="Node X coordinate"
                  value={selectedNode.x}
                  min={DOMAIN_BOUNDS.coordXZ.min}
                  max={DOMAIN_BOUNDS.coordXZ.max}
                  step={1}
                  precision={2}
                  onCommit={(x) => updateNode(selectedNodeIndex, { x })}
                />
              </div>

              <div className="field-group">
                <label className="field-label" htmlFor="node-y">
                  Y Elev (m)
                </label>
                <NumericInput
                  id="node-y"
                  testId="node-inspector-y"
                  ariaLabel="Node Y elevation"
                  value={selectedNode.y}
                  min={DOMAIN_BOUNDS.coordY.min}
                  max={DOMAIN_BOUNDS.coordY.max}
                  step={0.5}
                  precision={2}
                  onCommit={(y) => updateNode(selectedNodeIndex, { y })}
                />
              </div>

              <div className="field-group">
                <label className="field-label" htmlFor="node-z">
                  Z (m)
                </label>
                <NumericInput
                  id="node-z"
                  testId="node-inspector-z"
                  ariaLabel="Node Z coordinate"
                  value={selectedNode.z}
                  min={DOMAIN_BOUNDS.coordXZ.min}
                  max={DOMAIN_BOUNDS.coordXZ.max}
                  step={1}
                  precision={2}
                  onCommit={(z) => updateNode(selectedNodeIndex, { z })}
                />
              </div>
            </div>

            <div className="inspector-field-grid">
              <div className="field-group">
                <label className="field-label" htmlFor="node-width">
                  Road Width (m)
                </label>
                <NumericInput
                  id="node-width"
                  testId="node-inspector-width"
                  ariaLabel="Node road width"
                  value={selectedNode.width}
                  min={DOMAIN_BOUNDS.width.min}
                  max={DOMAIN_BOUNDS.width.max}
                  step={0.5}
                  precision={2}
                  onCommit={(width) => updateNode(selectedNodeIndex, { width })}
                />
              </div>

              <div className="field-group">
                <label className="field-label" htmlFor="node-banking">
                  Banking (deg)
                </label>
                <NumericInput
                  id="node-banking"
                  testId="node-inspector-banking"
                  ariaLabel="Node road banking degrees"
                  value={selectedNode.bankingDeg}
                  min={DOMAIN_BOUNDS.bankingDeg.min}
                  max={DOMAIN_BOUNDS.bankingDeg.max}
                  step={0.5}
                  precision={2}
                  onCommit={(bankingDeg) => updateNode(selectedNodeIndex, { bankingDeg })}
                />
              </div>
            </div>
          </>
        ) : (
          <p className="empty-hint">Select a control node to inspect parameters.</p>
        )}
      </section>

      <PitLaneEditor />
      <RangePainter />
    </>
  );
};
