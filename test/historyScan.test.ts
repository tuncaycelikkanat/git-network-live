import { execFileSync } from 'child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { parseMerges } from '../src/conflictForecast';
import { runDeepScan } from '../src/deepScan';
import { isUpMerge, type RuleId } from '../src/findings';
import {
  analyzeRepository,
  findLostChanges,
  findMissingLines,
  isReleaseNote,
  parseDiffs,
  parsePathHistory,
  parseRawDiff,
} from '../src/historyScan';
import { collectRepoSnapshot } from '../src/snapshotCollector';

const dirs: string[] = [];
let clock = Date.UTC(2026, 0, 1) / 1000;

function git(cwd: string, ...args: string[]): string {
  const date = `${clock} +0000`;
  const env = { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date };
  return execFileSync('git', args, { cwd, encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'ignore'] });
}

function initRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'gnl-history-'));
  dirs.push(dir);
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.name', 'Test User');
  git(dir, 'config', 'user.email', 'test@example.com');
  git(dir, 'config', 'core.autocrlf', 'false');
  return dir;
}

function commit(dir: string, message: string, files: Record<string, string>): string {
  clock += 60;
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  git(dir, 'add', '-Af');
  git(dir, 'commit', '-q', '--allow-empty', '-m', message);
  return git(dir, 'rev-parse', 'HEAD').trim();
}

const scan = async (dir: string, rule: RuleId) =>
  (await runDeepScan(await collectRepoSnapshot(dir))).findings.filter((finding) => finding.rule === rule);

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
});

describe('secrets in the history', () => {
  it('reads paths that look like statuses or commits', () => {
    const output = '\x01new\0\nD\0A\0\x01old\0\nA\0A\0A\0\x01evil\0A\0\n.env\0';
    const paths = parsePathHistory(output, () => true);
    expect(Object.fromEntries(paths)).toEqual({
      A: { added: 'old', removed: 'new' },
      '\x01evil': { added: 'old' },
      '\n.env': { added: 'old' },
    });
  });

  it('finds a removed file and one on another branch, and says whether they were pushed', async () => {
    const dir = initRepo();
    const added = commit(dir, 'start', { 'app/.env': 'PASSWORD=x', '.env.example': 'PASSWORD=' });
    git(dir, 'update-ref', 'refs/remotes/origin/main', added);
    rmSync(join(dir, 'app/.env'));
    rmSync(join(dir, '.env.example'));
    const removed = commit(dir, 'remove', {});
    git(dir, 'switch', '-q', '-c', 'side');
    const local = commit(dir, 'oops', { 'server.key': 'x' });
    git(dir, 'switch', '-q', 'main');

    const found = await scan(dir, 'secret-in-history');
    expect(found.map((finding) => finding.untrusted.path).sort()).toEqual(['app/.env', 'server.key']);
    const pushed = found.find((finding) => finding.untrusted.path === 'app/.env')!;
    expect(pushed).toMatchObject({ sev: 'error', conf: 'likely' });
    expect(pushed.evidence).toEqual([
      { fact: 'added_in', sha: added.slice(0, 8) },
      { fact: 'removed_in', sha: removed.slice(0, 8) },
      { fact: 'reached_a_remote' },
    ]);
    const unpushed = found.find((finding) => finding.untrusted.path === 'server.key')!;
    expect(unpushed.evidence).toEqual([{ fact: 'added_in', sha: local.slice(0, 8) }]);
    expect(JSON.stringify(found)).not.toContain('PASSWORD');
  });

  it('finds a file on a detached HEAD, but does not look into the stash', async () => {
    const dir = initRepo();
    commit(dir, 'start', { a: '1' });
    writeFileSync(join(dir, 'stashed.key'), 'x');
    git(dir, 'stash', 'push', '-q', '-u');
    git(dir, 'switch', '-q', '--detach');
    commit(dir, 'oops', { '.env': 'A=1' });
    const found = await scan(dir, 'secret-in-history');
    expect(found.map((finding) => finding.untrusted.path)).toEqual(['.env']);
  });

  it('finds a file that a merge itself added', async () => {
    const dir = initRepo();
    commit(dir, 'start', { f: 'one\n' });
    git(dir, 'switch', '-q', '-c', 'side');
    git(dir, 'switch', '-q', '-c', 'topic');
    commit(dir, 'topic', { g: '1' });
    git(dir, 'switch', '-q', 'side');
    commit(dir, 'side', { h: '1' });
    git(dir, 'merge', '-q', '--no-commit', '--no-ff', 'topic');
    const merge = commit(dir, 'merge', { '.env': 'PASSWORD=x' });
    git(dir, 'switch', '-q', 'main');
    const found = await scan(dir, 'secret-in-history');
    expect(found.map(({ untrusted, evidence }) => [untrusted.path, evidence[0].sha])).toEqual([
      ['.env', merge.slice(0, 8)],
    ]);
  });

  it('leaves a file that is still there to the check of the current files', async () => {
    const dir = initRepo();
    commit(dir, 'start', { '.env': 'A=1' });
    expect(await scan(dir, 'secret-in-history')).toEqual([]);
    expect(await scan(dir, 'secret-like-path')).toHaveLength(1);
  });
});

