import { execFile } from 'child_process';
import { basename } from 'path';
import { sanitizeUntrusted, stableFindingId, type Finding, type SkippedRule } from './findings';
import type { RepoSnapshot } from './findings';

const SAFE_GIT_CONFIG = [
  '--no-pager',
  '-c',
  'core.fsmonitor=false',
  '-c',
  'core.pager=cat',
  '-c',
  'diff.external=',
  '-c',
  'log.showSignature=false',
  '-c',
  'protocol.ext.allow=never',
];

const DEEP_ALLOWLIST = new Set(['ls-tree', 'merge-tree']);
const DEFAULT_LARGE_BLOB_BYTES = 5 * 1024 * 1024;
const MAX_CONFLICT_BRANCHES = 20;

const STRIPPED_GIT_ENV_KEYS = [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_COMMON_DIR',
];

export interface TreeEntry {
  sha: string;
  size: number;
  path: string;
}

export interface DeepScanOptions {
  largeBlobBytes?: number;
  includeConflictForecast?: boolean;
  maxConflictBranches?: number;
}

function execDeepGit(
  cwd: string,
  args: string[],
  timeout = 30_000,
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  const subcommand = args[0];
  if (!subcommand || !DEEP_ALLOWLIST.has(subcommand)) {
    return Promise.reject(new Error(`Disallowed deep-scan git subcommand: ${String(subcommand)}`));
  }
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of STRIPPED_GIT_ENV_KEYS) delete env[key];
  env.GIT_TERMINAL_PROMPT = '0';
  env.GIT_OPTIONAL_LOCKS = '0';
  env.GIT_PAGER = 'cat';
  env.GIT_NO_LAZY_FETCH = '1';

  return new Promise((resolve, reject) => {
    execFile(
      'git',
      [...SAFE_GIT_CONFIG, ...args],
      { cwd, maxBuffer: 32 * 1024 * 1024, timeout, windowsHide: true, env },
      (error, stdout, stderr) => {
        if (!error) {
          resolve({ stdout, stderr, exitCode: 0 });
          return;
        }
        const code = typeof (error as { code?: unknown }).code === 'number' ? (error as { code: number }).code : -1;
        // `git merge-tree --write-tree` exits 1 when conflicts are detected.
        if (subcommand === 'merge-tree' && code === 1) {
          resolve({ stdout, stderr, exitCode: 1 });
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
    if (meta.length < 4 || meta[1] !== 'blob') continue;
    const sha = meta[2];
    const size = meta[3] === '-' ? 0 : Number(meta[3]) || 0;
    entries.push({ sha, size, path: filePath });
  }
  return entries;
}

const SECRET_EXACT_NAMES = new Set(['.env', 'id_rsa', 'id_dsa', 'id_ecdsa', 'id_ed25519', '.npmrc', '.pypirc']);
const SECRET_EXT_RE = /\.(?:pem|key|p12|pfx|keystore|jks)$/i;
const ENV_SAFE_EXAMPLE_RE = /^\.env\.(?:example|sample|template|dist|defaults)$/i;

export function isSecretLikePath(filePath: string): boolean {
  const name = basename(filePath).toLowerCase();
  if (ENV_SAFE_EXAMPLE_RE.test(name)) return false;
  if (SECRET_EXACT_NAMES.has(name)) return true;
  if (name.startsWith('.env.')) return true;
  return SECRET_EXT_RE.test(name);
}

export function findCaseCollisions(entries: TreeEntry[]): Finding[] {
  const byLower = new Map<string, string[]>();
  for (const entry of entries) {
    const key = entry.path.toLowerCase();
    const list = byLower.get(key) ?? [];
    list.push(entry.path);
    byLower.set(key, list);
  }
  const findings: Finding[] = [];
  for (const paths of byLower.values()) {
    const unique = Array.from(new Set(paths)).sort();
    if (unique.length < 2) continue;
    findings.push({
      id: stableFindingId('case-collision', unique),
      rule: 'case-collision',
      sev: 'warn',
      conf: 'certain',
      summary: 'Tracked paths differ only by letter case (breaks Windows/macOS)',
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
    if (!isSecretLikePath(entry.path)) continue;
    findings.push({
      id: stableFindingId('secret-like-path', [entry.path]),
      rule: 'secret-like-path',
      sev: 'error',
      conf: 'likely',
      summary: 'Tracked file path resembles a secret or private key',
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
  const findings: Finding[] = [];
  for (const entry of entries) {
    if (entry.size < thresholdBytes) continue;
    const sizeMb = (entry.size / (1024 * 1024)).toFixed(1);
    findings.push({
      id: stableFindingId('large-blob', [entry.path, entry.sha]),
      rule: 'large-blob',
      sev: entry.size >= thresholdBytes * 4 ? 'warn' : 'info',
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

export async function runDeepScan(
  snapshot: RepoSnapshot,
  options: DeepScanOptions = {},
): Promise<{ findings: Finding[]; skipped: SkippedRule[] }> {
  const findings: Finding[] = [];
  const skipped: SkippedRule[] = [];

  if (!snapshot.defaultBranch) {
    skipped.push({ rule: 'deep-scan', why: 'no_default_branch' });
    return { findings, skipped };
  }

  try {
    const ls = await execDeepGit(snapshot.repoRoot, ['ls-tree', '-r', '-z', '--long', snapshot.defaultBranch]);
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
  const candidates = snapshot.refs
    .filter((r) => r.kind === 'local' && r.name !== snapshot.defaultBranch)
    .sort((a, b) => b.committerDate - a.committerDate)
    .slice(0, maxBranches);

  for (const branch of candidates) {
    try {
      const res = await execDeepGit(snapshot.repoRoot, [
        'merge-tree',
        '--write-tree',
        snapshot.defaultBranch,
        branch.name,
      ]);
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
    } catch {
      skipped.push({ rule: 'conflict-forecast', why: 'git_version_lt_2_38' });
      break;
    }
  }

  return { findings, skipped };
}
