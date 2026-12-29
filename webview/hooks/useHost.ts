import { useLayoutEffect, useMemo, useRef } from 'preact/hooks';
import type { HostToWebview, WebviewToHost } from '../../src/types';

interface VsCodeApi {
  postMessage(message: WebviewToHost): void;
  getState(): unknown;
  setState(state: unknown): void;
}

declare function acquireVsCodeApi(): VsCodeApi;

export interface Host {
  post: (message: WebviewToHost) => void;
  getState: () => unknown;
  setState: (state: unknown) => void;
}

/** VS Code allows a single `acquireVsCodeApi` call per page, so only App may use this hook. */
export function useHost(): Host {
  return useMemo(() => {
    const api = acquireVsCodeApi();
    return {
      post: (message) => api.postMessage(message),
      getState: () => api.getState(),
      setState: (state) => api.setState(state),
    };
  }, []);
}

export function useHostMessages(handler: (message: HostToWebview) => void): void {
  const latest = useRef(handler);
  latest.current = handler;
  // A layout effect, because the host may post before the first paint.
  useLayoutEffect(() => {
    const listener = (event: MessageEvent) => {
      const message = event.data as HostToWebview;
      if (message && typeof message === 'object') latest.current(message);
    };
    window.addEventListener('message', listener);
    return () => window.removeEventListener('message', listener);
  }, []);
}
