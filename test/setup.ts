import { afterEach } from 'vitest';
import { cleanup } from '@testing-library/preact';

afterEach(() => {
  cleanup();
});

if (typeof window !== 'undefined') {
  class ResizeObserverMock {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }

  (globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver ??= ResizeObserverMock;
  window.URL.createObjectURL ??= () => 'blob:mock';
  window.URL.revokeObjectURL ??= () => {};
}
