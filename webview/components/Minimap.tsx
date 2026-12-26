import { useRef } from 'preact/hooks';
import type { GraphLayout } from '../../src/graphLayout';
import type { Viewport } from '../../src/types';
import { clamp } from '../utils';

interface MinimapProps {
  layout: GraphLayout;
  viewport: Viewport;
  viewSize: { width: number; height: number };
  onViewportChange: (viewport: Viewport) => void;
}

export function Minimap({ layout, viewport, viewSize, onViewportChange }: MinimapProps) {
  const dragging = useRef(false);
  const width = 1000;
  const height = 170;

  const world = {
    x: -viewport.x / viewport.k,
    y: -viewport.y / viewport.k,
    width: viewSize.width / viewport.k,
    height: viewSize.height / viewport.k,
  };

  const rect = {
    x: (world.x / (layout.width || 1)) * width,
    y: (world.y / (layout.height || 1)) * height,
    width: (world.width / (layout.width || 1)) * width,
    height: (world.height / (layout.height || 1)) * height,
  };

  const updateFromEvent = (event: { clientX: number; clientY: number; currentTarget: SVGSVGElement }) => {
    const box = event.currentTarget.getBoundingClientRect();
    if (box.width === 0 || box.height === 0) return;
    const fx = clamp((event.clientX - box.left) / box.width, 0, 1);
    const fy = clamp((event.clientY - box.top) / box.height, 0, 1);
    const pointX = fx * layout.width;
    const pointY = fy * layout.height;
    const next = {
      x: viewSize.width / 2 - pointX * viewport.k,
      y: viewSize.height / 2 - pointY * viewport.k,
      k: viewport.k,
    };
    onViewportChange(next);
  };

  return (
    <div className="minimap">
      <div className="minimap-label">Minimap</div>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        preserveAspectRatio="none"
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
        <rect width="100%" height="100%" fill="transparent" />
        {layout.edges.map((edge) => {
          const from = layout.nodes.get(edge.from);
          const to = layout.nodes.get(edge.to);
          if (!from || !to) return null;
          return (
            <line
              key={`${edge.from}-${edge.to}`}
              x1={(from.x / (layout.width || 1)) * width}
              y1={(from.y / (layout.height || 1)) * height}
              x2={(to.x / (layout.width || 1)) * width}
              y2={(to.y / (layout.height || 1)) * height}
              stroke={edge.color}
              stroke-width="1.4"
              opacity="0.55"
            />
          );
        })}
        {Array.from(layout.nodes.values()).map((node) => (
          <circle
            key={node.sha}
            cx={(node.x / (layout.width || 1)) * width}
            cy={(node.y / (layout.height || 1)) * height}
            r={2.4}
            fill={node.color}
            opacity={0.95}
          />
        ))}
        <rect
          x={rect.x}
          y={rect.y}
          width={Math.max(4, rect.width)}
          height={Math.max(4, rect.height)}
          fill="rgba(88, 166, 255, 0.14)"
          stroke="#58a6ff"
          stroke-width="1.5"
          pointer-events="none"
        />
      </svg>
    </div>
  );
}
