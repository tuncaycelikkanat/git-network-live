import { posix } from 'path';
import { forecastBranches } from './conflictForecast';
import { sanitizeUntrusted, stableFindingId, type Finding, type RepoSnapshot, type SkippedRule } from './findings';
import { runGit, type GitRunOptions } from './gitRunner';

const DEEP_ALLOWLIST = new Set(['ls-tree']);
const SHA_RE = /^[0-9a-f]{7,64}$/i;
const DEFAULT_LARGE_BLOB_BYTES = 5 * 1024 * 1024;
const MAX_CONFLICT_BRANCHES = 20;

export interface TreeEntry {
  sha: string;
  size: number;
  path: string;
  type?: 'blob' | 'commit';
  /** The object is not in the repository (for example in a partial clone), so `size` is unknown. */
  missing?: true;
}

export interface DeepScanOptions {
  largeBlobBytes?: number;
  includeConflictForecast?: boolean;
  maxConflictBranches?: number;
  /** Extra options for every git call, from `openRepository`. */
  git?: GitRunOptions;
}

function execDeepGit(cwd: string, args: string[], options: GitRunOptions = {}): Promise<string> {
  if (!DEEP_ALLOWLIST.has(args[0])) {
    return Promise.reject(new Error(`Disallowed deep-scan git subcommand: ${String(args[0])}`));
  }
  return runGit('read', cwd, args, { timeout: 30_000, ...options });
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
    entries.push({
      sha,
      size,
      path: filePath,
      type: meta[1],
      ...(meta[3] === 'BAD' ? { missing: true as const } : {}),
    });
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
    const args = ['ls-tree', '-r', '-z', '--long', '--end-of-options', defaultSha];
    const entries = parseLsTreeZ(await execDeepGit(snapshot.repoRoot, args, options.git));
    findings.push(...findCaseCollisions(entries));
    findings.push(...findSecretLikePaths(entries));
    findings.push(...findLargeBlobs(entries, options.largeBlobBytes ?? DEFAULT_LARGE_BLOB_BYTES));
    const missing = entries.filter((entry) => entry.missing).length;
    if (missing > 0) skipped.push({ rule: 'large-blob', why: `missing_objects_${missing}` });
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

  const forecasts = await forecastBranches(snapshot.repoRoot, defaultSha, candidates, undefined, options.git);
  const failures = new Set<string>();
  for (const branch of candidates) {
    const forecast = forecasts.get(branch.name);
    if (forecast?.status === 'unknown' && forecast.reason !== 'unrelated_histories') {
      failures.add(forecast.reason ?? 'merge_tree_failed');
    }
    if (forecast?.status !== 'conflict') continue;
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
  for (const why of failures) skipped.push({ rule: 'conflict-forecast', why });

  return { findings, skipped };
}
