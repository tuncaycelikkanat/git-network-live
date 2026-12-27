import { execFile } from 'child_process';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join, posix, resolve } from 'path';
import { sanitizeUntrusted, stableFindingId, type Finding, type RepoSnapshot, type SkippedRule } from './findings';

const SAFE_GIT_CONFIG = [
  '--no-pager',
  '--no-replace-objects',
  '-c',
  'core.fsmonitor=false',
  '-c',
  'core.pager=cat',
  '-c',
  'core.hooksPath=/dev/null',
  '-c',
  'core.attributesFile=/dev/null',
  '-c',
  'diff.external=',
  '-c',
  'i18n.logOutputEncoding=UTF-8',
  '-c',
  'log.showSignature=false',
  '-c',
  'protocol.ext.allow=never',
];

const DEEP_ALLOWLIST = new Set(['ls-tree', 'merge-tree', 'rev-parse']);
const SHA_RE = /^[0-9a-f]{7,64}$/i;
const DEFAULT_LARGE_BLOB_BYTES = 5 * 1024 * 1024;
const MAX_CONFLICT_BRANCHES = 20;

export interface TreeEntry {
  sha: string;
  size: number;
  path: string;
  type?: 'blob' | 'commit';
}

export interface DeepScanOptions {
  largeBlobBytes?: number;
  includeConflictForecast?: boolean;
  maxConflictBranches?: number;
}

function buildDeepEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    const upper = key.toUpperCase();
    if (upper.startsWith('GIT_') || upper === 'SSH_ASKPASS') continue;
    env[key] = value;
  }
  env.GIT_TERMINAL_PROMPT = '0';
  env.GIT_OPTIONAL_LOCKS = '0';
  env.GIT_PAGER = 'cat';
  env.GIT_NO_LAZY_FETCH = '1';
  env.LC_ALL = 'C';
  env.LC_MESSAGES = 'C';
  for (const [k, v] of Object.entries(extra)) env[k] = v;
  return env;
}

function execDeepGit(
  cwd: string,
  args: string[],
  timeout = 30_000,
  extraEnv: Record<string, string> = {},
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  const subcommand = args[0];
  if (!subcommand || !DEEP_ALLOWLIST.has(subcommand)) {
    return Promise.reject(new Error(`Disallowed deep-scan git subcommand: ${String(subcommand)}`));
  }

  return new Promise((resolvePromise, reject) => {
    execFile(
      'git',
      [...SAFE_GIT_CONFIG, ...args],
      { cwd, maxBuffer: 32 * 1024 * 1024, timeout, windowsHide: true, env: buildDeepEnv(extraEnv) },
      (error, stdout, stderr) => {
        if (!error) {
          resolvePromise({ stdout, stderr, exitCode: 0 });
          return;
        }
        const code = typeof (error as { code?: unknown }).code === 'number' ? (error as { code: number }).code : -1;
        // `git merge-tree --write-tree` exits 1 when conflicts are detected.
        if (subcommand === 'merge-tree' && code === 1) {
          resolvePromise({ stdout, stderr, exitCode: 1 });
          return;
        }
        reject(new Error((stderr || error.message || 'git command failed').trim()));
      },
    );
  });
}

export function parseLsTreeZ(output: string): TreeEntry[] {
  const entries: TreeEntry[] = [];
  for (const record of output.split('\0')) {
    if (!record) continue;
    const tabIdx = record.indexOf('\t');
    if (tabIdx === -1) continue;
    const meta = record.slice(0, tabIdx).trim().split(/\s+/);
    const filePath = record.slice(tabIdx + 1);
    // Expected meta: <mode> <type> <sha> <size>
    if (meta.length < 4) continue;
    if (meta[1] !== 'blob' && meta[1] !== 'commit') continue;
    const sha = meta[2];
    const size = meta[3] === '-' ? 0 : Number(meta[3]) || 0;
    entries.push({ sha, size, path: filePath, type: meta[1] });
  }
  return entries;
}

const SECRET_EXACT_NAMES = new Set(['.env', 'id_rsa', 'id_dsa', 'id_ecdsa', 'id_ed25519', '.netrc', '.pypirc']);
const SECRET_WARN_NAMES = new Set(['.npmrc']);
const SECRET_EXT_RE = /\.(?:key|p12|pfx|ppk|keystore|jks)$/i;
const SECRET_WARN_EXT_RE = /\.pem$/i;
const SECRET_ID_KEY_RE = /(?:^|[_.-])id_(?:rsa|dsa|ecdsa|ed25519)(?:$|[_.-])/i;
const ENV_SAFE_EXAMPLE_RE = /^\.env(?:\.[^.]+)*\.(?:example|sample|template|dist|defaults|schema)$/i;
const TEST_FIXTURE_RE = /(?:^|\/)(?:test|tests|__tests__|fixtures?|mocks?|examples?)\//i;

