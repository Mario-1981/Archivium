import React, { useEffect, useMemo } from 'react';
import { RefreshCw, RotateCcw } from 'lucide-react';
import { apiRequest, formatDateTimeDe } from '../lib/api';
import type { AsyncJobRecord } from '../types';

interface JobsViewProps {
  jobs: AsyncJobRecord[];
  onRefresh: () => void;
  onSelectDocument: (id: number) => void;
}

const JOB_NAMES: Record<string, string> = {
  ocr_extract: 'OCR-Texterkennung',
  ai_ocr_verify: 'KI-OCR-Prüfung',
  ai_categorize: 'KI-Kategorisierung',
  ai_embed: 'Vektor-Embedding',
  ai_calendar_extract: 'KI-Terminerkennung',
};

export function JobsView({ jobs, onRefresh, onSelectDocument }: JobsViewProps) {
  const counts = useMemo(() => {
    return {
      queued: jobs.filter((j) => j.status === 'queued').length,
      running: jobs.filter((j) => j.status === 'running').length,
      completed: jobs.filter((j) => j.status === 'completed').length,
      failed: jobs.filter((j) => j.status === 'failed').length,
    };
  }, [jobs]);

  const hasActive = counts.queued > 0 || counts.running > 0;

  useEffect(() => {
    if (!hasActive) return;
    const interval = setInterval(() => {
      onRefresh();
    }, 2000);
    return () => clearInterval(interval);
  }, [hasActive, onRefresh]);

  async function retryJob(id: number) {
    await apiRequest(`/api/v1/jobs/${id}/retry`, { method: 'POST' });
    onRefresh();
  }

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 lg:grid-cols-4 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl divide-y lg:divide-y-0 lg:divide-x divide-slate-200 dark:divide-slate-800">
        <div className="p-4">
          <p className="text-xs text-slate-500 dark:text-slate-400">In Warteschlange</p>
          <p className="text-2xl font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100 mt-1">
            {counts.queued}
          </p>
        </div>
        <div className="p-4">
          <p className="text-xs text-slate-500 dark:text-slate-400">Aktiv in Bearbeitung</p>
          <p className="text-2xl font-semibold font-mono tabular-nums text-amber-700 dark:text-amber-400 mt-1">
            {counts.running}
          </p>
        </div>
        <div className="p-4">
          <p className="text-xs text-slate-500 dark:text-slate-400">Erfolgreich abgeschlossen</p>
          <p className="text-2xl font-semibold font-mono tabular-nums text-emerald-700 dark:text-emerald-400 mt-1">
            {counts.completed}
          </p>
        </div>
        <div className="p-4">
          <p className="text-xs text-slate-500 dark:text-slate-400">Fehlgeschlagen</p>
          <p className="text-2xl font-semibold font-mono tabular-nums text-red-700 dark:text-red-400 mt-1">
            {counts.failed}
          </p>
        </div>
      </div>

      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Asynchrone Aufgabenwarteschlange (OCR &amp; KI-Worker)
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {hasActive
                ? 'Worker verarbeitet aktive Aufgaben — Ansicht aktualisiert automatisch.'
                : 'Alle eingereihten Hintergrundaufgaben sind abgearbeitet.'}
            </p>
          </div>
          <button
            type="button"
            onClick={onRefresh}
            className="px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-lg flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Aktualisieren
          </button>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-sm">
            <thead className="bg-slate-50 dark:bg-slate-950/60 border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
              <tr>
                <th className="py-3 px-4 font-medium">ID</th>
                <th className="py-3 px-4 font-medium">Aufgabe</th>
                <th className="py-3 px-4 font-medium">Dokument</th>
                <th className="py-3 px-4 font-medium">Status</th>
                <th className="py-3 px-4 font-medium">Ausgabe / Fehler</th>
                <th className="py-3 px-4 font-medium text-right">Dauer</th>
                <th className="py-3 px-4 font-medium text-right">Aktion</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800 text-xs">
              {jobs.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-10 text-center text-slate-500">
                    Noch keine asynchronen Verarbeitungsaufgaben vorhanden.
                  </td>
                </tr>
              ) : (
                jobs.map((job) => (
                  <tr key={job.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                    <td className="py-3 px-4 font-mono tabular-nums text-slate-500">#{job.id}</td>
                    <td className="py-3 px-4 font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap">
                      {JOB_NAMES[job.job_type] || job.job_type}
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap">
                      {job.document_id ? (
                        <button
                          type="button"
                          onClick={() => onSelectDocument(job.document_id!)}
                          className="text-teal-700 dark:text-teal-400 hover:underline font-mono cursor-pointer"
                        >
                          {job.document_asn || `#${job.document_id}`}
                        </button>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap font-medium">
                      <span
                        className={
                          job.status === 'completed'
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : job.status === 'failed'
                              ? 'text-red-700 dark:text-red-400'
                              : job.status === 'running'
                                ? 'text-amber-700 dark:text-amber-400'
                                : 'text-slate-500'
                        }
                      >
                        {job.status === 'completed'
                          ? 'Abgeschlossen'
                          : job.status === 'failed'
                            ? 'Fehlgeschlagen'
                            : job.status === 'running'
                              ? 'Wird verarbeitet'
                              : 'Wartend'}
                      </span>
                    </td>
                    <td className="py-3 px-4 text-slate-600 dark:text-slate-400 max-w-md truncate">
                      {job.error_message || job.result_summary || formatDateTimeDe(job.created_at)}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-600 dark:text-slate-400 whitespace-nowrap">
                      {job.duration_ms ? `${job.duration_ms} ms` : '—'}
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap">
                      {job.status === 'failed' && (
                        <button
                          type="button"
                          onClick={() => void retryJob(job.id)}
                          className="inline-flex items-center gap-1 text-teal-700 dark:text-teal-400 hover:underline cursor-pointer"
                        >
                          <RotateCcw className="w-3 h-3" />
                          Wiederholen
                        </button>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
