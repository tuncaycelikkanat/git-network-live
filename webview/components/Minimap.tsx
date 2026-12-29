import { memo } from 'preact/compat';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { JSX } from 'preact';
import { clampViewport, verticalScale, type GraphLayout } from '../../src/graphLayout';
import type { Viewport } from '../../src/types';
import { getGraphPalette, type GraphPalette } from '../theme';
import { clamp } from '../utils';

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

const PAD_X = 32;
const PAD_Y = 18;

/** Part of the graph that the minimap covers. Its two axes scale separately, so long histories fill the strip. */
function extent(layout: GraphLayout) {
  return {
    width: Math.max(layout.width, 320) + PAD_X * 2,
    height: Math.max(layout.height, 120) + PAD_Y * 2,
  };
}

/** Redraws only when the graph, the theme or the size changes. Panning moves the frame above it. */
const Overview = memo(function Overview({ layout, dark }: { layout: GraphLayout; dark: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const update = () => {
      const { width, height } = canvas.getBoundingClientRect();
      setSize((old) => (old.width === width && old.height === height ? old : { width, height }));
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(canvas);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas || size.width === 0 || size.height === 0) return;
    const ratio = window.devicePixelRatio || 1;
    canvas.width = Math.round(size.width * ratio);
    canvas.height = Math.round(size.height * ratio);
    const context = canvas.getContext('2d');
    if (!context) return;
    const area = extent(layout);
    const scaleX = size.width / area.width;
    const scaleY = size.height / area.height;
    context.scale(ratio, ratio);

    const lines = new Map<string, number[][]>();
    for (const edge of layout.edges) {
      const color = dark ? edge.color : edge.colorLight;
      const group = lines.get(color);
      if (group) group.push(edge.points);
      else lines.set(color, [edge.points]);
    }
    context.globalAlpha = 0.75;
    for (const [color, routes] of lines) {
      context.strokeStyle = color;
      context.beginPath();
      for (const points of routes) {
        for (let i = 0; i < points.length; i += 2) {
          const x = (points[i] + PAD_X) * scaleX;
          const y = (points[i + 1] + PAD_Y) * scaleY;
          if (i === 0) context.moveTo(x, y);
          else context.lineTo(x, y);
        }
      }
      context.stroke();
    }
    context.globalAlpha = 1;
    // Dots only help while they do not merge into the lines.
    if (layout.nodes.size * 3 < size.width) {
      for (const node of layout.nodes.values()) {
        context.fillStyle = dark ? node.color : node.colorLight;
        context.fillRect((node.x + PAD_X) * scaleX - 1.25, (node.y + PAD_Y) * scaleY - 1.25, 2.5, 2.5);
      }
    }
  }, [layout, dark, size]);

  return <canvas ref={ref} className="minimap-bitmap" />;
});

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
  const area = extent(layout);
  const { x, y, k } = viewport;
  const ky = verticalScale(k);

  const updateFromEvent = (event: JSX.TargetedPointerEvent<SVGSVGElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    if (box.width === 0 || box.height === 0) return;
    const pointX = clamp((event.clientX - box.left) / box.width, 0, 1) * area.width - PAD_X;
    const pointY = clamp((event.clientY - box.top) / box.height, 0, 1) * area.height - PAD_Y;
    onViewportChange(
      clampViewport({ x: viewSize.width / 2 - pointX * k, y: viewSize.height / 2 - pointY * ky, k }, layout, viewSize),
    );
  };

  const percent = (value: number) => `${clamp(value, -0.05, 1.05) * 100}%`;
  const left = (-x / k + PAD_X) / area.width;
  const top = (-y / ky + PAD_Y) / area.height;
  const right = left + viewSize.width / k / area.width;
  const bottom = top + viewSize.height / ky / area.height;

  return (
    <div className="minimap" role="region" aria-label="Graph minimap">
      <Overview layout={layout} dark={dark} />
      <svg
        className="minimap-svg"
        aria-hidden="true"
        onPointerDown={(event) => {
          dragging.current = true;
          try {
            event.currentTarget.setPointerCapture(event.pointerId);
          } catch {
            // Without capture the press itself still moves the view.
          }
          updateFromEvent(event);
        }}
        onPointerMove={(event) => {
          if (dragging.current) updateFromEvent(event);
        }}
        onPointerUp={(event) => {
          dragging.current = false;
          try {
            event.currentTarget.releasePointerCapture(event.pointerId);
          } catch {
            // The pointer was never captured.
          }
        }}
        onPointerCancel={() => {
          dragging.current = false;
        }}
      >
        <rect
          x={percent(left)}
          y={percent(top)}
          width={percent(Math.max(0.004, clamp(right, -0.05, 1.05) - clamp(left, -0.05, 1.05)))}
          height={percent(Math.max(0.06, clamp(bottom, -0.05, 1.05) - clamp(top, -0.05, 1.05)))}
          fill={palette.minimapViewportFill}
          stroke={palette.accent}
          pointer-events="none"
        />
      </svg>
      <span className="minimap-meta">
        {loadedCommits !== undefined && totalCommits !== undefined
          ? `${loadedCommits}/${totalCommits} · ${Math.round(k * 100)}%`
          : `${Math.round(k * 100)}%`}
      </span>
    </div>
  );
});
