import { execFileSync } from 'child_process';
import { generateKeyPairSync } from 'crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { runDeepScan } from '../src/deepScan';
import { findSecretsInText } from '../src/secretContent';
import { isExampleFile } from '../src/secretPaths';
import { collectRepoSnapshot } from '../src/snapshotCollector';

// Made up, and put together here so that no scanner takes this file for a leak.
const body = 'q7Rt2LmXw9ZbK4vNc8HsJ1dFgY6uPaE3oTiC5kVn';
const github = `${'gh' + 'p_'}${body.slice(0, 36)}`;
const aws = `${'AK' + 'IA'}Q7RT2LMXW6ZBK4VN`;
const google = `${'AI' + 'za'}${body.slice(0, 35)}`;
const header = '-----BEGIN ' + 'PRIVATE KEY-----';
const pem = (type: 'rsa' | 'ec') =>
  (type === 'rsa'
    ? generateKeyPairSync('rsa', { modulusLength: 2048 })
    : generateKeyPairSync('ec', { namedCurve: 'P-256' })
  ).privateKey
    .export({ type: 'pkcs8', format: 'pem' })
    .toString();

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
});

describe('credentials inside files', () => {
  const kinds = (text: string) => findSecretsInText(text).map((secret) => [secret.kind, secret.line]);

  it('finds tokens and says where', () => {
    expect(kinds(`a\nb\nconst t = "${github}";\nconst again = "${github}";`)).toEqual([['GitHub token', 3]]);
    expect(findSecretsInText(`id=${aws}\nkey=${google}`)).toEqual([
      { kind: 'AWS access key ID', line: 1, sev: 'warn' },
      { kind: 'Google API key', line: 2, sev: 'info' },
    ]);
  });

  it('ignores placeholders, repeated characters and parts of longer words', () => {
    for (const text of [
      `${'AK' + 'IA'}IOSFODNN7EXAMPLE`,
      `${'gh' + 'p_'}${'x'.repeat(36)}`,
      `${'gh' + 'p_'}${'ab'.repeat(18)}`,
      `data${aws}`,
      `${github}moreletters`,
    ]) {
      expect(kinds(text), text.slice(0, 8)).toEqual([]);
    }
  });

  it('finds private keys however the language around them writes the line ends', () => {
    for (const type of ['rsa', 'ec'] as const) {
      const key = pem(type);
      expect(kinds(key)).toEqual([['private key', 1]]);
      expect(kinds(JSON.stringify({ a: 1, key }, null, 2))).toEqual([['private key', 3]]);
      const lines = key.trim().split('\n');
      expect(kinds(lines.map((line) => `  "${line}\\n" +`).join('\n'))).toEqual([['private key', 1]]);
    }
  });

  it('ignores code that only names the header, and encrypted keys', () => {
    expect(kinds(`if (text.startsWith('${header}')) return parse(text);`)).toEqual([]);
    expect(kinds(`${header}\nMIIE...\n-----END`)).toEqual([]);
    expect(kinds(pem('rsa').replace(/PRIVATE KEY/g, 'ENCRYPTED DATA'))).toEqual([]);
    expect(kinds(`${header}\nProc-Type: 4,ENCRYPTED\nDEK-Info: AES-128-CBC,1\n\n${body.repeat(4)}`)).toEqual([]);
  });

  it('knows files that test or explain something', () => {
    for (const path of [
      'docs/setup.txt',
      'README.md',
      'src/a.test.ts',
      'pkg/b_test.go',
      'tests/x.py',
      'src/FooTest.java',
    ]) {
      expect(isExampleFile(path), path).toBe(true);
    }
    for (const path of ['src/config.js', 'src/latest.ts', 'src/contest.go', 'app/doctor.py']) {
      expect(isExampleFile(path), path).toBe(false);
    }
  });

  it('reports files of the default branch without ever repeating the credential', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'gnl-content-'));
    dirs.push(dir);
    const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, stdio: ['ignore', 'pipe', 'ignore'] });
    git('init', '-q', '-b', 'main');
    git('config', 'user.name', 'Test User');
    git('config', 'user.email', 'test@example.com');
    const key = pem('rsa');
    const files = {
      'src/ü [a].js': `const a = 1;\nconst t = '${github}';\n`,
      'src/key.js': `module.exports = \`${key}\`;\n`,
      'src/clean.js': `startsWith('${header}')\n`,
      'test/token.js': github,
      // Reported by its name already.
      '.env': `TOKEN=${github}\n`,
    };
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), content);
    }
    git('add', '-A');
    git('commit', '-q', '-m', 'one');
    const { findings, skipped } = await runDeepScan(await collectRepoSnapshot(dir), { includeConflictForecast: true });
    expect(skipped).toEqual([]);
    const found = findings.filter((finding) => finding.rule === 'secret-in-file');
    expect(found.map((finding) => [finding.untrusted.path, finding.sev, finding.summary]).sort()).toEqual([
      ['src/key.js', 'error', 'Private key inside a file, on line 1'],
      ['src/ü [a].js', 'error', 'GitHub token inside a file, on line 2'],
      ['test/token.js', 'info', 'GitHub token inside a file, on line 1'],
    ]);
    const all = JSON.stringify(findings);
    expect(all).not.toContain(body.slice(0, 12));
    expect(all).not.toContain(key.split('\n')[1].slice(0, 12));
  });
});
