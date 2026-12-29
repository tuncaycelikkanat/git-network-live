import { useEffect, useState } from 'preact/hooks';
import { CloseIcon } from './Icons';

export interface ToastAction {
  label: string;
  title?: string;
  run: () => void;
}

export interface ToastState {
  id: number;
  message: string;
  level: 'info' | 'warn' | 'error';
  action?: ToastAction;
}

const PLAIN_MS = 5000;
const ACTION_MS = 12000;

export function Toast({ toast, onClose }: { toast: ToastState; onClose: () => void }) {
  const [held, setHeld] = useState(false);
  const { id, action } = toast;

  useEffect(() => {
    if (held) return;
    const timer = setTimeout(onClose, action ? ACTION_MS : PLAIN_MS);
    return () => clearTimeout(timer);
  }, [id, action, held, onClose]);

  return (
    <div
      className={`toast ${toast.level}`}
      role={toast.level === 'error' ? 'alert' : 'status'}
      onMouseEnter={() => setHeld(true)}
      onMouseLeave={() => setHeld(false)}
      onFocusCapture={() => setHeld(true)}
      onBlurCapture={() => setHeld(false)}
    >
      <span className="toast-text">{toast.message}</span>
      {action && (
        <button
          type="button"
          className="btn tiny outline"
          title={action.title}
          onClick={() => {
            onClose();
            action.run();
          }}
        >
          {action.label}
        </button>
      )}
      <button type="button" className="icon-button" aria-label="Dismiss" onClick={onClose}>
        <CloseIcon size={12} />
      </button>
    </div>
  );
}
