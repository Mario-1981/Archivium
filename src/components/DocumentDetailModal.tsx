import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Calendar,
  Check,
  Copy,
  Cpu,
  Download,
  Eye,
  EyeOff,
  FileSearch,
  FileText,
  KeyRound,
  Lock,
  Mail,
  MailOpen,
  Maximize2,
  Minimize2,
  Plus,
  RefreshCw,
  RotateCw,
  Save,
  SlidersHorizontal,
  Trash2,
  Unlock,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  apiRequest,
  downloadAuthenticatedFile,
  fetchAuthenticatedFileBlob,
  formatBytes,
  formatDateDe,
  formatDateTimeDe,
} from '../lib/api';
import { COLOR_SWATCHES } from './TaxonomyManagerModal';
import { PdfCanvasPreview } from './PdfCanvasPreview';
import type {
  AsyncJobRecord,
  CalendarEventRecord,
  DirectoryUser,
  DocumentPermission,
  DocumentRecord,
  TagItem,
  TaxonomyItem,
  TaxonomyKind,
  UserGroup,
} from '../types';

interface DocumentDetailModalProps {
  documentId: number;
  isRead?: boolean;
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
  onToggleRead?: (id: number, read: boolean) => Promise<void> | void;
  onOpenTaxonomyManager?: (tab: TaxonomyKind) => void;
}

const JOB_LABELS: Record<string, string> = {
  ocr_extract: 'OCR-Texterkennung',
  ai_ocr_extract: 'KI-Textextraktion (Fallback)',
  ai_ocr_verify: 'KI-OCR-Prüfung',
  ai_categorize: 'KI-Kategorisierung',
  ai_embed: 'Vektor-Embedding',
  ai_calendar_extract: 'KI-Terminerkennung',
};

const OCR_STATUS_LABELS: Record<string, { label: string; cls: string }> = {
  pending: { label: 'Ausstehend', cls: 'text-slate-600 dark:text-slate-400' },
  extracted: { label: 'OCR erfasst', cls: 'text-emerald-700 dark:text-emerald-400' },
  ai_verified: { label: 'Geprüft', cls: 'text-emerald-700 dark:text-emerald-400' },
  needs_review: { label: 'Prüfung erforderlich', cls: 'text-red-700 dark:text-red-400' },
  password_required: {
    label: 'Passwort erforderlich',
    cls: 'text-amber-700 dark:text-amber-400 font-medium',
  },
};

function buildArchiveDownloadName(originalFilename: string, asn: string): string {
  const cleaned = (originalFilename || asn || 'dokument').trim();
  const base = cleaned.replace(/\.[^/.]+$/, '') || asn || 'dokument';
  return `${base}-archiv-ocr.pdf`;
}

function getOfficeFormatLabel(mimeType?: string | null, filename?: string | null): string | null {
  const cleanMime = (mimeType || '').toLowerCase().split(';')[0].trim();
  const lowerName = (filename || '').toLowerCase();
  const extMatch = /\.([a-z0-9]+)$/.exec(lowerName);
  const ext = extMatch ? `.${extMatch[1]}` : '';

  if (
    cleanMime === 'application/vnd.oasis.opendocument.text' ||
    cleanMime === 'application/vnd.oasis.opendocument.text-template' ||
    ext === '.odt'
  ) {
    return 'LibreOffice Writer (.odt)';
  }
  if (
    cleanMime === 'application/vnd.oasis.opendocument.spreadsheet' ||
    cleanMime === 'application/vnd.oasis.opendocument.spreadsheet-template' ||
    ext === '.ods'
  ) {
    return 'LibreOffice Calc (.ods)';
  }
  if (
    cleanMime === 'application/vnd.oasis.opendocument.presentation' ||
    cleanMime === 'application/vnd.oasis.opendocument.presentation-template' ||
    ext === '.odp'
  ) {
    return 'LibreOffice Impress (.odp)';
  }
  if (
    cleanMime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
    ext === '.docx'
  ) {
    return 'Microsoft Word (.docx)';
  }
  if (
    cleanMime === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' ||
    ext === '.xlsx'
  ) {
    return 'Microsoft Excel (.xlsx)';
  }
  if (
    cleanMime === 'application/vnd.openxmlformats-officedocument.presentationml.presentation' ||
    ext === '.pptx'
  ) {
    return 'Microsoft PowerPoint (.pptx)';
  }
  if (cleanMime === 'application/msword' || ext === '.doc') {
    return 'Microsoft Word (.doc)';
  }
  if (cleanMime === 'application/vnd.ms-excel' || ext === '.xls') {
    return 'Microsoft Excel (.xls)';
  }
  if (cleanMime === 'application/vnd.ms-powerpoint' || ext === '.ppt') {
    return 'Microsoft PowerPoint (.ppt)';
  }
  if (cleanMime === 'application/rtf' || cleanMime === 'text/rtf' || ext === '.rtf') {
    return 'Rich Text Format (.rtf)';
  }
  return null;
}

