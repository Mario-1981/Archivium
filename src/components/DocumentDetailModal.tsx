import React, { useEffect, useState } from 'react';
import {
  Calendar,
  Check,
  Cpu,
  Download,
  FileSearch,
  Lock,
  Plus,
  RefreshCw,
  Save,
  Trash2,
  X,
} from 'lucide-react';
import {
  apiRequest,
  downloadAuthenticatedFile,
  formatBytes,
  formatDateDe,
  formatDateTimeDe,
} from '../lib/api';
import type {
  AsyncJobRecord,
  CalendarEventRecord,
  DirectoryUser,
  DocumentPermission,
  DocumentRecord,
  TagItem,
  TaxonomyItem,
  UserGroup,
} from '../types';

interface DocumentDetailModalProps {
  documentId: number;
  users: DirectoryUser[];
  groups: UserGroup[];
  correspondents: TaxonomyItem[];
  documentTypes: TaxonomyItem[];
  tags: TagItem[];
  canWrite: boolean;
  canDelete: boolean;
  canAssign: boolean;
  aiEnabled: boolean;
  onClose: () => void;
  onUpdated: () => void;
}

const JOB_LABELS: Record<string, string> = {
  ocr_extract: 'OCR-Texterkennung',
  ai_ocr_verify: 'KI-OCR-Prüfung',
  ai_categorize: 'KI-Kategorisierung',
  ai_embed: 'Vektor-Embedding',
  ai_calendar_extract: 'KI-Terminerkennung',
};

const OCR_STATUS_LABELS: Record<string, { label: string; cls: string }> = {
  pending: { label: 'Ausstehend', cls: 'text-slate-600 dark:text-slate-400' },
  extracted: { label: 'OCR erfasst', cls: 'text-amber-700 dark:text-amber-400' },
  ai_verified: { label: 'KI-geprüft', cls: 'text-emerald-700 dark:text-emerald-400' },
  needs_review: { label: 'Prüfung erforderlich', cls: 'text-red-700 dark:text-red-400' },
};

