import { readFileSync } from 'fs';
import { join } from 'path';
import * as vscode from 'vscode';
import type { WebviewToHost } from './types';

export function createNonce(): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => chars[byte % chars.length]).join('');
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
  onMessage: (message: WebviewToHost) => void,
  cacheVersion = '',
): vscode.WebviewPanel {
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
      localResourceRoots: [extensionUri],
    },
  );

  const nonce = createNonce();
  const scriptUri = panel.webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'webview', 'dist', 'webview.js'));
  const styleUri = panel.webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'webview', 'dist', 'webview.css'));

  panel.webview.html = getWebviewHtml(styleUri, scriptUri, nonce, cacheVersion, loadInlineCss(extensionUri));
  panel.webview.onDidReceiveMessage(onMessage);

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
): string {
  const style = withCache(styleUri, cacheVersion);
  const script = withCache(scriptUri, cacheVersion);
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}' 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'none';" />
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
  <link rel="stylesheet" href="${style}" />
  ${inlineCss ? `<style>\n${inlineCss}\n  </style>` : ''}
  <title>Git Network</title>
</head>
<body>
  <div id="root"></div>
  <script nonce="${nonce}" src="${script}"></script>
</body>
</html>`;
}
