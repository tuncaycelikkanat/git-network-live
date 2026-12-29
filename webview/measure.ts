import { estimateTextWidth } from '../src/graphLayout';

/** Text widths in one font, remembered because the same names are measured on every zoom step. */
function textMeasure(fontVariable: string | null): (text: string) => number {
  const widths = new Map<string, number>();
  let context: CanvasRenderingContext2D | null | undefined;
  return (text) => {
    if (context === undefined) {
      context =
        typeof CanvasRenderingContext2D === 'undefined' ? null : document.createElement('canvas').getContext('2d');
      const body = getComputedStyle(document.body);
      const family = (fontVariable && body.getPropertyValue(fontVariable)) || body.fontFamily;
      if (context) context.font = `11px ${family}`;
    }
    if (!context) return estimateTextWidth(text);
    let width = widths.get(text);
    if (width === undefined) {
      width = context.measureText(text).width;
      if (widths.size > 20_000) widths.clear();
      widths.set(text, width);
    }
    return width;
  };
}

export const measureText = textMeasure(null);
export const measureMono = textMeasure('--font-mono');
