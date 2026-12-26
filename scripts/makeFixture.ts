import * as fs from 'fs';
import {
  getCommitFiles,
  getCompareFiles,
  getRefInfos,
  getRepoInfo,
  loadCommits,
  countCommits,
  selectRefs,
  type RawCommit,
} from '../src/gitService';
import { AuthorRegistry } from '../src/authorNormalizer';
import type { Commit, ExtensionSettings, FileChange, RepoData } from '../src/types';

const repoPath = process.argv[2] ?? '/home/tuncay/Projects/internship-mobilapp';
const outPath = process.argv[3] ?? '/home/tuncay/.hermes/cache/scratch/fixture.json';

async function main(): Promise<void> {
  const info = await getRepoInfo(repoPath);
  const total = await countCommits(repoPath);
  const pageRaw = await loadCommits(repoPath, 20, 0);
  const allRaw = await loadCommits(repoPath, 250, 0);
  const refInfos = await getRefInfos(repoPath);
  const registry = new AuthorRegistry();

  const toCommits = (raw: RawCommit[]): Commit[] =>
    raw.map((commit) => {
      const author = registry.resolve(commit.authorName, commit.authorEmail);
      const infos = refInfos.get(commit.sha) ?? [];
      const refs = selectRefs(infos, {
        showRemoteRefs: true,
        dedupeTrackingRefs: true,
      });
      const refKinds: Record<string, 'local' | 'remote' | 'tag'> = {};
      for (const ref of infos) {
        if (refs.includes(ref.name)) refKinds[ref.name] = ref.kind;
      }
      return {
        sha: commit.sha,
        parents: commit.parents,
        authorKey: author.key,
        authorName: author.name,
        authorEmail: author.email,
        authorColor: author.color,
        authorColorLight: author.colorLight,
        date: commit.date,
        subject: commit.subject,
        message: commit.message,
        refs,
        refKinds,
        isMerge: commit.parents.length > 1,
      };
    });

  const commits = toCommits(pageRaw);
  const allCommits = toCommits(allRaw);

  const data: RepoData = {
    repoName: info.repoRoot.split('/').pop() ?? 'repo',
    headSha: info.headSha,
    branch: info.branch,
    commits,
    totalCommits: total,
    loadedCommits: pageRaw.length,
    hasMore: pageRaw.length < total,
  };

  const config: ExtensionSettings = {
    initialCommits: 250,
    loadMoreStep: 250,
    autoFetchIntervalSeconds: 0,
    showRemoteRefs: true,
    dedupeTrackingRefs: true,
    autoOpen: false,
    theme: 'github-dark',
    authorColors: {},
    authorAliases: {},
  };

  const files: Record<string, FileChange[]> = {};
  for (const commit of commits.slice(0, 3)) {
    files[commit.sha] = await getCommitFiles(repoPath, commit.sha);
  }
  const root = allCommits.find((commit) => commit.parents.length === 0);
  if (root && !files[root.sha]) {
    files[root.sha] = await getCommitFiles(repoPath, root.sha);
  }
  const compare = commits.length > 1 ? await getCompareFiles(repoPath, commits[0].sha, commits[1].sha) : [];

  fs.writeFileSync(
    outPath,
    JSON.stringify({
      data,
      allCommits,
      config,
      viewState: {
        scrollTop: 0,
        scrollLeft: 0,
        zoom: 1,
        selectedSha: null,
        compareA: null,
        compareB: null,
      },
      files,
      compareFiles: { a: commits[0]?.sha ?? '', b: commits[1]?.sha ?? '', files: compare },
    }),
  );
  console.log(`fixture written: ${outPath} (${commits.length} commits)`);
}

void main();
