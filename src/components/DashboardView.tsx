import React, { useMemo } from 'react';
import {
  ArrowRight,
  Calendar,
  ChevronRight,
  FileText,
  FileUp,
  Lock,
} from 'lucide-react';
import { formatBytes, formatDateDe, formatDateTimeDe } from '../lib/api';
import type {
  AsyncJobRecord,
  AuthUser,
  CalendarEventRecord,
  DocumentRecord,
} from '../types';

interface DashboardViewProps {
  currentUser: AuthUser;
  documents: DocumentRecord[];
  calendarEvents: CalendarEventRecord[];
  jobs: AsyncJobRecord[];
  trashCount: number;
  loading: boolean;
  canReadDocs: boolean;
  canWriteDocs: boolean;
  canReadCalendar: boolean;
  canReadTrash: boolean;
  canReadJobs: boolean;
  onSelectDocument: (id: number) => void;
  onOpenUpload: () => void;
  onNavigate: (tab: 'documents' | 'calendar' | 'jobs' | 'trash') => void;
}

const DASHBOARD_EVENT_WINDOW_DAYS = 3;

const OCR_STATUS_META: Record<string, { label: string; cls: string }> = {
  ai_verified: { label: 'Geprüft', cls: 'text-emerald-700 dark:text-emerald-400' },
  extracted: { label: 'OCR erfasst', cls: 'text-emerald-700 dark:text-emerald-400' },
  pending: { label: 'In Verarbeitung', cls: 'text-slate-500 dark:text-slate-400' },
  needs_review: { label: 'Prüfung offen', cls: 'text-red-700 dark:text-red-400' },
  password_required: {
    label: 'Passwort nötig',
    cls: 'text-amber-700 dark:text-amber-400 font-medium',
  },
};

