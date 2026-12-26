import { useRef } from 'preact/hooks';
import type { GraphLayout } from '../../src/graphLayout';
import type { Viewport } from '../../src/types';
import { clamp } from '../utils';

interface MinimapProps {
  layout: GraphLayout;
  viewport: Viewport;
  viewSize: { width: number; height: number };
  dark?: boolean;
  loadedCommits?: number;
  totalCommits?: number;
  onViewportChange: (viewport: Viewport) => void;
}

export function Minimap({
  layout,
  viewport,
  viewSize,
  dark = true,
  loadedCommits,
  totalCommits,
  onViewportChange,
}: MinimapProps) {
  const dragging = useRef(false);
  const padX = 32;
  const padY = 20;
  const vbX = -padX;
  const vbY = -padY;
  const vbW = Math.max(layout.width, 320) + padX * 2;
  const vbH = Math.max(layout.height, 120) + padY * 2;

  const world = {
    x: -viewport.x / viewport.k,
    y: -viewport.y / viewport.k,
    width: viewSize.width / viewport.k,
    height: viewSize.height / viewport.k,
  };

  const clientToWorld = (event: { clientX: number; clientY: number; currentTarget: SVGSVGElement }) => {
    const svg = event.currentTarget;
    const box = svg.getBoundingClientRect();
    if (box.width === 0 || box.height === 0) return null;

    // Account for preserveAspectRatio="xMidYMid meet" letterboxing.
    const scale = Math.min(box.width / vbW, box.height / vbH);
    const renderedW = vbW * scale;
    const renderedH = vbH * scale;
    const offsetX = (box.width - renderedW) / 2;
    const offsetY = (box.height - renderedH) / 2;

    const fx = clamp((event.clientX - box.left - offsetX) / renderedW, 0, 1);
    const fy = clamp((event.clientY - box.top - offsetY) / renderedH, 0, 1);
    return {
      x: vbX + fx * vbW,
      y: vbY + fy * vbH,
    };
  };

  const updateFromEvent = (event: { clientX: number; clientY: number; currentTarget: SVGSVGElement }) => {
    const point = clientToWorld(event);
    if (!point) return;
    onViewportChange({
      x: viewSize.width / 2 - point.x * viewport.k,
      y: viewSize.height / 2 - point.y * viewport.k,
      k: viewport.k,
    });
  };

  const railGuide = dark ? 'rgba(240, 246, 252, 0.06)' : 'rgba(31, 35, 40, 0.07)';
  const vpFill = dark ? 'rgba(88, 166, 255, 0.14)' : 'rgba(9, 105, 218, 0.12)';
  const vpStroke = dark ? '#58a6ff' : '#0969da';

  return (
    <div className="minimap">
      <div className="minimap-header">
        <span className="minimap-label">Minimap</span>
        <span className="minimap-meta">
          {loadedCommits !== undefined && totalCommits !== undefined
            ? `${loadedCommits}/${totalCommits} commits`
            : `${layout.nodes.size} commits`}{' '}
          · {Math.round(viewport.k * 100)}%
        </span>
      </div>
      <svg
        viewBox={`${vbX} ${vbY} ${vbW} ${vbH}`}
        preserveAspectRatio="xMidYMid meet"
        className="minimap-svg"
        onPointerDown={(event) => {
          dragging.current = true;
          try {
            event.currentTarget.setPointerCapture(event.pointerId);
          } catch {
            // Synthetic/pointerless events still need the click to apply.
          }
          updateFromEvent(event as unknown as { clientX: number; clientY: number; currentTarget: SVGSVGElement });
        }}
        onPointerMove={(event) => {
          if (!dragging.current) return;
          updateFromEvent(event as unknown as { clientX: number; clientY: number; currentTarget: SVGSVGElement });
        }}
        onPointerUp={(event) => {
          dragging.current = false;
          try {
            event.currentTarget.releasePointerCapture(event.pointerId);
          } catch {
            // Ignore releases for pointers that were never captured.
          }
        }}
        onClick={(event) => {
          updateFromEvent(event as unknown as { clientX: number; clientY: number; currentTarget: SVGSVGElement });
        }}
        onPointerCancel={() => {
          dragging.current = false;
        }}
      >
        <rect x={vbX} y={vbY} width={vbW} height={vbH} fill="transparent" />

        {layout.rails.map((rail) => (
          <line
            key={`mr-${rail.index}`}
            x1={0}
            y1={rail.y}
            x2={Math.max(layout.width, 320)}
            y2={rail.y}
            stroke={railGuide}
            stroke-width="1"
          />
        ))}

        {layout.edges.map((edge) => (
          <path
            key={`${edge.from}-${edge.to}`}
            d={edge.path}
            fill="none"
            stroke={dark ? edge.color : edge.colorLight}
            stroke-width="2.5"
            stroke-linecap="round"
            stroke-linejoin="round"
            opacity="0.72"
          />
        ))}

        {Array.from(layout.nodes.values()).map((node) => (
          <circle
            key={node.sha}
            cx={node.x}
            cy={node.y}
            r={node.isMerge ? 5.5 : 4}
            fill={dark ? node.color : node.colorLight}
            opacity="0.95"
          />
        ))}

        <rect
          x={world.x}
          y={world.y}
          width={Math.max(18, world.width)}
          height={Math.max(18, world.height)}
          rx="6"
          fill={vpFill}
          stroke={vpStroke}
          stroke-width="2.2"
          vector-effect="non-scaling-stroke"
          pointer-events="none"
        />
      </svg>
    </div>
  );
}
