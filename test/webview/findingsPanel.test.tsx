// @vitest-environment jsdom
import { fireEvent, render } from '@testing-library/preact';
import { describe, expect, it, vi } from 'vitest';
import type { Finding } from '../../src/findings';
import { isWebviewToHost } from '../../src/types';
import { FindingsPanel } from '../../webview/components/FindingsPanel';

const sampleFindings: Finding[] = [
  {
    id: 'f-111111',
    rule: 'noop-merge',
    sev: 'warn',
    conf: 'certain',
    summary: 'Merge commit leaves first-parent tree unchanged',
    evidence: [{ fact: 'merge_tree_equals_first_parent', sha: 'deadbeef' }],
    untrusted: { commit: 'deadbeef', subject: 'Merge branch main' },
    benign: ['intentional -s ours merge'],
    fix: { risk: 'none', needs_human: true, hint: 'confirm the merge was intentional' },
  },
  {
    id: 'f-222222',
    rule: 'identity-split',
    sev: 'info',
    conf: 'likely',
    summary: '2 git identities look like one author',
    evidence: [{ fact: 'similar_name', count: 5 }],
    untrusted: { names: ['Kerem Acar', 'kerem acar'] },
    benign: ['two different people'],
    fix: { risk: 'local_write', needs_human: true, hint: 'add .mailmap entry' },
  },
];

describe('isWebviewToHost runtime IPC guard', () => {
  it('accepts valid messages and rejects malformed or unknown payloads', () => {
    expect(isWebviewToHost({ type: 'ready' })).toBe(true);
    expect(isWebviewToHost({ type: 'setTheme', theme: 'tokyo-night' })).toBe(true);
    expect(isWebviewToHost({ type: 'loadCommitFiles', sha: 'abc12345' })).toBe(true);
    expect(isWebviewToHost({ type: 'openDiff', a: '1111111', b: '2222222', path: 'x.ts', title: 'diff' })).toBe(true);
    expect(isWebviewToHost({ type: 'openDiff', a: '', b: '2222222', path: 'x.ts', title: 'diff' })).toBe(true);
    expect(isWebviewToHost({ type: 'suppressFinding', id: 'f-111111' })).toBe(true);
    expect(isWebviewToHost({ type: 'unsuppressFinding', id: 'f-111111abcdef' })).toBe(true);

    expect(isWebviewToHost(null)).toBe(false);
    expect(isWebviewToHost('ready')).toBe(false);
    expect(isWebviewToHost({ type: 'unknown' })).toBe(false);
    expect(isWebviewToHost({ type: 'setTheme', theme: 'not-a-theme' })).toBe(false);
    expect(isWebviewToHost({ type: 'loadCommitFiles', sha: 123 })).toBe(false);
    expect(isWebviewToHost({ type: 'suppressFinding' })).toBe(false);
    expect(isWebviewToHost({ type: 'suppressFinding', id: 'evil-id' })).toBe(false);
    expect(isWebviewToHost({ type: 'openDiff', a: '1', b: '2', path: 'x.ts', title: 'd' })).toBe(false);
    expect(
      isWebviewToHost({ type: 'openDiff', a: '1111111', b: '2222222', path: 'x.ts', title: 'd', oldPath: 42 }),
    ).toBe(false);
  });
});

describe('FindingsPanel', () => {
  it('renders findings, focuses commit SHA, mutes and restores muted items', () => {
    const onFocusSha = vi.fn();
    const onSuppress = vi.fn();
    const onUnsuppress = vi.fn();
    const onClose = vi.fn();

    const { container, rerender } = render(
      <FindingsPanel
        findings={sampleFindings}
        suppressed={new Set()}
        onClose={onClose}
        onFocusSha={onFocusSha}
        onSuppress={onSuppress}
        onUnsuppress={onUnsuppress}
      />,
    );

    expect(container.querySelector('.drawer-title')?.textContent).toBe('Findings (2)');
    expect(container.querySelectorAll('.finding-card')).toHaveLength(2);
    expect(container.textContent).toContain('f-111111');
    expect(container.textContent).toContain('Kerem Acar, kerem acar');

    fireEvent.click(Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('Focus'))!);
    expect(onFocusSha).toHaveBeenCalledWith('deadbeef');

    fireEvent.click(Array.from(container.querySelectorAll('button')).find((b) => b.textContent === 'Mute')!);
    expect(onSuppress).toHaveBeenCalledWith('f-111111');

    rerender(
      <FindingsPanel
        findings={sampleFindings}
        suppressed={new Set(['f-111111'])}
        onClose={onClose}
        onFocusSha={onFocusSha}
        onSuppress={onSuppress}
        onUnsuppress={onUnsuppress}
      />,
    );
    expect(container.querySelector('.drawer-title')?.textContent).toBe('Findings (1)');
    fireEvent.click(container.querySelector('.findings-muted-toggle')!);
    expect(container.querySelectorAll('.finding-card')).toHaveLength(1);
    fireEvent.click(Array.from(container.querySelectorAll('button')).find((b) => b.textContent === 'Restore')!);
    expect(onUnsuppress).toHaveBeenCalledWith('f-111111');

    // Re-rendering with empty suppressed set must automatically return to active findings (not stranded on empty muted view).
    rerender(
      <FindingsPanel
        findings={sampleFindings}
        suppressed={new Set()}
        onClose={onClose}
        onFocusSha={onFocusSha}
        onSuppress={onSuppress}
        onUnsuppress={onUnsuppress}
      />,
    );
    expect(container.querySelectorAll('.finding-card')).toHaveLength(2);
    expect(container.querySelector('.drawer-empty')).toBeNull();

    fireEvent.click(container.querySelector('.drawer .icon-button')!);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('shows empty state when there are no active findings', () => {
    const { container } = render(
      <FindingsPanel
        findings={[]}
        suppressed={new Set()}
        onClose={() => {}}
        onFocusSha={() => {}}
        onSuppress={() => {}}
        onUnsuppress={() => {}}
      />,
    );
    expect(container.querySelector('.drawer-empty')?.textContent).toBe('No active findings');
  });
});
