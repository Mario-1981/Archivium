import React from 'react';

interface ArchiviumLogoProps {
  size?: 'xs' | 'sm' | 'md' | 'lg';
  showWordmark?: boolean;
  subtitle?: string;
  className?: string;
}

const SIZE_CLASSES: Record<NonNullable<ArchiviumLogoProps['size']>, string> = {
  xs: 'w-6 h-6 rounded-md',
  sm: 'w-8 h-8 rounded-lg',
  md: 'w-10 h-10 rounded-xl',
  lg: 'w-14 h-14 rounded-2xl',
};

const WORDMARK_CLASSES: Record<NonNullable<ArchiviumLogoProps['size']>, string> = {
  xs: 'text-sm',
  sm: 'text-lg',
  md: 'text-xl',
  lg: 'text-2xl',
};

export function ArchiviumLogo({
  size = 'sm',
  showWordmark = true,
  subtitle,
  className = '',
}: ArchiviumLogoProps) {
  return (
    <span className={`inline-flex items-center gap-2.5 select-none ${className}`}>
      <img
        src="/src/assets/images/archivium_app_logo_1797530073573.jpg"
        alt="Archivium Logo"
        referrerPolicy="no-referrer"
        className={`${SIZE_CLASSES[size]} shrink-0 object-cover ring-1 ring-black/10 dark:ring-white/15 shadow-xs`}
      />
      {showWordmark && (
        <span className="flex flex-col leading-tight min-w-0">
          <span
            className={`font-display ${WORDMARK_CLASSES[size]} font-bold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap`}
          >
            Archivium
          </span>
          {subtitle && (
            <span className="text-[11px] font-normal text-slate-500 dark:text-slate-400 truncate">
              {subtitle}
            </span>
          )}
        </span>
      )}
    </span>
  );
}
