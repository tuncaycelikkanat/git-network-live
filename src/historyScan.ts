import { posix } from 'path';
import { execForecastGit, mergeTrees, parseMerges, withIsolatedRepo, type Merged } from './conflictForecast';
import { withIntegration } from './branchIntegration';
import {
  analyzeSnapshot,
  findEmptiedMerges,
  isUpMerge,
  sanitizePath,
  sanitizeUntrusted,
  stableFindingId,
  type Finding,
  type RepoSnapshot,
  type SkippedRule,
} from './findings';
import { GitError, runGit, type GitRunOptions } from './gitRunner';
import type { RawCommit } from './gitService';
import { findSecretsInText } from './secretContent';
import { classifySecretPath, isPublicKeyText, mayBePublicKey } from './secretPaths';

interface ScanResult {
  findings: Finding[];
  skipped: SkippedRule[];
}

const TIMEOUT_MS = 60_000;
const MAX_CONCURRENT = 4;

async function eachInParallel<T>(items: T[], run: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length) await run(items[next++]);
  };
  await Promise.all(Array.from({ length: Math.min(MAX_CONCURRENT, items.length) }, worker));
}

/* ---------- secrets that are only in the history ---------- */

const HISTORY_ALLOWLIST = new Set(['log', 'for-each-ref', 'cat-file']);
const MAX_SECRETS = 50;
const RANK = { error: 0, warn: 1, info: 2 };
const MAX_KEY_FILES = 100;
const MAX_KEY_VERSIONS = 300;
const MAX_KEY_BYTES = 256 * 1024;
/** With more of them, merges are repeated one by one. */
const MAX_ATTRIBUTE_FILES = 100;

function execHistoryGit(cwd: string, args: string[], options: GitRunOptions): Promise<string> {
  if (!HISTORY_ALLOWLIST.has(args.find((arg) => !arg.startsWith('-')) ?? '')) {
    return Promise.reject(new Error(`Disallowed history-scan git subcommand: ${String(args[0])}`));
  }
  return runGit('read', cwd, args, { timeout: TIMEOUT_MS, ...options });
}

export interface PathHistory {
  /** The oldest commit that added the path. */
  added: string;
  /** The newest commit that removed it, if any did. */
  removed?: string;
}

/** Reads `git log --name-status -z --format=%x01%H`, newest commit first. */
export function parsePathHistory(output: string, wanted: (path: string) => boolean): Map<string, PathHistory> {
  const paths = new Map<string, PathHistory>();
  const tokens = output.split('\0');
  let sha = '';
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i].trimStart();
    if (token.startsWith('\x01')) {
      sha = token.slice(1);
      continue;
    }
    // A merge has one letter for each parent.
    if (!/^[A-Z]+$/.test(token)) continue;
    // A path always follows its status, so a file name can never be taken for a commit or a status.
    const path = tokens[(i += 1)];
    if (!path || !/^(?:A+|D+)$/.test(token) || !wanted(path)) continue;
    const known = paths.get(path);
    if (token[0] === 'A') paths.set(path, { ...known, added: sha });
    else if (!known) paths.set(path, { added: sha, removed: sha });
    else known.removed ??= sha;
  }
  return paths;
}

/**
 * Key files that never held anything but public keys and certificates, in any commit. Files that cannot be read, are
 * unusually large or have too many versions are left out, so that they are still reported. The content is only looked
 * at here and never becomes part of a finding.
 */
export async function findPublicKeyFiles(
  repoRoot: string,
  paths: string[],
  git: GitRunOptions = {},
): Promise<Set<string>> {
  const wanted = paths.filter(mayBePublicKey).slice(0, MAX_KEY_FILES);
  if (wanted.length === 0) return new Set();
  const versions = new Map<string, Set<string>>();
  try {
    const args = [
      '--literal-pathspecs',
      'log',
      '--exclude=refs/stash',
      '--all',
      '--no-renames',
      '--raw',
      '--no-abbrev',
    ];
    const output = await execHistoryGit(
      repoRoot,
      [...args, '-m', '--no-ext-diff', '--no-textconv', '-z', '--format=', '--', ...wanted],
      git,
    );
    for (const { path, after } of parseRawDiff(output)) {
      if (ABSENT_RE.test(after)) continue;
      const blobs = versions.get(path) ?? new Set();
      versions.set(path, blobs.add(after));
    }
  } catch {
    return new Set();
  }
  const blobs = Array.from(new Set(Array.from(versions.values(), (ids) => [...ids]).flat())).slice(0, MAX_KEY_VERSIONS);
  const shareable = new Set<string>();
  await eachInParallel(blobs, async (blob) => {
    const text = await execHistoryGit(repoRoot, ['cat-file', 'blob', blob], { ...git, maxBuffer: MAX_KEY_BYTES }).catch(
      () => '',
    );
    if (isPublicKeyText(text) && findSecretsInText(text).length === 0) shareable.add(blob);
  });
  return new Set(
    wanted.filter((path) => {
      const ids = versions.get(path);
      return ids !== undefined && [...ids].every((id) => shareable.has(id));
    }),
  );
}