describe('merges that lost changes', () => {
  const text = (changes: Record<number, string> = {}) =>
    Array.from({ length: 12 }, (_, i) => changes[i] ?? `line ${i}`).join('\n') + '\n';

  /** Both sides change line 1, each side also something else. `result` is what the person who merged kept. */
  async function mergeWith(result: string, later?: string, path = 'f.txt', message = "Merge branch 'topic'") {
    const dir = initRepo();
    commit(dir, 'start', { [path]: text() });
    git(dir, 'switch', '-q', '-c', 'topic');
    commit(dir, 'topic', { [path]: text({ 1: 'topic', 10: 'topic only' }), 'new.txt': 'new' });
    git(dir, 'switch', '-q', 'main');
    commit(dir, 'main', { [path]: text({ 1: 'main', 5: 'main only' }) });
    try {
      git(dir, 'merge', '-q', '--no-commit', '--no-ff', 'topic');
    } catch {
      // The conflict is the point.
    }
    const sha = commit(dir, message, { [path]: result });
    if (later !== undefined) commit(dir, 'later', { [path]: later });
    return { dir, sha };
  }

  it('reports a whole file taken from either side', async () => {
    const ours = await mergeWith(text({ 1: 'main', 5: 'main only' }));
    const [lostTopic, ...rest] = await scan(ours.dir, 'merge-lost-changes');
    expect(rest).toEqual([]);
    expect(lostTopic).toMatchObject({
      sev: 'warn',
      conf: 'likely',
      summary: 'Merge lost 1 changed line in 1 file',
      evidence: [
        { fact: 'merge', sha: ours.sha.slice(0, 8) },
        { fact: 'files_lost_from_merged_branch', count: 1 },
      ],
      untrusted: { files: ['f.txt'] },
    });

    const theirs = await mergeWith(text({ 1: 'topic', 10: 'topic only' }));
    const [lostMain] = await scan(theirs.dir, 'merge-lost-changes');
    expect(lostMain.evidence).toContainEqual({ fact: 'files_lost_from_target_branch', count: 1 });
  });

  it.each([
    ['only the conflict was settled for one side', text({ 1: 'main', 5: 'main only', 10: 'topic only' }), undefined],
    ['the lines came back later', text({ 1: 'main', 5: 'main only' }), text({ 1: 'x', 5: 'y', 10: 'topic only' })],
  ])('stays quiet when %s', async (_, result, later) => {
    expect(await scan((await mergeWith(result, later)).dir, 'merge-lost-changes')).toEqual([]);
  });

  it('stays quiet about lock files, and handles names that git could read as patterns', async () => {
    const kept = text({ 1: 'main', 5: 'main only' });
    expect(await scan((await mergeWith(kept, undefined, 'yarn.lock')).dir, 'merge-lost-changes')).toEqual([]);
    const odd = await scan((await mergeWith(kept, undefined, 'a[b] ü.txt')).dir, 'merge-lost-changes');
    expect(odd.map((finding) => finding.untrusted.files)).toEqual([['a[b] ü.txt']]);
  });

  it('writes nothing to the repository', async () => {
    const { dir } = await mergeWith(text({ 1: 'main', 5: 'main only' }));
    const objects = () => (readdirSync(join(dir, '.git/objects'), { recursive: true }) as string[]).sort();
    const before = objects();
    await scan(dir, 'merge-lost-changes');
    expect(objects()).toEqual(before);
  });

  it('still reports the other files when one of them cannot be compared', async () => {
    const dir = initRepo();
    commit(dir, 'start', { 'big.bin': 'a\0b', 'big.txt': 'one\n', 'f.txt': text() });
    git(dir, 'switch', '-q', '-c', 'topic');
    commit(dir, 'topic', { 'big.bin': 'c\0d', 'big.txt': 'one\ntwo\n', 'f.txt': text({ 9: 'topic' }), kept: '1' });
    git(dir, 'switch', '-q', 'main');
    commit(dir, 'main', { other: '1' });
    git(dir, 'merge', '-q', '--no-commit', '--no-ff', 'topic');
    git(dir, 'checkout', '-q', 'HEAD', '--', 'big.bin', 'big.txt', 'f.txt');
    commit(dir, 'merge', {});
    commit(dir, 'later', { 'big.bin': `\0${'x'.repeat(200_000)}`, 'big.txt': 'y'.repeat(200_000) });
    const { findings, skipped } = await findLostChanges(await collectRepoSnapshot(dir), { maxBuffer: 100_000 });
    expect(findings.map((finding) => finding.untrusted.files)).toEqual([['f.txt']]);
    expect(skipped).toEqual([]);
  });

  it('says how many merges it had no time for', async () => {
    const { dir } = await mergeWith(text({ 1: 'main', 5: 'main only' }));
    const result = await findLostChanges(await collectRepoSnapshot(dir), {}, 0);
    expect(result).toEqual({
      findings: [],
      skipped: [{ rule: 'merge-lost-changes', why: 'out_of_time_1_not_checked' }],
    });
  });

  it('counts only lines that say something', () => {
    const patch = '--- a/f\n+++ b/f\n@@ -1 +1,3 @@\n-old\n+new\n+}\n+other\n';
    expect(findMissingLines(patch, 'new\n')).toEqual({ added: ['other'], back: 0 });
    expect(findMissingLines(patch, 'new\n  other\n')).toEqual({ added: [], back: 0 });
    expect(findMissingLines(patch, 'new\n', 'other\n')).toEqual({ added: [], back: 0 });
    expect(findMissingLines('@@ -3 +2,0 @@\n-gone\n', 'gone\n')).toEqual({ added: [], back: 1 });
    expect(findMissingLines('Binary files differ\n', '')).toBeNull();
    expect(parseRawDiff(':100644 000000 aaa 000 D\0f\0')).toEqual([{ path: 'f', before: 'aaa', after: '000' }]);
    // `git log` can put separators between commits.
    expect(parseRawDiff('\0:1 1 a b M\0:odd\0\0:1 1 c d M\0g\0')).toEqual([
      { path: ':odd', before: 'a', after: 'b' },
      { path: 'g', before: 'c', after: 'd' },
    ]);
  });

  /** The topic adds `extra` to a file; the merge keeps the file of main and writes `files` as well. */
  async function mergeWithout(extra: string, files: Record<string, string>, path = 'lib/f.txt') {
    const dir = initRepo();
    commit(dir, 'start', { [path]: text(), 'kept.txt': 'a' });
    git(dir, 'switch', '-q', '-c', 'topic');
    commit(dir, 'topic', { [path]: text() + extra, 'kept.txt': 'b' });
    git(dir, 'switch', '-q', 'main');
    commit(dir, 'main', { other: '1' });
    git(dir, 'merge', '-q', '--no-commit', '--no-ff', 'topic');
    commit(dir, 'merge', { [path]: text(), ...files });
    return (await scan(dir, 'merge-lost-changes')).length;
  }
  const extra = Array.from({ length: 8 }, (_, i) => `added thing ${i}\n`).join('');

  it('stays quiet when the lines were moved to other files', async () => {
    expect(await mergeWithout(extra, {})).toBe(1);
    expect(await mergeWithout(extra, { 'new.txt': `// moved\n${extra}` })).toBe(0);
    const [first, second] = [extra.slice(0, extra.length / 2), extra.slice(extra.length / 2)];
    expect(await mergeWithout(extra, { 'one.txt': first, 'two.txt': second })).toBe(0);
    expect(await mergeWithout(extra, { 'one.txt': first })).toBe(1);
  });

  it('recognizes a file that was moved and edited, repeated lines and empty files', async () => {
    const edited = extra.replace('thing 0', 'other').replace('thing 1', 'else');
    expect(await mergeWithout(extra, { 'new/f.txt': edited })).toBe(0);
    expect(await mergeWithout(extra, { 'new/g.txt': edited })).toBe(1);
    const repeated = extra + 'the longest line of them all\n'.repeat(80);
    expect(await mergeWithout(repeated, { 'new.txt': extra })).toBe(1);
    expect(await mergeWithout(repeated, { 'new/f.txt': extra })).toBe(0);

    const dir = initRepo();
    commit(dir, 'start', { f: '1' });
    git(dir, 'switch', '-q', '-c', 'topic');
    commit(dir, 'topic', { empty: '', g: '1' });
    git(dir, 'switch', '-q', 'main');
    commit(dir, 'main', { h: '1' });
    git(dir, 'merge', '-q', '--no-commit', '--no-ff', 'topic');
    git(dir, 'rm', '-qf', 'empty');
    commit(dir, 'merge', {});
    expect(await scan(dir, 'merge-lost-changes')).toEqual([]);
  });

  it('accepts a few lines as moved only in a file of the same name', async () => {
    expect(await mergeWithout('return None\n', { 'unrelated.txt': 'return None\n' })).toBe(1);
    expect(await mergeWithout('return None\n', { 'vendor/f.txt': 'return None\n' })).toBe(0);
  });

  it('searches for lines that git reads as the end of a quote, and for very long ones', async () => {
    const odd = 'if (level !== \\E_USER) { call(\\E); }\n';
    const long = `!function(e){${'a(b).c[d]*'.repeat(9_000)}}\n`;
    expect(await mergeWithout(extra + odd + long, {})).toBe(1);
    expect(await mergeWithout(extra + odd + long, { 'new.txt': extra + odd + long })).toBe(0);
    expect(await mergeWithout('\\E\n', {})).toBe(1);
  });

  it('counts an unchanged file under a new name as kept, but not a copy that was there before', async () => {
    const topicFile = (text() + 'one more line\n').replace('line 3', 'line three');
    const mergeCopies = async (move: boolean) => {
      const dir = initRepo();
      commit(dir, 'start', { 'a/f.txt': text(), 'b/copy.txt': text() });
      git(dir, 'switch', '-q', '-c', 'topic');
      commit(dir, 'topic', { 'a/f.txt': topicFile, 'b/copy.txt': topicFile });
      git(dir, 'switch', '-q', 'main');
      commit(dir, 'main', { other: '1' });
      git(dir, 'merge', '-q', '--no-commit', '--no-ff', 'topic');
      commit(dir, 'merge', { 'a/f.txt': text(), ...(move ? { 'docs/g.txt': topicFile } : {}) });
      const sha = git(dir, 'rev-parse', 'HEAD').trim();
      // Later work changed every copy, so only the merge itself can show that the file was moved.
      commit(dir, 'later', { 'b/copy.txt': 'x\n', ...(move ? { 'docs/g.txt': 'y\n' } : {}) });
      const snapshot = await collectRepoSnapshot(dir);
      return (await findLostChanges(snapshot)).findings.filter((f) => f.untrusted.commit === sha.slice(0, 8)).length;
    };
    expect(await mergeCopies(true)).toBe(0);
    expect(await mergeCopies(false)).toBe(1);
  });

  /** Both sides change a file, the merge keeps the one of main. */
  async function severityOf(message: string, files: string[]) {
    const dir = initRepo();
    commit(dir, 'start', Object.fromEntries(files.map((path) => [path, text()])));
    git(dir, 'switch', '-q', '-c', 'topic');
    commit(dir, 'topic', { ...Object.fromEntries(files.map((path) => [path, text({ 9: 'topic only' })])), new: '1' });
    git(dir, 'switch', '-q', 'main');
    commit(dir, 'main', { other: '1' });
    git(dir, 'merge', '-q', '--no-commit', '--no-ff', 'topic');
    git(dir, 'checkout', '-q', 'HEAD', '--', ...files);
    commit(dir, message, {});
    const [finding, ...rest] = await scan(dir, 'merge-lost-changes');
    expect(rest).toEqual([]);
    return [finding.sev, finding.untrusted.files];
  }

  it('only mentions lost release notes and changes of an older release line', async () => {
    expect(await severityOf('merge', ['CHANGES/12.bugfix.rst'])).toEqual(['info', ['CHANGES/12.bugfix.rst']]);
    expect(await severityOf('merge', ['CHANGELOG.md', 'src/a.ts'])).toEqual(['warn', ['src/a.ts', 'CHANGELOG.md']]);
    expect(await severityOf("Merge branch '7.x' into 8.x", ['a.ts'])).toEqual(['info', ['a.ts']]);
    expect(await severityOf("Merge branch 'hotfix/7.1' into 8.x", ['a.ts'])).toEqual(['warn', ['a.ts']]);
  });

  it('still warns when an older release line undid work of the newer one', async () => {
    const theirs = await mergeWith(text({ 1: 'topic', 10: 'topic only' }), undefined, 'f.txt', "Merge branch '7.x'");
    expect((await scan(theirs.dir, 'merge-lost-changes')).map((finding) => finding.sev)).toEqual(['warn']);
  });

  it('knows release notes and release lines by their names', () => {
    for (const path of [
      'CHANGELOG.md',
      'docs/History.rst',
      'CHANGES/12.bugfix.rst',
      'CHANGES/3957.misc',
      'news/12.feature.rst',
      '.changeset/odd-cats.md',
      'CHANGELOG-3.4.md',
    ]) {
      expect([path, isReleaseNote(path)]).toEqual([path, true]);
    }
    for (const path of ['src/history.ts', 'changelog/index.ts', 'news/big-story.md', 'exchanges.md', 'release.sh']) {
      expect([path, isReleaseNote(path)]).toEqual([path, false]);
    }
    for (const subject of [
      "Merge branch '7.x'",
      "Merge remote-tracking branch 'origin/3.14' into 3.15",
      'Merge pull request #12 from owner/4.4',
      'Merge current v2.11 into v3.6',
      'Merge `tokio-1.43.4` into `tokio-1.47.x` (#7822)',
    ]) {
      expect([subject, isUpMerge(subject)]).toEqual([subject, true]);
    }
    for (const subject of [
      "Merge branch '7.x' of example.com:a/b into 7.x",
      "Merge branch '7.x' into 7.x",
      "Merge branch 'release/1.2' into develop",
      "Merge tag '1.2.3' into develop",
      "Merge branch 'lodash-4.17.21' into main",
      "Merge branch 'main' into 7.x",
      'Merge fixes for 7.x',
    ]) {
      expect([subject, isUpMerge(subject)]).toEqual([subject, false]);
    }
  });

  it('repeats merges together, also next to one that git refuses, and follows submodules', async () => {
    const dir = initRepo();
    commit(dir, 'start', { 'f.txt': text(), 'g.txt': text() });
    const lost: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      git(dir, 'switch', '-q', '-c', `topic-${i}`);
      commit(dir, 'topic', { 'f.txt': text({ 9: `topic ${i}` }), [`new-${i}`]: `${i}` });
      git(dir, 'switch', '-q', 'main');
      commit(dir, 'main', { other: `${i}` });
      git(dir, 'merge', '-q', '--no-commit', '--no-ff', `topic-${i}`);
      git(dir, 'checkout', '-q', 'HEAD', '--', 'f.txt');
      lost.push(commit(dir, 'merge', {}).slice(0, 8));
    }
    const found = async () => (await scan(dir, 'merge-lost-changes')).map((f) => f.untrusted.commit).sort();
    expect(await found()).toEqual([...lost].sort());

    git(dir, 'switch', '-q', '--orphan', 'unrelated');
    commit(dir, 'unrelated', { alone: '1' });
    git(dir, 'switch', '-q', 'main');
    git(dir, 'merge', '-q', '--no-edit', '--allow-unrelated-histories', 'unrelated');
    expect(await found()).toEqual([...lost].sort());

    const link = (sha: string) => git(dir, 'update-index', '--add', '--cacheinfo', `160000,${sha.repeat(40)},sub`);
    const save = (message: string) => git(dir, 'commit', '-q', '-m', message);
    link('1');
    save('add submodule');
    git(dir, 'switch', '-q', '-c', 'update');
    link('2');
    save('update submodule');
    git(dir, 'switch', '-q', 'main');
    link('1');
    git(dir, 'commit', '-q', '--allow-empty', '-m', 'main');
    git(dir, 'merge', '-q', '--no-commit', '--no-ff', 'update');
    link('1');
    writeFileSync(join(dir, 'fresh'), '1');
    git(dir, 'add', 'fresh');
    save('merge');
    lost.push(git(dir, 'rev-parse', 'HEAD').slice(0, 8));
    const { findings, skipped } = await findLostChanges(await collectRepoSnapshot(dir));
    expect(findings.map((finding) => finding.untrusted.commit).sort()).toEqual([...lost].sort());
    expect(skipped).toEqual([]);
  });

  it('keeps merges apart whose folders have different attributes', async () => {
    const dir = initRepo();
    commit(dir, 'start', { 'sub/f': 'one\n', g: '1\n' });
    git(dir, 'switch', '-q', '-c', 'topic');
    commit(dir, 'topic', { 'sub/f': 'topic\n' });
    git(dir, 'switch', '-q', 'main');
    commit(dir, 'main', { 'sub/f': 'main\n' });
    git(dir, 'switch', '-q', '-c', 'other', 'main~1');
    commit(dir, 'attributes', { 'sub/.gitattributes': 'f merge=union\n', 'sub/f': 'other\n' });
    for (const target of ['main', 'other']) {
      git(dir, 'switch', '-q', target);
      try {
        git(dir, 'merge', '-q', '--no-commit', 'topic');
      } catch {
        // The conflict is settled below.
      }
      commit(dir, `Merge topic into ${target}`, { 'sub/f': `${target}\n`, extra: '1' });
    }
    const snapshot = await collectRepoSnapshot(dir);
    const all = (await findLostChanges(snapshot)).findings.map((finding) => finding.id).sort();
    const merges = snapshot.commits.filter((item) => item.parents.length === 2);
    const alone = [];
    for (const merge of merges) {
      const commits = snapshot.commits.filter((item) => item === merge || item.parents.length < 2);
      alone.push(...(await findLostChanges({ ...snapshot, commits })).findings.map((finding) => finding.id));
    }
    expect(merges).toHaveLength(2);
    expect(all).toEqual(alone.sort());
  });

  it('reads the output of git for many merges at once', () => {
    const [a, b, c] = ['a', 'b', 'c'].map((letter) => letter.repeat(40));
    expect(parseMerges(`1\0${a}\0\0` + `0\0${b}\0f\x00g\0\0` + `1\0${c}\0\0`)).toEqual([
      { tree: a, conflicts: new Set() },
      { tree: b, conflicts: new Set(['f', 'g']) },
      { tree: c, conflicts: new Set() },
    ]);
    expect(parseMerges('fatal: something\0else\0')).toEqual([]);
    const file = `:100644 100644 ${a} ${b} M\0`;
    expect(parseDiffs(`${a} ${a}\n${b} ${a}\n${file}${a} ${b}\0${c} ${a}\n`)).toEqual([
      [],
      [{ path: `${a} ${b}`, before: a, after: b }],
      [],
    ]);
  });

  it('stays quiet when both sides had added the same lines in different places', async () => {
    const dir = initRepo();
    commit(dir, 'start', { f: text() });
    git(dir, 'switch', '-q', '-c', 'topic');
    commit(dir, 'topic', { f: text() + extra, g: '1' });
    git(dir, 'switch', '-q', 'main');
    commit(dir, 'main', { f: extra + text() });
    git(dir, 'merge', '-q', '--no-commit', '--no-ff', 'topic');
    commit(dir, 'merge', { f: extra + text() });
    commit(dir, 'rewrite', { f: text({ 3: 'later' }) });
    expect(await scan(dir, 'merge-lost-changes')).toEqual([]);
  });
});

