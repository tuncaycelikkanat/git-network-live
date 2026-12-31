// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../webview/App';
import type { Finding } from '../../src/findings';
import type { HostToWebview, WebviewToHost } from '../../src/types';
import {
  allCommits,
  config,
  filesForSha,
  initialData,
  makeAppendedWithDuplicate,
  makeCompareFiles,
  makeWorking,
} from '../helpers/fixture';

let posted: WebviewToHost[] = [];
let saved: unknown;

const send = (message: HostToWebview) => {
  act(() => {
    window.dispatchEvent(new MessageEvent('message', { data: message }));
  });
};

const open = async (data = initialData, themeConfig = config) => {
  send({ type: 'init', data, config: themeConfig });
  await waitFor(() => expect(row(data.commits[0].sha)).not.toBeNull());
};

const row = (sha: string) => document.querySelector<HTMLElement>(`.commit-list [data-id="${sha}"]`);
const rowShas = () =>
  Array.from(document.querySelectorAll('.commit-list [role="row"][data-id]'), (item) => item.getAttribute('data-id'));
const nodes = () => Array.from(document.querySelectorAll<SVGElement>('g[data-node]'));
const last = <T extends WebviewToHost['type']>(type: T) =>
  posted.filter((item): item is Extract<WebviewToHost, { type: T }> => item.type === type).at(-1);
const count = (type: WebviewToHost['type']) => posted.filter((item) => item.type === type).length;
const button = (name: string | RegExp) => screen.getByRole('button', { name }) as HTMLButtonElement;
const dock = () => document.querySelector<HTMLElement>('.dock');
const searchInput = () => screen.getByRole('textbox', { name: 'Search commits' }) as HTMLInputElement;
const search = (value: string) => fireEvent.input(searchInput(), { target: { value } });
const openRowMenu = (sha: string) => fireEvent.contextMenu(row(sha)!, { clientX: 300, clientY: 200 });
const menuItem = (name: string | RegExp) => fireEvent.click(screen.getByRole('menuitem', { name }));
const wait = (ms: number) => act(() => new Promise((resolve) => setTimeout(resolve, ms)));