/** Files that look like secrets in any branch or tag, except those `currentPaths` still has. */
export async function findSecretsInHistory(
  snapshot: RepoSnapshot,
  currentPaths: ReadonlySet<string>,
  git: GitRunOptions = {},
): Promise<ScanResult> {
  const skipped: SkippedRule[] = snapshot.shallow ? [{ rule: 'secret-in-history', why: 'shallow_clone' }] : [];
  let history: Map<string, PathHistory>;
  try {
    // Every ref and HEAD, which may be on no branch. The stash never leaves this computer.
    // `-c` adds what a merge itself added or removed, for example while a conflict was resolved.
    const args = ['log', '--exclude=refs/stash', '--all', '-c', '--diff-filter=AD', '--no-renames', '--name-status'];
    const output = await execHistoryGit(
      snapshot.repoRoot,
      [...args, '--no-ext-diff', '--no-textconv', '--ignore-submodules=all', '-z', '--format=%x01%H'],
      git,
    );
    history = parsePathHistory(output, (path) => !currentPaths.has(path) && classifySecretPath(path) !== null);
  } catch (error) {
    const why = (error instanceof GitError && error.cause) || 'log_failed';
    return { findings: [], skipped: [{ rule: 'secret-in-history', why }] };
  }

  const publicKeys = await findPublicKeyFiles(snapshot.repoRoot, [...history.keys()], git);
  const all = Array.from(history, ([path, where]) => ({ path, ...where, sev: classifySecretPath(path) ?? 'warn' }))
    .filter(({ path }) => !publicKeys.has(path))
    .sort((a, b) => RANK[a.sev] - RANK[b.sev] || a.path.localeCompare(b.path));
  if (all.length > MAX_SECRETS) skipped.push({ rule: 'secret-in-history:overflow', why: `capped_at_${MAX_SECRETS}` });

  const branch = snapshot.defaultBranch ? sanitizeUntrusted(snapshot.defaultBranch, 40) : 'the default branch';
  const findings: Finding[] = [];
  await eachInParallel(all.slice(0, MAX_SECRETS), async ({ path, added, removed, sev }) => {
    const pushed = await execHistoryGit(
      snapshot.repoRoot,
      ['for-each-ref', '--count=1', `--contains=${added}`, '--format=%(refname)', 'refs/remotes'],
      git,
    ).then(
      (out) => out.trim() !== '',
      () => false,
    );
    findings.push({
      id: stableFindingId('secret-in-history', [path]),
      rule: 'secret-in-history',
      sev,
      conf: sev === 'error' ? 'likely' : 'heuristic',
      summary: `File that looks like a secret is not on ${branch}, but still in the history`,
      evidence: [
        { fact: 'added_in', sha: added.slice(0, 8) },
        ...(removed ? [{ fact: 'removed_in', sha: removed.slice(0, 8) }] : []),
        ...(pushed ? [{ fact: 'reached_a_remote' }] : []),
      ],
      untrusted: { path: sanitizePath(path) },
      benign: ['dummy values for local development'],
      fix: {
        risk: 'shared_history',
        needs_human: true,
        hint: pushed
          ? 'it was pushed, so treat any real credential in it as leaked and replace it; deleting the file does not undo that'
          : 'replace any real credential in it before this history is pushed',
      },
    });
  });
  return { findings, skipped };
}

/* ---------- merges that lost changes ---------- */

const MAX_MERGES = 500;
const MERGES_PER_BATCH = 20;
const MAX_FILES_PER_MERGE = 40;
/** Merges are repeated newest first, so in a huge repository the oldest ones are left out. */
const TIME_BUDGET_MS = 30_000;
const MAX_LINES_TO_FIND = 60;
const MIN_LINES_FOR_ANY_FILE = 5;
const MOVED_SHARE = 0.9;
/** For one file of the same name, which people often edit while they move it. */
const MOVED_AND_EDITED_SHARE = 2 / 3;
const MAX_PATTERN_CHARS = 200;
const ABSENT_RE = /^0+$/;
const SHA_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;
/** Written by tools. People take one side of these on purpose and generate them again. */
const GENERATED_RE =
  /(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|cargo\.lock|gemfile\.lock|composer\.lock|poetry\.lock|uv\.lock|pipfile\.lock|pubspec\.lock|podfile\.lock|go\.sum|flake\.lock)$|\.min\.(?:js|css)$|\.map$/i;

