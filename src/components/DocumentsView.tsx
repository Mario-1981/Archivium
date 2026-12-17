import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Calendar,
  Check,
  CheckCheck,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Eye,
  FileUp,
  Inbox,
  Lock,
  Mail,
  MailOpen,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Tags,
  Trash2,
  X,
} from 'lucide-react';
import { formatBytes, formatDateDe } from '../lib/api';
import { SearchableFilterSelect, type SearchableFilterOption } from './SearchableFilterSelect';
import type {
  DocumentImportSource,
  DocumentRecord,
  TagItem,
  TaxonomyItem,
  TaxonomyKind,
} from '../types';

interface DocumentsViewProps {
  documents: DocumentRecord[];
  correspondents: TaxonomyItem[];
  documentTypes: TaxonomyItem[];
  tags: TagItem[];
  loading: boolean;
  canWrite: boolean;
  onSelectDocument: (id: number) => void;
  onToggleDocumentRead?: (id: number, read: boolean) => void;
  onMarkAllRead?: (documentIds?: number[]) => void;
  onDeleteDocument?: (id: number) => Promise<void>;
  onOpenUpload: () => void;
  onOpenTaxonomyManager?: (tab: TaxonomyKind) => void;
}

type DateFilterMode = 'all' | 'after' | 'before' | 'range' | 'on';
type SourceFilterMode = 'all' | DocumentImportSource;

function getDocumentImportSource(doc: DocumentRecord): DocumentImportSource {
  if (doc.import_source) return doc.import_source;
  const notes = doc.ocr_verification_notes || '';
  const raw = doc.ocr_raw_text || '';
  if (notes.startsWith('E-Mail als PDF gesichert') || raw.includes('--- E-Mail-Inhalt ---')) {
    return 'email_body';
  }
  if (notes.startsWith('Importiert aus E-Mail-Postfach')) {
    return 'email_attachment';
  }
  return 'manual';
}

const PAGE_SIZE_OPTIONS = [10, 25, 50, 100] as const;
const DEFAULT_PAGE_SIZE = 25;
const PAGE_SIZE_STORAGE_KEY = 'archivium.documents.pageSize';

function loadSavedPageSize(): number {
  try {
    const raw = window.localStorage.getItem(PAGE_SIZE_STORAGE_KEY);
    const parsed = raw ? Number(raw) : NaN;
    if ((PAGE_SIZE_OPTIONS as readonly number[]).includes(parsed)) {
      return parsed;
    }
  } catch {
    // ignore storage errors
  }
  return DEFAULT_PAGE_SIZE;
}

type PageToken = number | 'ellipsis-left' | 'ellipsis-right';

function buildPageTokens(currentPage: number, totalPages: number): PageToken[] {
  if (totalPages <= 7) {
    return Array.from({ length: totalPages }, (_, idx) => idx + 1);
  }
  const tokens: PageToken[] = [1];
  const windowStart = Math.max(2, currentPage - 1);
  const windowEnd = Math.min(totalPages - 1, currentPage + 1);

  if (windowStart > 2) {
    tokens.push('ellipsis-left');
  }
  for (let p = windowStart; p <= windowEnd; p++) {
    tokens.push(p);
  }
  if (windowEnd < totalPages - 1) {
    tokens.push('ellipsis-right');
  }
  tokens.push(totalPages);
  return tokens;
}

