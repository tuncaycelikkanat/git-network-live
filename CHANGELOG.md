# Changelog

All notable changes to **Git Network Live** are documented here.

## [1.6.3] — 2026-12-28

### Fixed

- **Cross-Chain Corridor Reservation (`assignBranchRails`):** Extend each branch chain's reserved horizontal span to include fork-in and merge-out corridors so horizontal merge edges never pass through another branch's commits.
- **Multi-Edge Vertical Port Fan-Out:** Generalize per-node-side vertical port distribution so multiple incoming merges or outgoing forks sharing the same side of a commit node never overlap or cross.
- **Sequential PR Rail Continuity:** Separate corridor overlap checks from node proximity padding (`NODE_PAD = 28`) and pack feature chains left-to-right (shortest/earliest-finishing first) so sequential PRs stay on one flat rail without zig-zagging while shorter parallel branches nest closer to `develop`.
- **Distinct Feature Branch Colors:** Avoid `develop` green for feature branches when a `develop` rail is present and cycle feature colors in left-to-right pack order so adjacent branches are visually distinct.

## [1.6.2] — 2026-12-27

### Added

- Custom extension icon (`media/icon.png`), `$(git-merge)` Source Control title icon, README visual showcase, and `CHANGELOG.md`.
- Automatic camera centering when clicking **Focus `<sha>`** in the Findings drawer or jumping to a parent commit in the Commit drawer.

### Fixed

- **Findings Panel Restore:** Restoring the last muted finding now automatically returns to the active findings list instead of stranding the view on `"No muted findings"`.
- **Context Menu:** `"Compare with HEAD"` is now enabled for root commits and disabled only when the commit is already `HEAD` or `HEAD` is unavailable.

## [1.6.1] — 2026-12-27

### Fixed

- Release the Git write lock immediately after the Git write command finishes (before the read-only refresh) so consecutive operations never collide on slow runners.
- Remove `--end-of-options` from `git merge` for compatibility with Git 2.34–2.43 (`assertRev` already blocks option-like branch names).

## [1.6.0] — 2026-12-27

### Added

- **10 Built-in Color Themes** with a live Toolbar palette picker (`auto`, `github-dark`, `github-light`, `tokyo-night`, `catppuccin-mocha`, `nord`, `dracula`, `gruvbox-dark`, `solarized-light`, `high-contrast`) synced across SVG canvas, minimap, and SVG/PNG exports.
- **MCP Server Hardening (`src/mcpServer.ts`):** Isolated side-effect-free MCP module, `--allow-root` directory containment, `deep` & `scan_limit` support across `health`/`findings`/`explain`, protocol version negotiation (`2025-03-26` / `2024-11-05`), `readOnlyHint: true` tool annotations, and concurrency cap.
- **CLI Enhancements:** `--version`, `--scan-limit`, strict `--rule`/`--cursor`/`--limit` validation, and full-result `--fail-on` evaluation.

### Fixed

- **100% Read-Only Conflict Forecast:** `git merge-tree --write-tree` runs inside an isolated temporary `GIT_OBJECT_DIRECTORY` + `GIT_ALTERNATE_OBJECT_DIRECTORIES`.
- **NUL-Delimited Git Log Parser:** Switched `git log` to `-z` + `%x00` field separators so control bytes in commit messages can never spoof records.
- **Diff URI Special Characters:** Switched `DiffContentProvider` to JSON query payloads so paths containing `+`, `&`, or `%` (e.g. `+page.svelte`) diff cleanly.
- **Graph Layout & Canvas Performance:** Iterative post-order DFS, `O(V + E)` Kahn topological relaxation, AABB edge culling for long spanning edges, and preserved viewport during `Load more`.
- **UI & Extension Lifecycle:** Session-generation guards against stale async responses, repo-scoped diff caches, drawers positioned below the toolbar (`top: 42px`), responsive `<720px` toolbar, and multi-select Authors sidebar.

## [1.5.0] — 2026-12-27

- Added opt-in deep scan (`src/deepScan.ts`): `case-collision`, `secret-like-path`, `large-blob`, and `conflict-forecast`.

## [1.4.0] — 2026-12-27

- Added automatic workflow profile detection (`gitflow`, `trunk`, `unknown`), `merged-not-deleted`, and `content-integrated` rules.

## [1.3.0] — 2026-12-27

- Added zero-dependency read-only MCP stdio server (`out/mcp.js` — `health`, `findings`, `explain`).

## [1.2.0] — 2026-12-27

- Added Findings drawer, Toolbar warning badge, persistent mute/restore, and runtime IPC message guard.

## [1.1.0] — 2026-12-27

- Added pure repository findings engine (`src/findings.ts`) and headless CLI (`out/cli.js`).

## [1.0.32] — 2026-12-27

- Hardened Git CLI flags (`git switch`, `-z` diff parser, `--no-ext-diff --no-textconv`), `.mailmap` support, MIT license, and 3-OS GitHub Actions CI.

## [1.0.31] — 2026-12-26

- Complete UI design overhaul with native VS Code styling, strict viewport bounds, keyboard shortcuts, and SVG/PNG export.
