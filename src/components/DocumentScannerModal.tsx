import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Camera,
  Check,
  ChevronLeft,
  ChevronRight,
  Crop,
  Image as ImageIcon,
  Loader2,
  Maximize2,
  Plus,
  RotateCw,
  ScanLine,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import {
  DEFAULT_QUAD,
  FULL_FRAME_QUAD,
  buildScannedPdfFile,
  canvasToJpegBlob,
  clamp01,
  createScaledJpegBase64,
  detectDocumentQuad,
  loadImageFileToCanvas,
  orderQuadPoints,
  rotateImageBlob90,
  warpDocumentPerspective,
  type ScanFilterMode,
  type ScanPoint,
  type ScanQuad,
  type ScanRotation,
} from '../lib/documentScanner';

export interface ScanCompletePayload {
  file: File;
  suggestedTitle: string | null;
  pageCount: number;
  pageBlobs: Blob[];
}

interface DocumentScannerModalProps {
  aiEnabled: boolean;
  initialPages?: Blob[] | null;
  initialSuggestedTitle?: string | null;
  onClose: () => void;
  onComplete: (result: ScanCompletePayload) => void;
}

interface ScannedPageItem {
  id: string;
  previewUrl: string;
  blob: Blob;
  filter: ScanFilterMode;
  rotation: ScanRotation;
}

interface LlmScanDetectResponse {
  documentDetected: boolean;
  corners: ScanQuad | null;
  rotation: ScanRotation;
  suggestedFilter: ScanFilterMode;
  suggestedTitle: string | null;
  notes: string;
  provider: string;
  model: string;
}

const FILTER_OPTIONS: Array<{ key: ScanFilterMode; label: string }> = [
  { key: 'enhanced', label: 'Optimiert' },
  { key: 'color', label: 'Farbe' },
  { key: 'grayscale', label: 'Graustufen' },
  { key: 'bw', label: 'S/W (OCR)' },
];