/** Change logs, and the small files that a release collects into one and then deletes. */
const NOTES_RE =
  /(?:^|\/)(?:(?:changes|changelogs?|changelog[._-]unreleased|changelog\.d|\.changeset|newsfragments|release[_-]?notes)\/(?:.*\/)?[^/]+\.(?:mdx?|rst|txt|ya?ml|bugfix|feature|doc|misc|removal|breaking|deprecation|packaging|contrib)(?:\.\d+)?|news\/\+?\w+\.[a-z]+(?:\.\d+)?\.(?:md|rst|txt)|(?:changelog|changes|history|news|releases?|release[_-]?notes)(?:[-_ ]?v?[\d.x]+)?(?:\.(?:md|rst|txt|adoc))?)$/i;

/** Whether a conflict in this file says nothing about the work itself. */
export const isRoutineConflict = (path: string) => GENERATED_RE.test(path) || isReleaseNote(path);

export const isReleaseNote = (path: string) => NOTES_RE.test(path);

interface FileDiff {
  path: string;
  before: string;
  after: string;
  /** One of them is a commit of a submodule, which this repository does not have. */
  link?: true;
}

/** The files of a tree. */
interface TreeFiles {
  byPath: Map<string, string>;
  pathsOf: Map<string, string[]>;
}

/** What one side of a merge is compared with. */
interface Side {
  /** The tree git makes when conflicts are settled for `kept`. */
  expected: string;
  kept: string;
  actual: string;
  tips: string[];
}

interface LostFile {
  path: string;
  /** Zero for files that are not text. */
  lines: number;
}

/** Reads the raw format with `-z`, of one or many commits. */
export function parseRawDiff(output: string): FileDiff[] {
  const tokens = output.split('\0');
  const files: FileDiff[] = [];
  for (let i = 0; i + 1 < tokens.length; i += 1) {
    // A path always follows its status, so no path can be taken for one.
    if (!tokens[i].startsWith(':')) continue;
    const [from, to, before, after] = tokens[i].split(' ');
    i += 1;
    if (!before || !after) continue;
    const link = from === ':160000' || to === '160000';
    files.push({ path: tokens[i], before, after, ...(link ? { link } : {}) });
  }
  return files;
}

const isTelling = (line: string) => /[\p{L}\p{N}]/u.test(line);

/**
 * What a patch changes that `text` does not have: lines it adds, or, when it only removes, how many are back. Lines
 * that `original` had already are not counted as added. Null when the patch has no text to compare.
 */
export function findMissingLines(patch: string, text: string, original = ''): { added: string[]; back: number } | null {
  const added: string[] = [];
  const removed: string[] = [];
  let inHunk = false;
  for (const line of patch.split('\n')) {
    if (line.startsWith('@@')) inHunk = true;
    else if (inHunk && line.startsWith('+')) added.push(line.slice(1).trim());
    else if (inHunk && line.startsWith('-')) removed.push(line.slice(1).trim());
  }
  if (!inHunk) return null;
  const linesOf = (content: string) => new Set(content.split('\n').map((line) => line.trim()));
  const present = linesOf(text);
  const had = linesOf(original);
  const before = new Set(removed);
  const isNew = added.filter((line) => isTelling(line) && !before.has(line));
  if (isNew.length > 0) {
    return { added: isNew.filter((line) => !present.has(line) && !had.has(line)), back: 0 };
  }
  const after = new Set(added);
  return { added: [], back: removed.filter((line) => isTelling(line) && !after.has(line) && present.has(line)).length };
}

/**
 * A part of the line that `git grep` can search for. It reads fixed text as a regular expression quoted by \Q and \E,
 * so it fails on lines that contain \E, and on very long ones.
 */
function toPattern(line: string): string {
  const longest = line.split('\\E').reduce((best, part) => (part.length > best.length ? part : best));
  return longest.slice(0, MAX_PATTERN_CHARS).replace(/[\uD800-\uDBFF]$/, '');
}

/** A merge as git makes it, compared with the one that was committed. */
interface Repeated {
  plain: Merged;
  differs: FileDiff[];
  /** The files in which the committed merge is not the same as each parent. */
  ours: Set<string>;
  theirs: Set<string>;
  /** The same with every conflict settled for one side, where that was asked for in advance. */
  settled: Partial<Record<Keep, { merged: Merged; differs: FileDiff[] }>>;
}

type Keep = 'ours' | 'theirs';

/** Whether the committed merge has a file exactly as one parent had it although git would have changed it. */
function mayHaveLost({ plain, differs, ...changed }: Repeated, keep: Keep): boolean {
  const isSuspect = (path: string) => !changed[keep].has(path) && !GENERATED_RE.test(path);
  return (
    differs.some((file) => file.before !== file.after && isSuspect(file.path)) || [...plain.conflicts].some(isSuspect)
  );
}

const pathsIn = (files: FileDiff[]) => new Set(files.map((file) => file.path));

