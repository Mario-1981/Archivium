import React, { useState } from 'react';
import { ArrowUpRight, Search } from 'lucide-react';
import { apiRequest, formatDateDe } from '../lib/api';
import type { DocumentRecord } from '../types';

interface SearchResultItem {
  document: DocumentRecord;
  score: number;
  vectorScore: number;
  lexicalScore: number;
}

interface SemanticSearchViewProps {
  aiEnabled: boolean;
  onSelectDocument: (id: number) => void;
}

const EXAMPLE_QUERIES = [
  'Welche Rechnungen und Zahlungsfristen stehen aktuell an?',
  'Wann endet die Kündigungsfrist für den Büromietvertrag?',
  'Wie hoch ist die Deckungssumme unserer Cyber-Versicherung?',
  'Welche Steuerbescheide vom Finanzamt München liegen vor?',
];

export function SemanticSearchView({ aiEnabled, onSelectDocument }: SemanticSearchViewProps) {
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<string | null>(null);
  const [aiAnswer, setAiAnswer] = useState<string | null>(null);
  const [aiError, setAiError] = useState<string | null>(null);
  const [results, setResults] = useState<SearchResultItem[]>([]);
  const [hasSearched, setHasSearched] = useState(false);

  async function runSearch(inputQuery: string) {
    const trimmed = inputQuery.trim();
    if (trimmed.length < 2) return;
    setLoading(true);
    setError(null);
    setAiError(null);
    setHasSearched(true);
    try {
      const res = await apiRequest<{
        mode: string;
        aiAnswer: string | null;
        aiError: string | null;
        results: SearchResultItem[];
      }>('/api/v1/search/semantic', {
        method: 'POST',
        body: JSON.stringify({ query: trimmed, includeAiAnswer: true }),
      });
      setMode(res.mode);
      setAiAnswer(res.aiAnswer);
      setAiError(res.aiError);
      setResults(res.results);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Suche fehlgeschlagen.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="space-y-6 max-w-5xl">
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
        <div>
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            KI-unterstützte semantische Archivsuche
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Kombiniert Vektor-Embeddings mit Volltextsuche und berücksichtigt automatisch Ihre
            persönlichen Zugriffsrechte.
          </p>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void runSearch(query);
          }}
          className="flex flex-col sm:flex-row gap-2.5"
        >
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Stellen Sie eine Frage oder suchen Sie sinngemäß über alle freigegebenen Dokumente…"
              className="w-full pl-10 pr-4 py-2.5 text-sm bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
            />
          </div>
          <button
            type="submit"
            disabled={loading || query.trim().length < 2}
            className="px-5 py-2.5 text-sm font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
          >
            {loading ? 'Analysiere Archiv…' : 'Semantisch suchen'}
          </button>
        </form>

        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 pt-1 text-xs">
          <span className="text-slate-400">Beispiele:</span>
          {EXAMPLE_QUERIES.map((example) => (
            <button
              key={example}
              type="button"
              onClick={() => {
                setQuery(example);
                void runSearch(example);
              }}
              className="text-slate-600 dark:text-slate-300 hover:text-teal-700 dark:hover:text-teal-400 underline-offset-2 hover:underline text-left cursor-pointer"
            >
              {example}
            </button>
          ))}
        </div>
      </div>

      {!aiEnabled && (
        <div className="p-4 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 text-xs text-amber-800 dark:text-amber-200">
          Die KI-Anbindung ist derzeit deaktiviert. Es wird ausschließlich lexikalische Volltextsuche
          verwendet.
        </div>
      )}

      {error && (
        <div className="p-4 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-sm text-red-700 dark:text-red-300">
          {error}
        </div>
      )}

      {aiError && (
        <div className="p-4 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 text-xs text-amber-800 dark:text-amber-200">
          KI-Zusammenfassung nicht verfügbar: {aiError}
        </div>
      )}

      {aiAnswer && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-2">
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span className="font-medium text-teal-700 dark:text-teal-400">
              KI-Antwort aus Ihren Archivdokumenten
            </span>
            <span className="font-mono">
              {mode === 'semantic-hybrid' ? 'Hybrid (Vektor + Volltext)' : 'Volltext'}
            </span>
          </div>
          <p className="text-sm text-slate-800 dark:text-slate-200 leading-relaxed whitespace-pre-line">
            {aiAnswer}
          </p>
        </div>
      )}

      {hasSearched && !loading && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Gefundene Quelldokumente ({results.length})
            </h3>
          </div>
          {results.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500">
              Keine passenden Dokumente in Ihren freigegebenen Beständen gefunden.
            </div>
          ) : (
            <div className="divide-y divide-slate-200 dark:divide-slate-800">
              {results.map((item) => (
                <div
                  key={item.document.id}
                  onClick={() => onSelectDocument(item.document.id)}
                  className="p-5 hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors cursor-pointer flex items-start justify-between gap-4"
                >
                  <div className="space-y-1.5 min-w-0">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                      <span className="font-mono tabular-nums font-medium text-slate-700 dark:text-slate-300">
                        {item.document.archive_serial_number}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{item.document.correspondent_name || 'Unbekannt'}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums">
                        {formatDateDe(item.document.document_date || item.document.created_at)}
                      </span>
                    </div>
                    <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      {item.document.title}
                    </h4>
                    <p className="text-xs text-slate-600 dark:text-slate-400 line-clamp-2">
                      {item.document.ai_summary ||
                        item.document.ocr_verified_text ||
                        item.document.ocr_raw_text}
                    </p>
                  </div>

                  <div className="text-right shrink-0 space-y-1">
                    <div className="inline-flex items-center gap-1 text-xs font-mono tabular-nums text-teal-700 dark:text-teal-400 font-medium">
                      {Math.round(item.score * 100)} % Relevanz
                      <ArrowUpRight className="w-3.5 h-3.5" />
                    </div>
                    <p className="text-[11px] font-mono tabular-nums text-slate-400">
                      Vektor {Math.round(item.vectorScore * 100)}% · Text{' '}
                      {Math.round(item.lexicalScore * 100)}%
                    </p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