export function DocumentDetailModal({
  documentId,
  isRead,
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
  onToggleRead,
  onOpenTaxonomyManager,
}: DocumentDetailModalProps) {
  const [tab, setTab] = useState<'preview' | 'meta' | 'ocr' | 'acl' | 'history'>('preview');
  const [fullscreen, setFullscreen] = useState(false);
  const [doc, setDoc] = useState<DocumentRecord | null>(null);
  const [jobs, setJobs] = useState<AsyncJobRecord[]>([]);
  const [events, setEvents] = useState<CalendarEventRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [togglingRead, setTogglingRead] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // PDF password unlock state
  const [unlockPassword, setUnlockPassword] = useState('');
  const [showUnlockPassword, setShowUnlockPassword] = useState(false);
  const [unlockingMode, setUnlockingMode] = useState<'one_time' | 'password_list' | null>(null);

  // Document preview & download state
  const [previewVariant, setPreviewVariant] = useState<'original' | 'archive'>('original');
  const [downloadingVariant, setDownloadingVariant] = useState<'original' | 'archive' | null>(null);
  const [rebuildingArchive, setRebuildingArchive] = useState(false);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewPdfBytes, setPreviewPdfBytes] = useState<Uint8Array | null>(null);
  const [previewMime, setPreviewMime] = useState<string>('');
  const [previewHasFile, setPreviewHasFile] = useState<boolean>(false);
  const [previewText, setPreviewText] = useState<string>('');
  const [previewZoom, setPreviewZoom] = useState<number>(100);
  const [previewRotation, setPreviewRotation] = useState<number>(0);
  const [previewMono, setPreviewMono] = useState<boolean>(false);
  const [copiedPreviewText, setCopiedPreviewText] = useState<boolean>(false);
  const [previewVersion, setPreviewVersion] = useState<number>(0);

  const activeObjectUrlRef = useRef<string | null>(null);
  const previewAbortRef = useRef<AbortController | null>(null);
  const previewRequestSeqRef = useRef<number>(0);
  const userSelectedVariantRef = useRef<boolean>(false);

  // Editable fields
  const [title, setTitle] = useState('');
  const [correspondentId, setCorrespondentId] = useState<string>('');
  const [documentTypeId, setDocumentTypeId] = useState<string>('');
  const [documentDate, setDocumentDate] = useState('');
  const [aiSummary, setAiSummary] = useState('');
  const [selectedTagIds, setSelectedTagIds] = useState<number[]>([]);
  const [verifiedText, setVerifiedText] = useState('');

  // Inline quick-create taxonomy state
  const [quickKind, setQuickKind] = useState<'correspondents' | 'document_types' | 'tags' | null>(
    null
  );
  const [quickName, setQuickName] = useState('');
  const [quickColor, setQuickColor] = useState(COLOR_SWATCHES[0]);
  const [quickBusy, setQuickBusy] = useState(false);

  // ACL editor
  const [ownerId, setOwnerId] = useState<string>('');
  const [aclList, setAclList] = useState<DocumentPermission[]>([]);
  const [newPrincipalType, setNewPrincipalType] = useState<'user' | 'group'>('group');
  const [newPrincipalId, setNewPrincipalId] = useState<string>('');
  const [newCanRead, setNewCanRead] = useState<boolean>(true);
  const [newCanWrite, setNewCanWrite] = useState<boolean>(false);
  const [newCanDelete, setNewCanDelete] = useState<boolean>(false);

  async function handleQuickCreateTaxonomy(
    kind: 'correspondents' | 'document_types' | 'tags'
  ) {
    const trimmed = quickName.trim();
    if (!trimmed) return;
    setQuickBusy(true);
    setError(null);
    setFeedback(null);
    try {
      const payload: Record<string, string> = { name: trimmed };
      if (kind === 'tags') payload.color = quickColor;
      const created = await apiRequest<{ id: number; name: string }>(`/api/v1/taxonomy/${kind}`, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      if (kind === 'correspondents') {
        setCorrespondentId(String(created.id));
        setFeedback(`Absender „${created.name}“ angelegt und ausgewählt (bitte Änderungen speichern).`);
      } else if (kind === 'document_types') {
        setDocumentTypeId(String(created.id));
        setFeedback(`Dokumenttyp „${created.name}“ angelegt und ausgewählt (bitte Änderungen speichern).`);
      } else {
        setSelectedTagIds((prev) => (prev.includes(created.id) ? prev : [...prev, created.id]));
        setFeedback(`Schlagwort „${created.name}“ angelegt und aktiviert (bitte Änderungen speichern).`);
      }
      setQuickName('');
      setQuickKind(null);
      onUpdated();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Eintrag konnte nicht angelegt werden.');
    } finally {
      setQuickBusy(false);
    }
  }

  async function loadDetail(silent = false) {
    if (!silent) {
      setLoading(true);
      setError(null);
    }
    try {
      const data = await apiRequest<{
        document: DocumentRecord;
        jobs: AsyncJobRecord[];
        events: CalendarEventRecord[];
      }>(`/api/v1/documents/${documentId}`);
      setDoc(data.document);
      setJobs(data.jobs);
      setEvents(data.events);
      const docOfficeLabel = getOfficeFormatLabel(
        data.document.mime_type,
        data.document.original_filename
      );
      if (
        docOfficeLabel &&
        !userSelectedVariantRef.current &&
        (data.document.archive_filename || data.document.ocr_status !== 'pending')
      ) {
        setPreviewVariant('archive');
      }
      if (!silent || tab !== 'meta') {
        setTitle(data.document.title);
        setCorrespondentId(data.document.correspondent_id ? String(data.document.correspondent_id) : '');
        setDocumentTypeId(data.document.document_type_id ? String(data.document.document_type_id) : '');
        setDocumentDate(data.document.document_date || '');
        setAiSummary(data.document.ai_summary || '');
        setSelectedTagIds(data.document.tags.map((t) => t.id));
      }
      if (!silent || tab !== 'ocr') {
        setVerifiedText(data.document.ocr_verified_text || data.document.ocr_raw_text || '');
      }
      if (!silent || tab !== 'acl') {
        setOwnerId(data.document.owner_id ? String(data.document.owner_id) : '');
        setAclList(data.document.permissions || []);
      }
    } catch (err: unknown) {
      if (!silent) {
        setError(err instanceof Error ? err.message : 'Dokument konnte nicht geladen werden.');
      }
    } finally {
      if (!silent) {
        setLoading(false);
      }
    }
  }

  useEffect(() => {
    userSelectedVariantRef.current = false;
    setPreviewVariant('original');
    void loadDetail(false);
  }, [documentId]);

  const replaceObjectUrl = useCallback((nextUrl: string | null) => {
    if (activeObjectUrlRef.current && activeObjectUrlRef.current !== nextUrl) {
      URL.revokeObjectURL(activeObjectUrlRef.current);
    }
    activeObjectUrlRef.current = nextUrl;
    setPreviewUrl(nextUrl);
  }, []);

  const loadPreview = useCallback(
    async (
      docIdToLoad: number,
      canLoadFile: boolean,
      fallbackText: string,
      variant: 'original' | 'archive' = 'original'
    ) => {
      previewAbortRef.current?.abort();
      const controller = new AbortController();
      previewAbortRef.current = controller;
      const seq = previewRequestSeqRef.current + 1;
      previewRequestSeqRef.current = seq;

      if (!canLoadFile) {
        replaceObjectUrl(null);
        setPreviewPdfBytes(null);
        setPreviewText('');
        setPreviewMime('');
        setPreviewHasFile(false);
        setPreviewError('Keine Berechtigung zum Abrufen dieser Datei.');
        setPreviewLoading(false);
        return;
      }

      setPreviewLoading(true);
      setPreviewError(null);
      setPreviewZoom(100);
      setPreviewRotation(0);

      let createdObjectUrl: string | null = null;
      try {
        const suffix = variant === 'archive' ? '?variant=archive' : '';
        const { blob, bytes, contentType, hasStoredFile } = await fetchAuthenticatedFileBlob(
          `/api/v1/documents/${docIdToLoad}/file${suffix}`,
          controller.signal
        );
        if (controller.signal.aborted || seq !== previewRequestSeqRef.current) return;

        setPreviewMime(contentType);
        setPreviewHasFile(hasStoredFile);

        const isPdf = hasStoredFile && contentType === 'application/pdf';
        const isTextual =
          variant !== 'archive' &&
          !isPdf &&
          (contentType.startsWith('text/') ||
            contentType === 'application/json' ||
            !hasStoredFile);

        if (isPdf) {
          setPreviewPdfBytes(bytes);
          setPreviewText('');
          replaceObjectUrl(null);
        } else if (isTextual) {
          const textVal = new TextDecoder('utf-8').decode(bytes);
          setPreviewPdfBytes(null);
          setPreviewText(textVal || fallbackText || '');
          replaceObjectUrl(null);
        } else {
          createdObjectUrl = URL.createObjectURL(blob);
          setPreviewPdfBytes(null);
          setPreviewText('');
          replaceObjectUrl(createdObjectUrl);
        }
      } catch (err: unknown) {
        if (createdObjectUrl) URL.revokeObjectURL(createdObjectUrl);
        if (controller.signal.aborted || seq !== previewRequestSeqRef.current) return;
        setPreviewPdfBytes(null);
        replaceObjectUrl(null);
        setPreviewError(
          err instanceof Error ? err.message : 'Dokumentenvorschau konnte nicht geladen werden.'
        );
      } finally {
        if (seq === previewRequestSeqRef.current) {
          setPreviewLoading(false);
        }
      }
    },
    [replaceObjectUrl]
  );

  const activePreviewFilename =
    previewVariant === 'archive' ? doc?.archive_filename : doc?.stored_filename;

  const isPasswordLocked = doc?.ocr_status === 'password_required';

  // Load authenticated file preview whenever the document or active file variant changes
  useEffect(() => {
    if (!doc) return;
    const canDownloadNow = doc.access?.canDownload ?? true;
    const fallbackText = doc.ocr_verified_text || doc.ocr_raw_text || '';
    void loadPreview(doc.id, canDownloadNow, fallbackText, previewVariant);
  }, [
    doc?.id,
    activePreviewFilename,
    doc?.file_size,
    isPasswordLocked,
    doc?.access?.canDownload,
    previewVariant,
    previewVersion,
    loadPreview,
  ]);

  // Cancel pending preview request and revoke object URL strictly on unmount
  useEffect(() => {
    return () => {
      previewAbortRef.current?.abort();
      if (activeObjectUrlRef.current) {
        URL.revokeObjectURL(activeObjectUrlRef.current);
        activeObjectUrlRef.current = null;
      }
    };
  }, []);

  // Auto-refresh silently while document has active queued/running jobs
  useEffect(() => {
    const hasActive = jobs.some((j) => j.status === 'queued' || j.status === 'running');
    if (!hasActive) return;
    const timer = setInterval(() => {
      void loadDetail(true);
    }, 2500);
    return () => clearInterval(timer);
  }, [jobs, tab]);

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

  async function handleDownload(variant: 'original' | 'archive') {
    if (!doc) return;
    setDownloadingVariant(variant);
    setError(null);
    try {
      const url =
        variant === 'archive'
          ? `/api/v1/documents/${doc.id}/file?variant=archive`
          : `/api/v1/documents/${doc.id}/file`;
      const filename =
        variant === 'archive'
          ? buildArchiveDownloadName(doc.original_filename, doc.archive_serial_number)
          : doc.original_filename;
      await downloadAuthenticatedFile(url, filename);
      if (variant === 'archive' && !doc.archive_filename) {
        void loadDetail();
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Download fehlgeschlagen.');
    } finally {
      setDownloadingVariant(null);
    }
  }

  async function handleRebuildArchivePdf() {
    if (!doc) return;
    setRebuildingArchive(true);
    setError(null);
    setFeedback(null);
    try {
      await apiRequest(`/api/v1/documents/${doc.id}/archive-pdf`, {
        method: 'POST',
      });
      setFeedback('Durchsuchbares Archiv-PDF (OCR) wurde neu erzeugt.');
      await loadDetail(true);
      setPreviewVersion((v) => v + 1);
      onUpdated();
    } catch (err: unknown) {
      setError(
        err instanceof Error ? err.message : 'Archiv-PDF konnte nicht erzeugt werden.'
      );
    } finally {
      setRebuildingArchive(false);
    }
  }

  async function handleUnlockPdf(mode: 'one_time' | 'password_list') {
    if (!doc) return;
    if (mode === 'one_time' && !unlockPassword) {
      setError('Bitte geben Sie das PDF-Passwort ein.');
      return;
    }
    setUnlockingMode(mode);
    setError(null);
    setFeedback(null);
    try {
      const res = await apiRequest<{
        document: DocumentRecord;
        jobs: AsyncJobRecord[];
        unlockedMethod: string;
        matchedLabel: string | null;
      }>(`/api/v1/documents/${doc.id}/unlock-pdf`, {
        method: 'POST',
        body: JSON.stringify(
          mode === 'one_time'
            ? { password: unlockPassword, runAi: aiEnabled }
            : { usePasswordList: true, runAi: aiEnabled }
        ),
      });
      setUnlockPassword('');
      setShowUnlockPassword(false);
      setDoc(res.document);
      setJobs(res.jobs);
      setPreviewVersion((v) => v + 1);
      setFeedback(
        res.unlockedMethod === 'password_list'
          ? res.matchedLabel
            ? `PDF-Passwortschutz über Passwortliste („${res.matchedLabel}“) dauerhaft entfernt — OCR & Indizierung gestartet.`
            : 'PDF-Passwortschutz über Ihre Passwortliste dauerhaft entfernt — OCR & Indizierung gestartet.'
          : 'PDF-Passwortschutz einmalig entfernt (Passwort nicht gespeichert) — OCR & Indizierung gestartet.'
      );
      onUpdated();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'PDF konnte nicht entsperrt werden.');
    } finally {
      setUnlockingMode(null);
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
      setFeedback('Geprüfter OCR-Text übernommen und Archiv-PDF (OCR) aktualisiert.');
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

  const effectiveIsRead = isRead ?? doc?.is_read ?? false;

  async function handleToggleReadState() {
    if (!doc || togglingRead) return;
    const nextRead = !effectiveIsRead;
    setTogglingRead(true);
    setDoc((prev) =>
      prev ? { ...prev, is_read: nextRead, read_at: nextRead ? new Date().toISOString() : null } : prev
    );
    try {
      if (onToggleRead) {
        await onToggleRead(doc.id, nextRead);
      } else {
        await apiRequest(`/api/v1/documents/${doc.id}/read`, {
          method: 'POST',
          body: JSON.stringify({ read: nextRead }),
        });
      }
      setFeedback(
        nextRead ? 'Dokument als gelesen markiert.' : 'Dokument als ungelesen markiert.'
      );
    } catch (err: unknown) {
      setDoc((prev) => (prev ? { ...prev, is_read: !nextRead } : prev));
      setError(
        err instanceof Error ? err.message : 'Lesestatus konnte nicht aktualisiert werden.'
      );
    } finally {
      setTogglingRead(false);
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
      <div
        className={`bg-white dark:bg-slate-900 border-l border-slate-200 dark:border-slate-800 w-full h-dvh flex flex-col pt-safe pb-safe transition-all ${
          fullscreen ? 'max-w-none' : 'max-w-5xl'
        }`}
      >
        {/* Header */}
        <div className="px-4 sm:px-6 py-3.5 sm:py-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap sm:flex-nowrap items-center justify-between gap-3 sm:gap-4 shrink-0">
          <div className="min-w-0 flex-1">
            {doc ? (
              <>
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500 dark:text-slate-400">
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
                <h2 className="text-base sm:text-lg font-semibold text-slate-900 dark:text-slate-100 truncate mt-0.5">
                  {doc.title}
                </h2>
              </>
            ) : (
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Dokument wird geladen…
              </h2>
            )}
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0 flex-wrap justify-end w-full sm:w-auto">
            {doc && (
              <button
                type="button"
                disabled={togglingRead}
                onClick={() => void handleToggleReadState()}
                title={effectiveIsRead ? 'Als ungelesen markieren' : 'Als gelesen markieren'}
                className="min-h-[40px] px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 border border-slate-300 dark:border-slate-700 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-60 transition-colors flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                {effectiveIsRead ? (
                  <>
                    <Mail className="w-3.5 h-3.5" />
                    Ungelesen
                  </>
                ) : (
                  <>
                    <MailOpen className="w-3.5 h-3.5 text-teal-700 dark:text-teal-400" />
                    Gelesen
                  </>
                )}
              </button>
            )}
            {doc && effectiveCanDownload && (
              <>
                <button
                  type="button"
                  disabled={downloadingVariant !== null}
                  onClick={() => void handleDownload('original')}
                  title={`Unveränderte Originaldatei herunterladen (${doc.original_filename})`}
                  className="min-h-[40px] px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 border border-slate-300 dark:border-slate-700 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-60 transition-colors flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  {downloadingVariant === 'original' ? 'Lädt…' : 'Original'}
                </button>
                <button
                  type="button"
                  disabled={downloadingVariant !== null}
                  onClick={() => void handleDownload('archive')}
                  title={
                    doc.archive_size
                      ? `Durchsuchbares Archiv-PDF mit eingebetteter OCR-Textebene herunterladen (${formatBytes(doc.archive_size)})`
                      : 'Durchsuchbares Archiv-PDF mit eingebetteter OCR-Textebene erzeugen & herunterladen'
                  }
                  className="min-h-[40px] px-3 py-1.5 text-xs font-medium text-teal-800 dark:text-teal-200 bg-teal-50 dark:bg-teal-950/50 border border-teal-200 dark:border-teal-800 rounded-lg hover:bg-teal-100 dark:hover:bg-teal-900/50 disabled:opacity-60 transition-colors flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                >
                  <FileSearch className="w-3.5 h-3.5" />
                  {downloadingVariant === 'archive' ? 'Erzeugt PDF…' : 'Archiv-PDF (OCR)'}
                </button>
              </>
            )}
            <button
              type="button"
              onClick={() => setFullscreen((v) => !v)}
              className="hidden sm:flex min-h-[40px] min-w-[40px] items-center justify-center text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 rounded-lg cursor-pointer"
              aria-label={fullscreen ? 'Normale Ansicht' : 'Vollbild'}
              title={fullscreen ? 'Normale Ansicht' : 'Vollbild'}
            >
              {fullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
            </button>
            <button
              type="button"
              onClick={onClose}
              className="min-h-[40px] min-w-[40px] flex items-center justify-center text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 rounded-lg cursor-pointer ml-auto sm:ml-0"
              aria-label="Schließen"
            >
              <X className="w-5 h-5 sm:w-4 sm:h-4" />
            </button>
          </div>
        </div>

        {/* Sub-navigation tabs */}
        <div className="px-4 sm:px-6 py-2.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4 shrink-0 overflow-x-auto">
          <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg">
            {(
              [
                ['preview', 'Vorschau'],
                ['meta', 'Metadaten & KI'],
                ['ocr', 'OCR-Text'],
                ['acl', 'Zugriffsrechte'],
                ['history', `Termine & Jobs (${events.length + jobs.length})`],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setTab(key)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap flex items-center gap-1.5 cursor-pointer ${
                  tab === key
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                {key === 'preview' && <Eye className="w-3.5 h-3.5" />}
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
        <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-6">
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

          {doc && doc.ocr_status === 'password_required' && (
            <div className="p-4 sm:p-5 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/60 space-y-4">
              <div className="flex items-start gap-3">
                <div className="p-2 rounded-lg bg-amber-100 dark:bg-amber-900/40 text-amber-800 dark:text-amber-300 shrink-0">
                  <Lock className="w-4 h-4" />
                </div>
                <div className="space-y-1 min-w-0">
                  <h3 className="text-sm font-semibold text-amber-950 dark:text-amber-100">
                    Passwortgeschütztes PDF entsperren
                  </h3>
                  <p className="text-xs leading-relaxed text-amber-900/90 dark:text-amber-200/90">
                    Dieses PDF ist durch ein Passwort geschützt und noch nicht indiziert. Nach dem Entsperren entfernt Archivium den PDF-Passwortschutz dauerhaft, speichert die ungeschützte Datei im Archiv und startet automatisch OCR{aiEnabled ? ' sowie die KI-Indizierung' : ''}.
                  </p>
                </div>
              </div>

              {effectiveCanWrite ? (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void handleUnlockPdf('one_time');
                  }}
                  className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5"
                >
                  <div className="relative flex-1 min-w-0">
                    <input
                      type={showUnlockPassword ? 'text' : 'password'}
                      value={unlockPassword}
                      onChange={(e) => setUnlockPassword(e.target.value)}
                      autoComplete="new-password"
                      maxLength={256}
                      placeholder="Einmaliges PDF-Passwort eingeben (wird nicht gespeichert)…"
                      className="w-full pl-3.5 pr-9 py-2 text-xs bg-white dark:bg-slate-900 border border-amber-300 dark:border-amber-800 rounded-lg text-slate-900 dark:text-slate-100"
                    />
                    <button
                      type="button"
                      onClick={() => setShowUnlockPassword((v) => !v)}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                      aria-label={showUnlockPassword ? 'Passwort verbergen' : 'Passwort anzeigen'}
                    >
                      {showUnlockPassword ? (
                        <EyeOff className="w-3.5 h-3.5" />
                      ) : (
                        <Eye className="w-3.5 h-3.5" />
                      )}
                    </button>
                  </div>
                  <button
                    type="submit"
                    disabled={unlockingMode !== null || !unlockPassword}
                    className="px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-50 rounded-lg transition-colors flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer"
                  >
                    <Unlock className="w-3.5 h-3.5" />
                    {unlockingMode === 'one_time'
                      ? 'Wird entsperrt…'
                      : 'Entsperren & indizieren'}
                  </button>
                  {doc.access?.isOwner && (
                    <button
                      type="button"
                      disabled={unlockingMode !== null}
                      onClick={() => void handleUnlockPdf('password_list')}
                      className="px-3.5 py-2 text-xs font-medium text-amber-950 dark:text-amber-100 bg-white dark:bg-slate-900 border border-amber-300 dark:border-amber-800 hover:bg-amber-100/70 dark:hover:bg-amber-900/40 disabled:opacity-50 rounded-lg transition-colors flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer"
                      title="Alle hinterlegten Einträge aus Ihrer persönlichen PDF-Passwortliste testen"
                    >
                      <KeyRound className="w-3.5 h-3.5" />
                      {unlockingMode === 'password_list'
                        ? 'Prüft Liste…'
                        : 'Passwortliste testen'}
                    </button>
                  )}
                </form>
              ) : (
                <p className="text-xs text-amber-900/80 dark:text-amber-300/80">
                  Sie haben nur Leserechte für dieses Dokument. Zum Entfernen des PDF-Passwortschutzes sind Schreibrechte erforderlich.
                </p>
              )}
            </div>
          )}

          {loading || !doc ? (
            <div className="space-y-4">
              <div className="h-10 bg-slate-100 dark:bg-slate-800 rounded-lg animate-pulse" />
              <div className="h-32 bg-slate-100 dark:bg-slate-800 rounded-lg animate-pulse" />
            </div>
          ) : tab === 'preview' ? (
            <div className="space-y-4">
              {/* Preview Toolbar */}
              <div className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg text-xs">
                <div className="flex items-center gap-2.5 min-w-0 flex-wrap">
                  <div className="inline-flex items-center p-0.5 bg-slate-200/70 dark:bg-slate-800 rounded-md shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        userSelectedVariantRef.current = true;
                        setPreviewVariant('original');
                      }}
                      className={`px-2.5 py-1 text-[11px] font-medium rounded transition-colors cursor-pointer ${
                        previewVariant === 'original'
                          ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                      }`}
                    >
                      Original
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        userSelectedVariantRef.current = true;
                        setPreviewVariant('archive');
                      }}
                      className={`px-2.5 py-1 text-[11px] font-medium rounded transition-colors cursor-pointer ${
                        previewVariant === 'archive'
                          ? 'bg-white dark:bg-slate-900 text-teal-800 dark:text-teal-300 shadow-xs'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                      }`}
                    >
                      Archiv-PDF (OCR)
                    </button>
                  </div>

                  <div className="flex items-center gap-1.5 min-w-0">
                    <FileText className="w-4 h-4 text-teal-700 dark:text-teal-400 shrink-0" />
                    <span className="font-medium text-slate-900 dark:text-slate-100 truncate">
                      {previewVariant === 'archive'
                        ? buildArchiveDownloadName(doc.original_filename, doc.archive_serial_number)
                        : doc.original_filename}
                    </span>
                    <span className="text-slate-400" aria-hidden="true">
                      ·
                    </span>
                    <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400 shrink-0">
                      {previewVariant === 'archive'
                        ? 'application/pdf · OCR-Textebene'
                        : previewHasFile
                          ? getOfficeFormatLabel(previewMime || doc.mime_type, doc.original_filename) ||
                            previewMime ||
                            doc.mime_type
                          : 'Archivtext-Vorschau'}
                    </span>
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  {(previewMime === 'application/pdf' ||
                    previewMime.startsWith('image/') ||
                    previewMime.startsWith('text/') ||
                    previewMime === 'application/json' ||
                    !previewHasFile) && (
                    <>
                      <button
                        type="button"
                        onClick={() => setPreviewZoom((z) => Math.max(60, z - 15))}
                        className="p-1.5 text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800 rounded-md cursor-pointer"
                        title="Verkleinern"
                        aria-label="Verkleinern"
                      >
                        <ZoomOut className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setPreviewZoom(100);
                          setPreviewRotation(0);
                        }}
                        className="px-2 py-1 font-mono text-[11px] tabular-nums text-slate-700 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800 rounded-md cursor-pointer"
                        title="Zurücksetzen"
                      >
                        {previewZoom}%
                      </button>
                      <button
                        type="button"
                        onClick={() => setPreviewZoom((z) => Math.min(220, z + 15))}
                        className="p-1.5 text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800 rounded-md cursor-pointer"
                        title="Vergrößern"
                        aria-label="Vergrößern"
                      >
                        <ZoomIn className="w-3.5 h-3.5" />
                      </button>
                    </>
                  )}

                  {(previewMime.startsWith('image/') || previewMime === 'application/pdf') &&
                    previewHasFile && (
                      <button
                        type="button"
                        onClick={() => setPreviewRotation((r) => (r + 90) % 360)}
                        className="p-1.5 text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800 rounded-md cursor-pointer"
                        title="Um 90° drehen"
                        aria-label="Um 90° drehen"
                      >
                        <RotateCw className="w-3.5 h-3.5" />
                      </button>
                    )}

                  {(!previewHasFile ||
                    previewMime.startsWith('text/') ||
                    previewMime === 'application/json') && (
                    <>
                      <button
                        type="button"
                        onClick={() => setPreviewMono((m) => !m)}
                        className={`px-2 py-1 text-[11px] rounded-md border transition-colors cursor-pointer ${
                          previewMono
                            ? 'bg-teal-700 text-white border-teal-700'
                            : 'text-slate-600 dark:text-slate-300 border-slate-300 dark:border-slate-700 hover:bg-slate-200/60 dark:hover:bg-slate-800'
                        }`}
                      >
                        Monospace
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          try {
                            await navigator.clipboard.writeText(
                              previewText || doc.ocr_verified_text || doc.ocr_raw_text || ''
                            );
                            setCopiedPreviewText(true);
                            setTimeout(() => setCopiedPreviewText(false), 2000);
                          } catch {
                            // ignore clipboard error
                          }
                        }}
                        className="px-2 py-1 text-[11px] text-slate-600 dark:text-slate-300 border border-slate-300 dark:border-slate-700 hover:bg-slate-200/60 dark:hover:bg-slate-800 rounded-md flex items-center gap-1 cursor-pointer"
                      >
                        {copiedPreviewText ? (
                          <Check className="w-3 h-3 text-emerald-600" />
                        ) : (
                          <Copy className="w-3 h-3" />
                        )}
                        {copiedPreviewText ? 'Kopiert' : 'Text kopieren'}
                      </button>
                    </>
                  )}
                </div>
              </div>

              {previewLoading ? (
                <div className="h-[60vh] bg-slate-100 dark:bg-slate-800/60 rounded-xl animate-pulse flex items-center justify-center text-xs text-slate-500">
                  Dokumentenvorschau wird geladen…
                </div>
              ) : previewError ? (
                <div className="p-6 rounded-xl border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/40 text-sm text-red-700 dark:text-red-300 space-y-3">
                  <p>{previewError}</p>
                  {effectiveCanDownload && (
                    <button
                      type="button"
                      onClick={() =>
                        void loadPreview(
                          doc.id,
                          effectiveCanDownload,
                          doc.ocr_verified_text || doc.ocr_raw_text || '',
                          previewVariant
                        )
                      }
                      className="px-3 py-1.5 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg cursor-pointer"
                    >
                      Vorschau neu laden
                    </button>
                  )}
                </div>
              ) : previewHasFile && previewMime === 'application/pdf' && previewPdfBytes ? (
                <PdfCanvasPreview
                  data={previewPdfBytes}
                  zoom={previewZoom}
                  rotation={previewRotation}
                  fullscreen={fullscreen}
                  onDownload={
                    effectiveCanDownload ? () => void handleDownload(previewVariant) : undefined
                  }
                />
              ) : previewHasFile && previewMime.startsWith('image/') && previewUrl ? (
                <div
                  className={`rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-100 dark:bg-slate-950 overflow-auto flex items-center justify-center p-6 ${
                    fullscreen ? 'min-h-[76vh]' : 'min-h-[60vh] max-h-[70vh]'
                  }`}
                >
                  <img
                    src={previewUrl}
                    alt={doc.title}
                    style={{
                      transform: `scale(${previewZoom / 100}) rotate(${previewRotation}deg)`,
                      transformOrigin: 'center center',
                    }}
                    className="max-w-full max-h-[62vh] object-contain rounded shadow-sm transition-transform duration-150"
                  />
                </div>
              ) : !previewHasFile ||
                previewMime.startsWith('text/') ||
                previewMime === 'application/json' ? (
                <div className="space-y-3">
                  {!previewHasFile && (
                    <div className="px-3.5 py-2 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs text-slate-600 dark:text-slate-400">
                      Für diesen Archiveintrag liegt keine hochgeladene Originaldatei (PDF/Bild) vor — angezeigt wird der archivierte Dokumentinhalt.
                    </div>
                  )}
                  <div className="bg-slate-100/80 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl p-4 sm:p-6 overflow-auto max-h-[68vh]">
                    <article className="max-w-3xl mx-auto bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-6 sm:p-8 shadow-xs space-y-5">
                      <header className="pb-4 border-b border-slate-200 dark:border-slate-800 space-y-1">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-slate-500 dark:text-slate-400">
                          <span>{doc.archive_serial_number}</span>
                          <span>{formatDateDe(doc.document_date || doc.created_at)}</span>
                        </div>
                        <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                          {doc.title}
                        </h3>
                        {(doc.correspondent_name || doc.document_type_name) && (
                          <p className="text-xs text-slate-500 dark:text-slate-400">
                            {[doc.document_type_name, doc.correspondent_name]
                              .filter(Boolean)
                              .join(' · ')}
                          </p>
                        )}
                      </header>
                      <pre
                        style={{ fontSize: `${Math.round((14 * previewZoom) / 100)}px` }}
                        className={`whitespace-pre-wrap break-words leading-relaxed text-slate-800 dark:text-slate-200 ${
                          previewMono ? 'font-mono' : 'font-sans'
                        }`}
                      >
                        {previewText ||
                          doc.ocr_verified_text ||
                          doc.ocr_raw_text ||
                          'Kein Dokumenttext vorhanden.'}
                      </pre>
                    </article>
                  </div>
                </div>
              ) : (
                (() => {
                  const officeLabel = getOfficeFormatLabel(
                    previewMime || doc.mime_type,
                    doc.original_filename
                  );
                  const isExtractingNow =
                    doc.ocr_status === 'pending' &&
                    jobs.some(
                      (j) =>
                        j.job_type === 'ocr_extract' &&
                        (j.status === 'queued' || j.status === 'running')
                    );
                  return (
                    <div className="p-8 sm:p-10 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-center space-y-3">
                      <FileText className="w-8 h-8 text-teal-700 dark:text-teal-400 mx-auto" />
                      <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                        {officeLabel
                          ? isExtractingNow
                            ? `${officeLabel} — Text & Archiv-PDF werden gerade erstellt…`
                            : `${officeLabel} — Originaldatei`
                          : 'Direkte Vorschau für diesen Dateityp nicht verfügbar'}
                      </p>
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        {officeLabel
                          ? `${officeLabel} · ${formatBytes(doc.file_size)}`
                          : `Dateityp: ${previewMime || doc.mime_type} · ${formatBytes(doc.file_size)}`}
                      </p>
                      {officeLabel && !isExtractingNow && (
                        <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
                          Für die direkte Ansicht im Browser und auf dem iPhone steht die automatisch erzeugte Archiv-PDF zur Verfügung.
                        </p>
                      )}
                      <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                        {previewVariant === 'original' && !isExtractingNow && (
                          <button
                            type="button"
                            onClick={() => {
                              userSelectedVariantRef.current = true;
                              setPreviewVariant('archive');
                            }}
                            className="px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            Archiv-PDF anzeigen
                          </button>
                        )}
                        {effectiveCanDownload && (
                          <>
                            <button
                              type="button"
                              onClick={() => void handleDownload('original')}
                              className="px-4 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
                            >
                              <Download className="w-3.5 h-3.5" />
                              Originaldatei herunterladen
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleDownload('archive')}
                              className="px-4 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
                            >
                              <FileSearch className="w-3.5 h-3.5" />
                              Archiv-PDF herunterladen
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  );
                })()
              )}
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
                  <div className="flex items-center justify-between gap-2">
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                      Korrespondent / Absender
                    </label>
                    {effectiveCanWrite && (
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setQuickKind((k) =>
                              k === 'correspondents' ? null : 'correspondents'
                            );
                            setQuickName('');
                          }}
                          className="text-[11px] font-medium text-teal-700 dark:text-teal-400 hover:underline flex items-center gap-0.5 cursor-pointer"
                        >
                          <Plus className="w-3 h-3" />
                          Neu
                        </button>
                        {onOpenTaxonomyManager && (
                          <button
                            type="button"
                            onClick={() => onOpenTaxonomyManager('correspondents')}
                            className="text-[11px] text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 flex items-center gap-0.5 cursor-pointer"
                            title="Absender bearbeiten oder löschen"
                          >
                            <SlidersHorizontal className="w-3 h-3" />
                            Verwalten
                          </button>
                        )}
                      </div>
                    )}
                  </div>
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
                  {effectiveCanWrite && quickKind === 'correspondents' && (
                    <div className="flex items-center gap-1.5 pt-1">
                      <input
                        type="text"
                        value={quickName}
                        onChange={(e) => setQuickName(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            void handleQuickCreateTaxonomy('correspondents');
                          }
                        }}
                        placeholder="Neuer Absender…"
                        className="flex-1 px-2.5 py-1.5 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-md"
                      />
                      <button
                        type="button"
                        disabled={quickBusy || !quickName.trim()}
                        onClick={() => void handleQuickCreateTaxonomy('correspondents')}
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
                  )}
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                      Dokumenttyp
                    </label>
                    {effectiveCanWrite && (
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setQuickKind((k) =>
                              k === 'document_types' ? null : 'document_types'
                            );
                            setQuickName('');
                          }}
                          className="text-[11px] font-medium text-teal-700 dark:text-teal-400 hover:underline flex items-center gap-0.5 cursor-pointer"
                        >
                          <Plus className="w-3 h-3" />
                          Neu
                        </button>
                        {onOpenTaxonomyManager && (
                          <button
                            type="button"
                            onClick={() => onOpenTaxonomyManager('document_types')}
                            className="text-[11px] text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 flex items-center gap-0.5 cursor-pointer"
                            title="Dokumenttypen bearbeiten oder löschen"
                          >
                            <SlidersHorizontal className="w-3 h-3" />
                            Verwalten
                          </button>
                        )}
                      </div>
                    )}
                  </div>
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
                  {effectiveCanWrite && quickKind === 'document_types' && (
                    <div className="flex items-center gap-1.5 pt-1">
                      <input
                        type="text"
                        value={quickName}
                        onChange={(e) => setQuickName(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            void handleQuickCreateTaxonomy('document_types');
                          }
                        }}
                        placeholder="Neuer Dokumenttyp…"
                        className="flex-1 px-2.5 py-1.5 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-md"
                      />
                      <button
                        type="button"
                        disabled={quickBusy || !quickName.trim()}
                        onClick={() => void handleQuickCreateTaxonomy('document_types')}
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
                  )}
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

                <div className="sm:col-span-2 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                      Schlagwörter
                    </label>
                    {effectiveCanWrite && (
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setQuickKind((k) => (k === 'tags' ? null : 'tags'));
                            setQuickName('');
                          }}
                          className="text-[11px] font-medium text-teal-700 dark:text-teal-400 hover:underline flex items-center gap-0.5 cursor-pointer"
                        >
                          <Plus className="w-3 h-3" />
                          Neues Schlagwort
                        </button>
                        {onOpenTaxonomyManager && (
                          <button
                            type="button"
                            onClick={() => onOpenTaxonomyManager('tags')}
                            className="text-[11px] text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 flex items-center gap-0.5 cursor-pointer"
                            title="Schlagwörter bearbeiten oder löschen"
                          >
                            <SlidersHorizontal className="w-3 h-3" />
                            Verwalten
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {tags.map((t) => {
                      const active = selectedTagIds.includes(t.id);
                      return (
                        <button
                          key={t.id}
                          type="button"
                          disabled={!effectiveCanWrite}
                          onClick={() => toggleTag(t.id)}
                          className={`px-3 py-1 text-xs font-medium rounded-md border transition-colors flex items-center gap-1.5 cursor-pointer ${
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
                  </div>
                  {effectiveCanWrite && quickKind === 'tags' && (
                    <div className="p-2.5 rounded-lg bg-slate-50 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800 space-y-2">
                      <div className="flex items-center gap-1.5">
                        <input
                          type="text"
                          value={quickName}
                          onChange={(e) => setQuickName(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              void handleQuickCreateTaxonomy('tags');
                            }
                          }}
                          placeholder="Neues Schlagwort…"
                          className="flex-1 px-2.5 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-md"
                        />
                        <button
                          type="button"
                          disabled={quickBusy || !quickName.trim()}
                          onClick={() => void handleQuickCreateTaxonomy('tags')}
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
                    </div>
                  )}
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
                    In den Papierkorb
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
                    Hinweis: {doc.ocr_verification_notes || 'OCR-Text kann unten bei Bedarf manuell korrigiert werden.'}
                  </p>
                  <p className="font-mono tabular-nums">
                    Status: {ocrMeta?.label} · Konfidenz: {doc.ocr_confidence} % · Archiv-PDF (OCR):{' '}
                    {doc.archive_filename && doc.archive_size
                      ? `bereit (${formatBytes(doc.archive_size)})`
                      : 'wird beim Download erzeugt'}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {effectiveCanWrite &&
                    aiEnabled &&
                    doc.stored_filename &&
                    !isPasswordLocked &&
                    (doc.mime_type === 'application/pdf' || doc.mime_type.startsWith('image/')) && (
                      <button
                        type="button"
                        onClick={() => void handleTriggerJobs(['ai_ocr_extract'])}
                        className={`px-3 py-2 text-xs font-medium rounded-lg transition-colors whitespace-nowrap flex items-center gap-1.5 cursor-pointer ${
                          doc.ocr_status === 'needs_review' || !doc.ocr_raw_text.trim()
                            ? 'text-white bg-teal-700 hover:bg-teal-800'
                            : 'text-teal-700 dark:text-teal-300 border border-teal-300 dark:border-teal-800 hover:bg-teal-50 dark:hover:bg-teal-950/50'
                        }`}
                        title="Sendet das Bild oder PDF an das konfigurierte KI-Modell zur Texterkennung"
                      >
                        <Cpu className="w-3.5 h-3.5" />
                        Text per KI extrahieren
                      </button>
                    )}
                  {effectiveCanWrite && (
                    <button
                      type="button"
                      disabled={rebuildingArchive}
                      onClick={() => void handleRebuildArchivePdf()}
                      className="px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap flex items-center gap-1.5 cursor-pointer"
                    >
                      <FileSearch className="w-3.5 h-3.5" />
                      {rebuildingArchive ? 'Erzeugt PDF…' : 'Archiv-PDF (OCR) neu erzeugen'}
                    </button>
                  )}
                </div>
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
                    Bearbeitbarer Archivtext (OCR)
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
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Beim Speichern wird das durchsuchbare Archiv-PDF automatisch mit der aktuellen OCR-Textebene aktualisiert. Die Originaldatei bleibt unverändert.
                  </p>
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
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2 max-w-md">
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Dokument-Eigentümer
                  </label>
                  {!effectiveCanChangeOwner && (
                    <span className="text-[11px] text-slate-500 dark:text-slate-400">
                      Nur lesbar
                    </span>
                  )}
                </div>
                {effectiveCanChangeOwner ? (
                  <select
                    value={ownerId}
                    onChange={(e) => setOwnerId(e.target.value)}
                    className="w-full max-w-md px-3 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                  >
                    <option value="">Kein Eigentümer zugewiesen</option>
                    {ownerId && !users.some((u) => String(u.id) === ownerId) && (
                      <option value={ownerId}>
                        {doc.owner_name}
                        {doc.owner_username ? ` (@${doc.owner_username})` : ''}
                      </option>
                    )}
                    {users.map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.display_name} (@{u.username})
                      </option>
                    ))}
                  </select>
                ) : (
                  <div className="w-full max-w-md px-3 py-2 text-sm bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg text-slate-900 dark:text-slate-100 flex items-center justify-between gap-2">
                    <span className="font-medium truncate">
                      {doc.owner_id ? (
                        <>
                          {doc.owner_name}
                          {doc.owner_username ? (
                            <span className="font-normal text-slate-500 dark:text-slate-400">
                              {' '}
                              (@{doc.owner_username})
                            </span>
                          ) : null}
                        </>
                      ) : (
                        <span className="font-normal text-slate-500 dark:text-slate-400">
                          Kein Eigentümer zugewiesen
                        </span>
                      )}
                    </span>
                    {doc.access?.isOwner && (
                      <span className="text-[11px] font-medium text-teal-700 dark:text-teal-400 shrink-0">
                        Sie
                      </span>
                    )}
                  </div>
                )}

                {doc.access && (
                  <div className="max-w-md px-3 py-2 rounded-lg bg-slate-50/70 dark:bg-slate-950/60 border border-slate-200/80 dark:border-slate-800/80 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                    <span className="text-slate-500 dark:text-slate-400 font-medium">
                      Ihre Rechte an diesem Dokument:
                    </span>
                    <span className="text-slate-800 dark:text-slate-200">
                      {[
                        doc.access.canRead ? 'Lesen' : null,
                        doc.access.canDownload ? 'Herunterladen' : null,
                        doc.access.canWrite ? 'Bearbeiten' : null,
                        doc.access.canDelete ? 'Löschen' : null,
                        doc.access.canShare ? 'Freigeben' : null,
                        doc.access.canChangeOwner ? 'Eigentümer ändern' : null,
                      ]
                        .filter(Boolean)
                        .join(' · ') || 'Keine'}
                    </span>
                  </div>
                )}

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
                        {effectiveCanShare && (
                          <th className="py-2.5 px-4 text-right font-medium">Aktion</th>
                        )}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                      {aclList.length === 0 ? (
                        <tr>
                          <td
                            colSpan={effectiveCanShare ? 6 : 5}
                            className="py-6 text-center text-xs text-slate-500"
                          >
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
                              ? rule.principal_name ||
                                groups.find((g) => g.id === rule.principal_id)?.name ||
                                `Gruppe #${rule.principal_id}`
                              : rule.principal_name
                                ? rule.principal_username
                                  ? `${rule.principal_name} (@${rule.principal_username})`
                                  : rule.principal_name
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
                                {effectiveCanShare ? (
                                  <input
                                    type="checkbox"
                                    aria-label={`Lesen für ${label}`}
                                    checked={rule.can_read}
                                    onChange={() => toggleAclRuleFlag(idx, 'can_read')}
                                    className="rounded border-slate-300 text-teal-700 cursor-pointer"
                                  />
                                ) : rule.can_read ? (
                                  <Check
                                    className="w-4 h-4 text-teal-700 dark:text-teal-400 mx-auto"
                                    aria-label="Ja"
                                  />
                                ) : (
                                  <span className="text-xs text-slate-400" aria-label="Nein">
                                    —
                                  </span>
                                )}
                              </td>
                              <td className="py-2.5 px-3 text-center">
                                {effectiveCanShare ? (
                                  <input
                                    type="checkbox"
                                    aria-label={`Bearbeiten für ${label}`}
                                    checked={rule.can_write}
                                    onChange={() => toggleAclRuleFlag(idx, 'can_write')}
                                    className="rounded border-slate-300 text-teal-700 cursor-pointer"
                                  />
                                ) : rule.can_write ? (
                                  <Check
                                    className="w-4 h-4 text-teal-700 dark:text-teal-400 mx-auto"
                                    aria-label="Ja"
                                  />
                                ) : (
                                  <span className="text-xs text-slate-400" aria-label="Nein">
                                    —
                                  </span>
                                )}
                              </td>
                              <td className="py-2.5 px-3 text-center">
                                {effectiveCanShare ? (
                                  <input
                                    type="checkbox"
                                    aria-label={`Löschen für ${label}`}
                                    checked={rule.can_delete}
                                    onChange={() => toggleAclRuleFlag(idx, 'can_delete')}
                                    className="rounded border-slate-300 text-teal-700 cursor-pointer"
                                  />
                                ) : rule.can_delete ? (
                                  <Check
                                    className="w-4 h-4 text-teal-700 dark:text-teal-400 mx-auto"
                                    aria-label="Ja"
                                  />
                                ) : (
                                  <span className="text-xs text-slate-400" aria-label="Nein">
                                    —
                                  </span>
                                )}
                              </td>
                              {effectiveCanShare && (
                                <td className="py-2.5 px-4 text-right">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setAclList((prev) => prev.filter((_, i) => i !== idx))
                                    }
                                    className="text-xs text-red-600 dark:text-red-400 hover:underline cursor-pointer"
                                  >
                                    Entfernen
                                  </button>
                                </td>
                              )}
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
                            {ev.status === 'dismissed' ? 'Verworfen' : 'Im Kalender'}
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
