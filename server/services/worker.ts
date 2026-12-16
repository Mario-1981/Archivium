import type { DbAdapter } from '../db/adapter.ts';
import { extractDocumentTextFromBuffer } from './ocr.ts';
import { generateSearchableArchivePdf } from './archivePdf.ts';
import {
  categorizeDocumentWithAi,
  extractCalendarEventsWithAi,
  generateEmbeddingWithAi,
  getAiRuntimeStatus,
  getSettingMap,
  verifyOcrWithAi,
} from './ai.ts';
import { readDocumentFile } from './storage.ts';
import { inspectPdfProtection, isPdfBuffer } from './pdfProtection.ts';
import { resolveEffectiveAppSetting } from './systemVars.ts';

export type JobType =
  | 'ocr_extract'
  | 'ai_ocr_verify'
  | 'ai_categorize'
  | 'ai_embed'
  | 'ai_calendar_extract';

let processing = false;
let scheduled = false;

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
    if (aiStatus.autoVerifyOcr) {
      ids.push(await enqueueJob(db, documentId, 'ai_ocr_verify'));
    }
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
  if (scheduled) return;
  scheduled = true;
  setImmediate(() => {
    scheduled = false;
    void processQueue(db);
  });
}

export async function recoverStuckJobs(db: DbAdapter): Promise<void> {
  await db.run(
    `UPDATE async_jobs SET status = 'queued', error_message = 'Nach Server-Neustart neu eingereiht'
     WHERE status = 'running'`
  );
  scheduleWorkerTick(db);
}

async function processQueue(db: DbAdapter): Promise<void> {
  if (processing) return;
  processing = true;
  try {
    while (true) {
      const nextJob = await db.get<{
        id: number;
        document_id: number;
        job_type: JobType;
        attempts: number;
        max_attempts: number;
      }>(
        `SELECT id, document_id, job_type, attempts, max_attempts
         FROM async_jobs
         WHERE status = 'queued'
         ORDER BY id ASC
         LIMIT 1`
      );
      if (!nextJob) break;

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
      }
    }
  } finally {
    processing = false;
  }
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
  jobType: JobType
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
  }>(
    `SELECT id, title, original_filename, stored_filename, mime_type, owner_id,
            ocr_raw_text, ocr_verified_text, ai_summary
     FROM documents WHERE id = ?`,
    [documentId]
  );
  if (!doc) {
    throw new Error(`Dokument #${documentId} existiert nicht mehr.`);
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
    const ocrOut = await extractDocumentTextFromBuffer(fileBuffer, doc.mime_type, ocrLang);
    await db.run(
      `UPDATE documents
       SET ocr_raw_text = ?, ocr_status = ?, ocr_confidence = ?, updated_at = datetime('now')
       WHERE id = ?`,
      [ocrOut.text, ocrOut.text ? 'extracted' : 'needs_review', ocrOut.confidence, doc.id]
    );
    let archiveNote = '';
    try {
      await generateSearchableArchivePdf(db, doc.id);
      archiveNote = ' · Durchsuchbare Archiv-PDF erzeugt.';
    } catch (err) {
      console.warn(`Archiv-PDF-Erzeugung fehlgeschlagen (Dokument #${doc.id}):`, err);
    }
    return `OCR (${ocrOut.engine}): ${ocrOut.text.length} Zeichen erkannt (${ocrOut.confidence}% Konfidenz).${archiveNote}`;
  }

  const effectiveText = (doc.ocr_verified_text || doc.ocr_raw_text || '').trim();
  if (!effectiveText) {
    throw new Error('Kein extrahierter Text für die KI-Verarbeitung vorhanden.');
  }

  if (jobType === 'ai_ocr_verify') {
    const verification = await verifyOcrWithAi(db, doc.ocr_raw_text || effectiveText, doc.title);
    const notes =
      verification.issuesFound.length > 0
        ? `${verification.correctionsSummary} Hinweise: ${verification.issuesFound.join('; ')}`
        : verification.correctionsSummary;

    await db.run(
      `UPDATE documents
       SET ocr_verified_text = ?, ocr_status = 'ai_verified', ocr_verification_notes = ?,
           ocr_confidence = ?, updated_at = datetime('now')
       WHERE id = ?`,
      [verification.verifiedText, notes, verification.confidenceScore, doc.id]
    );
    let archiveNote = '';
    try {
      await generateSearchableArchivePdf(db, doc.id);
      archiveNote = ' · Archiv-PDF mit geprüftem Textlayer aktualisiert.';
    } catch (err) {
      console.warn(`Archiv-PDF-Aktualisierung fehlgeschlagen (Dokument #${doc.id}):`, err);
    }
    return `KI-OCR-Prüfung abgeschlossen (${verification.confidenceScore}% Qualität).${archiveNote}`;
  }

  if (jobType === 'ai_categorize') {
    const correspondents = await db.query<{ name: string }>('SELECT name FROM correspondents');
    const docTypes = await db.query<{ name: string }>('SELECT name FROM document_types');
    const tags = await db.query<{ name: string }>('SELECT name FROM tags');

    const result = await categorizeDocumentWithAi(
      db,
      effectiveText,
      doc.original_filename,
      correspondents.map((c) => c.name),
      docTypes.map((t) => t.name),
      tags.map((t) => t.name)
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

    for (const tagName of result.tags) {
      if (!tagName.trim()) continue;
      const tagId = await getOrCreateByName(db, 'tags', tagName);
      const exists = await db.get(
        'SELECT 1 FROM document_tags WHERE document_id = ? AND tag_id = ?',
        [doc.id, tagId]
      );
      if (!exists) {
        await db.run('INSERT INTO document_tags (document_id, tag_id) VALUES (?, ?)', [
          doc.id,
          tagId,
        ]);
      }
    }

    return `Kategorisiert als "${result.documentType}" (${result.correspondent}), ${result.tags.length} Schlagwörter.`;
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
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, 'pending_review', ?)`,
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
      ? `${inserted} Termin(e) aus Dokument in den Kalender vorgeschlagen.`
      : 'Keine konkreten Termine im Dokument erkannt.';
  }

  throw new Error(`Unbekannter Job-Typ: ${jobType}`);
}
