import { memo } from 'preact/compat';
import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { JSX } from 'preact';
import type { GraphLayout, LayoutNode } from '../src/graphLayout';
import type { Viewport } from '../src/types';
import type { LabelMode } from './components/Toolbar';
import { clamp, initials } from './utils';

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
  onHover: (sha: string | null, x: number, y: number) => void;
  onSelect: (sha: string, metaKey: boolean) => void;
  onContextMenu: (sha: string, x: number, y: number) => void;
  hasMore: boolean;
  loadingMore: boolean;
  loadedCommits: number;
  totalCommits: number;
  onLoadMore: () => void;
  onSizeChange: (size: { width: number; height: number }) => void;
  focusToken: number;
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
  onHover,
  onSelect,
  onContextMenu,
  hasMore,
  loadingMore,
  loadedCommits: _loadedCommits,
  totalCommits: _totalCommits,
  onLoadMore,
  onSizeChange,
  focusToken,
  fitToken = 0,
  fullscreen,
  loadMoreStep = 250,
}: NetworkCanvasProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);
  const [size, setSize] = useState({ width: 900, height: 600 });
  const [dragging, setDragging] = useState(false);
  const [hoveredSha, setHoveredSha] = useState<string | null>(null);

  const bg = dark ? '#0d1117' : '#ffffff';
  const railGuide = dark ? 'rgba(240, 246, 252, 0.035)' : 'rgba(31, 35, 40, 0.035)';
  const bandEven = dark ? 'rgba(22, 27, 34, 0.22)' : 'rgba(246, 248, 250, 0.65)';
  const badgeBg = dark ? '#30363d' : '#eaeef2';
  const badgeStroke = dark ? '#484f58' : '#d0d7de';
  const badgeFg = dark ? '#e6edf3' : '#24292f';
  const tagBg = dark ? '#2d2412' : '#fff8c5';
  const tagStroke = dark ? '#d29922' : '#9a6700';
  const tagFg = dark ? '#e3b341' : '#7a5200';
  const nodeFg = dark ? '#f0f6fc' : '#1f2328';
  const selectedRing = dark ? '#ffffff' : '#0969da';
  const compareRing = dark ? '#58a6ff' : '#8250df';
  const didInitialFitRef = useRef(false);
  const lastLayoutKeyRef = useRef('');
  const lastFullscreenRef = useRef(fullscreen);
  const lastFocusTokenRef = useRef(focusToken);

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
    const nodes = Array.from(layout.nodes.values());
    if (nodes.length === 0) return;
    didInitialFitRef.current = true;
    applyFit();
  }, [fitToken]);

  useEffect(() => {
    if (size.width === 0 || size.height === 0) return;
    const nodes = Array.from(layout.nodes.values());
    if (nodes.length === 0) return;
    const layoutKey = `${layout.mode}:${layout.nodes.size}`;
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
  }, [fullscreen, layout, size, applyFit]);

  useEffect(() => {
    if (focusToken === 0 || focusToken === lastFocusTokenRef.current) return;
    lastFocusTokenRef.current = focusToken;
    const nodes = Array.from(layout.nodes.values());
    if (nodes.length === 0) return;
    const latest = nodes.reduce((best, node) => (node.date >= best.date ? node : best));
    const k = 1;
    const x = layout.width < size.width ? (size.width - layout.width) / 2 : size.width - 140 - latest.x;
    const y = size.height / 2 - latest.y;
    onViewportChange({ x, y, k });
  }, [focusToken]);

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
      node.x + 48 >= visible.x &&
      node.x - 48 <= visible.x + visible.width &&
      node.y + 120 >= visible.y &&
      node.y - 48 <= visible.y + visible.height,
    [visible],
  );

  const visibleNodes = useMemo(() => Array.from(layout.nodes.values()).filter(isVisible), [layout, isVisible]);

  const visibleEdges = useMemo(
    () =>
      layout.edges.filter((edge) => {
        const from = layout.nodes.get(edge.from);
        const to = layout.nodes.get(edge.to);
        return (from ? isVisible(from) : false) || (to ? isVisible(to) : false);
      }),
    [layout, isVisible],
  );

  const markerIds = useMemo(() => {
    const ids = new Map<string, number>();
    for (const edge of layout.edges) {
      const color = dark ? edge.color : edge.colorLight;
      if (!ids.has(color)) ids.set(color, ids.size);
    }
    return ids;
  }, [layout, dark]);

  const showInitials = viewport.k >= 0.72;

  const clampViewport = useCallback(
    (next: Viewport): Viewport => {
      const k = clamp(next.k, 0.2, 4);
      const graphW = (layout.width || 1) * k;
      const graphH = (layout.height || 1) * k;
      const keepX = Math.min(size.width * 0.35, 220);
      const keepY = Math.min(size.height * 0.35, 180);
      const minX = keepX - graphW;
      const maxX = size.width - keepX;
      const minY = keepY - graphH;
      const maxY = size.height - keepY;
      return {
        x: clamp(next.x, Math.min(minX, maxX), Math.max(minX, maxX)),
        y: clamp(next.y, Math.min(minY, maxY), Math.max(minY, maxY)),
        k,
      };
    },
    [layout.width, layout.height, size.width, size.height],
  );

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
    // Wheel always zooms around the cursor (Ctrl not required); drag-to-pan navigates.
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
          key={`${layout.mode}:${layout.width}:${layout.height}:${layout.nodes.size}:${dark ? 'd' : 'l'}`}
          width={size.width}
          height={size.height}
          viewBox={`${visible.x} ${visible.y} ${visible.width} ${visible.height}`}
          className="network-svg"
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
                markerWidth="5.5"
                markerHeight="5.5"
                orient="auto"
              >
                <path d="M 0 0.8 L 7.2 4 L 0 7.2 z" fill={color} />
              </marker>
            ))}
          </defs>

          {/* Subtle horizontal bands / rail guides */}
          {layout.mode === 'author'
            ? layout.lanes.map((lane) => {
                const yStart = lane.yStart ?? lane.index * layout.laneHeight;
                const bandH = lane.height ?? layout.laneHeight;
                return (
                  <g key={`band-${lane.key}`}>
                    {lane.index % 2 === 1 && (
                      <rect x={-400} y={yStart} width={layout.width + 800} height={bandH} fill={bandEven} />
                    )}
                    <line
                      x1={-400}
                      y1={yStart + bandH}
                      x2={layout.width + 400}
                      y2={yStart + bandH}
                      stroke={railGuide}
                      stroke-width="1"
                    />
                  </g>
                );
              })
            : layout.rails.map((rail) => (
                <line
                  key={`rail-${rail.index}`}
                  x1={-400}
                  y1={rail.y}
                  x2={layout.width + 400}
                  y2={rail.y}
                  stroke={railGuide}
                  stroke-width="1"
                  stroke-dasharray="2 6"
                />
              ))}

          {/* Orthogonal branch edges (left -> right, parent -> child) */}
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
                opacity={edgeDimmed ? 0.14 : 0.9}
                marker-end={`url(#arrow-${index})`}
                style={{ transition: 'opacity 140ms ease' }}
              />
            );
          })}

          {/* Commit nodes + vertical hanging GitHub-style ref badges */}
          {visibleNodes.map((node) => {
            const isSelected = selectedSha === node.sha;
            const isCompare = node.sha === compareA || node.sha === compareB;
            const isDimmed = highlightedAuthor !== null && node.laneKey !== highlightedAuthor;
            const isHighlighted = highlightedAuthor !== null && node.laneKey === highlightedAuthor;
            const authorColor = dark ? node.color : node.colorLight;
            const railColor = dark ? node.railColor : node.railColorLight;
            const ring = isSelected ? selectedRing : isCompare ? compareRing : null;
            const nodeRadius = showInitials || isSelected || isCompare || isHighlighted ? 10 : 5.5;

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
                    r={nodeRadius + 6}
                    fill="none"
                    stroke={ring}
                    stroke-width="2"
                    stroke-dasharray={isCompare && !isSelected ? '4 2.5' : undefined}
                  />
                )}
                {node.isMerge && (
                  <circle r={nodeRadius + 3.2} fill="none" stroke={authorColor} stroke-width="1.35" opacity="0.85" />
                )}

                {showInitials || isSelected || isCompare || isHighlighted ? (
                  <>
                    <circle r={nodeRadius} fill={bg} stroke={authorColor} stroke-width={node.isMerge ? 2.4 : 2} />
                    <text
                      x="0"
                      y="0.5"
                      text-anchor="middle"
                      dominant-baseline="central"
                      font-size="8.5"
                      font-weight="700"
                      fill={nodeFg}
                      pointer-events="none"
                    >
                      {initials(node.authorName)}
                    </text>
                  </>
                ) : (
                  <circle r={nodeRadius} fill={authorColor} stroke={bg} stroke-width="1.5" />
                )}

                {/* Smart ref badges:
                    - 'on': top rail hangs UPWARD (never crosses develop!), lower rails hang DOWNWARD
                    - 'hover': tiny pip indicator + crisp horizontal labels on hover
                    - 'off': hidden */}
                {(() => {
                  const displayRefs = showTags ? node.refs : node.refs.filter((ref) => node.refKinds?.[ref] !== 'tag');
                  if (displayRefs.length === 0 || labelMode === 'off') return null;

                  const hangUp = layout.mode === 'branch' && node.railIndex === 0;

                  if (labelMode === 'hover') {
                    const hasTag = displayRefs.some((ref) => node.refKinds?.[ref] === 'tag');
                    const isHovered = hoveredSha === node.sha;
                    const pipY = hangUp ? -(nodeRadius + 6) : nodeRadius + 6;
                    return (
                      <g>
                        {hasTag ? (
                          <path
                            d={`M 0 ${pipY - 3.5} L 3.5 ${pipY} L 0 ${pipY + 3.5} L -3.5 ${pipY} Z`}
                            fill={tagStroke}
                          />
                        ) : (
                          <circle cx="0" cy={pipY} r="3" fill={railColor} />
                        )}
                        {isHovered &&
                          displayRefs.slice(0, 3).map((ref, index) => {
                            const isTag = node.refKinds?.[ref] === 'tag';
                            const label = isTag ? `◆ ${ref}` : ref;
                            const w = Math.max(40, label.length * 6.1 + 16);
                            const yPos =
                              (hangUp ? -(nodeRadius + 28) : nodeRadius + 14) + index * 21 * (hangUp ? -1 : 1);
                            const fill = isTag ? tagBg : badgeBg;
                            const stroke = isTag ? tagStroke : badgeStroke;
                            const fg = isTag ? tagFg : badgeFg;
                            return (
                              <g key={`hv-${ref}-${index}`} transform={`translate(0, ${yPos})`} pointer-events="none">
                                <rect x={-w / 2} y="-9" width={w} height="18" rx="5" fill={fill} stroke={stroke} />
                                <text
                                  x="0"
                                  y="0.5"
                                  text-anchor="middle"
                                  dominant-baseline="central"
                                  font-size="9.5"
                                  font-weight="600"
                                  fill={fg}
                                >
                                  {label}
                                </text>
                              </g>
                            );
                          })}
                      </g>
                    );
                  }

                  return (
                    <>
                      {displayRefs.slice(0, 2).map((ref, index) => {
                        const isTag = node.refKinds?.[ref] === 'tag';
                        const display = isTag ? `◆ ${ref}` : ref;
                        const label = display.length > 28 ? `${display.slice(0, 27)}…` : display;
                        const badgeLen = Math.max(40, label.length * 5.8 + 14);
                        // Spread multi-badges wider so merge arrows pass cleanly between them.
                        const offsetX = displayRefs.length > 1 ? (index === 0 ? -15 : 15) : 0;
                        const fill = isTag ? tagBg : badgeBg;
                        const stroke = isTag ? tagStroke : badgeStroke;
                        const pointerStroke = isTag ? tagStroke : railColor;
                        const fg = isTag ? tagFg : badgeFg;

                        if (hangUp) {
                          const anchorY = -(nodeRadius + 6);
                          const midY = -(3.5 + badgeLen / 2);
                          return (
                            <g key={`${ref}-${index}`} transform={`translate(${offsetX}, ${anchorY})`}>
                              <title>{isTag ? `Tag: ${ref}` : ref}</title>
                              {/* Downward pointer triangle toward the top of the node */}
                              <path
                                d="M -3.5 -4 L 0 0 L 3.5 -4 Z"
                                fill={fill}
                                stroke={pointerStroke}
                                stroke-width="0.9"
                                stroke-opacity="0.9"
                              />
                              <rect
                                x="-8.5"
                                y={-(3.5 + badgeLen)}
                                width="17"
                                height={badgeLen}
                                rx="4"
                                fill={fill}
                                stroke={stroke}
                                stroke-width="0.95"
                              />
                              <text
                                x="0"
                                y={midY}
                                text-anchor="middle"
                                dominant-baseline="central"
                                font-size="9"
                                font-weight="600"
                                fill={fg}
                                transform={`rotate(90, 0, ${midY})`}
                                pointer-events="none"
                              >
                                {label}
                              </text>
                            </g>
                          );
                        }

                        const topY = nodeRadius + 6;
                        return (
                          <g key={`${ref}-${index}`} transform={`translate(${offsetX}, ${topY})`}>
                            <title>{isTag ? `Tag: ${ref}` : ref}</title>
                            {/* Upward pointer triangle toward the bottom of the node */}
                            <path
                              d="M -3.5 4 L 0 0 L 3.5 4 Z"
                              fill={fill}
                              stroke={pointerStroke}
                              stroke-width="0.9"
                              stroke-opacity="0.9"
                            />
                            <rect
                              x="-8.5"
                              y="3.5"
                              width="17"
                              height={badgeLen}
                              rx="4"
                              fill={fill}
                              stroke={stroke}
                              stroke-width="0.95"
                            />
                            <text
                              x="0"
                              y={3.5 + badgeLen / 2}
                              text-anchor="middle"
                              dominant-baseline="central"
                              font-size="9"
                              font-weight="600"
                              fill={fg}
                              transform={`rotate(90, 0, ${3.5 + badgeLen / 2})`}
                              pointer-events="none"
                            >
                              {label}
                            </text>
                          </g>
                        );
                      })}
                      {displayRefs.length > 2 && (
                        <g transform={`translate(28, ${hangUp ? -(nodeRadius + 22) : nodeRadius + 9})`}>
                          <title>{displayRefs.slice(2).join(', ')}</title>
                          <rect x="-11" y="0" width="22" height="14" rx="7" fill={badgeBg} stroke={badgeStroke} />
                          <text
                            x="0"
                            y="7.5"
                            text-anchor="middle"
                            dominant-baseline="central"
                            font-size="8.5"
                            fill={badgeFg}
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
        </svg>

        <div
          className="canvas-tools"
          role="group"
          aria-label="Graph zoom"
          onPointerDown={(event) => event.stopPropagation()}
        >
          <button type="button" onClick={() => zoomAt(1 / 1.25)} aria-label="Zoom out">
            −
          </button>
          <span className="canvas-tools-value">{Math.round(viewport.k * 100)}%</span>
          <button type="button" onClick={() => zoomAt(1.25)} aria-label="Zoom in">
            +
          </button>
          <button type="button" onClick={applyFit}>
            Fit
          </button>
        </div>

        {layout.nodes.size === 0 && (
          <div className="canvas-empty">
            <strong>No commits to display</strong>
            <span>Adjust the search or filters.</span>
          </div>
        )}

        {hasMore && (
          <div className="canvas-footer" onPointerDown={(event) => event.stopPropagation()}>
            <button className="btn" onClick={onLoadMore} disabled={loadingMore}>
              {loadingMore ? 'Loading…' : `Load more (+${loadMoreStep})`}
            </button>
          </div>
        )}
      </div>
    </div>
  );
});
