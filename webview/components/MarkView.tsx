import { h, type VNode } from 'preact';
import type { Mark } from '../graphStyles';

/** One shape of a graph style, as an SVG element. */
export const MarkView = ({ mark }: { mark: Mark }): VNode =>
  h(mark.tag, mark.attrs, mark.text ?? mark.children?.map((child, index) => <MarkView key={index} mark={child} />));