export function classifySecretPath(filePath: string): 'error' | 'warn' | null {
  const name = posix.basename(filePath).toLowerCase();
  if (name === '.env.d.ts' || ENV_SAFE_EXAMPLE_RE.test(name)) return null;

  let severity: 'error' | 'warn' | null = null;
  if (
    SECRET_EXACT_NAMES.has(name) ||
    name.startsWith('.env.') ||
    name.endsWith('.env') ||
    SECRET_ID_KEY_RE.test(name)
  ) {
    severity = 'error';
  } else if (SECRET_EXT_RE.test(name)) {
    severity = 'error';
  } else if (SECRET_WARN_NAMES.has(name) || SECRET_WARN_EXT_RE.test(name)) {
    severity = 'warn';
  }

  if (!severity) return null;
  if (severity === 'error' && TEST_FIXTURE_RE.test(filePath)) return 'warn';
  return severity;
}

export function isSecretLikePath(filePath: string): boolean {
  return classifySecretPath(filePath) !== null;
}

export function findCaseCollisions(entries: TreeEntry[]): Finding[] {
  // Check both leaf paths and every parent directory prefix under NFC + lowercase
  // so directory-level collisions (e.g. `Src/a.ts` vs `src/b.ts`) and macOS NFC/NFD
  // collisions are caught.
  const byFolded = new Map<string, Set<string>>();
  for (const entry of entries) {
    const segments = entry.path.split('/');
    let prefix = '';
    for (let i = 0; i < segments.length; i += 1) {
      prefix = i === 0 ? segments[0] : `${prefix}/${segments[i]}`;
      const folded = prefix.normalize('NFC').toLowerCase();
      let set = byFolded.get(folded);
      if (!set) {
        set = new Set<string>();
        byFolded.set(folded, set);
      }
      set.add(prefix);
    }
  }

  const findings: Finding[] = [];
  for (const set of byFolded.values()) {
    if (set.size < 2) continue;
    const unique = Array.from(set).sort();
    findings.push({
      id: stableFindingId('case-collision', unique),
      rule: 'case-collision',
      sev: 'warn',
      conf: 'certain',
      summary: 'Tracked paths differ only by letter case or Unicode normalization (breaks Windows/macOS)',
      evidence: [{ fact: 'case_collision_count', count: unique.length }],
      untrusted: { paths: unique.slice(0, 4).map((p) => sanitizeUntrusted(p)) },
      benign: [],
      fix: {
        risk: 'local_write',
        needs_human: true,
        hint: 'rename one path with git mv so all names are unique case-insensitively',
      },
    });
  }
  return findings;
}

export function findSecretLikePaths(entries: TreeEntry[]): Finding[] {
  const findings: Finding[] = [];
  for (const entry of entries) {
    if (entry.type === 'commit') continue;
    const sev = classifySecretPath(entry.path);
    if (!sev) continue;
    findings.push({
      id: stableFindingId('secret-like-path', [entry.path]),
      rule: 'secret-like-path',
      sev,
      conf: sev === 'error' ? 'likely' : 'heuristic',
      summary: 'Tracked file path resembles a secret, config token, or key',
      evidence: [{ fact: 'secret_like_filename', sha: entry.sha.slice(0, 8) }],
      untrusted: { path: sanitizeUntrusted(entry.path) },
      benign: ['dummy test fixture or placeholder certificate'],
      fix: {
        risk: 'shared_history',
        needs_human: true,
        hint: 'rotate any real credential immediately and remove the file from tracking',
      },
    });
  }
  return findings;
}

export function findLargeBlobs(entries: TreeEntry[], thresholdBytes = DEFAULT_LARGE_BLOB_BYTES): Finding[] {
  const safeThreshold = Math.max(1, thresholdBytes);
  const findings: Finding[] = [];
  for (const entry of entries) {
    if (entry.type === 'commit' || entry.size < safeThreshold) continue;
    const sizeMb = (entry.size / (1024 * 1024)).toFixed(1);
    findings.push({
      id: stableFindingId('large-blob', [entry.path, entry.sha]),
      rule: 'large-blob',
      sev: entry.size >= safeThreshold * 4 ? 'warn' : 'info',
      conf: 'certain',
      summary: `Tracked blob is ${sizeMb} MB`,
      evidence: [{ fact: 'blob_size_bytes', count: entry.size, sha: entry.sha.slice(0, 8) }],
      untrusted: { path: sanitizeUntrusted(entry.path) },
      benign: ['intentional bundled asset or model artifact'],
      fix: {
        risk: 'none',
        needs_human: true,
        hint: 'consider Git LFS or external artifact storage for large binaries',
      },
    });
  }
  return findings;
}

