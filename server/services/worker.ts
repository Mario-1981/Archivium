import type { DbAdapter } from '../db/adapter.ts';
import { extractDocumentTextFromBuffer } from './ocr.ts';
import { generateSearchableArchivePdf } from './archivePdf.ts';
import {
  categorizeDocumentWithAi,
  extractCalendarEventsWithAi,
  extractDocumentTextWithAi,
  generateEmbeddingWithAi,
  getAiRuntimeStatus,
  getSettingMap,
  isDateLikeTag,
} from './ai.ts';
import { readDocumentFile } from './storage.ts';
import { inspectPdfProtection, isPdfBuffer } from './pdfProtection.ts';
import { resolveEffectiveAppSetting } from './systemVars.ts';
import { loadAuthUser } from './security.ts';
import { getScopedTaxonomyForUser } from './taxonomy.ts';

export type JobType =
  | 'ocr_extract'
  | 'ai_ocr_extract'
  | 'ai_categorize'
  | 'ai_embed'
  | 'ai_calendar_extract';

let processing = false;
let scheduled = false;
let draining = false;
let activeProcessingPromise: Promise<void> | null = null;

export function isWorkerBusy(): boolean {
  return processing;
}

export function isWorkerDraining(): boolean {
  return draining;
}

export async function enqueueJob(
  db: DbAdapter,
  documentId: number,
  jobType: JobType,
  payload: Record<string, unknown> = {}
): Promise<number> {
  const res = await db.run(
    `INSERT INTO async_jobs (document_id, job_type, status, payload_json, result_summary, error_message)
     VALUES (?, ?, 'queued', ?, '', '')`,
    [documentId, jobType, JSON.stringify(payload)]
  );
  scheduleWorkerTick(db);
  return res.lastInsertRowid;
}

export async function enqueueDocumentPipeline(
  db: DbAdapter,
  documentId: number,
  options: { hasFile: boolean; runAi?: boolean }
): Promise<number[]> {
  const ids: number[] = [];
  if (options.hasFile) {
    ids.push(await enqueueJob(db, documentId, 'ocr_extract'));
  }

  const aiStatus = await getAiRuntimeStatus(db);
  if ((options.runAi ?? true) && aiStatus.enabled) {
    if (aiStatus.autoCategorize) {
      ids.push(await enqueueJob(db, documentId, 'ai_categorize'));
    }
    if (aiStatus.autoEmbed) {
      ids.push(await enqueueJob(db, documentId, 'ai_embed'));
    }
    if (aiStatus.autoCalendarExtract) {
      ids.push(await enqueueJob(db, documentId, 'ai_calendar_extract'));
    }
  }
  return ids;
}

export function scheduleWorkerTick(db: DbAdapter): void {
  if (draining || scheduled) return;
  scheduled = true;
  setImmediate(() => {
    scheduled = false;
    if (draining) return;
    void processQueue(db);
  });
}

