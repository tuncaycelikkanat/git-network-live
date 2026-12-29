import { describe, expect, it } from 'vitest';
import { layoutList, type ListLayout, type ListLayoutCommit } from '../src/listLayout';

function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

/** A history with several live branches, octopus merges, extra roots and refs, newest first. */
function history(seed: number, count: number, branches = 8): { commits: ListLayoutCommit[]; headSha: string } {
  const next = random(seed);
  const pick = (max: number) => Math.floor(next() * max);
  const commits: ListLayoutCommit[] = [{ sha: 'c0', parents: [] }];
  let tips = ['c0'];
  for (let i = 1; i < count; i += 1) {
    const sha = `c${i}`;
    const branch = pick(branches);
    const roll = next();
    let parents: string[];
    if (branch >= tips.length) {
      parents = roll < 0.05 ? [] : [tips[pick(tips.length)]];
      tips.push(sha);
    } else {
      parents = [tips[branch]];
      if (roll < 0.25 && tips.length > 1) {
        const merged = tips.filter((_, index) => index !== branch).slice(0, roll < 0.05 ? 3 : 1);
        parents.push(...merged);
        tips = tips.filter((tip) => !merged.includes(tip));
      }
      tips[tips.indexOf(parents[0])] = sha;
    }
    commits.push({ sha, parents });
  }
  const bySha = new Map(commits.map((commit) => [commit.sha, commit]));
  bySha.get(tips[0])!.refs = ['main'];
  return { commits: commits.reverse(), headSha: tips[tips.length - 1] };
}

function firstParents(commits: ListLayoutCommit[], from: string): string[] {
  const bySha = new Map(commits.map((commit) => [commit.sha, commit]));
  const chain: string[] = [];
  for (let at = bySha.get(from); at; at = bySha.get(at.parents[0])) chain.push(at.sha);
  return chain;
}

/** Everything drawn on the first `rows` rows. A line's end only counts once it is on one of them. */
function drawing(layout: ListLayout, rows: number): unknown[] {
  return Array.from({ length: rows }, (_, row) => ({
    lane: layout.lanes[row],
    spans: layout
      .spansIn(row, row)
      .map((span) => `${span.lane}:${span.start}:${span.end < rows ? span.end : 'open'}`)
      .sort(),
  }));
}

function check(commits: ListLayoutCommit[], layout: ListLayout): void {
  commits.forEach((commit, row) => {
    const lane = layout.lanes[row];
    const spans = layout.spansIn(row, row);
    const passing = spans.filter((span) => span.start < row && span.end > row);
    // No line runs through this dot, and no lane holds two lines at once.
    expect(passing.some((span) => span.lane === lane)).toBe(false);
    expect(new Set(passing.map((span) => span.lane)).size).toBe(passing.length);
    if (layout.headLine && row < layout.headLine.end) {
      expect(lane).not.toBe(layout.headLine.lane);
      expect(spans.some((span) => span.lane === layout.headLine?.lane)).toBe(false);
    }

    // The lines leaving a commit reach exactly its parents.
    const leaving = spans.filter((span) => span.start === row);
    const reached = leaving.map((span) => (span.end === Infinity ? 'open' : commits[span.end].sha)).sort();
    const expected = [...new Set(commit.parents)].map((parent) => (layout.rowOf.has(parent) ? parent : 'open')).sort();
    expect(reached).toEqual(expected);
  });
}

