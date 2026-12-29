import type { RefObject } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { clamp } from '../utils';
import {
  DEFAULT_LAYOUT,
  DETAILS_MIN_HEIGHT,
  DETAILS_MIN_WIDTH,
  SPLIT_MAX,
  SPLIT_MIN,
  type ViewPrefs,
} from './useViewPrefs';

const DOCK_RIGHT_FROM = 900;
/** Space the graph keeps next to the details panel. */
const PANES_MIN_WIDTH = 360;
const PANES_MIN_HEIGHT = 160;

type Sizes = Pick<ViewPrefs, 'splitRatio' | 'detailsWidth' | 'detailsHeight'>;

export function usePaneSizes(
  prefs: ViewPrefs,
  patch: (change: Partial<ViewPrefs>) => void,
  panes: RefObject<HTMLElement>,
) {
  const [view, setView] = useState({ width: window.innerWidth, height: window.innerHeight });
  useEffect(() => {
    const onResize = () => setView({ width: window.innerWidth, height: window.innerHeight });
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Several pointer moves can arrive before a render, so the running value lives in a ref.
  const latest = useRef<Sizes>(prefs);
  latest.current = prefs;
  const apply = (change: Partial<Sizes>) => {
    latest.current = { ...latest.current, ...change };
    patch(change);
  };

  const dock: 'right' | 'bottom' = view.width >= DOCK_RIGHT_FROM ? 'right' : 'bottom';
  const maxWidth = Math.max(DETAILS_MIN_WIDTH, view.width - PANES_MIN_WIDTH);
  const maxHeight = Math.max(DETAILS_MIN_HEIGHT, view.height - PANES_MIN_HEIGHT - 100);
  const width = (value: number) => clamp(value, DETAILS_MIN_WIDTH, maxWidth);
  const height = (value: number) => clamp(value, DETAILS_MIN_HEIGHT, maxHeight);

  return {
    dock,
    dockStyle:
      dock === 'right' ? { width: `${width(prefs.detailsWidth)}px` } : { height: `${height(prefs.detailsHeight)}px` },
    split: {
      label: 'Resize network and list',
      direction: 'row' as const,
      value: prefs.splitRatio * 100,
      onMove: (delta: number) => {
        const total = panes.current?.clientHeight || view.height;
        apply({ splitRatio: clamp(latest.current.splitRatio + delta / total, SPLIT_MIN, SPLIT_MAX) });
      },
      onReset: () => apply({ splitRatio: DEFAULT_LAYOUT.splitRatio }),
    },
    details: {
      label: 'Resize details',
      direction: dock === 'right' ? ('column' as const) : ('row' as const),
      value:
        dock === 'right'
          ? 100 - (width(prefs.detailsWidth) / view.width) * 100
          : 100 - (height(prefs.detailsHeight) / view.height) * 100,
      onMove: (delta: number) =>
        dock === 'right'
          ? apply({ detailsWidth: width(width(latest.current.detailsWidth) - delta) })
          : apply({ detailsHeight: height(height(latest.current.detailsHeight) - delta) }),
      onReset: () =>
        dock === 'right'
          ? apply({ detailsWidth: DEFAULT_LAYOUT.detailsWidth })
          : apply({ detailsHeight: DEFAULT_LAYOUT.detailsHeight }),
    },
  };
}
