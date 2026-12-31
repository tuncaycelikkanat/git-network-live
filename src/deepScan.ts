import { ACTIVE_MS, openBranches, withIntegration } from './branchIntegration';
import { forecastMerges, type MergeForecast, type MergePair } from './conflictForecast';
import {
  detectProfile,
  developRef,
  sanitizePath,
  sanitizeUntrusted,
  stableFindingId,
  type Finding,
  type RefSnapshot,
  type RepoSnapshot,
  type SkippedRule,
} from './findings';
import { GitError, runGit, type GitRunOptions } from './gitRunner';
import { findLostChanges, findPublicKeyFiles, findSecretsInHistory, isRoutineConflict } from './historyScan';
import { findSecretsInText, SECRET_GREP, type ContentSecret } from './secretContent';
import { classifySecretPath, isExampleFile } from './secretPaths';

const DEEP_ALLOWLIST = new Set(['ls-tree', 'grep', 'cat-file']);
const SHA_RE = /^[0-9a-f]{7,64}$/i;
const DEFAULT_LARGE_BLOB_BYTES = 5 * 1024 * 1024;
const MAX_CONFLICT_BRANCHES = 20;
/** Each of them is compared with every other one. */
const MAX_COMPARED_BRANCHES = 12;
const MAX_FILES_IN_FINDING = 5;
const MAX_FILES_TO_READ = 200;
const MAX_READ_BYTES = 2 * 1024 * 1024;
const MAX_READS = 4;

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
  if (!DEEP_ALLOWLIST.has(args.find((arg) => !arg.startsWith('-')) ?? '')) {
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
      untrusted: { paths: unique.slice(0, 4).map((p) => sanitizePath(p)) },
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

export function findSecretLikePaths(entries: TreeEntry[], publicKeys: ReadonlySet<string> = new Set()): Finding[] {
  const findings: Finding[] = [];
  for (const entry of entries) {
    if (entry.type === 'commit' || publicKeys.has(entry.path)) continue;
    const sev = classifySecretPath(entry.path);
    if (!sev) continue;
    findings.push({
      id: stableFindingId('secret-like-path', [entry.path]),
      rule: 'secret-like-path',
      sev,
      conf: sev === 'error' ? 'likely' : 'heuristic',
      summary: 'Tracked file path resembles a secret, config token, or key',
      evidence: [{ fact: 'secret_like_filename', sha: entry.sha.slice(0, 8) }],
      untrusted: { path: sanitizePath(entry.path) },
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
      untrusted: { path: sanitizePath(entry.path) },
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

/** Credentials inside files of the default branch whose names do not give them away. */
async function findSecretsInFiles(
  snapshot: RepoSnapshot,
  tree: string,
  entries: TreeEntry[],
  git: GitRunOptions | undefined,
): Promise<{ findings: Finding[]; skipped: SkippedRule[] }> {
  const rule = 'secret-in-file';
  const args = [
    'grep',
    '-l',
    '-z',
    '-I',
    '-E',
    '--no-color',
    '--full-name',
    '--no-textconv',
    '--no-recurse-submodules',
  ];
  let output: string;
  try {
    output = await execDeepGit(snapshot.repoRoot, [...args, '-e', SECRET_GREP, tree, '--'], git);
  } catch (error) {
    if (error instanceof GitError && !error.cause && error.exitCode === 1) return { findings: [], skipped: [] };
    return { findings: [], skipped: [{ rule, why: (error instanceof GitError && error.cause) || 'grep_failed' }] };
  }
  const byPath = new Map(entries.map((entry) => [entry.path, entry]));
  const suspects = output
    .split('\0')
    .map((name) => byPath.get(name.slice(tree.length + 1)))
    // Files with a telling name are reported by it.
    .filter((entry): entry is TreeEntry => entry?.type === 'blob' && classifySecretPath(entry.path) === null);
  const files = suspects.slice(0, MAX_FILES_TO_READ);
  const skipped: SkippedRule[] =
    suspects.length > files.length ? [{ rule: `${rule}:overflow`, why: `capped_at_${MAX_FILES_TO_READ}` }] : [];
  const findings: Finding[] = [];
  let unread = 0;
  let next = 0;
  const worker = async () => {
    while (next < files.length) {
      const { sha, path } = files[next++];
      const text = await execDeepGit(snapshot.repoRoot, ['cat-file', 'blob', sha], {
        ...git,
        maxBuffer: MAX_READ_BYTES,
      }).catch(() => null);
      if (text === null) unread += 1;
      else findings.push(...describeSecrets(path, sha, findSecretsInText(text)));
    }
  };
  await Promise.all(Array.from({ length: Math.min(MAX_READS, files.length) }, worker));
  if (unread > 0) skipped.push({ rule, why: `could_not_read_${unread}` });
  return { findings, skipped };
}

function describeSecrets(path: string, sha: string, secrets: ContentSecret[]): Finding[] {
  return secrets.map(({ kind, line, sev }) => ({
    id: stableFindingId('secret-in-file', [path, kind]),
    rule: 'secret-in-file',
    sev: isExampleFile(path) ? 'info' : sev,
    conf: sev === 'error' ? 'likely' : 'heuristic',
    summary: `${kind.charAt(0).toUpperCase()}${kind.slice(1)} inside a file, on line ${line}`,
    evidence: [{ fact: 'matches_known_format', sha: sha.slice(0, 8), count: line }],
    untrusted: { path: sanitizePath(path) },
    benign: ['made-up or already revoked key', ...(sev === 'info' ? ['key that is meant to be public'] : [])],
    fix: {
      risk: 'shared_history',
      needs_human: true,
      hint:
        sev === 'info'
          ? 'check that this key is restricted to your app or website'
          : 'replace the credential, then load it from the environment; removing the line does not undo the leak',
    },
  }));
}

/** Why merges could not be tried. Branches without a common history cannot be merged at all, which is not a failure. */
function failuresOf(forecasts: Iterable<MergeForecast>): Set<string> {
  const failures = new Set<string>();
  for (const { status, reason } of forecasts) {
    if (status === 'unknown' && reason !== 'unrelated_histories') failures.add(reason ?? 'merge_tree_failed');
  }
  return failures;
}

/** Pairs of unmerged branches that conflict with each other. At least one is local, so it is about your own work. */
async function findConflictingBranches(
  snapshot: RepoSnapshot,
  git: GitRunOptions | undefined,
): Promise<{ findings: Finding[]; skipped: SkippedRule[] }> {
  const { local, remote } = openBranches(snapshot);
  const isOpen = (ref: { sha: string }) => !snapshot.integrated?.has(ref.sha);
  const mine = local.filter((ref) => isOpen(ref) && snapshot.nowMs - ref.committerDate < ACTIVE_MS);
  const all = [...mine, ...remote.filter(isOpen)];
  const compared = all.slice(0, MAX_COMPARED_BRANCHES);
  const skipped: SkippedRule[] =
    all.length > compared.length
      ? [{ rule: 'branches-conflict:overflow', why: `capped_at_${MAX_COMPARED_BRANCHES}` }]
      : [];
  const pairs: Array<MergePair & { branches: [RefSnapshot, RefSnapshot] }> = [];
  compared.forEach((a, i) => {
    if (a.kind !== 'local') return;
    for (const b of compared.slice(i + 1)) {
      if (a.sha === b.sha) continue;
      pairs.push({ key: `${a.sha} ${b.sha}`, ours: a.sha, theirs: b.sha, branches: [a, b] });
    }
  });
  const forecasts = await forecastMerges(snapshot.repoRoot, pairs, git);
  for (const why of failuresOf(forecasts.values())) skipped.push({ rule: 'branches-conflict', why });
  const findings: Finding[] = [];
  // One entry for each branch instead of one for each pair, which with many branches nobody would read.
  for (const branch of compared) {
    if (branch.kind !== 'local') continue;
    const others: string[] = [];
    const files = new Set<string>();
    for (const pair of pairs) {
      if (!pair.branches.includes(branch)) continue;
      const forecast = forecasts.get(pair.key);
      const conflicts =
        forecast?.status === 'conflict' ? forecast.files.filter((path) => !isRoutineConflict(path)) : [];
      if (conflicts.length === 0) continue;
      others.push(pair.branches.find((other) => other !== branch)!.name);
      for (const path of conflicts) files.add(path);
    }
    if (others.length === 0) continue;
    findings.push({
      id: stableFindingId('branches-conflict', [branch.name]),
      rule: 'branches-conflict',
      // None is merged yet, so nothing is wrong. It is good to know early.
      sev: 'info',
      conf: 'certain',
      summary: `Branch conflicts with ${others.length === 1 ? 'another unmerged branch' : `${others.length} other unmerged branches`}`,
      evidence: [
        { fact: 'merge_tree_conflict', sha: branch.sha.slice(0, 8), count: others.length },
        { fact: 'files_in_conflict', count: files.size },
      ],
      untrusted: {
        branch: sanitizeUntrusted(branch.name),
        conflicts_with: others.map((name) => sanitizeUntrusted(name)),
        files: [...files].slice(0, MAX_FILES_IN_FINDING).map((path) => sanitizePath(path)),
      },
      benign: ['one of them replaces the other'],
      fix: {
        risk: 'none',
        needs_human: true,
        hint: 'agree on the order; whoever merges second has to resolve the conflict',
      },
    });
  }
  return { findings, skipped };
}

export async function runDeepScan(
  repository: RepoSnapshot,
  options: DeepScanOptions = {},
): Promise<{ findings: Finding[]; skipped: SkippedRule[] }> {
  const snapshot = await withIntegration(repository, options.git);
  const findings: Finding[] = [];
  const skipped: SkippedRule[] = [];

  const defaultSha = resolveDefaultSha(snapshot);
  if (!snapshot.defaultBranch || !defaultSha) {
    skipped.push({ rule: 'deep-scan', why: 'no_default_branch' });
    return { findings, skipped };
  }

  let currentPaths: ReadonlySet<string> | null = null;
  let currentFiles: TreeEntry[] = [];
  try {
    const args = ['ls-tree', '-r', '-z', '--long', '--end-of-options', defaultSha];
    const entries = parseLsTreeZ(await execDeepGit(snapshot.repoRoot, args, options.git));
    currentPaths = new Set(entries.map((entry) => entry.path));
    currentFiles = entries;
    findings.push(...findCaseCollisions(entries));
    const suspects = entries.filter((entry) => entry.type !== 'commit' && classifySecretPath(entry.path));
    const suspectPaths = suspects.map((entry) => entry.path);
    const publicKeys = await findPublicKeyFiles(snapshot.repoRoot, suspectPaths, options.git);
    findings.push(...findSecretLikePaths(suspects, publicKeys));
    findings.push(...findLargeBlobs(entries, options.largeBlobBytes ?? DEFAULT_LARGE_BLOB_BYTES));
    const missing = entries.filter((entry) => entry.missing).length;
    if (missing > 0) skipped.push({ rule: 'large-blob', why: `missing_objects_${missing}` });
  } catch {
    skipped.push({ rule: 'tree-scan', why: 'ls_tree_failed' });
  }

  for (const result of await Promise.all([
    // Without the current files, a secret that is still there would be reported as removed.
    currentPaths
      ? findSecretsInHistory(snapshot, currentPaths, options.git)
      : { findings: [], skipped: [{ rule: 'secret-in-history', why: 'ls_tree_failed' }] },
    findLostChanges(snapshot, options.git),
    findSecretsInFiles(snapshot, defaultSha, currentFiles, options.git),
  ])) {
    findings.push(...result.findings);
    skipped.push(...result.skipped);
  }

  if (!options.includeConflictForecast) {
    skipped.push({ rule: 'conflict-forecast', why: 'opt_in' }, { rule: 'branches-conflict', why: 'opt_in' });
    return { findings, skipped };
  }

  // Where develop is in use, finished work goes there first.
  const develop = detectProfile(snapshot).name === 'gitflow' ? developRef(snapshot) : undefined;
  const baseOf = (branch: { name: string }) => {
    const isForDefault = !develop || branch.name === 'develop' || /^(?:hotfix|release)s?\//.test(branch.name);
    return isForDefault ? { name: snapshot.defaultBranch!, sha: defaultSha } : develop;
  };
  /** Its changes arrived already, so nobody will merge it. A hotfix that is only on develop still has to be. */
  const isDone = (branch: { name: string; sha: string }) => {
    const integration = snapshot.integrated?.get(branch.sha);
    if (!integration) return false;
    return integration.into === 'default' || integration.inBoth === true || baseOf(branch) === develop;
  };
  const maxBranches = Math.max(1, options.maxConflictBranches ?? MAX_CONFLICT_BRANCHES);
  const allCandidates = snapshot.refs
    .filter(
      (r) =>
        r.kind === 'local' &&
        r.name !== snapshot.defaultBranch &&
        SHA_RE.test(r.sha) &&
        r.sha !== defaultSha &&
        !isDone(r),
    )
    .sort((a, b) => b.committerDate - a.committerDate);
  const candidates = allCandidates.slice(0, maxBranches);
  if (allCandidates.length > candidates.length) {
    skipped.push({ rule: 'conflict-forecast:overflow', why: `capped_at_${maxBranches}` });
  }

  const [forecasts, between] = await Promise.all([
    forecastMerges(
      snapshot.repoRoot,
      candidates.map((branch) => ({ key: branch.name, ours: baseOf(branch).sha, theirs: branch.sha })),
      options.git,
    ),
    findConflictingBranches(snapshot, options.git),
  ]);
  findings.push(...between.findings);
  skipped.push(...between.skipped);
  for (const branch of candidates) {
    const forecast = forecasts.get(branch.name);
    if (forecast?.status !== 'conflict') continue;
    const base = baseOf(branch).name;
    findings.push({
      id: stableFindingId('conflict-forecast', [base, branch.name, branch.sha]),
      rule: 'conflict-forecast',
      sev: 'warn',
      conf: 'certain',
      summary: `Merging branch into ${sanitizeUntrusted(base, 40)} would produce conflicts`,
      evidence: [{ fact: 'merge_tree_conflict', sha: branch.sha.slice(0, 8) }],
      untrusted: {
        branch: sanitizeUntrusted(branch.name),
        files: forecast.files.slice(0, MAX_FILES_IN_FINDING).map((path) => sanitizePath(path)),
      },
      benign: ['expected divergence on long-lived branch'],
      fix: {
        risk: 'local_write',
        needs_human: true,
        hint: `merge or rebase onto ${sanitizeUntrusted(base, 40)} locally and resolve the conflicts`,
      },
    });
  }
  for (const why of failuresOf(forecasts.values())) skipped.push({ rule: 'conflict-forecast', why });

  return { findings, skipped };
}
