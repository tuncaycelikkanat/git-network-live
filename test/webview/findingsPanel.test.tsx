// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/preact';
import { describe, expect, it, vi } from 'vitest';
import type { Finding } from '../../src/findings';
import { isWebviewToHost } from '../../src/types';
import { describeSkipped, FindingsPanel } from '../../webview/components/FindingsPanel';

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
    expect(isWebviewToHost({ type: 'setTheme', theme: 'dracula' })).toBe(true);
    const requestSizes = (shas: unknown) => isWebviewToHost({ type: 'requestSizes', shas });
    expect(requestSizes(['a'.repeat(40)])).toBe(true);
    expect(requestSizes(Array(301).fill('a'.repeat(40)))).toBe(false);
    for (const shas of [undefined, [], ['--all'], ['HEAD'], [3]]) expect(requestSizes(shas)).toBe(false);
    expect(isWebviewToHost({ type: 'loadCommitFiles', sha: 'abc12345' })).toBe(true);
    expect(isWebviewToHost({ type: 'openDiff', a: '1111111', b: '2222222', path: 'x.ts', title: 'diff' })).toBe(true);
    expect(isWebviewToHost({ type: 'openDiff', a: '', b: '2222222', path: 'x.ts', title: 'diff' })).toBe(true);
    expect(isWebviewToHost({ type: 'suppressFinding', id: 'f-111111' })).toBe(true);
    const openFound = (rest: object) => isWebviewToHost({ type: 'openFound', path: 'a.ts', ...rest });
    expect([{}, { line: 3 }, { sha: 'abc12345' }].every(openFound)).toBe(true);
    expect([{ path: '' }, { line: 0 }, { line: '3' }, { line: 1.5 }, { sha: '--output=x' }].some(openFound)).toBe(
      false,
    );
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

type Props = Parameters<typeof FindingsPanel>[0];

const makeProps = (overrides: Partial<Props> = {}): Props =>
  ({
    findings: sampleFindings,
    suppressed: new Set(),
    deepScanned: false,
    deepScanning: false,
    deepSkipped: [],
    onRunDeepScan: vi.fn(),
    branchTips: {},
    onFocusSha: vi.fn(),
    onOpenFile: vi.fn(),
    onShowIdentities: vi.fn(),
    onCleanup: vi.fn(),
    onSuppress: vi.fn(),
    onUnsuppress: vi.fn(),
    ...overrides,
  }) as Props;

const cards = () => document.querySelectorAll('.finding');
const button = (name: string | RegExp) => screen.getByRole('button', { name }) as HTMLButtonElement;

