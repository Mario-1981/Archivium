import React, { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Download, Lock } from 'lucide-react';
import {
  AnnotationMode,
  GlobalWorkerOptions,
  getDocument,
  type PDFDocumentProxy,
} from 'pdfjs-dist/legacy/build/pdf.mjs';
import pdfWorkerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';

if (typeof window !== 'undefined') {
  try {
    GlobalWorkerOptions.workerSrc = new URL(pdfWorkerUrl, window.location.href).href;
  } catch {
    GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
  }
} else {
  GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
}

interface PdfCanvasPreviewProps {
  data: Uint8Array;
  zoom: number;
  rotation: number;
  fullscreen?: boolean;
  onDownload?: () => void;
}

interface PdfPageCanvasProps {
  pdfDoc: PDFDocumentProxy;
  pageNumber: number;
  containerWidth: number;
  zoom: number;
  rotation: number;
  pageRef: (el: HTMLDivElement | null) => void;
}

function PdfPageCanvas({
  pdfDoc,
  pageNumber,
  containerWidth,
  zoom,
  rotation,
  pageRef,
}: PdfPageCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [rendering, setRendering] = useState(true);
  const [pageError, setPageError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    let activeRenderTask: { cancel: () => void; promise: Promise<void> } | null = null;
    const canvas = canvasRef.current;

    async function renderPage() {
      if (!canvas) return;

      setRendering(true);
      setPageError(null);

      try {
        const page = await pdfDoc.getPage(pageNumber);
        if (cancelled) return;

        const effectiveRotation = ((page.rotate || 0) + rotation) % 360;
        const baseViewport = page.getViewport({ scale: 1, rotation: effectiveRotation });
        const availableWidth = Math.max(240, containerWidth - 24);
        const fitScale = Math.min(2.0, availableWidth / Math.max(1, baseViewport.width));
        const effectiveScale = Math.max(0.25, fitScale * (zoom / 100));
        const viewport = page.getViewport({ scale: effectiveScale, rotation: effectiveRotation });

        // Stay well within iOS Safari / WebKit per-canvas & total GPU memory limits
        const isCompactViewport = typeof window !== 'undefined' && window.innerWidth < 768;
        const maxPixels = isCompactViewport ? 4_200_000 : 12_000_000;
        let dpr = Math.min(window.devicePixelRatio || 1, isCompactViewport ? 2 : 2.25);
        const cssW = Math.max(1, Math.floor(viewport.width));
        const cssH = Math.max(1, Math.floor(viewport.height));
        if (cssW * cssH * dpr * dpr > maxPixels) {
          dpr = Math.max(1, Math.sqrt(maxPixels / Math.max(1, cssW * cssH)));
        }

        canvas.width = Math.max(1, Math.floor(cssW * dpr));
        canvas.height = Math.max(1, Math.floor(cssH * dpr));
        canvas.style.width = `${cssW}px`;
        canvas.style.height = `${cssH}px`;

        const renderTask = page.render({
          canvas,
          viewport,
          transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
          annotationMode: AnnotationMode.ENABLE,
          background: '#ffffff',
        });
        activeRenderTask = renderTask;
        await renderTask.promise;
        if (!cancelled) {
          setRendering(false);
        }
      } catch (err: unknown) {
        if (cancelled) return;
        const name =
          err && typeof err === 'object' && 'name' in err
            ? String((err as { name?: unknown }).name)
            : '';
        if (name === 'RenderingCancelledException') return;
        setPageError(
          err instanceof Error ? err.message : `Seite ${pageNumber} konnte nicht gerendert werden.`
        );
        setRendering(false);
      }
    }

    void renderPage();

    return () => {
      cancelled = true;
      if (activeRenderTask) {
        try {
          activeRenderTask.cancel();
        } catch {
          // ignore cancellation errors
        }
      }
      if (canvas) {
        // Release WebKit / iOS Safari canvas backing memory on unmount/re-render
        canvas.width = 0;
        canvas.height = 0;
      }
    };
  }, [pdfDoc, pageNumber, containerWidth, zoom, rotation]);

  return (
    <div ref={pageRef} className="flex flex-col items-center gap-1.5">
      <div className="relative bg-white shadow-sm border border-slate-200 dark:border-slate-700 rounded overflow-hidden">
        {pageError ? (
          <div className="p-6 text-xs text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/30">
            {pageError}
          </div>
        ) : (
          <canvas ref={canvasRef} className="block bg-white" />
        )}
        {rendering && !pageError && (
          <div className="absolute inset-0 bg-white/60 dark:bg-slate-900/50 flex items-center justify-center">
            <span className="text-[11px] text-slate-600 dark:text-slate-300 font-medium">
              Seite {pageNumber} wird gerendert…
            </span>
          </div>
        )}
      </div>
      <span className="text-[11px] font-mono tabular-nums text-slate-400 dark:text-slate-500">
        Seite {pageNumber}
      </span>
    </div>
  );
}

