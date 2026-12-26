import * as vscode from 'vscode';
import { showFileContent } from './gitService';

export const DIFF_SCHEME = 'git-network-live-diff';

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

  async provideTextDocumentContent(uri: vscode.Uri, _token: vscode.CancellationToken): Promise<string> {
    if (!this.repoRoot) return '';
    const params = new URLSearchParams(uri.query);
    const repo = params.get('repo');
    // Prevent stale diff tabs from reading files out of a newly opened repository.
    if (repo && repo !== this.repoRoot) return '';
    const side = params.get('side') ?? (uri.authority === 'right' ? 'right' : 'left');
    const revision = side === 'left' ? (params.get('a') ?? '') : (params.get('b') ?? '');
    const path = params.get('path') ?? '';
    if (!path) return '';
    return showFileContent(this.repoRoot, revision, path);
  }
}
