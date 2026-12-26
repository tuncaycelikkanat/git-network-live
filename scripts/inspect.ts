import {
  getCommitFiles,
  getCompareFiles,
  getRefInfos,
  getRepoInfo,
  loadCommits,
  countCommits,
  selectRefs,
} from '../src/gitService';
import { AuthorRegistry } from '../src/authorNormalizer';
import { buildGraphLayout, type LayoutCommit } from '../src/graphLayout';

const repoPath = process.argv[2] ?? '/home/tuncay/Projects/internship-mobilapp';

async function main(): Promise<void> {
  const info = await getRepoInfo(repoPath);
  const total = await countCommits(repoPath);
  const raw = await loadCommits(repoPath, 250, 0);
  const refInfos = await getRefInfos(repoPath);
  const registry = new AuthorRegistry();

  const commits: LayoutCommit[] = raw.map((commit) => {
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

  const layout = buildGraphLayout(commits);
  const head = commits[0];

  const files = await getCommitFiles(repoPath, head.sha);
  const compare = await getCompareFiles(repoPath, head.sha, commits[Math.min(1, commits.length - 1)].sha);

  console.log(
    JSON.stringify(
      {
        repo: info.repoRoot,
        branch: info.branch,
        head: info.headSha?.slice(0, 12),
        totalCommits: total,
        loaded: raw.length,
        hasMore: raw.length < total,
        authors: layout.lanes.map((lane) => ({
          name: lane.name,
          commits: lane.commitCount,
          color: lane.color,
        })),
        layout: {
          width: Math.round(layout.width),
          height: Math.round(layout.height),
          lanes: layout.lanes.length,
          edges: layout.edges.length,
          compressedGaps: layout.compressedGapCount,
        },
        headCommit: {
          sha: head.sha.slice(0, 12),
          author: head.authorName,
          subject: head.subject,
          refs: head.refs,
          parents: head.parents.length,
        },
        headFiles: files.length,
        compareFiles: compare.length,
        mergedAuthors: new Set(commits.map((commit) => commit.authorKey)).size,
      },
      null,
      2,
    ),
  );
}

void main();
