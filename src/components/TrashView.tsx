import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Clock,
  RefreshCw,
  RotateCcw,
  Search,
  Settings,
  Trash2,
  X,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import type { DocumentRecord } from '../types';

interface TrashViewProps {
  documents: DocumentRecord[];
  retentionDays: number;
  totalSizeBytes: number;
  loading: boolean;
  canManageSettings: boolean;
  onRefresh: () => void;
  onOpenRetentionSettings: () => void;
}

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

function formatRetentionShort(days: number): string {
  if (days <= 0) return 'Keine automatische Löschung';
  if (days === 1) return '1 Tag';
  if (days === 7) return '7 Tage';
  if (days === 14) return '14 Tage';
  if (days === 30) return '30 Tage';
  if (days === 60) return '60 Tage';
  if (days === 90) return '90 Tage';
  if (days === 180) return '180 Tage';
  if (days === 365) return '1 Jahr (365 Tage)';
  return `${days.toLocaleString('de-DE')} Tage`;
}

function formatRemainingDays(expiresAt: string | null | undefined, retentionDays: number): {
  label: string;
  urgent: boolean;
} {
  if (retentionDays <= 0 || !expiresAt) {
    return { label: 'Kein Ablaufdatum', urgent: false };
  }
  const expDate = parseSqlDate(expiresAt);
  if (!expDate) return { label: '–', urgent: false };
  const diffMs = expDate.getTime() - Date.now();
  if (diffMs <= 0) {
    return { label: 'Fällig zur Bereinigung', urgent: true };
  }
  const daysLeft = Math.ceil(diffMs / 86_400_000);
  if (daysLeft <= 1) {
    return { label: 'Noch < 1 Tag', urgent: true };
  }
  if (daysLeft <= 3) {
    return { label: `Noch ${daysLeft} Tage`, urgent: true };
  }
  return { label: `Noch ${daysLeft} Tage`, urgent: false };
}

