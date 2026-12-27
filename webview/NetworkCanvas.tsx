import { memo } from 'preact/compat';
import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { JSX } from 'preact';
import type { GraphLayout, LayoutNode } from '../src/graphLayout';
import type { Viewport } from '../src/types';
import type { LabelMode } from './components/Toolbar';
import { MinusIcon, PlusIcon } from './components/Icons';
import { estimateBadgeLength, getGraphPalette, GRAPH_FONT_FAMILY, type GraphPalette } from './theme';
import { clamp, clampViewportToBounds, initials } from './utils';

interface NetworkCanvasProps {
  layout: GraphLayout;
  viewport: Viewport;
  onViewportChange: (viewport: Viewport) => void;
  selectedSha: string | null;
  compareA: string | null;
  compareB: string | null;
  highlightedAuthor?: string | null;
  labelMode?: LabelMode;
  showTags?: boolean;
  dark?: boolean;
  palette?: GraphPalette;
  onHover: (sha: string | null, x: number, y: number) => void;
  onSelect: (sha: string, metaKey: boolean) => void;
  onContextMenu: (sha: string, x: number, y: number) => void;
  hasMore: boolean;
  loadingMore: boolean;
  onLoadMore: () => void;
  onResetFilters?: () => void;
  hasActiveFilters?: boolean;
  onSizeChange: (size: { width: number; height: number }) => void;
  focusToken: number;
  focusTarget?: { sha: string; seq: number } | null;
  fitToken: number;
  fullscreen: boolean;
  loadMoreStep?: number;
}