/** Reads `git diff-tree --stdin -z` for pairs of trees. Each pair is named on a line of its own before its files. */
export function parseDiffs(output: string): FileDiff[][] {
  const diffs: string[][] = [];
  const tokens = output.split('\0');
  for (let i = 0; i < tokens.length; i += 1) {
    let token = tokens[i];
    for (let pair; (pair = /^[0-9a-f]+ [0-9a-f]+\n/.exec(token)); token = token.slice(pair[0].length)) diffs.push([]);
    // A path always follows its status, so no path can be taken for a pair.
    if (token.startsWith(':')) diffs.at(-1)?.push(token, tokens[(i += 1)]);
  }
  return diffs.map((diff) => parseRawDiff([...diff, ''].join('\0')));
}

class MergeReplay {
  private readonly tipFiles = new Map<string, Promise<TreeFiles>>();
  private readonly links = new Set<string>();

  constructor(
    private readonly dir: string,
    private readonly options: GitRunOptions,
  ) {}

  private git(args: string[], env: Record<string, string> = {}, input?: string): Promise<string> {
    return execForecastGit(this.dir, args, { ...this.options, input, env: { ...this.options.env, ...env } });
  }

  /** The tree git makes of a merge. With `side`, only the parts that conflict are taken from that side. */
  private async merge(parents: string[], side?: Keep): Promise<Merged> {
    return mergeTrees(this.dir, parents, this.options, side);
  }

  private async diff(a: string, b: string): Promise<FileDiff[]> {
    const files = parseRawDiff(await this.git(['diff-tree', '-r', '-z', '--no-renames', '--end-of-options', a, b]));
    this.noteLinks(files);
    return files;
  }

  private noteLinks(files: FileDiff[]): void {
    for (const file of files) if (file.link) this.links.add(file.before).add(file.after);
  }

  /**
   * Repeats many merges in few processes, which is far faster than one at a time. Merges that git cannot repeat this way
   * are left out.
   */
  async repeatAll(
    merges: RawCommit[],
    places: string[],
    treeOf: (sha: string) => string | undefined,
  ): Promise<Map<string, Repeated>> {
    const repeated = new Map<string, Repeated>();
    // The attributes of the target branch count, and one process can only read them from one place.
    if (places.length > MAX_ATTRIBUTE_FILES) return repeated;
    const heads = merges.flatMap((merge) => places.map((place) => `${merge.parents[0]}:${place}\n`)).join('');
    const attributes = (await this.git(['cat-file', '--batch-check'], {}, heads)).split('\n');
    const groups = new Map<string, RawCommit[]>();
    merges.forEach((merge, i) => {
      const own = attributes.slice(i * places.length, (i + 1) * places.length);
      const key = own.map((line) => (line.endsWith(' missing') ? '' : line)).join('\n');
      groups.set(key, [...(groups.get(key) ?? []), merge]);
    });
    for (const group of groups.values()) {
      const plain = await this.mergeAll(group);
      const known = group.flatMap((merge, i) => {
        const [ours, theirs] = merge.parents.map(treeOf);
        return merge.tree && ours && theirs ? [{ merge, plain: plain[i], actual: merge.tree, ours, theirs }] : [];
      });
      const diffs = await this.diffAll(
        known.flatMap(({ plain, actual, ours, theirs }) => [plain.tree, ours, theirs].map((tree) => [tree, actual])),
      );
      known.forEach(({ merge, plain }, i) => {
        const [differs, ours, theirs] = diffs.slice(i * 3, i * 3 + 3);
        repeated.set(merge.sha, { plain, differs, ours: pathsIn(ours), theirs: pathsIn(theirs), settled: {} });
      });
      for (const keep of ['ours', 'theirs'] as const) {
        const open = known.filter(({ merge, plain }) => {
          return plain.conflicts.size > 0 && mayHaveLost(repeated.get(merge.sha)!, keep);
        });
        if (open.length === 0) continue;
        const settled = await this.mergeAll(
          open.map(({ merge }) => merge),
          keep,
        );
        const differs = await this.diffAll(open.map(({ actual }, i) => [settled[i].tree, actual]));
        open.forEach(({ merge }, i) => {
          repeated.get(merge.sha)!.settled[keep] = { merged: settled[i], differs: differs[i] };
        });
      }
    }
    return repeated;
  }

  /** Every place that ever had attributes in the history of the target branches. */
  async attributeFiles(merges: RawCommit[]): Promise<string[]> {
    const heads = merges.map((merge) => `${merge.parents[0]}\n`).join('');
    const args = ['log', '--stdin', '-m', '--diff-filter=A', '--no-renames', '--name-only', '--format=', '-z'];
    const output = await this.git([...args, '--', '.gitattributes', ':(glob)**/.gitattributes'], {}, heads);
    const found = new Set(output.split('\0').map((path) => path.replace(/^\n/, '')));
    // A name with a line break cannot be asked for in a list.
    return Array.from(found).filter((path) => path && !path.includes('\n'));
  }