function resolveDefaultSha(snapshot: RepoSnapshot): string | null {
  if (snapshot.defaultSha && SHA_RE.test(snapshot.defaultSha)) return snapshot.defaultSha;
  if (!snapshot.defaultBranch) return null;
  const local = snapshot.refs.find((r) => r.kind === 'local' && r.name === snapshot.defaultBranch);
  if (local && SHA_RE.test(local.sha)) return local.sha;
  const remote = snapshot.refs.find((r) => r.kind === 'remote' && r.name === `origin/${snapshot.defaultBranch}`);
  if (remote && SHA_RE.test(remote.sha)) return remote.sha;
  return null;
}

export async function runDeepScan(
  snapshot: RepoSnapshot,
  options: DeepScanOptions = {},
): Promise<{ findings: Finding[]; skipped: SkippedRule[] }> {
  const findings: Finding[] = [];
  const skipped: SkippedRule[] = [];

  const defaultSha = resolveDefaultSha(snapshot);
  if (!snapshot.defaultBranch || !defaultSha) {
    skipped.push({ rule: 'deep-scan', why: 'no_default_branch' });
    return { findings, skipped };
  }

  try {
    const ls = await execDeepGit(snapshot.repoRoot, ['ls-tree', '-r', '-z', '--long', '--end-of-options', defaultSha]);
    const entries = parseLsTreeZ(ls.stdout);
    findings.push(...findCaseCollisions(entries));
    findings.push(...findSecretLikePaths(entries));
    findings.push(...findLargeBlobs(entries, options.largeBlobBytes ?? DEFAULT_LARGE_BLOB_BYTES));
  } catch {
    skipped.push({ rule: 'tree-scan', why: 'ls_tree_failed' });
  }

  if (!options.includeConflictForecast) {
    skipped.push({ rule: 'conflict-forecast', why: 'opt_in' });
    return { findings, skipped };
  }

  const maxBranches = Math.max(1, options.maxConflictBranches ?? MAX_CONFLICT_BRANCHES);
  const allCandidates = snapshot.refs
    .filter(
      (r) => r.kind === 'local' && r.name !== snapshot.defaultBranch && SHA_RE.test(r.sha) && r.sha !== defaultSha,
    )
    .sort((a, b) => b.committerDate - a.committerDate);
  const candidates = allCandidates.slice(0, maxBranches);
  if (allCandidates.length > candidates.length) {
    skipped.push({ rule: 'conflict-forecast:overflow', why: `capped_at_${maxBranches}` });
  }

  // Isolate merge-tree object writes in a temporary ODB so the target repo stays 100% read-only.
  let tempObjDir: string | null = null;
  let extraEnv: Record<string, string> = {};
  try {
    const realObjectsRel = (await execDeepGit(snapshot.repoRoot, ['rev-parse', '--git-path', 'objects'])).stdout.trim();
    const realObjectsDir = resolve(snapshot.repoRoot, realObjectsRel);
    tempObjDir = mkdtempSync(join(tmpdir(), 'gnl-odb-'));
    extraEnv = {
      GIT_OBJECT_DIRECTORY: tempObjDir,
      GIT_ALTERNATE_OBJECT_DIRECTORIES: realObjectsDir,
    };

    for (const branch of candidates) {
      try {
        const res = await execDeepGit(
          snapshot.repoRoot,
          ['merge-tree', '--write-tree', '--no-messages', '--name-only', '--end-of-options', defaultSha, branch.sha],
          30_000,
          extraEnv,
        );
        if (res.exitCode === 1) {
          findings.push({
            id: stableFindingId('conflict-forecast', [snapshot.defaultBranch, branch.name, branch.sha]),
            rule: 'conflict-forecast',
            sev: 'warn',
            conf: 'certain',
            summary: 'Merging branch into the default branch would produce conflicts',
            evidence: [{ fact: 'merge_tree_conflict', sha: branch.sha.slice(0, 8) }],
            untrusted: { branch: sanitizeUntrusted(branch.name) },
            benign: ['expected divergence on long-lived branch'],
            fix: {
              risk: 'local_write',
              needs_human: true,
              hint: 'rebase or merge default branch locally and resolve conflicts',
            },
          });
        }
      } catch (error) {
        const msg = error instanceof Error ? error.message.toLowerCase() : '';
        if (msg.includes('unrelated histories')) {
          continue;
        }
        if (msg.includes('unknown option') || msg.includes('usage:')) {
          skipped.push({ rule: 'conflict-forecast', why: 'git_version_lt_2_38' });
          break;
        }
        skipped.push({ rule: 'conflict-forecast', why: 'merge_tree_failed' });
        break;
      }
    }
  } finally {
    if (tempObjDir) {
      try {
        rmSync(tempObjDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      } catch {
        // Ignore transient Windows temp cleanup lock.
      }
    }
  }

  return { findings, skipped };
}
