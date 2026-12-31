import type { Commit } from '../../src/types';
import { initials } from '../utils';

/** The author as drawn on the graph: initials in a ring of their color. */
export function Avatar({ commit, dark, large = false }: { commit: Commit; dark: boolean; large?: boolean }) {
  return (
    <span
      className={large ? 'avatar is-large' : 'avatar'}
      style={{ '--author': dark ? commit.authorColor : commit.authorColorLight }}
      aria-hidden="true"
    >
      {initials(commit.authorName)}
    </span>
  );
}