describe('layoutList', () => {
  it('keeps lines off other dots and connects every parent in random histories', () => {
    for (let seed = 1; seed <= 60; seed += 1) {
      const { commits, headSha } = history(seed, 150, 3 + (seed % 12));
      check(commits, layoutList(commits, { headSha }));
      const page = commits.slice(0, 70);
      check(page, layoutList(page, { headSha }));
    }
  });

  it('keeps main in lane 0 and the current branch in one lane until it meets main', () => {
    for (let seed = 1; seed <= 60; seed += 1) {
      const { commits, headSha } = history(seed, 150);
      const layout = layoutList(commits, { headSha });
      const main = commits.find((commit) => commit.refs?.includes('main'))!.sha;
      const mainChain = firstParents(commits, main);
      const lanesOf = (shas: string[]) => new Set(shas.map((sha) => layout.lanes[layout.rowOf.get(sha)!]));
      expect(lanesOf(mainChain)).toEqual(new Set([0]));
      const own = firstParents(commits, headSha).filter((sha) => !mainChain.includes(sha));
      expect(lanesOf(own).size).toBeLessThanOrEqual(1);
    }
  });

  it('does not move anything already drawn when pages are added', () => {
    for (let seed = 1; seed <= 60; seed += 1) {
      const { commits, headSha } = history(seed, 200);
      let layout = layoutList(commits.slice(0, 40), { headSha });
      for (const size of [41, 90, 90, 150, 200]) {
        const rows = layout.lanes.length;
        const before = drawing(layout, rows);
        layout = layoutList(commits.slice(0, size), { headSha }, layout);
        expect(drawing(layout, rows)).toEqual(before);
      }
      check(commits, layout);
    }
  });

  it('does not move drawn lanes when main turns up on a later page', () => {
    const commits: ListLayoutCommit[] = [
      { sha: 'b2', parents: ['b1'], refs: ['topic'] },
      { sha: 'a1', parents: ['m1'] },
      { sha: 'b1', parents: ['m1'] },
      { sha: 'm1', parents: [], refs: ['main'] },
    ];
    const first = layoutList(commits.slice(0, 3), { headSha: 'b2' });
    const lanes = [...first.lanes];
    expect(layoutList(commits, { headSha: 'b2' }, first).lanes.slice(0, 3)).toEqual(lanes);
  });

  it('keeps branches forked from the same commit in their own lanes down to it', () => {
    const commits: ListLayoutCommit[] = [
      { sha: 'b', parents: ['m1'], refs: ['B'] },
      { sha: 'a', parents: ['m1'], refs: ['A'] },
      { sha: 'm2', parents: ['m1'], refs: ['main'] },
      { sha: 'm1', parents: ['m0'] },
      { sha: 'm0', parents: [] },
    ];
    const layout = layoutList(commits, { headSha: 'm2' });
    expect(layout.lanes).toEqual([1, 2, 0, 0, 0]);
    const arriving = layout.spansIn(3, 3).filter((span) => span.end === 3);
    expect(arriving.map((span) => [span.lane, span.start])).toEqual([
      [1, 0],
      [2, 1],
      [0, 2],
    ]);
  });

  it('starts over when HEAD or the history changes', () => {
    const { commits, headSha } = history(3, 60);
    const first = layoutList(commits, { headSha });
    expect(layoutList(commits, { headSha }, first)).toBe(first);
    const moved = layoutList(commits, { headSha: commits[10].sha }, first);
    expect(moved.lanes).toEqual(layoutList(commits, { headSha: commits[10].sha }).lanes);
    const rewritten = [{ sha: 'new', parents: [commits[0].sha] }, ...commits];
    check(rewritten, layoutList(rewritten, { headSha }, first));
  });

  it('draws an octopus merge, several roots and parents that are not loaded', () => {
    const commits: ListLayoutCommit[] = [
      { sha: 'o', parents: ['a', 'b', 'c', 'd'], refs: ['main'] },
      { sha: 'd', parents: [] },
      { sha: 'c', parents: ['missing'] },
      { sha: 'b', parents: ['a'] },
      { sha: 'a', parents: [] },
      { sha: 'z', parents: [] },
    ];
    const layout = layoutList(commits, { headSha: 'o' });
    check(commits, layout);
    expect(layout.laneCount).toBe(4);
    expect(layout.spansIn(5, 5).filter((span) => span.end === Infinity)).toHaveLength(1);
  });

  it('leaves out lines to missing parents in a filtered list', () => {
    const { commits, headSha } = history(5, 200);
    const some = commits.filter((_, index) => index % 9 === 0);
    const layout = layoutList(some, { headSha, connectedOnly: true });
    expect(some.some((_, row) => layout.spansIn(row, row).some((span) => span.end === Infinity))).toBe(false);
  });

  it('survives parents listed above their children and repeated parents', () => {
    const commits: ListLayoutCommit[] = [
      { sha: 'a', parents: [] },
      { sha: 'b', parents: ['a', 'a'] },
      { sha: 'c', parents: ['d', 'd'] },
      { sha: 'd', parents: [] },
    ];
    const layout = layoutList(commits, { headSha: null });
    expect(layout.spansIn(1, 1)).toHaveLength(0);
    expect(layout.spansIn(3, 3)).toHaveLength(1);
  });

  it('lays out 20,000 commits quickly', () => {
    const time = (count: number) => {
      const { commits, headSha } = history(11, count, 30);
      const started = performance.now();
      layoutList(commits, { headSha });
      return performance.now() - started;
    };
    time(5_000);
    const small = time(5_000);
    const large = time(20_000);
    console.info(`list layout: ${small.toFixed(1)} ms for 5,000 and ${large.toFixed(1)} ms for 20,000 commits`);
    // Far above the measured time, so a busy machine does not fail the run.
    expect(large).toBeLessThan(1_000);
  });
});