export function DocumentDetailModal({
  documentId,
  users,
  groups,
  correspondents,
  documentTypes,
  tags,
  canWrite,
  canDelete,
  canAssign,
  aiEnabled,
  onClose,
  onUpdated,
}: DocumentDetailModalProps) {
  const [tab, setTab] = useState<'meta' | 'ocr' | 'acl' | 'history'>('meta');
  const [doc, setDoc] = useState<DocumentRecord | null>(null);
  const [jobs, setJobs] = useState<AsyncJobRecord[]>([]);
  const [events, setEvents] = useState<CalendarEventRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Editable fields
  const [title, setTitle] = useState('');
  const [correspondentId, setCorrespondentId] = useState<string>('');
  const [documentTypeId, setDocumentTypeId] = useState<string>('');
  const [documentDate, setDocumentDate] = useState('');
  const [aiSummary, setAiSummary] = useState('');
  const [selectedTagIds, setSelectedTagIds] = useState<number[]>([]);
  const [verifiedText, setVerifiedText] = useState('');

  // ACL editor
  const [ownerId, setOwnerId] = useState<string>('');
  const [aclList, setAclList] = useState<DocumentPermission[]>([]);
  const [newPrincipalType, setNewPrincipalType] = useState<'user' | 'group'>('group');
  const [newPrincipalId, setNewPrincipalId] = useState<string>('');
  const [newCanRead, setNewCanRead] = useState<boolean>(true);
  const [newCanWrite, setNewCanWrite] = useState<boolean>(false);
  const [newCanDelete, setNewCanDelete] = useState<boolean>(false);

  async function loadDetail() {
    setLoading(true);
    setError(null);
    try {
      const data = await apiRequest<{
        document: DocumentRecord;
        jobs: AsyncJobRecord[];
        events: CalendarEventRecord[];
      }>(`/api/v1/documents/${documentId}`);
      setDoc(data.document);
      setJobs(data.jobs);
      setEvents(data.events);
      setTitle(data.document.title);
      setCorrespondentId(data.document.correspondent_id ? String(data.document.correspondent_id) : '');
      setDocumentTypeId(data.document.document_type_id ? String(data.document.document_type_id) : '');
      setDocumentDate(data.document.document_date || '');
      setAiSummary(data.document.ai_summary || '');
      setSelectedTagIds(data.document.tags.map((t) => t.id));
      setVerifiedText(data.document.ocr_verified_text || data.document.ocr_raw_text || '');
      setOwnerId(data.document.owner_id ? String(data.document.owner_id) : '');
      setAclList(data.document.permissions || []);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Dokument konnte nicht geladen werden.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadDetail();
  }, [documentId]);

  // Auto-refresh while document has active queued/running jobs
  useEffect(() => {
    const hasActive = jobs.some((j) => j.status === 'queued' || j.status === 'running');
    if (!hasActive) return;
    const timer = setInterval(() => {
      void loadDetail();
    }, 2500);
    return () => clearInterval(timer);
  }, [jobs]);

  async function handleSaveMeta() {
    if (!doc) return;
    setSaving(true);
    setError(null);
    setFeedback(null);
    try {
      await apiRequest(`/api/v1/documents/${doc.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          title: title.trim(),
          correspondentId: correspondentId ? Number(correspondentId) : null,
          documentTypeId: documentTypeId ? Number(documentTypeId) : null,
          documentDate: documentDate || null,
          aiSummary,
          tagIds: selectedTagIds,
        }),
      });
      setFeedback('Metadaten gespeichert.');
      await loadDetail();
      onUpdated();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Speichern fehlgeschlagen.');
    } finally {
      setSaving(false);
    }
  }

  async function handleSaveOcr() {
    if (!doc) return;
    setSaving(true);
    setError(null);
    setFeedback(null);
    try {
      await apiRequest(`/api/v1/documents/${doc.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          ocrVerifiedText: verifiedText,
          ocrStatus: 'ai_verified',
        }),
      });
      setFeedback('Geprüfter OCR-Text übernommen.');
      await loadDetail();
      onUpdated();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'OCR-Text konnte nicht gespeichert werden.');
    } finally {
      setSaving(false);
    }
  }

  async function handleSaveAcl() {
    if (!doc) return;
    setSaving(true);
    setError(null);
    setFeedback(null);
    try {
      const payload: Record<string, unknown> = {
        permissions: aclList.map((p) => ({
          principalType: p.principal_type,
          principalId: p.principal_id,
          canRead: p.can_read,
          canWrite: p.can_write,
          canDelete: p.can_delete,
        })),
      };
      if (doc.access?.canChangeOwner ?? canAssign) {
        payload.ownerId = ownerId ? Number(ownerId) : null;
      }
      await apiRequest(`/api/v1/documents/${doc.id}/permissions`, {
        method: 'PUT',
        body: JSON.stringify(payload),
      });
      setFeedback('Zuordnung und Freigaben aktualisiert.');
      await loadDetail();
      onUpdated();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Zugriffsrechte konnten nicht gespeichert werden.');
    } finally {
      setSaving(false);
    }
  }

  async function handleTriggerJobs(jobList: string[]) {
    if (!doc) return;
    setError(null);
    setFeedback(null);
    try {
      await apiRequest(`/api/v1/documents/${doc.id}/process`, {
        method: 'POST',
        body: JSON.stringify({ jobs: jobList }),
      });
      setFeedback('Asynchrone Verarbeitung gestartet — Fortschritt wird automatisch aktualisiert.');
      await loadDetail();
      onUpdated();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Job konnte nicht gestartet werden.');
    }
  }

  async function handleDelete() {
    if (!doc) return;
    setSaving(true);
    try {
      await apiRequest(`/api/v1/documents/${doc.id}`, { method: 'DELETE' });
      onUpdated();
      onClose();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Dokument konnte nicht gelöscht werden.');
      setSaving(false);
    }
  }

  function addAclRule() {
    setError(null);
    const pid = Number(newPrincipalId);
    if (!pid) {
      setError('Bitte wählen Sie zuerst eine Gruppe oder einen Benutzer aus.');
      return;
    }
    if (!newCanRead && !newCanWrite && !newCanDelete) {
      setError('Bitte wählen Sie mindestens ein Recht (Lesen, Bearbeiten oder Löschen).');
      return;
    }
    const filtered = aclList.filter(
      (p) => !(p.principal_type === newPrincipalType && p.principal_id === pid)
    );
    setAclList([
      ...filtered,
      {
        principal_type: newPrincipalType,
        principal_id: pid,
        can_read: newCanRead,
        can_write: newCanWrite,
        can_delete: newCanDelete,
      },
    ]);
    setNewPrincipalId('');
    setNewCanRead(true);
    setNewCanWrite(false);
    setNewCanDelete(false);
  }

  function toggleAclRuleFlag(idx: number, field: 'can_read' | 'can_write' | 'can_delete') {
    setAclList((prev) =>
      prev.map((rule, i) => {
        if (i !== idx) return rule;
        const next = { ...rule, [field]: !rule[field] };
        if (!next.can_read && !next.can_write && !next.can_delete) {
          setError(
            'Eine Freigabe muss mindestens ein Recht behalten — nutzen Sie „Entfernen“, um sie ganz zu widerrufen.'
          );
          return rule;
        }
        setError(null);
        return next;
      })
    );
  }

  function toggleTag(id: number) {
    setSelectedTagIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  }

  const ocrMeta = doc ? OCR_STATUS_LABELS[doc.ocr_status] || OCR_STATUS_LABELS.pending : null;
  const effectiveCanDownload = doc ? (doc.access?.canDownload ?? true) : true;
  const effectiveCanWrite = doc ? (doc.access?.canWrite ?? canWrite) : canWrite;
  const effectiveCanDelete = doc ? (doc.access?.canDelete ?? canDelete) : canDelete;
  const effectiveCanShare = doc ? (doc.access?.canShare ?? canAssign) : canAssign;
  const effectiveCanChangeOwner = doc ? (doc.access?.canChangeOwner ?? canAssign) : canAssign;

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/50 flex justify-end"
      role="dialog"
      aria-modal="true"
      aria-label="Dokumentdetails"
    >
      <div className="bg-white dark:bg-slate-900 border-l border-slate-200 dark:border-slate-800 w-full max-w-4xl h-full flex flex-col">
        {/* Header */}
        <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4 shrink-0">
          <div className="min-w-0">
            {doc ? (
              <>
                <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                  <span className="font-mono tabular-nums font-medium text-slate-700 dark:text-slate-300">
                    {doc.archive_serial_number}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>{formatBytes(doc.file_size)}</span>
                  <span aria-hidden="true">·</span>
                  <span className={ocrMeta?.cls}>{ocrMeta?.label}</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums">{doc.ocr_confidence} % OCR</span>
                </div>
                <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100 truncate mt-0.5">
                  {doc.title}
                </h2>
              </>
            ) : (
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Dokument wird geladen…
              </h2>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {doc && effectiveCanDownload && (
              <button
                type="button"
                onClick={() =>
                  void downloadAuthenticatedFile(
                    `/api/v1/documents/${doc.id}/file`,
                    doc.original_filename
                  )
                }
                className="px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 border border-slate-300 dark:border-slate-700 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                Datei
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="p-2 text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 rounded-lg cursor-pointer"
              aria-label="Schließen"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Sub-navigation tabs */}
        <div className="px-6 py-2.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4 shrink-0 overflow-x-auto">
          <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg">
            {(
              [
                ['meta', 'Metadaten & KI'],
                ['ocr', 'OCR-Prüfung'],
                ['acl', 'Zugriffsrechte'],
                ['history', `Termine & Jobs (${events.length + jobs.length})`],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setTab(key)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                  tab === key
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {doc && (
            <button
              type="button"
              onClick={() => void loadDetail()}
              className="text-xs text-slate-500 hover:text-slate-900 dark:hover:text-slate-200 flex items-center gap-1 whitespace-nowrap cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Aktualisieren
            </button>
          )}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          {error && (
            <div className="p-3 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-sm text-red-700 dark:text-red-300">
              {error}
            </div>
          )}
          {feedback && (
            <div className="p-3 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 text-sm text-emerald-800 dark:text-emerald-300 flex items-center gap-2">
              <Check className="w-4 h-4 shrink-0" />
              {feedback}
            </div>
          )}

          {loading || !doc ? (
            <div className="space-y-4">
              <div className="h-10 bg-slate-100 dark:bg-slate-800 rounded-lg animate-pulse" />
              <div className="h-32 bg-slate-100 dark:bg-slate-800 rounded-lg animate-pulse" />
            </div>
          ) : tab === 'meta' ? (
            <div className="space-y-6">
              {/* Async AI & OCR Action Bar */}
              {effectiveCanWrite && (
                <div className="pb-5 border-b border-slate-200 dark:border-slate-800 space-y-2.5">
                  <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                    Asynchrone Verarbeitungsschritte anstoßen
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleTriggerJobs(['ocr_extract'])}
                      className="px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-lg transition-colors flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                    >
                      <FileSearch className="w-3.5 h-3.5" />
                      OCR neu ausführen
                    </button>
                    <button
                      type="button"
                      disabled={!aiEnabled}
                      onClick={() => void handleTriggerJobs(['ai_ocr_verify'])}
                      className="px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 rounded-lg transition-colors flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                    >
                      <Cpu className="w-3.5 h-3.5" />
                      KI-OCR prüfen
                    </button>
                    <button
                      type="button"
                      disabled={!aiEnabled}
                      onClick={() => void handleTriggerJobs(['ai_categorize', 'ai_embed'])}
                      className="px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
                    >
                      KI kategorisieren &amp; indizieren
                    </button>
                    <button
                      type="button"
                      disabled={!aiEnabled}
                      onClick={() => void handleTriggerJobs(['ai_calendar_extract'])}
                      className="px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 rounded-lg transition-colors flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                    >
                      <Calendar className="w-3.5 h-3.5" />
                      Termine erkennen
                    </button>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="sm:col-span-2 space-y-1.5">
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Dokumenttitel
                  </label>
                  <input
                    type="text"
                    disabled={!effectiveCanWrite}
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    className="w-full px-3.5 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Korrespondent / Absender
                  </label>
                  <select
                    disabled={!effectiveCanWrite}
                    value={correspondentId}
                    onChange={(e) => setCorrespondentId(e.target.value)}
                    className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                  >
                    <option value="">Nicht zugeordnet</option>
                    {correspondents.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Dokumenttyp
                  </label>
                  <select
                    disabled={!effectiveCanWrite}
                    value={documentTypeId}
                    onChange={(e) => setDocumentTypeId(e.target.value)}
                    className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                  >
                    <option value="">Nicht zugeordnet</option>
                    {documentTypes.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Dokumentdatum
                  </label>
                  <input
                    type="date"
                    disabled={!effectiveCanWrite}
                    value={documentDate}
                    onChange={(e) => setDocumentDate(e.target.value)}
                    className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Dateiname &amp; Prüfsumme
                  </label>
                  <div className="px-3 py-2 text-xs font-mono text-slate-600 dark:text-slate-400 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg truncate">
                    {doc.original_filename} · {doc.checksum || '—'}
                  </div>
                </div>

                <div className="sm:col-span-2 space-y-1.5">
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Schlagwörter
                  </label>
                  <div className="flex flex-wrap gap-2">
                    {tags.map((t) => {
                      const active = selectedTagIds.includes(t.id);
                      return (
                        <button
                          key={t.id}
                          type="button"
                          disabled={!effectiveCanWrite}
                          onClick={() => toggleTag(t.id)}
                          className={`px-3 py-1 text-xs font-medium rounded-md border transition-colors cursor-pointer ${
                            active
                              ? 'bg-teal-700 text-white border-teal-700'
                              : 'bg-white dark:bg-slate-950 text-slate-700 dark:text-slate-300 border-slate-300 dark:border-slate-700 hover:border-slate-400'
                          }`}
                        >
                          {t.name}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="sm:col-span-2 space-y-1.5">
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    KI-Zusammenfassung
                  </label>
                  <textarea
                    rows={3}
                    disabled={!effectiveCanWrite}
                    value={aiSummary}
                    onChange={(e) => setAiSummary(e.target.value)}
                    className="w-full px-3.5 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                  />
                </div>
              </div>

              <div className="flex items-center justify-between pt-4 border-t border-slate-200 dark:border-slate-800">
                {effectiveCanDelete ? (
                  <button
                    type="button"
                    onClick={() => void handleDelete()}
                    disabled={saving}
                    className="px-3.5 py-2 text-xs font-medium text-red-700 dark:text-red-400 border border-red-200 dark:border-red-900 hover:bg-red-50 dark:hover:bg-red-950/40 rounded-lg transition-colors flex items-center gap-1.5 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Dokument löschen
                  </button>
                ) : (
                  <span />
                )}

                {effectiveCanWrite && (
                  <button
                    type="button"
                    onClick={() => void handleSaveMeta()}
                    disabled={saving}
                    className="px-4 py-2 text-sm font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-60 rounded-lg transition-colors flex items-center gap-2 cursor-pointer"
                  >
                    <Save className="w-4 h-4" />
                    {saving ? 'Speichert…' : 'Änderungen speichern'}
                  </button>
                )}
              </div>
            </div>
          ) : tab === 'ocr' ? (
            <div className="space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-200 dark:border-slate-800">
                <div className="text-xs text-slate-600 dark:text-slate-400 space-y-1">
                  <p className="font-medium text-slate-900 dark:text-slate-100">
                    Prüfprotokoll: {doc.ocr_verification_notes || 'Noch keine KI-Prüfung durchgeführt.'}
                  </p>
                  <p className="font-mono tabular-nums">
                    Status: {ocrMeta?.label} · Konfidenz: {doc.ocr_confidence} %
                  </p>
                </div>
                {effectiveCanWrite && aiEnabled && (
                  <button
                    type="button"
                    onClick={() => void handleTriggerJobs(['ai_ocr_verify'])}
                    className="px-3.5 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
                  >
                    KI-OCR-Prüfung jetzt starten
                  </button>
                )}
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
                <div className="space-y-2">
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
                    OCR-Rohtext (Tesseract / PDF-Layer)
                  </label>
                  <textarea
                    readOnly
                    rows={16}
                    value={doc.ocr_raw_text || 'Kein Rohtext vorhanden.'}
                    className="w-full p-3.5 text-xs font-mono leading-relaxed bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg text-slate-700 dark:text-slate-300"
                  />
                </div>

                <div className="space-y-2">
                  <label className="block text-xs font-medium text-slate-900 dark:text-slate-100">
                    KI-geprüfter &amp; bereinigter Archivtext
                  </label>
                  <textarea
                    rows={16}
                    disabled={!effectiveCanWrite}
                    value={verifiedText}
                    onChange={(e) => setVerifiedText(e.target.value)}
                    className="w-full p-3.5 text-xs font-mono leading-relaxed bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                  />
                </div>
              </div>

              {effectiveCanWrite && (
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={() => void handleSaveOcr()}
                    disabled={saving}
                    className="px-4 py-2 text-sm font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-60 rounded-lg transition-colors flex items-center gap-2 cursor-pointer"
                  >
                    <Check className="w-4 h-4" />
                    Geprüften OCR-Text bestätigen &amp; speichern
                  </button>
                </div>
              )}
            </div>
          ) : tab === 'acl' ? (
            <div className="space-y-6">
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Dokument-Eigentümer
                </label>
                <select
                  disabled={!effectiveCanChangeOwner}
                  value={ownerId}
                  onChange={(e) => setOwnerId(e.target.value)}
                  className="w-full max-w-md px-3 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 disabled:opacity-65"
                >
                  <option value="">Kein Eigentümer zugewiesen</option>
                  {users.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.display_name} (@{u.username})
                    </option>
                  ))}
                </select>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Standardmäßig sehen Benutzer nur ihre eigenen Dokumente. Konten oder Gruppen mit
                  dem Recht „Alle Dokumente im Archiv sehen“ (z.B. Administratoren, Buchhaltung)
                  können alle Dokumente einsehen.
                </p>
              </div>

              <div className="space-y-4 pt-4 border-t border-slate-200 dark:border-slate-800">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Lock className="w-4 h-4 text-slate-500" />
                    <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      Dokument-Freigaben (Benutzer &amp; Gruppen)
                    </h3>
                  </div>
                  {!effectiveCanShare && (
                    <span className="text-xs text-slate-500">
                      Nur mit Freigaberecht änderbar
                    </span>
                  )}
                </div>

                {effectiveCanShare ? (
                  <div className="p-4 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-3">
                    <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
                      <div className="sm:col-span-3">
                        <label className="block text-xs text-slate-500 mb-1">Freigeben für</label>
                        <select
                          value={newPrincipalType}
                          onChange={(e) => {
                            setNewPrincipalType(e.target.value as 'user' | 'group');
                            setNewPrincipalId('');
                          }}
                          className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg"
                        >
                          <option value="group">Gruppe</option>
                          <option value="user">Benutzer</option>
                        </select>
                      </div>
                      <div className="sm:col-span-6">
                        <label className="block text-xs text-slate-500 mb-1">
                          {newPrincipalType === 'group' ? 'Gruppe auswählen' : 'Benutzer auswählen'}
                        </label>
                        <select
                          value={newPrincipalId}
                          onChange={(e) => setNewPrincipalId(e.target.value)}
                          className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg"
                        >
                          <option value="">Bitte auswählen…</option>
                          {newPrincipalType === 'group'
                            ? groups.map((g) => (
                                <option key={g.id} value={g.id}>
                                  {g.name}
                                </option>
                              ))
                            : users.map((u) => (
                                <option key={u.id} value={u.id}>
                                  {u.display_name} (@{u.username})
                                </option>
                              ))}
                        </select>
                      </div>
                      <div className="sm:col-span-3">
                        <button
                          type="button"
                          onClick={addAclRule}
                          className="w-full py-2 px-3 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg transition-colors flex items-center justify-center gap-1 cursor-pointer"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          Freigabe hinzufügen
                        </button>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-5 pt-1 text-xs">
                      <span className="text-slate-500 dark:text-slate-400 font-medium">
                        Rechte (frei kombinierbar):
                      </span>
                      <label className="flex items-center gap-2 text-slate-700 dark:text-slate-200 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={newCanRead}
                          onChange={(e) => setNewCanRead(e.target.checked)}
                          className="rounded border-slate-300 text-teal-700"
                        />
                        Lesen
                      </label>
                      <label className="flex items-center gap-2 text-slate-700 dark:text-slate-200 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={newCanWrite}
                          onChange={(e) => setNewCanWrite(e.target.checked)}
                          className="rounded border-slate-300 text-teal-700"
                        />
                        Bearbeiten
                      </label>
                      <label className="flex items-center gap-2 text-slate-700 dark:text-slate-200 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={newCanDelete}
                          onChange={(e) => setNewCanDelete(e.target.checked)}
                          className="rounded border-slate-300 text-teal-700"
                        />
                        Löschen
                      </label>
                    </div>
                  </div>
                ) : (
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Um eigene Dokumente für Benutzer oder Gruppen freizugeben, muss Ihnen ein
                    Administrator die Berechtigung „Eigene Dokumente freigeben“ zuweisen.
                  </p>
                )}

                <div className="border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
                  <table className="w-full text-sm text-left">
                    <thead className="bg-slate-50 dark:bg-slate-950 text-xs text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                      <tr>
                        <th className="py-2.5 px-4 font-medium">Berechtigter</th>
                        <th className="py-2.5 px-3 font-medium">Typ</th>
                        <th className="py-2.5 px-3 text-center font-medium">Lesen</th>
                        <th className="py-2.5 px-3 text-center font-medium">Bearbeiten</th>
                        <th className="py-2.5 px-3 text-center font-medium">Löschen</th>
                        <th className="py-2.5 px-4 text-right font-medium">Aktion</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                      {aclList.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="py-6 text-center text-xs text-slate-500">
                            Keine expliziten Freigaben — Zugriff nur für Eigentümer sowie Konten
                            und Gruppen mit allgemeiner Archiv-Einsicht.
                          </td>
                        </tr>
                      ) : (
                        aclList.map((rule, idx) => {
                          const targetUser =
                            rule.principal_type === 'user'
                              ? users.find((u) => u.id === rule.principal_id)
                              : null;
                          const label =
                            rule.principal_type === 'group'
                              ? groups.find((g) => g.id === rule.principal_id)?.name ||
                                `Gruppe #${rule.principal_id}`
                              : targetUser
                                ? `${targetUser.display_name} (@${targetUser.username})`
                                : `Benutzer #${rule.principal_id}`;
                          return (
                            <tr key={`${rule.principal_type}-${rule.principal_id}-${idx}`}>
                              <td className="py-2.5 px-4 font-medium text-slate-900 dark:text-slate-100">
                                {label}
                              </td>
                              <td className="py-2.5 px-3 text-xs text-slate-500">
                                {rule.principal_type === 'group' ? 'Gruppe' : 'Benutzer'}
                              </td>
                              <td className="py-2.5 px-3 text-center">
                                <input
                                  type="checkbox"
                                  aria-label={`Lesen für ${label}`}
                                  disabled={!effectiveCanShare}
                                  checked={rule.can_read}
                                  onChange={() => toggleAclRuleFlag(idx, 'can_read')}
                                  className="rounded border-slate-300 text-teal-700 cursor-pointer disabled:cursor-default"
                                />
                              </td>
                              <td className="py-2.5 px-3 text-center">
                                <input
                                  type="checkbox"
                                  aria-label={`Bearbeiten für ${label}`}
                                  disabled={!effectiveCanShare}
                                  checked={rule.can_write}
                                  onChange={() => toggleAclRuleFlag(idx, 'can_write')}
                                  className="rounded border-slate-300 text-teal-700 cursor-pointer disabled:cursor-default"
                                />
                              </td>
                              <td className="py-2.5 px-3 text-center">
                                <input
                                  type="checkbox"
                                  aria-label={`Löschen für ${label}`}
                                  disabled={!effectiveCanShare}
                                  checked={rule.can_delete}
                                  onChange={() => toggleAclRuleFlag(idx, 'can_delete')}
                                  className="rounded border-slate-300 text-teal-700 cursor-pointer disabled:cursor-default"
                                />
                              </td>
                              <td className="py-2.5 px-4 text-right">
                                {effectiveCanShare && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setAclList((prev) => prev.filter((_, i) => i !== idx))
                                    }
                                    className="text-xs text-red-600 dark:text-red-400 hover:underline cursor-pointer"
                                  >
                                    Entfernen
                                  </button>
                                )}
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>

                {effectiveCanShare && (
                  <div className="flex justify-end">
                    <button
                      type="button"
                      onClick={() => void handleSaveAcl()}
                      disabled={saving}
                      className="px-4 py-2 text-sm font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-60 rounded-lg transition-colors cursor-pointer"
                    >
                      {saving ? 'Speichert…' : 'Freigaben speichern'}
                    </button>
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="space-y-6">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 mb-3">
                  Verknüpfte Kalendertermine ({events.length})
                </h3>
                {events.length === 0 ? (
                  <p className="text-xs text-slate-500">
                    Bisher wurden keine Termine aus diesem Dokument extrahiert.
                  </p>
                ) : (
                  <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-lg">
                    {events.map((ev) => (
                      <div key={ev.id} className="p-3.5 flex items-center justify-between gap-4">
                        <div>
                          <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                            {ev.title}
                          </p>
                          <p className="text-xs text-slate-500 mt-0.5">
                            {ev.category} · {ev.ai_extracted ? 'KI-extrahiert' : 'Manuell'} ·{' '}
                            {ev.status === 'confirmed'
                              ? 'Bestätigt'
                              : ev.status === 'pending_review'
                                ? 'Prüfung offen'
                                : 'Verworfen'}
                          </p>
                        </div>
                        <span className="font-mono text-xs tabular-nums text-slate-700 dark:text-slate-300 shrink-0">
                          {formatDateDe(ev.event_date)} {ev.event_time || ''}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 mb-3">
                  Asynchrones Verarbeitungsprotokoll ({jobs.length})
                </h3>
                <div className="border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-50 dark:bg-slate-950 text-slate-500 border-b border-slate-200 dark:border-slate-800">
                      <tr>
                        <th className="py-2.5 px-3 font-medium">Aufgabe</th>
                        <th className="py-2.5 px-3 font-medium">Status</th>
                        <th className="py-2.5 px-3 font-medium">Ergebnis</th>
                        <th className="py-2.5 px-3 text-right font-medium">Dauer</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                      {jobs.map((j) => (
                        <tr key={j.id}>
                          <td className="py-2.5 px-3 font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap">
                            {JOB_LABELS[j.job_type] || j.job_type}
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            <span
                              className={
                                j.status === 'completed'
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : j.status === 'failed'
                                    ? 'text-red-700 dark:text-red-400'
                                    : 'text-amber-700 dark:text-amber-400'
                              }
                            >
                              {j.status === 'completed'
                                ? 'Abgeschlossen'
                                : j.status === 'failed'
                                  ? 'Fehlgeschlagen'
                                  : j.status === 'running'
                                    ? 'Läuft'
                                    : 'Wartend'}
                            </span>
                          </td>
                          <td className="py-2.5 px-3 text-slate-600 dark:text-slate-400">
                            {j.error_message || j.result_summary || formatDateTimeDe(j.created_at)}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-600 dark:text-slate-400 whitespace-nowrap">
                            {j.duration_ms ? `${j.duration_ms} ms` : '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
