import { useCallback, useRef, useState } from 'preact/hooks';
import type { GitAction, WorkingState } from '../../src/types';
import type { ToastState } from '../components/Toast';
import { useHostMessages, type Host } from './useHost';

/** The result message and the new working state arrive separately, in either order. */
const PAIRING_MS = 5000;

export function useToast(host: Host, working: WorkingState | null, hasData: boolean) {
  const [toast, setToast] = useState<ToastState | null>(null);
  const sequence = useRef(0);
  const beforeAction = useRef<{ undoId: number | null } | null>(null);
  const undoOffer = useRef<{ label: string; at: number } | null>(null);

  const show = useCallback((message: string, level: ToastState['level'] = 'info', action?: ToastState['action']) => {
    sequence.current += 1;
    setToast({ id: sequence.current, message, level, action });
  }, []);
  const close = useCallback(() => setToast(null), []);

  const act = useCallback(
    (action: GitAction) => {
      beforeAction.current = action.kind === 'undo' ? null : { undoId: working?.undoId ?? null };
      undoOffer.current = null;
      host.post({ type: 'action', action });
    },
    [host, working],
  );

  const undoAction = (label: string) => ({ label: 'Undo', title: label, run: () => act({ kind: 'undo' }) });

  useHostMessages((message) => {
    switch (message.type) {
      case 'working': {
        const label = message.state.undoLabel;
        if (!beforeAction.current || !label || message.state.undoId === beforeAction.current.undoId) break;
        beforeAction.current = null;
        undoOffer.current = { label, at: Date.now() };
        if (toast?.level === 'info' && !toast.action) setToast({ ...toast, action: undoAction(label) });
        break;
      }
      case 'toast': {
        const offer = undoOffer.current;
        undoOffer.current = null;
        const undo = offer && Date.now() - offer.at < PAIRING_MS ? undoAction(offer.label) : undefined;
        const log = { label: 'Show log', run: () => host.post({ type: 'showLog' }) };
        show(message.message, message.level, message.level === 'error' ? log : undo);
        break;
      }
      case 'exportSaved':
        show(message.message);
        break;
      case 'exportError':
        show(message.message, 'error');
        break;
      case 'error':
        // Without data the whole page shows this error.
        if (hasData) {
          show(message.message, 'error', { label: 'Show log', run: () => host.post({ type: 'showLog' }) });
        }
        break;
    }
  });

  return { toast, show, close, act };
}
