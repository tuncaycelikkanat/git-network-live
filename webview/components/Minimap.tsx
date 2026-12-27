import { memo } from 'preact/compat';
import { useMemo, useRef } from 'preact/hooks';
import type { JSX } from 'preact';
import type { GraphLayout } from '../../src/graphLayout';
import type { Viewport } from '../../src/types';
import { getGraphPalette, type GraphPalette } from '../theme';
import { clamp, clampViewportToBounds } from '../utils';

interface MinimapProps {
  layout: GraphLayout;
  viewport: Viewport;
  viewSize: { width: number; height: number };
  dark?: boolean;
  palette?: GraphPalette;
  loadedCommits?: number;
  totalCommits?: number;
  onViewportChange: (viewport: Viewport) => void;
}

export const Minimap = memo(function Minimap({
  layout,
  viewport,
  viewSize,
  dark = true,
  palette: customPalette,
  loadedCommits,
  totalCommits,
  onViewportChange,
}: MinimapProps) {
  const dragging = useRef(false);
  const palette = customPalette ?? getGraphPalette(dark);
  const padX = 32;
  const padY = 18;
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

  const staticLayer = useMemo(() => {
    const nodes = Array.from(layout.nodes.values());
    return (
      <>
        {layout.rails.map((rail) => (
          <line
            key={`mr-${rail.index}`}
            x1={0}
            y1={rail.y}
            x2={Math.max(layout.width, 320)}
            y2={rail.y}
            stroke={palette.railGuide}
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

        {nodes.map((node) => (
          <circle
            key={node.sha}
            cx={node.x}
            cy={node.y}
            r={node.isMerge ? 5.5 : 4}
            fill={dark ? node.color : node.colorLight}
            opacity="0.95"
          />
        ))}
      </>
    );
  }, [layout, dark, palette.railGuide]);

  const updateFromEvent = (event: JSX.TargetedPointerEvent<SVGSVGElement>) => {
    const svg = event.currentTarget;
    const box = svg.getBoundingClientRect();
    if (box.width === 0 || box.height === 0) return;

    const scale = Math.min(box.width / vbW, box.height / vbH);
    const renderedW = vbW * scale;
    const renderedH = vbH * scale;
    const offsetX = (box.width - renderedW) / 2;
    const offsetY = (box.height - renderedH) / 2;

    const fx = clamp((event.clientX - box.left - offsetX) / renderedW, 0, 1);
    const fy = clamp((event.clientY - box.top - offsetY) / renderedH, 0, 1);
    const pointX = vbX + fx * vbW;
    const pointY = vbY + fy * vbH;

    onViewportChange(
      clampViewportToBounds(
        {
          x: viewSize.width / 2 - pointX * viewport.k,
          y: viewSize.height / 2 - pointY * viewport.k,
          k: viewport.k,
        },
        { width: layout.width, height: layout.height },
        viewSize,
        48,
      ),
    );
  };

  const countText =
    loadedCommits !== undefined && totalCommits !== undefined
      ? `${loadedCommits}/${totalCommits} · ${Math.round(viewport.k * 100)}%`
      : `${Math.round(viewport.k * 100)}%`;

  return (
    <div className="minimap" role="region" aria-label="Graph minimap">
      <svg
        viewBox={`${vbX} ${vbY} ${vbW} ${vbH}`}
        preserveAspectRatio="xMidYMid meet"
        className="minimap-svg"
        role="img"
        aria-label="Minimap overview"
        onPointerDown={(event) => {
          dragging.current = true;
          try {
            event.currentTarget.setPointerCapture(event.pointerId);
          } catch {
            // Synthetic/pointerless events still need the click to apply.
          }
          updateFromEvent(event);
        }}
        onPointerMove={(event) => {
          if (!dragging.current) return;
          updateFromEvent(event);
        }}
        onPointerUp={(event) => {
          dragging.current = false;
          try {
            event.currentTarget.releasePointerCapture(event.pointerId);
          } catch {
            // Ignore releases for pointers that were never captured.
          }
        }}
        onPointerCancel={() => {
          dragging.current = false;
        }}
      >
        <rect x={vbX} y={vbY} width={vbW} height={vbH} fill="transparent" />
        {staticLayer}
        <rect
          x={world.x}
          y={world.y}
          width={Math.max(18, world.width)}
          height={Math.max(18, world.height)}
          rx="4"
          fill={palette.minimapViewportFill}
          stroke={palette.accent}
          stroke-width="2"
          vector-effect="non-scaling-stroke"
          pointer-events="none"
        />
      </svg>
      <span className="minimap-meta">{countText}</span>
    </div>
  );
});