  /** Repeats merges whose target branches have the same attributes, because one process reads them only once. */
  private async mergeAll(merges: RawCommit[], keep?: Keep): Promise<Merged[]> {
    const args = ['merge-tree', '--write-tree', '--stdin', '--no-messages', '--name-only', '-z'];
    const input = merges.map((merge) => `${merge.parents.join(' ')}\n`).join('');
    const env = { GIT_ATTR_SOURCE: merges[0].parents[0] };
    const merged = parseMerges(await this.git([...args, ...(keep ? ['-X', keep] : [])], env, input));
    if (merged.length !== merges.length) throw new Error('unexpected merge-tree output');
    return merged;
  }

  private async diffAll(pairs: string[][]): Promise<FileDiff[][]> {
    if (pairs.length === 0) return [];
    const input = pairs.map((pair) => `${pair.join(' ')}\n`).join('');
    const diffs = parseDiffs(await this.git(['diff-tree', '--stdin', '-r', '-z', '--no-renames'], {}, input));
    if (diffs.length !== pairs.length) throw new Error('unexpected diff-tree output');
    for (const files of diffs) this.noteLinks(files);
    return diffs;
  }

  private async repeat(merge: RawCommit): Promise<Repeated> {
    const [ours, theirs] = merge.parents;
    const plain = await this.merge([ours, theirs]);
    const [differs, fromOurs, fromTheirs] = await Promise.all(
      [plain.tree, ours, theirs].map((tree) => this.diff(tree, merge.sha)),
    );
    return { plain, differs, ours: pathsIn(fromOurs), theirs: pathsIn(fromTheirs), settled: {} };
  }

  private async listFiles(tree: string): Promise<TreeFiles> {
    const byPath = new Map<string, string>();
    const pathsOf = new Map<string, string[]>();
    for (const record of (await this.git(['ls-tree', '-r', '-z', '--end-of-options', tree])).split('\0')) {
      const tab = record.indexOf('\t');
      if (tab < 0) continue;
      const [, type, id] = record.slice(0, tab).split(' ');
      const path = record.slice(tab + 1);
      if (type === 'commit') this.links.add(id);
      byPath.set(path, id);
      const paths = pathsOf.get(id);
      if (paths) paths.push(path);
      else pathsOf.set(id, [path]);
    }
    return { byPath, pathsOf };
  }

  private filesOfTip(tip: string): Promise<TreeFiles> {
    let files = this.tipFiles.get(tip);
    if (!files) this.tipFiles.set(tip, (files = this.listFiles(tip)));
    return files;
  }

  private async textOf(blob: string | undefined): Promise<string> {
    if (!blob || ABSENT_RE.test(blob)) return '';
    return this.links.has(blob) ? `Subproject commit ${blob}` : this.git(['cat-file', 'blob', blob]);
  }

  /** Whether other files of the tree hold the lines, because the content was moved or split up. */
  private async areElsewhere(lines: string[], path: string, tree: string): Promise<boolean> {
    const longestFirst = Array.from(new Set(lines)).sort((a, b) => b.length - a.length);
    const wanted = new Set(longestFirst.filter(toPattern).slice(0, MAX_LINES_TO_FIND));
    if (wanted.size === 0) return false;
    // A few lines can be anywhere by chance, so for a small change only a file of the same name counts.
    const isSmall = wanted.size < MIN_LINES_FOR_ANY_FILE;
    // Notes are only ever collected in other notes, and looking there alone is much faster.
    const where = isReleaseNote(path)
      ? ['change', 'history', 'news', 'release'].map((name) => `:(icase)*${name}*`)
      : [];
    const args = ['grep', '-F', '-I', '-z', '--no-color', '--full-name', '-f', '-', tree, '--', ...where];
    const output = await this.git(args, {}, `${Array.from(wanted, toPattern).join('\n')}\n`).catch((error: unknown) => {
      // Nothing found, or far too much to be a sign of anything. A search that failed must not hide the loss either.
      if (error instanceof GitError && (!error.cause || error.cause === 'too_large')) return '';
      throw error;
    });
    const inAnyFile = new Set<string>();
    const inSameName = new Map<string, Set<string>>();
    for (const [, name, line] of output.matchAll(/([^\0]+)\0([^\n]*)\n/g)) {
      const other = name.slice(tree.length + 1);
      if (other === path || !wanted.has(line.trim())) continue;
      inAnyFile.add(line.trim());
      if (posix.basename(other) !== posix.basename(path)) continue;
      inSameName.set(other, (inSameName.get(other) ?? new Set()).add(line.trim()));
    }
    if (!isSmall && inAnyFile.size >= wanted.size * MOVED_SHARE) return true;
    const enough = isSmall ? wanted.size : wanted.size * MOVED_AND_EDITED_SHARE;
    return [...inSameName.values()].some((found) => found.size >= enough);
  }

