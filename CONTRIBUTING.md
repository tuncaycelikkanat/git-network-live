# Contributing

Bug reports and pull requests are welcome. For a bug, say which VS Code and Git versions you use, and add the smallest repository or commands that show it.

## Set up

```bash
npm install
npm run watch
```

In another terminal, open VS Code with your copy of the extension:

```bash
code --extensionDevelopmentPath="$PWD"
```

## Before a pull request

```bash
npm run typecheck
npm run lint
npm run format:check
npm test
npm run test:e2e
```

## Where things are

- `src/gitRunner.ts` starts Git. Use `read` for anything that only looks: it ignores hooks and other programs a repository can configure, except content filters during `git status`. The CLI and the MCP server may use nothing else.
- `src/gitOps.ts` holds the operations that change a repository. `src/gitActions.ts` adds the dialogs and undo.
- `src/graphLayout.ts` and `src/listLayout.ts` place commits. They know nothing about the page.
- `webview/` is the page. It sends what the user wants; the extension looks refs up again before acting on them.

A new action that can lose work must say what would be lost, and must stop when the branch has moved since the dialog opened. Test it against a real repository, as in `test/gitActions.test.ts`.