describe('FindingsPanel', () => {
  it('offers no commit to show for a finding about a file', () => {
    const file: Finding = {
      ...sampleFindings[0],
      id: 'f-333333',
      rule: 'large-blob',
      untrusted: { path: 'big.bin' },
    };
    render(<FindingsPanel {...makeProps({ findings: [file] })} />);
    expect(screen.getByText('big.bin')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Show/ })).toBeNull();
  });

  it('lists findings by severity, focuses a commit, mutes and restores', () => {
    const props = makeProps({ findings: [...sampleFindings].reverse() });
    const { container, rerender } = render(<FindingsPanel {...props} />);
    expect(cards()).toHaveLength(2);
    expect(cards()[0].textContent).toContain('Warning');
    expect(container.textContent).toContain('Kerem Acar, kerem acar');

    fireEvent.click(button('Show deadbeef'));
    expect(props.onFocusSha).toHaveBeenCalledWith('deadbeef');
    fireEvent.click(screen.getAllByRole('button', { name: 'Mute' })[0]);
    expect(props.onSuppress).toHaveBeenCalledWith('f-111111');

    rerender(<FindingsPanel {...props} suppressed={new Set(['f-111111'])} />);
    expect(cards()).toHaveLength(1);
    fireEvent.click(button('Show muted (1)'));
    fireEvent.click(button('Restore'));
    expect(props.onUnsuppress).toHaveBeenCalledWith('f-111111');

    // Restoring the last muted finding must not leave an empty muted view behind.
    rerender(<FindingsPanel {...props} suppressed={new Set()} />);
    expect(cards()).toHaveLength(2);
  });

  it('offers a branch cleanup only for findings about finished branches', () => {
    const finished = { ...sampleFindings[1], id: 'f-333333', rule: 'merged-not-deleted' as const };
    const props = makeProps({ findings: [sampleFindings[0], finished] });
    const { rerender } = render(<FindingsPanel {...props} />);
    fireEvent.click(button('Clean up branches…'));
    expect(props.onCleanup).toHaveBeenCalledTimes(1);
    rerender(<FindingsPanel {...props} cleanupDisabled="Finish or abort the merge first" />);
    expect(button('Clean up branches…').disabled).toBe(true);
  });

  it('leads to every branch it names, as far as it is known', () => {
    const grouped: Finding = {
      ...sampleFindings[1],
      rule: 'merged-not-deleted',
      evidence: [
        { fact: 'branch_count', count: 5 },
        { fact: 'branches_not_listed', count: 2 },
      ],
      untrusted: { branches: ['fix/a', 'fix/b', 'constructor'] },
    };
    const conflict: Finding = {
      ...sampleFindings[1],
      id: 'f-444444',
      rule: 'branches-conflict',
      evidence: [{ fact: 'merge_tree_conflict', sha: 'cafe1234', count: 1 }],
      untrusted: { branch: 'mine', conflicts_with: ['origin/theirs'], files: ['src/a.ts', 'cut/off…'] },
    };
    const branchTips = { 'fix/a': 'a'.repeat(40), 'fix/b': 'b'.repeat(40), 'origin/theirs': 'c'.repeat(40) };
    const props = makeProps({ findings: [grouped, conflict], branchTips });
    const { container } = render(<FindingsPanel {...props} />);
    fireEvent.click(button(/fix\/b/));
    expect(props.onFocusSha).toHaveBeenLastCalledWith('b'.repeat(40));
    expect(container.textContent).toContain('and 2 more');
    // Nothing to go to: neither a button nor something inherited from Object.
    expect(screen.queryByRole('button', { name: /constructor/ })).toBeNull();
    fireEvent.click(button(/mine/));
    expect(props.onFocusSha).toHaveBeenLastCalledWith('cafe1234');
    fireEvent.click(button(/theirs/));
    expect(props.onFocusSha).toHaveBeenLastCalledWith('c'.repeat(40));
    fireEvent.click(button(/a\.ts/));
    expect(props.onOpenFile).toHaveBeenLastCalledWith({ path: 'src/a.ts', sha: 'cafe1234' });
    expect(screen.queryByRole('button', { name: /cut/ })).toBeNull();
  });

  it('opens a key on its line, and a deleted secret where it was added', () => {
    const key: Finding = {
      ...sampleFindings[0],
      rule: 'secret-in-file',
      evidence: [{ fact: 'matches_known_format', sha: 'b10bb10b', count: 12 }],
      untrusted: { path: 'src/config.ts' },
    };
    const old: Finding = {
      ...sampleFindings[0],
      id: 'f-555555',
      rule: 'secret-in-history',
      evidence: [
        { fact: 'added_in', sha: 'add0add0' },
        { fact: 'removed_in', sha: 'de1e7ed0' },
      ],
      untrusted: { path: '.env' },
    };
    const props = makeProps({ findings: [key, old] });
    render(<FindingsPanel {...props} />);
    fireEvent.click(button(/config\.ts/));
    expect(props.onOpenFile).toHaveBeenLastCalledWith({ path: 'src/config.ts', line: 12 });
    fireEvent.click(button(/\.env/));
    expect(props.onOpenFile).toHaveBeenLastCalledWith({ path: '.env', sha: 'add0add0' });
    fireEvent.click(button('Show where it was removed'));
    expect(props.onFocusSha).toHaveBeenLastCalledWith('de1e7ed0');
    expect(screen.queryByRole('button', { name: /^Show [0-9a-f]{8}$/ })).toBeNull();
  });

  it('says in words what a deep scan left out', () => {
    expect(describeSkipped(['branches-conflict:overflow: capped_at_12'])).toBe(
      'Deep scan complete. Only the 12 newest branches were compared with each other.',
    );
    expect(describeSkipped(['merge-lost-changes: out_of_time_7_not_checked', 'new-rule: some_reason'])).toBe(
      'Deep scan was partial. Not fully checked: merges that lost changes (ran out of time, 7 not checked), new-rule (some reason).',
    );
  });

  it('shows deep scan progress and marks a partial scan', () => {
    const props = makeProps({ findings: [] });
    const { container, rerender } = render(<FindingsPanel {...props} />);
    expect(container.textContent).toContain('No problems found');
    fireEvent.click(button('Run deep scan'));
    expect(props.onRunDeepScan).toHaveBeenCalledTimes(1);
    rerender(<FindingsPanel {...props} deepScanning />);
    expect(button('Scanning…').disabled).toBe(true);
    rerender(<FindingsPanel {...props} deepScanned />);
    expect(container.querySelector('.scan-state')?.textContent).toBe('Deep scan complete.');
    rerender(<FindingsPanel {...props} deepScanned deepSkipped={['large-blob']} />);
    expect(container.querySelector('.scan-state')?.textContent).toBe(
      'Deep scan was partial. Not fully checked: large files.',
    );
  });

  it('folds many findings of one rule into a single row', () => {
    const many = Array.from({ length: 5 }, (_, i) => ({ ...sampleFindings[1], id: `f-33333${i}` }));
    render(<FindingsPanel {...makeProps({ findings: [...many, sampleFindings[0]] })} />);
    const group = document.querySelector('details.finding-group') as HTMLDetailsElement;
    expect(group.open).toBe(false);
    expect(group.querySelector('summary')!.textContent).toContain('People with several identities 5');
    expect(group.querySelectorAll('.finding')).toHaveLength(5);
    expect(cards()).toHaveLength(6);
  });
});
