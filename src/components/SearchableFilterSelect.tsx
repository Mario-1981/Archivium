import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Search, X } from 'lucide-react';

export interface SearchableFilterOption {
  value: string;
  label: string;
  sublabel?: string;
  color?: string;
  count?: number;
}

interface SearchableFilterSelectProps {
  ariaLabel: string;
  placeholder: string;
  searchPlaceholder?: string;
  value: string;
  options: SearchableFilterOption[];
  onChange: (value: string) => void;
}

export function SearchableFilterSelect({
  ariaLabel,
  placeholder,
  searchPlaceholder = 'Suchen…',
  value,
  options,
  onChange,
}: SearchableFilterSelectProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [highlightIndex, setHighlightIndex] = useState(0);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const selectedOption = useMemo(
    () => options.find((opt) => opt.value === value) ?? null,
    [options, value]
  );

  const filteredOptions = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return options;
    return options.filter(
      (opt) =>
        opt.label.toLowerCase().includes(q) ||
        (opt.sublabel && opt.sublabel.toLowerCase().includes(q))
    );
  }, [options, query]);

  // Combined navigable list: "Alle..." at top when search is empty, then filtered options
  const navigableItems = useMemo(() => {
    const list: Array<{ value: string; label: string; sublabel?: string; color?: string; count?: number; isAll?: boolean }> = [];
    if (!query.trim()) {
      list.push({ value: '', label: placeholder, isAll: true });
    }
    for (const opt of filteredOptions) {
      list.push(opt);
    }
    return list;
  }, [filteredOptions, placeholder, query]);

  useEffect(() => {
    if (!open) return;
    setHighlightIndex(0);
    const id = window.setTimeout(() => {
      searchInputRef.current?.focus();
    }, 0);
    return () => window.clearTimeout(id);
  }, [open]);

  useEffect(() => {
    setHighlightIndex(0);
  }, [query]);

  useEffect(() => {
    if (!open) return;
    function handlePointerDown(event: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
        setQuery('');
      }
    }
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setOpen(false);
        setQuery('');
      }
    }
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  function selectValue(nextVal: string) {
    onChange(nextVal);
    setOpen(false);
    setQuery('');
  }

  function handleSearchKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (navigableItems.length > 0) {
        setHighlightIndex((idx) => (idx + 1) % navigableItems.length);
      }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (navigableItems.length > 0) {
        setHighlightIndex((idx) => (idx - 1 + navigableItems.length) % navigableItems.length);
      }
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const target = navigableItems[highlightIndex];
      if (target) {
        selectValue(target.value);
      }
    }
  }

  const isActive = Boolean(selectedOption);

  return (
    <div ref={containerRef} className="relative">
      <div
        className={`inline-flex items-center min-h-[38px] rounded-lg border text-xs transition-colors ${
          isActive
            ? 'border-teal-600/60 dark:border-teal-500/60 bg-teal-50/70 dark:bg-teal-950/40 text-teal-900 dark:text-teal-200'
            : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 hover:border-slate-300 dark:hover:border-slate-700'
        }`}
      >
        <button
          type="button"
          aria-label={ariaLabel}
          aria-haspopup="listbox"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
          className="flex items-center gap-1.5 pl-2.5 pr-2 py-1.5 cursor-pointer whitespace-nowrap"
        >
          {selectedOption?.color && (
            <span
              className="w-2 h-2 rounded-xs shrink-0"
              style={{ backgroundColor: selectedOption.color }}
              aria-hidden="true"
            />
          )}
          <span className={`max-w-[150px] truncate ${isActive ? 'font-medium' : ''}`}>
            {selectedOption ? selectedOption.label : placeholder}
          </span>
          {!isActive && (
            <ChevronDown
              className={`w-3.5 h-3.5 text-slate-400 shrink-0 transition-transform ${
                open ? 'rotate-180' : ''
              }`}
            />
          )}
        </button>

        {isActive && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onChange('');
            }}
            aria-label={`${ariaLabel} zurücksetzen`}
            title="Filter entfernen"
            className="pr-2 pl-0.5 py-1.5 text-teal-700/70 hover:text-teal-900 dark:text-teal-300/70 dark:hover:text-teal-100 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {open && (
        <div
          role="listbox"
          aria-label={ariaLabel}
          className="absolute left-0 mt-1.5 z-40 w-64 max-w-[calc(100vw-2rem)] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl shadow-lg overflow-hidden"
        >
          <div className="p-2 border-b border-slate-200 dark:border-slate-800">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                ref={searchInputRef}
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={handleSearchKeyDown}
                placeholder={searchPlaceholder}
                className="w-full pl-8 pr-7 py-1.5 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-teal-600"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => setQuery('')}
                  aria-label="Suche leeren"
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>

          <div className="max-h-60 overflow-y-auto py-1">
            {navigableItems.length === 0 ? (
              <div className="px-3 py-4 text-center text-xs text-slate-500 dark:text-slate-400">
                Keine passenden Einträge gefunden.
              </div>
            ) : (
              navigableItems.map((item, idx) => {
                const selected = item.value === value;
                const highlighted = idx === highlightIndex;
                return (
                  <button
                    key={item.isAll ? '__all__' : item.value}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    onMouseEnter={() => setHighlightIndex(idx)}
                    onClick={() => selectValue(item.value)}
                    className={`w-full px-3 py-2 text-left text-xs flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                      highlighted
                        ? 'bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-slate-100'
                        : 'text-slate-700 dark:text-slate-300'
                    } ${item.isAll ? 'border-b border-slate-100 dark:border-slate-800/80 mb-0.5' : ''}`}
                  >
                    <span className="flex items-center gap-2 min-w-0 flex-1">
                      {item.color && (
                        <span
                          className="w-2.5 h-2.5 rounded-xs shrink-0 border border-slate-900/10"
                          style={{ backgroundColor: item.color }}
                          aria-hidden="true"
                        />
                      )}
                      <span className="min-w-0 truncate">
                        <span className={selected ? 'font-semibold text-teal-800 dark:text-teal-300' : ''}>
                          {item.label}
                        </span>
                        {item.sublabel && (
                          <span className="ml-1.5 text-[11px] text-slate-400 dark:text-slate-500">
                            {item.sublabel}
                          </span>
                        )}
                      </span>
                    </span>
                    <span className="flex items-center gap-1.5 shrink-0">
                      {typeof item.count === 'number' && (
                        <span className="font-mono text-[11px] tabular-nums text-slate-400 dark:text-slate-500">
                          {item.count}
                        </span>
                      )}
                      {selected && (
                        <Check className="w-3.5 h-3.5 text-teal-700 dark:text-teal-400" />
                      )}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}