export async function stopWorkerAndDrain(timeoutMs = 45_000): Promise<{ drained: boolean }> {
  draining = true;
  if (!activeProcessingPromise) {
    return { drained: true };
  }
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    const drained = await Promise.race<boolean>([
      activeProcessingPromise.then(() => true),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), Math.max(100, timeoutMs));
        timer.unref?.();
      }),
    ]);
    return { drained };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function recoverStuckJobs(
  db: DbAdapter
): Promise<{ requeuedJobs: number; failedPoisonJobs: number; recoveredDocuments: number }> {
  draining = false;

  // 1. Fail poison-pill jobs that were left 'running' across restarts and already reached max_attempts.
  //    Without this cap, a document triggering a native/worker crash would cause an infinite crash loop.
  const poisonJobs = await db.query<{
    id: number;
    document_id: number | null;
    job_type: string;
    attempts: number;
    max_attempts: number;
  }>(
    `SELECT id, document_id, job_type, attempts, max_attempts
     FROM async_jobs
     WHERE status = 'running'
       AND attempts >= max_attempts`
  );

  let failedPoisonJobs = 0;
  for (const job of poisonJobs) {
    const poisonMsg = `Job nach ${job.attempts} unterbrochenen Versuchen automatisch gestoppt (Schutz vor Neustart-Schleife). Bitte Originaldatei prüfen oder Job manuell neu starten.`;
    await db.run(
      `UPDATE async_jobs
       SET status = 'failed',
           error_message = ?,
           completed_at = datetime('now')
       WHERE id = ?`,
      [poisonMsg, job.id]
    );
    if (job.job_type === 'ocr_extract' && job.document_id !== null) {
      await db.run(
        `UPDATE documents
         SET ocr_status = 'needs_review',
             ocr_verification_notes = ?,
             updated_at = datetime('now')
         WHERE id = ? AND ocr_status = 'pending'`,
        [
          'Automatische OCR wurde nach wiederholten Verarbeitungsabbrüchen übersprungen. Bitte Datei prüfen oder OCR manuell erneut starten.',
          job.document_id,
        ]
      );
    }
    failedPoisonJobs += 1;
  }

  // 2. Requeue legitimately interrupted jobs that still have retry attempts left.
  const requeued = await db.run(
    `UPDATE async_jobs
     SET status = 'queued',
         error_message = 'Nach Server-Neustart neu eingereiht'
     WHERE status = 'running'
       AND attempts < max_attempts`
  );
  const requeuedJobs = Number(requeued.changes || 0);

  // 3. Recover orphaned non-deleted documents still in 'pending' OCR status without any queued/running
  //    or already-failed ocr_extract job.
  const orphanedDocs = await db.query<{
    id: number;
    stored_filename: string | null;
    ai_categorized: number | null;
    embedding_json: string | null;
  }>(
    `SELECT d.id, d.stored_filename, d.ai_categorized, d.embedding_json
     FROM documents d
     WHERE d.deleted_at IS NULL
       AND d.ocr_status = 'pending'
       AND NOT EXISTS (
         SELECT 1 FROM async_jobs j
         WHERE j.document_id = d.id
           AND j.status IN ('queued', 'running')
       )
       AND NOT EXISTS (
         SELECT 1 FROM async_jobs j
         WHERE j.document_id = d.id
           AND j.job_type = 'ocr_extract'
           AND j.status = 'failed'
       )
     ORDER BY d.id ASC`
  );

  let recoveredDocuments = 0;
  if (orphanedDocs.length > 0) {
    const aiStatus = await getAiRuntimeStatus(db);
    for (const doc of orphanedDocs) {
      await db.run(
        `INSERT INTO async_jobs (document_id, job_type, status, payload_json, result_summary, error_message)
         VALUES (?, 'ocr_extract', 'queued', '{}', '', 'Nach Server-Neustart automatisch nachgezogen')`,
        [doc.id]
      );

      if (aiStatus.enabled) {
        if (aiStatus.autoCategorize && !doc.ai_categorized) {
          await db.run(
            `INSERT INTO async_jobs (document_id, job_type, status, payload_json, result_summary, error_message)
             VALUES (?, 'ai_categorize', 'queued', '{}', '', '')`,
            [doc.id]
          );
        }
        if (aiStatus.autoEmbed && !doc.embedding_json) {
          await db.run(
            `INSERT INTO async_jobs (document_id, job_type, status, payload_json, result_summary, error_message)
             VALUES (?, 'ai_embed', 'queued', '{}', '', '')`,
            [doc.id]
          );
        }
        if (aiStatus.autoCalendarExtract) {
          const doneCal = await db.get<{ id: number }>(
            `SELECT id FROM async_jobs
             WHERE document_id = ? AND job_type = 'ai_calendar_extract' AND status = 'completed'
             LIMIT 1`,
            [doc.id]
          );
          if (!doneCal) {
            await db.run(
              `INSERT INTO async_jobs (document_id, job_type, status, payload_json, result_summary, error_message)
               VALUES (?, 'ai_calendar_extract', 'queued', '{}', '', '')`,
              [doc.id]
            );
          }
        }
      }
      recoveredDocuments += 1;
    }
  }

  if (requeuedJobs > 0 || failedPoisonJobs > 0 || recoveredDocuments > 0) {
    console.log(
      `[worker] Recovery nach Neustart: ${requeuedJobs} unterbrochene(r) Job(s) neu eingereiht, ${failedPoisonJobs} fehlgeschlagene(r) Job(s) nach max. Versuchen gestoppt, ${recoveredDocuments} verwaiste(s) Dokument(e) wieder aufgenommen.`
    );
  }

  scheduleWorkerTick(db);
  return { requeuedJobs, failedPoisonJobs, recoveredDocuments };
}