export function PdfCanvasPreview({
  data,
  zoom,
  rotation,
  fullscreen = false,
  onDownload,
}: PdfCanvasPreviewProps) {
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const pageRefs = useRef<Array<HTMLDivElement | null>>([]);
  const [containerWidth, setContainerWidth] = useState<number>(760);
  const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null);
  const [numPages, setNumPages] = useState<number>(0);
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [loadingDoc, setLoadingDoc] = useState<boolean>(true);
  const [vectorFontMode, setVectorFontMode] = useState<boolean>(false);
  const [docError, setDocError] = useState<{
    type: 'password' | 'generic';
    message: string;
    detail?: string;
  } | null>(null);

  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const updateWidth = () => {
      const next = Math.floor(el.clientWidth);
      if (next > 100) {
        setContainerWidth((prev) => (Math.abs(prev - next) >= 12 ? next : prev));
      }
    };
    updateWidth();
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(updateWidth);
      ro.observe(el);
      return () => ro.disconnect();
    }
    window.addEventListener('resize', updateWidth);
    return () => window.removeEventListener('resize', updateWidth);
  }, []);

  useEffect(() => {
    let cancelled = false;
    let activeTask: ReturnType<typeof getDocument> | null = null;
    const origin = typeof window !== 'undefined' ? window.location.origin : '';

    async function openPdfDocument() {
      setLoadingDoc(true);
      setDocError(null);
      setPdfDoc(null);
      setNumPages(0);
      setCurrentPage(1);
      pageRefs.current = [];

      const loadWithOptions = async (compatMode: boolean): Promise<PDFDocumentProxy> => {
        const task = getDocument({
          data: data.slice(),
          cMapUrl: `${origin}/pdfjs/cmaps/`,
          cMapPacked: true,
          standardFontDataUrl: `${origin}/pdfjs/standard_fonts/`,
          wasmUrl: compatMode ? undefined : `${origin}/pdfjs/wasm/`,
          iccUrl: compatMode ? undefined : `${origin}/pdfjs/iccs/`,
          useSystemFonts: compatMode ? true : !vectorFontMode,
          disableFontFace: compatMode ? true : vectorFontMode,
          useWasm: !compatMode,
        });
        activeTask = task;
        return task.promise;
      };

      try {
        let docProxy: PDFDocumentProxy;
        try {
          docProxy = await loadWithOptions(false);
        } catch (primaryErr: unknown) {
          if (cancelled) return;
          const primaryName =
            primaryErr && typeof primaryErr === 'object' && 'name' in primaryErr
              ? String((primaryErr as { name?: unknown }).name)
              : '';
          const primaryMsg = primaryErr instanceof Error ? primaryErr.message : String(primaryErr || '');
          if (primaryName === 'PasswordException' || /password|encrypted/i.test(primaryMsg)) {
            throw primaryErr;
          }
          // Retry in compatibility mode (e.g. iOS Lockdown Mode / restricted WASM)
          console.warn('[PdfCanvasPreview] Primary load failed, retrying in compatibility mode:', primaryErr);
          if (activeTask) {
            void activeTask.destroy().catch(() => {});
          }
          docProxy = await loadWithOptions(true);
        }

        if (cancelled) {
          void docProxy.cleanup().catch(() => {});
          return;
        }
        setPdfDoc(docProxy);
        setNumPages(docProxy.numPages);
        setLoadingDoc(false);
      } catch (err: unknown) {
        if (cancelled) return;
        const name =
          err && typeof err === 'object' && 'name' in err
            ? String((err as { name?: unknown }).name)
            : '';
        const msg = err instanceof Error ? err.message : String(err || '');
        if (name === 'PasswordException' || /password|encrypted/i.test(msg)) {
          setDocError({
            type: 'password',
            message:
              'Dieses PDF ist noch passwortgeschützt und kann erst nach dem Entsperren in der Vorschau angezeigt werden.',
          });
        } else {
          console.error('[PdfCanvasPreview] PDF render error:', err);
          setDocError({
            type: 'generic',
            message:
              'Die PDF-Datei konnte in der integrierten Vorschau nicht gerendert werden. Sie können das Dokument direkt herunterladen.',
            detail: msg ? msg.slice(0, 180) : undefined,
          });
        }
        setLoadingDoc(false);
      }
    }

    void openPdfDocument();

    return () => {
      cancelled = true;
      if (activeTask) {
        void activeTask.destroy().catch(() => {});
      }
    };
  }, [data, vectorFontMode]);

  function jumpToPage(target: number) {
    const clamped = Math.max(1, Math.min(numPages, target));
    setCurrentPage(clamped);
    const el = pageRefs.current[clamped - 1];
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  function handleScroll() {
    const container = scrollContainerRef.current;
    if (!container || numPages <= 1) return;
    const containerTop = container.getBoundingClientRect().top;
    let closestPage = 1;
    let closestDist = Number.POSITIVE_INFINITY;
    for (let i = 0; i < numPages; i++) {
      const el = pageRefs.current[i];
      if (!el) continue;
      const dist = Math.abs(el.getBoundingClientRect().top - containerTop - 16);
      if (dist < closestDist) {
        closestDist = dist;
        closestPage = i + 1;
      }
    }
    setCurrentPage(closestPage);
  }

  return (
    <div className="rounded-xl overflow-hidden border border-slate-200 dark:border-slate-800 bg-slate-100 dark:bg-slate-950 flex flex-col">
      {numPages > 0 && (
        <div className="px-3 py-1.5 bg-white/90 dark:bg-slate-900/90 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2 text-xs">
          <span className="text-slate-500 dark:text-slate-400">
            {numPages === 1 ? '1 Seite' : `${numPages} Seiten`}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setVectorFontMode((v) => !v)}
              title="Schaltet auf direkte Vektor-Schriftdarstellung um, falls einzelne Schriften in der Vorschau fehlen."
              className={`px-2 py-0.5 rounded border text-[11px] transition-colors cursor-pointer ${
                vectorFontMode
                  ? 'bg-teal-700 text-white border-teal-700'
                  : 'text-slate-600 dark:text-slate-300 border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              Vektor-Schriften
            </button>
            {numPages > 1 && (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={currentPage <= 1}
                  onClick={() => jumpToPage(currentPage - 1)}
                  className="p-1 rounded hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 text-slate-700 dark:text-slate-200 cursor-pointer"
                  aria-label="Vorherige Seite"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                </button>
                <span className="px-2 font-mono tabular-nums text-[11px] text-slate-700 dark:text-slate-300">
                  {currentPage} / {numPages}
                </span>
                <button
                  type="button"
                  disabled={currentPage >= numPages}
                  onClick={() => jumpToPage(currentPage + 1)}
                  className="p-1 rounded hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 text-slate-700 dark:text-slate-200 cursor-pointer"
                  aria-label="Nächste Seite"
                >
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      <div
        ref={scrollContainerRef}
        onScroll={handleScroll}
        className={`w-full overflow-auto p-4 space-y-5 ${
          fullscreen ? 'h-[76vh]' : 'h-[66vh]'
        }`}
      >
        {loadingDoc ? (
          <div className="h-full flex items-center justify-center text-xs text-slate-500 dark:text-slate-400">
            PDF-Seiten werden vorbereitet…
          </div>
        ) : docError ? (
          <div className="h-full flex items-center justify-center p-4">
            <div className="max-w-md text-center space-y-3 p-6 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
              {docError.type === 'password' && (
                <Lock className="w-7 h-7 text-amber-600 dark:text-amber-400 mx-auto" />
              )}
              <p className="text-sm text-slate-700 dark:text-slate-200">{docError.message}</p>
              {docError.detail && (
                <p className="text-[11px] font-mono text-slate-500 dark:text-slate-400 break-words">
                  {docError.detail}
                </p>
              )}
              {onDownload && (
                <button
                  type="button"
                  onClick={onDownload}
                  className="px-3.5 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  PDF herunterladen
                </button>
              )}
            </div>
          </div>
        ) : pdfDoc ? (
          Array.from({ length: numPages }, (_, idx) => (
            <PdfPageCanvas
              key={idx + 1}
              pdfDoc={pdfDoc}
              pageNumber={idx + 1}
              containerWidth={containerWidth}
              zoom={zoom}
              rotation={rotation}
              pageRef={(el) => {
                pageRefs.current[idx] = el;
              }}
            />
          ))
        ) : null}
      </div>
    </div>
  );
}
