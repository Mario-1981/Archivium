import React, { useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Eye,
  EyeOff,
  FileText,
  FileUp,
  Loader2,
  Lock,
  Plus,
  ScanLine,
  Trash2,
  X,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import { COLOR_SWATCHES } from './TaxonomyManagerModal';
import { DocumentScannerModal } from './DocumentScannerModal';
import type { DirectoryUser, TagItem, TaxonomyItem } from '../types';

interface UploadModalProps {
  users: DirectoryUser[];
  correspondents: TaxonomyItem[];
  documentTypes: TaxonomyItem[];
  tags: TagItem[];
  currentUserId: number;
  canAssign: boolean;
  aiEnabled: boolean;
  maxUploadMb?: number;
  initialFile?: File | null;
  initialTitle?: string | null;
  initialPageCount?: number | null;
  initialScanBlobs?: Blob[] | null;
  onClose: () => void;
  onUploaded: () => void;
  onTaxonomyChanged: () => void;
}

interface QueuedFileItem {
  id: string;
  file: File;
  isScan?: boolean;
  status: 'pending' | 'uploading' | 'done' | 'error';
  errorMessage?: string;
}

const DEFAULT_MAX_UPLOAD_MB = 25;

function formatFileSize(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }
  return `${Math.max(0.1, bytes / 1024).toFixed(1)} KB`;
}

function makeFileItem(file: File, isScan = false): QueuedFileItem {
  return {
    id: `${file.name}-${file.size}-${file.lastModified}-${Math.random().toString(36).slice(2, 7)}`,
    file,
    isScan,
    status: 'pending',
  };
}

