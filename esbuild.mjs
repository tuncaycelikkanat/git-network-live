import { chmodSync, readFileSync, rmSync } from 'fs';
import * as esbuild from 'esbuild';

const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
const watch = process.argv.includes('--watch');
const common = {
  bundle: true,
  minify: !watch,
  sourcemap: watch,
  logLevel: 'info',
  target: 'es2022',
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
  },
};

const extensionConfig = {
  ...common,
  entryPoints: ['src/extension.ts'],
  outfile: 'out/extension.js',
  platform: 'node',
  format: 'cjs',
  external: ['vscode'],
};

const cliConfig = {
  ...common,
  entryPoints: ['src/cli.ts'],
  outfile: 'out/cli.js',
  platform: 'node',
  format: 'cjs',
  banner: {
    js: '#!/usr/bin/env node',
  },
};

const mcpConfig = {
  ...common,
  entryPoints: ['src/mcp.ts'],
  outfile: 'out/mcp.js',
  platform: 'node',
  format: 'cjs',
  banner: {
    js: '#!/usr/bin/env node',
  },
};

const webviewConfig = {
  ...common,
  entryPoints: ['webview/index.tsx'],
  outfile: 'webview/dist/webview.js',
  format: 'iife',
  jsx: 'automatic',
  jsxImportSource: 'preact',
  define: {
    ...common.define,
    'process.env.NODE_ENV': '"production"',
  },
};

function ensureExecutable(files) {
  if (process.platform === 'win32') return;
  for (const file of files) {
    try {
      chmodSync(file, 0o755);
    } catch {
      // ignore if file does not exist yet
    }
  }
}

async function run() {
  if (!watch) {
    for (const file of [
      'out/extension.js.map',
      'out/cli.js.map',
      'out/mcp.js.map',
      'webview/dist/webview.js.map',
      'webview/dist/webview.css.map',
    ]) {
      rmSync(file, { force: true });
    }
  }

  if (watch) {
    const extensionCtx = await esbuild.context(extensionConfig);
    const cliCtx = await esbuild.context(cliConfig);
    const mcpCtx = await esbuild.context(mcpConfig);
    const webviewCtx = await esbuild.context(webviewConfig);
    await Promise.all([extensionCtx.watch(), cliCtx.watch(), mcpCtx.watch(), webviewCtx.watch()]);
    console.log('watching for changes...');
    return;
  }

  await esbuild.build(extensionConfig);
  await esbuild.build(cliConfig);
  await esbuild.build(mcpConfig);
  await esbuild.build(webviewConfig);
  ensureExecutable(['out/cli.js', 'out/mcp.js']);
  console.log('built out/extension.js, out/cli.js, out/mcp.js and webview/dist/webview.js');
}

run().catch((error) => {
  console.error(error);
  process.exit(1);
});
