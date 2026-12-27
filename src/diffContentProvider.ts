import * as vscode from 'vscode';
import { showFileContent } from './gitService';

export const DIFF_SCHEME = 'git-network-live-diff';

function normalizeRepoPath(p: string): string {
  const normalized = p.replace(/\\/g, '/').replace(/\/+$/, '');
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

export interface DiffQueryPayload {
  repo?: string;
  side?: 'left' | 'right';
  a?: string;
  b?: string;
  path?: string;
}

function parseDiffQuery(query: string): DiffQueryPayload {
  if (query.startsWith('{')) {
    try {
      const parsed = JSON.parse(query) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as DiffQueryPayload;
      }
    } catch {
      return {};
    }
  }
  const params = new URLSearchParams(query);
  const side = params.get('side');
  return {
    repo: params.get('repo') ?? undefined,
    side: side ? (side === 'left' ? 'left' : 'right') : undefined,
    a: params.get('a') ?? undefined,
    b: params.get('b') ?? undefined,
    path: params.get('path') ?? undefined,
  };
}

/**
 * Serves the left/right sides of a diff directly from Git objects, so the
 * webview never receives file contents and the extension host stays the only
 * process touching the repository.
 */
export class DiffContentProvider implements vscode.TextDocumentContentProvider {
  private repoRoot: string | null = null;

  setRepoRoot(repoRoot: string | null): void {
    this.repoRoot = repoRoot;
  }

  async provideTextDocumentContent(uri: vscode.Uri, token?: vscode.CancellationToken): Promise<string> {
    if (!this.repoRoot || token?.isCancellationRequested) return '';
    const payload = parseDiffQuery(uri.query);
    if (payload.repo && normalizeRepoPath(payload.repo) !== normalizeRepoPath(this.repoRoot)) {
      return '';
    }
    const side = payload.side ?? (uri.authority === 'right' ? 'right' : 'left');
    const revision = side === 'left' ? (payload.a ?? '') : (payload.b ?? '');
    const filePath = payload.path ?? '';
    if (!filePath) return '';
    const content = await showFileContent(this.repoRoot, revision, filePath);
    if (token?.isCancellationRequested) return '';
    return content;
  }
}