describe('merges that kept nothing of the other side', () => {
  const severities = async (dir: string) =>
    (await analyzeRepository(await collectRepoSnapshot(dir))).findings
      .filter((finding) => finding.rule === 'noop-merge')
      .map((finding) => finding.sev);

  async function emptied(topic: Record<string, string>, main: Record<string, string>, message = 'Merge topic') {
    const dir = initRepo();
    commit(dir, 'start', { f: 'one\n' });
    git(dir, 'switch', '-q', '-c', 'topic');
    commit(dir, 'topic', topic);
    git(dir, 'switch', '-q', 'main');
    commit(dir, 'main', main);
    clock += 60;
    git(dir, 'merge', '-q', '-s', 'ours', '-m', message, 'topic');
    return dir;
  }

  it('warns only when something of the other side is missing', async () => {
    // The same change had reached main in another commit.
    expect(await severities(await emptied({ f: 'one\ntwo\n' }, { f: 'one\ntwo\n', g: '1' }))).toEqual(['info']);
    expect(await severities(await emptied({ f: 'one\ntwo\n' }, { f: 'one\ntwo\nthree\n' }))).toEqual(['info']);
    expect(await severities(await emptied({ f: 'one\ntwo\n' }, { g: '1' }))).toEqual(['warn']);
    // A conflict settled for main also drops something.
    expect(await severities(await emptied({ f: 'topic\n' }, { f: 'main\n' }))).toEqual(['warn']);
  });

  it('warns when the change had arrived before but was reverted', async () => {
    const dir = initRepo();
    commit(dir, 'start', { f: 'one\n' });
    git(dir, 'switch', '-q', '-c', 'topic');
    commit(dir, 'topic', { f: 'one\ntwo\n' });
    git(dir, 'switch', '-q', 'main');
    clock += 60;
    git(dir, 'cherry-pick', 'topic');
    commit(dir, 'main moved', { g: '1' });
    clock += 60;
    git(dir, 'revert', '--no-edit', 'HEAD~1');
    clock += 60;
    git(dir, 'merge', '-q', '-s', 'ours', '-m', 'Merge topic', 'topic');
    expect(await severities(dir)).toEqual(['warn']);
  });

  it('only mentions lock files and changes of an older release line', async () => {
    const attributes = 'package-lock.json -diff -merge\n';
    const lock = (n: number) => ({ 'package-lock.json': `{ "v": ${n} }\n`, '.gitattributes': attributes });
    expect(await severities(await emptied(lock(1), lock(2)))).toEqual(['info']);
    expect(await severities(await emptied({ ...lock(1), f: 'topic\n' }, lock(2)))).toEqual(['warn']);
    expect(await severities(await emptied({ f: 'topic\n' }, { g: '1' }, "Merge branch '1.11' into 1.12"))).toEqual([
      'info',
    ]);
  });

  it('keeps the warning when git cannot tell, and does not remember that', async () => {
    const dir = await emptied({ f: 'one\ntwo\n' }, { f: 'one\ntwo\n', g: '1' });
    const snapshot = await collectRepoSnapshot(dir);
    const warnings = async (options = {}) =>
      (await analyzeRepository(snapshot, options)).findings.filter((finding) => finding.sev === 'warn').length;
    expect(await warnings({ signal: AbortSignal.abort() })).toBe(1);
    expect(await warnings()).toBe(0);
  });
});

