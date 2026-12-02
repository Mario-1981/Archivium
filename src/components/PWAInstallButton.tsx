import React, { useState } from 'react';
import { Download, PlusSquare, Share, Smartphone, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';

interface PWAInstallButtonProps {
  variant?: 'header' | 'sidebar';
}

export function PWAInstallButton({ variant = 'header' }: PWAInstallButtonProps) {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled) {
    return null;
  }

  if (!isInstallable && !isIOS) {
    return null;
  }

  const buttonCls =
    variant === 'sidebar'
      ? 'w-full min-h-[40px] px-3 py-2 text-xs font-medium text-teal-800 dark:text-teal-200 bg-teal-50 dark:bg-teal-950/50 border border-teal-200 dark:border-teal-800 hover:bg-teal-100 dark:hover:bg-teal-900/50 rounded-lg transition-colors flex items-center justify-center gap-2 whitespace-nowrap cursor-pointer'
      : 'min-h-[40px] px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-lg transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer';

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={() => void install()}
        className={buttonCls}
        title="Archivium als eigenständige App auf diesem Gerät installieren"
      >
        <Download className="w-3.5 h-3.5 shrink-0" />
        <span>App installieren</span>
      </button>
    );
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setShowIOSGuide(true)}
        className={buttonCls}
        title="Anleitung zum Hinzufügen auf den iPhone- oder iPad-Home-Bildschirm"
      >
        <Smartphone className="w-3.5 h-3.5 shrink-0" />
        <span>Als App nutzen</span>
      </button>

      {showIOSGuide && (
        <div
          className="fixed inset-0 z-[70] bg-slate-950/60 flex items-end sm:items-center justify-center sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Archivium auf iPhone oder iPad installieren"
          onClick={() => setShowIOSGuide(false)}
        >
          <div
            className="w-full sm:max-w-sm bg-white dark:bg-slate-900 border-t sm:border border-slate-200 dark:border-slate-800 rounded-t-2xl sm:rounded-xl p-6 pb-safe shadow-xl space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="w-10 h-1 bg-slate-300 dark:bg-slate-700 rounded-full mx-auto sm:hidden" />

            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  Auf iPhone &amp; iPad installieren
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Startet danach im Vollbild ohne Safari-Leiste.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                className="min-h-[40px] min-w-[40px] flex items-center justify-center text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 rounded-lg cursor-pointer"
                aria-label="Schließen"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <ol className="space-y-3 text-sm text-slate-700 dark:text-slate-300">
              <li className="flex items-start gap-3">
                <span className="w-6 h-6 rounded-md bg-teal-50 dark:bg-teal-950/60 text-teal-800 dark:text-teal-300 font-mono text-xs font-semibold flex items-center justify-center shrink-0 mt-0.5">
                  1
                </span>
                <span>
                  Tippen Sie in der Safari-Leiste auf das{' '}
                  <span className="inline-flex items-center gap-1 font-medium text-slate-900 dark:text-slate-100">
                    <Share className="w-3.5 h-3.5 text-teal-700 dark:text-teal-400" />
                    Teilen
                  </span>
                  -Symbol.
                </span>
              </li>
              <li className="flex items-start gap-3">
                <span className="w-6 h-6 rounded-md bg-teal-50 dark:bg-teal-950/60 text-teal-800 dark:text-teal-300 font-mono text-xs font-semibold flex items-center justify-center shrink-0 mt-0.5">
                  2
                </span>
                <span>
                  Wählen Sie{' '}
                  <span className="inline-flex items-center gap-1 font-medium text-slate-900 dark:text-slate-100">
                    <PlusSquare className="w-3.5 h-3.5 text-teal-700 dark:text-teal-400" />
                    Zum Home-Bildschirm
                  </span>
                  .
                </span>
              </li>
              <li className="flex items-start gap-3">
                <span className="w-6 h-6 rounded-md bg-teal-50 dark:bg-teal-950/60 text-teal-800 dark:text-teal-300 font-mono text-xs font-semibold flex items-center justify-center shrink-0 mt-0.5">
                  3
                </span>
                <span>
                  Bestätigen Sie oben rechts mit{' '}
                  <strong className="font-medium text-slate-900 dark:text-slate-100">
                    Hinzufügen
                  </strong>
                  .
                </span>
              </li>
            </ol>

            <button
              type="button"
              onClick={() => setShowIOSGuide(false)}
              className="w-full min-h-[44px] rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-sm font-medium transition-colors cursor-pointer"
            >
              Verstanden
            </button>
          </div>
        </div>
      )}
    </>
  );
}
