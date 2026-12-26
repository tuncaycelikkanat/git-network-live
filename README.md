# Git Network Live

A local, real-time VS Code extension that renders a GitHub Insights–style network graph for any Git repository: horizontal, multi-author swimlanes, orthogonal commit edges, ref badges, a minimap, live refresh, compare views and diff/file inspection.

Everything runs on your machine. There is no telemetry, no account, no GitHub token and no external API.

## Features

- **Swimlane graph** — one lane per author, deterministic author colors, initials nodes, double rings for merge commits.
- **GitHub-like edges** — 90-degree orthogonal paths with directional arrows, compact time axis and stale-gap compression.
- **Live updates** — `FileSystemWatcher` on `.git/HEAD`, refs, `packed-refs` and `FETCH_HEAD` with a 400 ms debounce, plus optional periodic fetch.
- **Navigation** — drag-to-pan, Ctrl+Wheel zoom, `+`/`−`/`Fit` zoom controls, compact date axis, “Latest” jump, draggable minimap, search and author/branch/date filters.
- **Inspect** — hover tooltip, commit drawer with parents/message/changed files, clickable parents, per-file diffs and `A..B` comparisons.
- **Compare** — Ctrl+Click two commits (or right-click → Compare with HEAD) to list every changed file between them.
- **Write actions with confirmation** — checkout, create branch, merge and cherry-pick each show a modal warning before running.
- **Export** — SVG and Canvas-rendered PNG of the current graph.
- **Pagination** — 250 commits on open, “Load more” for the next page, with preserved filters/selection/viewport.

## Requirements

- VS Code 1.85 or newer (or another compatible Electron/VS Code host)
- Git installed and available on `PATH`
- A Git repository opened in a workspace

## Usage

1. Open a Git repository folder in VS Code.
2. Run **Git Network Live: Open Network Graph** from the Command Palette, click the **Network** status-bar item, or use the Source Control title button.
3. Use the toolbar to search, filter, fetch, jump to latest, pan/zoom and export.
4. Click a commit for details; Ctrl+Click a second commit to compare; click a changed file to open a VS Code diff.

Commands:

- `gitNetworkLive.open` — open or refresh the graph
- `gitNetworkLive.fetchAll` — `git fetch --all --prune --tags`
- `gitNetworkLive.refresh` — reload the current view
- `gitNetworkLive.reload` — dispose and rebuild the webview panel

## Settings

| Setting                                   | Default | Description                                                                               |
| ----------------------------------------- | ------- | ----------------------------------------------------------------------------------------- |
| `gitNetworkLive.initialCommits`           | `250`   | Commits loaded when the graph opens.                                                      |
| `gitNetworkLive.loadMoreStep`             | `250`   | Commits added by each load-more request.                                                  |
| `gitNetworkLive.autoFetchIntervalSeconds` | `120`   | Auto-fetch interval; `0` disables it.                                                     |
| `gitNetworkLive.showRemoteRefs`           | `true`  | Show remote-tracking branches and tags.                                                   |
| `gitNetworkLive.dedupeTrackingRefs`       | `true`  | Merge `branch` and `origin/branch` into one badge.                                        |
| `gitNetworkLive.autoOpen`                 | `true`  | Open the graph automatically when a Git repository is open.                               |
| `gitNetworkLive.theme`                    | `auto`  | `auto` follows the active VS Code color theme; otherwise `github-dark` or `github-light`. |
| `gitNetworkLive.authorColors`             | `{}`    | Per-author hex colors, keyed by email or folded name.                                     |
| `gitNetworkLive.authorAliases`            | `{}`    | Merge author identities, keyed by email or folded name.                                   |

With multiple workspace folders, the first folder that is a Git repository is used; if none is a repository, the extension shows an error. Set `gitNetworkLive.autoOpen` to `false` to open the graph only from the command or status bar.

## Security and implementation notes

- All Git calls use `child_process.execFile('git', [...args])`; no shell string concatenation.
- Commit parsing uses `%x1f` (unit separator) and `%x1e` (record separator), so pipes, quotes, Unicode and control-ish text in messages do not break parsing.
- The webview uses a nonce-based CSP with no external scripts, styles, fonts or connections.
- Destructive operations (force push, hard reset, branch deletion) are intentionally not implemented.
- Write actions require an explicit modal confirmation and refresh the graph afterwards.
- File diffs are served by a `TextDocumentContentProvider` from Git objects; the webview never receives repository contents.

## Development

```bash
npm install
npm run build        # esbuild: out/extension.js + webview/dist/*
npm test             # Vitest
npm run typecheck    # tsc --noEmit
npm run lint         # ESLint
npm run format:check # Prettier
npm run package      # build + .vsix
```

The fixture/integration helper is:

```bash
npx esbuild scripts/makeFixture.ts --bundle --platform=node --format=cjs --outfile=/tmp/makeFixture.cjs
node /tmp/makeFixture.cjs /path/to/repo /tmp/fixture.json
```

It produces a 20-commit first page plus all commits, per-commit file lists and a compare fixture for webview testing.

## Project layout

```text
src/            extension host, git CLI service, author normalization, layout, diff provider
webview/        Preact SVG UI, components, styles, export helpers
test/           Vitest unit tests
out/            bundled extension host (generated)
webview/dist/   bundled webview (generated)
```

## Verification

The extension was built, type-checked, linted, tested and packaged. The webview was exercised in a browser harness against a real repository (`internship-mobilapp`, 47 commits): initial 20-commit page, load-more append, minimap navigation, hover tooltip, commit drawer, file diffs, compare drawer, filters, search, SVG/PNG export and context-menu actions all ran without runtime errors. Root-commit and merge-commit diff orientation (empty tree / first parent → commit) was verified.
