import { h } from 'preact';
import type { Mark } from '../graphStyles';

/** One shape of a graph style, as an SVG element. */
export const MarkView = ({ mark }: { mark: Mark }) => h(mark.tag, mark.attrs, mark.text);
