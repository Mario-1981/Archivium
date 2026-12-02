import React, { useEffect, useMemo, useState } from 'react';
import {
  Building2,
  Calendar,
  Check,
  FileType2,
  Pencil,
  Plus,
  Search,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import type {
  CalendarCategoryItem,
  TagItem,
  TaxonomyItem,
  TaxonomyKind,
} from '../types';

export const COLOR_SWATCHES = [
  '#0f766e', // Teal
  '#2563eb', // Blue
  '#7c3aed', // Violet
  '#d97706', // Amber
  '#dc2626', // Red
  '#059669', // Emerald
  '#0284c7', // Sky
  '#475569', // Slate
];

interface TaxonomyManagerModalProps {
  initialTab: TaxonomyKind;
  correspondents: TaxonomyItem[];
  documentTypes: TaxonomyItem[];
  tags: TagItem[];
  calendarCategories: CalendarCategoryItem[];
  canWriteDocs: boolean;
  canWriteCalendar: boolean;
  onClose: () => void;
  onChanged: () => Promise<void> | void;
}

interface TabDef {
  kind: TaxonomyKind;
  label: string;
  singular: string;
  icon: React.ComponentType<{ className?: string }>;
  visible: boolean;
}

export function TaxonomyManagerModal({
  initialTab,
  correspondents,
  documentTypes,
  tags,
  calendarCategories,
  canWriteDocs,
  canWriteCalendar,
  onClose,
  onChanged,
}: TaxonomyManagerModalProps) {
  const tabs: TabDef[] = useMemo(
    () =>
      [
        {
          kind: 'document_types' as const,
          label: 'Dokumenttypen',
          singular: 'Dokumenttyp',
          icon: FileType2,
          visible: canWriteDocs,
        },
        {
          kind: 'correspondents' as const,
          label: 'Absender',
          singular: 'Absender',
          icon: Building2,
          visible: canWriteDocs,
        },
        {
          kind: 'tags' as const,
          label: 'Schlagwörter',
          singular: 'Schlagwort',
          icon: Tag,
          visible: canWriteDocs,
        },
        {
          kind: 'calendar_categories' as const,
          label: 'Kalender-Kategorien',
          singular: 'Kalender-Kategorie',
          icon: Calendar,
          visible: canWriteCalendar,
        },
      ].filter((t) => t.visible),
    [canWriteDocs, canWriteCalendar]
  );

  const [activeTab, setActiveTab] = useState<TaxonomyKind>(() => {
    if (tabs.some((t) => t.kind === initialTab)) return initialTab;
    return tabs[0]?.kind ?? 'document_types';
  });

  useEffect(() => {
    if (tabs.some((t) => t.kind === initialTab)) {
      setActiveTab(initialTab);
    }
  }, [initialTab, tabs]);

  // Create form state
  const [newName, setNewName] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [newPattern, setNewPattern] = useState('');
  const [newColor, setNewColor] = useState(COLOR_SWATCHES[0]);
  const [searchQuery, setSearchQuery] = useState('');

  // Edit row state
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editName, setEditName] = useState('');
  const [editDesc, setEditDesc] = useState('');
  const [editPattern, setEditPattern] = useState('');
  const [editColor, setEditColor] = useState(COLOR_SWATCHES[0]);

  // Confirm delete state
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  function resetFormsOnTabChange(next: TaxonomyKind) {
    setActiveTab(next);
    setNewName('');
    setNewDesc('');
    setNewPattern('');
    setNewColor(COLOR_SWATCHES[0]);
    setSearchQuery('');
    setEditingId(null);
    setConfirmDeleteId(null);
    setError(null);
    setNotice(null);
  }

  const activeMeta = tabs.find((t) => t.kind === activeTab) ?? tabs[0];

  const items = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list: Array<{
      id: number;
      name: string;
      description?: string;
      match_pattern?: string;
      color?: string;
      usage_count?: number;
    }> =
      activeTab === 'document_types'
        ? documentTypes
        : activeTab === 'correspondents'
          ? correspondents
          : activeTab === 'tags'
            ? tags
            : calendarCategories;
    if (!q) return list;
    return list.filter(
      (i) =>
        i.name.toLowerCase().includes(q) ||
        (i.description || '').toLowerCase().includes(q) ||
        (i.match_pattern || '').toLowerCase().includes(q)
    );
  }, [activeTab, correspondents, documentTypes, tags, calendarCategories, searchQuery]);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = newName.trim();
    if (!trimmed) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const payload: Record<string, string> = { name: trimmed };
      if (activeTab === 'tags' || activeTab === 'calendar_categories') {
        payload.color = newColor;
      }
      if (activeTab !== 'tags') {
        payload.description = newDesc.trim();
      }
      if (activeTab === 'correspondents') {
        payload.match_pattern = newPattern.trim();
      }
      await apiRequest(`/api/v1/taxonomy/${activeTab}`, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      setNewName('');
      setNewDesc('');
      setNewPattern('');
      setNotice(`${activeMeta?.singular || 'Eintrag'} „${trimmed}“ wurde angelegt.`);
      await onChanged();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Eintrag konnte nicht angelegt werden.');
    } finally {
      setBusy(false);
    }
  }

  function startEdit(item: {
    id: number;
    name: string;
    description?: string;
    match_pattern?: string;
    color?: string;
  }) {
    setConfirmDeleteId(null);
    setEditingId(item.id);
    setEditName(item.name);
    setEditDesc(item.description || '');
    setEditPattern(item.match_pattern || '');
    setEditColor(item.color || COLOR_SWATCHES[0]);
    setError(null);
    setNotice(null);
  }

  async function handleSaveEdit(id: number) {
    const trimmed = editName.trim();
    if (!trimmed) {
      setError('Name darf nicht leer sein.');
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const payload: Record<string, string> = { name: trimmed };
      if (activeTab === 'tags' || activeTab === 'calendar_categories') {
        payload.color = editColor;
      }
      if (activeTab !== 'tags') {
        payload.description = editDesc.trim();
      }
      if (activeTab === 'correspondents') {
        payload.match_pattern = editPattern.trim();
      }
      await apiRequest(`/api/v1/taxonomy/${activeTab}/${id}`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      });
      setEditingId(null);
      setNotice(`${activeMeta?.singular || 'Eintrag'} „${trimmed}“ wurde aktualisiert.`);
      await onChanged();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Änderung konnte nicht gespeichert werden.');
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete(id: number, name: string) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/api/v1/taxonomy/${activeTab}/${id}`, {
        method: 'DELETE',
      });
      setConfirmDeleteId(null);
      if (editingId === id) setEditingId(null);
      setNotice(`${activeMeta?.singular || 'Eintrag'} „${name}“ wurde gelöscht.`);
      await onChanged();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Eintrag konnte nicht gelöscht werden.');
    } finally {
      setBusy(false);
    }
  }

  const showColorField = activeTab === 'tags' || activeTab === 'calendar_categories';
  const showDescField = activeTab !== 'tags';
  const showPatternField = activeTab === 'correspondents';
  const usageLabel = activeTab === 'calendar_categories' ? 'Termine' : 'Dokumente';
  const usageSingular = activeTab === 'calendar_categories' ? 'Termin' : 'Dokument';

  return (
    <div
      className="fixed inset-0 z-[60] bg-slate-950/50 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Stammdaten und Kategorien verwalten"
    >
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl w-full max-w-3xl max-h-[88vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4 shrink-0">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Stammdaten &amp; Kategorien verwalten
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Dokumenttypen, Absender, Schlagwörter und Kalender-Kategorien manuell anlegen,
              umbenennen oder entfernen.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 rounded-lg cursor-pointer"
            aria-label="Schließen"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Tab Strip */}
        <div className="px-6 pt-3 border-b border-slate-200 dark:border-slate-800 flex items-center gap-1 overflow-x-auto shrink-0">
          {tabs.map((tab) => {
            const Icon = tab.icon;
            const isActive = activeTab === tab.kind;
            const count =
              tab.kind === 'document_types'
                ? documentTypes.length
                : tab.kind === 'correspondents'
                  ? correspondents.length
                  : tab.kind === 'tags'
                    ? tags.length
                    : calendarCategories.length;
            return (
              <button
                key={tab.kind}
                type="button"
                onClick={() => resetFormsOnTabChange(tab.kind)}
                className={`px-3 py-2 text-xs font-medium border-b-2 transition-colors flex items-center gap-1.5 whitespace-nowrap cursor-pointer ${
                  isActive
                    ? 'border-teal-700 text-teal-800 dark:text-teal-300 dark:border-teal-400'
                    : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{tab.label}</span>
                <span className="font-mono text-[11px] tabular-nums text-slate-400 dark:text-slate-500">
                  {count}
                </span>
              </button>
            );
          })}
        </div>

        {/* Body */}
        <div className="p-6 space-y-5 overflow-y-auto flex-1 min-h-0">
          {error && (
            <div className="p-3 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300">
              {error}
            </div>
          )}
          {notice && (
            <div className="p-3 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 text-xs text-emerald-800 dark:text-emerald-300">
              {notice}
            </div>
          )}

          {/* Create Form */}
          <form
            onSubmit={handleCreate}
            className="p-4 rounded-lg bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 space-y-3"
          >
            <p className="text-xs font-medium text-slate-700 dark:text-slate-300">
              Neu anlegen: {activeMeta?.singular}
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
              <div className={showDescField || showPatternField ? 'sm:col-span-5' : 'sm:col-span-7'}>
                <label className="block text-[11px] text-slate-500 dark:text-slate-400 mb-1">
                  Bezeichnung *
                </label>
                <input
                  type="text"
                  required
                  maxLength={activeTab === 'calendar_categories' ? 60 : 120}
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder={
                    activeTab === 'document_types'
                      ? 'z.B. Lieferschein, Gehaltsabrechnung'
                      : activeTab === 'correspondents'
                        ? 'z.B. Telekom Deutschland GmbH'
                        : activeTab === 'tags'
                          ? 'z.B. Projekt-2026, Eilig'
                          : 'z.B. Wartungstermin, Garantieablauf'
                  }
                  className="w-full px-3 py-1.5 text-sm bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                />
              </div>

              {showDescField && (
                <div className={showPatternField ? 'sm:col-span-4' : 'sm:col-span-7'}>
                  <label className="block text-[11px] text-slate-500 dark:text-slate-400 mb-1">
                    Beschreibung (optional)
                  </label>
                  <input
                    type="text"
                    maxLength={300}
                    value={newDesc}
                    onChange={(e) => setNewDesc(e.target.value)}
                    placeholder="Kurze Notiz oder Verwendungszweck"
                    className="w-full px-3 py-1.5 text-sm bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                  />
                </div>
              )}

              {showPatternField && (
                <div className="sm:col-span-3">
                  <label className="block text-[11px] text-slate-500 dark:text-slate-400 mb-1">
                    Suchmuster (optional)
                  </label>
                  <input
                    type="text"
                    maxLength={255}
                    value={newPattern}
                    onChange={(e) => setNewPattern(e.target.value)}
                    placeholder="z.B. @telekom.de"
                    className="w-full px-3 py-1.5 text-sm font-mono bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                  />
                </div>
              )}

              {showColorField && (
                <div className={showDescField ? 'sm:col-span-12' : 'sm:col-span-5'}>
                  <label className="block text-[11px] text-slate-500 dark:text-slate-400 mb-1">
                    Farbe
                  </label>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {COLOR_SWATCHES.map((hex) => (
                      <button
                        key={hex}
                        type="button"
                        onClick={() => setNewColor(hex)}
                        aria-label={`Farbe ${hex}`}
                        className={`w-6 h-6 rounded-md border transition-transform cursor-pointer ${
                          newColor.toLowerCase() === hex.toLowerCase()
                            ? 'ring-2 ring-offset-1 ring-slate-900 dark:ring-slate-100 dark:ring-offset-slate-900 border-white scale-105'
                            : 'border-slate-300 dark:border-slate-700'
                        }`}
                        style={{ backgroundColor: hex }}
                      />
                    ))}
                    <input
                      type="color"
                      aria-label="Eigene Farbe wählen"
                      value={newColor}
                      onChange={(e) => setNewColor(e.target.value)}
                      className="w-7 h-6 p-0.5 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-md cursor-pointer"
                    />
                  </div>
                </div>
              )}
            </div>

            <div className="flex justify-end">
              <button
                type="submit"
                disabled={busy || !newName.trim()}
                className="px-3.5 py-1.5 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-50 rounded-lg transition-colors flex items-center gap-1.5 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                {activeMeta?.singular} anlegen
              </button>
            </div>
          </form>

          {/* Search Bar */}
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={`${activeMeta?.label || 'Einträge'} durchsuchen…`}
              className="w-full pl-8 pr-3 py-1.5 text-xs bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg text-slate-900 dark:text-slate-100"
            />
          </div>

          {/* Existing Items List */}
          <div className="border border-slate-200 dark:border-slate-800 rounded-lg divide-y divide-slate-200 dark:divide-slate-800">
            {items.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500 dark:text-slate-400">
                Keine Einträge gefunden.
              </div>
            ) : (
              items.map((item) => {
                const isEditing = editingId === item.id;
                const isConfirmingDelete = confirmDeleteId === item.id;
                const count = item.usage_count ?? 0;

                if (isEditing) {
                  return (
                    <div
                      key={item.id}
                      className="p-3.5 bg-slate-50/80 dark:bg-slate-950/60 space-y-3"
                    >
                      <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
                        <div className={showDescField || showPatternField ? 'sm:col-span-5' : 'sm:col-span-6'}>
                          <label className="block text-[11px] text-slate-500 mb-1">Bezeichnung</label>
                          <input
                            type="text"
                            value={editName}
                            maxLength={activeTab === 'calendar_categories' ? 60 : 120}
                            onChange={(e) => setEditName(e.target.value)}
                            className="w-full px-2.5 py-1.5 text-sm bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                          />
                        </div>
                        {showDescField && (
                          <div className={showPatternField ? 'sm:col-span-4' : 'sm:col-span-7'}>
                            <label className="block text-[11px] text-slate-500 mb-1">
                              Beschreibung
                            </label>
                            <input
                              type="text"
                              value={editDesc}
                              maxLength={300}
                              onChange={(e) => setEditDesc(e.target.value)}
                              className="w-full px-2.5 py-1.5 text-sm bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                            />
                          </div>
                        )}
                        {showPatternField && (
                          <div className="sm:col-span-3">
                            <label className="block text-[11px] text-slate-500 mb-1">
                              Suchmuster
                            </label>
                            <input
                              type="text"
                              value={editPattern}
                              maxLength={255}
                              onChange={(e) => setEditPattern(e.target.value)}
                              className="w-full px-2.5 py-1.5 text-sm font-mono bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                            />
                          </div>
                        )}
                        {showColorField && (
                          <div className={showDescField ? 'sm:col-span-12' : 'sm:col-span-6'}>
                            <label className="block text-[11px] text-slate-500 mb-1">Farbe</label>
                            <div className="flex flex-wrap items-center gap-1.5">
                              {COLOR_SWATCHES.map((hex) => (
                                <button
                                  key={hex}
                                  type="button"
                                  onClick={() => setEditColor(hex)}
                                  className={`w-5 h-5 rounded border cursor-pointer ${
                                    editColor.toLowerCase() === hex.toLowerCase()
                                      ? 'ring-2 ring-offset-1 ring-slate-900 dark:ring-slate-100 dark:ring-offset-slate-900 border-white'
                                      : 'border-slate-300 dark:border-slate-700'
                                  }`}
                                  style={{ backgroundColor: hex }}
                                />
                              ))}
                              <input
                                type="color"
                                value={editColor}
                                onChange={(e) => setEditColor(e.target.value)}
                                className="w-6 h-5 p-0.5 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded cursor-pointer"
                              />
                            </div>
                          </div>
                        )}
                      </div>
                      <div className="flex items-center justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => setEditingId(null)}
                          className="px-2.5 py-1 text-xs text-slate-600 dark:text-slate-300 hover:underline cursor-pointer"
                        >
                          Abbrechen
                        </button>
                        <button
                          type="button"
                          disabled={busy || !editName.trim()}
                          onClick={() => void handleSaveEdit(item.id)}
                          className="px-3 py-1 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-50 rounded-md flex items-center gap-1 cursor-pointer"
                        >
                          <Check className="w-3.5 h-3.5" />
                          Speichern
                        </button>
                      </div>
                    </div>
                  );
                }

                return (
                  <div
                    key={item.id}
                    className="px-4 py-3 flex items-center justify-between gap-3 hover:bg-slate-50/70 dark:hover:bg-slate-800/30 transition-colors"
                  >
                    <div className="flex items-start gap-2.5 min-w-0">
                      {showColorField && (
                        <span
                          className="w-3 h-3 rounded-sm mt-1 shrink-0 border border-slate-900/10"
                          style={{ backgroundColor: item.color || '#0f766e' }}
                          aria-hidden="true"
                        />
                      )}
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                            {item.name}
                          </span>
                          <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                            {count} {count === 1 ? usageSingular : usageLabel}
                          </span>
                        </div>
                        {(item.description || item.match_pattern) && (
                          <p className="text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5">
                            {item.description}
                            {item.description && item.match_pattern ? ' · ' : ''}
                            {item.match_pattern && (
                              <span className="font-mono text-[11px]">
                                Muster: {item.match_pattern}
                              </span>
                            )}
                          </p>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      {isConfirmingDelete ? (
                        <div className="flex items-center gap-1.5">
                          <span className="text-[11px] text-red-700 dark:text-red-400">
                            Löschen?
                          </span>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleDelete(item.id, item.name)}
                            className="px-2 py-1 text-[11px] font-medium text-white bg-red-600 hover:bg-red-700 rounded cursor-pointer"
                          >
                            Ja
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            className="px-2 py-1 text-[11px] text-slate-600 dark:text-slate-300 border border-slate-300 dark:border-slate-700 rounded cursor-pointer"
                          >
                            Nein
                          </button>
                        </div>
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={() => startEdit(item)}
                            className="p-1.5 text-slate-500 hover:text-teal-700 dark:hover:text-teal-400 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-md cursor-pointer"
                            title="Bearbeiten"
                            aria-label={`${item.name} bearbeiten`}
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setEditingId(null);
                              setConfirmDeleteId(item.id);
                            }}
                            className="p-1.5 text-slate-500 hover:text-red-600 dark:hover:text-red-400 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-md cursor-pointer"
                            title="Löschen"
                            aria-label={`${item.name} löschen`}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="px-6 py-3.5 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3 shrink-0 bg-slate-50/60 dark:bg-slate-950/40">
          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            Änderungen stehen sofort bei Dokumenten, Filtern, im Kalender und für die KI-Zuordnung
            bereit.
          </p>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 border border-slate-300 dark:border-slate-700 hover:bg-white dark:hover:bg-slate-800 rounded-lg cursor-pointer"
          >
            Fertig
          </button>
        </div>
      </div>
    </div>
  );
}
