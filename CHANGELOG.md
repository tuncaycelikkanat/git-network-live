# Changelog

All notable changes to **Git Network Live** are documented here.

## [Unreleased]

### Added

- **More Git actions**, all from the graph: push, pull, rebase, reset, revert, tags, stashes, worktrees, and renaming or deleting branches. Merge offers fast-forward, no-ff and squash. Dialogs name the target and say which commits or changes would be lost.
- **Undo** for the last action. It refuses when the repository has changed since.
- **Conflict forecast:** see which branches would conflict with the one you have checked out, and in which files, without touching the working tree. Needs Git 2.38 or later.
- **Clean up branches:** pick from merged, squash-merged and gone branches in one list and delete them together.
- Continue, skip or abort a merge, rebase, cherry-pick or revert that stopped on conflicts.
- Working tree status, stashes and worktrees.
- A repository picker for workspaces with several repositories.
- Links to commits, issues and new pull requests on GitHub, GitLab, Bitbucket and Codeberg. Nothing is sent until you open one.
- Search covers the whole history, not only the loaded commits.
- Deep Scan button in the Findings panel.
- **Graph styles:** 8 ways to draw the network: classic, river, metro map, circuit board, message cards, hearts, cats and bunnies. Exports use the same style.
- **River:** a graph style in which each branch flows out of another and back into it, with its name below, the author's initials on every commit, dots sized by changed lines, and a strip that shows how much changed over time. Point at the strip to see how many lines a commit added and deleted.
- **Settings panel** beside the graph, with previews of every theme and graph style in one place.
- **Zoom:** the graph keeps its proportions at every zoom level. It used to get narrower when zooming out and wider when zooming in.
- **Secrets in the history:** the deep scan also finds files that look like secrets in old commits and on other branches, and says whether they were pushed.
- **Keys inside files:** the deep scan finds private keys and tokens of well-known services in files with ordinary names. It never shows the key itself.
- **Open branches that conflict with each other:** the deep scan compares your unmerged branches with each other and with those that others are working on. Where `develop` is in use, feature branches are compared with it instead of the default branch.
- **Squash merges after the target moved:** branches that were squash-merged or rebased are recognized even when other work landed in between. A branch whose changes were reverted no longer counts as finished in the cleanup list. One whose changes may be gone again is listed, but not selected for deletion.
- **See what a finding is about:** every branch in the health panel has a button that shows it in the graph, and every file one that opens it, a key on its line. People with several identities can be shown by their commits.
- **Health and settings open at the side** in narrow windows too, so the graph stays in view.
- **Merges that lost changes:** the deep scan repeats old merges in a temporary place and reports those that threw away changes git would have kept.
- **Repository health:** long-lived branches such as `staging` or `production` are no longer offered for deletion, and branches merged into `develop` only are now found. Public keys, shared addresses and harmless back-merges no longer raise a warning. More kinds of credential files and commits dated in the future are found.
- **Fewer false alarms:** a merge that kept nothing of the other side is a warning only when something is really missing, content that was moved to other files no longer counts as lost, lost release notes and changes of an older release line are notes, and public keys and certificates are told apart from private keys. People with several identities, odd commit dates and keys in test folders are now notes instead of warnings, so `--fail-on warn` no longer stops on them.
- **Faster Deep Scan:** merges are repeated together instead of one at a time, which takes about half the time in repositories with many merges.
- **Readability:** a top bar that fits windows as narrow as a side bar.
- **Branches in one piece:** a branch whose commits were made in the same second could be drawn as two.
- **Mouse wheel:** choose in the settings whether it moves the graph or zooms. Moving stays the default.
- Two pink themes: Strawberry Milk and Cherry Night.

### Changed

- **Fewer color themes:** Tokyo Night, Catppuccin Mocha, Nord, Gruvbox Dark and Solarized Light are gone. A setting that names one of them now counts as Auto, which picks a light or dark palette to match VS Code.
- The toolbar is ordered in three groups: repository and sync, search with its filters, and views. Pull and Push show how many commits are waiting.
- Branch names take the color of their line, and the commit list shows author initials.
- The graph no longer opens on startup and no longer fetches in the background by default. Turn these on with `gitNetworkLive.autoOpen` and `gitNetworkLive.autoFetchIntervalSeconds`.
- Several merged branches now show as one finding instead of one per branch.
- The extension uses the Git executable from your `git.path` user setting.
- MCP: `--allow-root` now also covers a repository's Git directory and object stores. For a linked worktree, allow the main repository too.
- CLI and MCP ignore `mailmap.file` and `mailmap.blob`. A `.mailmap` in the repository still applies.

### Fixed

- Checkout, branch creation, merge and cherry-pick now run your Git hooks and sign commits when you have signing turned on. Both were silently skipped before.
- Live updates work in linked worktrees and submodules.
- Deep Scan results stay in the list after a refresh, until a branch or tag changes.
- Repositories with very large commit messages load.
- Deep Scan reports files it could not measure in partial clones.

### Security

- Conflict checks no longer run merge or filter programs that a repository configures. This affected Deep Scan in the extension, the CLI and the MCP server.
- An MCP client can no longer read a repository outside `--allow-root` through links or alternate object stores.
- Control characters are removed from Git error messages.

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
