import type { ComponentChildren } from 'preact';

const ROW_WIDTHS = [62, 48, 71, 39, 55, 66, 44, 58];

export function SkeletonRows({ rows = 24, label }: { rows?: number; label: string }) {
  return (
    <div className="skeleton" role="status" aria-label={label}>
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="skeleton-row" aria-hidden="true">
          <span className="skeleton-dot" />
          <span className="skeleton-bar" style={{ width: `${ROW_WIDTHS[index % ROW_WIDTHS.length]}%` }} />
        </div>
      ))}
    </div>
  );
}

export function Message({ title, detail, children }: { title: string; detail?: string; children?: ComponentChildren }) {
  return (
    <div className="message" role="status">
      <h2>{title}</h2>
      {detail && <p>{detail}</p>}
      {children && <div className="message-actions">{children}</div>}
    </div>
  );
}
