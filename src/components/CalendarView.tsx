import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  Globe,
  KeyRound,
  Link2,
  Pencil,
  Plus,
  RefreshCw,
  RotateCw,
  Tag,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  apiRequest,
  downloadAuthenticatedFile,
  formatDateDe,
  formatDateTimeDe,
} from '../lib/api';
import { COLOR_SWATCHES } from './TaxonomyManagerModal';
import type {
  CalendarCategoryItem,
  CalendarEventRecord,
  CalendarFeedSettings,
  CalendarSyncSource,
  DocumentRecord,
  SecretVaultStatus,
} from '../types';

interface CalendarViewProps {
  events: CalendarEventRecord[];
  documents: DocumentRecord[];
  calendarCategories: CalendarCategoryItem[];
  canWrite: boolean;
  onRefresh: () => void;
  onSelectDocument: (id: number) => void;
  onOpenCategoryManager?: () => void;
}

const WEEKDAYS = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];
const MONTHS = [
  'Januar',
  'Februar',
  'März',
  'April',
  'Mai',
  'Juni',
  'Juli',
  'August',
  'September',
  'Oktober',
  'November',
  'Dezember',
];

const SOURCE_COLOR_OPTIONS = [
  {
    hex: '#4f46e5',
    label: 'Indigo',
    swatchClass: 'bg-indigo-600',
    cellClass:
      'bg-indigo-50 dark:bg-indigo-950/50 text-indigo-900 dark:text-indigo-200 border border-indigo-200/80 dark:border-indigo-800',
  },
  {
    hex: '#0284c7',
    label: 'Blau',
    swatchClass: 'bg-sky-600',
    cellClass:
      'bg-sky-50 dark:bg-sky-950/50 text-sky-900 dark:text-sky-200 border border-sky-200/80 dark:border-sky-800',
  },
  {
    hex: '#7c3aed',
    label: 'Violett',
    swatchClass: 'bg-violet-600',
    cellClass:
      'bg-violet-50 dark:bg-violet-950/50 text-violet-900 dark:text-violet-200 border border-violet-200/80 dark:border-violet-800',
  },
  {
    hex: '#d97706',
    label: 'Bernstein',
    swatchClass: 'bg-amber-600',
    cellClass:
      'bg-amber-50 dark:bg-amber-950/50 text-amber-900 dark:text-amber-200 border border-amber-200/80 dark:border-amber-800',
  },
  {
    hex: '#059669',
    label: 'Smaragd',
    swatchClass: 'bg-emerald-600',
    cellClass:
      'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-900 dark:text-emerald-200 border border-emerald-200/80 dark:border-emerald-800',
  },
];

function getSourceColorMeta(hex?: string | null) {
  return (
    SOURCE_COLOR_OPTIONS.find((c) => c.hex.toLowerCase() === (hex || '').toLowerCase()) ||
    SOURCE_COLOR_OPTIONS[0]
  );
}

function formatSyncInterval(minutes: number): string {
  if (!minutes || minutes <= 0) return 'Manuell';
  if (minutes < 60) return `Alle ${minutes} Min.`;
  if (minutes === 60) return 'Stündlich';
  if (minutes < 1440) return `Alle ${Math.round(minutes / 60)} Std.`;
  return 'Täglich';
}

function formatDirectionLabel(dir: CalendarSyncSource['sync_direction'], type: CalendarSyncSource['source_type']): string {
  if (type === 'ics_url') return 'ICS-Abo (Extern → Lokal)';
  if (dir === 'bidirectional') return 'CalDAV (Lokal ↔ Extern)';
  if (dir === 'push') return 'CalDAV (Lokal → Extern)';
  return 'CalDAV (Extern → Lokal)';
}

const RECENT_AI_CLEARED_STORAGE_KEY = 'archivium_cleared_recent_ai_event_ids';
const RECENT_AI_LEGACY_STORAGE_KEY = 'archivium_hidden_recent_ai_event_ids';
const RECENT_AI_MAX_ITEMS = 10;
const UPCOMING_WINDOW_DAYS = 7;

function toLocalIsoDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
    d.getDate()
  ).padStart(2, '0')}`;
}

function loadClearedRecentAiIds(): number[] {
  try {
    const raw =
      window.localStorage.getItem(RECENT_AI_CLEARED_STORAGE_KEY) ??
      window.localStorage.getItem(RECENT_AI_LEGACY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((id): id is number => typeof id === 'number' && Number.isInteger(id) && id > 0);
  } catch {
    return [];
  }
}

export function CalendarView({
  events,
  documents,
  calendarCategories,
  canWrite,
  onRefresh,
  onSelectDocument,
  onOpenCategoryManager,
}: CalendarViewProps) {
  const today = new Date();
  const todayIso = toLocalIsoDate(today);
  const upcomingEndIso = toLocalIsoDate(
    new Date(today.getFullYear(), today.getMonth(), today.getDate() + UPCOMING_WINDOW_DAYS)
  );
  const [viewYear, setViewYear] = useState(today.getFullYear());
  const [viewMonth, setViewMonth] = useState(today.getMonth());
  const [showCreate, setShowCreate] = useState(false);
  const [showSyncPanel, setShowSyncPanel] = useState(false);
  const [syncTab, setSyncTab] = useState<'external' | 'export_feed'>('external');
  const [sourceFilter, setSourceFilter] = useState<'all' | 'local' | 'external'>('all');

  // New local event form
  const [title, setTitle] = useState('');
  const [eventDate, setEventDate] = useState(today.toISOString().slice(0, 10));
  const [eventTime, setEventTime] = useState('09:00');
  const [category, setCategory] = useState('Zahlungsfrist');
  const [documentId, setDocumentId] = useState<string>('');
  const [description, setDescription] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // Inline quick-create calendar category
  const [quickCatTarget, setQuickCatTarget] = useState<'create' | 'edit' | null>(null);
  const [quickCatName, setQuickCatName] = useState('');
  const [quickCatColor, setQuickCatColor] = useState(COLOR_SWATCHES[0]);
  const [quickCatBusy, setQuickCatBusy] = useState(false);

  // Inline edit existing event
  const [editingEventId, setEditingEventId] = useState<number | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editDate, setEditDate] = useState('');
  const [editTime, setEditTime] = useState('');
  const [editCategory, setEditCategory] = useState('');
  const [editDocumentId, setEditDocumentId] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [editSaving, setEditSaving] = useState(false);

  // Recent auto-added AI events list state (collapsed by default, strictly capped)
  const [clearedRecentAiIds, setClearedRecentAiIds] = useState<number[]>(loadClearedRecentAiIds);
  const [recentAiExpanded, setRecentAiExpanded] = useState(false);
  const [deletingRecentEventId, setDeletingRecentEventId] = useState<number | null>(null);
  const [bulkDeletingRecent, setBulkDeletingRecent] = useState(false);
  const [confirmBulkDeleteRecent, setConfirmBulkDeleteRecent] = useState(false);

  // ICS Export & Import state
  const [exportIncludeExternal, setExportIncludeExternal] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importDocumentId, setImportDocumentId] = useState<string>('');
  const icsInputRef = useRef<HTMLInputElement | null>(null);

  // ICS Subscription Feed state
  const [feedSettings, setFeedSettings] = useState<CalendarFeedSettings | null>(null);
  const [freshFeedPath, setFreshFeedPath] = useState<string | null>(null);
  const [feedBusy, setFeedBusy] = useState(false);
  const [copiedField, setCopiedField] = useState<string | null>(null);

  // External Sync Sources state
  const [syncSources, setSyncSources] = useState<CalendarSyncSource[]>([]);
  const [envCaldavConfigured, setEnvCaldavConfigured] = useState(false);
  const [globalCaldavConfigured, setGlobalCaldavConfigured] = useState(false);
  const [secretVault, setSecretVault] = useState<SecretVaultStatus | null>(null);
  const [editingPwSourceId, setEditingPwSourceId] = useState<number | null>(null);
  const [editingPwValue, setEditingPwValue] = useState('');
  const [savingPwSourceId, setSavingPwSourceId] = useState<number | null>(null);
  const [syncLoading, setSyncLoading] = useState(false);
  const [runningSourceId, setRunningSourceId] = useState<number | 'all' | null>(null);

  // Add external source form
  const [srcName, setSrcName] = useState('');
  const [srcType, setSrcType] = useState<'ics_url' | 'caldav'>('ics_url');
  const [srcDirection, setSrcDirection] = useState<'pull' | 'push' | 'bidirectional'>('bidirectional');
  const [srcUrl, setSrcUrl] = useState('');
  const [srcUsername, setSrcUsername] = useState('');
  const [srcPassword, setSrcPassword] = useState('');
  const [srcColor, setSrcColor] = useState(SOURCE_COLOR_OPTIONS[0].hex);
  const [srcInterval, setSrcInterval] = useState(60);
  const [addingSource, setAddingSource] = useState(false);

  const loadSyncMetadata = useCallback(async () => {
    setSyncLoading(true);
    try {
      const [sourcesRes, feedRes] = await Promise.all([
        apiRequest<{
          sources: CalendarSyncSource[];
          envCaldavConfigured: boolean;
          globalCaldavConfigured?: boolean;
          secretVault?: SecretVaultStatus;
        }>('/api/v1/calendar/sync/sources'),
        apiRequest<CalendarFeedSettings>('/api/v1/calendar/feed-settings'),
      ]);
      setSyncSources(sourcesRes.sources);
      setEnvCaldavConfigured(Boolean(sourcesRes.envCaldavConfigured));
      setGlobalCaldavConfigured(
        Boolean(sourcesRes.globalCaldavConfigured ?? sourcesRes.envCaldavConfigured)
      );
      if (sourcesRes.secretVault) {
        setSecretVault(sourcesRes.secretVault);
      }
      setFeedSettings(feedRes);
    } catch (err: unknown) {
      setError(
        err instanceof Error ? err.message : 'Synchronisationsdaten konnten nicht geladen werden.'
      );
    } finally {
      setSyncLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSyncMetadata();
  }, [loadSyncMetadata]);

  useEffect(() => {
    const onPullRefresh = () => {
      void loadSyncMetadata();
    };
    window.addEventListener('archivium:pull-refresh', onPullRefresh);
    return () => window.removeEventListener('archivium:pull-refresh', onPullRefresh);
  }, [loadSyncMetadata]);

  useEffect(() => {
    const firstDocId = documents[0] ? String(documents[0].id) : '';
    if (!documentId || !documents.some((d) => String(d.id) === documentId)) {
      setDocumentId(firstDocId);
    }
    if (!importDocumentId || !documents.some((d) => String(d.id) === importDocumentId)) {
      setImportDocumentId(firstDocId);
    }
  }, [documents, documentId, importDocumentId]);

  const effectiveCategories = useMemo(() => {
    if (calendarCategories.length > 0) return calendarCategories;
    return [
      { id: -1, name: 'Zahlungsfrist', color: '#d97706' },
      { id: -2, name: 'Kündigungsfrist', color: '#dc2626' },
      { id: -3, name: 'Behördenfrist', color: '#7c3aed' },
      { id: -4, name: 'Termin', color: '#0f766e' },
      { id: -5, name: 'Wiedervorlage', color: '#2563eb' },
    ];
  }, [calendarCategories]);

  const categoryColorMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of effectiveCategories) {
      map.set(c.name.toLowerCase(), c.color || '#0f766e');
    }
    return map;
  }, [effectiveCategories]);

  useEffect(() => {
    if (
      effectiveCategories.length > 0 &&
      !effectiveCategories.some((c) => c.name === category)
    ) {
      setCategory(effectiveCategories[0].name);
    }
  }, [effectiveCategories, category]);

  const hasExternalEvents = useMemo(
    () => events.some((e) => e.sync_source_id !== null && e.sync_source_id !== undefined),
    [events]
  );

  const activeEvents = useMemo(
    () =>
      events.filter((e) => {
        if (e.status === 'dismissed') return false;
        const isExt = e.sync_source_id !== null && e.sync_source_id !== undefined;
        if (sourceFilter === 'local' && isExt) return false;
        if (sourceFilter === 'external' && !isExt) return false;
        return true;
      }),
    [events, sourceFilter]
  );

  const upcomingEvents = useMemo(
    () =>
      activeEvents
        .filter((e) => e.event_date >= todayIso && e.event_date <= upcomingEndIso)
        .sort((a, b) => {
          const cmp = a.event_date.localeCompare(b.event_date);
          if (cmp !== 0) return cmp;
          return (a.event_time || '').localeCompare(b.event_time || '');
        }),
    [activeEvents, todayIso, upcomingEndIso]
  );

  const recentAiEvents = useMemo(
    () =>
      events
        .filter(
          (e) =>
            e.ai_extracted === 1 &&
            e.status !== 'dismissed' &&
            (e.sync_source_id === null || e.sync_source_id === undefined)
        )
        .sort((a, b) => {
          const cmp = (b.created_at || '').localeCompare(a.created_at || '');
          return cmp !== 0 ? cmp : b.id - a.id;
        }),
    [events]
  );

  const clearedRecentAiSet = useMemo(() => new Set(clearedRecentAiIds), [clearedRecentAiIds]);

  const displayedRecentAiEvents = useMemo(
    () =>
      recentAiEvents
        .filter((e) => !clearedRecentAiSet.has(e.id))
        .slice(0, RECENT_AI_MAX_ITEMS),
    [recentAiEvents, clearedRecentAiSet]
  );

  const eventsByDate = useMemo(() => {
    const map = new Map<string, CalendarEventRecord[]>();
    for (const ev of activeEvents) {
      const list = map.get(ev.event_date) || [];
      list.push(ev);
      map.set(ev.event_date, list);
    }
    return map;
  }, [activeEvents]);

  const calendarCells = useMemo(() => {
    const firstOfMonth = new Date(viewYear, viewMonth, 1);
    const startOffset = (firstOfMonth.getDay() + 6) % 7; // Monday = 0
    const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();
    const cells: Array<{ iso: string | null; day: number | null }> = [];
    for (let i = 0; i < startOffset; i++) cells.push({ iso: null, day: null });
    for (let d = 1; d <= daysInMonth; d++) {
      const iso = `${viewYear}-${String(viewMonth + 1).padStart(2, '0')}-${String(d).padStart(
        2,
        '0'
      )}`;
      cells.push({ iso, day: d });
    }
    while (cells.length % 7 !== 0) cells.push({ iso: null, day: null });
    return cells;
  }, [viewYear, viewMonth]);

  function prevMonth() {
    if (viewMonth === 0) {
      setViewYear((y) => y - 1);
      setViewMonth(11);
    } else {
      setViewMonth((m) => m - 1);
    }
  }

  function nextMonth() {
    if (viewMonth === 11) {
      setViewYear((y) => y + 1);
      setViewMonth(0);
    } else {
      setViewMonth((m) => m + 1);
    }
  }

  function saveClearedRecentAiIds(nextIds: number[]) {
    const existingIds = new Set(recentAiEvents.map((e) => e.id));
    const pruned = Array.from(new Set(nextIds)).filter((id) => existingIds.has(id));
    setClearedRecentAiIds(pruned);
    try {
      window.localStorage.setItem(RECENT_AI_CLEARED_STORAGE_KEY, JSON.stringify(pruned));
      window.localStorage.removeItem(RECENT_AI_LEGACY_STORAGE_KEY);
    } catch {
      // ignore storage quota errors
    }
  }

  function handleClearRecentAiList() {
    saveClearedRecentAiIds([...clearedRecentAiIds, ...recentAiEvents.map((e) => e.id)]);
    setConfirmBulkDeleteRecent(false);
    setRecentAiExpanded(false);
    setNotice('Liste der zuletzt eingetragenen KI-Termine geleert — alle Kalendereinträge bleiben erhalten.');
  }

  async function handleRemoveRecentAiEvent(ev: CalendarEventRecord) {
    setError(null);
    setNotice(null);
    setDeletingRecentEventId(ev.id);
    setConfirmBulkDeleteRecent(false);
    try {
      await apiRequest(`/api/v1/calendar/events/${ev.id}`, { method: 'DELETE' });
      setNotice(`Termin „${ev.title}“ wurde aus dem Kalender entfernt.`);
      onRefresh();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Termin konnte nicht entfernt werden.');
    } finally {
      setDeletingRecentEventId(null);
    }
  }

  async function handleBulkDeleteRecentAi() {
    const ids = displayedRecentAiEvents.map((e) => e.id);
    if (ids.length === 0) return;
    setError(null);
    setNotice(null);
    setBulkDeletingRecent(true);
    try {
      const res = await apiRequest<{
        ok: boolean;
        deletedCount: number;
        deletedIds: number[];
        skippedCount: number;
      }>('/api/v1/calendar/events/bulk-delete', {
        method: 'POST',
        body: JSON.stringify({ ids }),
      });
      setConfirmBulkDeleteRecent(false);
      setNotice(
        res.deletedCount === 1
          ? '1 KI-Termin wurde aus dem Kalender entfernt.'
          : `${res.deletedCount} KI-Termine wurden aus dem Kalender entfernt.`
      );
      onRefresh();
    } catch (err: unknown) {
      setError(
        err instanceof Error ? err.message : 'Termine konnten nicht gesammelt entfernt werden.'
      );
    } finally {
      setBulkDeletingRecent(false);
    }
  }

  async function handleDelete(id: number) {
    setError(null);
    try {
      await apiRequest(`/api/v1/calendar/events/${id}`, { method: 'DELETE' });
      onRefresh();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Termin konnte nicht gelöscht werden.');
    }
  }

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    if (!documentId) {
      setError(
        'Bitte wählen Sie ein Dokument aus — jeder Kalendereintrag muss mit einem Dokument verknüpft sein.'
      );
      return;
    }
    setSaving(true);
    try {
      await apiRequest('/api/v1/calendar/events', {
        method: 'POST',
        body: JSON.stringify({
          title: title.trim(),
          eventDate,
          eventTime: eventTime || null,
          category,
          documentId: Number(documentId),
          description: description.trim(),
        }),
      });
      setShowCreate(false);
      setTitle('');
      setDescription('');
      setNotice('Dokument-Termin wurde im Kalender gespeichert.');
      onRefresh();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Termin konnte nicht erstellt werden.');
    } finally {
      setSaving(false);
    }
  }

  async function handleQuickCreateCategory(target: 'create' | 'edit') {
    const trimmed = quickCatName.trim();
    if (!trimmed) return;
    setQuickCatBusy(true);
    setError(null);
    setNotice(null);
    try {
      const created = await apiRequest<{ id: number; name: string }>(
        '/api/v1/taxonomy/calendar_categories',
        {
          method: 'POST',
          body: JSON.stringify({ name: trimmed, color: quickCatColor }),
        }
      );
      if (target === 'create') {
        setCategory(created.name);
      } else {
        setEditCategory(created.name);
      }
      setQuickCatName('');
      setQuickCatTarget(null);
      setNotice(`Kalender-Kategorie „${created.name}“ angelegt.`);
      onRefresh();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Kategorie konnte nicht angelegt werden.');
    } finally {
      setQuickCatBusy(false);
    }
  }

  function startEditEvent(ev: CalendarEventRecord) {
    setEditingEventId(ev.id);
    setEditTitle(ev.title);
    setEditDate(ev.event_date);
    setEditTime(ev.event_time || '');
    setEditCategory(ev.category || effectiveCategories[0]?.name || 'Termin');
    setEditDocumentId(ev.document_id ? String(ev.document_id) : documents[0] ? String(documents[0].id) : '');
    setEditDescription(ev.description || '');
    setQuickCatTarget(null);
    setError(null);
    setNotice(null);
  }

  async function handleSaveEventEdit(eventId: number) {
    if (!editTitle.trim() || !editDate) {
      setError('Titel und Datum sind Pflichtfelder.');
      return;
    }
    setEditSaving(true);
    setError(null);
    setNotice(null);
    try {
      const payload: Record<string, unknown> = {
        title: editTitle.trim(),
        eventDate: editDate,
        eventTime: editTime.trim() || null,
        category: editCategory,
        description: editDescription.trim(),
      };
      if (editDocumentId) {
        payload.documentId = Number(editDocumentId);
      }
      await apiRequest(`/api/v1/calendar/events/${eventId}`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      });
      setEditingEventId(null);
      setNotice('Kalendereintrag wurde aktualisiert.');
      onRefresh();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Termin konnte nicht aktualisiert werden.');
    } finally {
      setEditSaving(false);
    }
  }

  async function handleExportIcs(singleEventId?: number) {
    setError(null);
    setExporting(true);
    try {
      const params = new URLSearchParams();
      if (singleEventId) {
        params.set('eventId', String(singleEventId));
      } else {
        params.set('includePending', 'true');
        params.set('includeExternal', exportIncludeExternal ? 'true' : 'false');
      }
      const filename = singleEventId
        ? `archivium-termin-${singleEventId}.ics`
        : 'archivium-kalender.ics';
      await downloadAuthenticatedFile(`/api/v1/calendar/export.ics?${params.toString()}`, filename);
      setNotice(
        singleEventId
          ? 'Einzeltermin als .ics-Datei heruntergeladen.'
          : 'Kalender erfolgreich als archivium-kalender.ics exportiert.'
      );
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'ICS-Export fehlgeschlagen.');
    } finally {
      setExporting(false);
    }
  }

  async function handleImportIcsFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setError(null);
    setNotice(null);
    if (!importDocumentId) {
      setError(
        'Bitte wählen Sie zuerst ein Ziel-Dokument für den ICS-Import aus — jeder Kalendereintrag muss einem Dokument zugeordnet sein.'
      );
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      setError('Die ausgewählte .ics-Datei ist größer als 2 MB.');
      return;
    }
    setImporting(true);
    try {
      const icsContent = await file.text();
      const res = await apiRequest<{
        ok: boolean;
        importedTotal: number;
        created: number;
        updated: number;
      }>('/api/v1/calendar/import-ics', {
        method: 'POST',
        body: JSON.stringify({ icsContent, documentId: Number(importDocumentId) }),
      });
      setNotice(
        `ICS-Import abgeschlossen: ${res.created} neue Dokument-Termine angelegt, ${res.updated} aktualisiert.`
      );
      onRefresh();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'ICS-Datei konnte nicht importiert werden.');
    } finally {
      setImporting(false);
    }
  }

  async function handleGenerateFeedToken() {
    setError(null);
    setNotice(null);
    setFeedBusy(true);
    try {
      const res = await apiRequest<{
        active: boolean;
        feedPath: string;
        publicBaseUrl: string | null;
        includeExternal: boolean;
        includePending: boolean;
      }>('/api/v1/calendar/feed-token', {
        method: 'POST',
        body: JSON.stringify({
          includeExternal: feedSettings?.includeExternal ?? false,
          includePending: feedSettings?.includePending ?? true,
        }),
      });
      setFreshFeedPath(res.feedPath);
      setFeedSettings({
        active: true,
        includeExternal: res.includeExternal,
        includePending: res.includePending,
        createdAt: new Date().toISOString(),
        lastAccessedAt: null,
        publicBaseUrl: res.publicBaseUrl,
      });
      setNotice('Persönlicher ICS-Abo-Link wurde erzeugt. Bitte jetzt kopieren und speichern.');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Abo-Link konnte nicht erstellt werden.');
    } finally {
      setFeedBusy(false);
    }
  }

  async function handleUpdateFeedOptions(patch: {
    includeExternal?: boolean;
    includePending?: boolean;
  }) {
    setError(null);
    setFeedBusy(true);
    try {
      const res = await apiRequest<{
        active: boolean;
        includeExternal: boolean;
        includePending: boolean;
      }>('/api/v1/calendar/feed-settings', {
        method: 'PATCH',
        body: JSON.stringify(patch),
      });
      setFeedSettings((prev) =>
        prev
          ? {
              ...prev,
              includeExternal: res.includeExternal,
              includePending: res.includePending,
            }
          : prev
      );
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Feed-Option konnte nicht gespeichert werden.');
    } finally {
      setFeedBusy(false);
    }
  }

  async function handleRevokeFeedToken() {
    setError(null);
    setNotice(null);
    setFeedBusy(true);
    try {
      await apiRequest('/api/v1/calendar/feed-token', { method: 'DELETE' });
      setFreshFeedPath(null);
      setFeedSettings((prev) =>
        prev ? { ...prev, active: false, createdAt: null, lastAccessedAt: null } : null
      );
      setNotice('ICS-Abo-Link wurde widerrufen und ist ab sofort ungültig.');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Abo-Link konnte nicht widerrufen werden.');
    } finally {
      setFeedBusy(false);
    }
  }

  async function handleAddSyncSource(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setAddingSource(true);
    try {
      const res = await apiRequest<{
        source: CalendarSyncSource;
        syncResult: { message: string } | null;
        syncError: string | null;
      }>('/api/v1/calendar/sync/sources', {
        method: 'POST',
        body: JSON.stringify({
          name: srcName.trim(),
          sourceType: srcType,
          url: srcUrl.trim(),
          syncDirection: srcType === 'ics_url' ? 'pull' : srcDirection,
          authUsername: srcUsername.trim(),
          authPassword: srcPassword || undefined,
          color: srcColor,
          autoSyncMinutes: srcInterval,
          enabled: true,
          syncNow: true,
        }),
      });
      setSyncSources((prev) => [res.source, ...prev]);
      setSrcName('');
      setSrcUrl('');
      setSrcUsername('');
      setSrcPassword('');
      if (res.syncError) {
        setError(
          `Kalenderquelle „${res.source.name}“ gespeichert, aber der erste Abruf meldete: ${res.syncError}`
        );
      } else {
        setNotice(
          `Externer Kalender „${res.source.name}“ verbunden${
            res.syncResult ? ` (${res.syncResult.message})` : ''
          }.`
        );
      }
      onRefresh();
    } catch (err: unknown) {
      setError(
        err instanceof Error ? err.message : 'Externe Kalenderquelle konnte nicht angelegt werden.'
      );
    } finally {
      setAddingSource(false);
    }
  }

  async function handleRunSourceSync(id: number) {
    setError(null);
    setNotice(null);
    setRunningSourceId(id);
    try {
      const res = await apiRequest<{
        ok: boolean;
        result: { sourceName: string; message: string };
        source: CalendarSyncSource | null;
      }>(`/api/v1/calendar/sync/sources/${id}/run`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      if (res.source) {
        setSyncSources((prev) => prev.map((s) => (s.id === id ? res.source! : s)));
      }
      setNotice(`Synchronisation „${res.result.sourceName}“: ${res.result.message}`);
      onRefresh();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Synchronisation fehlgeschlagen.');
      void loadSyncMetadata();
    } finally {
      setRunningSourceId(null);
    }
  }

  async function handleRunAllSyncs() {
    setError(null);
    setNotice(null);
    setRunningSourceId('all');
    try {
      const res = await apiRequest<{
        ok: boolean;
        results: Array<{ sourceName: string; message: string }>;
        errors: Array<{ name: string; error: string }>;
        sources: CalendarSyncSource[];
      }>('/api/v1/calendar/sync/run-all', { method: 'POST' });
      setSyncSources(res.sources);
      if (res.errors.length > 0) {
        setError(
          `Synchronisation teilweise fehlgeschlagen: ${res.errors
            .map((e) => `${e.name}: ${e.error}`)
            .join(' | ')}`
        );
      } else {
        setNotice(
          `${res.results.length} externe Kalender erfolgreich synchronisiert.`
        );
      }
      onRefresh();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Synchronisation fehlgeschlagen.');
    } finally {
      setRunningSourceId(null);
    }
  }

  async function handleToggleSourceEnabled(src: CalendarSyncSource) {
    setError(null);
    try {
      const res = await apiRequest<{ source: CalendarSyncSource | null }>(
        `/api/v1/calendar/sync/sources/${src.id}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ enabled: !src.enabled }),
        }
      );
      if (res.source) {
        setSyncSources((prev) => prev.map((s) => (s.id === src.id ? res.source! : s)));
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Status konnte nicht geändert werden.');
    }
  }

  async function handleSaveSourcePassword(src: CalendarSyncSource) {
    if (!editingPwValue.trim()) return;
    setError(null);
    setNotice(null);
    setSavingPwSourceId(src.id);
    try {
      const res = await apiRequest<{ source: CalendarSyncSource | null }>(
        `/api/v1/calendar/sync/sources/${src.id}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ authPassword: editingPwValue }),
        }
      );
      if (res.source) {
        setSyncSources((prev) => prev.map((s) => (s.id === src.id ? res.source! : s)));
      }
      setEditingPwSourceId(null);
      setEditingPwValue('');
      setNotice(`Passwort für „${src.name}“ wurde AES-256-GCM verschlüsselt gespeichert.`);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Passwort konnte nicht gespeichert werden.');
    } finally {
      setSavingPwSourceId(null);
    }
  }

  async function handleDeleteSource(src: CalendarSyncSource) {
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/api/v1/calendar/sync/sources/${src.id}`, { method: 'DELETE' });
      setSyncSources((prev) => prev.filter((s) => s.id !== src.id));
      setNotice(`Kalenderquelle „${src.name}“ und zugehörige externe Termine wurden entfernt.`);
      onRefresh();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Kalenderquelle konnte nicht gelöscht werden.');
    }
  }

  async function copyToClipboard(text: string, fieldKey: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedField(fieldKey);
      setTimeout(() => setCopiedField((cur) => (cur === fieldKey ? null : cur)), 2000);
    } catch {
      setError('Kopieren in die Zwischenablage nicht möglich.');
    }
  }

  const resolvedBaseUrl =
    feedSettings?.publicBaseUrl ||
    (typeof window !== 'undefined' ? window.location.origin : '');
  const fullHttpsFeedUrl = freshFeedPath ? `${resolvedBaseUrl}${freshFeedPath}` : null;
  const fullWebcalFeedUrl = fullHttpsFeedUrl
    ? fullHttpsFeedUrl.replace(/^https:\/\//i, 'webcals://').replace(/^http:\/\//i, 'webcal://')
    : null;

  return (
    <div className="space-y-6">
      <input
        ref={icsInputRef}
        type="file"
        accept=".ics,text/calendar"
        className="hidden"
        onChange={(e) => void handleImportIcsFile(e)}
      />

      {error && (
        <div className="p-3 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-sm text-red-700 dark:text-red-300 flex items-start justify-between gap-3">
          <span>{error}</span>
          <button
            type="button"
            onClick={() => setError(null)}
            className="text-red-500 hover:text-red-700 cursor-pointer shrink-0"
            aria-label="Meldung schließen"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {notice && (
        <div className="p-3 rounded-lg bg-teal-50 dark:bg-teal-950/40 border border-teal-200 dark:border-teal-900 text-sm text-teal-800 dark:text-teal-200 flex items-start justify-between gap-3">
          <span>{notice}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="text-teal-600 hover:text-teal-800 cursor-pointer shrink-0"
            aria-label="Hinweis schließen"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Collapsible ICS Export / Feed & External Calendar Sync Drawer */}
      {showSyncPanel && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3 bg-slate-50/70 dark:bg-slate-950/40">
            <div className="flex items-center gap-1 border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 rounded-lg p-1">
              <button
                type="button"
                onClick={() => setSyncTab('external')}
                className={`px-3 py-1.5 text-xs font-medium rounded-md flex items-center gap-1.5 transition-colors cursor-pointer ${
                  syncTab === 'external'
                    ? 'bg-teal-700 text-white'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                <Globe className="w-3.5 h-3.5" />
                Externe Kalender synchronisieren ({syncSources.length})
              </button>
              <button
                type="button"
                onClick={() => setSyncTab('export_feed')}
                className={`px-3 py-1.5 text-xs font-medium rounded-md flex items-center gap-1.5 transition-colors cursor-pointer ${
                  syncTab === 'export_feed'
                    ? 'bg-teal-700 text-white'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                <Link2 className="w-3.5 h-3.5" />
                ICS-Export &amp; Abo-Feed
              </button>
            </div>
            <button
              type="button"
              onClick={() => setShowSyncPanel(false)}
              className="p-1.5 text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-md cursor-pointer"
              aria-label="Synchronisationsbereich schließen"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {syncTab === 'external' ? (
            <div className="p-5 grid grid-cols-1 lg:grid-cols-12 gap-6">
              {/* Connected External Sources */}
              <div className="lg:col-span-7 space-y-3">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      Verbundene externe Kalender
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Synchronisieren Sie Google Kalender, Apple iCloud, Nextcloud, Outlook oder
                      CalDAV-Server mit Ihrem lokalen Archivium-Kalender.
                    </p>
                  </div>
                  {canWrite && syncSources.length > 0 && (
                    <button
                      type="button"
                      disabled={runningSourceId !== null}
                      onClick={() => void handleRunAllSyncs()}
                      className="px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-lg flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-50"
                    >
                      <RefreshCw
                        className={`w-3.5 h-3.5 ${runningSourceId === 'all' ? 'animate-spin' : ''}`}
                      />
                      Alle synchronisieren
                    </button>
                  )}
                </div>

                {syncLoading ? (
                  <div className="p-6 text-center text-xs text-slate-500 border border-dashed border-slate-200 dark:border-slate-800 rounded-lg">
                    Lade Kalenderquellen…
                  </div>
                ) : syncSources.length === 0 ? (
                  <div className="p-6 text-center text-xs text-slate-500 border border-dashed border-slate-200 dark:border-slate-800 rounded-lg">
                    Noch kein externer Kalender verbunden. Fügen Sie rechts eine ICS-/Webcal-URL
                    oder einen CalDAV-Kalender hinzu.
                  </div>
                ) : (
                  <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
                    {syncSources.map((src) => {
                      const colorMeta = getSourceColorMeta(src.color);
                      const isRunning = runningSourceId === src.id || runningSourceId === 'all';
                      return (
                        <div key={src.id} className="p-3.5 bg-white dark:bg-slate-900 space-y-2">
                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0 space-y-0.5">
                              <div className="flex items-center gap-2">
                                <span
                                  className={`w-2.5 h-2.5 rounded-sm shrink-0 ${colorMeta.swatchClass}`}
                                />
                                <span className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                                  {src.name}
                                </span>
                                {!src.enabled && (
                                  <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                                    (Pausiert)
                                  </span>
                                )}
                              </div>
                              <p className="text-xs text-slate-500 dark:text-slate-400">
                                {formatDirectionLabel(src.sync_direction, src.source_type)} ·{' '}
                                {formatSyncInterval(src.auto_sync_minutes)}
                                {src.last_event_count > 0 && ` · ${src.last_event_count} Termine`}
                              </p>
                              <p className="text-[11px] font-mono text-slate-400 dark:text-slate-500 truncate">
                                {src.url}
                              </p>
                              {(src.source_type === 'caldav' || src.auth_username || src.has_password) && (
                                <p
                                  className={`text-[11px] inline-flex items-center gap-1 ${
                                    src.password_decryption_unavailable
                                      ? 'text-amber-700 dark:text-amber-400 font-medium'
                                      : src.has_password
                                        ? 'text-emerald-700 dark:text-emerald-400'
                                        : 'text-slate-500 dark:text-slate-400'
                                  }`}
                                >
                                  <KeyRound className="w-3 h-3 shrink-0" />
                                  {src.password_decryption_unavailable
                                    ? 'Gespeichertes Passwort nicht entschlüsselbar — bitte neu eingeben'
                                    : src.password_stored_in_db
                                      ? 'Passwort verschlüsselt in DB gespeichert'
                                      : src.password_from_env
                                        ? 'Passwort via Server-ENV aktiv'
                                        : src.has_password
                                          ? 'Passwort aktiv'
                                          : 'Kein Passwort hinterlegt'}
                                </p>
                              )}
                            </div>

                            {canWrite && (
                              <div className="flex items-center gap-1.5 shrink-0">
                                <button
                                  type="button"
                                  disabled={isRunning}
                                  onClick={() => void handleRunSourceSync(src.id)}
                                  className="px-2.5 py-1 text-xs font-medium text-teal-700 dark:text-teal-300 border border-teal-200 dark:border-teal-800 hover:bg-teal-50 dark:hover:bg-teal-950/50 rounded-md flex items-center gap-1 cursor-pointer disabled:opacity-50"
                                >
                                  <RefreshCw
                                    className={`w-3 h-3 ${isRunning ? 'animate-spin' : ''}`}
                                  />
                                  Sync
                                </button>
                                {(src.source_type === 'caldav' || src.auth_username) && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setEditingPwSourceId((cur) => (cur === src.id ? null : src.id));
                                      setEditingPwValue('');
                                    }}
                                    title="Passwort verschlüsselt speichern oder ändern"
                                    className="px-2 py-1 text-xs text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-md inline-flex items-center gap-1 cursor-pointer"
                                  >
                                    <KeyRound className="w-3 h-3" />
                                    Passwort
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => void handleToggleSourceEnabled(src)}
                                  className="px-2 py-1 text-xs text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-md cursor-pointer"
                                >
                                  {src.enabled ? 'Pause' : 'Aktiv'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void handleDeleteSource(src)}
                                  className="p-1.5 text-slate-400 hover:text-red-600 dark:hover:text-red-400 rounded-md cursor-pointer"
                                  aria-label="Kalenderquelle entfernen"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            )}
                          </div>

                          {editingPwSourceId === src.id && canWrite && (
                            <div className="flex flex-wrap items-center gap-2 p-2.5 rounded-lg bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800">
                              <input
                                type="password"
                                autoComplete="new-password"
                                value={editingPwValue}
                                onChange={(e) => setEditingPwValue(e.target.value)}
                                placeholder="Neues CalDAV-/App-Passwort (AES-256 verschlüsselt)"
                                className="flex-1 min-w-[180px] px-2.5 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-md"
                              />
                              <button
                                type="button"
                                disabled={!editingPwValue.trim() || savingPwSourceId === src.id}
                                onClick={() => void handleSaveSourcePassword(src)}
                                className="px-3 py-1.5 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-md cursor-pointer disabled:opacity-50"
                              >
                                {savingPwSourceId === src.id ? 'Speichere…' : 'Verschlüsselt speichern'}
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingPwSourceId(null);
                                  setEditingPwValue('');
                                }}
                                className="px-2 py-1.5 text-xs text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 cursor-pointer"
                              >
                                Abbrechen
                              </button>
                            </div>
                          )}

                          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] pt-1 border-t border-slate-100 dark:border-slate-800/80">
                            <span
                              className={
                                src.last_sync_status === 'error'
                                  ? 'text-red-600 dark:text-red-400'
                                  : src.last_sync_status === 'ok'
                                    ? 'text-teal-700 dark:text-teal-400'
                                    : 'text-slate-500'
                              }
                            >
                              {src.last_sync_message || 'Noch nicht synchronisiert'}
                            </span>
                            {src.last_synced_at && (
                              <span className="font-mono text-slate-400">
                                Stand: {formatDateTimeDe(src.last_synced_at)}
                              </span>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Add External Sync Source Form */}
              <div className="lg:col-span-5">
                {canWrite ? (
                  <form
                    onSubmit={handleAddSyncSource}
                    className="p-4 rounded-lg bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 space-y-3"
                  >
                    <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400">
                      Externen Kalender verbinden
                    </h4>

                    <div>
                      <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">
                        Bezeichnung
                      </label>
                      <input
                        type="text"
                        required
                        value={srcName}
                        onChange={(e) => setSrcName(e.target.value)}
                        placeholder="z.B. Nextcloud Büro oder Google Kalender"
                        className="w-full px-3 py-1.5 text-sm bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg"
                      />
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">
                          Protokoll / Typ
                        </label>
                        <select
                          value={srcType}
                          onChange={(e) => setSrcType(e.target.value as 'ics_url' | 'caldav')}
                          className="w-full px-2.5 py-1.5 text-sm bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg"
                        >
                          <option value="ics_url">ICS / Webcal-URL</option>
                          <option value="caldav">CalDAV (Nextcloud / iCloud)</option>
                        </select>
                      </div>

                      <div>
                        <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">
                          Auto-Sync Intervall
                        </label>
                        <select
                          value={srcInterval}
                          onChange={(e) => setSrcInterval(Number(e.target.value))}
                          className="w-full px-2.5 py-1.5 text-sm bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg"
                        >
                          <option value={0}>Nur manuell</option>
                          <option value={15}>Alle 15 Minuten</option>
                          <option value={60}>Stündlich</option>
                          <option value={360}>Alle 6 Stunden</option>
                          <option value={1440}>Täglich</option>
                        </select>
                      </div>
                    </div>

                    {srcType === 'caldav' && (
                      <div>
                        <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">
                          Synchronisationsrichtung
                        </label>
                        <select
                          value={srcDirection}
                          onChange={(e) =>
                            setSrcDirection(e.target.value as 'pull' | 'push' | 'bidirectional')
                          }
                          className="w-full px-2.5 py-1.5 text-sm bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg"
                        >
                          <option value="bidirectional">Bidirektional (Lokal ↔ Extern)</option>
                          <option value="pull">Nur abrufen (Extern → Lokal)</option>
                          <option value="push">Nur senden (Lokal → Extern)</option>
                        </select>
                      </div>
                    )}

                    <div>
                      <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">
                        {srcType === 'caldav' ? 'CalDAV-Kalender-URL' : 'ICS / Webcal-URL'}
                      </label>
                      <input
                        type="text"
                        required
                        value={srcUrl}
                        onChange={(e) => setSrcUrl(e.target.value)}
                        placeholder={
                          srcType === 'caldav'
                            ? 'https://cloud.firma.de/remote.php/dav/calendars/user/personal/'
                            : 'https://.../calendar.ics oder webcal://...'
                        }
                        className="w-full px-3 py-1.5 text-sm font-mono bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg"
                      />
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">
                          Benutzername (optional)
                        </label>
                        <input
                          type="text"
                          value={srcUsername}
                          onChange={(e) => setSrcUsername(e.target.value)}
                          placeholder="CalDAV / Basic-Auth User"
                          className="w-full px-3 py-1.5 text-sm bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg"
                        />
                      </div>
                      <div>
                        <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">
                          App-Passwort (verschlüsselt)
                        </label>
                        <input
                          type="password"
                          autoComplete="new-password"
                          value={srcPassword}
                          onChange={(e) => setSrcPassword(e.target.value)}
                          placeholder={
                            envCaldavConfigured
                              ? 'Fallback über CALDAV_PASSWORD (ENV)'
                              : globalCaldavConfigured
                                ? 'Globaler Fallback aktiv (oder eigenes setzen)'
                                : 'Optional (AES-256 verschlüsselt)'
                          }
                          className="w-full px-3 py-1.5 text-sm bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg"
                        />
                      </div>
                    </div>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      CalDAV-Passwörter werden <strong className="font-medium">AES-256-GCM verschlüsselt</strong> in der Datenbank gespeichert (alternativ global über{' '}
                      <span className="font-mono">CALDAV_PASSWORD</span>).
                      {secretVault && !secretVault.keyPersistent && (
                        <>
                          {' '}
                          <span className="text-amber-700 dark:text-amber-400">
                            Für dauerhafte Entschlüsselung nach Container-Neustarts bitte{' '}
                            <span className="font-mono">SECRETS_ENCRYPTION_KEY</span> oder{' '}
                            <span className="font-mono">STORAGE_ENCRYPTION_KEY</span> in der Server-Umgebung setzen.
                          </span>
                        </>
                      )}
                    </p>

                    <div className="flex items-center justify-between pt-1">
                      <div className="flex items-center gap-1.5">
                        <span className="text-xs text-slate-500 dark:text-slate-400 mr-1">
                          Farbe:
                        </span>
                        {SOURCE_COLOR_OPTIONS.map((c) => (
                          <button
                            key={c.hex}
                            type="button"
                            onClick={() => setSrcColor(c.hex)}
                            aria-label={c.label}
                            className={`w-5 h-5 rounded-md ${c.swatchClass} cursor-pointer ${
                              srcColor === c.hex
                                ? 'ring-2 ring-offset-2 ring-slate-900 dark:ring-white dark:ring-offset-slate-900'
                                : 'opacity-70 hover:opacity-100'
                            }`}
                          />
                        ))}
                      </div>

                      <button
                        type="submit"
                        disabled={addingSource}
                        className="px-3.5 py-1.5 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg cursor-pointer disabled:opacity-50"
                      >
                        {addingSource ? 'Verbindet…' : 'Verbinden & Sync'}
                      </button>
                    </div>
                  </form>
                ) : (
                  <div className="p-4 rounded-lg bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 text-xs text-slate-500">
                    Zum Hinzufügen oder Synchronisieren externer Kalender benötigen Sie die
                    Berechtigung „Kalendertermine verwalten“.
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="p-5 grid grid-cols-1 lg:grid-cols-12 gap-6">
              {/* Direct ICS File Export & Import */}
              <div className="lg:col-span-5 space-y-4">
                <div>
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Kalender als .ics-Datei exportieren
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    RFC-5545-konforme iCalendar-Datei inklusive Erinnerungen und verknüpften
                    Dokumenten-Referenzen für Apple Kalender, Outlook, Google &amp; Thunderbird.
                  </p>
                </div>

                <div className="space-y-2 p-3.5 rounded-lg bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800">
                  <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={exportIncludeExternal}
                      onChange={(e) => setExportIncludeExternal(e.target.checked)}
                      className="rounded border-slate-300 text-teal-700"
                    />
                    Synchronisierte externe Termine einschließen
                  </label>
                </div>

                <div className="space-y-3">
                  <button
                    type="button"
                    disabled={exporting}
                    onClick={() => void handleExportIcs()}
                    className="px-3.5 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    <Download className="w-3.5 h-3.5" />
                    {exporting ? 'Exportiert…' : 'archivium-kalender.ics herunterladen'}
                  </button>

                  {canWrite && (
                    <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2">
                      <label className="block text-xs text-slate-600 dark:text-slate-400">
                        Ziel-Dokument für ICS-Import (Pflichtfeld)
                      </label>
                      <select
                        value={importDocumentId}
                        onChange={(e) => setImportDocumentId(e.target.value)}
                        disabled={documents.length === 0}
                        className="w-full px-3 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg disabled:opacity-50"
                      >
                        {documents.length === 0 ? (
                          <option value="">Keine zugänglichen Dokumente vorhanden</option>
                        ) : (
                          documents.map((d) => (
                            <option key={d.id} value={d.id}>
                              {d.archive_serial_number} — {d.title}
                            </option>
                          ))
                        )}
                      </select>
                      <button
                        type="button"
                        disabled={importing || !importDocumentId}
                        onClick={() => icsInputRef.current?.click()}
                        className="px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-lg flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                      >
                        <Upload className="w-3.5 h-3.5" />
                        {importing ? 'Importiert…' : '.ics-Datei zum Dokument importieren'}
                      </button>
                    </div>
                  )}
                </div>
              </div>

              {/* Live ICS Subscription Feed */}
              <div className="lg:col-span-7 space-y-4 lg:border-l lg:border-slate-200 lg:dark:border-slate-800 lg:pl-6">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      Live-Abo-Feed (Lokal → Externe Kalender-Apps)
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      Abonnieren Sie Ihren Archivium-Kalender direkt in Apple Kalender, Google
                      Kalender, Outlook oder Nextcloud. Neue Fristen erscheinen automatisch.
                    </p>
                  </div>
                </div>

                {!feedSettings?.active ? (
                  <div className="p-4 rounded-lg bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <p className="text-xs text-slate-600 dark:text-slate-400">
                      Kein aktiver Abo-Link vorhanden. Erzeugen Sie einen persönlichen, jederzeit
                      widerrufbaren Token-Link.
                    </p>
                    <button
                      type="button"
                      disabled={feedBusy}
                      onClick={() => void handleGenerateFeedToken()}
                      className="px-3.5 py-1.5 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg whitespace-nowrap cursor-pointer disabled:opacity-50"
                    >
                      Abo-Link erzeugen
                    </button>
                  </div>
                ) : (
                  <div className="space-y-3 p-4 rounded-lg bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="font-medium text-teal-700 dark:text-teal-400">
                        Persönlicher ICS-Abo-Feed aktiv
                      </span>
                      <span className="font-mono text-[11px] text-slate-500">
                        {feedSettings.lastAccessedAt
                          ? `Zuletzt abgerufen: ${formatDateTimeDe(feedSettings.lastAccessedAt)}`
                          : 'Noch nicht extern abgerufen'}
                      </span>
                    </div>

                    {fullHttpsFeedUrl ? (
                      <div className="space-y-2">
                        <div className="space-y-1">
                          <span className="block text-[11px] font-medium text-slate-600 dark:text-slate-400">
                            HTTPS-Abo-URL (Google Kalender, Nextcloud, Outlook Web):
                          </span>
                          <div className="flex items-center gap-2">
                            <input
                              type="text"
                              readOnly
                              value={fullHttpsFeedUrl}
                              className="flex-1 px-2.5 py-1.5 text-xs font-mono bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-md text-slate-800 dark:text-slate-200"
                            />
                            <button
                              type="button"
                              onClick={() => void copyToClipboard(fullHttpsFeedUrl, 'https')}
                              className="px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-md flex items-center gap-1 cursor-pointer"
                            >
                              <Copy className="w-3.5 h-3.5" />
                              {copiedField === 'https' ? 'Kopiert' : 'Kopieren'}
                            </button>
                          </div>
                        </div>

                        {fullWebcalFeedUrl && (
                          <div className="space-y-1">
                            <span className="block text-[11px] font-medium text-slate-600 dark:text-slate-400">
                              Webcal-URL (Apple Kalender / macOS / iOS / Thunderbird):
                            </span>
                            <div className="flex items-center gap-2">
                              <input
                                type="text"
                                readOnly
                                value={fullWebcalFeedUrl}
                                className="flex-1 px-2.5 py-1.5 text-xs font-mono bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-md text-slate-800 dark:text-slate-200"
                              />
                              <button
                                type="button"
                                onClick={() => void copyToClipboard(fullWebcalFeedUrl, 'webcal')}
                                className="px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-md flex items-center gap-1 cursor-pointer"
                              >
                                <Copy className="w-3.5 h-3.5" />
                                {copiedField === 'webcal' ? 'Kopiert' : 'Kopieren'}
                              </button>
                            </div>
                          </div>
                        )}
                        <p className="text-[11px] text-amber-700 dark:text-amber-400">
                          Hinweis: Der vollständige Token wird aus Sicherheitsgründen nur einmalig
                          angezeigt (serverseitig wird nur ein kryptografischer Hash gespeichert).
                        </p>
                      </div>
                    ) : (
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        Der aktuelle Token ist sicher gehasht hinterlegt. Falls Sie die URL erneut
                        benötigen, können Sie jederzeit einen neuen Link erzeugen (der alte wird
                        dabei ungültig).
                      </p>
                    )}

                    <div className="flex flex-wrap items-center gap-4 pt-1">
                      <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                        <input
                          type="checkbox"
                          disabled={feedBusy}
                          checked={feedSettings.includePending}
                          onChange={(e) =>
                            void handleUpdateFeedOptions({ includePending: e.target.checked })
                          }
                          className="rounded border-slate-300 text-teal-700"
                        />
                        KI-Vorschläge im Feed
                      </label>
                      <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                        <input
                          type="checkbox"
                          disabled={feedBusy}
                          checked={feedSettings.includeExternal}
                          onChange={(e) =>
                            void handleUpdateFeedOptions({ includeExternal: e.target.checked })
                          }
                          className="rounded border-slate-300 text-teal-700"
                        />
                        Externe Termine im Feed
                      </label>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
                      <button
                        type="button"
                        disabled={feedBusy}
                        onClick={() => void handleGenerateFeedToken()}
                        className="px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-md flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                      >
                        <RotateCw className="w-3.5 h-3.5" />
                        Neuen Link erzeugen
                      </button>
                      <button
                        type="button"
                        disabled={feedBusy}
                        onClick={() => void handleRevokeFeedToken()}
                        className="px-3 py-1.5 text-xs font-medium text-red-700 dark:text-red-400 border border-red-200 dark:border-red-900 hover:bg-red-50 dark:hover:bg-red-950/40 rounded-md cursor-pointer disabled:opacity-50"
                      >
                        Abo-Link widerrufen
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Recently Auto-Added AI Calendar Events (collapsed by default, max 10 entries) */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
        <div
          className={`px-4 sm:px-5 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
            recentAiExpanded ? 'border-b border-slate-200 dark:border-slate-800' : ''
          }`}
        >
          <button
            type="button"
            onClick={() => setRecentAiExpanded((v) => !v)}
            aria-expanded={recentAiExpanded}
            className="flex items-center gap-2.5 text-left min-w-0 cursor-pointer group"
          >
            <span className="p-1 rounded-md text-slate-500 group-hover:text-slate-900 dark:group-hover:text-slate-100 group-hover:bg-slate-100 dark:group-hover:bg-slate-800 transition-colors shrink-0">
              {recentAiExpanded ? (
                <ChevronDown className="w-4 h-4" />
              ) : (
                <ChevronRight className="w-4 h-4" />
              )}
            </span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Zuletzt von der KI eingetragene Termine ({displayedRecentAiEvents.length})
                </h3>
                <span className="text-[11px] font-mono tabular-nums text-slate-400 dark:text-slate-500">
                  max. {RECENT_AI_MAX_ITEMS}
                </span>
              </div>
              {recentAiExpanded && (
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Automatisch aus Dokumenten direkt in den Kalender eingetragen — ältere Einträge
                  bleiben im Kalender und fallen automatisch aus dieser Liste.
                </p>
              )}
            </div>
          </button>

          {displayedRecentAiEvents.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 shrink-0 pl-8 sm:pl-0">
              {!confirmBulkDeleteRecent && (
                <button
                  type="button"
                  disabled={bulkDeletingRecent || deletingRecentEventId !== null}
                  onClick={handleClearRecentAiList}
                  className="px-2.5 py-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-lg transition-colors flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-50"
                  title="Liste leeren (alle Termine bleiben im Kalender)"
                >
                  <Check className="w-3.5 h-3.5" />
                  Liste leeren
                </button>
              )}
              {canWrite &&
                (confirmBulkDeleteRecent ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-medium text-red-700 dark:text-red-400">
                      Alle {displayedRecentAiEvents.length} aus Kalender löschen?
                    </span>
                    <button
                      type="button"
                      disabled={bulkDeletingRecent}
                      onClick={() => void handleBulkDeleteRecentAi()}
                      className="px-3 py-1.5 text-xs font-medium text-white bg-red-600 hover:bg-red-700 rounded-lg transition-colors flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-50"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      {bulkDeletingRecent ? 'Entfernt…' : 'Ja, alle entfernen'}
                    </button>
                    <button
                      type="button"
                      disabled={bulkDeletingRecent}
                      onClick={() => setConfirmBulkDeleteRecent(false)}
                      className="px-2.5 py-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-lg transition-colors whitespace-nowrap cursor-pointer disabled:opacity-50"
                    >
                      Abbrechen
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    disabled={bulkDeletingRecent || deletingRecentEventId !== null}
                    onClick={() => setConfirmBulkDeleteRecent(true)}
                    className="px-3 py-1.5 text-xs font-medium text-red-700 dark:text-red-400 border border-red-200 dark:border-red-900/70 hover:bg-red-50 dark:hover:bg-red-950/40 rounded-lg transition-colors flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-50"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Alle entfernen ({displayedRecentAiEvents.length})
                  </button>
                ))}
            </div>
          )}
        </div>

        {recentAiExpanded &&
          (displayedRecentAiEvents.length === 0 ? (
            <div className="px-5 py-6 text-center text-xs text-slate-500 dark:text-slate-400">
              Die Liste ist leer. Neu von der KI erkannte Termine erscheinen hier automatisch (bis
              zu {RECENT_AI_MAX_ITEMS} Einträge).
            </div>
          ) : (
            <div className="divide-y divide-slate-200 dark:divide-slate-800">
              {displayedRecentAiEvents.map((ev) => {
                const isRemoving = deletingRecentEventId === ev.id;
                return (
                  <div
                    key={ev.id}
                    className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                  >
                    <div className="space-y-0.5 min-w-0">
                      <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                        {ev.title}
                      </p>
                      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                        <span className="font-mono tabular-nums text-teal-700 dark:text-teal-400 font-medium">
                          {formatDateDe(ev.event_date)} {ev.event_time || ''}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="inline-flex items-center gap-1.5">
                          <span
                            className="w-2 h-2 rounded-xs shrink-0"
                            style={{
                              backgroundColor:
                                categoryColorMap.get((ev.category || '').toLowerCase()) ||
                                '#0f766e',
                            }}
                          />
                          {ev.category}
                        </span>
                        {ev.document_id && (
                          <>
                            <span aria-hidden="true">·</span>
                            <button
                              type="button"
                              onClick={() => onSelectDocument(ev.document_id!)}
                              className="text-teal-700 dark:text-teal-400 hover:underline cursor-pointer text-left"
                            >
                              {ev.document_asn} ({ev.document_title})
                            </button>
                          </>
                        )}
                        {ev.created_at && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono tabular-nums text-[11px] text-slate-400 dark:text-slate-500">
                              Eingetragen: {formatDateTimeDe(ev.created_at)}
                            </span>
                          </>
                        )}
                      </div>
                    </div>
                    {canWrite && (
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          disabled={isRemoving || bulkDeletingRecent}
                          onClick={() => void handleRemoveRecentAiEvent(ev)}
                          className="px-3 py-1.5 text-xs font-medium text-red-700 dark:text-red-400 border border-red-200 dark:border-red-900/70 hover:bg-red-50 dark:hover:bg-red-950/40 rounded-lg transition-colors flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-50"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          {isRemoving ? 'Entfernt…' : 'Entfernen'}
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ))}
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Monthly Calendar */}
        <div className="xl:col-span-8 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                {MONTHS[viewMonth]} {viewYear}
              </h2>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={prevMonth}
                  className="p-1.5 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-md cursor-pointer"
                  aria-label="Vorheriger Monat"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setViewYear(today.getFullYear());
                    setViewMonth(today.getMonth());
                  }}
                  className="px-2.5 py-1 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-md cursor-pointer"
                >
                  Heute
                </button>
                <button
                  type="button"
                  onClick={nextMonth}
                  className="p-1.5 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-md cursor-pointer"
                  aria-label="Nächster Monat"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {hasExternalEvents && (
                <select
                  aria-label="Terminquelle filtern"
                  value={sourceFilter}
                  onChange={(e) =>
                    setSourceFilter(e.target.value as 'all' | 'local' | 'external')
                  }
                  className="px-2.5 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-700 dark:text-slate-300"
                >
                  <option value="all">Alle Quellen</option>
                  <option value="local">Nur lokal</option>
                  <option value="external">Nur extern</option>
                </select>
              )}

              <button
                type="button"
                disabled={exporting}
                onClick={() => void handleExportIcs()}
                className="px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-lg transition-colors flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-50"
                title="Kalender als .ics-Datei exportieren"
              >
                <Download className="w-3.5 h-3.5" />
                .ics Export
              </button>

              {canWrite && (
                <button
                  type="button"
                  disabled={importing}
                  onClick={() => {
                    setSyncTab('export_feed');
                    setShowSyncPanel(true);
                  }}
                  className="px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-lg transition-colors flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-50"
                  title="Termine aus .ics-Datei einem Dokument zuordnen"
                >
                  <Upload className="w-3.5 h-3.5" />
                  .ics Import
                </button>
              )}

              <button
                type="button"
                onClick={() => setShowSyncPanel((v) => !v)}
                className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-colors flex items-center gap-1.5 whitespace-nowrap cursor-pointer border ${
                  showSyncPanel
                    ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 border-slate-900 dark:border-slate-100'
                    : 'text-slate-700 dark:text-slate-200 border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
                }`}
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Sync &amp; Abo{syncSources.length > 0 ? ` (${syncSources.length})` : ''}
              </button>

              {canWrite && onOpenCategoryManager && (
                <button
                  type="button"
                  onClick={onOpenCategoryManager}
                  className="px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-lg transition-colors flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                  title="Kalender-Kategorien anlegen, bearbeiten oder löschen"
                >
                  <Tag className="w-3.5 h-3.5 text-teal-700 dark:text-teal-400" />
                  Kategorien
                </button>
              )}

              {canWrite && (
                <button
                  type="button"
                  onClick={() => setShowCreate((v) => !v)}
                  className="px-3.5 py-1.5 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg transition-colors flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Dokument-Termin
                </button>
              )}
            </div>
          </div>

          {showCreate && (
            <form
              onSubmit={handleCreate}
              className="p-5 bg-slate-50 dark:bg-slate-950/60 border-b border-slate-200 dark:border-slate-800 grid grid-cols-1 sm:grid-cols-6 gap-3"
            >
              <div className="sm:col-span-3">
                <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">
                  Titel
                </label>
                <input
                  type="text"
                  required
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="z.B. Steuerberater-Abgabe Q4"
                  className="w-full px-3 py-1.5 text-sm bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">
                  Datum
                </label>
                <input
                  type="date"
                  required
                  value={eventDate}
                  onChange={(e) => setEventDate(e.target.value)}
                  className="w-full px-3 py-1.5 text-sm font-mono bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg"
                />
              </div>
              <div className="sm:col-span-1">
                <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">
                  Uhrzeit
                </label>
                <input
                  type="time"
                  value={eventTime}
                  onChange={(e) => setEventTime(e.target.value)}
                  className="w-full px-2.5 py-1.5 text-sm font-mono bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg"
                />
              </div>
              <div className="sm:col-span-2">
                <div className="flex items-center justify-between mb-1">
                  <label className="block text-xs text-slate-600 dark:text-slate-400">
                    Kategorie
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      setQuickCatTarget((t) => (t === 'create' ? null : 'create'));
                      setQuickCatName('');
                    }}
                    className="text-[11px] font-medium text-teal-700 dark:text-teal-400 hover:underline flex items-center gap-0.5 cursor-pointer"
                  >
                    <Plus className="w-3 h-3" /> Neu
                  </button>
                </div>
                <select
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                  className="w-full px-3 py-1.5 text-sm bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg"
                >
                  {effectiveCategories.map((c) => (
                    <option key={c.id} value={c.name}>
                      {c.name}
                    </option>
                  ))}
                  {category && !effectiveCategories.some((c) => c.name === category) && (
                    <option value={category}>{category}</option>
                  )}
                </select>
                {quickCatTarget === 'create' && (
                  <div className="mt-2 p-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-2">
                    <div className="flex items-center gap-1.5">
                      <input
                        type="text"
                        maxLength={60}
                        value={quickCatName}
                        onChange={(e) => setQuickCatName(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            void handleQuickCreateCategory('create');
                          }
                        }}
                        placeholder="Neue Kategorie…"
                        className="flex-1 min-w-0 px-2 py-1 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded"
                      />
                      <button
                        type="button"
                        disabled={quickCatBusy || !quickCatName.trim()}
                        onClick={() => void handleQuickCreateCategory('create')}
                        className="px-2 py-1 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-50 rounded cursor-pointer"
                      >
                        OK
                      </button>
                    </div>
                    <div className="flex items-center gap-1">
                      {COLOR_SWATCHES.map((hex) => (
                        <button
                          key={hex}
                          type="button"
                          onClick={() => setQuickCatColor(hex)}
                          className={`w-4 h-4 rounded border cursor-pointer ${
                            quickCatColor === hex
                              ? 'ring-2 ring-slate-900 dark:ring-slate-100 border-white'
                              : 'border-slate-300'
                          }`}
                          style={{ backgroundColor: hex }}
                        />
                      ))}
                    </div>
                  </div>
                )}
              </div>
              <div className="sm:col-span-4">
                <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">
                  Verknüpftes Dokument *
                </label>
                <select
                  required
                  value={documentId}
                  onChange={(e) => setDocumentId(e.target.value)}
                  disabled={documents.length === 0}
                  className="w-full px-3 py-1.5 text-sm bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg disabled:opacity-50"
                >
                  {documents.length === 0 ? (
                    <option value="">Kein zugängliches Dokument vorhanden</option>
                  ) : (
                    <>
                      <option value="" disabled>
                        Dokument auswählen…
                      </option>
                      {documents.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.archive_serial_number} — {d.title}
                        </option>
                      ))}
                    </>
                  )}
                </select>
                {documents.length === 0 && (
                  <p className="mt-1 text-[11px] text-amber-700 dark:text-amber-400">
                    Jeder Kalendereintrag muss mit einem Dokument verknüpft sein. Laden Sie zuerst
                    ein Dokument hoch.
                  </p>
                )}
              </div>
              <div className="sm:col-span-6">
                <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">
                  Notiz / Beschreibung (optional)
                </label>
                <input
                  type="text"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Optionale Details für den Dokument-Termin & ICS-Export"
                  className="w-full px-3 py-1.5 text-sm bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg"
                />
              </div>
              <div className="sm:col-span-6 flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setShowCreate(false)}
                  className="px-3 py-1.5 text-xs text-slate-600 dark:text-slate-300 hover:underline cursor-pointer"
                >
                  Abbrechen
                </button>
                <button
                  type="submit"
                  disabled={saving || !documentId || documents.length === 0}
                  className="px-4 py-1.5 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-50 rounded-lg cursor-pointer"
                >
                  {saving ? 'Speichert…' : 'Speichern'}
                </button>
              </div>
            </form>
          )}

          <div className="grid grid-cols-7 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60">
            {WEEKDAYS.map((wd) => (
              <div
                key={wd}
                className="py-2 px-2 text-center text-xs font-medium text-slate-500 dark:text-slate-400"
              >
                {wd}
              </div>
            ))}
          </div>

          <div className="grid grid-cols-7 divide-x divide-y divide-slate-200 dark:divide-slate-800">
            {calendarCells.map((cell, idx) => {
              const dayEvents = cell.iso ? eventsByDate.get(cell.iso) || [] : [];
              const isToday = cell.iso === todayIso;
              return (
                <div
                  key={idx}
                  className={`min-h-[96px] p-2 ${
                    cell.day === null
                      ? 'bg-slate-50/50 dark:bg-slate-950/30'
                      : 'bg-white dark:bg-slate-900'
                  }`}
                >
                  {cell.day !== null && (
                    <>
                      <div className="flex items-center justify-between mb-1">
                        <span
                          className={`text-xs font-mono tabular-nums ${
                            isToday
                              ? 'font-bold text-teal-700 dark:text-teal-400 underline underline-offset-4'
                              : 'text-slate-600 dark:text-slate-400'
                          }`}
                        >
                          {cell.day}
                        </span>
                      </div>
                      <div className="space-y-1">
                        {dayEvents.map((ev) => {
                          const isExternal =
                            ev.sync_source_id !== null && ev.sync_source_id !== undefined;
                          const extStyle = isExternal
                            ? getSourceColorMeta(ev.sync_source_color).cellClass
                            : 'bg-teal-50 dark:bg-teal-950/50 text-teal-900 dark:text-teal-200 border border-teal-200/80 dark:border-teal-800';
                          return (
                            <button
                              key={ev.id}
                              type="button"
                              onClick={() => {
                                if (ev.document_id) onSelectDocument(ev.document_id);
                              }}
                              className={`w-full text-left px-1.5 py-1 rounded text-[11px] leading-tight truncate block transition-colors ${extStyle} ${
                                ev.document_id ? 'cursor-pointer hover:opacity-80' : 'cursor-default'
                              }`}
                              title={
                                isExternal && ev.external_source_name
                                  ? `${ev.title} (${ev.external_source_name})`
                                  : ev.title
                              }
                            >
                              {ev.title}
                            </button>
                          );
                        })}
                      </div>
                    </>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* Upcoming Agenda List (Next 7 Days) */}
        <div className="xl:col-span-4 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Anstehende Fristen &amp; Termine ({upcomingEvents.length})
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                Nächste {UPCOMING_WINDOW_DAYS} Tage (ab heute)
              </p>
            </div>
            {canWrite && syncSources.length > 0 && (
              <button
                type="button"
                disabled={runningSourceId !== null}
                onClick={() => void handleRunAllSyncs()}
                className="p-1.5 text-slate-500 hover:text-teal-700 dark:hover:text-teal-400 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-md cursor-pointer disabled:opacity-50"
                title="Externe Kalender jetzt synchronisieren"
                aria-label="Externe Kalender jetzt synchronisieren"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${runningSourceId !== null ? 'animate-spin' : ''}`}
                />
              </button>
            )}
          </div>
          {upcomingEvents.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500 dark:text-slate-400">
              Keine anstehenden Termine in den nächsten {UPCOMING_WINDOW_DAYS} Tagen.
            </div>
          ) : (
            <div className="divide-y divide-slate-200 dark:divide-slate-800">
              {upcomingEvents.map((ev) => {
                const isExternal =
                  ev.sync_source_id !== null && ev.sync_source_id !== undefined;
                const extColor = isExternal ? getSourceColorMeta(ev.sync_source_color) : null;
                const isEditing = editingEventId === ev.id;
                const catColor =
                  categoryColorMap.get((ev.category || '').toLowerCase()) || '#0f766e';

                if (isEditing && canWrite && !isExternal) {
                  return (
                    <div
                      key={ev.id}
                      className="p-4 bg-slate-50/90 dark:bg-slate-950/60 space-y-2.5"
                    >
                      <div className="space-y-1">
                        <label className="block text-[11px] text-slate-500">Titel</label>
                        <input
                          type="text"
                          value={editTitle}
                          onChange={(e) => setEditTitle(e.target.value)}
                          className="w-full px-2.5 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-md"
                        />
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        <div className="space-y-1">
                          <label className="block text-[11px] text-slate-500">Datum</label>
                          <input
                            type="date"
                            value={editDate}
                            onChange={(e) => setEditDate(e.target.value)}
                            className="w-full px-2 py-1.5 text-xs font-mono bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-md"
                          />
                        </div>
                        <div className="space-y-1">
                          <label className="block text-[11px] text-slate-500">Uhrzeit</label>
                          <input
                            type="time"
                            value={editTime}
                            onChange={(e) => setEditTime(e.target.value)}
                            className="w-full px-2 py-1.5 text-xs font-mono bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-md"
                          />
                        </div>
                      </div>
                      <div className="space-y-1">
                        <div className="flex items-center justify-between">
                          <label className="block text-[11px] text-slate-500">Kategorie</label>
                          <button
                            type="button"
                            onClick={() => {
                              setQuickCatTarget((t) => (t === 'edit' ? null : 'edit'));
                              setQuickCatName('');
                            }}
                            className="text-[11px] font-medium text-teal-700 dark:text-teal-400 hover:underline flex items-center gap-0.5 cursor-pointer"
                          >
                            <Plus className="w-3 h-3" /> Neu
                          </button>
                        </div>
                        <select
                          value={editCategory}
                          onChange={(e) => setEditCategory(e.target.value)}
                          className="w-full px-2.5 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-md"
                        >
                          {effectiveCategories.map((c) => (
                            <option key={c.id} value={c.name}>
                              {c.name}
                            </option>
                          ))}
                          {editCategory &&
                            !effectiveCategories.some((c) => c.name === editCategory) && (
                              <option value={editCategory}>{editCategory}</option>
                            )}
                        </select>
                        {quickCatTarget === 'edit' && (
                          <div className="p-2 rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-1.5">
                            <div className="flex items-center gap-1">
                              <input
                                type="text"
                                maxLength={60}
                                value={quickCatName}
                                onChange={(e) => setQuickCatName(e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') {
                                    e.preventDefault();
                                    void handleQuickCreateCategory('edit');
                                  }
                                }}
                                placeholder="Neue Kategorie…"
                                className="flex-1 min-w-0 px-2 py-1 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded"
                              />
                              <button
                                type="button"
                                disabled={quickCatBusy || !quickCatName.trim()}
                                onClick={() => void handleQuickCreateCategory('edit')}
                                className="px-2 py-1 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-50 rounded cursor-pointer"
                              >
                                OK
                              </button>
                            </div>
                            <div className="flex items-center gap-1">
                              {COLOR_SWATCHES.map((hex) => (
                                <button
                                  key={hex}
                                  type="button"
                                  onClick={() => setQuickCatColor(hex)}
                                  className={`w-4 h-4 rounded border cursor-pointer ${
                                    quickCatColor === hex
                                      ? 'ring-2 ring-slate-900 dark:ring-slate-100 border-white'
                                      : 'border-slate-300'
                                  }`}
                                  style={{ backgroundColor: hex }}
                                />
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                      {documents.length > 0 && (
                        <div className="space-y-1">
                          <label className="block text-[11px] text-slate-500">
                            Verknüpftes Dokument
                          </label>
                          <select
                            value={editDocumentId}
                            onChange={(e) => setEditDocumentId(e.target.value)}
                            className="w-full px-2.5 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-md"
                          >
                            {documents.map((d) => (
                              <option key={d.id} value={d.id}>
                                {d.archive_serial_number} — {d.title}
                              </option>
                            ))}
                          </select>
                        </div>
                      )}
                      <div className="space-y-1">
                        <label className="block text-[11px] text-slate-500">Notiz</label>
                        <input
                          type="text"
                          value={editDescription}
                          onChange={(e) => setEditDescription(e.target.value)}
                          className="w-full px-2.5 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-md"
                        />
                      </div>
                      <div className="flex items-center justify-end gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => setEditingEventId(null)}
                          className="px-2.5 py-1 text-xs text-slate-600 dark:text-slate-300 hover:underline cursor-pointer"
                        >
                          Abbrechen
                        </button>
                        <button
                          type="button"
                          disabled={editSaving || !editTitle.trim() || !editDate}
                          onClick={() => void handleSaveEventEdit(ev.id)}
                          className="px-3 py-1 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-50 rounded-md flex items-center gap-1 cursor-pointer"
                        >
                          <Check className="w-3.5 h-3.5" />
                          {editSaving ? 'Speichert…' : 'Speichern'}
                        </button>
                      </div>
                    </div>
                  );
                }

                return (
                  <div key={ev.id} className="p-4 space-y-1.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-start gap-2 min-w-0">
                        {extColor && (
                          <span
                            className={`w-2 h-2 rounded-sm mt-1.5 shrink-0 ${extColor.swatchClass}`}
                            title={ev.external_source_name || 'Externer Kalender'}
                          />
                        )}
                        <p className="text-sm font-medium text-slate-900 dark:text-slate-100 leading-snug">
                          {ev.title}
                        </p>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => void handleExportIcs(ev.id)}
                          className="text-slate-400 hover:text-teal-700 dark:hover:text-teal-400 p-0.5 cursor-pointer"
                          title="Diesen Termin als .ics herunterladen"
                          aria-label="Termin als .ics exportieren"
                        >
                          <Download className="w-3.5 h-3.5" />
                        </button>
                        {canWrite && !isExternal && (
                          <button
                            type="button"
                            onClick={() => startEditEvent(ev)}
                            className="text-slate-400 hover:text-teal-700 dark:hover:text-teal-400 p-0.5 cursor-pointer"
                            title="Termin & Kategorie bearbeiten"
                            aria-label="Termin bearbeiten"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                        )}
                        {canWrite && !isExternal && (
                          <button
                            type="button"
                            onClick={() => void handleDelete(ev.id)}
                            className="text-slate-400 hover:text-red-600 dark:hover:text-red-400 p-0.5 cursor-pointer"
                            aria-label="Termin löschen"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500 dark:text-slate-400">
                      <span className="font-mono tabular-nums text-slate-700 dark:text-slate-300">
                        {formatDateDe(ev.event_date)} {ev.event_time || ''}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="inline-flex items-center gap-1.5">
                        <span
                          className="w-2 h-2 rounded-xs shrink-0"
                          style={{ backgroundColor: catColor }}
                        />
                        {ev.category}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>
                        {isExternal
                          ? `Extern: ${ev.external_source_name || 'Sync'}`
                          : ev.ai_extracted
                            ? 'KI-erkannt'
                            : 'Lokal'}
                      </span>
                    </div>
                    {ev.description && (
                      <p className="text-xs text-slate-600 dark:text-slate-400 whitespace-pre-line">
                        {ev.description}
                      </p>
                    )}
                    {ev.document_id && (
                      <button
                        type="button"
                        onClick={() => onSelectDocument(ev.document_id!)}
                        className="text-xs font-medium text-teal-700 dark:text-teal-400 hover:underline cursor-pointer"
                      >
                        Dokument öffnen: {ev.document_asn}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
