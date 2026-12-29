/** Web pages of a hosted repository, derived from its remote URL without contacting the host. */
export type WebPage = 'commit' | 'issue' | 'pullRequest';

type Flavor = 'github' | 'gitlab' | 'bitbucket';

function flavorOf(host: string): Flavor | null {
  if (
    host === 'github.com' ||
    (/(^|\.)github\.[^.]+\./.test(host) && !/(^|\.)github\.com\./.test(host)) ||
    host === 'codeberg.org' ||
    /(^|\.)gitea\./.test(host)
  )
    return 'github';
  if (host === 'gitlab.com' || (/(^|\.)gitlab\.[^.]+\./.test(host) && !/(^|\.)gitlab\.com\./.test(host)))
    return 'gitlab';
  if (host === 'bitbucket.org') return 'bitbucket';
  return null;
}

/** `https://host/owner/repo`, or null when the host is not one whose page layout we know. */
export function webUrlFromRemote(remoteUrl: string): string | null {
  const url = remoteUrl.trim();
  const match =
    /^(?:https?|ssh|git):\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/(.+)$/i.exec(url) ??
    /^(?:[^@/\s]+@)?([^/:\s]{2,}):(?!\/\/)(.+)$/.exec(url);
  if (!match) return null;
  // People with several accounts often name an SSH alias after the host, such as `github.com-work`.
  const host = match[1].toLowerCase().replace(/^(github\.com|gitlab\.com|bitbucket\.org)-.+$/, '$1');
  const path = match[2].replace(/^\/+|\/+$/g, '').replace(/\.git$/i, '');
  if (!/^[a-z0-9.-]+$/.test(host) || !/^[\w.~-]+(\/[\w.~-]+)+$/.test(path) || path.split('/').includes('..'))
    return null;
  return flavorOf(host) ? `https://${host}/${path}` : null;
}

export function webPageUrl(webUrl: string, page: WebPage, value: string): string | null {
  const flavor = flavorOf(new URL(webUrl).host);
  const text = encodeURIComponent(value);
  switch (flavor) {
    case 'github':
      if (page === 'commit') return `${webUrl}/commit/${text}`;
      return page === 'issue' ? `${webUrl}/issues/${text}` : `${webUrl}/compare/${text}?expand=1`;
    case 'gitlab':
      if (page === 'commit') return `${webUrl}/-/commit/${text}`;
      return page === 'issue'
        ? `${webUrl}/-/issues/${text}`
        : `${webUrl}/-/merge_requests/new?merge_request%5Bsource_branch%5D=${text}`;
    case 'bitbucket':
      if (page === 'commit') return `${webUrl}/commits/${text}`;
      return page === 'issue' ? `${webUrl}/issues/${text}` : `${webUrl}/pull-requests/new?source=${text}`;
    default:
      return null;
  }
}