async function processQueue(db: DbAdapter): Promise<void> {
  if (processing || draining) return;
  processing = true;

  const runLoop = async () => {
    try {
      while (!draining) {
        const nextJob = await db.get<{
          id: number;
          document_id: number;
          job_type: string;
          attempts: number;
          max_attempts: number;
        }>(
          `SELECT id, document_id, job_type, attempts, max_attempts
           FROM async_jobs
           WHERE status = 'queued'
           ORDER BY id ASC
           LIMIT 1`
        );
        if (!nextJob || draining) break;

        const startMs = Date.now();
        await db.run(
          `UPDATE async_jobs
           SET status = 'running', attempts = attempts + 1, started_at = datetime('now'), error_message = ''
           WHERE id = ?`,
          [nextJob.id]
        );

        try {
          const summary = await executeSingleJob(db, nextJob.document_id, nextJob.job_type);
          const durationMs = Date.now() - startMs;
          await db.run(
            `UPDATE async_jobs
             SET status = 'completed', result_summary = ?, duration_ms = ?, completed_at = datetime('now')
             WHERE id = ?`,
            [summary, durationMs, nextJob.id]
          );
        } catch (err: unknown) {
          const durationMs = Date.now() - startMs;
          const message = err instanceof Error ? err.message : 'Unbekannter Verarbeitungsfehler';
          await db.run(
            `UPDATE async_jobs
             SET status = 'failed', error_message = ?, duration_ms = ?, completed_at = datetime('now')
             WHERE id = ?`,
            [message.slice(0, 600), durationMs, nextJob.id]
          );
          if (nextJob.job_type === 'ocr_extract' && nextJob.document_id) {
            await db.run(
              `UPDATE documents
               SET ocr_status = 'needs_review',
                   ocr_verification_notes = ?,
                   updated_at = datetime('now')
               WHERE id = ? AND ocr_status = 'pending'`,
              [`OCR-Fehler: ${message.slice(0, 280)}`, nextJob.document_id]
            );
          }
        }
      }
    } finally {
      processing = false;
      activeProcessingPromise = null;
    }
  };

  activeProcessingPromise = runLoop();
  await activeProcessingPromise;
}

async function getOrCreateByName(
  db: DbAdapter,
  table: 'correspondents' | 'document_types' | 'tags',
  name: string
): Promise<number> {
  const clean = name.trim().slice(0, 120);
  const existing = await db.get<{ id: number }>(
    `SELECT id FROM ${table} WHERE LOWER(name) = LOWER(?)`,
    [clean]
  );
  if (existing) return existing.id;

  const inserted =
    table === 'document_types'
      ? await db.run(`INSERT INTO document_types (name, description) VALUES (?, '')`, [clean])
      : await db.run(`INSERT INTO ${table} (name) VALUES (?)`, [clean]);
  return inserted.lastInsertRowid;
}