export const TrashView: React.FC<TrashViewProps> = ({
  documents,
  retentionDays,
  totalSizeBytes,
  loading,
  canManageSettings,
  onRefresh,
  onOpenRetentionSettings,
}) => {
  const [query, setQuery] = useState('');
  const [ownerFilter, setOwnerFilter] = useState<string>('all');
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [bulkBusy, setBulkBusy] = useState<'restore' | 'delete' | 'empty' | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const [confirmEmptyOpen, setConfirmEmptyOpen] = useState(false);
  const [confirmBulkDeleteOpen, setConfirmBulkDeleteOpen] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const distinctOwners = useMemo(() => {
    const map = new Map<string, string>();
    for (const d of documents) {
      const key = d.owner_id != null ? String(d.owner_id) : 'unassigned';
      if (!map.has(key)) {
        map.set(key, d.owner_name || 'Nicht zugewiesen');
      }
    }
    return Array.from(map.entries()).sort((a, b) => a[1].localeCompare(b[1], 'de'));
  }, [documents]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return documents.filter((doc) => {
      if (ownerFilter !== 'all') {
        const docOwnerKey = doc.owner_id != null ? String(doc.owner_id) : 'unassigned';
        if (docOwnerKey !== ownerFilter) return false;
      }
      if (!q) return true;
      return (
        doc.title.toLowerCase().includes(q) ||
        doc.archive_serial_number.toLowerCase().includes(q) ||
        doc.original_filename.toLowerCase().includes(q) ||
        (doc.correspondent_name || '').toLowerCase().includes(q) ||
        (doc.document_type_name || '').toLowerCase().includes(q) ||
        (doc.owner_name || '').toLowerCase().includes(q)
      );
    });
  }, [documents, query, ownerFilter]);

  const visibleSelectedIds = useMemo(() => {
    const visibleSet = new Set(filtered.map((d) => d.id));
    return selectedIds.filter((id) => visibleSet.has(id));
  }, [filtered, selectedIds]);

  const allVisibleSelected =
    filtered.length > 0 && visibleSelectedIds.length === filtered.length;

  function toggleSelect(id: number) {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  }

  function toggleSelectAll() {
    if (allVisibleSelected) {
      const visibleSet = new Set(filtered.map((d) => d.id));
      setSelectedIds((prev) => prev.filter((id) => !visibleSet.has(id)));
    } else {
      setSelectedIds(filtered.map((d) => d.id));
    }
  }

  async function handleRestore(doc: DocumentRecord) {
    setError(null);
    setFeedback(null);
    setBusyId(doc.id);
    try {
      await apiRequest(`/api/v1/trash/${doc.id}/restore`, { method: 'POST' });
      setSelectedIds((prev) => prev.filter((id) => id !== doc.id));
      setConfirmDeleteId(null);
      setFeedback(`„${doc.title}“ wurde wiederhergestellt.`);
      onRefresh();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Dokument konnte nicht wiederhergestellt werden.');
    } finally {
      setBusyId(null);
    }
  }

  async function handlePermanentDelete(doc: DocumentRecord) {
    setError(null);
    setFeedback(null);
    setBusyId(doc.id);
    try {
      await apiRequest(`/api/v1/trash/${doc.id}`, { method: 'DELETE' });
      setSelectedIds((prev) => prev.filter((id) => id !== doc.id));
      setConfirmDeleteId(null);
      setFeedback(`„${doc.title}“ wurde endgültig gelöscht.`);
      onRefresh();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Dokument konnte nicht endgültig gelöscht werden.');
    } finally {
      setBusyId(null);
    }
  }

  async function handleBulkRestore() {
    if (visibleSelectedIds.length === 0) return;
    setError(null);
    setFeedback(null);
    setBulkBusy('restore');
    let restoredCount = 0;
    let failedCount = 0;
    try {
      for (const id of visibleSelectedIds) {
        try {
          await apiRequest(`/api/v1/trash/${id}/restore`, { method: 'POST' });
          restoredCount += 1;
        } catch {
          failedCount += 1;
        }
      }
      setSelectedIds([]);
      setFeedback(
        failedCount > 0
          ? `${restoredCount} Dokument(e) wiederhergestellt, ${failedCount} fehlgeschlagen.`
          : `${restoredCount} Dokument(e) wurden wiederhergestellt.`
      );
      onRefresh();
    } finally {
      setBulkBusy(null);
    }
  }

  async function handleBulkDelete() {
    if (visibleSelectedIds.length === 0) return;
    setError(null);
    setFeedback(null);
    setBulkBusy('delete');
    try {
      const res = await apiRequest<{ ok: boolean; deletedCount: number; freedBytes: number }>(
        '/api/v1/trash/empty',
        {
          method: 'POST',
          body: JSON.stringify({ ids: visibleSelectedIds }),
        }
      );
      setSelectedIds([]);
      setConfirmBulkDeleteOpen(false);
      setFeedback(
        `${res.deletedCount} ausgewählte(s) Dokument(e) endgültig gelöscht (${formatBytes(res.freedBytes)} freigegeben).`
      );
      onRefresh();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Auswahl konnte nicht gelöscht werden.');
    } finally {
      setBulkBusy(null);
    }
  }

  async function handleEmptyTrash() {
    setError(null);
    setFeedback(null);
    setBulkBusy('empty');
    try {
      const res = await apiRequest<{ ok: boolean; deletedCount: number; freedBytes: number }>(
        '/api/v1/trash/empty',
        {
          method: 'POST',
          body: JSON.stringify({}),
        }
      );
      setSelectedIds([]);
      setConfirmEmptyOpen(false);
      setFeedback(
        res.deletedCount > 0
          ? `Papierkorb geleert: ${res.deletedCount} Dokument(e) endgültig entfernt (${formatBytes(res.freedBytes)} freigegeben).`
          : 'Der Papierkorb war bereits leer.'
      );
      onRefresh();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Papierkorb konnte nicht geleert werden.');
    } finally {
      setBulkBusy(null);
    }
  }

  return (
    <div className="space-y-6">
      {/* Header & Retention Summary */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="font-display text-xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
            Papierkorb
          </h2>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
            Gelöschte Dokumente bleiben hier vorübergehend erhalten und können jederzeit samt
            verknüpften Kalendereinträgen wiederhergestellt werden.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {canManageSettings && (
            <button
              type="button"
              onClick={onOpenRetentionSettings}
              className="px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <Settings className="w-3.5 h-3.5" />
              Aufbewahrungsdauer
            </button>
          )}
          <button
            type="button"
            onClick={onRefresh}
            disabled={loading}
            className="px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Aktualisieren
          </button>
          {documents.length > 0 && (
            <button
              type="button"
              disabled={bulkBusy !== null}
              onClick={() => {
                setConfirmEmptyOpen((prev) => !prev);
                setConfirmBulkDeleteOpen(false);
              }}
              className="px-3.5 py-2 text-xs font-medium text-red-700 dark:text-red-400 bg-white dark:bg-slate-900 border border-red-200 dark:border-red-900 hover:bg-red-50 dark:hover:bg-red-950/40 disabled:opacity-50 rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Papierkorb leeren
            </button>
          )}
        </div>
      </div>

      {/* Inline summary metrics */}
      <dl className="grid grid-cols-1 sm:grid-cols-3 gap-4 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
        <div>
          <dt className="text-xs text-slate-500 dark:text-slate-400">Dokumente im Papierkorb</dt>
          <dd className="font-mono text-xl font-semibold tabular-nums text-slate-900 dark:text-slate-100 mt-0.5">
            {documents.length.toLocaleString('de-DE')}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-slate-500 dark:text-slate-400">Belegter Speicher</dt>
          <dd className="font-mono text-xl font-semibold tabular-nums text-slate-900 dark:text-slate-100 mt-0.5">
            {formatBytes(totalSizeBytes)}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-slate-500 dark:text-slate-400">Aufbewahrungsfrist</dt>
          <dd className="text-sm font-semibold text-slate-900 dark:text-slate-100 mt-1 flex items-center gap-1.5">
            <Clock className="w-4 h-4 text-teal-700 dark:text-teal-400 shrink-0" />
            <span>
              {retentionDays > 0
                ? `Automatische Löschung nach ${formatRetentionShort(retentionDays)}`
                : 'Keine automatische Löschung'}
            </span>
          </dd>
        </div>
      </dl>

      {/* Confirm empty trash bar */}
      {confirmEmptyOpen && (
        <div className="bg-red-50/80 dark:bg-red-950/30 border border-red-200 dark:border-red-900/70 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-start gap-2.5 text-sm text-red-900 dark:text-red-200">
            <AlertTriangle className="w-4 h-4 text-red-600 dark:text-red-400 mt-0.5 shrink-0" />
            <span>
              Möchten Sie alle <strong>{documents.length}</strong> sichtbaren Dokumente im
              Papierkorb unwiderruflich inklusive Dateien und Kalendereinträgen löschen?
            </span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setConfirmEmptyOpen(false)}
              disabled={bulkBusy === 'empty'}
              className="px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
            >
              Abbrechen
            </button>
            <button
              type="button"
              onClick={() => void handleEmptyTrash()}
              disabled={bulkBusy === 'empty'}
              className="px-3.5 py-1.5 text-xs font-medium text-white bg-red-600 hover:bg-red-700 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
            >
              {bulkBusy === 'empty' ? 'Wird geleert…' : 'Jetzt endgültig leeren'}
            </button>
          </div>
        </div>
      )}

      {feedback && (
        <div className="bg-teal-50 dark:bg-teal-950/40 border border-teal-200 dark:border-teal-900 text-teal-900 dark:text-teal-200 rounded-xl px-4 py-3 text-sm flex items-center justify-between gap-3">
          <span>{feedback}</span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="text-teal-700 dark:text-teal-300 hover:opacity-75 cursor-pointer"
            aria-label="Hinweis schließen"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {error && (
        <div className="bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-red-800 dark:text-red-200 rounded-xl px-4 py-3 text-sm flex items-center justify-between gap-3">
          <span>{error}</span>
          <button
            type="button"
            onClick={() => setError(null)}
            className="text-red-700 dark:text-red-300 hover:opacity-75 cursor-pointer"
            aria-label="Fehlermeldung schließen"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Search, Owner Filter & Bulk Actions */}
      {documents.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3 flex-1 min-w-[260px]">
            <div className="relative flex-1 max-w-md min-w-[220px]">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Im Papierkorb suchen (Titel, ASN, Absender, Dateiname)…"
                className="w-full pl-9 pr-3 py-2 text-sm bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 placeholder:text-slate-400"
              />
            </div>

            {distinctOwners.length > 1 && (
              <select
                value={ownerFilter}
                onChange={(e) => setOwnerFilter(e.target.value)}
                aria-label="Nach Eigentümer filtern"
                className="px-3 py-2 text-sm bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
              >
                <option value="all">Alle Eigentümer</option>
                {distinctOwners.map(([id, name]) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </select>
            )}
          </div>

          {visibleSelectedIds.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-mono tabular-nums text-slate-600 dark:text-slate-400">
                {visibleSelectedIds.length} ausgewählt
              </span>
              <button
                type="button"
                disabled={bulkBusy !== null}
                onClick={() => void handleBulkRestore()}
                className="px-3 py-1.5 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-50 rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                {bulkBusy === 'restore' ? 'Stellt wieder her…' : 'Wiederherstellen'}
              </button>
              {!confirmBulkDeleteOpen ? (
                <button
                  type="button"
                  disabled={bulkBusy !== null}
                  onClick={() => setConfirmBulkDeleteOpen(true)}
                  className="px-3 py-1.5 text-xs font-medium text-red-700 dark:text-red-400 border border-red-200 dark:border-red-900 hover:bg-red-50 dark:hover:bg-red-950/40 disabled:opacity-50 rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Auswahl löschen
                </button>
              ) : (
                <div className="inline-flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={bulkBusy !== null}
                    onClick={() => void handleBulkDelete()}
                    className="px-3 py-1.5 text-xs font-medium text-white bg-red-600 hover:bg-red-700 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
                  >
                    {bulkBusy === 'delete' ? 'Löscht…' : 'Endgültig bestätigen'}
                  </button>
                  <button
                    type="button"
                    disabled={bulkBusy !== null}
                    onClick={() => setConfirmBulkDeleteOpen(false)}
                    className="px-2.5 py-1.5 text-xs text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white cursor-pointer"
                  >
                    Abbrechen
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Document Table / Empty State */}
      {loading && documents.length === 0 ? (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-10 text-center text-sm text-slate-500">
          Papierkorb wird geladen…
        </div>
      ) : documents.length === 0 ? (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-12 text-center space-y-2">
          <Trash2 className="w-8 h-8 text-slate-300 dark:text-slate-700 mx-auto" />
          <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            Der Papierkorb ist leer
          </h3>
          <p className="text-sm text-slate-500 dark:text-slate-400 max-w-md mx-auto">
            Wenn Sie ein Dokument löschen, wird es zunächst hier abgelegt und{' '}
            {retentionDays > 0
              ? `nach ${formatRetentionShort(retentionDays)} automatisch endgültig entfernt.`
              : 'bleibt bis zur manuellen endgültigen Löschung erhalten.'}
          </p>
        </div>
      ) : filtered.length === 0 ? (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-10 text-center text-sm text-slate-500">
          Keine gelöschten Dokumente für diesen Filter gefunden.
        </div>
      ) : (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 text-xs font-medium text-slate-500 dark:text-slate-400">
                  <th className="py-3 pl-4 pr-2 w-10">
                    <button
                      type="button"
                      onClick={toggleSelectAll}
                      aria-label="Alle auswählen"
                      className={`w-4 h-4 rounded border flex items-center justify-center transition-colors cursor-pointer ${
                        allVisibleSelected
                          ? 'bg-teal-700 border-teal-700 text-white'
                          : 'border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900'
                      }`}
                    >
                      {allVisibleSelected && <Check className="w-3 h-3" />}
                    </button>
                  </th>
                  <th className="py-3 px-3">Dokument</th>
                  <th className="py-3 px-3 hidden md:table-cell">Eigentümer</th>
                  <th className="py-3 px-3 hidden lg:table-cell">Gelöscht am</th>
                  <th className="py-3 px-3">Ablauf</th>
                  <th className="py-3 pl-3 pr-4 text-right">Aktionen</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800 text-sm">
                {filtered.map((doc) => {
                  const isSelected = selectedIds.includes(doc.id);
                  const isBusy = busyId === doc.id || bulkBusy !== null;
                  const isConfirmingDelete = confirmDeleteId === doc.id;
                  const expiry = formatRemainingDays(doc.expires_at, retentionDays);
                  const docTotalSize =
                    Math.max(0, Number(doc.file_size || 0)) +
                    Math.max(0, Number(doc.archive_size || 0));

                  return (
                    <tr
                      key={doc.id}
                      className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition-colors"
                    >
                      <td className="py-3.5 pl-4 pr-2 align-top">
                        <button
                          type="button"
                          onClick={() => toggleSelect(doc.id)}
                          aria-label={`${doc.title} auswählen`}
                          className={`mt-0.5 w-4 h-4 rounded border flex items-center justify-center transition-colors cursor-pointer ${
                            isSelected
                              ? 'bg-teal-700 border-teal-700 text-white'
                              : 'border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900'
                          }`}
                        >
                          {isSelected && <Check className="w-3 h-3" />}
                        </button>
                      </td>
                      <td className="py-3.5 px-3 align-top">
                        <div className="font-medium text-slate-900 dark:text-slate-100 leading-snug">
                          {doc.title}
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500 dark:text-slate-400">
                          <span className="font-mono tabular-nums">{doc.archive_serial_number}</span>
                          {doc.correspondent_name && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>{doc.correspondent_name}</span>
                            </>
                          )}
                          {doc.document_type_name && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>{doc.document_type_name}</span>
                            </>
                          )}
                          <span aria-hidden="true">·</span>
                          <span className="font-mono tabular-nums">{formatBytes(docTotalSize)}</span>
                        </div>
                        <div className="mt-1 text-xs text-slate-500 dark:text-slate-400 md:hidden">
                          {doc.owner_name} · Gelöscht: {formatDateTimeDe(doc.deleted_at)}
                        </div>
                      </td>
                      <td className="py-3.5 px-3 align-top hidden md:table-cell text-xs text-slate-700 dark:text-slate-300">
                        <div>{doc.owner_name}</div>
                        {doc.deleted_by_name && doc.deleted_by_name !== doc.owner_name && (
                          <div className="text-slate-500 dark:text-slate-400 mt-0.5">
                            Gelöscht von {doc.deleted_by_name}
                          </div>
                        )}
                      </td>
                      <td className="py-3.5 px-3 align-top hidden lg:table-cell font-mono text-xs tabular-nums text-slate-600 dark:text-slate-400 whitespace-nowrap">
                        {formatDateTimeDe(doc.deleted_at)}
                      </td>
                      <td className="py-3.5 px-3 align-top text-xs whitespace-nowrap">
                        <span
                          className={`font-medium tabular-nums ${
                            expiry.urgent
                              ? 'text-amber-700 dark:text-amber-400'
                              : 'text-slate-600 dark:text-slate-400'
                          }`}
                        >
                          {expiry.label}
                        </span>
                      </td>
                      <td className="py-3.5 pl-3 pr-4 align-top text-right whitespace-nowrap">
                        {isConfirmingDelete ? (
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handlePermanentDelete(doc)}
                              className="px-2.5 py-1.5 text-xs font-medium text-white bg-red-600 hover:bg-red-700 disabled:opacity-50 rounded-lg transition-colors cursor-pointer"
                            >
                              {busyId === doc.id ? 'Löscht…' : 'Endgültig löschen'}
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => setConfirmDeleteId(null)}
                              className="px-2 py-1.5 text-xs text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer"
                            >
                              Abbrechen
                            </button>
                          </div>
                        ) : (
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleRestore(doc)}
                              className="px-3 py-1.5 text-xs font-medium text-teal-800 dark:text-teal-300 bg-teal-50 dark:bg-teal-950/50 hover:bg-teal-100 dark:hover:bg-teal-950/80 disabled:opacity-50 rounded-lg transition-colors inline-flex items-center gap-1.5 cursor-pointer"
                            >
                              <RotateCcw className="w-3.5 h-3.5" />
                              Wiederherstellen
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => setConfirmDeleteId(doc.id)}
                              className="px-2.5 py-1.5 text-xs font-medium text-red-700 dark:text-red-400 border border-red-200 dark:border-red-900/80 hover:bg-red-50 dark:hover:bg-red-950/40 disabled:opacity-50 rounded-lg transition-colors inline-flex items-center gap-1 cursor-pointer"
                              title="Endgültig löschen"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              <span className="hidden sm:inline">Löschen</span>
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};
