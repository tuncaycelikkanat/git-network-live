import { describe, expect, it } from 'vitest';
import { webPageUrl, webUrlFromRemote } from '../src/webLinks';

describe('web links', () => {
  it.each([
    ['git@github.com:owner/repo.git', 'https://github.com/owner/repo'],
    ['https://user:token@github.com/owner/repo.git', 'https://github.com/owner/repo'],
    ['ssh://git@gitlab.example.com:2222/group/sub/repo.git', 'https://gitlab.example.com/group/sub/repo'],
    ['https://bitbucket.org/team/repo', 'https://bitbucket.org/team/repo'],
    ['git@github.com-work:org/repo.git', 'https://github.com/org/repo'],
    ['https://github.com.evil.example/a/b', null],
    ['https://x.github.com.evil.example/a/b', null],
    ['https://github.company.example/a/b', 'https://github.company.example/a/b'],
    ['https://unknown.example/owner/repo.git', null],
    ['/srv/git/repo.git', null],
    ['C:/repos/project.git', null],
    ['file:///srv/git/repo.git', null],
    ['https://github.com/owner/../../evil', null],
    ['git@github.com:owner/repo with space', null],
    ['javascript:alert(1)//github.com/a/b', null],
  ])('maps %s', (remote, expected) => {
    expect(webUrlFromRemote(remote)).toBe(expected);
  });

  it('builds pages for each host and encodes branch names', () => {
    expect(webPageUrl('https://github.com/o/r', 'pullRequest', 'özellik/a&b')).toBe(
      'https://github.com/o/r/compare/%C3%B6zellik%2Fa%26b?expand=1',
    );
    expect(webPageUrl('https://gitlab.com/o/r', 'issue', '7')).toBe('https://gitlab.com/o/r/-/issues/7');
    expect(webPageUrl('https://bitbucket.org/o/r', 'commit', 'abc1234')).toBe(
      'https://bitbucket.org/o/r/commits/abc1234',
    );
  });
});
