import { useCallback } from 'preact/hooks';
import type { GraphLayout } from '../../src/graphLayout';
import { buildSvg, exportPng, type ExportOptions } from '../export';
import { blobToBase64 } from '../utils';
import type { Host } from './useHost';

interface Options {
  getLayout: () => GraphLayout;
  options: ExportOptions;
  onError: (message: string) => void;
}

export function useExport(host: Host, { getLayout, options, onError }: Options) {
  return useCallback(
    async (format: 'svg' | 'png') => {
      const filename = `git-network-${new Date().toISOString().slice(0, 10)}.${format}`;
      try {
        if (format === 'svg') {
          const svg = buildSvg(getLayout(), options);
          const data = await blobToBase64(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }));
          host.post({ type: 'exportSvg', filename, svg: data });
        } else {
          const blob = await exportPng(getLayout(), 2, options.dark, options);
          host.post({ type: 'exportPng', filename, png: await blobToBase64(blob) });
        }
      } catch (error) {
        onError(`${format.toUpperCase()} export failed: ${(error as Error).message}`);
      }
    },
    [host, getLayout, options, onError],
  );
}
