export function initials(name: string): string {
  const parts = (name ?? '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0].charAt(0) + parts[parts.length - 1].charAt(0)).toUpperCase();
}

export const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

export function shortSha(sha: string, length = 8): string {
  return sha ? sha.slice(0, length) : '';
}

export function formatDate(timestamp: number): string {
  try {
    return new Intl.DateTimeFormat(undefined, {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(new Date(timestamp));
  } catch {
    return new Date(timestamp).toLocaleString();
  }
}

export function relativeDate(timestamp: number): string {
  const diff = Date.now() - timestamp;
  const future = diff < 0;
  const abs = Math.abs(diff);
  const seconds = Math.floor(abs / 1000);
  if (seconds < 60) return 'just now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return future ? `in ${minutes}m` : `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return future ? `in ${hours}h` : `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return future ? `in ${days}d` : `${days}d ago`;
  const months = Math.floor(days / 30);
  if (months < 12) return future ? `in ${months}mo` : `${months}mo ago`;
  const years = Math.floor(days / 365);
  return future ? `in ${years}y` : `${years}y ago`;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function clampViewportToBounds(
  viewport: { x: number; y: number; k: number },
  layoutSize: { width: number; height: number },
  viewSize: { width: number; height: number },
  pad = 48,
): { x: number; y: number; k: number } {
  const k = clamp(viewport.k, 0.2, 4);
  const graphW = Math.max(1, layoutSize.width) * k;
  const graphH = Math.max(1, layoutSize.height) * k;

  const x =
    graphW + pad * 2 <= viewSize.width
      ? (viewSize.width - graphW) / 2
      : clamp(viewport.x, viewSize.width - graphW - pad, pad);

  const y =
    graphH + pad * 2 <= viewSize.height
      ? (viewSize.height - graphH) / 2
      : clamp(viewport.y, viewSize.height - graphH - pad, pad);

  return { x, y, k };
}

export async function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result ?? '');
      resolve(result.includes(',') ? result.slice(result.indexOf(',') + 1) : result);
    };
    reader.onerror = () => reject(reader.error ?? new Error('Could not read export data'));
    reader.readAsDataURL(blob);
  });
}

export function statusLabel(status: string): string {
  switch (status) {
    case 'A':
      return 'Added';
    case 'M':
      return 'Modified';
    case 'D':
      return 'Deleted';
    case 'R':
      return 'Renamed';
    case 'C':
      return 'Copied';
    default:
      return status;
  }
}
