import React, { useState } from 'react';
import { FileUp, FileText, X } from 'lucide-react';
import { apiRequest } from '../lib/api';
import type { DirectoryUser } from '../types';

interface UploadModalProps {
  users: DirectoryUser[];
  currentUserId: number;
  canAssign: boolean;
  aiEnabled: boolean;
  onClose: () => void;
  onUploaded: () => void;
}

export function UploadModal({
  users,
  currentUserId,
  canAssign,
  aiEnabled,
  onClose,
  onUploaded,
}: UploadModalProps) {
  const [mode, setMode] = useState<'file' | 'text'>('file');
  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState('');
  const [textContent, setTextContent] = useState('');
  const [ownerId, setOwnerId] = useState<number>(currentUserId);
  const [runAi, setRunAi] = useState(aiEnabled);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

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
      if (mode === 'file' && file) {
        form.append('file', file);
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
      className="fixed inset-0 z-50 bg-slate-950/50 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Dokument hochladen"
    >
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl w-full max-w-xl overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 dark:border-slate-800">
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            Dokument ins Archiv aufnehmen
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 rounded-lg cursor-pointer"
            aria-label="Schließen"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-5">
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
            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Dokumentdatei (PDF, PNG, JPG, WebP, TXT — max. 25 MB)
              </label>
              <label className="block border border-dashed border-slate-300 dark:border-slate-700 rounded-lg p-6 text-center hover:border-teal-700 dark:hover:border-teal-500 transition-colors cursor-pointer bg-slate-50/60 dark:bg-slate-950/50">
                <input
                  type="file"
                  accept=".pdf,.png,.jpg,.jpeg,.webp,.txt,.md,.csv"
                  onChange={(e) => setFile(e.target.files?.[0] || null)}
                  className="hidden"
                />
                <FileUp className="w-6 h-6 text-slate-400 mx-auto mb-2" />
                {file ? (
                  <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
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
            </div>
          ) : (
            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Dokumentinhalt / OCR-Rohtext
              </label>
              <textarea
                rows={6}
                value={textContent}
                onChange={(e) => setTextContent(e.target.value)}
                placeholder="Fügen Sie hier den erkannten Scan-Text, eine E-Mail oder eine Rechnung mit Datum/Fristen ein…"
                className="w-full px-3.5 py-2.5 text-sm bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 font-mono"
              />
            </div>
          )}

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
                    ? 'Asynchrone KI-Pipeline starten (OCR-Prüfung, Kategorisierung, Kalender)'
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
    </div>
  );
}
