import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadCommits, parseGitLog } from '../src/gitService';

const record = (
  sha: string,
  parents: string,
  name: string,
  email: string,
  date: string,
  subject: string,
  body = '',
): string => `${sha}\x1f${parents}\x1f${name}\x1f${email}\x1f${date}\x1f${subject}\x1f${body}\x1e`;

describe('gitParser', () => {
  const SHA_A = 'a'.repeat(40);
  const SHA_B = 'b'.repeat(40);

  it('parses headers, parents, dates and bodies', () => {
    const output = [
      record(SHA_A, '', 'Kerem Acar', 'kemracr@gmail.com', '1700000000', 'initial commit', 'line one\nline two'),
      record(
        SHA_B,
        SHA_A,
        'Tuncay Çelikkanat',
        'tuncayclkknt@gmail.com',
        '1700000100',
        'fix: pipe | quote "slash\\" and unicode ✓',
        'body with\t tab and | pipes',
      ),
      '',
    ].join('\n');

    const commits = parseGitLog(output);
    expect(commits).toHaveLength(2);

    const first = commits[0];
    expect(first.sha).toHaveLength(40);
    expect(first.parents).toEqual([]);
    expect(first.authorName).toBe('Kerem Acar');
    expect(first.authorEmail).toBe('kemracr@gmail.com');
    expect(first.date).toBe(1_700_000_000_000);
    expect(first.subject).toBe('initial commit');
    expect(first.message).toContain('line one\nline two');

    const second = commits[1];
    expect(second.parents).toEqual([first.sha]);
    expect(second.authorName).toBe('Tuncay Çelikkanat');
    expect(second.subject).toBe('fix: pipe | quote "slash\\" and unicode ✓');
    expect(second.message).toContain('body with\t tab and | pipes');
  });

  it('preserves unit separators inside commit messages when they are not the record separator', () => {
    const output = record(
      'ccc333333333333333333333333333333333333333',
      '',
      'Kerem Acar',
      'kemracr@gmail.com',
      '1700000200',
      'subject with control-ish chars',
      'body: 0x1f is fine, 0x1e is the record separator',
    );
    const commits = parseGitLog(output);
    expect(commits).toHaveLength(1);
    expect(commits[0].message).toContain('body:');
  });

  it('skips malformed records without throwing', () => {
    const output =
      'not-a-commit\x1f\x1f\x1f\x1f\x1f\x1e' +
      record(
        'ddd4444444444444444444444444444444444444',
        '',
        'Kerem Acar',
        'kemracr@gmail.com',
        '1700000300',
        'valid commit',
      );
    const commits = parseGitLog(output);
    expect(commits).toHaveLength(1);
    expect(commits[0].subject).toBe('valid commit');
  });

  it('pages commits with limit and skip for load-more', async () => {
    const repo = mkdtempSync(join(tmpdir(), 'git-network-live-'));
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' });
    try {
      git('init', '-b', 'main');
      git('config', 'user.email', 'test@example.com');
      git('config', 'user.name', 'Test User');
      for (const [index, subject] of ['one', 'two', 'three'].entries()) {
        mkdirSync(join(repo, 'src'), { recursive: true });
        writeFileSync(join(repo, 'src', `${index}.txt`), subject);
        git('add', '.');
        git('commit', '-m', subject);
      }

      const all = await loadCommits(repo, 10, 0);
      expect(all.map((commit) => commit.subject)).toEqual(['three', 'two', 'one']);

      const page = await loadCommits(repo, 2, 1);
      expect(page).toHaveLength(2);
      expect(page.map((commit) => commit.subject)).toEqual(['two', 'one']);
    } finally {
      rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
    }
  });
});
