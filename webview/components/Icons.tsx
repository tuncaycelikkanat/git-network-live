interface IconProps {
  size?: number;
  className?: string;
}

function svgProps(size: number, className?: string) {
  return {
    width: size,
    height: size,
    viewBox: '0 0 16 16',
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': 1.5,
    'stroke-linecap': 'round' as const,
    'stroke-linejoin': 'round' as const,
    className,
    'aria-hidden': true,
  };
}

export function GitBranchIcon({ size = 14, className }: IconProps) {
  return (
    <svg {...svgProps(size, className)}>
      <circle cx="4.5" cy="3.5" r="1.5" />
      <circle cx="4.5" cy="12.5" r="1.5" />
      <circle cx="11.5" cy="5.5" r="1.5" />
      <path d="M4.5 5v6M11.5 7c0 2.5-2.5 3-7 3" />
    </svg>
  );
}

export function SearchIcon({ size = 14, className }: IconProps) {
  return (
    <svg {...svgProps(size, className)}>
      <circle cx="7" cy="7" r="4.5" />
      <path d="M10.5 10.5L13.5 13.5" />
    </svg>
  );
}

export function FilterIcon({ size = 14, className }: IconProps) {
  return (
    <svg {...svgProps(size, className)}>
      <path d="M2 3.5h12M4 8h8M6.5 12.5h3" />
    </svg>
  );
}

export function RefreshIcon({ size = 14, className }: IconProps) {
  return (
    <svg {...svgProps(size, className)}>
      <path d="M13 8a5 5 0 1 1-1.5-3.5L13 6" />
      <path d="M13 2.5V6H9.5" />
    </svg>
  );
}

export function ArrowRightEndIcon({ size = 14, className }: IconProps) {
  return (
    <svg {...svgProps(size, className)}>
      <path d="M2.5 8h8.5M8 4.5L11.5 8 8 11.5M13.5 3v10" />
    </svg>
  );
}

export function SlidersIcon({ size = 14, className }: IconProps) {
  return (
    <svg {...svgProps(size, className)}>
      <path d="M2.5 4h11M2.5 8h11M2.5 12h11" />
      <circle cx="5.5" cy="4" r="1.25" fill="var(--panel)" />
      <circle cx="10.5" cy="8" r="1.25" fill="var(--panel)" />
      <circle cx="7" cy="12" r="1.25" fill="var(--panel)" />
    </svg>
  );
}

export function MoreIcon({ size = 14, className }: IconProps) {
  return (
    <svg {...svgProps(size, className)} fill="currentColor" stroke="none">
      <circle cx="3.5" cy="8" r="1.25" />
      <circle cx="8" cy="8" r="1.25" />
      <circle cx="12.5" cy="8" r="1.25" />
    </svg>
  );
}

export function CloseIcon({ size = 14, className }: IconProps) {
  return (
    <svg {...svgProps(size, className)}>
      <path d="M4 4l8 8M12 4l-8 8" />
    </svg>
  );
}

export function CopyIcon({ size = 13, className }: IconProps) {
  return (
    <svg {...svgProps(size, className)}>
      <rect x="5.5" y="5.5" width="7.5" height="7.5" rx="1.5" />
      <path d="M3 10.5V4a1 1 0 0 1 1-1h6.5" />
    </svg>
  );
}

export function CheckIcon({ size = 13, className }: IconProps) {
  return (
    <svg {...svgProps(size, className)}>
      <path d="M3 8.5l3 3 7-7" />
    </svg>
  );
}

export function TagIcon({ size = 13, className }: IconProps) {
  return (
    <svg {...svgProps(size, className)}>
      <path d="M2.5 8.5V3.5a1 1 0 0 1 1-1h5l5 5-5 5-6-4z" />
      <circle cx="5.5" cy="5.5" r="0.75" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function SidebarIcon({ size = 14, className }: IconProps) {
  return (
    <svg {...svgProps(size, className)}>
      <rect x="2" y="2.5" width="12" height="11" rx="1.5" />
      <path d="M6 2.5v11" />
    </svg>
  );
}

export function ExpandIcon({ size = 14, className }: IconProps) {
  return (
    <svg {...svgProps(size, className)}>
      <path d="M9.5 2.5h4v4M6.5 13.5h-4v-4M13.5 2.5L9 7M2.5 13.5L7 9" />
    </svg>
  );
}

export function CollapseIcon({ size = 14, className }: IconProps) {
  return (
    <svg {...svgProps(size, className)}>
      <path d="M13.5 6.5h-4v-4M2.5 9.5h4v4M9.5 6.5L13.5 2.5M6.5 9.5L2.5 13.5" />
    </svg>
  );
}

export function MinusIcon({ size = 12, className }: IconProps) {
  return (
    <svg {...svgProps(size, className)}>
      <path d="M3 8h10" />
    </svg>
  );
}

export function PlusIcon({ size = 12, className }: IconProps) {
  return (
    <svg {...svgProps(size, className)}>
      <path d="M8 3v10M3 8h10" />
    </svg>
  );
}

export function DownloadIcon({ size = 13, className }: IconProps) {
  return (
    <svg {...svgProps(size, className)}>
      <path d="M8 2.5v7.5M5 7l3 3 3-3M2.5 12.5h11" />
    </svg>
  );
}

export function MapIcon({ size = 13, className }: IconProps) {
  return (
    <svg {...svgProps(size, className)}>
      <path d="M2 3.5l4 1.5 4-1.5 4 1.5v7.5l-4-1.5-4 1.5-4-1.5V3.5zM6 5v7.5M10 3.5V11" />
    </svg>
  );
}

export function AlertIcon({ size = 14, className }: IconProps) {
  return (
    <svg {...svgProps(size, className)}>
      <path d="M8 2.2L1.8 13h12.4L8 2.2z" />
      <path d="M8 6.5v3.2" />
      <circle cx="8" cy="11.4" r="0.5" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function PaletteIcon({ size = 14, className }: IconProps) {
  return (
    <svg {...svgProps(size, className)}>
      <path d="M8 2a6 6 0 1 0 0 12h1.2a1.3 1.3 0 0 0 1.2-1.8 1.2 1.2 0 0 1 1.1-1.7H13a1 1 0 0 0 1-1A6 6 0 0 0 8 2z" />
      <circle cx="5.2" cy="7.2" r="0.7" fill="currentColor" stroke="none" />
      <circle cx="7.4" cy="4.8" r="0.7" fill="currentColor" stroke="none" />
      <circle cx="10.4" cy="5.6" r="0.7" fill="currentColor" stroke="none" />
    </svg>
  );
}
