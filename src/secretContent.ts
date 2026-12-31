/** Finds credentials by their content. Nothing here returns the credential itself, only its kind and line. */

export interface ContentSecret {
  kind: string;
  line: number;
  /** Some keys are made to be shipped in apps, or are only half of a credential. */
  sev: 'error' | 'warn' | 'info';
}

interface TokenKind {
  kind: string;
  /** Valid both for `git grep -E` and for JavaScript. */
  pattern: string;
  sev: ContentSecret['sev'];
}

const TOKENS: TokenKind[] = [
  { kind: 'GitHub token', pattern: 'gh[pousr]_[A-Za-z0-9]{36}', sev: 'error' },
  { kind: 'GitHub token', pattern: 'github_pat_[A-Za-z0-9]{22}_[A-Za-z0-9]{59}', sev: 'error' },
  { kind: 'GitLab token', pattern: 'glpat-[A-Za-z0-9_-]{20}', sev: 'error' },
  { kind: 'npm token', pattern: 'npm_[A-Za-z0-9]{36}', sev: 'error' },
  { kind: 'PyPI token', pattern: 'pypi-AgEIcHlwaS5vcmc[A-Za-z0-9_-]{50,}', sev: 'error' },
  { kind: 'Slack token', pattern: 'xox[abprs]-[0-9]{10,}-[A-Za-z0-9-]{20,}', sev: 'error' },
  {
    kind: 'Slack webhook',
    pattern: 'hooks\\.slack\\.com/services/T[A-Z0-9]{8,}/B[A-Z0-9]{8,}/[A-Za-z0-9]{24}',
    sev: 'error',
  },
  { kind: 'Stripe live key', pattern: '[rs]k_live_[A-Za-z0-9]{24,}', sev: 'error' },
  { kind: 'SendGrid key', pattern: 'SG\\.[A-Za-z0-9_-]{22}\\.[A-Za-z0-9_-]{43}', sev: 'error' },
  { kind: 'Anthropic key', pattern: 'sk-ant-[a-z0-9]+-[A-Za-z0-9_-]{80,}', sev: 'error' },
  { kind: 'OpenAI key', pattern: 'sk-(proj-|svcacct-)?[A-Za-z0-9_-]{20,}T3BlbkFJ[A-Za-z0-9_-]{20,}', sev: 'error' },
  { kind: 'AWS access key ID', pattern: '(AKIA|ASIA)[A-Z2-7]{16}', sev: 'warn' },
  // Meant to be visible in web pages and apps, where only its restrictions protect it.
  { kind: 'Google API key', pattern: 'AIza[A-Za-z0-9_-]{35}', sev: 'info' },
];

const PRIVATE_KEY = '-----BEGIN ([A-Z]+ )*PRIVATE KEY( BLOCK)?-----';

/** One expression for `git grep -E`, to find the files worth reading. */
export const SECRET_GREP = [PRIVATE_KEY, ...TOKENS.map((token) => token.pattern)].join('|');

const PLACEHOLDER_RE = /example|sample|dummy|placeholder|your|test|fake|redacted|x{6}|0{6}|1234567|abcdef/i;
const MIN_DISTINCT_CHARS = 10;
/** The shortest private keys in use, of elliptic curves, are a little longer than this. */
const MIN_KEY_CHARS = 60;

const distinct = (text: string) => new Set(text).size;

/** What follows the first line of a private key, without the quotes and line ends of the language around it. */
function isRealKey(after: string): boolean {
  const body = after
    .slice(0, 1_000)
    .replace(/\\r|\\n|\\t/g, '')
    .replace(/[\s"'`,+\\]/g, '');
  const encoded = /^[A-Za-z0-9/=]*/.exec(body)![0];
  return encoded.length >= MIN_KEY_CHARS && distinct(encoded) >= 20;
}

/** Credentials in the text, one per kind. */
export function findSecretsInText(text: string): ContentSecret[] {
  const found = new Map<string, ContentSecret>();
  const add = (kind: string, sev: ContentSecret['sev'], index: number) => {
    if (found.has(kind)) return;
    let line = 1;
    for (let at = text.indexOf('\n'); at >= 0 && at < index; at = text.indexOf('\n', at + 1)) line += 1;
    found.set(kind, { kind, sev, line });
  };
  for (const match of text.matchAll(new RegExp(PRIVATE_KEY, 'g'))) {
    if (isRealKey(text.slice(match.index + match[0].length, match.index + match[0].length + 1_000))) {
      add('private key', 'error', match.index);
    }
  }
  for (const { kind, pattern, sev } of TOKENS) {
    // As a part of a longer word it is something else, such as encoded data.
    for (const match of text.matchAll(new RegExp(`(?<![A-Za-z0-9_-])(?:${pattern})(?![A-Za-z0-9])`, 'g'))) {
      if (PLACEHOLDER_RE.test(match[0]) || distinct(match[0]) < MIN_DISTINCT_CHARS) continue;
      add(kind, sev, match.index);
    }
  }
  return [...found.values()];
}