describe('key files', () => {
  const pem = (kind: string) => `-----BEGIN ${kind}-----\nMIIB\n-----END ${kind}-----\n`;
  const paths = async (dir: string, rule: RuleId) =>
    (await scan(dir, rule)).map((finding) => finding.untrusted.path).sort();

  it('leaves out public keys and certificates, but not a file that ever held a private key', async () => {
    const dir = initRepo();
    commit(dir, 'start', {
      'sig/release.key': pem('PGP PUBLIC KEY BLOCK'),
      'ca.pem': pem('CERTIFICATE') + pem('CERTIFICATE'),
      'both.pem': pem('CERTIFICATE') + pem('RSA PRIVATE KEY'),
      'was.pem': pem('PRIVATE KEY'),
      'odd.key': 'x',
      'old.key': pem('PUBLIC KEY'),
      'old-secret.key': pem('EC PRIVATE KEY'),
      '.env': pem('PUBLIC KEY'),
      // Put together here, so that no scanner takes this file for a leak.
      'mixed.pem': `${pem('CERTIFICATE')}token: ghp_${'q7Rt2Kd9Wm4Z'.repeat(3)}\n`,
    });
    rmSync(join(dir, 'old.key'));
    rmSync(join(dir, 'old-secret.key'));
    commit(dir, 'later', { 'was.pem': pem('CERTIFICATE') });
    expect(await paths(dir, 'secret-like-path')).toEqual(['.env', 'both.pem', 'mixed.pem', 'odd.key', 'was.pem']);
    expect(await paths(dir, 'secret-in-history')).toEqual(['old-secret.key']);
  });
});
