import React, { useEffect, useMemo, useState } from 'react';
import { ChevronRight, Eye, FileUp, Lock, Search, SlidersHorizontal, Tags } from 'lucide-react';
import { formatBytes, formatDateDe } from '../lib/api';
import type { DocumentRecord, TagItem, TaxonomyItem, TaxonomyKind } from '../types';

interface DocumentsViewProps {
  documents: DocumentRecord[];
  correspondents: TaxonomyItem[];
  documentTypes: TaxonomyItem[];
  tags: TagItem[];
  loading: boolean;
  canWrite: boolean;
  onSelectDocument: (id: number) => void;
  onOpenUpload: () => void;
  onOpenTaxonomyManager?: (tab: TaxonomyKind) => void;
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
  onOpenUpload,
  onOpenTaxonomyManager,
}: DocumentsViewProps) {
  const [search, setSearch] = useState('');
  const [scopeFilter, setScopeFilter] = useState<'all' | 'own' | 'shared'>('all');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [typeFilter, setTypeFilter] = useState<string>('');
  const [correspondentFilter, setCorrespondentFilter] = useState<string>('');
  const [tagFilter, setTagFilter] = useState<string>('');

  const hasNonOwnDocs = useMemo(
    () => documents.some((d) => d.access && !d.access.isOwner),
    [documents]
  );

  // Only show document types, correspondents, and tags that belong to documents the user can actually access
  const visibleDocumentTypes = useMemo(() => {
    const byId = new Map<number, TaxonomyItem>();
    const propMap = new Map(documentTypes.map((t) => [t.id, t]));
    for (const doc of documents) {
      if (doc.document_type_id) {
        const existing = propMap.get(doc.document_type_id);
        byId.set(
          doc.document_type_id,
          existing ?? {
            id: doc.document_type_id,
            name: doc.document_type_name || `#${doc.document_type_id}`,
          }
        );
      }
    }
    return Array.from(byId.values()).sort((a, b) => a.name.localeCompare(b.name, 'de'));
  }, [documents, documentTypes]);

  const visibleCorrespondents = useMemo(() => {
    const byId = new Map<number, TaxonomyItem>();
    const propMap = new Map(correspondents.map((c) => [c.id, c]));
    for (const doc of documents) {
      if (doc.correspondent_id) {
        const existing = propMap.get(doc.correspondent_id);
        byId.set(
          doc.correspondent_id,
          existing ?? {
            id: doc.correspondent_id,
            name: doc.correspondent_name || `#${doc.correspondent_id}`,
          }
        );
      }
    }
    return Array.from(byId.values()).sort((a, b) => a.name.localeCompare(b.name, 'de'));
  }, [documents, correspondents]);

  const visibleTags = useMemo(() => {
    const byId = new Map<number, TagItem>();
    const propMap = new Map(tags.map((t) => [t.id, t]));
    for (const doc of documents) {
      for (const tag of doc.tags) {
        const existing = propMap.get(tag.id);
        byId.set(tag.id, existing ?? tag);
      }
    }
    return Array.from(byId.values()).sort((a, b) => a.name.localeCompare(b.name, 'de'));
  }, [documents, tags]);

  useEffect(() => {
    if (typeFilter && !visibleDocumentTypes.some((t) => String(t.id) === typeFilter)) {
      setTypeFilter('');
    }
  }, [typeFilter, visibleDocumentTypes]);

  useEffect(() => {
    if (
      correspondentFilter &&
      !visibleCorrespondents.some((c) => String(c.id) === correspondentFilter)
    ) {
      setCorrespondentFilter('');
    }
  }, [correspondentFilter, visibleCorrespondents]);

  useEffect(() => {
    if (tagFilter && !visibleTags.some((t) => String(t.id) === tagFilter)) {
      setTagFilter('');
    }
  }, [tagFilter, visibleTags]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return documents.filter((doc) => {
      if (scopeFilter === 'own' && doc.access && !doc.access.isOwner) return false;
      if (scopeFilter === 'shared' && doc.access && doc.access.isOwner) return false;
      if (statusFilter === 'extracted') {
        if (doc.ocr_status !== 'extracted' && doc.ocr_status !== 'ai_verified') return false;
      } else if (statusFilter !== 'all' && doc.ocr_status !== statusFilter) {
        return false;
      }
      if (typeFilter && String(doc.document_type_id || '') !== typeFilter) return false;
      if (correspondentFilter && String(doc.correspondent_id || '') !== correspondentFilter)
        return false;
      if (tagFilter && !doc.tags.some((t) => String(t.id) === tagFilter)) return false;
      if (q) {
        const hay = `${doc.archive_serial_number} ${doc.title} ${doc.correspondent_name || ''} ${
          doc.document_type_name || ''
        } ${doc.ai_summary} ${doc.ocr_verified_text} ${doc.ocr_raw_text}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [documents, search, scopeFilter, statusFilter, typeFilter, correspondentFilter, tagFilter]);

  const stats = useMemo(() => {
    const total = documents.length;
    const ocrReady = documents.filter(
      (d) => d.ocr_status === 'extracted' || d.ocr_status === 'ai_verified'
    ).length;
    const categorized = documents.filter((d) => d.ai_categorized === 1 || d.document_type_id).length;
    const embedded = documents.filter((d) => d.has_embedding).length;
    const locked = documents.filter((d) => d.ocr_status === 'password_required').length;
    return { total, ocrReady, categorized, embedded, locked };
  }, [documents]);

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
      <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3">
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

        <div className="flex flex-wrap items-center gap-2.5">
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

          <div className="flex flex-wrap items-center gap-2">
            <SlidersHorizontal className="w-3.5 h-3.5 text-slate-400 hidden sm:block" />
            <select
              aria-label="Dokumenttyp filtern"
              value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value)}
              className="min-h-[38px] px-2.5 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg text-slate-700 dark:text-slate-300"
            >
              <option value="">Alle Typen</option>
              {visibleDocumentTypes.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>

            <select
              aria-label="Korrespondent filtern"
              value={correspondentFilter}
              onChange={(e) => setCorrespondentFilter(e.target.value)}
              className="px-2.5 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg text-slate-700 dark:text-slate-300"
            >
              <option value="">Alle Absender</option>
              {visibleCorrespondents.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>

            <select
              aria-label="Schlagwort filtern"
              value={tagFilter}
              onChange={(e) => setTagFilter(e.target.value)}
              className="px-2.5 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg text-slate-700 dark:text-slate-300"
            >
              <option value="">Alle Schlagwörter</option>
              {visibleTags.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>

            {canWrite && onOpenTaxonomyManager && (
              <button
                type="button"
                onClick={() => onOpenTaxonomyManager('document_types')}
                className="px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-lg transition-colors flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                title="Dokumenttypen, Absender und Schlagwörter anlegen oder bearbeiten"
              >
                <Tags className="w-3.5 h-3.5 text-teal-700 dark:text-teal-400" />
                Stammdaten
              </button>
            )}
          </div>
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
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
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
            filtered.map((doc) => {
              const ocr = OCR_LABEL[doc.ocr_status] || OCR_LABEL.pending;
              return (
                <button
                  key={doc.id}
                  type="button"
                  onClick={() => onSelectDocument(doc.id)}
                  className="w-full text-left p-4 min-h-[72px] flex items-center justify-between gap-3 active:bg-slate-50 dark:active:bg-slate-800/60 transition-colors cursor-pointer"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-center gap-1.5 text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                      <span>{doc.archive_serial_number}</span>
                      <span aria-hidden="true">·</span>
                      <span>{formatDateDe(doc.document_date || doc.created_at)}</span>
                      <span aria-hidden="true">·</span>
                      <span>{formatBytes(doc.file_size)}</span>
                    </div>
                    <p className="text-sm font-medium text-slate-900 dark:text-slate-100 leading-snug line-clamp-2">
                      {doc.title}
                    </p>
                    <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-slate-500 dark:text-slate-400">
                      <span>{doc.document_type_name || 'Ohne Typ'}</span>
                      <span aria-hidden="true">·</span>
                      <span className="truncate max-w-[180px]">
                        {doc.correspondent_name || 'Unbekannter Absender'}
                      </span>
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
                filtered.map((doc) => {
                  const ocr = OCR_LABEL[doc.ocr_status] || OCR_LABEL.pending;
                  return (
                    <tr
                      key={doc.id}
                      onClick={() => onSelectDocument(doc.id)}
                      className="hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors cursor-pointer"
                    >
                      <td className="py-3 px-4 font-mono text-xs tabular-nums text-slate-600 dark:text-slate-400 whitespace-nowrap align-top">
                        {doc.archive_serial_number}
                      </td>
                      <td className="py-3 px-4 align-top max-w-xl">
                        <p className="font-medium text-slate-900 dark:text-slate-100 leading-snug">
                          {doc.title}
                        </p>
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500 dark:text-slate-400 mt-1">
                          <span>{doc.document_type_name || 'Ohne Typ'}</span>
                          <span aria-hidden="true">·</span>
                          <span>{doc.correspondent_name || 'Unbekannter Absender'}</span>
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
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