  /** Files that ended up exactly as `kept` had them although the merge should have brought changes of the other side. */
  private async droppedFrom(
    repeated: Repeated,
    keep: Keep,
    { sha: actual, parents }: RawCommit,
    tips: string[],
  ): Promise<LostFile[]> {
    if (!mayHaveLost(repeated, keep)) return [];
    const kept = parents[keep === 'ours' ? 0 : 1];
    let { plain: expected, differs } = repeated;
    if (expected.conflicts.size > 0) {
      const settled = repeated.settled[keep];
      expected = settled?.merged ?? (await this.merge(parents, keep));
      differs = settled?.differs ?? (await this.diff(expected.tree, actual));
    }
    const suspects = differs.filter(
      (file) =>
        file.before !== file.after &&
        !repeated[keep].has(file.path) &&
        !expected.conflicts.has(file.path) &&
        !GENERATED_RE.test(file.path),
    );
    const lost: LostFile[] = [];
    const side = { expected: expected.tree, kept, actual, tips };
    const open = suspects.length > 0 ? await this.withoutCopies(suspects, side) : [];
    for (const file of open.slice(0, MAX_FILES_PER_MERGE)) {
      const lines = await this.stillMissing(file, side).catch((error: unknown) => {
        // A file too large to compare must not hide what happened to the others.
        if (error instanceof GitError && error.cause === 'too_large') return null;
        throw error;
      });
      if (lines !== null) lost.push({ path: file.path, lines });
    }
    return lost;
  }

  /** Leaves out the files that the merge has unchanged under another name, where git would not have put them. */
  private async withoutCopies(files: FileDiff[], side: Side): Promise<FileDiff[]> {
    const [actual, expected] = await Promise.all([this.listFiles(side.actual), this.listFiles(side.expected)]);
    return files.filter(
      ({ before }) => !actual.pathsOf.get(before)?.some((path) => expected.byPath.get(path) !== before),
    );
  }

  /**
   * Null when the change came back later, or when the file is gone and nobody can miss it. With `onlyAdded`, removals do
   * not count: in a conflict taken from one side, they are often lines that only the other side had.
   */
  private async stillMissing(file: FileDiff, side: Side, onlyAdded = false): Promise<number | null> {
    const { expected, kept, actual, tips } = side;
    let patch: string | undefined;
    let fewest: number | null = null;
    for (const tip of tips) {
      const { byPath, pathsOf } = await this.filesOfTip(tip);
      const blob = byPath.get(file.path);
      // Also when the file was moved.
      if (blob === file.before || pathsOf.has(file.before)) return null;
      if (!blob && !ABSENT_RE.test(file.after)) return null;
      patch ??= await this.git([
        '--literal-pathspecs',
        'diff-tree',
        '-p',
        '-U0',
        '--no-renames',
        '--no-ext-diff',
        '--no-textconv',
        '--no-color',
        kept,
        expected,
        '--',
        file.path,
      ]);
      const isText = findMissingLines(patch, '') !== null;
      // An empty file has nothing to lose.
      if (!isText && !/^Binary files /m.test(patch)) return null;
      const found = isText ? findMissingLines(patch, await this.textOf(blob), await this.textOf(file.after)) : null;
      const missing = found && found.added.length + (onlyAdded ? 0 : found.back);
      if (missing === 0) return null;
      if (found && found.added.length > 0) {
        for (const tree of new Set([actual, tip])) {
          if (await this.areElsewhere(found.added, file.path, tree)) return null;
        }
      }
      // Not text: it counts as lost for as long as nobody touched the file again.
      if (missing === null && blob && blob !== file.after) return null;
      fewest = Math.min(fewest ?? Infinity, missing ?? 0);
    }
    return fewest;
  }

  /** Whether a merge that kept only its first parent still left nothing of the other side out. */
  async isHarmless(merge: RawCommit, tips: string[]): Promise<boolean> {
    const [ours, theirs] = merge.parents;
    const plain = await this.merge([ours, theirs]);
    if (plain.conflicts.size === 0 && plain.tree === merge.tree) return true;
    const { tree } = plain.conflicts.size > 0 ? await this.merge([ours, theirs], 'theirs') : plain;
    const differs = (await this.diff(tree, merge.sha)).filter((file) => !GENERATED_RE.test(file.path));
    if (differs.length > MAX_FILES_PER_MERGE) return false;
    for (const file of differs) {
      const side = { expected: tree, kept: ours, actual: merge.sha, tips };
      const lines = await this.stillMissing(file, side, plain.conflicts.has(file.path));
      if (lines !== null) return false;
    }
    return true;
  }