function toLocalIsoDate(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function parseTimestampMs(raw?: string | null): number {
  if (!raw) return 0;
  const normalized = raw.includes('T') ? raw : raw.replace(' ', 'T');
  const parsed = Date.parse(normalized);
  return Number.isNaN(parsed) ? 0 : parsed;
}

function getRelativeDayLabel(eventIso: string, today: Date): string {
  const parts = eventIso.split('-').map(Number);
  if (parts.length !== 3 || parts.some((n) => Number.isNaN(n))) {
    return formatDateDe(eventIso);
  }
  const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const eventDay = new Date(parts[0], parts[1] - 1, parts[2]);
  const diffDays = Math.round(
    (eventDay.getTime() - startOfToday.getTime()) / (24 * 60 * 60 * 1000)
  );
  if (diffDays === 0) return 'Heute';
  if (diffDays === 1) return 'Morgen';
  if (diffDays === 2) return 'Übermorgen';
  if (diffDays === 3) return 'In 3 Tagen';
  return formatDateDe(eventIso);
}

export function DashboardView({
  currentUser,
  documents,
  calendarEvents,
  jobs,
  trashCount,
  loading,
  canReadDocs,
  canWriteDocs,
  canReadCalendar,
  canReadTrash,
  canReadJobs,
  onSelectDocument,
  onOpenUpload,
  onNavigate,
}: DashboardViewProps) {
  const today = useMemo(() => new Date(), []);
  const todayIso = useMemo(() => toLocalIsoDate(today), [today]);
  const threeDaysEndIso = useMemo(
    () =>
      toLocalIsoDate(
        new Date(
          today.getFullYear(),
          today.getMonth(),
          today.getDate() + DASHBOARD_EVENT_WINDOW_DAYS
        )
      ),
    [today]
  );

  const ownDocuments = useMemo(
    () =>
      documents.filter((doc) =>
        doc.owner_id !== null && doc.owner_id !== undefined
          ? Number(doc.owner_id) === Number(currentUser.id)
          : Boolean(doc.access?.isOwner)
      ),
    [documents, currentUser.id]
  );

  const sharedDocumentsCount = useMemo(
    () => Math.max(0, documents.length - ownDocuments.length),
    [documents.length, ownDocuments.length]
  );

  const recentOwnDocuments = useMemo(
    () =>
      [...ownDocuments]
        .sort((a, b) => {
          const timeDiff = parseTimestampMs(b.created_at) - parseTimestampMs(a.created_at);
          if (timeDiff !== 0) return timeDiff;
          return b.id - a.id;
        })
        .slice(0, 10),
    [ownDocuments]
  );

  const upcomingThreeDaysEvents = useMemo(
    () =>
      calendarEvents
        .filter(
          (ev) =>
            ev.status !== 'dismissed' &&
            ev.event_date >= todayIso &&
            ev.event_date <= threeDaysEndIso
        )
        .sort((a, b) => {
          const cmp = a.event_date.localeCompare(b.event_date);
          if (cmp !== 0) return cmp;
          return (a.event_time || '').localeCompare(b.event_time || '');
        }),
    [calendarEvents, todayIso, threeDaysEndIso]
  );

  const stats = useMemo(() => {
    const nowMs = today.getTime();
    const sevenDaysAgoMs = nowMs - 7 * 24 * 60 * 60 * 1000;
    const thirtyDaysAgoMs = nowMs - 30 * 24 * 60 * 60 * 1000;

    let totalBytes = 0;
    let importedLast7Days = 0;
    let importedLast30Days = 0;
    let ocrReady = 0;
    let categorized = 0;
    let embedded = 0;
    let passwordLocked = 0;
    let pendingOcr = 0;

    const typeCounts = new Map<string, number>();

    for (const doc of ownDocuments) {
      totalBytes += Number(doc.file_size || 0);
      const createdMs = parseTimestampMs(doc.created_at);
      if (createdMs >= thirtyDaysAgoMs) importedLast30Days += 1;
      if (createdMs >= sevenDaysAgoMs) importedLast7Days += 1;

      if (doc.ocr_status === 'extracted' || doc.ocr_status === 'ai_verified') {
        ocrReady += 1;
      } else if (doc.ocr_status === 'password_required') {
        passwordLocked += 1;
      } else if (doc.ocr_status === 'pending') {
        pendingOcr += 1;
      }

      if (doc.ai_categorized === 1 || doc.document_type_id) {
        categorized += 1;
      }
      if (doc.has_embedding) {
        embedded += 1;
      }

      const typeLabel = doc.document_type_name?.trim() || 'Ohne Typ';
      typeCounts.set(typeLabel, (typeCounts.get(typeLabel) ?? 0) + 1);
    }

    const topTypes = Array.from(typeCounts.entries())
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'de'))
      .slice(0, 5);

    const ocrPercent =
      ownDocuments.length > 0 ? Math.round((ocrReady / ownDocuments.length) * 100) : 0;

    const eventsToday = upcomingThreeDaysEvents.filter((ev) => ev.event_date === todayIso).length;
    const activeJobs = jobs.filter(
      (j) => j.status === 'queued' || j.status === 'running'
    ).length;

    return {
      totalOwn: ownDocuments.length,
      totalBytes,
      importedLast7Days,
      importedLast30Days,
      ocrReady,
      ocrPercent,
      categorized,
      embedded,
      passwordLocked,
      pendingOcr,
      topTypes,
      eventsToday,
      activeJobs,
    };
  }, [ownDocuments, upcomingThreeDaysEvents, todayIso, today, jobs]);

  return (
    <div className="space-y-6">
      {/* KPI Overview Strip — Single elevation surface with hairline dividers */}
      <div className="grid grid-cols-2 lg:grid-cols-4 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl divide-y lg:divide-y-0 lg:divide-x divide-slate-200 dark:divide-slate-800">
        <div className="p-4">
          <p className="text-xs text-slate-500 dark:text-slate-400">Ihre Dokumente</p>
          <p className="text-2xl font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100 mt-1">
            {stats.totalOwn}
          </p>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 font-mono tabular-nums">
            {formatBytes(stats.totalBytes)}
            {sharedDocumentsCount > 0 ? ` · +${sharedDocumentsCount} freigegeben` : ''}
          </p>
        </div>

        <div className="p-4">
          <p className="text-xs text-slate-500 dark:text-slate-400">Importe (30 Tage)</p>
          <p className="text-2xl font-semibold font-mono tabular-nums text-teal-700 dark:text-teal-400 mt-1">
            {stats.importedLast30Days}
          </p>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 font-mono tabular-nums">
            {stats.importedLast7Days} in den letzten 7 Tagen
          </p>
        </div>

        <div className="p-4">
          <p className="text-xs text-slate-500 dark:text-slate-400">OCR-Quote</p>
          <p className="text-2xl font-semibold font-mono tabular-nums text-emerald-700 dark:text-emerald-400 mt-1">
            {stats.ocrPercent}%
          </p>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 font-mono tabular-nums">
            {stats.ocrReady} von {stats.totalOwn} erfasst
            {stats.pendingOcr > 0 ? ` · ${stats.pendingOcr} offen` : ''}
          </p>
        </div>

        <div className="p-4">
          <p className="text-xs text-slate-500 dark:text-slate-400">Termine (nächste 3 Tage)</p>
          <p className="text-2xl font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100 mt-1">
            {canReadCalendar ? upcomingThreeDaysEvents.length : '—'}
          </p>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 font-mono tabular-nums">
            {canReadCalendar
              ? stats.eventsToday > 0
                ? `${stats.eventsToday} heute fällig`
                : 'Heute keine Termine'
              : 'Kein Kalenderzugriff'}
          </p>
        </div>
      </div>

      {/* Password-protected PDFs callout (only when relevant) */}
      {canReadDocs && stats.passwordLocked > 0 && (
        <div className="px-4 py-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/60 flex flex-wrap items-center justify-between gap-3 text-xs text-amber-900 dark:text-amber-200">
          <div className="flex items-center gap-2">
            <Lock className="w-4 h-4 text-amber-700 dark:text-amber-400 shrink-0" />
            <span>
              <strong>
                {stats.passwordLocked}{' '}
                {stats.passwordLocked === 1
                  ? 'passwortgeschütztes PDF wartet'
                  : 'passwortgeschützte PDFs warten'}
              </strong>{' '}
              auf Entsperrung, um durchsuchbar indiziert zu werden.
            </span>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('documents')}
            className="px-3 py-1.5 text-xs font-medium text-amber-900 dark:text-amber-100 bg-white dark:bg-slate-900 border border-amber-300 dark:border-amber-800 hover:bg-amber-100/60 dark:hover:bg-amber-900/40 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
          >
            Zu den Dokumenten
          </button>
        </div>
      )}

      {/* Main 12-Column Workspace Grid */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Left: 10 Recently Imported Documents by Current User */}
        {canReadDocs && (
          <section className="xl:col-span-8 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Ihre 10 zuletzt importierten Dokumente
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                  Neueste Eingänge von {currentUser.display_name} (@{currentUser.username})
                </p>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('documents')}
                className="text-xs font-medium text-teal-700 dark:text-teal-400 hover:text-teal-800 dark:hover:text-teal-300 inline-flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
              >
                Alle Dokumente
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>

            {loading ? (
              <div className="divide-y divide-slate-200 dark:divide-slate-800">
                {Array.from({ length: 5 }).map((_, idx) => (
                  <div key={idx} className="px-5 py-3.5 space-y-2">
                    <div className="h-4 w-2/3 bg-slate-100 dark:bg-slate-800 rounded animate-pulse" />
                    <div className="h-3 w-1/2 bg-slate-100 dark:bg-slate-800 rounded animate-pulse" />
                  </div>
                ))}
              </div>
            ) : recentOwnDocuments.length === 0 ? (
              <div className="py-12 px-6 text-center">
                <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                  Noch keine eigenen Dokumente importiert
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                  Laden Sie Ihr erstes Dokument hoch oder richten Sie den E-Mail-Abruf ein.
                </p>
                {canWriteDocs && (
                  <button
                    type="button"
                    onClick={onOpenUpload}
                    className="mt-4 px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg transition-colors inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <FileUp className="w-3.5 h-3.5" />
                    Dokument hochladen
                  </button>
                )}
              </div>
            ) : (
              <div className="divide-y divide-slate-200 dark:divide-slate-800">
                {recentOwnDocuments.map((doc) => {
                  const ocr = OCR_STATUS_META[doc.ocr_status] || OCR_STATUS_META.pending;
                  const isUnread = !doc.is_read;
                  return (
                    <button
                      key={doc.id}
                      type="button"
                      onClick={() => onSelectDocument(doc.id)}
                      className={`w-full text-left px-5 py-3.5 hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors flex items-center justify-between gap-4 cursor-pointer ${
                        isUnread ? 'bg-teal-50/40 dark:bg-teal-950/20' : ''
                      }`}
                    >
                      <div className="min-w-0 flex-1 space-y-1">
                        <p
                          className={`text-sm leading-snug truncate flex items-center gap-2 ${
                            isUnread
                              ? 'font-semibold text-slate-950 dark:text-white'
                              : 'font-normal text-slate-700 dark:text-slate-300'
                          }`}
                        >
                          {isUnread && (
                            <span
                              className="w-2 h-2 rounded-full bg-teal-600 dark:bg-teal-400 shrink-0"
                              title="Ungelesen"
                            />
                          )}
                          <span className="truncate">{doc.title}</span>
                        </p>
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500 dark:text-slate-400">
                          <span className="font-mono tabular-nums text-[11px]">
                            {doc.archive_serial_number}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>{doc.document_type_name || 'Ohne Typ'}</span>
                          <span aria-hidden="true">·</span>
                          <span className="truncate max-w-[220px]">
                            {doc.correspondent_name || 'Unbekannter Absender'}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className={`font-medium ${ocr.cls}`}>{ocr.label}</span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono tabular-nums text-[11px]">
                            {formatBytes(doc.file_size)}
                          </span>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0 text-right">
                        <div className="hidden sm:block">
                          <p className="text-[11px] text-slate-400 dark:text-slate-500">Importiert</p>
                          <p className="text-xs font-mono tabular-nums text-slate-600 dark:text-slate-300 whitespace-nowrap">
                            {formatDateTimeDe(doc.created_at)}
                          </p>
                        </div>
                        <ChevronRight className="w-4 h-4 text-slate-400" />
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </section>
        )}

        {/* Right Column: Upcoming 3-Day Events + Archive Statistics */}
        <div
          className={`${canReadDocs ? 'xl:col-span-4' : 'xl:col-span-12'} space-y-6`}
        >
          {/* Upcoming Events (Next 3 Days) */}
          {canReadCalendar && (
            <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
              <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Anstehende Termine
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Nächste {DASHBOARD_EVENT_WINDOW_DAYS} Tage (ab heute)
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => onNavigate('calendar')}
                  className="text-xs font-medium text-teal-700 dark:text-teal-400 hover:text-teal-800 dark:hover:text-teal-300 inline-flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Kalender
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>

              {upcomingThreeDaysEvents.length === 0 ? (
                <div className="py-8 px-5 text-center space-y-1.5">
                  <Calendar className="w-5 h-5 text-slate-400 mx-auto" />
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Keine anstehenden Termine in den nächsten {DASHBOARD_EVENT_WINDOW_DAYS} Tagen.
                  </p>
                </div>
              ) : (
                <div className="divide-y divide-slate-200 dark:divide-slate-800">
                  {upcomingThreeDaysEvents.map((ev) => {
                    const relLabel = getRelativeDayLabel(ev.event_date, today);
                    const isToday = ev.event_date === todayIso;
                    return (
                      <div key={ev.id} className="px-5 py-3.5 space-y-1">
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span
                            className={`font-medium ${
                              isToday
                                ? 'text-teal-700 dark:text-teal-400'
                                : 'text-slate-700 dark:text-slate-300'
                            }`}
                          >
                            {relLabel}
                          </span>
                          <span className="font-mono tabular-nums text-[11px] text-slate-500 dark:text-slate-400 whitespace-nowrap">
                            {formatDateDe(ev.event_date)}
                            {ev.event_time ? ` · ${ev.event_time}` : ''}
                          </span>
                        </div>

                        <p className="text-sm font-medium text-slate-900 dark:text-slate-100 leading-snug">
                          {ev.title}
                        </p>

                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                          <span>{ev.category || 'Termin'}</span>
                          {ev.external_source_name && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>{ev.external_source_name}</span>
                            </>
                          )}
                          {ev.document_id && canReadDocs && (
                            <>
                              <span aria-hidden="true">·</span>
                              <button
                                type="button"
                                onClick={() => onSelectDocument(ev.document_id!)}
                                className="inline-flex items-center gap-1 text-teal-700 dark:text-teal-400 hover:underline cursor-pointer"
                              >
                                <FileText className="w-3 h-3" />
                                <span className="truncate max-w-[160px]">
                                  {ev.document_title || `Dokument #${ev.document_id}`}
                                </span>
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          )}

          {/* Archive Statistics */}
          {canReadDocs && (
            <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-5">
              <div>
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Archiv-Statistik
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Verteilung und Status Ihres eigenen Bestands
                </p>
              </div>

              {/* Top Document Types */}
              <div className="space-y-2.5">
                <p className="text-xs font-medium text-slate-700 dark:text-slate-300">
                  Häufigste Dokumenttypen
                </p>
                {stats.topTypes.length === 0 ? (
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Noch keine Dokumenttypen vorhanden.
                  </p>
                ) : (
                  <div className="space-y-2">
                    {stats.topTypes.map((item) => {
                      const pct =
                        stats.totalOwn > 0
                          ? Math.max(4, Math.round((item.count / stats.totalOwn) * 100))
                          : 0;
                      return (
                        <div key={item.name} className="space-y-1">
                          <div className="flex items-center justify-between gap-2 text-xs">
                            <span className="text-slate-700 dark:text-slate-300 truncate">
                              {item.name}
                            </span>
                            <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400 shrink-0">
                              {item.count}
                            </span>
                          </div>
                          <div className="h-1.5 w-full bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden">
                            <div
                              className="h-full bg-teal-700/80 dark:bg-teal-500/80 rounded-full"
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Compact Key-Value Summary */}
              <dl className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-2 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-slate-500 dark:text-slate-400">Kategorisiert</dt>
                  <dd className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
                    {stats.categorized} / {stats.totalOwn}
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-slate-500 dark:text-slate-400">Für KI-Suche indiziert</dt>
                  <dd className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
                    {stats.embedded} / {stats.totalOwn}
                  </dd>
                </div>
                {sharedDocumentsCount > 0 && (
                  <div className="flex items-center justify-between gap-2">
                    <dt className="text-slate-500 dark:text-slate-400">
                      Mit Ihnen geteilt / Archiv
                    </dt>
                    <dd className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
                      {sharedDocumentsCount}
                    </dd>
                  </div>
                )}
                {canReadTrash && (
                  <div className="flex items-center justify-between gap-2">
                    <dt className="text-slate-500 dark:text-slate-400">Im Papierkorb</dt>
                    <dd className="font-mono tabular-nums">
                      {trashCount > 0 ? (
                        <button
                          type="button"
                          onClick={() => onNavigate('trash')}
                          className="text-teal-700 dark:text-teal-400 hover:underline cursor-pointer"
                        >
                          {trashCount}
                        </button>
                      ) : (
                        <span className="text-slate-500 dark:text-slate-400">0</span>
                      )}
                    </dd>
                  </div>
                )}
                {canReadJobs && (
                  <div className="flex items-center justify-between gap-2">
                    <dt className="text-slate-500 dark:text-slate-400">Offene Hintergrund-Jobs</dt>
                    <dd className="font-mono tabular-nums">
                      {stats.activeJobs > 0 ? (
                        <button
                          type="button"
                          onClick={() => onNavigate('jobs')}
                          className="text-amber-700 dark:text-amber-400 hover:underline cursor-pointer"
                        >
                          {stats.activeJobs}
                        </button>
                      ) : (
                        <span className="text-slate-500 dark:text-slate-400">0</span>
                      )}
                    </dd>
                  </div>
                )}
              </dl>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