export function DocumentScannerModal({
  aiEnabled,
  initialPages,
  initialSuggestedTitle,
  onClose,
  onComplete,
}: DocumentScannerModalProps) {
  const [step, setStep] = useState<'capture' | 'detecting' | 'crop' | 'review'>('capture');

  // Camera viewfinder state
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);

  // Optional LLM scan assistance toggle (defaults to enabled when AI is configured)
  const [useAiAssist, setUseAiAssist] = useState<boolean>(aiEnabled);
  const [aiBusy, setAiBusy] = useState(false);
  const [detectStageText, setDetectStageText] = useState<string>('Dokument wird erkannt…');
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const detectJobRef = useRef(0);

  // Active captured frame (kept for lossless filter/crop adjustments on the most recent page)
  const sourceCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const [capturedImageUrl, setCapturedImageUrl] = useState<string | null>(null);
  const capturedImageUrlRef = useRef<string | null>(null);
  const [quad, setQuad] = useState<ScanQuad>(DEFAULT_QUAD);
  const [rotation, setRotation] = useState<ScanRotation>(0);
  const [filter, setFilter] = useState<ScanFilterMode>('enhanced');
  const [suggestedTitle, setSuggestedTitle] = useState<string | null>(
    initialSuggestedTitle ?? null
  );

  // Dragging corner state (manual crop)
  const cropStageRef = useRef<HTMLDivElement | null>(null);
  const [draggingCorner, setDraggingCorner] = useState<number | null>(null);

  // Unified multi-page stack
  const [pages, setPages] = useState<ScannedPageItem[]>(() =>
    (initialPages ?? []).map((blob, idx) => ({
      id: `init-${Date.now()}-${idx}`,
      previewUrl: URL.createObjectURL(blob),
      blob,
      filter: 'enhanced',
      rotation: 0,
    }))
  );
  const pagesRef = useRef<ScannedPageItem[]>(pages);
  pagesRef.current = pages;

  const [activePageId, setActivePageId] = useState<string | null>(() =>
    pages.length > 0 ? pages[pages.length - 1].id : null
  );
  const [editablePageId, setEditablePageId] = useState<string | null>(null);
  const editablePageIdRef = useRef<string | null>(null);
  editablePageIdRef.current = editablePageId;

  const [warping, setWarping] = useState(false);
  const [outputFormat, setOutputFormat] = useState<'pdf' | 'jpg'>('pdf');
  const [finishing, setFinishing] = useState(false);

  const activePageIndex = pages.findIndex((p) => p.id === activePageId);
  const activePage = activePageIndex >= 0 ? pages[activePageIndex] : pages[pages.length - 1] ?? null;
  const effectiveActiveIndex = activePage ? pages.findIndex((p) => p.id === activePage.id) : -1;
  const isEditingActivePageSource = Boolean(
    activePage && editablePageId && activePage.id === editablePageId && sourceCanvasRef.current
  );

  const stopCamera = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    setCameraActive(false);
  }, []);

  const startCamera = useCallback(async () => {
    stopCamera();
    setCameraError(null);
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setCameraError(
        'Direkter Kamera-Stream wird von diesem Browser oder Kontext nicht unterstützt — nutzen Sie die Systemkamera oder Fotoauswahl.'
      );
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1920 },
          height: { ideal: 1080 },
        },
        audio: false,
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play().catch(() => {});
      }
      setCameraActive(true);
    } catch {
      setCameraError(
        'Kamerazugriff nicht erteilt oder keine Rückkamera gefunden — Sie können stattdessen direkt die Systemkamera oder ein Foto öffnen.'
      );
    }
  }, [stopCamera]);

  // Start / stop live camera when entering/leaving capture step
  useEffect(() => {
    if (step === 'capture') {
      void startCamera();
    } else {
      stopCamera();
    }
    return () => {
      stopCamera();
    };
  }, [step, startCamera, stopCamera]);

  // Cleanup all object URLs on unmount
  useEffect(() => {
    return () => {
      detectJobRef.current += 1;
      if (capturedImageUrlRef.current) {
        URL.revokeObjectURL(capturedImageUrlRef.current);
      }
      pagesRef.current.forEach((p) => URL.revokeObjectURL(p.previewUrl));
    };
  }, []);

  const setCapturedUrlSafe = useCallback((nextUrl: string | null) => {
    if (capturedImageUrlRef.current && capturedImageUrlRef.current !== nextUrl) {
      URL.revokeObjectURL(capturedImageUrlRef.current);
    }
    capturedImageUrlRef.current = nextUrl;
    setCapturedImageUrl(nextUrl);
  }, []);

  const renderWarpedPreview = useCallback(
    async (
      targetQuad: ScanQuad,
      nextFilter: ScanFilterMode,
      nextRotation: ScanRotation,
      targetPageId?: string | null
    ) => {
      const src = sourceCanvasRef.current;
      if (!src) return;
      setWarping(true);
      setError(null);
      try {
        // Yield a frame so spinner renders smoothly on mobile Safari
        await new Promise((r) => window.setTimeout(r, 16));
        const warped = warpDocumentPerspective(src, targetQuad, nextFilter, nextRotation, 2000);
        const blob = await canvasToJpegBlob(warped, 0.9);
        const url = URL.createObjectURL(blob);

        const existingId = targetPageId ?? editablePageIdRef.current;
        if (existingId && pagesRef.current.some((p) => p.id === existingId)) {
          setPages((prev) =>
            prev.map((p) => {
              if (p.id !== existingId) return p;
              URL.revokeObjectURL(p.previewUrl);
              return {
                ...p,
                previewUrl: url,
                blob,
                filter: nextFilter,
                rotation: nextRotation,
              };
            })
          );
          setActivePageId(existingId);
          setEditablePageId(existingId);
        } else {
          const newId = `page-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
          const newItem: ScannedPageItem = {
            id: newId,
            previewUrl: url,
            blob,
            filter: nextFilter,
            rotation: nextRotation,
          };
          setPages((prev) => [...prev, newItem]);
          setActivePageId(newId);
          setEditablePageId(newId);
        }
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : 'Zuschnitt fehlgeschlagen.');
      } finally {
        setWarping(false);
      }
    },
    []
  );

  const requestLlmDetection = useCallback(
    async (
      canvas: HTMLCanvasElement
    ): Promise<{ res: LlmScanDetectResponse | null; errorMsg: string | null }> => {
      if (!aiEnabled) return { res: null, errorMsg: null };
      setAiBusy(true);
      try {
        const previewDataUrl = createScaledJpegBase64(canvas, 1024, 0.82);
        const res = await apiRequest<LlmScanDetectResponse>('/api/v1/documents/scan-detect', {
          method: 'POST',
          body: JSON.stringify({
            imageBase64: previewDataUrl,
            mimeType: 'image/jpeg',
          }),
        });
        return { res, errorMsg: null };
      } catch (err: unknown) {
        return {
          res: null,
          errorMsg: err instanceof Error ? err.message : 'Vision-LLM nicht verfügbar.',
        };
      } finally {
        setAiBusy(false);
      }
    },
    [aiEnabled]
  );

  const runLlmRefinementInCrop = useCallback(
    async (canvas: HTMLCanvasElement) => {
      if (!aiEnabled) return;
      setError(null);
      setStatusMessage('KI-Erkennung prüft Dokumentkanten & Ausrichtung…');
      const { res, errorMsg } = await requestLlmDetection(canvas);
      if (res && res.corners) {
        const ordered = orderQuadPoints(res.corners);
        const nextRot: ScanRotation =
          res.rotation === 90 || res.rotation === 180 || res.rotation === 270
            ? res.rotation
            : rotation;
        const nextFilter: ScanFilterMode = res.suggestedFilter || filter;
        setQuad(ordered);
        setRotation(nextRot);
        setFilter(nextFilter);
        if (res.suggestedTitle && !suggestedTitle) {
          setSuggestedTitle(res.suggestedTitle);
        }
        setStatusMessage(`KI-Erkennung (${res.model}): ${res.notes}`);
      } else {
        setStatusMessage(
          errorMsg
            ? `KI-Erkennung nicht erfolgreich (${errorMsg}) — bitte Ecken von Hand anpassen.`
            : 'KI konnte keine eindeutigen Kanten erkennen — bitte Ecken von Hand anpassen.'
        );
      }
    },
    [aiEnabled, filter, requestLlmDetection, rotation, suggestedTitle]
  );

  /**
   * Capture-first pipeline:
   * 1. Photo is taken cleanly without premature live detection.
   * 2. Try normal local CV detection.
   * 3. If AI assistance is enabled, run Vision-LLM (either to refine local CV or recover when local CV failed).
   * 4. If either local CV or AI succeeded -> auto-crop & jump straight to review.
   * 5. Last resort: ONLY if neither local CV nor AI detected the document -> open manual corner cropping.
   */
  const ingestCapturedCanvas = useCallback(
    async (canvas: HTMLCanvasElement) => {
      stopCamera();
      const jobId = ++detectJobRef.current;
      setError(null);
      setStatusMessage(null);
      setRotation(0);
      setFilter('enhanced');
      setEditablePageId(null);
      editablePageIdRef.current = null;
      sourceCanvasRef.current = canvas;

      const blob = await canvasToJpegBlob(canvas, 0.92);
      if (jobId !== detectJobRef.current) return;
      const nextUrl = URL.createObjectURL(blob);
      setCapturedUrlSafe(nextUrl);

      const pageNumber = pagesRef.current.length + 1;
      setDetectStageText(`Seite ${pageNumber} wird automatisch erkannt…`);
      setStep('detecting');
      await new Promise((r) => window.setTimeout(r, 40));
      if (jobId !== detectJobRef.current) return;

      // Stage 1: Normal local CV detection
      const cvResult = detectDocumentQuad(canvas);
      let finalQuad: ScanQuad = cvResult.quad;
      let finalRotation: ScanRotation = 0;
      let finalFilter: ScanFilterMode = 'enhanced';
      let finalDetected = cvResult.detected;
      let detectionNote = cvResult.detected
        ? `Seite ${pageNumber} automatisch erkannt und zugeschnitten.`
        : '';

      // Stage 2: Optional Vision-LLM detection / refinement
      if (aiEnabled && useAiAssist) {
        setDetectStageText(
          cvResult.detected
            ? `KI verfeinert Zuschnitt für Seite ${pageNumber}…`
            : `Normale Erkennung unsicher — KI prüft Seite ${pageNumber}…`
        );
        const { res, errorMsg } = await requestLlmDetection(canvas);
        if (jobId !== detectJobRef.current) return;

        if (res && res.corners) {
          finalQuad = orderQuadPoints(res.corners);
          if (res.rotation === 90 || res.rotation === 180 || res.rotation === 270) {
            finalRotation = res.rotation;
          }
          if (res.suggestedFilter) {
            finalFilter = res.suggestedFilter;
          }
          if (res.suggestedTitle && !suggestedTitle) {
            setSuggestedTitle(res.suggestedTitle);
          }
          finalDetected = true;
          detectionNote = `Seite ${pageNumber} automatisch per KI erkannt & zugeschnitten (${res.model}).`;
        } else if (cvResult.detected) {
          detectionNote = `Seite ${pageNumber} lokal automatisch erkannt und zugeschnitten.`;
        } else {
          detectionNote = errorMsg
            ? `Weder normale noch KI-Erkennung erfolgreich (${errorMsg}) — bitte Ecken händisch anpassen.`
            : 'Dokument konnte weder normal noch per KI erkannt werden — bitte Ecken händisch anpassen.';
        }
      } else if (!cvResult.detected) {
        detectionNote =
          'Dokument konnte nicht automatisch erkannt werden — bitte Ecken händisch anpassen.';
      }

      if (jobId !== detectJobRef.current) return;

      setQuad(finalQuad);
      setRotation(finalRotation);
      setFilter(finalFilter);
      setStatusMessage(detectionNote);

      if (finalDetected) {
        setStep('review');
        await renderWarpedPreview(finalQuad, finalFilter, finalRotation, null);
      } else {
        setStep('crop');
      }
    },
    [
      aiEnabled,
      renderWarpedPreview,
      requestLlmDetection,
      setCapturedUrlSafe,
      stopCamera,
      suggestedTitle,
      useAiAssist,
    ]
  );

  async function handleLiveShutter() {
    const video = videoRef.current;
    if (!video || !video.videoWidth || !video.videoHeight) return;
    const canvas = document.createElement('canvas');
    const maxDim = 2400;
    const scale = Math.min(1, maxDim / Math.max(video.videoWidth, video.videoHeight));
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    await ingestCapturedCanvas(canvas);
  }

  async function handleFileInput(e: React.ChangeEvent<HTMLInputElement>) {
    const fileList = e.target.files ? Array.from(e.target.files) : [];
    e.target.value = '';
    if (fileList.length === 0) return;

    setError(null);

    if (fileList.length === 1) {
      try {
        const canvas = await loadImageFileToCanvas(fileList[0], 2400);
        await ingestCapturedCanvas(canvas);
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : 'Foto konnte nicht geladen werden.');
      }
      return;
    }

    // Batch import multiple selected photos directly into the multi-page stack
    stopCamera();
    const jobId = ++detectJobRef.current;
    setEditablePageId(null);
    editablePageIdRef.current = null;
    sourceCanvasRef.current = null;
    setCapturedUrlSafe(null);
    setStep('detecting');

    const addedItems: ScannedPageItem[] = [];
    try {
      for (let i = 0; i < fileList.length; i++) {
        if (jobId !== detectJobRef.current) return;
        setDetectStageText(`Seite ${i + 1} von ${fileList.length} wird zugeschnitten…`);
        const canvas = await loadImageFileToCanvas(fileList[i], 2400);
        if (jobId !== detectJobRef.current) return;
        const cvResult = detectDocumentQuad(canvas);
        const targetQuad = cvResult.detected ? cvResult.quad : FULL_FRAME_QUAD;
        const warped = warpDocumentPerspective(canvas, targetQuad, 'enhanced', 0, 2000);
        const blob = await canvasToJpegBlob(warped, 0.9);
        const url = URL.createObjectURL(blob);
        addedItems.push({
          id: `batch-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 6)}`,
          previewUrl: url,
          blob,
          filter: 'enhanced',
          rotation: 0,
        });
      }

      if (jobId !== detectJobRef.current) {
        addedItems.forEach((p) => URL.revokeObjectURL(p.previewUrl));
        return;
      }

      setPages((prev) => [...prev, ...addedItems]);
      const lastAdded = addedItems[addedItems.length - 1];
      if (lastAdded) {
        setActivePageId(lastAdded.id);
      }
      setStatusMessage(
        `${addedItems.length} Seiten hinzugefügt — Sie können weitere Seiten scannen oder direkt als PDF übernehmen.`
      );
      setStep('review');
    } catch (err: unknown) {
      addedItems.forEach((p) => URL.revokeObjectURL(p.previewUrl));
      setError(err instanceof Error ? err.message : 'Fotos konnten nicht geladen werden.');
      setStep(pagesRef.current.length > 0 ? 'review' : 'capture');
    }
  }

  async function handleConfirmCrop() {
    setStep('review');
    await renderWarpedPreview(quad, filter, rotation, editablePageIdRef.current);
  }

  async function handleFilterChange(nextFilter: ScanFilterMode) {
    if (!isEditingActivePageSource) return;
    setFilter(nextFilter);
    await renderWarpedPreview(quad, nextFilter, rotation, editablePageIdRef.current);
  }

  async function handleRotateReview() {
    if (!activePage) return;
    if (isEditingActivePageSource) {
      const nextRot = ((rotation + 90) % 360) as ScanRotation;
      setRotation(nextRot);
      await renderWarpedPreview(quad, filter, nextRot, activePage.id);
      return;
    }

    // Rotate an earlier saved page directly from its JPEG blob
    setWarping(true);
    setError(null);
    try {
      const rotatedBlob = await rotateImageBlob90(activePage.blob, 0.9);
      const nextUrl = URL.createObjectURL(rotatedBlob);
      const targetId = activePage.id;
      setPages((prev) =>
        prev.map((p) => {
          if (p.id !== targetId) return p;
          URL.revokeObjectURL(p.previewUrl);
          return {
            ...p,
            blob: rotatedBlob,
            previewUrl: nextUrl,
            rotation: ((p.rotation + 90) % 360) as ScanRotation,
          };
        })
      );
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Seite konnte nicht gedreht werden.');
    } finally {
      setWarping(false);
    }
  }

  function handleAddAnotherPage() {
    setEditablePageId(null);
    editablePageIdRef.current = null;
    sourceCanvasRef.current = null;
    setCapturedUrlSafe(null);
    setStatusMessage(null);
    setError(null);
    setStep('capture');
  }

  function handleRemovePage(id: string) {
    const idx = pagesRef.current.findIndex((p) => p.id === id);
    if (idx < 0) return;

    const target = pagesRef.current[idx];
    URL.revokeObjectURL(target.previewUrl);
    const remaining = pagesRef.current.filter((p) => p.id !== id);
    setPages(remaining);

    if (editablePageIdRef.current === id) {
      setEditablePageId(null);
      editablePageIdRef.current = null;
      sourceCanvasRef.current = null;
      setCapturedUrlSafe(null);
    }

    if (remaining.length === 0) {
      setActivePageId(null);
      setStatusMessage(null);
      setStep('capture');
    } else if (activePage?.id === id) {
      const nextIdx = Math.min(idx, remaining.length - 1);
      setActivePageId(remaining[nextIdx].id);
    }
  }

  function handleMovePage(id: string, direction: -1 | 1) {
    setPages((prev) => {
      const idx = prev.findIndex((p) => p.id === id);
      const nextIdx = idx + direction;
      if (idx < 0 || nextIdx < 0 || nextIdx >= prev.length) return prev;
      const copy = [...prev];
      const [moved] = copy.splice(idx, 1);
      copy.splice(nextIdx, 0, moved);
      return copy;
    });
  }

  function handleRetakeActivePage() {
    if (activePage) {
      handleRemovePage(activePage.id);
    }
    setEditablePageId(null);
    editablePageIdRef.current = null;
    sourceCanvasRef.current = null;
    setCapturedUrlSafe(null);
    setStatusMessage(null);
    setStep('capture');
  }

  async function handleFinishScan() {
    const currentPages = pagesRef.current;
    if (currentPages.length === 0) return;

    setFinishing(true);
    setError(null);
    try {
      const allBlobs = currentPages.map((p) => p.blob);
      let finalFile: File;
      if (allBlobs.length === 1 && outputFormat === 'jpg') {
        const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
        finalFile = new File([allBlobs[0]], `scan-${stamp}.jpg`, { type: 'image/jpeg' });
      } else {
        finalFile = await buildScannedPdfFile(allBlobs, suggestedTitle);
      }
      stopCamera();
      onComplete({
        file: finalFile,
        suggestedTitle,
        pageCount: allBlobs.length,
        pageBlobs: allBlobs,
      });
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Scan konnte nicht finalisiert werden.');
    } finally {
      setFinishing(false);
    }
  }

  // Pointer drag handlers for 4 interactive corner handles
  function updateCornerFromPointer(cornerIndex: number, clientX: number, clientY: number) {
    const stage = cropStageRef.current;
    if (!stage) return;
    const rect = stage.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const nx = clamp01((clientX - rect.left) / rect.width, 0.005, 0.995);
    const ny = clamp01((clientY - rect.top) / rect.height, 0.005, 0.995);
    setQuad((prev) => {
      const next = [...prev] as ScanQuad;
      next[cornerIndex] = { x: nx, y: ny };
      return next;
    });
  }

  const totalPageCount = pages.length;

  return (
    <div
      className="fixed inset-0 z-[65] bg-slate-950 text-slate-100 flex flex-col pt-safe pb-safe select-none"
      role="dialog"
      aria-modal="true"
      aria-label="Dokument-Scanner"
    >
      {/* Top Scanner Bar */}
      <header className="h-14 px-4 border-b border-slate-800/90 flex items-center justify-between gap-3 shrink-0 bg-slate-950/95">
        <div className="flex items-center gap-2.5 min-w-0">
          <ScanLine className="w-5 h-5 text-teal-400 shrink-0" />
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-white truncate">
              {step === 'capture'
                ? totalPageCount > 0
                  ? `Seite ${totalPageCount + 1} aufnehmen`
                  : 'Dokument scannen'
                : step === 'detecting'
                  ? 'Dokument wird erkannt…'
                  : step === 'crop'
                    ? `Seite ${editablePageId ? Math.max(1, effectiveActiveIndex + 1) : totalPageCount + 1} zuschneiden`
                    : totalPageCount > 1
                      ? `Seite ${effectiveActiveIndex + 1} von ${totalPageCount}`
                      : 'Scan-Vorschau'}
            </h2>
            {totalPageCount > 0 && (
              <p className="text-[11px] text-teal-400 font-mono tabular-nums">
                {totalPageCount} Seite{totalPageCount === 1 ? '' : 'n'} im Dokument
              </p>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {aiEnabled && (
            <button
              type="button"
              onClick={() => setUseAiAssist((v) => !v)}
              className={`min-h-[38px] px-2.5 py-1.5 rounded-lg text-xs font-medium border transition-colors flex items-center gap-1.5 whitespace-nowrap cursor-pointer ${
                useAiAssist
                  ? 'bg-teal-950/80 border-teal-500/70 text-teal-300'
                  : 'bg-slate-900 border-slate-700 text-slate-400 hover:text-slate-200'
              }`}
              title="Optionales Vision-LLM zur automatischen Kanten-, Drehungs- und Filtererkennung"
            >
              <Sparkles className="w-3.5 h-3.5 shrink-0" />
              <span>KI-Hilfe {useAiAssist ? 'An' : 'Aus'}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              stopCamera();
              onClose();
            }}
            className="min-h-[44px] min-w-[44px] -mr-2 flex items-center justify-center text-slate-400 hover:text-white rounded-lg cursor-pointer"
            aria-label="Scanner schließen"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
      </header>

      {/* Main Viewport Area */}
      <div className="flex-1 min-h-0 relative flex flex-col items-center justify-center overflow-hidden bg-black">
        {error && (
          <div className="absolute top-3 left-3 right-3 z-20 p-3 rounded-lg bg-red-950/90 border border-red-800 text-xs text-red-200 flex items-center justify-between gap-2">
            <span>{error}</span>
            <button
              type="button"
              onClick={() => setError(null)}
              className="p-1 text-red-300 hover:text-white cursor-pointer"
              aria-label="Hinweis schließen"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {step === 'capture' && (
          <div className="relative w-full h-full flex flex-col items-center justify-center">
            <div className="relative flex-1 min-h-0 w-full flex items-center justify-center">
              <video
                ref={videoRef}
                playsInline
                muted
                autoPlay
                className={`w-full h-full object-contain ${cameraActive ? 'opacity-100' : 'opacity-0'}`}
              />

              {cameraActive && (
                <div className="absolute top-3 left-1/2 -translate-x-1/2 px-3 py-1.5 rounded-lg bg-slate-950/80 backdrop-blur-sm border border-slate-800 text-xs text-slate-200 whitespace-nowrap max-w-[92%] truncate">
                  {totalPageCount > 0
                    ? `Seite ${totalPageCount + 1} ins Bild halten (${totalPageCount} ${totalPageCount === 1 ? 'Seite' : 'Seiten'} erfasst)`
                    : 'Dokument ins Bild halten und Foto aufnehmen'}
                </div>
              )}

              {!cameraActive && (
                <div className="absolute inset-0 flex flex-col items-center justify-center p-6 text-center max-w-sm mx-auto space-y-4">
                  <div className="w-14 h-14 rounded-2xl bg-slate-900 border border-slate-800 flex items-center justify-center">
                    <Camera className="w-7 h-7 text-teal-400" />
                  </div>
                  <div className="space-y-1.5">
                    <h3 className="text-base font-semibold text-white">
                      {totalPageCount > 0
                        ? `Seite ${totalPageCount + 1} fotografieren oder wählen`
                        : 'Dokument fotografieren oder auswählen'}
                    </h3>
                    <p className="text-xs text-slate-400 leading-relaxed">
                      {cameraError ||
                        'Live-Kamera wird gestartet… Alternativ können Sie sofort die Systemkamera oder ein oder mehrere Fotos öffnen.'}
                    </p>
                  </div>
                  <div className="flex flex-col w-full gap-2.5 pt-1">
                    <label className="w-full min-h-[48px] px-4 py-3 rounded-xl bg-teal-600 hover:bg-teal-500 text-white text-sm font-medium flex items-center justify-center gap-2 cursor-pointer transition-colors">
                      <input
                        type="file"
                        accept="image/*"
                        capture="environment"
                        onChange={(e) => void handleFileInput(e)}
                        className="hidden"
                      />
                      <Camera className="w-4 h-4" />
                      <span>
                        {totalPageCount > 0
                          ? `Seite ${totalPageCount + 1} mit Systemkamera aufnehmen`
                          : 'Systemkamera öffnen'}
                      </span>
                    </label>
                    <label className="w-full min-h-[44px] px-4 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-200 text-sm font-medium flex items-center justify-center gap-2 cursor-pointer transition-colors">
                      <input
                        type="file"
                        accept="image/*"
                        multiple
                        onChange={(e) => void handleFileInput(e)}
                        className="hidden"
                      />
                      <ImageIcon className="w-4 h-4" />
                      <span>Foto(s) aus Mediathek wählen</span>
                    </label>
                    {totalPageCount > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          setActivePageId(pages[pages.length - 1].id);
                          setStep('review');
                        }}
                        className="w-full min-h-[42px] px-4 py-2 rounded-xl bg-slate-900/90 hover:bg-slate-800 border border-teal-700/70 text-teal-300 text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                      >
                        <Check className="w-3.5 h-3.5" />
                        <span>
                          Zur Vorschau ({totalPageCount}{' '}
                          {totalPageCount === 1 ? 'Seite' : 'Seiten'})
                        </span>
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Already captured pages preview bar inside capture mode */}
            {totalPageCount > 0 && (
              <div className="w-full px-3 py-2 bg-slate-950/90 border-t border-slate-800/80 flex items-center gap-2 overflow-x-auto shrink-0">
                <span className="text-[11px] font-medium text-slate-400 shrink-0 pr-1">
                  Erfasst:
                </span>
                {pages.map((p, idx) => (
                  <div
                    key={p.id}
                    className="relative shrink-0 w-10 h-13 rounded-md overflow-hidden border border-slate-700 bg-slate-900"
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setActivePageId(p.id);
                        setStep('review');
                      }}
                      className="w-full h-full block cursor-pointer"
                      title={`Seite ${idx + 1} ansehen`}
                    >
                      <img
                        src={p.previewUrl}
                        alt={`Seite ${idx + 1}`}
                        className="w-full h-full object-cover"
                      />
                    </button>
                    <span className="absolute bottom-0.5 left-0.5 px-1 rounded bg-slate-950/85 text-[9px] font-mono text-white pointer-events-none">
                      {idx + 1}
                    </span>
                    <button
                      type="button"
                      onClick={() => handleRemovePage(p.id)}
                      className="absolute top-0.5 right-0.5 p-0.5 rounded bg-slate-950/85 text-slate-300 hover:text-red-400 cursor-pointer"
                      aria-label={`Seite ${idx + 1} entfernen`}
                    >
                      <Trash2 className="w-2.5 h-2.5" />
                    </button>
                  </div>
                ))}
                <div className="shrink-0 w-10 h-13 rounded-md border border-dashed border-teal-500/70 bg-teal-950/30 flex flex-col items-center justify-center text-[10px] font-mono text-teal-300">
                  <Plus className="w-3 h-3" />
                  <span>{totalPageCount + 1}</span>
                </div>
              </div>
            )}
          </div>
        )}

        {step === 'detecting' && (
          <div className="w-full h-full flex flex-col items-center justify-center p-4 gap-4 relative">
            {capturedImageUrl && (
              <img
                src={capturedImageUrl}
                alt="Aufgenommenes Foto"
                className="max-w-full max-h-[64dvh] object-contain rounded-lg opacity-45"
              />
            )}
            <div className="absolute inset-0 flex items-center justify-center p-4">
              <div className="px-5 py-4 rounded-2xl bg-slate-950/90 backdrop-blur-md border border-slate-700/80 shadow-2xl flex flex-col items-center gap-2.5 text-center max-w-xs">
                <Loader2 className="w-7 h-7 text-teal-400 animate-spin" />
                <p className="text-sm font-medium text-white">{detectStageText}</p>
                <p className="text-xs text-slate-400">
                  {aiEnabled && useAiAssist
                    ? 'Normale Erkennung + optionale KI-Erkennung'
                    : 'Automatische Kantenerkennung'}
                </p>
              </div>
            </div>
          </div>
        )}

        {step === 'crop' && capturedImageUrl && (
          <div className="w-full h-full flex flex-col items-center justify-center p-3 sm:p-5 gap-3">
            {statusMessage && (
              <div className="max-w-xl w-full px-3.5 py-2 rounded-lg bg-slate-900/90 border border-slate-800 text-xs text-slate-200 flex items-center gap-2">
                {aiBusy && <Loader2 className="w-3.5 h-3.5 text-teal-400 animate-spin shrink-0" />}
                <span className="truncate">{statusMessage}</span>
              </div>
            )}

            <div className="flex-1 min-h-0 w-full flex items-center justify-center">
              <div
                ref={cropStageRef}
                className="relative inline-block max-w-full max-h-full touch-none"
                style={{ touchAction: 'none' }}
              >
                <img
                  src={capturedImageUrl}
                  alt="Aufgenommenes Dokument"
                  draggable={false}
                  className="block max-w-full max-h-[64dvh] sm:max-h-[68dvh] w-auto h-auto rounded-lg select-none pointer-events-none"
                />

                {/* Dimmed outside area + quad outline */}
                <svg
                  viewBox="0 0 100 100"
                  preserveAspectRatio="none"
                  className="absolute inset-0 w-full h-full pointer-events-none rounded-lg"
                >
                  <path
                    fillRule="evenodd"
                    fill="rgba(2, 6, 23, 0.55)"
                    d={`M0,0 H100 V100 H0 Z M${quad[0].x * 100},${quad[0].y * 100} L${quad[1].x * 100},${quad[1].y * 100} L${quad[2].x * 100},${quad[2].y * 100} L${quad[3].x * 100},${quad[3].y * 100} Z`}
                  />
                  <polygon
                    points={quad.map((p) => `${p.x * 100},${p.y * 100}`).join(' ')}
                    fill="none"
                    stroke="#2dd4bf"
                    strokeWidth="0.65"
                  />
                </svg>

                {/* 4 Touch-Friendly Draggable Corner Handles (>= 44x44px hitboxes) */}
                {quad.map((pt: ScanPoint, idx: number) => (
                  <button
                    key={idx}
                    type="button"
                    aria-label={`Ecke ${idx + 1} verschieben`}
                    onPointerDown={(e) => {
                      e.currentTarget.setPointerCapture(e.pointerId);
                      setDraggingCorner(idx);
                      updateCornerFromPointer(idx, e.clientX, e.clientY);
                    }}
                    onPointerMove={(e) => {
                      if (draggingCorner !== idx) return;
                      updateCornerFromPointer(idx, e.clientX, e.clientY);
                    }}
                    onPointerUp={(e) => {
                      if (draggingCorner === idx) {
                        setDraggingCorner(null);
                        try {
                          e.currentTarget.releasePointerCapture(e.pointerId);
                        } catch {
                          // ignore release error
                        }
                      }
                    }}
                    onPointerCancel={() => setDraggingCorner(null)}
                    style={{
                      left: `${pt.x * 100}%`,
                      top: `${pt.y * 100}%`,
                      touchAction: 'none',
                    }}
                    className="absolute -translate-x-1/2 -translate-y-1/2 w-11 h-11 flex items-center justify-center cursor-grab active:cursor-grabbing"
                  >
                    <span
                      className={`w-6 h-6 rounded-full border-2 border-white shadow-lg transition-transform ${
                        draggingCorner === idx
                          ? 'bg-teal-400 scale-125'
                          : 'bg-teal-600/95'
                      }`}
                    />
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

        {step === 'review' && (
          <div className="w-full h-full flex flex-col items-center justify-between p-3 sm:p-4 gap-2.5">
            {statusMessage && !warping ? (
              <div className="max-w-xl w-full px-3 py-1.5 rounded-lg bg-slate-900/90 border border-slate-800 text-xs text-slate-200 flex items-center gap-2 shrink-0">
                <Check className="w-3.5 h-3.5 text-teal-400 shrink-0" />
                <span className="truncate">{statusMessage}</span>
              </div>
            ) : (
              <div className="shrink-0" />
            )}

            {/* Main page preview */}
            <div className="flex-1 min-h-0 w-full flex items-center justify-center relative">
              {warping || !activePage ? (
                <div className="flex flex-col items-center gap-3 text-slate-300">
                  <Loader2 className="w-7 h-7 text-teal-400 animate-spin" />
                  <p className="text-xs">Dokument wird zugeschnitten &amp; optimiert…</p>
                </div>
              ) : (
                <img
                  src={activePage.previewUrl}
                  alt={`Zugeschnittener Dokument-Scan Seite ${effectiveActiveIndex + 1}`}
                  className="max-w-full max-h-full object-contain rounded-lg shadow-2xl border border-slate-800 bg-white"
                />
              )}
            </div>

            {/* Always-visible Multi-Page Filmstrip with "+ Seite" quick-add tile & reorder controls */}
            {totalPageCount > 0 && (
              <div className="w-full max-w-2xl shrink-0 space-y-1.5">
                {totalPageCount > 1 && activePage && (
                  <div className="flex items-center justify-between px-1 text-[11px] text-slate-400">
                    <span className="font-mono tabular-nums">
                      Seite {effectiveActiveIndex + 1} / {totalPageCount}
                    </span>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        disabled={effectiveActiveIndex <= 0}
                        onClick={() => handleMovePage(activePage.id, -1)}
                        className="px-2 py-1 rounded bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-200 disabled:opacity-40 flex items-center gap-0.5 cursor-pointer"
                        title="Seite nach links verschieben"
                      >
                        <ChevronLeft className="w-3.5 h-3.5" />
                        <span>Vor</span>
                      </button>
                      <button
                        type="button"
                        disabled={effectiveActiveIndex >= totalPageCount - 1}
                        onClick={() => handleMovePage(activePage.id, 1)}
                        className="px-2 py-1 rounded bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-200 disabled:opacity-40 flex items-center gap-0.5 cursor-pointer"
                        title="Seite nach rechts verschieben"
                      >
                        <span>Zurück</span>
                        <ChevronRight className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleRemovePage(activePage.id)}
                        className="px-2 py-1 rounded bg-slate-900 hover:bg-red-950/70 border border-slate-800 hover:border-red-800 text-slate-300 hover:text-red-300 flex items-center gap-1 cursor-pointer"
                        title="Diese Seite entfernen"
                      >
                        <Trash2 className="w-3 h-3" />
                        <span className="hidden sm:inline">Entfernen</span>
                      </button>
                    </div>
                  </div>
                )}

                <div className="flex items-center gap-2 overflow-x-auto py-1 px-1">
                  {pages.map((p, idx) => {
                    const isSelected = activePage?.id === p.id;
                    return (
                      <div
                        key={p.id}
                        className={`relative shrink-0 w-12 h-16 rounded-md overflow-hidden border-2 transition-colors bg-slate-900 ${
                          isSelected
                            ? 'border-teal-400 shadow-md shadow-teal-950/60'
                            : 'border-slate-700 hover:border-slate-500'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => setActivePageId(p.id)}
                          className="w-full h-full block cursor-pointer"
                          aria-label={`Seite ${idx + 1} anzeigen`}
                        >
                          <img
                            src={p.previewUrl}
                            alt={`Seite ${idx + 1}`}
                            className="w-full h-full object-cover"
                          />
                        </button>
                        <span
                          className={`absolute bottom-0.5 left-0.5 px-1 rounded text-[10px] font-mono pointer-events-none ${
                            isSelected
                              ? 'bg-teal-600 text-white'
                              : 'bg-slate-950/85 text-white'
                          }`}
                        >
                          {idx + 1}
                        </span>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleRemovePage(p.id);
                          }}
                          className="absolute top-0.5 right-0.5 p-0.5 rounded bg-slate-950/85 text-slate-300 hover:text-red-400 cursor-pointer"
                          aria-label={`Seite ${idx + 1} entfernen`}
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                    );
                  })}

                  {/* Dedicated "+ Seite" card right inside the filmstrip */}
                  <button
                    type="button"
                    disabled={warping}
                    onClick={handleAddAnotherPage}
                    className="shrink-0 w-14 h-16 rounded-md border-2 border-dashed border-teal-500/80 bg-teal-950/40 hover:bg-teal-900/50 text-teal-300 flex flex-col items-center justify-center gap-0.5 text-[10px] font-medium transition-colors cursor-pointer disabled:opacity-50"
                    title="Weitere Seite mit Kamera hinzufügen"
                  >
                    <Plus className="w-4 h-4" />
                    <span>+ Seite</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Bottom Ergonomic Thumb-Zone Controls */}
      <footer className="px-4 py-3 border-t border-slate-800/90 bg-slate-950 shrink-0">
        {step === 'capture' && (
          <div className="max-w-lg mx-auto flex items-center justify-between gap-3">
            <label className="min-h-[44px] min-w-[44px] px-3 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-800 text-xs font-medium text-slate-200 flex items-center gap-1.5 cursor-pointer">
              <input
                type="file"
                accept="image/*"
                multiple
                onChange={(e) => void handleFileInput(e)}
                className="hidden"
              />
              <ImageIcon className="w-4 h-4 text-slate-300" />
              <span className="hidden sm:inline">Mediathek</span>
            </label>

            {cameraActive ? (
              <button
                type="button"
                onClick={() => void handleLiveShutter()}
                aria-label={
                  totalPageCount > 0
                    ? `Seite ${totalPageCount + 1} aufnehmen`
                    : 'Dokument aufnehmen'
                }
                className="w-16 h-16 rounded-full border-4 border-white/90 bg-teal-600 hover:bg-teal-500 active:scale-95 transition-transform flex items-center justify-center shadow-lg cursor-pointer shrink-0"
              >
                <span className="w-12 h-12 rounded-full border border-white/40 flex items-center justify-center text-xs font-mono font-bold text-white">
                  {totalPageCount > 0 ? totalPageCount + 1 : ''}
                </span>
              </button>
            ) : (
              <label className="w-16 h-16 rounded-full border-4 border-white/90 bg-teal-600 hover:bg-teal-500 active:scale-95 transition-transform flex items-center justify-center shadow-lg cursor-pointer shrink-0">
                <input
                  type="file"
                  accept="image/*"
                  capture="environment"
                  onChange={(e) => void handleFileInput(e)}
                  className="hidden"
                />
                <Camera className="w-6 h-6 text-white" />
              </label>
            )}

            {totalPageCount > 0 ? (
              <button
                type="button"
                disabled={finishing}
                onClick={() => void handleFinishScan()}
                className="min-h-[44px] px-3.5 py-2 rounded-xl bg-teal-600 hover:bg-teal-500 disabled:opacity-60 text-xs font-semibold text-white flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                title={`Mit ${totalPageCount} ${totalPageCount === 1 ? 'Seite' : 'Seiten'} abschließen`}
              >
                {finishing ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Check className="w-4 h-4" />
                )}
                <span>Fertig ({totalPageCount})</span>
              </button>
            ) : (
              <label className="min-h-[44px] min-w-[44px] px-3 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-800 text-xs font-medium text-slate-200 flex items-center gap-1.5 cursor-pointer">
                <input
                  type="file"
                  accept="image/*"
                  capture="environment"
                  onChange={(e) => void handleFileInput(e)}
                  className="hidden"
                />
                <Camera className="w-4 h-4 text-teal-400" />
                <span className="hidden sm:inline">Kamera-App</span>
              </label>
            )}
          </div>
        )}

        {step === 'detecting' && (
          <div className="max-w-lg mx-auto flex items-center justify-between gap-3">
            <button
              type="button"
              onClick={() => {
                detectJobRef.current += 1;
                setAiBusy(false);
                setStep('capture');
              }}
              className="min-h-[44px] px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-800 text-sm font-medium text-slate-300 cursor-pointer"
            >
              Neu aufnehmen
            </button>
            {capturedImageUrl && (
              <button
                type="button"
                onClick={() => {
                  detectJobRef.current += 1;
                  setAiBusy(false);
                  setStatusMessage(
                    'Manueller Zuschnitt gewählt — ziehen Sie die 4 Eckpunkte auf das Dokument.'
                  );
                  setStep('crop');
                }}
                className="min-h-[44px] px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-sm font-medium text-slate-200 flex items-center gap-1.5 cursor-pointer"
              >
                <Crop className="w-4 h-4 text-teal-400" />
                Händisch zuschneiden
              </button>
            )}
          </div>
        )}

        {step === 'crop' && (
          <div className="max-w-2xl mx-auto space-y-3">
            <div className="flex items-center justify-center gap-2 overflow-x-auto pb-0.5">
              <button
                type="button"
                onClick={() => {
                  const src = sourceCanvasRef.current;
                  if (!src) return;
                  const res = detectDocumentQuad(src);
                  setQuad(res.quad);
                  setStatusMessage(
                    res.detected
                      ? 'Dokumentränder lokal neu erkannt.'
                      : 'Keine eindeutige Außenkante gefunden — Ecken bitte manuell anpassen.'
                  );
                }}
                className="min-h-[40px] px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-800 text-xs font-medium text-slate-200 flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                <Crop className="w-3.5 h-3.5 text-teal-400" />
                Auto-Rand
              </button>

              {aiEnabled && (
                <button
                  type="button"
                  disabled={aiBusy}
                  onClick={() => {
                    if (sourceCanvasRef.current) {
                      void runLlmRefinementInCrop(sourceCanvasRef.current);
                    }
                  }}
                  className="min-h-[40px] px-3 py-1.5 rounded-lg bg-teal-950/80 hover:bg-teal-900/70 border border-teal-700/80 text-xs font-medium text-teal-200 disabled:opacity-60 flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                >
                  {aiBusy ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="w-3.5 h-3.5 text-teal-400" />
                  )}
                  Mit KI versuchen
                </button>
              )}

              <button
                type="button"
                onClick={() => setRotation((r) => ((r + 90) % 360) as ScanRotation)}
                className="min-h-[40px] px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-800 text-xs font-medium text-slate-200 flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                <RotateCw className="w-3.5 h-3.5" />
                {rotation}°
              </button>

              <button
                type="button"
                onClick={() => setQuad(FULL_FRAME_QUAD)}
                className="min-h-[40px] px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-800 text-xs font-medium text-slate-200 flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                <Maximize2 className="w-3.5 h-3.5" />
                Vollbild
              </button>
            </div>

            <div className="flex items-center justify-between gap-3">
              <button
                type="button"
                onClick={() => setStep('capture')}
                className="min-h-[44px] px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-800 text-sm font-medium text-slate-300 cursor-pointer"
              >
                Neu aufnehmen
              </button>
              <button
                type="button"
                disabled={aiBusy}
                onClick={() => void handleConfirmCrop()}
                className="flex-1 sm:flex-none min-h-[44px] px-5 py-2.5 rounded-xl bg-teal-600 hover:bg-teal-500 disabled:opacity-60 text-white text-sm font-medium flex items-center justify-center gap-2 cursor-pointer"
              >
                <Check className="w-4 h-4" />
                Zuschneiden &amp; entzerren
              </button>
            </div>
          </div>
        )}

        {step === 'review' && (
          <div className="max-w-2xl mx-auto space-y-2.5">
            {/* Scan filter & rotate strip */}
            <div className="flex items-center justify-between gap-2 overflow-x-auto pb-0.5">
              {isEditingActivePageSource ? (
                <div className="flex items-center gap-1 p-1 bg-slate-900 rounded-lg border border-slate-800">
                  {FILTER_OPTIONS.map((opt) => (
                    <button
                      key={opt.key}
                      type="button"
                      disabled={warping}
                      onClick={() => void handleFilterChange(opt.key)}
                      className={`min-h-[34px] px-2.5 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                        filter === opt.key
                          ? 'bg-teal-600 text-white'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              ) : (
                <span className="text-xs text-slate-400 whitespace-nowrap">
                  Seite {effectiveActiveIndex + 1} von {totalPageCount}
                </span>
              )}

              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  disabled={warping || !activePage}
                  onClick={() => void handleRotateReview()}
                  className="min-h-[40px] px-2.5 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-800 text-xs text-slate-200 flex items-center gap-1 cursor-pointer disabled:opacity-50"
                  title="Um 90° drehen"
                >
                  <RotateCw className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Drehen</span>
                </button>
                {isEditingActivePageSource && (
                  <button
                    type="button"
                    onClick={() => {
                      setStatusMessage('Ecken bei Bedarf von Hand nachjustieren.');
                      setStep('crop');
                    }}
                    className="min-h-[40px] px-2.5 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-800 text-xs text-slate-200 flex items-center gap-1 cursor-pointer"
                    title="Zuschnitt manuell nachjustieren"
                  >
                    <Crop className="w-3.5 h-3.5" />
                    <span>Zuschnitt</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleRetakeActivePage}
                  className="min-h-[40px] px-2.5 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-800 text-xs text-slate-300 flex items-center gap-1 cursor-pointer"
                  title="Diese Seite neu fotografieren"
                >
                  <Camera className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Neu</span>
                </button>
              </div>
            </div>

            {/* Primary Multi-page & Finish Row */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={warping || totalPageCount === 0}
                  onClick={handleAddAnotherPage}
                  className="min-h-[44px] px-3.5 py-2 rounded-xl bg-teal-950/70 hover:bg-teal-900/70 border border-teal-500/70 text-xs sm:text-sm font-medium text-teal-200 flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-50 transition-colors"
                >
                  <Plus className="w-4 h-4 text-teal-400 shrink-0" />
                  <span>Weitere Seite hinzufügen</span>
                </button>

                {totalPageCount === 1 && (
                  <div className="flex items-center gap-1 p-1 bg-slate-900 rounded-lg border border-slate-800 text-[11px]">
                    <button
                      type="button"
                      onClick={() => setOutputFormat('pdf')}
                      className={`px-2 py-1 rounded font-medium cursor-pointer ${
                        outputFormat === 'pdf'
                          ? 'bg-slate-700 text-white'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      PDF
                    </button>
                    <button
                      type="button"
                      onClick={() => setOutputFormat('jpg')}
                      className={`px-2 py-1 rounded font-medium cursor-pointer ${
                        outputFormat === 'jpg'
                          ? 'bg-slate-700 text-white'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      JPG
                    </button>
                  </div>
                )}
              </div>

              <button
                type="button"
                disabled={warping || finishing || totalPageCount === 0}
                onClick={() => void handleFinishScan()}
                className="flex-1 sm:flex-none min-h-[44px] px-5 py-2.5 rounded-xl bg-teal-600 hover:bg-teal-500 disabled:opacity-60 text-white text-sm font-medium flex items-center justify-center gap-2 whitespace-nowrap cursor-pointer"
              >
                {finishing ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Check className="w-4 h-4" />
                )}
                <span>
                  {totalPageCount > 1
                    ? `Als 1 PDF übernehmen (${totalPageCount} Seiten)`
                    : `Scan übernehmen (${outputFormat.toUpperCase()})`}
                </span>
              </button>
            </div>
          </div>
        )}
      </footer>
    </div>
  );
}