export const NetworkCanvas = memo(function NetworkCanvas({
  layout,
  viewport,
  onViewportChange,
  selectedSha,
  compareA,
  compareB,
  highlightedAuthor = null,
  labelMode = 'on',
  showTags = true,
  dark = true,
  palette: customPalette,
  onHover,
  onSelect,
  onContextMenu,
  hasMore,
  loadingMore,
  onLoadMore,
  onResetFilters,
  hasActiveFilters = false,
  onSizeChange,
  focusToken,
  focusTarget = null,
  fitToken = 0,
  fullscreen,
  loadMoreStep = 250,
}: NetworkCanvasProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);
  const [size, setSize] = useState({ width: 900, height: 600 });
  const [dragging, setDragging] = useState(false);
  const [hoveredSha, setHoveredSha] = useState<string | null>(null);

  const palette = customPalette ?? getGraphPalette(dark);
  const didInitialFitRef = useRef(false);
  const lastLayoutKeyRef = useRef('');
  const lastFullscreenRef = useRef(fullscreen);
  const lastFocusTokenRef = useRef(focusToken);
  const lastFocusTargetSeqRef = useRef(0);

  const applyFit = useCallback(() => {
    const padding = 48;
    const k = clamp(
      Math.min((size.width - padding * 2) / (layout.width || 1), (size.height - padding * 2) / (layout.height || 1)),
      0.2,
      2.2,
    );
    onViewportChange({
      x: (size.width - (layout.width || 1) * k) / 2,
      y: Math.max(18, (size.height - (layout.height || 1) * k) / 2),
      k,
    });
  }, [layout, size, onViewportChange]);

  useEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    const update = () => {
      const rect = element.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) setSize({ width: rect.width, height: rect.height });
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    onSizeChange(size);
  }, [size, onSizeChange]);

  useEffect(() => {
    if (fitToken === 0) return;
    if (layout.nodes.size === 0) return;
    didInitialFitRef.current = true;
    applyFit();
  }, [fitToken]);

  useEffect(() => {
    if (size.width === 0 || size.height === 0) return;
    if (layout.nodes.size === 0) return;
    const layoutKey = layout.mode;
    const modeChanged = lastLayoutKeyRef.current !== '' && lastLayoutKeyRef.current !== layoutKey;
    const fullscreenChanged = lastFullscreenRef.current !== fullscreen;
    lastLayoutKeyRef.current = layoutKey;
    lastFullscreenRef.current = fullscreen;

    if (!didInitialFitRef.current || modeChanged || fullscreenChanged) {
      didInitialFitRef.current = true;
      const timer = window.setTimeout(() => applyFit(), 60);
      return () => window.clearTimeout(timer);
    }
    return undefined;
  }, [fullscreen, layout.mode, layout.nodes.size, size, applyFit]);

  const clampViewport = useCallback(
    (next: Viewport): Viewport => clampViewportToBounds(next, { width: layout.width, height: layout.height }, size, 48),
    [layout.width, layout.height, size],
  );

  useEffect(() => {
    if (focusToken === 0 || focusToken === lastFocusTokenRef.current) return;
    lastFocusTokenRef.current = focusToken;
    const nodes = Array.from(layout.nodes.values());
    if (nodes.length === 0) return;
    const latest = nodes.reduce((best, node) => (node.date >= best.date ? node : best));
    const k = 1;
    const x = size.width - 140 - latest.x;
    const y = size.height / 2 - latest.y;
    onViewportChange(clampViewport({ x, y, k }));
  }, [focusToken]);

  useEffect(() => {
    if (!focusTarget || focusTarget.seq === lastFocusTargetSeqRef.current) return;
    lastFocusTargetSeqRef.current = focusTarget.seq;
    const node = layout.nodes.get(focusTarget.sha);
    if (!node) return;
    const k = Math.max(viewport.k, 1);
    const x = size.width / 2 - node.x * k;
    const y = size.height / 2 - node.y * k;
    onViewportChange(clampViewport({ x, y, k }));
  }, [focusTarget]);

  const visible = useMemo(
    () => ({
      x: -viewport.x / viewport.k,
      y: -viewport.y / viewport.k,
      width: size.width / viewport.k,
      height: size.height / viewport.k,
    }),
    [viewport, size],
  );

  const isVisible = useCallback(
    (node: LayoutNode) =>
      node.x + 80 >= visible.x &&
      node.x - 80 <= visible.x + visible.width &&
      node.y + 220 >= visible.y &&
      node.y - 220 <= visible.y + visible.height,
    [visible],
  );

  const visibleNodes = useMemo(() => Array.from(layout.nodes.values()).filter(isVisible), [layout, isVisible]);

  // AABB intersection ensures long straight/merge/fork edges stay visible even when both endpoints are offscreen.
  const visibleEdges = useMemo(() => {
    const visLeft = visible.x - 32;
    const visRight = visible.x + visible.width + 32;
    const visTop = visible.y - 32;
    const visBottom = visible.y + visible.height + 32;
    return layout.edges.filter((edge) => {
      const from = layout.nodes.get(edge.from);
      const to = layout.nodes.get(edge.to);
      if (!from || !to) return false;
      const minX = Math.min(from.x, to.x);
      const maxX = Math.max(from.x, to.x);
      const minY = Math.min(from.y, to.y);
      const maxY = Math.max(from.y, to.y);
      return maxX >= visLeft && minX <= visRight && maxY >= visTop && minY <= visBottom;
    });
  }, [layout, visible]);

  const markerIds = useMemo(() => {
    const ids = new Map<string, number>();
    for (const edge of layout.edges) {
      const color = dark ? edge.color : edge.colorLight;
      if (!ids.has(color)) ids.set(color, ids.size);
    }
    return ids;
  }, [layout, dark]);

  const showInitials = viewport.k >= 0.72;

  const handlePointerDown = (event: JSX.TargetedPointerEvent<HTMLDivElement>) => {
    const target = event.target as Element;
    if (target.closest('[data-node], .canvas-tools, .canvas-footer, button')) return;
    dragRef.current = {
      startX: event.clientX,
      startY: event.clientY,
      origX: viewport.x,
      origY: viewport.y,
    };
    setDragging(true);
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Fall through to coordinate deltas; capture is an optimisation.
    }
  };

  const handlePointerMove = (event: JSX.TargetedPointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    onViewportChange(
      clampViewport({
        x: dragRef.current.origX + (event.clientX - dragRef.current.startX),
        y: dragRef.current.origY + (event.clientY - dragRef.current.startY),
        k: viewport.k,
      }),
    );
  };

  const endDrag = (event: JSX.TargetedPointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    dragRef.current = null;
    setDragging(false);
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // Ignore releases for pointers that were never captured.
    }
  };

  const handleWheel = (event: JSX.TargetedWheelEvent<HTMLDivElement>) => {
    event.preventDefault();
    const element = containerRef.current;
    if (!element) return;
    const rect = element.getBoundingClientRect();
    const px = event.clientX - rect.left;
    const py = event.clientY - rect.top;
    const factor = Math.exp(-event.deltaY * 0.0015);
    const k = clamp(viewport.k * factor, 0.2, 4);
    const worldX = (px - viewport.x) / viewport.k;
    const worldY = (py - viewport.y) / viewport.k;
    onViewportChange(clampViewport({ x: px - worldX * k, y: py - worldY * k, k }));
  };

  const zoomAt = (factor: number) => {
    const k = clamp(viewport.k * factor, 0.2, 4);
    const cx = size.width / 2;
    const cy = size.height / 2;
    const worldX = (cx - viewport.x) / viewport.k;
    const worldY = (cy - viewport.y) / viewport.k;
    onViewportChange(clampViewport({ x: cx - worldX * k, y: cy - worldY * k, k }));
  };

  const guideX1 = visible.x - 100;
  const guideX2 = visible.x + visible.width + 100;

  return (
    <div className="canvas-scroll">
      <div
        ref={containerRef}
        className="canvas-viewport"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onWheel={handleWheel}
        style={{ cursor: dragging ? 'grabbing' : 'grab' }}
      >
        <svg
          width={size.width}
          height={size.height}
          viewBox={`${visible.x} ${visible.y} ${visible.width} ${visible.height}`}
          className="network-svg"
          font-family={GRAPH_FONT_FAMILY}
          role="img"
          aria-label="Git commit network graph"
        >
          <defs>
            {Array.from(markerIds.entries()).map(([color, index]) => (
              <marker
                key={color}
                id={`arrow-${index}`}
                viewBox="0 0 8 8"
                refX="7"
                refY="4"
                markerWidth="8"
                markerHeight="8"
                markerUnits="userSpaceOnUse"
                orient="auto"
              >
                <path d="M 0 1 L 7 4 L 0 7 z" fill={color} />
              </marker>
            ))}
          </defs>

          {layout.mode === 'author'
            ? layout.lanes.map((lane) => {
                const yStart = lane.yStart ?? lane.index * layout.laneHeight;
                const bandH = lane.height ?? layout.laneHeight;
                return (
                  <g key={`band-${lane.key}`}>
                    {lane.index % 2 === 1 && (
                      <rect x={guideX1} y={yStart} width={guideX2 - guideX1} height={bandH} fill={palette.bandEven} />
                    )}
                    <line
                      x1={guideX1}
                      y1={yStart + bandH}
                      x2={guideX2}
                      y2={yStart + bandH}
                      stroke={palette.railGuide}
                      stroke-width="1"
                    />
                  </g>
                );
              })
            : layout.rails.map((rail) => (
                <line
                  key={`rail-${rail.index}`}
                  x1={guideX1}
                  y1={rail.y}
                  x2={guideX2}
                  y2={rail.y}
                  stroke={palette.railGuide}
                  stroke-width="1"
                  stroke-dasharray="2 6"
                />
              ))}

          {visibleEdges.map((edge) => {
            const color = dark ? edge.color : edge.colorLight;
            const index = markerIds.get(color) ?? 0;
            const fromNode = layout.nodes.get(edge.from);
            const toNode = layout.nodes.get(edge.to);
            const edgeDimmed =
              highlightedAuthor !== null &&
              fromNode?.laneKey !== highlightedAuthor &&
              toNode?.laneKey !== highlightedAuthor;
            return (
              <path
                key={`${edge.from}-${edge.to}-${index}`}
                d={edge.path}
                fill="none"
                stroke={color}
                stroke-width={edge.kind === 'straight' ? 2 : 1.75}
                stroke-linecap="round"
                stroke-linejoin="round"
                opacity={edgeDimmed ? 0.14 : 0.88}
                marker-end={`url(#arrow-${index})`}
                style={{ transition: 'opacity 140ms ease' }}
              />
            );
          })}

          {visibleNodes.map((node) => {
            const isSelected = selectedSha === node.sha;
            const isCompare = node.sha === compareA || node.sha === compareB;
            const isDimmed = highlightedAuthor !== null && node.laneKey !== highlightedAuthor;
            const isHighlighted = highlightedAuthor !== null && node.laneKey === highlightedAuthor;
            const authorColor = dark ? node.color : node.colorLight;
            const railColor = dark ? node.railColor : node.railColorLight;
            const ring = isSelected ? palette.selectedRing : isCompare ? palette.compareRing : null;
            const useLargeNode = showInitials || isSelected || isCompare || isHighlighted;
            const nodeRadius = useLargeNode ? 10 : 5.5;

            return (
              <g
                key={node.sha}
                data-node={node.sha}
                transform={`translate(${node.x},${node.y})`}
                opacity={isDimmed ? 0.18 : 1}
                style={{ cursor: 'pointer', transition: 'opacity 140ms ease' }}
                onMouseOver={(event) => {
                  setHoveredSha(node.sha);
                  onHover(node.sha, event.clientX, event.clientY);
                }}
                onMouseOut={() => {
                  setHoveredSha(null);
                  onHover(null, 0, 0);
                }}
                onClick={(event) => {
                  event.stopPropagation();
                  onSelect(node.sha, event.metaKey || event.ctrlKey);
                }}
                onContextMenu={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  onContextMenu(node.sha, event.clientX, event.clientY);
                }}
              >
                {ring && (
                  <circle
                    r={nodeRadius + 3.5}
                    fill="none"
                    stroke={ring}
                    stroke-width="1.5"
                    stroke-dasharray={isCompare && !isSelected ? '3 2' : undefined}
                  />
                )}

                {useLargeNode ? (
                  <>
                    <circle
                      r={nodeRadius}
                      fill={palette.bg}
                      stroke={authorColor}
                      stroke-width={node.isMerge ? 2.5 : 1.75}
                    />
                    {node.isMerge && (
                      <circle r={nodeRadius - 2.6} fill="none" stroke={authorColor} stroke-width="0.9" opacity="0.55" />
                    )}
                    <text
                      x="0"
                      y="0"
                      text-anchor="middle"
                      dominant-baseline="central"
                      font-size="8"
                      font-weight="600"
                      fill={palette.fgStrong}
                      pointer-events="none"
                    >
                      {initials(node.authorName)}
                    </text>
                  </>
                ) : (
                  <circle
                    r={nodeRadius}
                    fill={node.isMerge ? palette.bg : authorColor}
                    stroke={node.isMerge ? authorColor : palette.bg}
                    stroke-width={node.isMerge ? 2 : 1.5}
                  />
                )}

                {(() => {
                  const displayRefs = showTags ? node.refs : node.refs.filter((ref) => node.refKinds?.[ref] !== 'tag');
                  if (displayRefs.length === 0 || labelMode === 'off') return null;

                  const hangUp = layout.mode === 'branch' && node.railIndex === 0;

                  if (labelMode === 'hover') {
                    const hasTag = displayRefs.some((ref) => node.refKinds?.[ref] === 'tag');
                    const pipY = hangUp ? -(nodeRadius + 6) : nodeRadius + 6;
                    return (
                      <g>
                        {hasTag ? (
                          <path
                            d={`M 0 ${pipY - 3} L 3 ${pipY} L 0 ${pipY + 3} L -3 ${pipY} Z`}
                            fill={palette.tagStroke}
                          />
                        ) : (
                          <circle cx="0" cy={pipY} r="2.75" fill={railColor} />
                        )}
                      </g>
                    );
                  }

                  return (
                    <>
                      {displayRefs.slice(0, 2).map((ref, index) => {
                        const isTag = node.refKinds?.[ref] === 'tag';
                        const { display, pillLength } = estimateBadgeLength(ref);
                        const offsetX = displayRefs.length > 1 ? (index === 0 ? -11 : 11) : 0;
                        const fill = isTag ? palette.tagBg : palette.badgeBg;
                        const stroke = isTag ? palette.tagStroke : palette.badgeStroke;
                        const fg = isTag ? palette.tagFg : palette.badgeFg;

                        if (hangUp) {
                          const anchorY = -(nodeRadius + 6);
                          const midY = -(pillLength / 2);
                          return (
                            <g key={`${ref}-${index}`} transform={`translate(${offsetX}, ${anchorY})`}>
                              <title>{isTag ? `Tag: ${ref}` : ref}</title>
                              <line x1="0" y1="6" x2="0" y2="0" stroke={isTag ? stroke : railColor} stroke-width="1" />
                              <rect
                                x="-8"
                                y={-pillLength}
                                width="16"
                                height={pillLength}
                                rx="4"
                                fill={fill}
                                stroke={stroke}
                                stroke-width="1"
                              />
                              <text
                                x="0"
                                y={midY}
                                text-anchor="middle"
                                dominant-baseline="central"
                                font-size="9"
                                font-weight="500"
                                fill={fg}
                                transform={`rotate(90, 0, ${midY})`}
                                pointer-events="none"
                              >
                                {display}
                              </text>
                            </g>
                          );
                        }

                        const topY = nodeRadius + 6;
                        return (
                          <g key={`${ref}-${index}`} transform={`translate(${offsetX}, ${topY})`}>
                            <title>{isTag ? `Tag: ${ref}` : ref}</title>
                            <line x1="0" y1="-6" x2="0" y2="0" stroke={isTag ? stroke : railColor} stroke-width="1" />
                            <rect
                              x="-8"
                              y="0"
                              width="16"
                              height={pillLength}
                              rx="4"
                              fill={fill}
                              stroke={stroke}
                              stroke-width="1"
                            />
                            <text
                              x="0"
                              y={pillLength / 2}
                              text-anchor="middle"
                              dominant-baseline="central"
                              font-size="9"
                              font-weight="500"
                              fill={fg}
                              transform={`rotate(90, 0, ${pillLength / 2})`}
                              pointer-events="none"
                            >
                              {display}
                            </text>
                          </g>
                        );
                      })}
                      {displayRefs.length > 2 && (
                        <g
                          transform={`translate(0, ${
                            hangUp
                              ? -(
                                  nodeRadius +
                                  6 +
                                  Math.max(...displayRefs.slice(0, 2).map((r) => estimateBadgeLength(r).pillLength)) +
                                  18
                                )
                              : nodeRadius +
                                6 +
                                Math.max(...displayRefs.slice(0, 2).map((r) => estimateBadgeLength(r).pillLength)) +
                                4
                          })`}
                        >
                          <title>{displayRefs.slice(2).join(', ')}</title>
                          <rect
                            x="-10"
                            y="0"
                            width="20"
                            height="14"
                            rx="4"
                            fill={palette.badgeBg}
                            stroke={palette.badgeStroke}
                          />
                          <text
                            x="0"
                            y="7"
                            text-anchor="middle"
                            dominant-baseline="central"
                            font-size="8.5"
                            font-weight="500"
                            fill={palette.badgeFg}
                            pointer-events="none"
                          >
                            +{displayRefs.length - 2}
                          </text>
                        </g>
                      )}
                    </>
                  );
                })()}
              </g>
            );
          })}

          {labelMode === 'hover' &&
            hoveredSha &&
            (() => {
              const node = layout.nodes.get(hoveredSha);
              if (!node) return null;
              const displayRefs = showTags ? node.refs : node.refs.filter((ref) => node.refKinds?.[ref] !== 'tag');
              if (displayRefs.length === 0) return null;
              const hangUp = layout.mode === 'branch' && node.railIndex === 0;
              const nodeRadius = showInitials || selectedSha === node.sha ? 10 : 5.5;
              return (
                <g pointer-events="none">
                  {displayRefs.slice(0, 4).map((ref, index) => {
                    const isTag = node.refKinds?.[ref] === 'tag';
                    const { display, pillLength } = estimateBadgeLength(ref);
                    const rawX = node.x;
                    const minX = visible.x + pillLength / 2 + 8;
                    const maxX = visible.x + visible.width - pillLength / 2 - 8;
                    const clampedX = minX <= maxX ? clamp(rawX, minX, maxX) : rawX;
                    const rawY =
                      node.y + (hangUp ? -(nodeRadius + 24) : nodeRadius + 18) + index * 20 * (hangUp ? -1 : 1);
                    const minY = visible.y + 12;
                    const maxY = visible.y + visible.height - 12;
                    const clampedY = minY <= maxY ? clamp(rawY, minY, maxY) : rawY;
                    const fill = isTag ? palette.tagBg : palette.badgeBg;
                    const stroke = isTag ? palette.tagStroke : palette.badgeStroke;
                    const fg = isTag ? palette.tagFg : palette.badgeFg;
                    return (
                      <g key={`hv-overlay-${ref}-${index}`} transform={`translate(${clampedX}, ${clampedY})`}>
                        <rect
                          x={-pillLength / 2}
                          y="-9"
                          width={pillLength}
                          height="18"
                          rx="4"
                          fill={fill}
                          stroke={stroke}
                        />
                        <text
                          x="0"
                          y="0"
                          text-anchor="middle"
                          dominant-baseline="central"
                          font-size="9.5"
                          font-weight="500"
                          fill={fg}
                        >
                          {display}
                        </text>
                      </g>
                    );
                  })}
                </g>
              );
            })()}
        </svg>

        <div
          className="canvas-tools"
          role="group"
          aria-label="Graph zoom"
          onPointerDown={(event) => event.stopPropagation()}
        >
          <button type="button" onClick={() => zoomAt(1 / 1.25)} aria-label="Zoom out" title="Zoom out">
            <MinusIcon />
          </button>
          <span className="canvas-tools-value">{Math.round(viewport.k * 100)}%</span>
          <button type="button" onClick={() => zoomAt(1.25)} aria-label="Zoom in" title="Zoom in">
            <PlusIcon />
          </button>
          <button type="button" onClick={applyFit} title="Fit graph to view">
            Fit
          </button>
        </div>

        {layout.nodes.size === 0 && (
          <div className="canvas-empty">
            <strong>{hasActiveFilters ? 'No matching commits' : 'No commits to display'}</strong>
            <span>
              {hasActiveFilters ? 'Try clearing your search or filters.' : 'This repository has no commits yet.'}
            </span>
            {hasActiveFilters && onResetFilters && (
              <button type="button" className="btn outline" onClick={onResetFilters}>
                Reset filters
              </button>
            )}
          </div>
        )}

        {hasMore && (
          <div className="canvas-footer" onPointerDown={(event) => event.stopPropagation()}>
            <button type="button" className="btn load-more-btn" onClick={onLoadMore} disabled={loadingMore}>
              {loadingMore ? 'Loading…' : `Load more (+${loadMoreStep})`}
            </button>
          </div>
        )}
      </div>
    </div>
  );
});