export function UploadModal({
  users,
  correspondents,
  documentTypes,
  tags,
  currentUserId,
  canAssign,
  aiEnabled,
  maxUploadMb = DEFAULT_MAX_UPLOAD_MB,
  initialFile = null,
  initialTitle = null,
  initialPageCount = null,
  initialScanBlobs = null,
  onClose,
  onUploaded,
  onTaxonomyChanged,
}: UploadModalProps) {
  const [mode, setMode] = useState<'file' | 'text'>('file');
  const [queuedFiles, setQueuedFiles] = useState<QueuedFileItem[]>(() =>
    initialFile ? [makeFileItem(initialFile, Boolean(initialScanBlobs?.length))] : []
  );
  const [dragActive, setDragActive] = useState(false);
  const [title, setTitle] = useState(initialTitle || '');
  const [scannerOpen, setScannerOpen] = useState(false);
  const [scannerAppendMode, setScannerAppendMode] = useState(false);
  const [scanPageCount, setScanPageCount] = useState<number | null>(initialPageCount);
  const [scanBlobs, setScanBlobs] = useState<Blob[]>(initialScanBlobs ?? []);
  const [textContent, setTextContent] = useState('');
  const [ownerId, setOwnerId] = useState<number>(currentUserId);
  const [runAi, setRunAi] = useState(aiEnabled);
  const [pdfPassword, setPdfPassword] = useState('');
  const [showPdfPassword, setShowPdfPassword] = useState(false);

  const isMultiFile = mode === 'file' && queuedFiles.length > 1;
  const hasScannedFile = queuedFiles.some((item) => item.isScan);
  const isPdfSelected =
    mode === 'file' &&
    queuedFiles.some(
      (item) =>
        item.file.type === 'application/pdf' || item.file.name.toLowerCase().endsWith('.pdf')
    );

  // Manual metadata assignment (works with or without AI)
  const [showManualMeta, setShowManualMeta] = useState(!aiEnabled);
  const [correspondentId, setCorrespondentId] = useState('');
  const [documentTypeId, setDocumentTypeId] = useState('');
  const [documentDate, setDocumentDate] = useState('');
  const [selectedTagIds, setSelectedTagIds] = useState<number[]>([]);

  // Inline quick-create states
  const [quickKind, setQuickKind] = useState<'correspondents' | 'document_types' | 'tags' | null>(null);
  const [quickName, setQuickName] = useState('');
  const [quickColor, setQuickColor] = useState(COLOR_SWATCHES[0]);
  const [quickBusy, setQuickBusy] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<{ current: number; total: number } | null>(
    null
  );
  const [error, setError] = useState<string | null>(null);

  function addFilesToQueue(incoming: FileList | File[]) {
    const arr = Array.from(incoming);
    if (arr.length === 0) return;
    setError(null);
    setQueuedFiles((prev) => {
      const next = [...prev];
      for (const file of arr) {
        const duplicate = next.some(
          (item) =>
            !item.isScan &&
            item.file.name === file.name &&
            item.file.size === file.size &&
            item.file.lastModified === file.lastModified
        );
        if (!duplicate) {
          next.push(makeFileItem(file, false));
        }
      }
      return next;
    });
  }

  function removeQueuedFile(id: string) {
    setQueuedFiles((prev) => {
      const target = prev.find((item) => item.id === id);
      if (target?.isScan) {
        setScanBlobs([]);
        setScanPageCount(null);
      }
      return prev.filter((item) => item.id !== id);
    });
  }

  function clearAllQueuedFiles() {
    setQueuedFiles([]);
    setScanBlobs([]);
    setScanPageCount(null);
    setError(null);
  }

  function handleDrop(e: React.DragEvent) {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);
    if (submitting) return;
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      addFilesToQueue(e.dataTransfer.files);
    }
  }

  function toggleTag(id: number) {
    setSelectedTagIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }

  async function handleQuickCreate(kind: 'correspondents' | 'document_types' | 'tags') {
    const trimmed = quickName.trim();
    if (!trimmed) return;
    setQuickBusy(true);
    setError(null);
    try {
      const payload: Record<string, string> = { name: trimmed };
      if (kind === 'tags') payload.color = quickColor;
      const created = await apiRequest<{ id: number; name: string }>(`/api/v1/taxonomy/${kind}`, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      if (kind === 'correspondents') {
        setCorrespondentId(String(created.id));
      } else if (kind === 'document_types') {
        setDocumentTypeId(String(created.id));
      } else {
        setSelectedTagIds((prev) => (prev.includes(created.id) ? prev : [...prev, created.id]));
      }
      setQuickName('');
      setQuickKind(null);
      onTaxonomyChanged();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Eintrag konnte nicht angelegt werden.');
    } finally {
      setQuickBusy(false);
    }
  }

  function appendSharedFormFields(form: FormData, fileItem?: File) {
    const trimmedTitle = title.trim();
    if (trimmedTitle) {
      if (fileItem && queuedFiles.length > 1) {
        const baseName = fileItem.name.replace(/\.[^.]+$/, '');
        form.append('title', `${trimmedTitle} – ${baseName}`.slice(0, 300));
      } else {
        form.append('title', trimmedTitle);
      }
    }
    if (canAssign) form.append('ownerId', String(ownerId));
    form.append('runAi', String(runAi));
    if (correspondentId) form.append('correspondentId', correspondentId);
    if (documentTypeId) form.append('documentTypeId', documentTypeId);
    if (documentDate) form.append('documentDate', documentDate);
    if (selectedTagIds.length > 0) form.append('tagIds', JSON.stringify(selectedTagIds));
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    if (mode === 'file' && queuedFiles.length === 0) {
      setError('Bitte wählen Sie mindestens eine Datei (PDF, Bild oder Text) aus.');
      return;
    }
    if (mode === 'text' && !textContent.trim()) {
      setError('Bitte fügen Sie den zu archivierenden Dokumenttext ein.');
      return;
    }

    setSubmitting(true);
    try {
      if (mode === 'text') {
        const form = new FormData();
        appendSharedFormFields(form);
        form.append('textContent', textContent.trim());
        await apiRequest('/api/v1/documents', {
          method: 'POST',
          body: form,
        });
        onUploaded();
        onClose();
        return;
      }

      // Multi-file (and single-file) sequential upload with live per-file status
      const toUpload = queuedFiles.filter((item) => item.status !== 'done');
      const total = toUpload.length;
      if (total === 0) {
        onUploaded();
        onClose();
        return;
      }

      let succeededCount = 0;
      let failedCount = 0;
      const succeededIds = new Set<string>();

      for (let i = 0; i < toUpload.length; i++) {
        const item = toUpload[i];
        setUploadProgress({ current: i + 1, total });
        setQueuedFiles((prev) =>
          prev.map((q) =>
            q.id === item.id ? { ...q, status: 'uploading', errorMessage: undefined } : q
          )
        );

        const maxFileBytes = maxUploadMb * 1024 * 1024;
        if (item.file.size > maxFileBytes) {
          failedCount += 1;
          setQueuedFiles((prev) =>
            prev.map((q) =>
              q.id === item.id
                ? {
                    ...q,
                    status: 'error',
                    errorMessage: `Datei überschreitet das Maximum von ${maxUploadMb} MB.`,
                  }
                : q
            )
          );
          continue;
        }

        try {
          const form = new FormData();
          appendSharedFormFields(form, item.file);
          form.append('file', item.file);
          const itemIsPdf =
            item.file.type === 'application/pdf' || item.file.name.toLowerCase().endsWith('.pdf');
          if (itemIsPdf && pdfPassword.length > 0) {
            form.append('pdfPassword', pdfPassword);
          }

          await apiRequest('/api/v1/documents', {
            method: 'POST',
            body: form,
          });
          succeededCount += 1;
          succeededIds.add(item.id);
          setQueuedFiles((prev) =>
            prev.map((q) => (q.id === item.id ? { ...q, status: 'done', errorMessage: undefined } : q))
          );
        } catch (err: unknown) {
          failedCount += 1;
          const msg = err instanceof Error ? err.message : 'Upload fehlgeschlagen.';
          setQueuedFiles((prev) =>
            prev.map((q) => (q.id === item.id ? { ...q, status: 'error', errorMessage: msg } : q))
          );
        }
      }

      if (succeededCount > 0) {
        onUploaded();
      }

      if (failedCount === 0) {
        onClose();
      } else {
        // Keep only failed items so user can inspect/retry without re-uploading succeeded files
        setQueuedFiles((prev) => prev.filter((q) => !succeededIds.has(q.id)));
        if (succeededCount > 0) {
          setError(
            `${succeededCount} Dokument${succeededCount === 1 ? '' : 'e'} erfolgreich hochgeladen, ${failedCount} fehlgeschlagen. Sie können die verbliebenen Dateien prüfen und erneut senden.`
          );
        } else {
          setError(
            failedCount === 1
              ? 'Upload fehlgeschlagen — Details siehe Dateiliste.'
              : `${failedCount} Dateien konnten nicht hochgeladen werden — Details siehe Dateiliste.`
          );
        }
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Upload fehlgeschlagen.');
    } finally {
      setSubmitting(false);
      setUploadProgress(null);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/50 flex items-end sm:items-center justify-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Dokumente hochladen"
    >
      <div className="bg-white dark:bg-slate-900 border-t sm:border border-slate-200 dark:border-slate-800 rounded-t-2xl sm:rounded-xl w-full max-w-xl max-h-[92dvh] sm:max-h-[90vh] flex flex-col overflow-hidden pb-safe">
        <div className="w-10 h-1 bg-slate-300 dark:bg-slate-700 rounded-full mx-auto mt-2.5 sm:hidden shrink-0" />
        <div className="flex items-center justify-between px-4 sm:px-6 py-3.5 sm:py-4 border-b border-slate-200 dark:border-slate-800 shrink-0">
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            Dokumente ins Archiv aufnehmen
          </h2>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            className="min-h-[40px] min-w-[40px] flex items-center justify-center text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 rounded-lg cursor-pointer disabled:opacity-40"
            aria-label="Schließen"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-4 sm:p-6 space-y-5 overflow-y-auto flex-1 min-h-0">
          <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg">
            <button
              type="button"
              disabled={submitting}
              onClick={() => setMode('file')}
              className={`flex-1 py-1.5 px-3 text-xs font-medium rounded-md transition-colors whitespace-nowrap flex items-center justify-center gap-2 cursor-pointer ${
                mode === 'file'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              <FileUp className="w-3.5 h-3.5" />
              Datei-Upload (OCR)
            </button>
            <button
              type="button"
              disabled={submitting}
              onClick={() => setMode('text')}
              className={`flex-1 py-1.5 px-3 text-xs font-medium rounded-md transition-colors whitespace-nowrap flex items-center justify-center gap-2 cursor-pointer ${
                mode === 'text'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              <FileText className="w-3.5 h-3.5" />
              Scan-/Texteingabe
            </button>
          </div>

          {error && (
            <div className="p-3 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-sm text-red-700 dark:text-red-300">
              {error}
            </div>
          )}

          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
              {isMultiFile
                ? 'Gemeinsamer Titel-Präfix (optional — leer lassen für eigene Dateinamen)'
                : 'Titel (optional — wird bei aktiver KI automatisch verfeinert)'}
            </label>
            <input
              type="text"
              disabled={submitting}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={
                isMultiFile
                  ? 'z.B. Steuerbelege 2026 (leer lassen für Dateinamen)'
                  : 'z.B. Stromabrechnung Stadtwerke 2026'
              }
              className="w-full px-3.5 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 disabled:opacity-60"
            />
          </div>

          {mode === 'file' ? (
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Dokumentdateien oder Kamera-Scan (PDF, LibreOffice/Office, Bilder, TXT — max. {maxUploadMb} MB je Datei)
                </label>
                {queuedFiles.length > 0 && !submitting && (
                  <button
                    type="button"
                    onClick={clearAllQueuedFiles}
                    className="text-[11px] font-medium text-slate-500 hover:text-red-600 dark:text-slate-400 dark:hover:text-red-400 cursor-pointer shrink-0"
                  >
                    Alle entfernen
                  </button>
                )}
              </div>

              <label
                onDragOver={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  if (!submitting) setDragActive(true);
                }}
                onDragLeave={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setDragActive(false);
                }}
                onDrop={handleDrop}
                className={`block border border-dashed rounded-lg p-5 sm:p-6 text-center transition-colors cursor-pointer ${
                  dragActive
                    ? 'border-teal-600 bg-teal-50/70 dark:bg-teal-950/40'
                    : 'border-slate-300 dark:border-slate-700 hover:border-teal-700 dark:hover:border-teal-500 bg-slate-50/60 dark:bg-slate-950/50'
                } ${submitting ? 'opacity-60 pointer-events-none' : ''}`}
              >
                <input
                  type="file"
                  multiple
                  disabled={submitting}
                  accept=".pdf,.odt,.ods,.odp,.docx,.xlsx,.pptx,.doc,.xls,.ppt,.rtf,.png,.jpg,.jpeg,.webp,.txt,.md,.csv,application/pdf,image/*,application/vnd.oasis.opendocument.text,application/vnd.oasis.opendocument.spreadsheet,application/vnd.oasis.opendocument.presentation,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.openxmlformats-officedocument.presentationml.presentation,application/msword,application/vnd.ms-excel,application/vnd.ms-powerpoint,application/rtf"
                  onChange={(e) => {
                    if (e.target.files && e.target.files.length > 0) {
                      addFilesToQueue(e.target.files);
                    }
                    e.target.value = '';
                  }}
                  className="hidden"
                />
                <FileUp className="w-6 h-6 text-slate-400 mx-auto mb-2" />
                {queuedFiles.length > 0 ? (
                  <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                    {queuedFiles.length === 1
                      ? '1 Datei ausgewählt — klicken oder weitere Dateien hierher ziehen'
                      : `${queuedFiles.length} Dateien ausgewählt — weitere Dateien hinzufügen`}
                  </p>
                ) : (
                  <p className="text-sm text-slate-600 dark:text-slate-400">
                    Eine oder mehrere Dateien auswählen oder hierher ziehen — OCR &amp; KI-Pipeline laufen anschließend asynchron im Hintergrund
                  </p>
                )}
              </label>

              {/* Selected files list with individual status & remove button */}
              {queuedFiles.length > 0 && (
                <div className="border border-slate-200 dark:border-slate-800 rounded-lg divide-y divide-slate-100 dark:divide-slate-800/80 max-h-48 overflow-y-auto bg-white dark:bg-slate-950/60">
                  {queuedFiles.map((item) => {
                    const oversized = item.file.size > maxUploadMb * 1024 * 1024;
                    return (
                      <div
                        key={item.id}
                        className="px-3 py-2 flex items-center justify-between gap-2.5 text-xs"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2 min-w-0">
                            {item.status === 'uploading' ? (
                              <Loader2 className="w-3.5 h-3.5 text-teal-600 animate-spin shrink-0" />
                            ) : item.status === 'done' ? (
                              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                            ) : item.status === 'error' || oversized ? (
                              <AlertCircle className="w-3.5 h-3.5 text-red-600 shrink-0" />
                            ) : (
                              <FileText className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                            )}
                            <span className="font-medium text-slate-900 dark:text-slate-100 truncate">
                              {item.file.name}
                            </span>
                            <span
                              className={`font-mono text-[11px] tabular-nums shrink-0 ${
                                oversized
                                  ? 'text-red-600 dark:text-red-400 font-semibold'
                                  : 'text-slate-500 dark:text-slate-400'
                              }`}
                            >
                              {formatFileSize(item.file.size)}
                            </span>
                          </div>
                          {(item.errorMessage || oversized) && (
                            <p className="text-[11px] text-red-600 dark:text-red-400 mt-0.5 pl-5">
                              {item.errorMessage || `Datei überschreitet das Maximum von ${maxUploadMb} MB.`}
                            </p>
                          )}
                        </div>
                        {!submitting && (
                          <button
                            type="button"
                            onClick={() => removeQueuedFile(item.id)}
                            className="p-1 text-slate-400 hover:text-red-600 dark:hover:text-red-400 rounded cursor-pointer shrink-0"
                            aria-label={`${item.file.name} entfernen`}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Full Photo Document Scanner with Auto-Edge Crop, Multi-Page PDF & Optional Vision-LLM */}
              {scanBlobs.length > 0 && hasScannedFile ? (
                <div className="p-3 rounded-lg border border-teal-300 dark:border-teal-800 bg-teal-50/70 dark:bg-teal-950/40 space-y-2.5">
                  <div className="flex items-center justify-between gap-2 text-xs text-teal-800 dark:text-teal-200">
                    <span className="font-medium flex items-center gap-1.5">
                      <ScanLine className="w-4 h-4 text-teal-700 dark:text-teal-400 shrink-0" />
                      Kamera-Scan übernommen ({scanPageCount ?? scanBlobs.length}{' '}
                      {(scanPageCount ?? scanBlobs.length) === 1 ? 'Seite' : 'Seiten'})
                    </span>
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => {
                        setScannerAppendMode(false);
                        setScannerOpen(true);
                      }}
                      className="text-[11px] underline text-teal-700 dark:text-teal-300 hover:text-teal-900 dark:hover:text-white cursor-pointer"
                    >
                      Neu scannen
                    </button>
                  </div>
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => {
                      setScannerAppendMode(true);
                      setScannerOpen(true);
                    }}
                    className="w-full min-h-[42px] px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium flex items-center justify-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
                  >
                    <Plus className="w-4 h-4 shrink-0" />
                    <span>Weitere Seite hinzufügen (als 1 PDF ablegen)</span>
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => {
                    setScannerAppendMode(false);
                    setScannerOpen(true);
                  }}
                  className="w-full min-h-[44px] px-4 py-2.5 rounded-lg border border-teal-300 dark:border-teal-800 bg-teal-50/70 dark:bg-teal-950/40 hover:bg-teal-100/80 dark:hover:bg-teal-900/50 text-xs font-medium text-teal-800 dark:text-teal-200 flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-50"
                >
                  <ScanLine className="w-4 h-4 text-teal-700 dark:text-teal-400 shrink-0" />
                  <span>
                    Foto-Scanner öffnen (ein- &amp; mehrseitig{aiEnabled ? ' + KI' : ''})
                  </span>
                </button>
              )}

              {isPdfSelected && (
                <div className="p-3.5 rounded-lg bg-slate-50 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800 space-y-2">
                  <label className="flex items-center gap-1.5 text-xs font-medium text-slate-700 dark:text-slate-300">
                    <Lock className="w-3.5 h-3.5 text-teal-700 dark:text-teal-400 shrink-0" />
                    PDF-Passwort (optional, einmalig{isMultiFile ? ' — für geschützte PDFs in der Auswahl' : ''})
                  </label>
                  <div className="relative">
                    <input
                      type={showPdfPassword ? 'text' : 'password'}
                      disabled={submitting}
                      value={pdfPassword}
                      onChange={(e) => setPdfPassword(e.target.value)}
                      autoComplete="new-password"
                      maxLength={256}
                      placeholder="Nur bei passwortgeschütztem PDF eingeben…"
                      className="w-full pl-3 pr-9 py-2 text-xs bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPdfPassword((v) => !v)}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                      aria-label={showPdfPassword ? 'Passwort verbergen' : 'Passwort anzeigen'}
                    >
                      {showPdfPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                    </button>
                  </div>
                  <p className="text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
                    Einmalig eingegebene Passwörter entfernen den PDF-Schutz dauerhaft und werden nicht gespeichert. Ohne Eingabe prüft Archivium bei eigenen Dokumenten automatisch Ihre persönliche PDF-Passwortliste.
                  </p>
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Dokumentinhalt / OCR-Rohtext
              </label>
              <textarea
                rows={5}
                disabled={submitting}
                value={textContent}
                onChange={(e) => setTextContent(e.target.value)}
                placeholder="Fügen Sie hier den erkannten Scan-Text, eine E-Mail oder eine Rechnung mit Datum/Fristen ein…"
                className="w-full px-3.5 py-2.5 text-sm bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 font-mono"
              />
            </div>
          )}

          {/* Optional Manual Classification (works even without AI) */}
          <div className="border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
            <button
              type="button"
              onClick={() => setShowManualMeta((v) => !v)}
              className="w-full px-4 py-2.5 bg-slate-50/80 dark:bg-slate-950/50 flex items-center justify-between text-xs font-medium text-slate-700 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer"
            >
              <span>
                Manuelle Zuordnung: Absender, Dokumenttyp &amp; Schlagwörter (optional
                {isMultiFile ? ' — gilt für alle ausgewählten Dateien' : ''})
              </span>
              {showManualMeta ? (
                <ChevronUp className="w-4 h-4 text-slate-400" />
              ) : (
                <ChevronDown className="w-4 h-4 text-slate-400" />
              )}
            </button>

            {showManualMeta && (
              <div className="p-4 space-y-3.5 border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {/* Absender */}
                  <div className="space-y-1">
                    <div className="flex items-center justify-between">
                      <label className="text-xs text-slate-600 dark:text-slate-400">Absender</label>
                      <button
                        type="button"
                        onClick={() => {
                          setQuickKind((k) => (k === 'correspondents' ? null : 'correspondents'));
                          setQuickName('');
                        }}
                        className="text-[11px] font-medium text-teal-700 dark:text-teal-400 hover:underline flex items-center gap-0.5 cursor-pointer"
                      >
                        <Plus className="w-3 h-3" /> Neu
                      </button>
                    </div>
                    <select
                      value={correspondentId}
                      onChange={(e) => setCorrespondentId(e.target.value)}
                      className="w-full px-2.5 py-1.5 text-xs bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                    >
                      <option value="">Nicht zugeordnet</option>
                      {correspondents.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </div>

                  {/* Dokumenttyp */}
                  <div className="space-y-1">
                    <div className="flex items-center justify-between">
                      <label className="text-xs text-slate-600 dark:text-slate-400">
                        Dokumenttyp
                      </label>
                      <button
                        type="button"
                        onClick={() => {
                          setQuickKind((k) => (k === 'document_types' ? null : 'document_types'));
                          setQuickName('');
                        }}
                        className="text-[11px] font-medium text-teal-700 dark:text-teal-400 hover:underline flex items-center gap-0.5 cursor-pointer"
                      >
                        <Plus className="w-3 h-3" /> Neu
                      </button>
                    </div>
                    <select
                      value={documentTypeId}
                      onChange={(e) => setDocumentTypeId(e.target.value)}
                      className="w-full px-2.5 py-1.5 text-xs bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                    >
                      <option value="">Nicht zugeordnet</option>
                      {documentTypes.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="sm:col-span-2 space-y-1">
                    <label className="block text-xs text-slate-600 dark:text-slate-400">
                      Dokumentdatum (optional)
                    </label>
                    <input
                      type="date"
                      value={documentDate}
                      onChange={(e) => setDocumentDate(e.target.value)}
                      className="w-full sm:w-48 px-2.5 py-1.5 text-xs font-mono bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                    />
                  </div>
                </div>

                {/* Inline Quick-Create Input */}
                {quickKind && (
                  <div className="p-2.5 rounded-lg bg-slate-50 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800 space-y-2">
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        value={quickName}
                        onChange={(e) => setQuickName(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            void handleQuickCreate(quickKind);
                          }
                        }}
                        placeholder={
                          quickKind === 'correspondents'
                            ? 'Neuer Absender…'
                            : quickKind === 'document_types'
                              ? 'Neuer Dokumenttyp…'
                              : 'Neues Schlagwort…'
                        }
                        className="flex-1 px-2.5 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-md"
                      />
                      <button
                        type="button"
                        disabled={quickBusy || !quickName.trim()}
                        onClick={() => void handleQuickCreate(quickKind)}
                        className="px-2.5 py-1.5 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-50 rounded-md cursor-pointer"
                      >
                        Anlegen
                      </button>
                      <button
                        type="button"
                        onClick={() => setQuickKind(null)}
                        className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
                        aria-label="Abbrechen"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    {quickKind === 'tags' && (
                      <div className="flex items-center gap-1.5">
                        {COLOR_SWATCHES.map((hex) => (
                          <button
                            key={hex}
                            type="button"
                            onClick={() => setQuickColor(hex)}
                            className={`w-4 h-4 rounded border cursor-pointer ${
                              quickColor === hex
                                ? 'ring-2 ring-slate-900 dark:ring-slate-100 border-white'
                                : 'border-slate-300'
                            }`}
                            style={{ backgroundColor: hex }}
                          />
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {/* Tags */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label className="text-xs text-slate-600 dark:text-slate-400">
                      Schlagwörter
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        setQuickKind((k) => (k === 'tags' ? null : 'tags'));
                        setQuickName('');
                      }}
                      className="text-[11px] font-medium text-teal-700 dark:text-teal-400 hover:underline flex items-center gap-0.5 cursor-pointer"
                    >
                      <Plus className="w-3 h-3" /> Neues Schlagwort
                    </button>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {tags.map((t) => {
                      const active = selectedTagIds.includes(t.id);
                      return (
                        <button
                          key={t.id}
                          type="button"
                          onClick={() => toggleTag(t.id)}
                          className={`px-2.5 py-1 text-xs font-medium rounded-md border transition-colors flex items-center gap-1.5 cursor-pointer ${
                            active
                              ? 'bg-teal-700 text-white border-teal-700'
                              : 'bg-white dark:bg-slate-950 text-slate-700 dark:text-slate-300 border-slate-300 dark:border-slate-700 hover:border-slate-400'
                          }`}
                        >
                          <span
                            className="w-2 h-2 rounded-xs shrink-0"
                            style={{ backgroundColor: active ? '#ffffff' : t.color || '#0f766e' }}
                          />
                          {t.name}
                        </button>
                      );
                    })}
                    {tags.length === 0 && (
                      <span className="text-xs text-slate-400">Noch keine Schlagwörter angelegt.</span>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {canAssign ? (
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Dokument-Eigentümer zuordnen
                </label>
                <select
                  disabled={submitting}
                  value={ownerId}
                  onChange={(e) => setOwnerId(Number(e.target.value))}
                  className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                >
                  {users.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.display_name} (@{u.username})
                    </option>
                  ))}
                </select>
              </div>
            ) : (
              <p className="text-xs text-slate-500 dark:text-slate-400 self-end pb-1">
                Standardmäßig nur für Sie sowie Gruppen mit Archiv-Einsicht sichtbar.
              </p>
            )}

            <div className="flex items-end pb-1">
              <label className="flex items-center gap-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={runAi}
                  disabled={!aiEnabled || submitting}
                  onChange={(e) => setRunAi(e.target.checked)}
                  className="rounded border-slate-300 text-teal-700 focus:ring-teal-700"
                />
                <span className="text-xs text-slate-700 dark:text-slate-300">
                  {aiEnabled
                    ? 'Asynchrone KI-Pipeline starten (Kategorisierung, Vektor-Suche & Kalender)'
                    : 'KI-Pipeline derzeit deaktiviert'}
                </span>
              </label>
            </div>
          </div>

          <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-200 dark:border-slate-800">
            <button
              type="button"
              disabled={submitting}
              onClick={onClose}
              className="px-4 py-2 text-sm font-medium text-slate-700 dark:text-slate-300 border border-slate-300 dark:border-slate-700 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer disabled:opacity-50"
            >
              Abbrechen
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-2 text-sm font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-60 rounded-lg transition-colors cursor-pointer whitespace-nowrap flex items-center gap-2"
            >
              {submitting && <Loader2 className="w-4 h-4 animate-spin" />}
              <span>
                {submitting
                  ? uploadProgress && uploadProgress.total > 1
                    ? `Wird hochgeladen (${uploadProgress.current}/${uploadProgress.total})…`
                    : 'Wird eingereiht…'
                  : mode === 'file' && queuedFiles.length > 1
                    ? `${queuedFiles.length} Dokumente hochladen`
                    : 'Hochladen & verarbeiten'}
              </span>
            </button>
          </div>
        </form>
      </div>

      {scannerOpen && (
        <DocumentScannerModal
          aiEnabled={aiEnabled}
          initialPages={scannerAppendMode ? scanBlobs : null}
          initialSuggestedTitle={scannerAppendMode ? title.trim() || null : null}
          onClose={() => setScannerOpen(false)}
          onComplete={({ file: scannedFile, suggestedTitle, pageCount, pageBlobs }) => {
            setQueuedFiles((prev) => {
              const withoutOldScan = prev.filter((item) => !item.isScan);
              return [makeFileItem(scannedFile, true), ...withoutOldScan];
            });
            setScanPageCount(pageCount);
            setScanBlobs(pageBlobs);
            if (suggestedTitle && !title.trim()) {
              setTitle(suggestedTitle);
            }
            setMode('file');
            setScannerOpen(false);
          }}
        />
      )}
    </div>
  );
}