function extractIsoDate(value?: string | null): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  const match = trimmed.match(/^(\d{4}-\d{2}-\d{2})/);
  if (match) return match[1];
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return null;
  const y = parsed.getFullYear();
  const m = String(parsed.getMonth() + 1).padStart(2, '0');
  const d = String(parsed.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

const OCR_LABEL: Record<string, { text: string; cls: string }> = {
  ai_verified: { text: 'Geprüft', cls: 'text-emerald-700 dark:text-emerald-400' },
  extracted: { text: 'OCR erfasst', cls: 'text-emerald-700 dark:text-emerald-400' },
  pending: { text: 'In Verarbeitung', cls: 'text-slate-500 dark:text-slate-400' },
  needs_review: { text: 'Prüfung offen', cls: 'text-red-700 dark:text-red-400' },
  password_required: { text: 'Passwort nötig', cls: 'text-amber-700 dark:text-amber-400 font-medium' },
};

export function DocumentsView({
  documents,
  correspondents,
  documentTypes,
  tags,
  loading,
  canWrite,
  onSelectDocument,
  onToggleDocumentRead,
  onMarkAllRead,
  onDeleteDocument,
  onOpenUpload,
  onOpenTaxonomyManager,
}: DocumentsViewProps) {
  const [search, setSearch] = useState('');
  const [scopeFilter, setScopeFilter] = useState<'all' | 'own' | 'shared'>('all');
  const [readFilter, setReadFilter] = useState<'all' | 'unread' | 'read'>('all');
  const [sourceFilter, setSourceFilter] = useState<SourceFilterMode>('all');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [typeFilter, setTypeFilter] = useState<string>('');
  const [correspondentFilter, setCorrespondentFilter] = useState<string>('');
  const [tagFilter, setTagFilter] = useState<string>('');
  const [ownerFilter, setOwnerFilter] = useState<string>('');
  const [dateMode, setDateMode] = useState<DateFilterMode>('all');
  const [dateFrom, setDateFrom] = useState<string>('');
  const [dateTo, setDateTo] = useState<string>('');
  const [pageSize, setPageSize] = useState<number>(() => loadSavedPageSize());
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const listContainerRef = useRef<HTMLDivElement | null>(null);

  const hasNonOwnDocs = useMemo(
    () => documents.some((d) => d.access && !d.access.isOwner),
    [documents]
  );

  // Only show document types, correspondents, tags, and owners that belong to documents the user can actually access
  const typeOptions = useMemo<SearchableFilterOption[]>(() => {
    const counts = new Map<number, number>();
    const names = new Map<number, string>();
    const propMap = new Map(documentTypes.map((t) => [t.id, t]));
    for (const doc of documents) {
      if (doc.document_type_id) {
        counts.set(doc.document_type_id, (counts.get(doc.document_type_id) ?? 0) + 1);
        if (!names.has(doc.document_type_id)) {
          const existing = propMap.get(doc.document_type_id);
          names.set(
            doc.document_type_id,
            existing?.name ?? doc.document_type_name ?? `#${doc.document_type_id}`
          );
        }
      }
    }
    return Array.from(names.entries())
      .map(([id, name]) => ({
        value: String(id),
        label: name,
        count: counts.get(id) ?? 0,
      }))
      .sort((a, b) => a.label.localeCompare(b.label, 'de'));
  }, [documents, documentTypes]);

  const correspondentOptions = useMemo<SearchableFilterOption[]>(() => {
    const counts = new Map<number, number>();
    const names = new Map<number, string>();
    const propMap = new Map(correspondents.map((c) => [c.id, c]));
    for (const doc of documents) {
      if (doc.correspondent_id) {
        counts.set(doc.correspondent_id, (counts.get(doc.correspondent_id) ?? 0) + 1);
        if (!names.has(doc.correspondent_id)) {
          const existing = propMap.get(doc.correspondent_id);
          names.set(
            doc.correspondent_id,
            existing?.name ?? doc.correspondent_name ?? `#${doc.correspondent_id}`
          );
        }
      }
    }
    return Array.from(names.entries())
      .map(([id, name]) => ({
        value: String(id),
        label: name,
        count: counts.get(id) ?? 0,
      }))
      .sort((a, b) => a.label.localeCompare(b.label, 'de'));
  }, [documents, correspondents]);

  const tagOptions = useMemo<SearchableFilterOption[]>(() => {
    const counts = new Map<number, number>();
    const items = new Map<number, TagItem>();
    const propMap = new Map(tags.map((t) => [t.id, t]));
    for (const doc of documents) {
      for (const tag of doc.tags) {
        counts.set(tag.id, (counts.get(tag.id) ?? 0) + 1);
        if (!items.has(tag.id)) {
          items.set(tag.id, propMap.get(tag.id) ?? tag);
        }
      }
    }
    return Array.from(items.values())
      .map((tag) => ({
        value: String(tag.id),
        label: tag.name,
        color: tag.color || '#0f766e',
        count: counts.get(tag.id) ?? 0,
      }))
      .sort((a, b) => a.label.localeCompare(b.label, 'de'));
  }, [documents, tags]);

  const ownerOptions = useMemo<SearchableFilterOption[]>(() => {
    const byKey = new Map<string, { label: string; sublabel?: string; count: number }>();
    for (const doc of documents) {
      const key = doc.owner_id != null ? String(doc.owner_id) : '__none__';
      const existing = byKey.get(key);
      if (existing) {
        existing.count += 1;
      } else {
        byKey.set(key, {
          label: doc.owner_id != null ? doc.owner_name || `#${doc.owner_id}` : 'Ohne Eigentümer',
          sublabel: doc.owner_username ? `@${doc.owner_username}` : undefined,
          count: 1,
        });
      }
    }
    return Array.from(byKey.entries())
      .map(([value, meta]) => ({
        value,
        label: meta.label,
        sublabel: meta.sublabel,
        count: meta.count,
      }))
      .sort((a, b) => {
        if (a.value === '__none__') return 1;
        if (b.value === '__none__') return -1;
        return a.label.localeCompare(b.label, 'de');
      });
  }, [documents]);

  useEffect(() => {
    if (typeFilter && !typeOptions.some((t) => t.value === typeFilter)) {
      setTypeFilter('');
    }
  }, [typeFilter, typeOptions]);

  useEffect(() => {
    if (correspondentFilter && !correspondentOptions.some((c) => c.value === correspondentFilter)) {
      setCorrespondentFilter('');
    }
  }, [correspondentFilter, correspondentOptions]);

  useEffect(() => {
    if (tagFilter && !tagOptions.some((t) => t.value === tagFilter)) {
      setTagFilter('');
    }
  }, [tagFilter, tagOptions]);

  useEffect(() => {
    if (ownerFilter && !ownerOptions.some((o) => o.value === ownerFilter)) {
      setOwnerFilter('');
    }
  }, [ownerFilter, ownerOptions]);

  function handleDateModeChange(next: DateFilterMode) {
    if (next === 'all') {
      setDateMode('all');
      setDateFrom('');
      setDateTo('');
      return;
    }
    if (next === 'before' && !dateTo && dateFrom) {
      setDateTo(dateFrom);
    } else if ((next === 'after' || next === 'on') && !dateFrom && dateTo) {
      setDateFrom(dateTo);
    }
    setDateMode(next);
  }

  const isDateFilterActive =
    (dateMode === 'after' && Boolean(dateFrom)) ||
    (dateMode === 'before' && Boolean(dateTo)) ||
    (dateMode === 'on' && Boolean(dateFrom)) ||
    (dateMode === 'range' && Boolean(dateFrom || dateTo));

  const hasActiveFilters =
    Boolean(search.trim()) ||
    scopeFilter !== 'all' ||
    readFilter !== 'all' ||
    sourceFilter !== 'all' ||
    statusFilter !== 'all' ||
    Boolean(typeFilter) ||
    Boolean(correspondentFilter) ||
    Boolean(tagFilter) ||
    Boolean(ownerFilter) ||
    isDateFilterActive;

  function resetAllFilters() {
    setSearch('');
    setScopeFilter('all');
    setReadFilter('all');
    setSourceFilter('all');
    setStatusFilter('all');
    setTypeFilter('');
    setCorrespondentFilter('');
    setTagFilter('');
    setOwnerFilter('');
    setDateMode('all');
    setDateFrom('');
    setDateTo('');
  }

  async function handleQuickDelete(id: number) {
    if (!onDeleteDocument) return;
    setDeletingId(id);
    try {
      await onDeleteDocument(id);
      setConfirmDeleteId(null);
    } finally {
      setDeletingId(null);
    }
  }

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return documents.filter((doc) => {
      if (scopeFilter === 'own' && doc.access && !doc.access.isOwner) return false;
      if (scopeFilter === 'shared' && doc.access && doc.access.isOwner) return false;
      if (readFilter === 'unread' && doc.is_read) return false;
      if (readFilter === 'read' && !doc.is_read) return false;
      if (sourceFilter !== 'all' && getDocumentImportSource(doc) !== sourceFilter) return false;
      if (statusFilter === 'extracted') {
        if (doc.ocr_status !== 'extracted' && doc.ocr_status !== 'ai_verified') return false;
      } else if (statusFilter !== 'all' && doc.ocr_status !== statusFilter) {
        return false;
      }
      if (typeFilter && String(doc.document_type_id || '') !== typeFilter) return false;
      if (correspondentFilter && String(doc.correspondent_id || '') !== correspondentFilter)
        return false;
      if (tagFilter && !doc.tags.some((t) => String(t.id) === tagFilter)) return false;
      if (ownerFilter) {
        if (ownerFilter === '__none__') {
          if (doc.owner_id != null) return false;
        } else if (String(doc.owner_id ?? '') !== ownerFilter) {
          return false;
        }
      }
      if (isDateFilterActive) {
        const docIsoDate = extractIsoDate(doc.document_date) || extractIsoDate(doc.created_at);
        if (!docIsoDate) return false;
        if (dateMode === 'after' && dateFrom && !(docIsoDate > dateFrom)) return false;
        if (dateMode === 'before' && dateTo && !(docIsoDate < dateTo)) return false;
        if (dateMode === 'on' && dateFrom && docIsoDate !== dateFrom) return false;
        if (dateMode === 'range') {
          if (dateFrom && docIsoDate < dateFrom) return false;
          if (dateTo && docIsoDate > dateTo) return false;
        }
      }
      if (q) {
        const hay = `${doc.archive_serial_number} ${doc.title} ${doc.correspondent_name || ''} ${
          doc.document_type_name || ''
        } ${doc.owner_name || ''} ${doc.ai_summary} ${doc.ocr_verified_text} ${doc.ocr_raw_text}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [
    documents,
    search,
    scopeFilter,
    readFilter,
    sourceFilter,
    statusFilter,
    typeFilter,
    correspondentFilter,
    tagFilter,
    ownerFilter,
    isDateFilterActive,
    dateMode,
    dateFrom,
    dateTo,
  ]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const safePage = Math.min(currentPage, totalPages);

  useEffect(() => {
    setCurrentPage(1);
  }, [
    search,
    scopeFilter,
    readFilter,
    sourceFilter,
    statusFilter,
    typeFilter,
    correspondentFilter,
    tagFilter,
    ownerFilter,
    dateMode,
    dateFrom,
    dateTo,
    pageSize,
  ]);

  useEffect(() => {
    if (currentPage > totalPages) {
      setCurrentPage(totalPages);
    }
  }, [currentPage, totalPages]);

  function handlePageSizeChange(nextSize: number) {
    if (!(PAGE_SIZE_OPTIONS as readonly number[]).includes(nextSize)) return;
    setPageSize(nextSize);
    setCurrentPage(1);
    try {
      window.localStorage.setItem(PAGE_SIZE_STORAGE_KEY, String(nextSize));
    } catch {
      // ignore storage errors
    }
  }

  function goToPage(nextPage: number) {
    const clamped = Math.max(1, Math.min(totalPages, nextPage));
    if (clamped === safePage) return;
    setCurrentPage(clamped);
    const el = listContainerRef.current;
    if (el) {
      const rect = el.getBoundingClientRect();
      if (rect.top < 0) {
        el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    }
  }

  const paginated = useMemo(() => {
    const start = (safePage - 1) * pageSize;
    return filtered.slice(start, start + pageSize);
  }, [filtered, safePage, pageSize]);

  const pageTokens = useMemo(
    () => buildPageTokens(safePage, totalPages),
    [safePage, totalPages]
  );

  const rangeStart = filtered.length === 0 ? 0 : (safePage - 1) * pageSize + 1;
  const rangeEnd = Math.min(filtered.length, safePage * pageSize);

  const stats = useMemo(() => {
    const total = documents.length;
    const unread = documents.filter((d) => !d.is_read).length;
    const read = total - unread;
    const ocrReady = documents.filter(
      (d) => d.ocr_status === 'extracted' || d.ocr_status === 'ai_verified'
    ).length;
    const categorized = documents.filter((d) => d.ai_categorized === 1 || d.document_type_id).length;
    const embedded = documents.filter((d) => d.has_embedding).length;
    const locked = documents.filter((d) => d.ocr_status === 'password_required').length;
    let emailBody = 0;
    let emailAttachment = 0;
    let manual = 0;
    for (const d of documents) {
      const src = getDocumentImportSource(d);
      if (src === 'email_body') emailBody += 1;
      else if (src === 'email_attachment') emailAttachment += 1;
      else manual += 1;
    }
    return { total, unread, read, ocrReady, categorized, embedded, locked, emailBody, emailAttachment, manual };
  }, [documents]);

  const filteredUnreadIds = useMemo(
    () => filtered.filter((d) => !d.is_read).map((d) => d.id),
    [filtered]
  );

  return (
    <div className="space-y-6">
      {/* Compact KPI Row — Single elevation flat surface with hairline dividers */}
      <div className="grid grid-cols-2 lg:grid-cols-4 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl divide-y lg:divide-y-0 lg:divide-x divide-slate-200 dark:divide-slate-800">
        <div className="p-4">
          <p className="text-xs text-slate-500 dark:text-slate-400">Archivierte Dokumente</p>
          <p className="text-2xl font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100 mt-1">
            {stats.total}
          </p>
        </div>
        <div className="p-4">
          <p className="text-xs text-slate-500 dark:text-slate-400">OCR erfasst</p>
          <p className="text-2xl font-semibold font-mono tabular-nums text-emerald-700 dark:text-emerald-400 mt-1">
            {stats.ocrReady}
          </p>
        </div>
        <div className="p-4">
          <p className="text-xs text-slate-500 dark:text-slate-400">Automatisch kategorisiert</p>
          <p className="text-2xl font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100 mt-1">
            {stats.categorized}
          </p>
        </div>
        <div className="p-4">
          <p className="text-xs text-slate-500 dark:text-slate-400">Vektor-indiziert (KI-Suche)</p>
          <p className="text-2xl font-semibold font-mono tabular-nums text-teal-700 dark:text-teal-400 mt-1">
            {stats.embedded}
          </p>
        </div>
      </div>

      {/* Filter Toolbar */}
      <div className="space-y-2.5">
        {/* Row 1: Quick search + Scope/Status segmented controls + Stammdaten */}
        <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-2.5">
          <div className="relative flex-1 max-w-md">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Schnellfilter nach ASN, Titel, Absender oder OCR-Text…"
              className="w-full pl-9 pr-3.5 py-2 text-sm bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg text-slate-900 dark:text-slate-100"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {hasNonOwnDocs && (
              <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800/80 rounded-lg">
                {(
                  [
                    ['all', 'Alle'],
                    ['own', 'Eigene'],
                    ['shared', 'Freigegeben / Archiv'],
                  ] as const
                ).map(([val, label]) => (
                  <button
                    key={val}
                    type="button"
                    onClick={() => setScopeFilter(val)}
                    className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                      scopeFilter === val
                        ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}

            <div
              className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800/80 rounded-lg"
              role="group"
              aria-label="Nach Lesestatus filtern"
            >
              {(
                [
                  ['all', 'Alle'],
                  ['unread', stats.unread > 0 ? `Ungelesen (${stats.unread})` : 'Ungelesen'],
                  ['read', 'Gelesen'],
                ] as const
              ).map(([val, label]) => (
                <button
                  key={val}
                  type="button"
                  onClick={() => setReadFilter(val)}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                    readFilter === val
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                      : val === 'unread' && stats.unread > 0
                        ? 'text-teal-700 dark:text-teal-400 hover:text-teal-900 dark:hover:text-teal-300'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800/80 rounded-lg">
              {(
                [
                  ['all', 'Alle'],
                  ['extracted', 'OCR erfasst'],
                  ['pending', 'Offen'],
                  ...(stats.locked > 0 || statusFilter === 'password_required'
                    ? ([['password_required', `Passwort nötig (${stats.locked})`]] as const)
                    : []),
                ] as ReadonlyArray<readonly [string, string]>
              ).map(([val, label]) => (
                <button
                  key={val}
                  type="button"
                  onClick={() => setStatusFilter(val)}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                    statusFilter === val
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                      : val === 'password_required'
                        ? 'text-amber-700 dark:text-amber-400 hover:text-amber-900 dark:hover:text-amber-300'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            {onMarkAllRead && filteredUnreadIds.length > 0 && (
              <button
                type="button"
                onClick={() =>
                  onMarkAllRead(hasActiveFilters ? filteredUnreadIds : undefined)
                }
                className="min-h-[36px] px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-lg transition-colors flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                title={
                  hasActiveFilters
                    ? `${filteredUnreadIds.length} gefilterte ungelesene Dokumente als gelesen markieren`
                    : 'Alle ungelesenen Dokumente als gelesen markieren'
                }
              >
                <CheckCheck className="w-3.5 h-3.5 text-teal-700 dark:text-teal-400" />
                Alle gelesen
              </button>
            )}

            {canWrite && onOpenTaxonomyManager && (
              <button
                type="button"
                onClick={() => onOpenTaxonomyManager('document_types')}
                className="min-h-[36px] px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-lg transition-colors flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                title="Dokumenttypen, Absender und Schlagwörter anlegen oder bearbeiten"
              >
                <Tags className="w-3.5 h-3.5 text-teal-700 dark:text-teal-400" />
                Stammdaten
              </button>
            )}
          </div>
        </div>

        {/* Row 2: Searchable taxonomy, owner, and date filters */}
        <div className="flex flex-wrap items-center gap-2">
          <SlidersHorizontal className="w-3.5 h-3.5 text-slate-400 hidden sm:block shrink-0" />

          <SearchableFilterSelect
            ariaLabel="Dokumenttyp filtern"
            placeholder="Alle Typen"
            searchPlaceholder="Dokumenttyp suchen…"
            value={typeFilter}
            options={typeOptions}
            onChange={setTypeFilter}
          />

          <SearchableFilterSelect
            ariaLabel="Absender filtern"
            placeholder="Alle Absender"
            searchPlaceholder="Absender suchen…"
            value={correspondentFilter}
            options={correspondentOptions}
            onChange={setCorrespondentFilter}
          />

          <SearchableFilterSelect
            ariaLabel="Schlagwort filtern"
            placeholder="Alle Schlagwörter"
            searchPlaceholder="Schlagwort suchen…"
            value={tagFilter}
            options={tagOptions}
            onChange={setTagFilter}
          />

          {ownerOptions.length > 0 && (
            <SearchableFilterSelect
              ariaLabel="Eigentümer filtern"
              placeholder="Alle Eigentümer"
              searchPlaceholder="Eigentümer suchen…"
              value={ownerFilter}
              options={ownerOptions}
              onChange={setOwnerFilter}
            />
          )}

          {/* Import Source Filter (e.g. Emails without attachments saved as PDF) */}
          <div
            className={`inline-flex items-center min-h-[38px] rounded-lg border text-xs transition-colors ${
              sourceFilter !== 'all'
                ? 'border-teal-600/60 dark:border-teal-500/60 bg-teal-50/70 dark:bg-teal-950/40 text-teal-900 dark:text-teal-200'
                : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300'
            }`}
          >
            <Inbox className="w-3.5 h-3.5 ml-2.5 text-slate-400 shrink-0 pointer-events-none" />
            <select
              aria-label="Nach Importquelle filtern"
              value={sourceFilter}
              onChange={(e) => setSourceFilter(e.target.value as SourceFilterMode)}
              className="pl-1.5 pr-2.5 py-1.5 bg-transparent text-xs font-medium text-inherit focus:outline-none cursor-pointer"
            >
              <option value="all" className="bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100">
                Alle Quellen
              </option>
              <option
                value="email_body"
                className="bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
              >
                E-Mail ohne Anhang (als PDF) ({stats.emailBody})
              </option>
              <option
                value="email_attachment"
                className="bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
              >
                E-Mail-Anhang ({stats.emailAttachment})
              </option>
              <option
                value="manual"
                className="bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
              >
                Upload / Ordner / Scan ({stats.manual})
              </option>
            </select>
          </div>

          {/* Date Filter Group */}
          <div className="flex flex-wrap items-center gap-1.5">
            <div
              className={`inline-flex items-center min-h-[38px] rounded-lg border text-xs transition-colors ${
                isDateFilterActive
                  ? 'border-teal-600/60 dark:border-teal-500/60 bg-teal-50/70 dark:bg-teal-950/40 text-teal-900 dark:text-teal-200'
                  : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300'
              }`}
            >
              <Calendar className="w-3.5 h-3.5 ml-2.5 text-slate-400 shrink-0 pointer-events-none" />
              <select
                aria-label="Datumsfilter-Modus"
                value={dateMode}
                onChange={(e) => handleDateModeChange(e.target.value as DateFilterMode)}
                className="pl-1.5 pr-2.5 py-1.5 bg-transparent text-xs font-medium text-inherit focus:outline-none cursor-pointer"
              >
                <option value="all" className="bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100">
                  Alle Daten
                </option>
                <option value="after" className="bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100">
                  Nach dem…
                </option>
                <option value="before" className="bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100">
                  Vor dem…
                </option>
                <option value="range" className="bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100">
                  Von … bis …
                </option>
                <option value="on" className="bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100">
                  Genau am…
                </option>
              </select>
            </div>

            {(dateMode === 'after' || dateMode === 'on') && (
              <input
                type="date"
                aria-label={dateMode === 'after' ? 'Dokumente nach Datum' : 'Dokumente am Datum'}
                value={dateFrom}
                onChange={(e) => setDateFrom(e.target.value)}
                className="min-h-[38px] px-2.5 py-1.5 text-xs font-mono tabular-nums bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg text-slate-800 dark:text-slate-200"
              />
            )}

            {dateMode === 'before' && (
              <input
                type="date"
                aria-label="Dokumente vor Datum"
                value={dateTo}
                onChange={(e) => setDateTo(e.target.value)}
                className="min-h-[38px] px-2.5 py-1.5 text-xs font-mono tabular-nums bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg text-slate-800 dark:text-slate-200"
              />
            )}

            {dateMode === 'range' && (
              <div className="flex flex-wrap items-center gap-1.5">
                <label className="inline-flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
                  <span>von</span>
                  <input
                    type="date"
                    aria-label="Startdatum"
                    value={dateFrom}
                    max={dateTo || undefined}
                    onChange={(e) => setDateFrom(e.target.value)}
                    className="min-h-[38px] px-2.5 py-1.5 text-xs font-mono tabular-nums bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg text-slate-800 dark:text-slate-200"
                  />
                </label>
                <label className="inline-flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
                  <span>bis</span>
                  <input
                    type="date"
                    aria-label="Enddatum"
                    value={dateTo}
                    min={dateFrom || undefined}
                    onChange={(e) => setDateTo(e.target.value)}
                    className="min-h-[38px] px-2.5 py-1.5 text-xs font-mono tabular-nums bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg text-slate-800 dark:text-slate-200"
                  />
                </label>
              </div>
            )}
          </div>

          {hasActiveFilters && (
            <div className="flex items-center gap-2.5 ml-auto text-xs">
              <span className="text-slate-500 dark:text-slate-400 font-mono tabular-nums whitespace-nowrap">
                {filtered.length} von {documents.length}
              </span>
              <button
                type="button"
                onClick={resetAllFilters}
                className="inline-flex items-center gap-1 px-2 py-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-md transition-colors whitespace-nowrap cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Zurücksetzen
              </button>
            </div>
          )}
        </div>
      </div>

      {stats.locked > 0 && statusFilter !== 'password_required' && (
        <div className="px-4 py-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/60 flex flex-wrap items-center justify-between gap-3 text-xs text-amber-900 dark:text-amber-200">
          <div className="flex items-center gap-2">
            <Lock className="w-4 h-4 text-amber-700 dark:text-amber-400 shrink-0" />
            <span>
              <strong>
                {stats.locked} {stats.locked === 1 ? 'passwortgeschütztes PDF wartet' : 'passwortgeschützte PDFs warten'}
              </strong>{' '}
              auf Entsperrung, damit der Passwortschutz entfernt und das Dokument indiziert werden kann.
            </span>
          </div>
          <button
            type="button"
            onClick={() => setStatusFilter('password_required')}
            className="px-3 py-1.5 text-xs font-medium text-amber-900 dark:text-amber-100 bg-white dark:bg-slate-900 border border-amber-300 dark:border-amber-800 hover:bg-amber-100/60 dark:hover:bg-amber-900/40 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
          >
            Gesperrte PDFs anzeigen
          </button>
        </div>
      )}

      {/* High-Density Archival Data Grid (Desktop/iPad) + Touch List (iPhone/Android) */}
      <div
        ref={listContainerRef}
        className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden"
      >
        {/* Mobile Touch List */}
        <div className="md:hidden divide-y divide-slate-200 dark:divide-slate-800">
          {loading ? (
            Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="p-4 space-y-2">
                <div className="h-4 w-2/3 bg-slate-100 dark:bg-slate-800 rounded animate-pulse" />
                <div className="h-3 w-1/2 bg-slate-100 dark:bg-slate-800 rounded animate-pulse" />
              </div>
            ))
          ) : filtered.length === 0 ? (
            <div className="py-10 px-5 text-center">
              <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                Keine Dokumente gefunden
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                Passen Sie die Filter an oder laden Sie ein neues Dokument hoch.
              </p>
              {canWrite && (
                <button
                  type="button"
                  onClick={onOpenUpload}
                  className="mt-4 min-h-[44px] px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg transition-colors inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <FileUp className="w-4 h-4" />
                  Erstes Dokument hochladen
                </button>
              )}
            </div>
          ) : (
            paginated.map((doc) => {
              const ocr = OCR_LABEL[doc.ocr_status] || OCR_LABEL.pending;
              const isUnread = !doc.is_read;
              return (
                <button
                  key={doc.id}
                  type="button"
                  onClick={() => onSelectDocument(doc.id)}
                  className={`w-full text-left p-4 min-h-[72px] flex items-center justify-between gap-3 active:bg-slate-50 dark:active:bg-slate-800/60 transition-colors cursor-pointer ${
                    isUnread ? 'bg-teal-50/40 dark:bg-teal-950/20' : ''
                  }`}
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-center gap-1.5 text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                      {isUnread && (
                        <span
                          className="w-2 h-2 rounded-full bg-teal-600 dark:bg-teal-400 shrink-0"
                          title="Ungelesen"
                          aria-label="Ungelesen"
                        />
                      )}
                      <span className={isUnread ? 'font-semibold text-slate-800 dark:text-slate-200' : ''}>
                        {doc.archive_serial_number}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{formatDateDe(doc.document_date || doc.created_at)}</span>
                      <span aria-hidden="true">·</span>
                      <span>{formatBytes(doc.file_size)}</span>
                    </div>
                    <p
                      className={`text-sm leading-snug line-clamp-2 ${
                        isUnread
                          ? 'font-semibold text-slate-950 dark:text-white'
                          : 'font-normal text-slate-700 dark:text-slate-300'
                      }`}
                    >
                      {doc.title}
                    </p>
                    <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-slate-500 dark:text-slate-400">
                      <span>{doc.document_type_name || 'Ohne Typ'}</span>
                      <span aria-hidden="true">·</span>
                      <span className="truncate max-w-[180px]">
                        {doc.correspondent_name || 'Unbekannter Absender'}
                      </span>
                      {getDocumentImportSource(doc) === 'email_body' && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="text-amber-700 dark:text-amber-400 font-medium">
                            E-Mail ohne Anhang
                          </span>
                        </>
                      )}
                      <span aria-hidden="true">·</span>
                      <span className={`font-medium ${ocr.cls}`}>{ocr.text}</span>
                    </div>
                    {doc.tags.length > 0 && (
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                        {doc.tags.map((t) => t.name).join(' · ')}
                      </p>
                    )}
                  </div>
                  <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
                </button>
              );
            })
          )}
        </div>

        {/* Tablet & Desktop Table */}
        <div className="hidden md:block overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead className="bg-slate-50 dark:bg-slate-950/60 border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
              <tr>
                <th className="py-3 px-4 font-medium whitespace-nowrap">ASN</th>
                <th className="py-3 px-4 font-medium">Dokument &amp; Metadaten</th>
                <th className="py-3 px-4 font-medium whitespace-nowrap">Datum</th>
                <th className="py-3 px-4 font-medium whitespace-nowrap">Eigentümer</th>
                <th className="py-3 px-4 font-medium whitespace-nowrap">OCR-Status</th>
                <th className="py-3 px-4 font-medium text-right whitespace-nowrap">Größe</th>
                <th className="py-3 px-4 font-medium text-right whitespace-nowrap">Aktion</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800 text-sm">
              {loading ? (
                Array.from({ length: 4 }).map((_, i) => (
                  <tr key={i}>
                    <td colSpan={7} className="py-3.5 px-4">
                      <div className="h-5 bg-slate-100 dark:bg-slate-800 rounded animate-pulse" />
                    </td>
                  </tr>
                ))
              ) : filtered.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-12 px-6 text-center">
                    <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                      Keine Dokumente gefunden
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                      Passen Sie die Filter an oder laden Sie ein neues Dokument zur OCR- und
                      KI-Verarbeitung hoch.
                    </p>
                    {canWrite && (
                      <button
                        type="button"
                        onClick={onOpenUpload}
                        className="mt-4 px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg transition-colors inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <FileUp className="w-3.5 h-3.5" />
                        Erstes Dokument hochladen
                      </button>
                    )}
                  </td>
                </tr>
              ) : (
                paginated.map((doc) => {
                  const ocr = OCR_LABEL[doc.ocr_status] || OCR_LABEL.pending;
                  const isUnread = !doc.is_read;
                  return (
                    <tr
                      key={doc.id}
                      onClick={() => onSelectDocument(doc.id)}
                      className={`hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors cursor-pointer ${
                        isUnread ? 'bg-teal-50/40 dark:bg-teal-950/20' : ''
                      }`}
                    >
                      <td className="py-3 px-4 font-mono text-xs tabular-nums whitespace-nowrap align-top">
                        <div className="inline-flex items-center gap-2">
                          <span
                            className={`w-2 h-2 rounded-full shrink-0 ${
                              isUnread
                                ? 'bg-teal-600 dark:bg-teal-400'
                                : 'bg-transparent'
                            }`}
                            title={isUnread ? 'Ungelesen' : 'Gelesen'}
                            aria-hidden={!isUnread}
                          />
                          <span
                            className={
                              isUnread
                                ? 'font-semibold text-slate-900 dark:text-slate-100'
                                : 'text-slate-500 dark:text-slate-400'
                            }
                          >
                            {doc.archive_serial_number}
                          </span>
                        </div>
                      </td>
                      <td className="py-3 px-4 align-top max-w-xl">
                        <p
                          className={`leading-snug ${
                            isUnread
                              ? 'font-semibold text-slate-950 dark:text-white'
                              : 'font-normal text-slate-700 dark:text-slate-300'
                          }`}
                        >
                          {doc.title}
                        </p>
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500 dark:text-slate-400 mt-1">
                          <span>{doc.document_type_name || 'Ohne Typ'}</span>
                          <span aria-hidden="true">·</span>
                          <span>{doc.correspondent_name || 'Unbekannter Absender'}</span>
                          {getDocumentImportSource(doc) === 'email_body' && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="text-amber-700 dark:text-amber-400 font-medium">
                                E-Mail ohne Anhang
                              </span>
                            </>
                          )}
                          {doc.tags.length > 0 && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="text-slate-600 dark:text-slate-300">
                                {doc.tags.map((t) => t.name).join(', ')}
                              </span>
                            </>
                          )}
                        </div>
                      </td>
                      <td className="py-3 px-4 font-mono text-xs tabular-nums text-slate-600 dark:text-slate-400 whitespace-nowrap align-top">
                        {formatDateDe(doc.document_date || doc.created_at)}
                      </td>
                      <td className="py-3 px-4 text-xs text-slate-700 dark:text-slate-300 whitespace-nowrap align-top">
                        <div>
                          {doc.owner_name}
                          {doc.permissions.length > 0 && (
                            <span
                              title={`${doc.permissions.length} aktive Freigabe(n)`}
                              className="text-teal-700 dark:text-teal-400 ml-1.5 font-mono tabular-nums"
                            >
                              · {doc.permissions.length} geteilt
                            </span>
                          )}
                        </div>
                        {doc.access && !doc.access.isOwner && (
                          <span className="text-[11px] text-slate-400 dark:text-slate-500">
                            {doc.access.canWrite || doc.access.canDelete
                              ? 'Freigegeben'
                              : 'Archiv-Einsicht'}
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-4 text-xs whitespace-nowrap align-top">
                        <span className={`font-medium ${ocr.cls}`}>{ocr.text}</span>
                        <span className="text-slate-400 dark:text-slate-500 font-mono tabular-nums ml-2">
                          {doc.ocr_confidence}%
                        </span>
                      </td>
                      <td className="py-3 px-4 text-right font-mono text-xs tabular-nums text-slate-600 dark:text-slate-400 whitespace-nowrap align-top">
                        {formatBytes(doc.file_size)}
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap align-top">
                        <div className="inline-flex items-center justify-end gap-1">
                          {onToggleDocumentRead && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onToggleDocumentRead(doc.id, isUnread);
                              }}
                              className="inline-flex items-center justify-center p-1.5 text-slate-500 dark:text-slate-400 hover:text-teal-700 dark:hover:text-teal-400 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-md transition-colors cursor-pointer"
                              title={isUnread ? 'Als gelesen markieren' : 'Als ungelesen markieren'}
                              aria-label={isUnread ? 'Als gelesen markieren' : 'Als ungelesen markieren'}
                            >
                              {isUnread ? (
                                <MailOpen className="w-3.5 h-3.5" />
                              ) : (
                                <Mail className="w-3.5 h-3.5" />
                              )}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onSelectDocument(doc.id);
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-teal-700 dark:text-teal-400 hover:bg-teal-50 dark:hover:bg-teal-950/50 rounded-md transition-colors cursor-pointer"
                            title="Dokumentenvorschau öffnen"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            Vorschau
                          </button>
                          {onDeleteDocument && doc.access?.canDelete && (
                            confirmDeleteId === doc.id ? (
                              <div
                                className="inline-flex items-center gap-1"
                                onClick={(e) => e.stopPropagation()}
                              >
                                <button
                                  type="button"
                                  disabled={deletingId === doc.id}
                                  onClick={() => void handleQuickDelete(doc.id)}
                                  className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium text-white bg-red-600 hover:bg-red-700 rounded-md transition-colors cursor-pointer disabled:opacity-50"
                                  title="Wirklich in den Papierkorb verschieben"
                                >
                                  <Check className="w-3 h-3" />
                                  {deletingId === doc.id ? '…' : 'Löschen'}
                                </button>
                                <button
                                  type="button"
                                  disabled={deletingId === doc.id}
                                  onClick={() => setConfirmDeleteId(null)}
                                  className="inline-flex items-center justify-center p-1 text-slate-500 hover:text-slate-900 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-md cursor-pointer"
                                  aria-label="Löschen abbrechen"
                                >
                                  <X className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setConfirmDeleteId(doc.id);
                                }}
                                className="inline-flex items-center justify-center p-1.5 text-slate-400 hover:text-red-600 dark:hover:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 rounded-md transition-colors cursor-pointer"
                                title="In den Papierkorb verschieben"
                                aria-label="Dokument löschen"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination Footer Bar */}
        {!loading && filtered.length > 0 && (
          <div className="border-t border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-slate-600 dark:text-slate-400">
              <span className="font-mono tabular-nums whitespace-nowrap">
                {rangeStart}–{rangeEnd} von {filtered.length}{' '}
                {filtered.length === 1 ? 'Dokument' : 'Dokumenten'}
              </span>

              <label className="inline-flex items-center gap-2 whitespace-nowrap">
                <span className="text-slate-500 dark:text-slate-400">Pro Seite</span>
                <select
                  aria-label="Dokumente pro Seite"
                  value={pageSize}
                  onChange={(e) => handlePageSizeChange(Number(e.target.value))}
                  className="min-h-[34px] px-2.5 py-1 text-xs font-mono tabular-nums bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-800 dark:text-slate-200 cursor-pointer focus:outline-none focus:ring-2 focus:ring-teal-700/30"
                >
                  {PAGE_SIZE_OPTIONS.map((size) => (
                    <option key={size} value={size}>
                      {size}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <nav
              aria-label="Seitennavigation"
              className="flex items-center justify-between sm:justify-end gap-1"
            >
              <button
                type="button"
                onClick={() => goToPage(1)}
                disabled={safePage <= 1}
                aria-label="Erste Seite"
                title="Erste Seite"
                className="hidden sm:inline-flex items-center justify-center min-w-[34px] min-h-[34px] px-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
              >
                <ChevronsLeft className="w-3.5 h-3.5" />
              </button>

              <button
                type="button"
                onClick={() => goToPage(safePage - 1)}
                disabled={safePage <= 1}
                aria-label="Vorherige Seite"
                className="inline-flex items-center gap-1 min-h-[34px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 disabled:cursor-not-allowed transition-colors whitespace-nowrap cursor-pointer"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
                <span>Zurück</span>
              </button>

              {/* Mobile compact page indicator */}
              <span className="sm:hidden px-2 font-mono tabular-nums text-slate-600 dark:text-slate-400 whitespace-nowrap">
                Seite {safePage} / {totalPages}
              </span>

              {/* Desktop / Tablet numbered pages */}
              <div className="hidden sm:flex items-center gap-1">
                {pageTokens.map((token) =>
                  typeof token === 'number' ? (
                    <button
                      key={token}
                      type="button"
                      onClick={() => goToPage(token)}
                      aria-current={token === safePage ? 'page' : undefined}
                      className={`min-w-[34px] min-h-[34px] px-2.5 rounded-lg font-mono tabular-nums font-medium transition-colors cursor-pointer ${
                        token === safePage
                          ? 'bg-teal-700 text-white border border-teal-700'
                          : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800'
                      }`}
                    >
                      {token}
                    </button>
                  ) : (
                    <span
                      key={token}
                      aria-hidden="true"
                      className="px-1.5 text-slate-400 dark:text-slate-500 select-none"
                    >
                      …
                    </span>
                  )
                )}
              </div>

              <button
                type="button"
                onClick={() => goToPage(safePage + 1)}
                disabled={safePage >= totalPages}
                aria-label="Nächste Seite"
                className="inline-flex items-center gap-1 min-h-[34px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 disabled:cursor-not-allowed transition-colors whitespace-nowrap cursor-pointer"
              >
                <span>Weiter</span>
                <ChevronRight className="w-3.5 h-3.5" />
              </button>

              <button
                type="button"
                onClick={() => goToPage(totalPages)}
                disabled={safePage >= totalPages}
                aria-label="Letzte Seite"
                title="Letzte Seite"
                className="hidden sm:inline-flex items-center justify-center min-w-[34px] min-h-[34px] px-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
              >
                <ChevronsRight className="w-3.5 h-3.5" />
              </button>
            </nav>
          </div>
        )}
      </div>
    </div>
  );
}
