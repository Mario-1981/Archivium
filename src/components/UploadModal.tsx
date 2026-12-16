import React, { useState } from 'react';
import { ChevronDown, ChevronUp, Eye, EyeOff, FileText, FileUp, Lock, Plus, ScanLine, X } from 'lucide-react';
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
  initialFile?: File | null;
  initialTitle?: string | null;
  initialPageCount?: number | null;
  initialScanBlobs?: Blob[] | null;
  onClose: () => void;
  onUploaded: () => void;
  onTaxonomyChanged: () => void;
}

export function UploadModal({
  users,
  correspondents,
  documentTypes,
  tags,
  currentUserId,
  canAssign,
  aiEnabled,
  initialFile = null,
  initialTitle = null,
  initialPageCount = null,
  initialScanBlobs = null,
  onClose,
  onUploaded,
  onTaxonomyChanged,
}: UploadModalProps) {
  const [mode, setMode] = useState<'file' | 'text'>('file');
  const [file, setFile] = useState<File | null>(initialFile);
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

  const isPdfSelected =
    mode === 'file' &&
    Boolean(
      file &&
        (file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf'))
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
  const [error, setError] = useState<string | null>(null);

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

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    if (mode === 'file' && !file) {
      setError('Bitte wählen Sie eine Datei (PDF, Bild oder Text) aus.');
      return;
    }
    if (mode === 'text' && !textContent.trim()) {
      setError('Bitte fügen Sie den zu archivierenden Dokumenttext ein.');
      return;
    }

    setSubmitting(true);
    try {
      const form = new FormData();
      if (title.trim()) form.append('title', title.trim());
      if (canAssign) form.append('ownerId', String(ownerId));
      form.append('runAi', String(runAi));
      if (correspondentId) form.append('correspondentId', correspondentId);
      if (documentTypeId) form.append('documentTypeId', documentTypeId);
      if (documentDate) form.append('documentDate', documentDate);
      if (selectedTagIds.length > 0) form.append('tagIds', JSON.stringify(selectedTagIds));
      if (mode === 'file' && file) {
        form.append('file', file);
        if (isPdfSelected && pdfPassword.length > 0) {
          form.append('pdfPassword', pdfPassword);
        }
      } else {
        form.append('textContent', textContent.trim());
      }

      await apiRequest('/api/v1/documents', {
        method: 'POST',
        body: form,
      });
      onUploaded();
      onClose();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Upload fehlgeschlagen.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/50 flex items-end sm:items-center justify-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Dokument hochladen"
    >
      <div className="bg-white dark:bg-slate-900 border-t sm:border border-slate-200 dark:border-slate-800 rounded-t-2xl sm:rounded-xl w-full max-w-xl max-h-[92dvh] sm:max-h-[90vh] flex flex-col overflow-hidden pb-safe">
        <div className="w-10 h-1 bg-slate-300 dark:bg-slate-700 rounded-full mx-auto mt-2.5 sm:hidden shrink-0" />
        <div className="flex items-center justify-between px-4 sm:px-6 py-3.5 sm:py-4 border-b border-slate-200 dark:border-slate-800 shrink-0">
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            Dokument ins Archiv aufnehmen
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[40px] min-w-[40px] flex items-center justify-center text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 rounded-lg cursor-pointer"
            aria-label="Schließen"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-4 sm:p-6 space-y-5 overflow-y-auto flex-1 min-h-0">
          <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg">
            <button
              type="button"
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
              Titel (optional — wird bei aktiver KI automatisch verfeinert)
            </label>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="z.B. Stromabrechnung Stadtwerke 2026"
              className="w-full px-3.5 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
            />
          </div>

          {mode === 'file' ? (
            <div className="space-y-2.5">
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Dokumentdatei oder Kamera-Scan (PDF, PNG, JPG, WebP, TXT — max. 25 MB)
              </label>
              <label className="block border border-dashed border-slate-300 dark:border-slate-700 rounded-lg p-5 sm:p-6 text-center hover:border-teal-700 dark:hover:border-teal-500 transition-colors cursor-pointer bg-slate-50/60 dark:bg-slate-950/50">
                <input
                  type="file"
                  accept=".pdf,.png,.jpg,.jpeg,.webp,.txt,.md,.csv,application/pdf,image/*"
                  onChange={(e) => {
                    setFile(e.target.files?.[0] || null);
                    setScanPageCount(null);
                    setScanBlobs([]);
                  }}
                  className="hidden"
                />
                <FileUp className="w-6 h-6 text-slate-400 mx-auto mb-2" />
                {file ? (
                  <p className="text-sm font-medium text-slate-900 dark:text-slate-100 break-all">
                    {file.name}{' '}
                    <span className="text-slate-500 font-mono text-xs tabular-nums">
                      ({(file.size / 1024).toFixed(1)} KB)
                    </span>
                  </p>
                ) : (
                  <p className="text-sm text-slate-600 dark:text-slate-400">
                    Datei auswählen — OCR &amp; KI-Pipeline laufen anschließend asynchron im Hintergrund
                  </p>
                )}
              </label>

              {/* Full Photo Document Scanner with Auto-Edge Crop, Multi-Page PDF & Optional Vision-LLM */}
              {scanBlobs.length > 0 && file ? (
                <div className="p-3 rounded-lg border border-teal-300 dark:border-teal-800 bg-teal-50/70 dark:bg-teal-950/40 space-y-2.5">
                  <div className="flex items-center justify-between gap-2 text-xs text-teal-800 dark:text-teal-200">
                    <span className="font-medium flex items-center gap-1.5">
                      <ScanLine className="w-4 h-4 text-teal-700 dark:text-teal-400 shrink-0" />
                      Kamera-Scan übernommen ({scanPageCount ?? scanBlobs.length}{' '}
                      {(scanPageCount ?? scanBlobs.length) === 1 ? 'Seite' : 'Seiten'})
                    </span>
                    <button
                      type="button"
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
                    onClick={() => {
                      setScannerAppendMode(true);
                      setScannerOpen(true);
                    }}
                    className="w-full min-h-[42px] px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                  >
                    <Plus className="w-4 h-4 shrink-0" />
                    <span>Weitere Seite hinzufügen (als 1 PDF ablegen)</span>
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setScannerAppendMode(false);
                    setScannerOpen(true);
                  }}
                  className="w-full min-h-[44px] px-4 py-2.5 rounded-lg border border-teal-300 dark:border-teal-800 bg-teal-50/70 dark:bg-teal-950/40 hover:bg-teal-100/80 dark:hover:bg-teal-900/50 text-xs font-medium text-teal-800 dark:text-teal-200 flex items-center justify-center gap-2 transition-colors cursor-pointer"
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
                    PDF-Passwort (optional, einmalig)
                  </label>
                  <div className="relative">
                    <input
                      type={showPdfPassword ? 'text' : 'password'}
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
                Manuelle Zuordnung: Absender, Dokumenttyp &amp; Schlagwörter (optional)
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
                  disabled={!aiEnabled}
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
              onClick={onClose}
              className="px-4 py-2 text-sm font-medium text-slate-700 dark:text-slate-300 border border-slate-300 dark:border-slate-700 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer"
            >
              Abbrechen
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-2 text-sm font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-60 rounded-lg transition-colors cursor-pointer whitespace-nowrap"
            >
              {submitting ? 'Wird eingereiht…' : 'Hochladen & verarbeiten'}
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
            setFile(scannedFile);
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
