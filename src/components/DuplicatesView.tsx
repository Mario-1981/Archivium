import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Eye,
  FileText,
  RefreshCw,
  Search,
  ShieldAlert,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import type {
  DocumentRecord,
  DuplicateGroup,
  DuplicateMatchType,
  DuplicatesResponse,
  DuplicateSummary,
} from '../types';

interface DuplicatesViewProps {
  canDelete: boolean;
  canManageAllDocs: boolean;
  refreshSignal: number;
  onSelectDocument: (id: number) => void;
  onWorkspaceRefresh: () => void;
  onDuplicateCountChange?: (exactDuplicateCount: number) => void;
}

type KeepStrategy = 'oldest' | 'newest';
type MatchFilter = 'all' | DuplicateMatchType;

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function parseSqlDate(raw: string | null | undefined): Date | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const iso = trimmed.includes('T')
    ? trimmed.endsWith('Z') || /[+-]\d{2}:?\d{2}$/.test(trimmed)
      ? trimmed
      : `${trimmed}Z`
    : `${trimmed.replace(' ', 'T')}Z`;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

function formatDateTimeDe(raw: string | null | undefined): string {
  const d = parseSqlDate(raw);
  if (!d) return '–';
  return d.toLocaleString('de-DE', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatDateDe(raw: string | null | undefined): string {
  if (!raw) return '–';
  const match = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (match) return `${match[3]}.${match[2]}.${match[1]}`;
  const d = parseSqlDate(raw);
  if (!d) return raw;
  return d.toLocaleDateString('de-DE');
}

function formatRetentionHint(days: number): string {
  if (days <= 0) return 'im Papierkorb (ohne automatische Löschung)';
  if (days === 1) return 'für 1 Tag im Papierkorb';
  return `für ${days} Tage im Papierkorb`;
}

const EMPTY_SUMMARY: DuplicateSummary = {
  totalGroups: 0,
  exactGroupCount: 0,
  contentGroupCount: 0,
  exactDuplicateDocs: 0,
  contentDuplicateDocs: 0,
  deletableExactDuplicateDocs: 0,
  reclaimableExactBytes: 0,
};

export const DuplicatesView: React.FC<DuplicatesViewProps> = ({
  canDelete,
  canManageAllDocs,
  refreshSignal,
  onSelectDocument,
  onWorkspaceRefresh,
  onDuplicateCountChange,
}) => {
  const [groups, setGroups] = useState<DuplicateGroup[]>([]);
  const [summary, setSummary] = useState<DuplicateSummary>(EMPTY_SUMMARY);
  const [canCrossUser, setCanCrossUser] = useState(false);
  const [retentionDays, setRetentionDays] = useState(30);
  const [loading, setLoading] = useState(true);
  const [crossUser, setCrossUser] = useState(false);
  const [matchFilter, setMatchFilter] = useState<MatchFilter>('all');
  const [keepStrategy, setKeepStrategy] = useState<KeepStrategy>('oldest');
  const [query, setQuery] = useState('');

  const [busyDocId, setBusyDocId] = useState<number | null>(null);
  const [confirmDocId, setConfirmDocId] = useState<number | null>(null);
  const [busyGroupKey, setBusyGroupKey] = useState<string | null>(null);
  const [confirmGroupKey, setConfirmGroupKey] = useState<string | null>(null);

  const [confirmDeleteAllOpen, setConfirmDeleteAllOpen] = useState(false);
  const [bulkDeleting, setBulkDeleting] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadDuplicates = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      if (crossUser) qs.set('crossUser', '1');
      const data = await apiRequest<DuplicatesResponse>(
        `/api/v1/duplicates${qs.toString() ? `?${qs.toString()}` : ''}`
      );
      setGroups(data.groups);
      setSummary(data.summary);
      setCanCrossUser(data.canCrossUser);
      setRetentionDays(data.retentionDays ?? 30);
      if (!crossUser && onDuplicateCountChange) {
        onDuplicateCountChange(data.summary.exactDuplicateDocs);
      }
    } catch (err: unknown) {
      setError(
        err instanceof Error ? err.message : 'Duplikate konnten nicht geladen werden.'
      );
    } finally {
      setLoading(false);
    }
  }, [crossUser, onDuplicateCountChange]);

  useEffect(() => {
    void loadDuplicates();
  }, [loadDuplicates, refreshSignal]);

  const filteredGroups = useMemo(() => {
    const q = query.trim().toLowerCase();
    return groups.filter((group) => {
      if (matchFilter !== 'all' && group.matchType !== matchFilter) return false;
      if (!q) return true;
      if (group.checksum && group.checksum.toLowerCase().includes(q)) return true;
      return group.documents.some(
        (doc) =>
          doc.title.toLowerCase().includes(q) ||
          doc.original_filename.toLowerCase().includes(q) ||
          doc.archive_serial_number.toLowerCase().includes(q) ||
          (doc.correspondent_name || '').toLowerCase().includes(q) ||
          (doc.owner_name || '').toLowerCase().includes(q)
      );
    });
  }, [groups, matchFilter, query]);

  // Compute exact bulk-delete impact for the currently selected keepStrategy
  const bulkDeletePreview = useMemo(() => {
    const exactGroups = groups.filter((g) => g.matchType === 'exact' && g.documents.length >= 2);
    let deletableCount = 0;
    let protectedCount = 0;
    let keptCount = 0;
    let freedBytes = 0;
    let affectedGroups = 0;

    for (const g of exactGroups) {
      const keepIndex = keepStrategy === 'newest' ? g.documents.length - 1 : 0;
      let groupDeletable = 0;
      for (let i = 0; i < g.documents.length; i += 1) {
        if (i === keepIndex) continue;
        const doc = g.documents[i];
        if (doc.access?.canDelete) {
          groupDeletable += 1;
          deletableCount += 1;
          freedBytes += Number(doc.file_size || 0);
        } else {
          protectedCount += 1;
        }
      }
      if (groupDeletable > 0) {
        affectedGroups += 1;
        keptCount += 1;
      }
    }

    return {
      affectedGroups,
      keptCount,
      deletableCount,
      protectedCount,
      freedBytes,
    };
  }, [groups, keepStrategy]);

  async function handleDeleteSingle(doc: DocumentRecord) {
    setError(null);
    setFeedback(null);
    setBusyDocId(doc.id);
    try {
      await apiRequest(`/api/v1/documents/${doc.id}`, { method: 'DELETE' });
      setConfirmDocId(null);
      setFeedback(
        `„${doc.title}“ (${doc.archive_serial_number}) wurde in den Papierkorb verschoben.`
      );
      await loadDuplicates();
      onWorkspaceRefresh();
    } catch (err: unknown) {
      setError(
        err instanceof Error ? err.message : 'Dokument konnte nicht gelöscht werden.'
      );
    } finally {
      setBusyDocId(null);
    }
  }

  async function handleDeleteGroupDuplicates(group: DuplicateGroup) {
    setError(null);
    setFeedback(null);
    setBusyGroupKey(group.key);
    try {
      const res = await apiRequest<{
        ok: boolean;
        trashedCount: number;
        keptCount: number;
        freedBytes: number;
      }>('/api/v1/duplicates/delete-all', {
        method: 'POST',
        body: JSON.stringify({
          keepStrategy,
          crossUser: canManageAllDocs && crossUser,
          groupKeys: [group.key],
        }),
      });
      setConfirmGroupKey(null);
      setFeedback(
        `${res.trashedCount} Duplikat(e) der Gruppe in den Papierkorb verschoben (${formatBytes(res.freedBytes)}). Das Original blieb erhalten.`
      );
      await loadDuplicates();
      onWorkspaceRefresh();
    } catch (err: unknown) {
      setError(
        err instanceof Error ? err.message : 'Gruppen-Duplikate konnten nicht gelöscht werden.'
      );
    } finally {
      setBusyGroupKey(null);
    }
  }

  async function handleDeleteAllDuplicates() {
    setError(null);
    setFeedback(null);
    setBulkDeleting(true);
    try {
      const res = await apiRequest<{
        ok: boolean;
        trashedCount: number;
        skippedNoPermissionCount: number;
        keptCount: number;
        freedBytes: number;
        retentionDays: number;
      }>('/api/v1/duplicates/delete-all', {
        method: 'POST',
        body: JSON.stringify({
          keepStrategy,
          crossUser: canManageAllDocs && crossUser,
        }),
      });
      setConfirmDeleteAllOpen(false);
      const skippedHint =
        res.skippedNoPermissionCount > 0
          ? ` (${res.skippedNoPermissionCount} ohne Löschberechtigung übersprungen)`
          : '';
      setFeedback(
        `${res.trashedCount} Duplikat(e) in den Papierkorb verschoben (${formatBytes(res.freedBytes)}). ${res.keptCount} Original(e) blieben erhalten${skippedHint}.`
      );
      await loadDuplicates();
      onWorkspaceRefresh();
    } catch (err: unknown) {
      setError(
        err instanceof Error ? err.message : 'Duplikate konnten nicht gelöscht werden.'
      );
    } finally {
      setBulkDeleting(false);
    }
  }

  const canBulkDeleteNow = canDelete && bulkDeletePreview.deletableCount > 0;

  return (
    <div className="space-y-5">
      {/* Header & Primary Action */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
            Duplikate prüfen &amp; bereinigen
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Findet identische Dateien anhand ihrer SHA-256-Prüfsumme sowie inhaltsgleiche Dokumente
            zur gezielten Prüfung.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void loadDuplicates()}
            disabled={loading}
            className="px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-lg transition-colors inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Neu prüfen</span>
          </button>

          {canDelete && (
            <button
              type="button"
              disabled={!canBulkDeleteNow || loading}
              onClick={() => setConfirmDeleteAllOpen(true)}
              className="px-3.5 py-2 text-xs font-medium text-white bg-red-600 hover:bg-red-700 disabled:bg-slate-300 dark:disabled:bg-slate-800 disabled:text-slate-500 rounded-lg transition-colors inline-flex items-center gap-1.5 cursor-pointer disabled:cursor-not-allowed"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>
                Duplikate jetzt alle löschen
                {bulkDeletePreview.deletableCount > 0
                  ? ` (${bulkDeletePreview.deletableCount})`
                  : ''}
              </span>
            </button>
          )}
        </div>
      </div>

      {/* Feedback / Error Banners */}
      {feedback && (
        <div className="p-3 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 text-xs text-emerald-800 dark:text-emerald-300 flex items-center justify-between gap-3">
          <span className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{feedback}</span>
          </span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="p-1 text-emerald-700 dark:text-emerald-400 hover:opacity-75 cursor-pointer"
            aria-label="Hinweis schließen"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {error && (
        <div className="p-3 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300 flex items-center justify-between gap-3">
          <span className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </span>
          <button
            type="button"
            onClick={() => setError(null)}
            className="p-1 text-red-600 dark:text-red-400 hover:opacity-75 cursor-pointer"
            aria-label="Fehlermeldung schließen"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Summary KPIs */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4">
          <p className="text-[11px] font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Exakte Duplikate
          </p>
          <p className="text-2xl font-semibold text-slate-900 dark:text-slate-100 mt-1 tabular-nums">
            {summary.exactDuplicateDocs}
          </p>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
            in {summary.exactGroupCount}{' '}
            {summary.exactGroupCount === 1 ? 'Gruppe' : 'Gruppen'}
          </p>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4">
          <p className="text-[11px] font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Einsparbarer Speicher
          </p>
          <p className="text-2xl font-semibold text-slate-900 dark:text-slate-100 mt-1 tabular-nums">
            {formatBytes(summary.reclaimableExactBytes)}
          </p>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
            durch Entfernen doppelter Dateien
          </p>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4">
          <p className="text-[11px] font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Inhaltsgleiche Treffer
          </p>
          <p className="text-2xl font-semibold text-slate-900 dark:text-slate-100 mt-1 tabular-nums">
            {summary.contentDuplicateDocs}
          </p>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
            {summary.contentGroupCount}{' '}
            {summary.contentGroupCount === 1 ? 'Gruppe' : 'Gruppen'} zur manuellen Prüfung
          </p>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4">
          <p className="text-[11px] font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Original-Regel
          </p>
          <div className="mt-2 inline-flex rounded-lg bg-slate-100 dark:bg-slate-800 p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setKeepStrategy('oldest')}
              className={`px-2.5 py-1 rounded-md font-medium transition-colors cursor-pointer ${
                keepStrategy === 'oldest'
                  ? 'bg-white dark:bg-slate-900 text-teal-800 dark:text-teal-300 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              Ältestes behalten
            </button>
            <button
              type="button"
              onClick={() => setKeepStrategy('newest')}
              className={`px-2.5 py-1 rounded-md font-medium transition-colors cursor-pointer ${
                keepStrategy === 'newest'
                  ? 'bg-white dark:bg-slate-900 text-teal-800 dark:text-teal-300 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              Neuestes behalten
            </button>
          </div>
        </div>
      </div>

      {/* Filter Toolbar */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-3.5 flex flex-col md:flex-row md:items-center gap-3">
        <div className="relative flex-1 min-w-0">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Nach Titel, Dateiname, ASN, Absender oder Prüfsumme filtern…"
            className="w-full pl-9 pr-3 py-2 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/30 text-slate-900 dark:text-slate-100"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg bg-slate-100 dark:bg-slate-800 p-0.5 text-xs">
            {(
              [
                { key: 'all', label: `Alle (${summary.totalGroups})` },
                { key: 'exact', label: `Exakte Dateien (${summary.exactGroupCount})` },
                { key: 'content', label: `Inhaltsgleich (${summary.contentGroupCount})` },
              ] as const
            ).map((opt) => (
              <button
                key={opt.key}
                type="button"
                onClick={() => setMatchFilter(opt.key)}
                className={`px-2.5 py-1.5 rounded-md font-medium transition-colors whitespace-nowrap cursor-pointer ${
                  matchFilter === opt.key
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {canCrossUser && (
            <label className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs text-slate-700 dark:text-slate-300 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={crossUser}
                onChange={(e) => setCrossUser(e.target.checked)}
                className="rounded border-slate-300 dark:border-slate-600 text-teal-700 focus:ring-teal-600"
              />
              <Users className="w-3.5 h-3.5 text-slate-400" />
              <span>Benutzerübergreifend</span>
            </label>
          )}
        </div>
      </div>

      {/* Groups Content */}
      {loading && groups.length === 0 ? (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-10 text-center text-sm text-slate-500 dark:text-slate-400">
          Dokumente werden auf Duplikate geprüft…
        </div>
      ) : filteredGroups.length === 0 ? (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-10 text-center space-y-2">
          <div className="w-10 h-10 rounded-full bg-emerald-50 dark:bg-emerald-950/50 text-emerald-600 dark:text-emerald-400 mx-auto flex items-center justify-center">
            <CheckCircle2 className="w-5 h-5" />
          </div>
          <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            {groups.length === 0
              ? 'Keine Duplikate gefunden'
              : 'Keine Duplikate entsprechen dem aktuellen Filter'}
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
            {groups.length === 0
              ? 'Alle aktiven Dokumente haben derzeit eine eindeutige Datei-Prüfsumme und eindeutigen Textinhalt.'
              : 'Passe den Suchbegriff oder den Filter oben an, um weitere Gruppen anzuzeigen.'}
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {filteredGroups.map((group) => {
            const keepIndex = keepStrategy === 'newest' ? group.documents.length - 1 : 0;
            const groupDeletableSurplus = group.documents.filter(
              (doc, idx) => idx !== keepIndex && doc.access?.canDelete
            ).length;
            const isExact = group.matchType === 'exact';

            return (
              <section
                key={group.key}
                className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden"
              >
                {/* Group Header */}
                <div className="px-4 py-3 bg-slate-50/80 dark:bg-slate-950/60 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2.5 min-w-0">
                    <span
                      className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md text-[11px] font-medium border ${
                        isExact
                          ? 'bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-800/70'
                          : 'bg-sky-50 dark:bg-sky-950/50 text-sky-800 dark:text-sky-300 border-sky-200 dark:border-sky-800/70'
                      }`}
                    >
                      <Copy className="w-3 h-3" />
                      {isExact ? 'Exakte Datei' : 'Inhaltsgleich (Text)'}
                    </span>

                    <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                      {group.documents.length} Kopien ({group.duplicateCount}{' '}
                      {group.duplicateCount === 1 ? 'Duplikat' : 'Duplikate'})
                    </span>

                    <span className="text-xs text-slate-500 dark:text-slate-400">
                      · {formatBytes(group.fileSize)} pro Datei
                    </span>

                    {group.checksum && (
                      <span
                        className="text-[11px] font-mono text-slate-500 dark:text-slate-400"
                        title="SHA-256 Prüfsumme (gekürzt)"
                      >
                        · SHA-256: {group.checksum}
                      </span>
                    )}

                    {group.ownerName && (
                      <span className="text-[11px] text-slate-500 dark:text-slate-400">
                        · Eigentümer: {group.ownerName}
                      </span>
                    )}
                  </div>

                  {/* Per-group cleanup for exact duplicates */}
                  {isExact && canDelete && groupDeletableSurplus > 0 && (
                    <div className="flex items-center gap-2 shrink-0">
                      {confirmGroupKey === group.key ? (
                        <>
                          <span className="text-[11px] text-red-700 dark:text-red-400 font-medium">
                            {groupDeletableSurplus} Duplikat(e) in Papierkorb?
                          </span>
                          <button
                            type="button"
                            disabled={busyGroupKey === group.key}
                            onClick={() => void handleDeleteGroupDuplicates(group)}
                            className="px-2.5 py-1 text-[11px] font-medium text-white bg-red-600 hover:bg-red-700 rounded-md inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                          >
                            <Check className="w-3 h-3" />
                            <span>Bestätigen</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmGroupKey(null)}
                            className="px-2 py-1 text-[11px] text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800 rounded-md cursor-pointer"
                          >
                            Abbrechen
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmGroupKey(group.key)}
                          className="px-2.5 py-1 text-[11px] font-medium text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/50 border border-red-200 dark:border-red-900/70 rounded-md transition-colors inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Trash2 className="w-3 h-3" />
                          <span>
                            {groupDeletableSurplus}{' '}
                            {groupDeletableSurplus === 1 ? 'Duplikat' : 'Duplikate'} bereinigen
                          </span>
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {/* Documents Inside Group */}
                <div className="divide-y divide-slate-100 dark:divide-slate-800/80">
                  {group.documents.map((doc, idx) => {
                    const isOriginalRecommendation = idx === keepIndex;
                    const docCanDelete = Boolean(doc.access?.canDelete);
                    const isConfirmingThis = confirmDocId === doc.id;
                    const isBusyThis = busyDocId === doc.id;

                    return (
                      <div
                        key={doc.id}
                        className="px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-slate-50/70 dark:hover:bg-slate-800/30 transition-colors"
                      >
                        <div className="flex items-start gap-3 min-w-0 flex-1">
                          <div className="mt-0.5 shrink-0">
                            <FileText className="w-4 h-4 text-slate-400" />
                          </div>
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              {isExact && (
                                <span
                                  className={`px-1.5 py-0.5 rounded text-[10px] font-semibold uppercase tracking-wide ${
                                    isOriginalRecommendation
                                      ? 'bg-teal-50 dark:bg-teal-950/60 text-teal-800 dark:text-teal-300 border border-teal-200 dark:border-teal-800'
                                      : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700'
                                  }`}
                                >
                                  {isOriginalRecommendation ? 'Original behalten' : 'Duplikat'}
                                </span>
                              )}
                              {!doc.is_read && (
                                <span
                                  className="w-2 h-2 rounded-full bg-teal-600 dark:bg-teal-400 shrink-0"
                                  title="Ungelesen"
                                />
                              )}
                              <button
                                type="button"
                                onClick={() => onSelectDocument(doc.id)}
                                className="text-sm font-medium text-slate-900 dark:text-slate-100 hover:text-teal-700 dark:hover:text-teal-400 text-left truncate cursor-pointer"
                              >
                                {doc.title}
                              </button>
                              <span className="text-[11px] font-mono text-slate-400 shrink-0">
                                {doc.archive_serial_number}
                              </span>
                            </div>

                            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-500 dark:text-slate-400">
                              <span className="truncate max-w-[260px]" title={doc.original_filename}>
                                Datei: <span className="font-mono">{doc.original_filename}</span>
                              </span>
                              <span>Importiert: {formatDateTimeDe(doc.created_at)}</span>
                              {doc.document_date && (
                                <span>Datum: {formatDateDe(doc.document_date)}</span>
                              )}
                              {doc.correspondent_name && (
                                <span>Absender: {doc.correspondent_name}</span>
                              )}
                              {crossUser && <span>Eigentümer: {doc.owner_name}</span>}
                              <span>{formatBytes(doc.file_size)}</span>
                            </div>

                            {doc.tags && doc.tags.length > 0 && (
                              <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                                {doc.tags.map((tag) => (
                                  <span
                                    key={tag.id}
                                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300"
                                  >
                                    <span
                                      className="w-1.5 h-1.5 rounded-full shrink-0"
                                      style={{ backgroundColor: tag.color || '#0f766e' }}
                                    />
                                    {tag.name}
                                  </span>
                                ))}
                              </div>
                            )}
                          </div>
                        </div>

                        {/* Row Actions: Inspect & Delete */}
                        <div className="flex items-center gap-2 shrink-0 sm:pl-2">
                          <button
                            type="button"
                            onClick={() => onSelectDocument(doc.id)}
                            className="px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-lg transition-colors inline-flex items-center gap-1.5 cursor-pointer"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            <span>Ansehen</span>
                          </button>

                          {docCanDelete &&
                            (isConfirmingThis ? (
                              <div className="inline-flex items-center gap-1">
                                <button
                                  type="button"
                                  disabled={isBusyThis}
                                  onClick={() => void handleDeleteSingle(doc)}
                                  className="px-2.5 py-1.5 text-xs font-medium text-white bg-red-600 hover:bg-red-700 rounded-lg transition-colors inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                                >
                                  <Check className="w-3.5 h-3.5" />
                                  <span>{isBusyThis ? 'Lösche…' : 'Löschen'}</span>
                                </button>
                                <button
                                  type="button"
                                  disabled={isBusyThis}
                                  onClick={() => setConfirmDocId(null)}
                                  className="p-1.5 text-slate-500 hover:text-slate-900 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg cursor-pointer"
                                  aria-label="Abbrechen"
                                >
                                  <X className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setConfirmDocId(doc.id)}
                                className="px-2.5 py-1.5 text-xs font-medium text-red-700 dark:text-red-400 bg-white dark:bg-slate-900 border border-red-200 dark:border-red-900/70 hover:bg-red-50 dark:hover:bg-red-950/40 rounded-lg transition-colors inline-flex items-center gap-1.5 cursor-pointer"
                                title="Dokument in den Papierkorb verschieben"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                                <span>Löschen</span>
                              </button>
                            ))}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            );
          })}
        </div>
      )}

      {/* Warning Modal: "Duplikate jetzt alle löschen" */}
      {confirmDeleteAllOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-all-duplicates-title"
        >
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl max-w-lg w-full shadow-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-red-200/80 dark:border-red-900/60 bg-red-50/70 dark:bg-red-950/30 flex items-start gap-3">
              <div className="w-9 h-9 rounded-lg bg-red-100 dark:bg-red-950/80 text-red-600 dark:text-red-400 flex items-center justify-center shrink-0 mt-0.5">
                <ShieldAlert className="w-5 h-5" />
              </div>
              <div className="min-w-0 flex-1">
                <h3
                  id="delete-all-duplicates-title"
                  className="text-sm font-semibold text-red-900 dark:text-red-200"
                >
                  Warnung: Alle exakten Duplikate jetzt löschen?
                </h3>
                <p className="text-xs text-red-800/90 dark:text-red-300/90 mt-0.5">
                  Bitte prüfe die Auswahl sorgfältig, bevor alle überzähligen Kopien auf einmal
                  entfernt werden.
                </p>
              </div>
              <button
                type="button"
                disabled={bulkDeleting}
                onClick={() => setConfirmDeleteAllOpen(false)}
                className="p-1 text-red-700/70 hover:text-red-900 dark:text-red-300/70 dark:hover:text-red-100 cursor-pointer"
                aria-label="Dialog schließen"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4 text-xs text-slate-700 dark:text-slate-300">
              {/* Keep strategy choice */}
              <div className="space-y-2">
                <p className="font-medium text-slate-900 dark:text-slate-100">
                  Welche Kopie soll pro Duplikat-Gruppe erhalten bleiben?
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <button
                    type="button"
                    disabled={bulkDeleting}
                    onClick={() => setKeepStrategy('oldest')}
                    className={`p-3 rounded-lg border text-left transition-colors cursor-pointer ${
                      keepStrategy === 'oldest'
                        ? 'border-teal-600 bg-teal-50/70 dark:bg-teal-950/40 text-teal-900 dark:text-teal-200'
                        : 'border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800/50'
                    }`}
                  >
                    <p className="font-semibold">Ältestes Dokument behalten</p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                      Empfohlen – behält den ersten Import inkl. bestehender Bearbeitung.
                    </p>
                  </button>
                  <button
                    type="button"
                    disabled={bulkDeleting}
                    onClick={() => setKeepStrategy('newest')}
                    className={`p-3 rounded-lg border text-left transition-colors cursor-pointer ${
                      keepStrategy === 'newest'
                        ? 'border-teal-600 bg-teal-50/70 dark:bg-teal-950/40 text-teal-900 dark:text-teal-200'
                        : 'border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800/50'
                    }`}
                  >
                    <p className="font-semibold">Neuestes Dokument behalten</p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                      Behält den zuletzt importierten Eintrag und löscht ältere Kopien.
                    </p>
                  </button>
                </div>
              </div>

              {/* Impact Breakdown */}
              <div className="p-3.5 rounded-lg bg-slate-50 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800 space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-slate-500 dark:text-slate-400">
                    Betroffene Duplikat-Gruppen (exakte Datei):
                  </span>
                  <span className="font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
                    {bulkDeletePreview.affectedGroups}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-slate-500 dark:text-slate-400">
                    Originale bleiben erhalten:
                  </span>
                  <span className="font-semibold text-teal-700 dark:text-teal-400 tabular-nums">
                    {bulkDeletePreview.keptCount}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-slate-500 dark:text-slate-400">
                    Duplikate werden gelöscht:
                  </span>
                  <span className="font-semibold text-red-700 dark:text-red-400 tabular-nums">
                    {bulkDeletePreview.deletableCount} ({formatBytes(bulkDeletePreview.freedBytes)})
                  </span>
                </div>
                {bulkDeletePreview.protectedCount > 0 && (
                  <div className="flex items-center justify-between text-amber-700 dark:text-amber-400">
                    <span>Ohne Löschberechtigung (werden übersprungen):</span>
                    <span className="font-semibold tabular-nums">
                      {bulkDeletePreview.protectedCount}
                    </span>
                  </div>
                )}
              </div>

              <div className="p-3 rounded-lg bg-amber-50/80 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/70 text-[11px] text-amber-900 dark:text-amber-200 space-y-1">
                <p className="font-medium">Sicherheitshinweis:</p>
                <p>
                  Es werden ausschließlich <strong>exakt identische Dateien</strong> (gleiche
                  SHA-256-Prüfsumme) bereinigt – inhaltsgleiche Text-Treffer bleiben unangetastet.
                  Gelöschte Duplikate landen zunächst {formatRetentionHint(retentionDays)} und
                  können dort bei Bedarf wiederhergestellt werden.
                </p>
              </div>
            </div>

            <div className="px-5 py-3.5 border-t border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={bulkDeleting}
                onClick={() => setConfirmDeleteAllOpen(false)}
                className="px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-lg transition-colors cursor-pointer disabled:opacity-50"
              >
                Abbrechen
              </button>
              <button
                type="button"
                disabled={bulkDeleting || bulkDeletePreview.deletableCount === 0}
                onClick={() => void handleDeleteAllDuplicates()}
                className="px-4 py-2 text-xs font-medium text-white bg-red-600 hover:bg-red-700 rounded-lg transition-colors inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>
                  {bulkDeleting
                    ? 'Lösche Duplikate…'
                    : `Ja, ${bulkDeletePreview.deletableCount} Duplikate jetzt löschen`}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