async function executeSingleJob(
  db: DbAdapter,
  documentId: number,
  jobType: string
): Promise<string> {
  const doc = await db.get<{
    id: number;
    title: string;
    original_filename: string;
    stored_filename: string | null;
    mime_type: string;
    owner_id: number | null;
    ocr_raw_text: string;
    ocr_verified_text: string;
    ai_summary: string;
    deleted_at: string | null;
  }>(
    `SELECT id, title, original_filename, stored_filename, mime_type, owner_id,
            ocr_raw_text, ocr_verified_text, ai_summary, deleted_at
     FROM documents WHERE id = ?`,
    [documentId]
  );
  if (!doc) {
    throw new Error(`Dokument #${documentId} existiert nicht mehr.`);
  }
  if (doc.deleted_at) {
    return 'Dokument befindet sich im Papierkorb — Verarbeitung übersprungen.';
  }

  const aiStatus = await getAiRuntimeStatus(db);

  if (jobType === 'ocr_extract') {
    if (!doc.stored_filename) {
      await db.run(
        `UPDATE documents SET ocr_status = 'extracted', ocr_confidence = 100, updated_at = datetime('now') WHERE id = ?`,
        [doc.id]
      );
      try {
        await generateSearchableArchivePdf(db, doc.id);
      } catch (err) {
        console.warn(`Archiv-PDF-Erzeugung fehlgeschlagen (Dokument #${doc.id}):`, err);
      }
      return 'Direkttext bereits vorhanden — Archiv-PDF erzeugt.';
    }
    const fileBuffer = await readDocumentFile('uploads', doc.stored_filename);
    if (!fileBuffer) {
      throw new Error('Originaldatei für OCR nicht im Speicher gefunden.');
    }

    if (
      isPdfBuffer(fileBuffer, doc.mime_type, doc.original_filename) &&
      (await inspectPdfProtection(fileBuffer)) === 'password_required'
    ) {
      await db.run(
        `UPDATE documents
         SET ocr_status = 'password_required',
             ocr_confidence = 0,
             ocr_verification_notes = ?,
             updated_at = datetime('now')
         WHERE id = ?`,
        [
          'Dieses PDF ist passwortgeschützt. Öffnen Sie die Dokumentdetails, um das Passwort einmalig einzugeben oder Ihre persönliche Passwortliste anzuwenden.',
          doc.id,
        ]
      );
      return 'PDF ist passwortgeschützt — Wartet auf Entsperrung durch Benutzer.';
    }

    const settings = await getSettingMap(db);
    const ocrLang = resolveEffectiveAppSetting('OCR_LANGUAGE', settings).value;
    const ocrOut = await extractDocumentTextFromBuffer(
      fileBuffer,
      doc.mime_type,
      ocrLang,
      doc.original_filename
    );

    let finalText = ocrOut.text.trim();
    let finalEngine = ocrOut.engine;
    let finalConfidence = ocrOut.confidence;
    let verificationNote = '';

    // Automatic AI fallback ONLY when local OCR found no usable text (< 15 chars)
    const supportsAiVision =
      doc.mime_type === 'application/pdf' || doc.mime_type.startsWith('image/');
    if (
      finalText.length < 15 &&
      supportsAiVision &&
      aiStatus.enabled &&
      aiStatus.ocrFallbackOnEmpty
    ) {
      try {
        const aiOcr = await extractDocumentTextWithAi(
          db,
          fileBuffer,
          doc.mime_type,
          doc.original_filename
        );
        if (aiOcr.text.trim().length >= 5) {
          finalText = aiOcr.text.trim();
          finalEngine = `ai-ocr-fallback:${aiOcr.model}`;
          finalConfidence = 88;
          verificationNote = `Lokale OCR ohne Ergebnis — Text automatisch per KI-Fallback (${aiOcr.model}) aus ${doc.mime_type === 'application/pdf' ? 'PDF' : 'Bild'} extrahiert.`;
        } else {
          verificationNote = `Lokale OCR und KI-Fallback (${aiOcr.model}) konnten keinen lesbaren Text erkennen.`;
        }
      } catch (err: unknown) {
        const errMsg = err instanceof Error ? err.message : 'Unbekannter KI-Fehler';
        verificationNote = `Lokale OCR ohne Ergebnis · KI-Fallback nicht möglich: ${errMsg.slice(0, 220)}`;
      }
    }

    await db.run(
      `UPDATE documents
       SET ocr_raw_text = ?,
           ocr_status = ?,
           ocr_confidence = ?,
           ocr_verification_notes = CASE WHEN ? <> '' THEN ? ELSE ocr_verification_notes END,
           updated_at = datetime('now')
       WHERE id = ?`,
      [
        finalText,
        finalText ? 'extracted' : 'needs_review',
        finalConfidence,
        verificationNote,
        verificationNote,
        doc.id,
      ]
    );
    let archiveNote = '';
    try {
      await generateSearchableArchivePdf(db, doc.id);
      archiveNote = ' · Durchsuchbare Archiv-PDF erzeugt.';
    } catch (err) {
      console.warn(`Archiv-PDF-Erzeugung fehlgeschlagen (Dokument #${doc.id}):`, err);
    }
    return `OCR (${finalEngine}): ${finalText.length} Zeichen erkannt (${finalConfidence}% Konfidenz).${archiveNote}`;
  }

  if (jobType === 'ai_ocr_extract') {
    if (!aiStatus.enabled) {
      throw new Error('KI ist derzeit deaktiviert oder nicht konfiguriert.');
    }
    if (!doc.stored_filename) {
      throw new Error('Keine Originaldatei (Bild/PDF) für KI-Texterkennung vorhanden.');
    }
    const fileBuffer = await readDocumentFile('uploads', doc.stored_filename);
    if (!fileBuffer) {
      throw new Error('Originaldatei nicht im Speicher gefunden.');
    }
    if (
      isPdfBuffer(fileBuffer, doc.mime_type, doc.original_filename) &&
      (await inspectPdfProtection(fileBuffer)) === 'password_required'
    ) {
      throw new Error('PDF ist passwortgeschützt — bitte zuerst in den Dokumentdetails entsperren.');
    }

    const aiOcr = await extractDocumentTextWithAi(
      db,
      fileBuffer,
      doc.mime_type,
      doc.original_filename
    );
    const extracted = aiOcr.text.trim();
    if (!extracted) {
      const emptyNote = `KI-Textextraktion (${aiOcr.model}) konnte keinen lesbaren Text erkennen.`;
      await db.run(
        `UPDATE documents
         SET ocr_status = CASE WHEN TRIM(ocr_raw_text) = '' AND TRIM(ocr_verified_text) = '' THEN 'needs_review' ELSE ocr_status END,
             ocr_verification_notes = ?,
             updated_at = datetime('now')
         WHERE id = ?`,
        [emptyNote, doc.id]
      );
      return emptyNote;
    }

    const note = `Text manuell per KI (${aiOcr.model}) aus ${doc.mime_type === 'application/pdf' ? 'PDF' : 'Bild'} extrahiert (${extracted.length} Zeichen).`;
    await db.run(
      `UPDATE documents
       SET ocr_raw_text = ?,
           ocr_verified_text = CASE WHEN TRIM(ocr_verified_text) = '' THEN ? ELSE ocr_verified_text END,
           ocr_status = 'extracted',
           ocr_confidence = 88,
           ocr_verification_notes = ?,
           updated_at = datetime('now')
       WHERE id = ?`,
      [extracted, extracted, note, doc.id]
    );

    let archiveNote = '';
    try {
      await generateSearchableArchivePdf(db, doc.id);
      archiveNote = ' · Durchsuchbare Archiv-PDF aktualisiert.';
    } catch (err) {
      console.warn(`Archiv-PDF-Erzeugung fehlgeschlagen (Dokument #${doc.id}):`, err);
    }
    return `KI-OCR (${aiOcr.model}): ${extracted.length} Zeichen extrahiert.${archiveNote}`;
  }

  if (jobType === 'ai_ocr_verify') {
    return 'Übersprungen: KI-OCR-Prüfung wurde entfernt.';
  }

  const effectiveText = (doc.ocr_verified_text || doc.ocr_raw_text || '').trim();
  if (!effectiveText) {
    throw new Error('Kein extrahierter Text für die KI-Verarbeitung vorhanden.');
  }

  if (jobType === 'ai_categorize') {
    let correspondentNames: string[] = [];
    let docTypeNames: string[] = [];
    let tagNames: string[] = [];

    if (doc.owner_id !== null && doc.owner_id !== undefined) {
      const owner = await loadAuthUser(db, Number(doc.owner_id));
      if (owner) {
        const scoped = await getScopedTaxonomyForUser(db, owner);
        correspondentNames = scoped.correspondents.map((c) => c.name);
        docTypeNames = scoped.documentTypes.map((t) => t.name);
        tagNames = scoped.tags.map((t) => t.name);
      }
    }

    const result = await categorizeDocumentWithAi(
      db,
      effectiveText,
      doc.original_filename,
      correspondentNames,
      docTypeNames,
      tagNames
    );

    const correspondentId = result.correspondent
      ? await getOrCreateByName(db, 'correspondents', result.correspondent)
      : null;
    const documentTypeId = result.documentType
      ? await getOrCreateByName(db, 'document_types', result.documentType)
      : null;

    await db.run(
      `UPDATE documents
       SET title = ?, correspondent_id = ?, document_type_id = ?,
           document_date = COALESCE(?, document_date),
           ai_summary = ?, ai_categorized = 1, updated_at = datetime('now')
       WHERE id = ?`,
      [
        result.suggestedTitle || doc.title,
        correspondentId,
        documentTypeId,
        result.documentDate,
        result.summary,
        doc.id,
      ]
    );

    let attachedTags = 0;
    for (const tagName of result.tags) {
      const cleanTag = tagName.trim();
      if (!cleanTag || isDateLikeTag(cleanTag)) continue;
      const tagId = await getOrCreateByName(db, 'tags', cleanTag);
      const exists = await db.get(
        'SELECT 1 FROM document_tags WHERE document_id = ? AND tag_id = ?',
        [doc.id, tagId]
      );
      if (!exists) {
        await db.run('INSERT INTO document_tags (document_id, tag_id) VALUES (?, ?)', [
          doc.id,
          tagId,
        ]);
        attachedTags += 1;
      }
    }

    return `Kategorisiert als "${result.documentType}" (${result.correspondent}), ${attachedTags} Schlagwörter.`;
  }

  if (jobType === 'ai_embed') {
    const textForEmbedding = `${doc.title}\n${doc.ai_summary}\n${effectiveText}`;
    const vector = await generateEmbeddingWithAi(db, textForEmbedding);
    await db.run(
      `UPDATE documents SET embedding_json = ?, updated_at = datetime('now') WHERE id = ?`,
      [JSON.stringify(vector), doc.id]
    );
    return `Embedding erzeugt (${vector.length} Dimensionen).`;
  }

  if (jobType === 'ai_calendar_extract') {
    const existingCatRows = await db.query<{ name: string }>(
      'SELECT name FROM calendar_categories ORDER BY name ASC'
    );
    const events = await extractCalendarEventsWithAi(
      db,
      effectiveText,
      doc.title,
      existingCatRows.map((c) => c.name)
    );
    let inserted = 0;
    for (const ev of events) {
      const duplicate = await db.get<{ id: number }>(
        `SELECT id FROM calendar_events WHERE document_id = ? AND event_date = ? AND title = ?`,
        [doc.id, ev.eventDate, ev.title]
      );
      if (duplicate) continue;

      const cleanCategory = String(ev.category || 'Termin').trim().slice(0, 60) || 'Termin';
      const existingCat = await db.get<{ name: string }>(
        'SELECT name FROM calendar_categories WHERE LOWER(name) = LOWER(?)',
        [cleanCategory]
      );
      let finalCategory = existingCat?.name ?? cleanCategory;
      if (!existingCat) {
        try {
          await db.run(
            'INSERT INTO calendar_categories (name, color, description) VALUES (?, ?, ?)',
            [finalCategory, '#0f766e', '']
          );
        } catch {
          // ignore race condition
        }
      }

      await db.run(
        `INSERT INTO calendar_events
          (document_id, owner_id, title, description, event_date, event_time, category, ai_extracted, status, reminder_days)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, 'confirmed', ?)`,
        [
          doc.id,
          doc.owner_id,
          ev.title,
          ev.description,
          ev.eventDate,
          ev.eventTime || null,
          finalCategory,
          Number.isFinite(ev.reminderDays) ? ev.reminderDays : 3,
        ]
      );
      inserted++;
    }
    return inserted > 0
      ? `${inserted} Termin(e) aus Dokument automatisch in den Kalender eingetragen.`
      : 'Keine konkreten Termine im Dokument erkannt.';
  }

  throw new Error(`Unbekannter Job-Typ: ${jobType}`);
}