  async lostChanges(
    merge: RawCommit,
    tips: string[],
    known?: Repeated,
  ): Promise<{ merged: LostFile[]; target: LostFile[] }> {
    const repeated = known ?? (await this.repeat(merge));
    if (repeated.plain.conflicts.size === 0 && repeated.plain.tree === merge.tree) return { merged: [], target: [] };
    return {
      merged: await this.droppedFrom(repeated, 'ours', merge, tips),
      target: await this.droppedFrom(repeated, 'theirs', merge, tips),
    };
  }
}

/** For each merge, the ends of the lines of work it is part of. A merge that is on none of them is its own end. */
function tipsByMerge(
  snapshot: RepoSnapshot,
  merges: RawCommit[],
  bySha: Map<string, RawCommit>,
): Map<string, string[]> {
  const names = new Set([snapshot.defaultBranch, 'develop', 'origin/develop', snapshot.branch]);
  const tips = new Set(snapshot.refs.filter((ref) => ref.kind !== 'tag' && names.has(ref.name)).map((ref) => ref.sha));
  if (snapshot.defaultSha) tips.add(snapshot.defaultSha);
  const result = new Map(merges.map((merge) => [merge.sha, [] as string[]]));
  for (const tip of tips) {
    const seen = new Set<string>();
    const queue = [tip];
    while (queue.length > 0) {
      const sha = queue.pop()!;
      if (seen.has(sha)) continue;
      seen.add(sha);
      result.get(sha)?.push(tip);
      queue.push(...(bySha.get(sha)?.parents ?? []));
    }
  }
  for (const [sha, found] of result) if (found.length === 0) found.push(sha);
  return result;
}

