# Git Network Live

A Git graph for VS Code that shows which branches will conflict before you merge them.

![The network graph above the commit list, with a commit open on the right](https://raw.githubusercontent.com/tuncaycelikkanat/git-network-live/main/media/graph.png)

It runs on your machine with your own Git. No account, no telemetry, and nothing to unlock.

## What you can do

**See the history two ways.** The network draws branches from left to right along a time axis. The list below it shows every commit with its message, author and date. Selecting a commit in one selects it in the other, and you can show only one of them.

**Know about conflicts early.** Branches that would conflict with the one you have checked out get a warning sign, and the merge menu says how many files are affected. The check never touches your working tree. It needs Git 2.38 or later and covers the 60 most recently updated branches.

![The menu of a branch, with a note that merging it conflicts in one file](https://raw.githubusercontent.com/tuncaycelikkanat/git-network-live/main/media/branch-menu.png)

**Work from the graph.** Right-click a commit, branch, tag or stash to check out, merge, rebase, cherry-pick, revert, reset, push, tag, stash, or open a worktree. Your hooks run and your signing settings apply, as in a terminal.

**Take it back.** Most local actions can be undone with one click. Undo refuses when the repository has changed in the meantime, so it does not overwrite newer work.

**Clean up old branches.** Pick from merged, squash-merged and gone branches in one list. Branches that are not merged start unticked.

**Pick a look.** The settings button in the toolbar opens a panel with every theme and graph style, and lets you choose whether the mouse wheel moves the graph or zooms. The network can be drawn as a classic graph, a river of flowing branches, metro map, circuit board or message cards, or with hearts, cats or bunnies. Try the Strawberry Milk or Cherry Night theme with them.

**Search everything.** Search by message, author, branch, tag or SHA across the whole history, not only the commits on screen.

**Compare.** Mark two commits to see the files that differ, and open any of them in VS Code's diff editor.

**Check repository health.** Find stale branches, one person with several identities, files that look like secrets, even in old commits, keys inside files, open branches that conflict with each other, merges that silently lost someone's changes, large files and more. Slower checks run only when you ask for a deep scan.

## Before something is lost

Actions that rewrite or remove work ask first, and the dialog says what would go: how many commits exist only on that branch, how many files have uncommitted changes, and which commit to return to. A force push needs a second confirmation. It is offered only when you have fetched the commits it would remove, and it stops if someone has pushed since.

## Open it

Run **Git Network Live: Open Network Graph** from the Command Palette, or click **Network** in the status bar or the icon in the Source Control title bar.

Press `?` in the graph for all keyboard shortcuts. The most useful ones:

| Key          | Action                   |
| ------------ | ------------------------ |
| `↑` `↓`      | Move between commits     |
| `Enter`      | Open details             |
| `Space`      | Mark a commit to compare |
| `/`          | Search                   |
| `Shift+F10`  | Open the menu            |
| `Ctrl+wheel` | Zoom the network         |

## Settings

- `gitNetworkLive.initialCommits` (default `250`)
- `gitNetworkLive.loadMoreStep` (default `250`)
- `gitNetworkLive.autoFetchIntervalSeconds` (default `0`, which is off; set seconds to fetch and prune while the graph is open)
- `gitNetworkLive.showRemoteRefs` (default `true`)
- `gitNetworkLive.dedupeTrackingRefs` (default `true`)
- `gitNetworkLive.autoOpen` (default `false`)
- `gitNetworkLive.theme` (default `"auto"`, 7 themes)
- `gitNetworkLive.authorColors` (default `{}`)
- `gitNetworkLive.authorAliases` (default `{}`)

## Command line

The same health checks run outside VS Code, for example in CI.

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

## MCP server

`git-network-live mcp` lets an AI agent ask about a repository's health. It has three tools, `health`, `findings` and `explain`, and none of them can change anything.

It only reads repositories inside the folders you pass with `--allow-root`, or the current folder when you pass none. A linked worktree also needs its main repository to be allowed. Control characters are removed from commit messages, branch names and paths. They are still text written by other people, so an agent should not follow instructions in them.

## Privacy and security

- The extension contacts no service of its own. Fetch, pull and push talk to your remotes through Git. Background fetch is off by default.
- Reading a repository does not run its hooks, merge drivers or diff programs. Git does run configured content filters, such as Git LFS, when the extension checks your working tree. The CLI and the MCP server never do that.
- It needs a trusted workspace.
- The graph page cannot load anything from the network.

## Development

```bash
npm install
npm test
npm run test:e2e
```

`test:e2e` downloads a copy of VS Code on the first run and clicks through the graph in it. See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

Git Network Live is dual-licensed:

- **Open Source:** Free for community and open-source use under the [GNU General Public License v3.0 (GPL-3.0-only)](LICENSE).
- **Commercial License:** Available for organizations that wish to embed, redistribute, or integrate Git Network Live into proprietary or closed-source commercial systems without GPLv3 copyleft obligations. For commercial licensing inquiries, contact the author via [GitHub](https://github.com/tuncaycelikkanat).
