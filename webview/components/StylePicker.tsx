import { memo } from 'preact/compat';
import { buildGraphLayout } from '../../src/graphLayout';
import type { Commit } from '../../src/types';
import {
  arrowHeads,
  backdrop,
  edgePainter,
  GRAPH_STYLES,
  nodeArt,
  PAGE_INK,
  styleLayout,
  type GraphStyleId,
  type StyleScene,
} from '../graphStyles';
import { PaletteIcon } from './Icons';
import { MarkView } from './MarkView';
import { Popover } from './Popover';

const HOUR = 3_600_000;

/** Two branches of a made-up history: enough to show lines, a merge, HEAD and a finished branch. */
const SAMPLE: Commit[] = (
  [
    ['f', ['e'], '#58a6ff', 'main'],
    ['e', ['c', 'd'], '#d2a8ff', ''],
    ['d', ['b'], '#7ee787', ''],
    ['c', ['a'], '#ffa657', ''],
    ['b', ['a'], '#7ee787', ''],
    ['a', [], '#58a6ff', ''],
  ] as Array<[string, string[], string, string]>
).map(([id, parents, color, ref], index) => ({
  sha: id.repeat(40),
  parents: parents.map((parent) => parent.repeat(40)),
  authorKey: color,
  authorName: { '#58a6ff': 'Ada', '#7ee787': 'Mia' }[color] ?? 'Eli',
  authorEmail: '',
  authorColor: color,
  authorColorLight: color,
  date: (6 - index) * HOUR,
  subject: 'Commit',
  message: '',
  refs: ref ? [ref] : [],
  refKinds: ref ? { [ref]: 'local' as const } : {},
  isMerge: parents.length > 1,
}));

const base = buildGraphLayout(SAMPLE, { layoutMode: 'branch', minSlotPx: 40 });
const SIZES = Object.fromEntries(SAMPLE.map(({ sha }, index) => [sha, [40, 6, 900, 15, 120, 300][index]]));

const Preview = memo(function Preview({ id, dark }: { id: GraphStyleId; dark: boolean }) {
  // Names would only be noise at this size, so no room is kept for them.
  const layout = styleLayout(base, id, { labels: false });
  const scene: StyleScene = { id, layout, dark, ink: PAGE_INK, headSha: SAMPLE[0].sha, sizes: SIZES };
  const paint = edgePainter(scene);
  const nodes = Array.from(layout.nodes.values());
  const xs = nodes.map((node) => node.x);
  const ys = nodes.map((node) => node.y);
  const left = Math.min(...xs) - 20;
  const width = Math.max(...xs) + (id === 'cards' ? 110 : 20) - left;
  const middle = (Math.min(...ys) + Math.max(...ys)) / 2;
  const height = Math.max(96, Math.max(...ys) - Math.min(...ys) + 44);
  return (
    <svg className="style-preview" viewBox={`${left} ${middle - height / 2 - 3} ${width} ${height}`} aria-hidden="true">
      <g fill="none">
        {layout.edges.map((edge) => {
          const line = paint(edge);
          return (
            line && (
              <path
                key={`${edge.from}${edge.to}`}
                d={edge.path}
                stroke={line.color}
                stroke-width={line.width}
                stroke-dasharray={line.dash}
                stroke-linecap={line.round ? 'round' : undefined}
                opacity={line.opacity}
              />
            )
          );
        })}
      </g>
      {backdrop(scene, 1, -Infinity, Infinity).map(({ key, ...mark }) => (
        <MarkView key={key} mark={mark} />
      ))}
      {arrowHeads(scene, 1, () => true).map(({ color, d }) => (
        <path key={color} fill={color} d={d} />
      ))}
      {nodes.map((node) => {
        const art = nodeArt(scene, node, 1);
        return (
          <g key={node.sha} transform={`translate(${node.x} ${node.y}) scale(${art.scale})`}>
            {art.marks.map((mark, index) => (
              <MarkView key={index} mark={mark} />
            ))}
          </g>
        );
      })}
    </svg>
  );
});

interface StylePickerProps {
  value: GraphStyleId;
  dark: boolean;
  onChange: (style: GraphStyleId) => void;
}

/** Stays open while choosing, so that styles can be tried one after another on the real graph. */
export function StylePicker({ value, dark, onChange }: StylePickerProps) {
  const groups = Array.from(new Set(GRAPH_STYLES.map((style) => style.group)));
  const current = GRAPH_STYLES.find((style) => style.id === value);
  return (
    <Popover
      label="Graph style"
      title={`Graph style: ${current?.label}`}
      buttonClass="style-button"
      panelClass="style-popover"
      button={
        <>
          <PaletteIcon />
          <span className="wide-label">Style</span>
        </>
      }
    >
      {() =>
        groups.map((group) => (
          <div key={group} role="group" aria-label={group}>
            <div className="popover-label">{group}</div>
            <div className="style-grid">
              {GRAPH_STYLES.filter((style) => style.group === group).map((style) => (
                <button
                  key={style.id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={style.id === value}
                  data-autofocus={style.id === value ? '' : undefined}
                  tabIndex={-1}
                  className="style-option"
                  onClick={() => onChange(style.id)}
                >
                  <Preview id={style.id} dark={dark} />
                  <span>{style.label}</span>
                </button>
              ))}
            </div>
          </div>
        ))
      }
    </Popover>
  );
}