const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`;

/**
 * Repeats the merges of the history and reports those that threw away changes git would have kept. This happens when
 * someone settles a conflict by taking a whole file from one side. Nothing is written to the repository.
 */
export async function findLostChanges(
  snapshot: RepoSnapshot,
  git: GitRunOptions = {},
  budgetMs = TIME_BUDGET_MS,
): Promise<ScanResult> {
  const rule = 'merge-lost-changes';
  if (snapshot.shallow) return { findings: [], skipped: [{ rule, why: 'shallow_clone' }] };
  const bySha = new Map(snapshot.commits.map((commit) => [commit.sha, commit]));
  const all = snapshot.commits.filter(
    // A merge that kept nothing at all of the other side is reported as noop-merge.
    (commit) =>
      commit.parents.length === 2 &&
      SHA_RE.test(commit.sha) &&
      commit.parents.every((parent) => SHA_RE.test(parent)) &&
      commit.tree !== undefined &&
      commit.tree !== bySha.get(commit.parents[0])?.tree,
  );
  const merges = all.slice(0, MAX_MERGES);
  if (merges.length === 0) return { findings: [], skipped: [] };
  const skipped: SkippedRule[] = [];
  if (all.length > merges.length) skipped.push({ rule: `${rule}:overflow`, why: `capped_at_${MAX_MERGES}` });

  const tips = tipsByMerge(snapshot, merges, bySha);
  const findings: Finding[] = [];
  let failed = 0;
  let unchecked = 0;
  const deadline = Date.now() + budgetMs;
  try {
    await withIsolatedRepo(snapshot.repoRoot, merges[0].sha.length === 64, git, async (dir, options) => {
      const replay = new MergeReplay(dir, options);
      const inspect = async (merge: RawCommit, repeated?: Repeated) => {
        if (Date.now() >= deadline) {
          unchecked += 1;
          return;
        }
        const lost = await replay.lostChanges(merge, tips.get(merge.sha)!, repeated).catch((error: unknown) => {
          const unrelated = error instanceof GitError && error.stderr.includes('unrelated histories');
          if (!unrelated) failed += 1;
          return null;
        });
        if (!lost) return;
        const files = [...lost.merged, ...lost.target];
        if (files.length === 0) return;
        const lines = files.reduce((sum, file) => sum + file.lines, 0);
        // Release notes last, because only the first files are shown.
        const paths = Array.from(new Set(files.map((file) => file.path))).sort(
          (a, b) => Number(isReleaseNote(a)) - Number(isReleaseNote(b)),
        );
        const onlyNotes = isReleaseNote(paths[0]);
        const upMerge = lost.target.every((file) => isReleaseNote(file.path)) && isUpMerge(merge.subject);
        findings.push({
          id: stableFindingId(rule, [merge.sha]),
          rule,
          sev: onlyNotes || upMerge ? 'info' : 'warn',
          conf: onlyNotes || upMerge ? 'heuristic' : 'likely',
          summary: `Merge lost ${lines > 0 ? `${count(lines, 'changed line')} in ` : 'the changes to '}${count(paths.length, 'file')}`,
          evidence: [
            { fact: 'merge', sha: merge.sha.slice(0, 8) },
            ...(lost.merged.length > 0 ? [{ fact: 'files_lost_from_merged_branch', count: lost.merged.length }] : []),
            ...(lost.target.length > 0 ? [{ fact: 'files_lost_from_target_branch', count: lost.target.length }] : []),
          ],
          untrusted: {
            commit: merge.sha.slice(0, 8),
            subject: sanitizeUntrusted(merge.subject),
            files: paths.slice(0, 8).map((path) => sanitizePath(path)),
          },
          benign: [
            'one side was discarded on purpose',
            'the change was written again in another way',
            ...(onlyNotes ? ['a release collected these notes and deleted them'] : []),
            ...(upMerge ? ['the newer version does not need the changes of the older one'] : []),
          ],
          fix: {
            risk: 'none',
            needs_human: true,
            hint: 'compare these files with both parents of the merge; a whole file was taken from one side',
          },
        });
      };
      let places: Promise<string[]> | undefined;
      const batches: RawCommit[][] = [];
      for (let i = 0; i < merges.length; i += MERGES_PER_BATCH) batches.push(merges.slice(i, i + MERGES_PER_BATCH));
      await eachInParallel(batches, async (batch) => {
        if (Date.now() >= deadline) {
          unchecked += batch.length;
          return;
        }
        // One merge that git refuses stops the whole batch; its merges are then repeated one by one.
        const repeated = await (places ??= replay.attributeFiles(merges))
          .then((found) => replay.repeatAll(batch, found, (sha) => bySha.get(sha)?.tree))
          .catch((error: unknown) => {
            if (error instanceof GitError && error.cause === 'cancelled') throw error;
            return new Map<string, Repeated>();
          });
        for (const merge of batch) await inspect(merge, repeated.get(merge.sha));
      });
    });
  } catch (error) {
    return { findings: [], skipped: [{ rule, why: (error instanceof GitError && error.cause) || 'isolation_failed' }] };
  }
  if (unchecked > 0) skipped.push({ rule, why: `out_of_time_${unchecked}_not_checked` });
  if (failed > 0) skipped.push({ rule, why: `could_not_repeat_${failed}` });
  return { findings, skipped };
}

const MAX_EMPTIED_MERGES = 200;
const EMPTIED_BUDGET_MS = 5_000;
/** The answer never changes for the same commits, and the panel asks again after every refresh. */
const knownMerges = new Map<string, boolean>();
const MAX_KNOWN_MERGES = 5_000;

/**
 * The rules that need only the snapshot, with two questions answered by git: which branches arrived without a merge, and
 * whether a merge that kept nothing of the other side left anything out. A merge for which that cannot be told keeps its warning.
 */
export async function analyzeRepository(
  repository: RepoSnapshot,
  git: GitRunOptions = {},
): Promise<ReturnType<typeof analyzeSnapshot>> {
  const snapshot = await withIntegration(repository, git);
  const merges = findEmptiedMerges(snapshot)
    .filter((merge) => [merge.sha, ...merge.parents].every((sha) => SHA_RE.test(sha)))
    .slice(0, MAX_EMPTIED_MERGES);
  if (snapshot.shallow || merges.length === 0) return analyzeSnapshot(snapshot);
  const tips = tipsByMerge(snapshot, merges, new Map(snapshot.commits.map((commit) => [commit.sha, commit])));
  const harmlessMerges = new Set<string>();
  const lossyMerges = new Set<string>();
  const keyOf = (merge: RawCommit) => [snapshot.repoRoot, merge.sha, ...tips.get(merge.sha)!].join('\n');
  const open = merges.filter((merge) => {
    const known = knownMerges.get(keyOf(merge));
    if (known !== undefined) (known ? harmlessMerges : lossyMerges).add(merge.sha);
    return known === undefined;
  });
  if (open.length === 0) return analyzeSnapshot({ ...snapshot, harmlessMerges, lossyMerges });
  if (knownMerges.size > MAX_KNOWN_MERGES) knownMerges.clear();
  const deadline = Date.now() + EMPTIED_BUDGET_MS;
  await withIsolatedRepo(snapshot.repoRoot, merges[0].sha.length === 64, git, async (dir, options) => {
    const replay = new MergeReplay(dir, options);
    await eachInParallel(open, async (merge) => {
      if (Date.now() >= deadline) return;
      const harmless = await replay.isHarmless(merge, tips.get(merge.sha)!).catch(() => null);
      if (harmless === null) return;
      knownMerges.set(keyOf(merge), harmless);
      (harmless ? harmlessMerges : lossyMerges).add(merge.sha);
    });
  }).catch(() => undefined);
  return analyzeSnapshot({ ...snapshot, harmlessMerges, lossyMerges });
}