describe('App', () => {
  beforeEach(() => {
    posted = [];
    saved = undefined;
    (globalThis as unknown as { acquireVsCodeApi: () => unknown }).acquireVsCodeApi = () => ({
      postMessage: (message: WebviewToHost) => posted.push(message),
      getState: () => saved,
      setState: (state: unknown) => (saved = state),
    });
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(1200);
    document.body.innerHTML = '';
  });
  afterEach(() => vi.restoreAllMocks());

  it('shows a skeleton, then the network above the list', async () => {
    render(<App />);
    expect(posted[0]).toEqual({ type: 'ready' });
    expect(screen.getByRole('status', { name: 'Loading repository' })).toBeTruthy();
    await open();
    expect(screen.queryByRole('status', { name: 'Loading repository' })).toBeNull();
    expect(rowShas()).toEqual(initialData.commits.map((commit) => commit.sha));
    expect(nodes().length).toBeGreaterThan(0);
    expect(document.querySelector('.status-line')?.textContent).toContain('20 of 40 commits loaded');
  });

  it('switches views', async () => {
    render(<App />);
    await open();
    fireEvent.click(button('List'));
    expect(document.querySelector('.network-pane')).toBeNull();
    fireEvent.click(button('Network'));
    expect(document.querySelector('.commit-list')).toBeNull();
    expect(nodes().length).toBeGreaterThan(0);
  });

  it('dims on search without removing commits, and counts and steps through matches', async () => {
    render(<App />);
    await open({ ...initialData, hasMore: false });
    search('kerem');
    const expected = initialData.commits.filter((commit) => /kerem/i.test(commit.subject + commit.authorName));
    await waitFor(() => expect(document.querySelector('.search-count')?.textContent).toBe(`1 of ${expected.length}`));
    expect(rowShas()).toHaveLength(initialData.commits.length);

    fireEvent.keyDown(searchInput(), { key: 'Enter' });
    expect(document.querySelector('.search-count')?.textContent).toBe(`2 of ${expected.length}`);
    fireEvent.keyDown(window, { key: 'F3', shiftKey: true });
    fireEvent.keyDown(window, { key: 'F3', shiftKey: true });
    expect(document.querySelector('.search-count')?.textContent).toBe(`${expected.length} of ${expected.length}`);

    fireEvent.click(button('Only matches'));
    await waitFor(() => expect(rowShas()).toEqual(expected.map((commit) => commit.sha)));
    search('nothing has this text');
    await waitFor(() => expect(screen.getByRole('heading', { name: 'No matches' })).toBeTruthy());
    fireEvent.click(within(document.querySelector<HTMLElement>('.message')!).getByRole('button'));
    await waitFor(() => expect(rowShas()).toHaveLength(initialData.commits.length));
  });

  it('adds older matches to the list, ignores stale replies and pins the selected one', async () => {
    render(<App />);
    await open();
    const drawn = nodes().length;
    const older = allCommits[allCommits.length - 1];
    search(older.sha);
    await waitFor(() => expect(document.querySelector('.search-status')?.textContent).toBe('Searching older commits…'));
    await waitFor(() => expect(last('searchHistory')).toEqual({ type: 'searchHistory', query: older.sha }));

    send({ type: 'searchResults', query: 'stale query', commits: [older], truncated: false });
    expect(row(older.sha)).toBeNull();
    send({ type: 'searchResults', query: older.sha, commits: [older], truncated: false });
    await waitFor(() => expect(row(older.sha)).not.toBeNull());
    expect(document.querySelector('.search-status')?.textContent).toBe('1 older match');
    expect(document.querySelector('.search-count')?.textContent).toBe('1 of 1');
    expect(nodes().length).toBe(drawn);

    fireEvent.click(row(older.sha)!);
    await waitFor(() => expect(last('loadCommitFiles')?.sha).toBe(older.sha));
    expect(dock()).not.toBeNull();
    search('');
    await waitFor(() => expect(document.querySelector('.search-status')).toBeNull());
    expect(row(older.sha)).not.toBeNull();
    expect(dock()).not.toBeNull();
  });

  it('reports a failed history search', async () => {
    render(<App />);
    await open();
    search('abc');
    await waitFor(() => expect(count('searchHistory')).toBe(1));
    send({ type: 'searchResults', query: 'abc', commits: [], truncated: false, failed: true });
    expect(document.querySelector('.search-status')?.textContent).toContain('Could not search older commits');
  });

  it('sends the selected branches with a history search', async () => {
    render(<App />);
    await open();
    fireEvent.click(button('Filter by branch'));
    fireEvent.click(screen.getByRole('checkbox', { name: 'origin/develop' }));
    const tip = initialData.commits.findIndex((commit) => commit.refs.includes('origin/develop'));
    // The tip and everything it contains stay; newer commits go.
    await waitFor(() => expect(rowShas()).toEqual(initialData.commits.slice(tip).map((commit) => commit.sha)));
    search('commit');
    await waitFor(() =>
      expect(last('searchHistory')).toEqual({
        type: 'searchHistory',
        query: 'commit',
        branches: ['origin/develop'],
      }),
    );
  });

  it('filters by author and date, and clears the filters', async () => {
    render(<App />);
    await open();
    fireEvent.click(button('Filter by author'));
    fireEvent.click(screen.getByRole('checkbox', { name: /Kerem Acar/ }));
    const mine = initialData.commits.filter((commit) => commit.authorName === 'Kerem Acar');
    await waitFor(() => expect(rowShas()).toEqual(mine.map((commit) => commit.sha)));
    fireEvent.click(button('Clear filters'));
    await waitFor(() => expect(rowShas()).toHaveLength(initialData.commits.length));

    fireEvent.click(button('Filter by date'));
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2031-01-01' } });
    await waitFor(() => expect(screen.getByRole('heading', { name: 'No commits match the filters' })).toBeTruthy());
  });

  it('appends a page and drops commits that were already loaded', async () => {
    render(<App />);
    await open();
    await waitFor(() => expect(count('loadMore')).toBe(1));
    send({ type: 'update', data: makeAppendedWithDuplicate(), config, appended: true });
    await waitFor(() => expect(rowShas()).toHaveLength(40));
    expect(new Set(rowShas()).size).toBe(40);
    expect(document.querySelector('.status-line')?.textContent).toContain('40 commits');
  });

  it('opens details, ignores files of another commit and opens a diff and a parent', async () => {
    render(<App />);
    await open();
    const [first, second] = initialData.commits;
    fireEvent.click(row(first.sha)!);
    expect(last('loadCommitFiles')).toEqual({ type: 'loadCommitFiles', sha: first.sha });
    send({ type: 'commitFiles', sha: second.sha, files: makeCompareFiles() });
    expect(document.querySelectorAll('.file-main')).toHaveLength(0);
    send({ type: 'commitFiles', sha: first.sha, files: filesForSha(first.sha) });
    expect(document.querySelectorAll('.file-main').length).toBeGreaterThan(0);

    fireEvent.click(document.querySelector('.file-main')!);
    const path = filesForSha(first.sha)[0].path;
    expect(last('openDiff')).toMatchObject({ a: first.parents[0], b: first.sha, path });

    await wait(150);
    fireEvent.click(document.querySelector('.relative')!);
    expect(last('loadCommitFiles')?.sha).toBe(first.parents[0]);
    fireEvent.click(button('Close commit'));
    expect(dock()).toBeNull();
  });

  it('asks for files once when many commits are passed quickly', async () => {
    render(<App />);
    await open();
    row(initialData.commits[0].sha)!.focus();
    for (let i = 0; i < 6; i += 1) fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
    await wait(200);
    expect(count('loadCommitFiles')).toBe(2);
    expect(last('loadCommitFiles')?.sha).toBe(initialData.commits[6].sha);
  });

  it('offers to search for a parent that is not loaded', async () => {
    render(<App />);
    await open();
    const oldest = initialData.commits.at(-1)!;
    fireEvent.click(row(oldest.sha)!);
    fireEvent.click(document.querySelector('.relative')!);
    expect(document.querySelector('.toast')?.textContent).toContain('is not among the loaded commits');
    fireEvent.click(button('Search for it'));
    expect(searchInput().value).toBe(oldest.parents[0]);
  });

  it('marks one commit, explains what is next, compares and swaps', async () => {
    render(<App />);
    await open();
    const [a, b, c] = initialData.commits.map((commit) => commit.sha);
    fireEvent.click(row(a)!, { ctrlKey: true });
    expect(document.querySelector('.compare-hint')?.textContent).toContain(`${a.slice(0, 8)} is marked`);
    expect(count('loadCompareFiles')).toBe(0);
    fireEvent.click(row(b)!, { metaKey: true });
    await waitFor(() => expect(last('loadCompareFiles')).toEqual({ type: 'loadCompareFiles', a, b }));

    send({ type: 'compareFiles', a: b, b: a, files: makeCompareFiles() });
    expect(document.querySelectorAll('.file-main')).toHaveLength(0);
    send({ type: 'compareFiles', a, b, files: makeCompareFiles() });
    expect(document.querySelectorAll('.file-main')).toHaveLength(3);
    fireEvent.click(button('Swap'));
    await waitFor(() => expect(last('loadCompareFiles')).toEqual({ type: 'loadCompareFiles', a: b, b: a }));

    // Unmarking one side and marking another starts a new comparison.
    fireEvent.click(row(b)!, { ctrlKey: true });
    fireEvent.click(row(c)!, { ctrlKey: true });
    await waitFor(() => expect(last('loadCompareFiles')).toEqual({ type: 'loadCompareFiles', a: c, b: a }));
    expect(count('loadCompareFiles')).toBe(3);
  });

  it('compares with HEAD from the menu, unless there is no HEAD', async () => {
    render(<App />);
    await open();
    const { sha } = initialData.commits[4];
    openRowMenu(sha);
    menuItem('Compare with HEAD');
    await waitFor(() =>
      expect(last('loadCompareFiles')).toEqual({ type: 'loadCompareFiles', a: sha, b: initialData.headSha }),
    );
    await open({ ...initialData, headSha: null });
    openRowMenu(sha);
    expect(screen.getByRole('menuitem', { name: /Compare with HEAD/ }).getAttribute('aria-disabled')).toBe('true');
  });

  it('sends Git actions and copies from the menu', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    render(<App />);
    await open();
    const { sha } = initialData.commits[4];
    openRowMenu(sha);
    menuItem('Copy SHA');
    expect(writeText).toHaveBeenCalledWith(sha);
    await waitFor(() => expect(document.querySelector('.toast')?.textContent).toContain('SHA copied'));
    openRowMenu(sha);
    menuItem(/^Create branch/);
    expect(last('action')).toEqual({ type: 'action', action: { kind: 'createBranch', sha } });
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('offers undo in the toast of the action that can be undone', async () => {
    render(<App />);
    await open();
    send({ type: 'working', state: makeWorking({ undoLabel: 'Undo pull', undoId: 1 }) });
    expect(document.querySelector('.toast')).toBeNull();
    fireEvent.click(button('Pull'));
    send({ type: 'toast', message: 'Pulled develop', level: 'info' });
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
    send({ type: 'working', state: makeWorking({ undoLabel: 'Undo pull', undoId: 2 }) });
    fireEvent.click(button('Undo'));
    expect(last('action')).toEqual({ type: 'action', action: { kind: 'undo' } });

    // The working state can also arrive first.
    fireEvent.click(button('Pull'));
    send({ type: 'working', state: makeWorking({ undoLabel: 'Undo pull', undoId: 3 }) });
    send({ type: 'toast', message: 'Pulled develop', level: 'info' });
    expect(button('Undo').title).toBe('Undo pull');
  });

  it('shows the working copy from the operation banner', async () => {
    render(<App />);
    await open();
    send({
      type: 'working',
      state: makeWorking({
        operation: { kind: 'merge' },
        counts: { staged: 0, unstaged: 0, untracked: 0, conflicted: 1 },
        files: [{ path: 'src/a.ts', state: 'conflicted' }],
      }),
    });
    fireEvent.click(button('1 conflicted file'));
    fireEvent.click(within(dock()!).getByRole('button', { name: /a\.ts/ }));
    expect(last('openChange')).toEqual({ type: 'openChange', path: 'src/a.ts', state: 'conflicted' });
  });

  it('counts only problems, keeps health open while showing a commit, and tracks a partial deep scan', async () => {
    const finding = (id: string, sev: Finding['sev'], sha?: string): Finding => ({
      id,
      rule: 'noop-merge',
      sev,
      conf: 'certain',
      summary: `summary ${id}`,
      evidence: [{ fact: 'x', sha }],
      untrusted: {},
      benign: [],
      fix: { risk: 'none', needs_human: true, hint: 'check it' },
    });
    render(<App />);
    await open();
    const { sha } = initialData.commits[3];
    send({
      type: 'findings',
      findings: [finding('f-aaaaaa', 'warn', sha), finding('f-bbbbbb', 'info')],
      suppressed: [],
    });
    expect(document.querySelector('.health-button .corner-badge')?.textContent).toBe('1');
    fireEvent.click(document.querySelector('.health-button')!);
    fireEvent.click(button(`Show ${sha.slice(0, 8)}`));
    await waitFor(() => expect(row(sha)?.getAttribute('aria-selected')).toBe('true'));
    expect(dock()?.getAttribute('aria-label')).toBe('Repository health');

    fireEvent.click(button('Run deep scan'));
    expect(button('Scanning…').disabled).toBe(true);
    send({
      type: 'findings',
      findings: [],
      suppressed: [],
      deepScanning: false,
      deepScanned: true,
      deepSkipped: ['large-blob'],
    });
    expect(document.querySelector('.scan-state')?.textContent).toContain('Not fully checked: large files');
    expect(document.querySelector('.health-button .corner-badge')).toBeNull();
  });

  it('opens health and settings at the side even in a narrow window, and details below', async () => {
    vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(560);
    render(<App />);
    await open();
    const main = () => document.querySelector('.main')!.className;
    fireEvent.click(document.querySelector('.health-button')!);
    expect(main()).toContain('dock-right');
    expect(document.querySelector<HTMLElement>('.dock-slot')!.style.width).toBe('260px');
    fireEvent.click(document.querySelector('.health-button')!);
    fireEvent.click(row(initialData.commits[2].sha)!);
    expect(main()).toContain('dock-bottom');
  });

  it('shows the commits of the people that a finding names', async () => {
    render(<App />);
    await open();
    const [{ authorName, authorEmail, authorKey }] = initialData.commits;
    // An alias in the settings gave this person another name than their commits have.
    const commits = initialData.commits.map((commit) =>
      commit.authorKey === authorKey
        ? { ...commit, authorName: 'Alias', identity: `${authorName} <${authorEmail}>` }
        : commit,
    );
    send({ type: 'update', data: { ...initialData, commits }, config, appended: false });
    const split: Finding = {
      id: 'f-cccccc',
      rule: 'identity-split',
      sev: 'info',
      conf: 'likely',
      summary: '2 git identities look like one author',
      evidence: [],
      untrusted: { identities: [`${authorName} <${authorEmail}>`, 'Nobody <nobody@example.com>'] },
      benign: [],
      fix: { risk: 'none', needs_human: true, hint: 'check it' },
    };
    send({ type: 'findings', findings: [split], suppressed: [] });
    fireEvent.click(document.querySelector('.health-button')!);
    fireEvent.click(button('Show their commits'));
    const own = initialData.commits.filter((commit) => commit.authorKey === authorKey).map((commit) => commit.sha);
    expect(own.length).toBeLessThan(initialData.commits.length);
    await waitFor(() => expect(rowShas()).toEqual(own));
    expect(dock()?.getAttribute('aria-label')).toBe('Repository health');
  });

  it('asks for a forecast after loading and again only when a branch moves', async () => {
    render(<App />);
    await open();
    await waitFor(() => expect(count('requestForecast')).toBe(1));
    send({ type: 'update', data: { ...initialData, commits: [...initialData.commits] }, config, appended: false });
    await wait(700);
    expect(count('requestForecast')).toBe(1);
    const commits = initialData.commits.map((commit, index) =>
      index === 2 ? { ...commit, refs: ['topic'], refKinds: { topic: 'local' as const } } : commit,
    );
    send({ type: 'update', data: { ...initialData, commits }, config, appended: false });
    await waitFor(() => expect(count('requestForecast')).toBe(2));
    const result = { status: 'conflict' as const, files: ['a.ts'] };
    send({ type: 'forecast', base: 'other', results: { topic: result } });
    expect(row(commits[2].sha)?.querySelector('.ref-chip-warning')).toBeNull();
    send({ type: 'forecast', base: 'develop', results: { topic: result } });
    await waitFor(() => expect(row(commits[2].sha)?.querySelector('.ref-chip-warning')).not.toBeNull());
  });

  it('clears a selection that a refresh removed', async () => {
    render(<App />);
    await open();
    const { sha } = initialData.commits[5];
    fireEvent.click(row(sha)!);
    expect(dock()).not.toBeNull();
    const commits = initialData.commits.filter((commit) => commit.sha !== sha);
    send({ type: 'update', data: { ...initialData, commits }, config, appended: false });
    await waitFor(() => expect(dock()).toBeNull());
    expect(row(sha)).toBeNull();
  });

  it('explains a failed load and lets the user retry', async () => {
    render(<App />);
    send({ type: 'loadError', message: 'not a git repository' });
    expect(screen.getByRole('heading', { name: 'Could not load the repository' })).toBeTruthy();
    fireEvent.click(button('Show log'));
    expect(posted.at(-1)).toEqual({ type: 'showLog' });
    fireEvent.click(button('Retry'));
    expect(posted.at(-1)).toEqual({ type: 'refresh' });
    expect(screen.getByRole('status', { name: 'Loading repository' })).toBeTruthy();

    await open();
    send({ type: 'loadError', message: 'index.lock exists' });
    expect(screen.getByRole('alert').textContent).toContain('Could not refresh: index.lock exists');
    expect(rowShas()).toHaveLength(initialData.commits.length);
  });

  it('shows an empty repository and errors as a toast', async () => {
    render(<App />);
    await open();
    fireEvent.click(row(initialData.commits[0].sha)!);
    send({ type: 'error', message: 'Diff failed' });
    expect(document.querySelector('.toast')?.textContent).toContain('Diff failed');
    expect(document.querySelector('.details-error')?.textContent).toBe('Diff failed');
    send({
      type: 'init',
      data: { ...initialData, headSha: null, commits: [], totalCommits: 0, loadedCommits: 0, hasMore: false },
      config,
    });
    fireEvent.click(button('Open Source Control'));
    expect(posted.at(-1)).toEqual({ type: 'openScm' });
  });

  it('remembers the view and filters of each repository', async () => {
    const repos = [
      { root: '/r/fixture', name: 'fixture' },
      { root: '/r/other', name: 'other' },
    ];
    const first = render(<App />);
    await open();
    send({ type: 'repos', repos, current: '/r/fixture' });
    fireEvent.click(button('List'));
    fireEvent.click(button('Filter by author'));
    fireEvent.click(screen.getByRole('checkbox', { name: /Kerem/ }));
    search('kerem');

    fireEvent.click(button('Repository: fixture'));
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'other' }));
    expect(last('selectRepo')).toEqual({ type: 'selectRepo', root: '/r/other' });
    await open({ ...initialData, repoName: 'other' });
    send({ type: 'repos', repos, current: '/r/other' });
    // The layout carries over; search and filters belong to the other repository.
    expect(document.querySelector('.network-pane')).toBeNull();
    expect(searchInput().value).toBe('');
    expect(rowShas()).toHaveLength(initialData.commits.length);
    await wait(200);
    first.unmount();

    render(<App />);
    send({ type: 'init', data: initialData, config });
    await waitFor(() => expect(rowShas().length).toBeGreaterThan(0));
    expect(document.querySelector('.network-pane')).toBeNull();
    expect(button('Clear filters')).toBeTruthy();
  });

  it('starts a new panel from the layout the host kept, without its filters', async () => {
    const first = render(<App />);
    await open();
    fireEvent.click(button('List'));
    await waitFor(() => expect(last('saveView')).toBeTruthy());
    const { view } = last('saveView')!;
    expect(JSON.parse(view)).toMatchObject({ view: 'list', branches: [], authors: [] });
    first.unmount();
    saved = undefined;
    posted = [];

    render(<App />);
    await wait(200);
    expect(count('saveView')).toBe(0);
    send({ type: 'init', data: initialData, config, savedView: view });
    await waitFor(() => expect(row(initialData.commits[0].sha)).not.toBeNull());
    expect(document.querySelector('.network-pane')).toBeNull();
    await wait(200);
    expect(count('saveView')).toBe(0);
  });

  it('keeps the graph style for every repository and counts lines only for a style that shows them', async () => {
    saved = { repos: { fixture: { graphStyle: 'metro' } }, last: { graphStyle: 'nonsense' } };
    render(<App />);
    await open();
    const choose = (name: string) => fireEvent.click(screen.getByRole('radio', { name }));
    fireEvent.click(button('Settings'));
    expect(screen.getByRole('radio', { name: 'Classic' }).getAttribute('aria-checked')).toBe('true');
    choose('Hearts');
    await waitFor(() => expect(last('saveView')?.view).toContain('"graphStyle":"hearts"'));
    expect(count('requestSizes')).toBe(0);
    choose('Zooms');
    await waitFor(() => expect(last('saveView')?.view).toContain('"wheel":"zoom"'));

    choose('River');
    await waitFor(() => expect(count('requestSizes')).toBe(1));
    const { shas } = last('requestSizes')!;
    expect(shas).toHaveLength(initialData.commits.length);
    // The second one is what a host that has not been restarted since an update still sends.
    send({ type: 'commitSizes', sizes: { [shas[0]]: [4000, 1000], [shas[1]]: 12 as never } });
    // Commits that could not be counted are not asked for again.
    await wait(50);
    expect(count('requestSizes')).toBe(1);
  });

  it('asks again for sizes that a failed switch interrupted, and exports only when all are known', async () => {
    saved = { repos: {}, last: { graphStyle: 'river', view: 'list' } };
    render(<App />);
    await open();
    fireEvent.click(button('List'));
    expect(count('requestSizes')).toBe(0);
    fireEvent.click(button('More'));
    menuItem('Export network as SVG');
    await waitFor(() => expect(count('requestSizes')).toBe(1));
    send({ type: 'commitSizes', sizes: {}, interrupted: true });
    await waitFor(() => expect(count('requestSizes')).toBe(2));
    expect(count('exportSvg')).toBe(0);
    const { shas } = last('requestSizes')!;
    send({ type: 'commitSizes', sizes: Object.fromEntries(shas.map((sha) => [sha, [1, 1]])) });
    await waitFor(() => expect(count('exportSvg')).toBe(1));
  });

  it('starts again after an error without asking VS Code for its API twice', async () => {
    const acquire = vi.fn((globalThis as unknown as { acquireVsCodeApi: () => unknown }).acquireVsCodeApi);
    vi.stubGlobal('acquireVsCodeApi', acquire);
    render(<App />).unmount();
    render(<App />);
    await open();
    expect(acquire).toHaveBeenCalledTimes(1);
    expect(count('ready')).toBe(2);
    vi.unstubAllGlobals();
  });

  it('survives saved state of an unknown shape', async () => {
    saved = { repos: { fixture: { view: 7, splitRatio: 'x', branches: [3], dateFrom: 'yesterday' } }, last: null };
    render(<App />);
    await open();
    expect(document.querySelector('.network-pane')).not.toBeNull();
    expect(screen.queryByRole('button', { name: 'Clear filters' })).toBeNull();
  });

  it('exports the network from any view and reports a failure', async () => {
    render(<App />);
    await open();
    fireEvent.click(button('List'));
    fireEvent.click(button('More'));
    menuItem('Export network as SVG');
    await waitFor(() => expect(last('exportSvg')?.filename).toMatch(/^git-network-.*\.svg$/));

    class FakeImage {
      width = 100;
      height = 50;
      onload: (() => void) | null = null;
      set src(_value: string) {
        queueMicrotask(() => this.onload?.());
      }
    }
    vi.stubGlobal('Image', FakeImage);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    fireEvent.click(button('More'));
    menuItem('Export network as PNG');
    await waitFor(() => expect(document.querySelector('.toast')?.textContent).toContain('PNG export failed'));
    vi.unstubAllGlobals();
  });

  it('applies theme preferences and ignores malformed messages', async () => {
    render(<App />);
    window.dispatchEvent(new MessageEvent('message', { data: null }));
    for (const [theme, applied, light] of [
      ['github-light', 'github-light', true],
      ['dracula', 'dracula', false],
      ['dark', 'github-dark', false],
      ['light', 'github-light', true],
    ] as const) {
      await open(initialData, { ...config, theme });
      expect(document.body.dataset.theme).toBe(applied);
      expect(document.body.classList.contains('theme-light')).toBe(light);
    }
    await open(initialData, { ...config, theme: 'auto', hostThemeKind: 'light' });
    expect(document.body.dataset.theme).toBe('auto');
    expect(document.body.classList.contains('theme-light')).toBe(true);

    fireEvent.click(button('Settings'));
    expect(dock()?.getAttribute('aria-label')).toBe('Settings');
    fireEvent.click(screen.getByRole('radio', { name: 'Dracula' }));
    expect(last('setTheme')).toEqual({ type: 'setTheme', theme: 'dracula' });
    expect(document.body.dataset.theme).toBe('dracula');
  });

  it('supports the global shortcuts', async () => {
    render(<App />);
    await open();
    fireEvent.keyDown(window, { key: '/' });
    expect(document.activeElement).toBe(searchInput());
    searchInput().blur();
    fireEvent.keyDown(window, { key: 'f', ctrlKey: true });
    expect(document.activeElement).toBe(searchInput());
    fireEvent.keyDown(searchInput(), { key: 'm' });
    expect(document.querySelector('.minimap')).toBeNull();
    fireEvent.keyDown(searchInput(), { key: 'Escape' });
    expect(document.activeElement).not.toBe(searchInput());

    fireEvent.keyDown(window, { key: 'm' });
    await waitFor(() => expect(document.querySelector('.minimap')).not.toBeNull());
    fireEvent.keyDown(window, { key: 'l' });
    fireEvent.click(button('Settings'));
    expect(screen.getByRole('radio', { name: 'Author' }).getAttribute('aria-checked')).toBe('true');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(dock()).toBeNull();

    fireEvent.keyDown(window, { key: '?' });
    const help = await screen.findByRole('dialog', { name: 'Keyboard shortcuts' });
    fireEvent.keyDown(help, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    const { sha } = initialData.commits[0];
    fireEvent.click(row(sha)!);
    fireEvent.keyDown(row(sha)!, { key: 'Enter' });
    await waitFor(() => expect(dock()?.contains(document.activeElement)).toBe(true));
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(dock()).toBeNull();
    expect(document.querySelector('.panes')?.contains(document.activeElement)).toBe(true);
  });
});
