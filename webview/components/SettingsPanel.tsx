import type { LayoutMode } from '../../src/graphLayout';
import type { ThemePreference } from '../../src/types';
import { GRAPH_STYLES, type GraphStyleId } from '../graphStyles';
import { THEME_CHOICES, THEMES, type GraphPalette } from '../theme';
import { RadioGroup, Switch } from './Choice';
import { StylePreview } from './StylePreview';

export type WheelMode = 'move' | 'zoom';

export interface SettingsPanelProps {
  wheel: WheelMode;
  onWheelChange: (wheel: WheelMode) => void;
  layoutMode: LayoutMode;
  onLayoutModeChange: (mode: LayoutMode) => void;
  showTags: boolean;
  onShowTagsChange: (show: boolean) => void;
  showMinimap: boolean;
  onShowMinimapChange: (show: boolean) => void;
  theme: ThemePreference;
  onThemeChange: (theme: ThemePreference) => void;
  graphStyle: GraphStyleId;
  onGraphStyleChange: (style: GraphStyleId) => void;
  dark: boolean;
}

/** The window in miniature: toolbar, graph and a few rows of text in the colors of the theme. */
function ThemeScene({ palette }: { palette: GraphPalette }) {
  const { bg, panel, border, fg, muted, accent, green, purple } = palette;
  return (
    <>
      <rect width="96" height="52" fill={bg} />
      <rect width="96" height="10" fill={panel} />
      <path d="M0 10h96" stroke={border} />
      <rect x="6" y="3.5" width="16" height="3" rx="1.5" fill={fg} />
      <rect x="66" y="3.5" width="24" height="3" rx="1.5" fill={muted} opacity="0.5" />
      <path d="M10 21H86" stroke={accent} stroke-width="2" />
      <path d="M24 21c5 0 5 10 10 10h18c5 0 5-10 10-10" stroke={green} stroke-width="2" fill="none" />
      <circle cx="10" cy="21" r="3" fill={accent} />
      <circle cx="24" cy="21" r="3" fill={accent} />
      <circle cx="43" cy="31" r="3" fill={green} />
      <circle cx="62" cy="21" r="3" fill={accent} />
      <circle cx="86" cy="21" r="3" fill={purple} />
      <rect x="10" y="41" width="34" height="3" rx="1.5" fill={fg} opacity="0.8" />
      <rect x="68" y="41" width="18" height="3" rx="1.5" fill={muted} opacity="0.7" />
    </>
  );
}

function ThemePreview({ id }: { id: ThemePreference }) {
  return (
    <svg className="theme-preview" viewBox="0 0 96 52" aria-hidden="true">
      {id === 'auto' ? (
        <>
          <ThemeScene palette={THEMES['github-dark'].palette} />
          <clipPath id="theme-auto-half">
            <path d="M56 0h40v52H40z" />
          </clipPath>
          <g clip-path="url(#theme-auto-half)">
            <ThemeScene palette={THEMES['github-light'].palette} />
          </g>
        </>
      ) : (
        <ThemeScene palette={THEMES[id].palette} />
      )}
    </svg>
  );
}

const STYLE_GROUPS = Array.from(new Set(GRAPH_STYLES.map((style) => style.group)));

/** Everything about how the graph looks and behaves. It sits beside the graph, so each choice shows at once. */
export function SettingsPanel(props: SettingsPanelProps) {
  return (
    <div className="settings">
      <section aria-labelledby="settings-graph">
        <h3 id="settings-graph">Graph</h3>
        <div className="setting-row">
          <span className="setting-label">
            Mouse wheel
            <small>{props.wheel === 'zoom' ? 'Drag to move the graph' : 'Hold Ctrl to zoom'}</small>
          </span>
          <RadioGroup
            label="Mouse wheel"
            className="segmented"
            value={props.wheel}
            options={[
              { id: 'move', content: 'Moves' },
              { id: 'zoom', content: 'Zooms' },
            ]}
            onChange={props.onWheelChange}
          />
        </div>
        <div className="setting-row">
          <span className="setting-label">Group lines by</span>
          <RadioGroup
            label="Group lines by"
            className="segmented"
            value={props.layoutMode}
            options={[
              { id: 'branch', content: 'Branch' },
              { id: 'author', content: 'Author' },
            ]}
            onChange={props.onLayoutModeChange}
          />
        </div>
        <Switch label="Tags" checked={props.showTags} onChange={props.onShowTagsChange} />
        <Switch label="Minimap" shortcut="M" checked={props.showMinimap} onChange={props.onShowMinimapChange} />
      </section>

      <section aria-labelledby="settings-theme">
        <h3 id="settings-theme">Theme</h3>
        <RadioGroup
          label="Theme"
          className="card-grid"
          value={props.theme}
          options={THEME_CHOICES.map(({ id, label }) => ({
            id,
            title: id === 'auto' ? 'Uses the colors of your VS Code theme' : label,
            content: (
              <>
                <ThemePreview id={id} />
                <span>{id === 'auto' ? 'VS Code' : label}</span>
              </>
            ),
          }))}
          onChange={props.onThemeChange}
        />
      </section>

      <section aria-labelledby="settings-style">
        <h3 id="settings-style">Graph style</h3>
        {STYLE_GROUPS.map((group) => (
          <div key={group}>
            <h4>{group}</h4>
            <RadioGroup
              label={`${group} graph styles`}
              className="card-grid"
              value={props.graphStyle}
              options={GRAPH_STYLES.filter((style) => style.group === group).map((style) => ({
                id: style.id,
                content: (
                  <>
                    <StylePreview id={style.id} dark={props.dark} />
                    <span>{style.label}</span>
                  </>
                ),
              }))}
              onChange={props.onGraphStyleChange}
            />
          </div>
        ))}
      </section>
    </div>
  );
}
