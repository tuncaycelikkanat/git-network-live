import { randomBytes } from 'crypto';
import { readFileSync } from 'fs';
import { join } from 'path';
import * as vscode from 'vscode';
import { isWebviewToHost, type WebviewToHost } from './types';

export function createNonce(): string {
  return randomBytes(24).toString('base64url');
}

function loadInlineCss(extensionUri: vscode.Uri): string {
  try {
    return readFileSync(join(extensionUri.fsPath, 'webview', 'dist', 'webview.css'), 'utf8');
  } catch {
    return '';
  }
}

export function createGraphPanel(
  extensionUri: vscode.Uri,
  title: string,
  onMessage: (message: WebviewToHost) => void | Promise<void>,
  cacheVersion = '',
): vscode.WebviewPanel {
  const distRoot = vscode.Uri.joinPath(extensionUri, 'webview', 'dist');
  const panel = vscode.window.createWebviewPanel(
    'gitNetworkLive.graph',
    title,
    {
      viewColumn: vscode.ViewColumn.Active,
      preserveFocus: false,
    },
    {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: [distRoot],
    },
  );

  const nonce = createNonce();
  const scriptUri = panel.webview.asWebviewUri(vscode.Uri.joinPath(distRoot, 'webview.js'));
  const styleUri = panel.webview.asWebviewUri(vscode.Uri.joinPath(distRoot, 'webview.css'));

  panel.webview.html = getWebviewHtml(
    styleUri,
    scriptUri,
    nonce,
    cacheVersion,
    loadInlineCss(extensionUri),
    panel.webview.cspSource,
  );
  panel.webview.onDidReceiveMessage((raw: unknown) => {
    if (!isWebviewToHost(raw)) return;
    void Promise.resolve(onMessage(raw)).catch(() => undefined);
  });

  return panel;
}

function withCache(uri: vscode.Uri, cacheVersion: string): string {
  const base = uri.toString();
  if (!cacheVersion) return base;
  const separator = base.includes('?') ? '&' : '?';
  return `${base}${separator}v=${encodeURIComponent(cacheVersion)}`;
}

export function getWebviewHtml(
  styleUri: vscode.Uri,
  scriptUri: vscode.Uri,
  nonce: string,
  cacheVersion = '',
  inlineCss = '',
  cspSource = "'self'",
): string {
  const style = withCache(styleUri, cacheVersion);
  const script = withCache(scriptUri, cacheVersion);
  const safeInlineCss = inlineCss.replace(/<\/style/gi, '<\\/style');
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src ${cspSource} 'unsafe-inline'; img-src ${cspSource} data: blob:; font-src ${cspSource} data:; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none';" />
  <style>
    html, body, #root { height: 100% !important; }
    body { margin: 0 !important; overflow: hidden !important; }
    .app { height: 100% !important; display: flex !important; flex-direction: column !important; min-height: 0 !important; }
    .main { flex: 1 1 auto !important; min-height: 0 !important; display: flex !important; }
    .canvas-column { flex: 1 1 auto !important; min-width: 0 !important; min-height: 0 !important; display: flex !important; flex-direction: column !important; }
    .canvas-scroll { flex: 1 1 auto !important; min-height: 0 !important; position: relative !important; overflow: hidden !important; }
    .canvas-viewport { position: absolute !important; inset: 0 !important; overflow: hidden !important; }
    .network-svg { display: block !important; }
  </style>
  ${safeInlineCss ? `<style>\n${safeInlineCss}\n  </style>` : `<link rel="stylesheet" href="${style}" />`}
  <title>Git Network</title>
</head>
<body>
  <div id="root"></div>
  <script nonce="${nonce}" src="${script}"></script>
</body>
</html>`;
}
