# Git Network Live

A 100% local, real-time, multi-author horizontal Git network graph for **VS Code** and **Antigravity**, paired with a read-only **repository health analyzer**, **CLI**, and **MCP server** for AI agents.

![Git Network Live — Tokyo Night with 10-Theme Picker](https://raw.githubusercontent.com/tuncaycelikkanat/git-network-live/main/media/screenshot-tokyo-night.png)

<details>
<summary>More screenshots (Catppuccin Mocha + Findings Drawer, Solarized Light)</summary>

![Catppuccin Mocha with Findings Drawer](https://raw.githubusercontent.com/tuncaycelikkanat/git-network-live/main/media/screenshot-catppuccin-findings.png)

![Solarized Light Theme](https://raw.githubusercontent.com/tuncaycelikkanat/git-network-live/main/media/screenshot-solarized-light.png)

</details>

## Highlights

- **100% Local & Private:** Zero external APIs, OAuth, GitHub tokens, CDNs, or telemetry.
- **Horizontal Network Graph:** GitHub Insights–style left-to-right orthogonal commit flow with directional arrows, merge double rings, branch/author layout modes, vertical ref badges, and viewport culling.
- **10 Built-in Color Themes:** Switch live from the toolbar (`Palette` icon) or via `gitNetworkLive.theme`:
  - `auto` (follows VS Code theme variables dynamically)
  - `github-dark`, `github-light`
  - `tokyo-night`, `catppuccin-mocha`, `nord`, `dracula`, `gruvbox-dark`, `solarized-light`, `high-contrast`
- **Smart Identity Normalization:** Automatically merges GitHub `noreply` emails, diacritics/Turkish characters (`ç/ş/ğ/ı/İ/ö/ü`), and username variants, with `.mailmap`, `authorAliases`, and `authorColors` overrides.
- **Live Updates & Auto-Fetch:** Watches `.git/HEAD`, `.git/refs/**`, `.git/packed-refs`, and `.git/FETCH_HEAD` (400 ms debounce) with configurable background fetch + exponential offline backoff.
- **Side-by-Side Diffs & Safe Write Ops:** Inspect any commit or `Ctrl+Click` compare two commits (`A..B`) with native `vscode.diff`; checkout, branch creation, merge, and cherry-pick require explicit confirmation dialogs. Destructive actions (`force push`, `reset --hard`, branch deletion) are intentionally excluded.
- **Repository Health & Anomaly Detection (12 Rules):**
  - Core: `clock-skew`, `empty-commit`, `noop-merge`, `identity-split`, `behind-stale`, `upstream-gone`, `merged-not-deleted`, `content-integrated`
  - Deep opt-in (`--deep` / `deep: true`): `case-collision`, `secret-like-path`, `large-blob`, `conflict-forecast` (isolated temporary ODB — 100% read-only)
  - Automatic workflow profile detection (`gitflow`, `trunk`, `unknown`)
- **CLI & Read-Only MCP Server:** Structured, prompt-injection-sanitized JSON output for CI pipelines and AI agents.

## Entry Points

- **Command Palette:** `Git Network Live: Open Network Graph`
- **Status Bar:** `$(git-merge) Network`
- **Source Control Title Bar:** Network graph icon

## Keyboard Shortcuts (Webview)

| Key                        | Action                                                |
| -------------------------- | ----------------------------------------------------- |
| `/`                        | Focus commit search                                   |
| `0`                        | Jump to latest commit                                 |
| `L`                        | Toggle Branch / Author layout                         |
| `M`                        | Toggle minimap                                        |
| `Esc`                      | Close active popover, drawer, or selection            |
| `Ctrl+Click` / `Cmd+Click` | Select commits `A` and `B` for `A..B` diff comparison |
| Scroll / Drag              | Zoom at cursor / Pan within graph bounds              |

## CLI Usage

```bash
# Repository health summary (JSON or human-readable)
git-network-live health --repo . --json
git-network-live health --repo . --deep --fail-on warn --json

# Paginated findings list
git-network-live findings --repo . --deep --min-severity warn --limit 20 --json

# Detailed evidence and remediation hint for one finding
git-network-live explain <finding-id> --repo . --deep --json

# Start read-only MCP stdio server (confined to --allow-root, defaults to cwd)
git-network-live mcp --allow-root /path/to/workspaces
```

Exit codes: `0` (OK), `1` (findings meet `--fail-on`), `2` (usage or execution error).

## MCP Server (`git-network-live mcp` / `git-network-live-mcp`)

Exposes three read-only tools over JSON-RPC 2.0 stdio with `readOnlyHint: true`:

- `health` (`repo`, `limit`, `deep`)
- `findings` (`repo`, `min_severity`, `rule`, `limit`, `scan_limit`, `cursor`, `deep`)
- `explain` (`id`, `repo`, `limit`, `deep`)

Pass `--allow-root <dir>` (repeatable) to restrict accessible repository paths; defaults to the current working directory.

## Settings

- `gitNetworkLive.initialCommits` (default `250`)
- `gitNetworkLive.loadMoreStep` (default `250`)
- `gitNetworkLive.autoFetchIntervalSeconds` (default `120`, `0` disables)
- `gitNetworkLive.showRemoteRefs` (default `true`)
- `gitNetworkLive.dedupeTrackingRefs` (default `true`)
- `gitNetworkLive.autoOpen` (default `true`)
- `gitNetworkLive.theme` (default `"auto"`, 10 themes)
- `gitNetworkLive.authorColors` (default `{}`)
- `gitNetworkLive.authorAliases` (default `{}`)

## Security

- Parametric `child_process.execFile('git', [...args])` only — zero shell interpolation.
- Stripped `GIT_*` / `SSH_ASKPASS` environment, disabled hooks/GPG/ext-diff/textconv/replace-objects, and isolated temporary object directory for `merge-tree --write-tree`.
- Strict nonce-based Webview Content Security Policy (`default-src 'none'`, `connect-src 'none'`).
- Untrusted Git metadata (subjects, branch names, file paths) is stripped of ANSI/OSC/C1/Bidi/Tag control characters before reaching AI agents.

## Development

```bash
npm install
npm run typecheck
npm run lint
npm run format:check
npm run test:coverage
npm run build
npm run package
```
