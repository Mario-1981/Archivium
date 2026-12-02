import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import type { DbAdapter } from '../db/adapter.ts';

export const UPLOADS_DIR = path.resolve(process.cwd(), 'data', 'uploads');
export const ARCHIVES_DIR = path.resolve(process.cwd(), 'data', 'archives');

export function resolveSafeUploadPath(filename: string): string | null {
  const base = path.basename(filename);
  if (!base) return null;
  const resolved = path.resolve(UPLOADS_DIR, base);
  if (!resolved.startsWith(UPLOADS_DIR + path.sep)) return null;
  return resolved;
}

export function resolveSafeArchivePath(filename: string): string | null {
  const base = path.basename(filename);
  if (!base) return null;
  const resolved = path.resolve(ARCHIVES_DIR, base);
  if (!resolved.startsWith(ARCHIVES_DIR + path.sep)) return null;
  return resolved;
}

export function removeArchivePdfFile(filename: string | null | undefined): void {
  if (!filename) return;
  const resolved = resolveSafeArchivePath(filename);
  if (resolved && fs.existsSync(resolved)) {
    try {
      fs.unlinkSync(resolved);
    } catch {
      // ignore unlink error
    }
  }
}

// WinAnsi safe sanitizer for pdf-lib StandardFonts (preserves German umlauts, ß, €, §, –, etc.)
function toWinAnsiSafe(input: string): string {
  const replacements: Record<string, string> = {
    '\u2013': '-',
    '\u2014': '-',
    '\u2018': "'",
    '\u2019': "'",
    '\u201C': '"',
    '\u201D': '"',
    '\u201E': '"',
    '\u2026': '...',
    '\u00A0': ' ',
    '\u202F': ' ',
    '\u200B': '',
    '\uFEFF': '',
    '\u2022': '*',
  };
  let out = '';
  for (const ch of input) {
    if (ch === '\r') continue;
    if (ch === '\t') {
      out += '  ';
      continue;
    }
    if (ch === '\n' || ch === '\f') {
      out += ch;
      continue;
    }
    if (replacements[ch] !== undefined) {
      out += replacements[ch];
      continue;
    }
    const code = ch.charCodeAt(0);
    // WinAnsi printable ASCII + Latin-1 Supplement + Euro sign
    if ((code >= 0x20 && code <= 0x7e) || (code >= 0xa0 && code <= 0xff) || code === 0x20ac) {
      out += ch;
    } else {
      out += ' ';
    }
  }
  return out;
}

function wrapTextLines(
  text: string,
  font: { widthOfTextAtSize: (t: string, s: number) => number },
  fontSize: number,
  maxWidth: number
): string[] {
  const safe = toWinAnsiSafe(text);
  const paragraphs = safe.split('\n');
  const lines: string[] = [];

  for (const para of paragraphs) {
    const trimmed = para.trimEnd();
    if (!trimmed) {
      lines.push('');
      continue;
    }
    const words = trimmed.split(/\s+/);
    let current = '';
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (font.widthOfTextAtSize(candidate, fontSize) <= maxWidth) {
        current = candidate;
      } else {
        if (current) lines.push(current);
        // Break overly long tokens cleanly
        if (font.widthOfTextAtSize(word, fontSize) > maxWidth) {
          let chunk = '';
          for (const ch of word) {
            if (font.widthOfTextAtSize(chunk + ch, fontSize) > maxWidth && chunk) {
              lines.push(chunk);
              chunk = ch;
            } else {
              chunk += ch;
            }
          }
          current = chunk;
        } else {
          current = word;
        }
      }
    }
    if (current) lines.push(current);
  }
  return lines;
}

function drawInvisibleOcrLayer(
  page: ReturnType<PDFDocument['getPages']>[number],
  font: Awaited<ReturnType<PDFDocument['embedFont']>>,
  pageText: string
): void {
  const clean = pageText.trim();
  if (!clean) return;

  const { width, height } = page.getSize();
  const marginX = Math.min(24, width * 0.05);
  const marginY = Math.min(24, height * 0.05);
  const usableWidth = Math.max(100, width - marginX * 2);
  const usableHeight = Math.max(100, height - marginY * 2);

  // Pick a sensible font size so all OCR lines fit neatly inside the page bounds
  let fontSize = 9;
  let lines = wrapTextLines(clean, font, fontSize, usableWidth);
  while (lines.length * (fontSize * 1.25) > usableHeight && fontSize > 4) {
    fontSize -= 1;
    lines = wrapTextLines(clean, font, fontSize, usableWidth);
  }

  const lineHeight = fontSize * 1.2;
  const maxLines = Math.max(1, Math.floor(usableHeight / lineHeight));
  const clipped = lines.slice(0, maxLines);

  let y = height - marginY - fontSize;
  for (const line of clipped) {
    if (line.trim()) {
      page.drawText(line, {
        x: marginX,
        y,
        size: fontSize,
        font,
        color: rgb(0, 0, 0),
        opacity: 0,
      });
    }
    y -= lineHeight;
    if (y < marginY) break;
  }
}

function splitTextAcrossPages(fullText: string, pageCount: number): string[] {
  if (pageCount <= 1) return [fullText];
  if (fullText.includes('\f')) {
    const parts = fullText.split('\f');
    if (parts.length === pageCount) return parts;
  }
  const allLines = fullText.split('\n');
  const perPage = Math.max(1, Math.ceil(allLines.length / pageCount));
  const chunks: string[] = [];
  for (let i = 0; i < pageCount; i++) {
    chunks.push(allLines.slice(i * perPage, (i + 1) * perPage).join('\n'));
  }
  return chunks;
}

export interface GeneratedArchivePdfResult {
  archiveFilename: string;
  archivePath: string;
  archiveSize: number;
  hasOcrLayer: boolean;
}

export async function generateSearchableArchivePdf(
  db: DbAdapter,
  documentId: number
): Promise<GeneratedArchivePdfResult> {
  const doc = await db.get<{
    id: number;
    archive_serial_number: string;
    title: string;
    original_filename: string;
    stored_filename: string | null;
    archive_filename: string | null;
    mime_type: string;
    document_date: string | null;
    ocr_raw_text: string;
    ocr_verified_text: string;
    ai_summary: string;
    correspondent_name: string | null;
    document_type_name: string | null;
  }>(
    `SELECT d.id, d.archive_serial_number, d.title, d.original_filename, d.stored_filename,
            d.archive_filename, d.mime_type, d.document_date, d.ocr_raw_text,
            d.ocr_verified_text, d.ai_summary,
            c.name AS correspondent_name,
            dt.name AS document_type_name
     FROM documents d
     LEFT JOIN correspondents c ON c.id = d.correspondent_id
     LEFT JOIN document_types dt ON dt.id = d.document_type_id
     WHERE d.id = ?`,
    [documentId]
  );

  if (!doc) {
    throw new Error(`Dokument #${documentId} nicht gefunden.`);
  }

  const effectiveText = (doc.ocr_verified_text || doc.ocr_raw_text || '').trim();
  const uploadPath = doc.stored_filename ? resolveSafeUploadPath(doc.stored_filename) : null;
  const hasBinaryUpload = Boolean(uploadPath && fs.existsSync(uploadPath));
  const mime = (doc.mime_type || '').split(';')[0].trim().toLowerCase();

  let pdfDoc: PDFDocument | null = null;

  // Case 1: Original is a PDF — load original pages & embed invisible OCR text layer
  if (hasBinaryUpload && uploadPath && mime === 'application/pdf') {
    try {
      const originalBytes = fs.readFileSync(uploadPath);
      pdfDoc = await PDFDocument.load(originalBytes, { ignoreEncryption: true });
      const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
      const pages = pdfDoc.getPages();
      if (effectiveText && pages.length > 0) {
        const pageChunks = splitTextAcrossPages(effectiveText, pages.length);
        for (let i = 0; i < pages.length; i++) {
          drawInvisibleOcrLayer(pages[i], font, pageChunks[i] || '');
        }
      }
    } catch (err) {
      console.warn(`Archiv-PDF: Original-PDF #${doc.id} konnte nicht direkt geladen werden, nutze Text-Archiv-Fallback:`, err);
      pdfDoc = null;
    }
  }

  // Case 2: Original is PNG or JPEG image — embed image on page + invisible OCR text layer
  if (
    !pdfDoc &&
    hasBinaryUpload &&
    uploadPath &&
    (mime === 'image/png' || mime === 'image/jpeg' || mime === 'image/jpg')
  ) {
    try {
      const imgBytes = fs.readFileSync(uploadPath);
      pdfDoc = await PDFDocument.create();
      const embeddedImg =
        mime === 'image/png' ? await pdfDoc.embedPng(imgBytes) : await pdfDoc.embedJpg(imgBytes);
      const imgWidth = embeddedImg.width || 595;
      const imgHeight = embeddedImg.height || 842;

      // Fit proportionally into A4 width (595pt) while preserving aspect ratio
      const targetWidth = 595.28;
      const scale = targetWidth / imgWidth;
      const targetHeight = Math.max(200, imgHeight * scale);
      const page = pdfDoc.addPage([targetWidth, targetHeight]);
      page.drawImage(embeddedImg, {
        x: 0,
        y: 0,
        width: targetWidth,
        height: targetHeight,
      });

      if (effectiveText) {
        const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
        drawInvisibleOcrLayer(page, font, effectiveText);
      }
    } catch (err) {
      console.warn(`Archiv-PDF: Bild #${doc.id} konnte nicht eingebettet werden, nutze Text-Archiv-Fallback:`, err);
      pdfDoc = null;
    }
  }

  // Case 3: Text document, unsupported image (e.g. WebP), or text-only/seeded archival document
  if (!pdfDoc) {
    pdfDoc = await PDFDocument.create();
    const fontRegular = await pdfDoc.embedFont(StandardFonts.Helvetica);
    const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

    const pageWidth = 595.28; // A4
    const pageHeight = 841.89;
    const margin = 48;
    const contentWidth = pageWidth - margin * 2;

    let page = pdfDoc.addPage([pageWidth, pageHeight]);
    let y = pageHeight - margin;

    // Archival Header Block
    const metaLine = [
      doc.archive_serial_number,
      doc.document_type_name || null,
      doc.correspondent_name || null,
      doc.document_date || null,
    ]
      .filter(Boolean)
      .join('  |  ');

    page.drawText(toWinAnsiSafe(metaLine || doc.archive_serial_number), {
      x: margin,
      y,
      size: 9,
      font: fontBold,
      color: rgb(0.06, 0.46, 0.43),
    });
    y -= 18;

    const titleLines = wrapTextLines(doc.title || doc.original_filename, fontBold, 14, contentWidth);
    for (const tl of titleLines) {
      page.drawText(tl, {
        x: margin,
        y,
        size: 14,
        font: fontBold,
        color: rgb(0.06, 0.09, 0.16),
      });
      y -= 19;
    }

    page.drawLine({
      start: { x: margin, y: y + 4 },
      end: { x: pageWidth - margin, y: y + 4 },
      thickness: 0.75,
      color: rgb(0.82, 0.85, 0.89),
    });
    y -= 16;

    const bodyText = effectiveText || '(Kein OCR- oder Dokumenttext vorhanden)';
    const bodyLines = wrapTextLines(bodyText, fontRegular, 10.5, contentWidth);
    const lineStep = 14.5;

    for (const line of bodyLines) {
      if (y < margin + 20) {
        page = pdfDoc.addPage([pageWidth, pageHeight]);
        y = pageHeight - margin;
      }
      if (line.trim()) {
        page.drawText(line, {
          x: margin,
          y,
          size: 10.5,
          font: fontRegular,
          color: rgb(0.12, 0.16, 0.23),
        });
      }
      y -= lineStep;
    }
  }

  // Embed standard PDF metadata
  pdfDoc.setTitle(toWinAnsiSafe(doc.title || doc.original_filename));
  pdfDoc.setSubject(
    toWinAnsiSafe(
      [doc.archive_serial_number, doc.document_type_name, doc.correspondent_name]
        .filter(Boolean)
        .join(' - ')
    )
  );
  if (doc.ai_summary) {
    pdfDoc.setKeywords([toWinAnsiSafe(doc.ai_summary.slice(0, 200))]);
  }
  pdfDoc.setCreator('Archivium DMS');
  pdfDoc.setProducer('Archivium OCR-Archiv');
  pdfDoc.setModificationDate(new Date());

  const pdfBytes = await pdfDoc.save();

  if (!fs.existsSync(ARCHIVES_DIR)) {
    fs.mkdirSync(ARCHIVES_DIR, { recursive: true });
  }

  const nextFilename = `archive-${doc.id}-${crypto.randomUUID()}.pdf`;
  const targetPath = resolveSafeArchivePath(nextFilename);
  if (!targetPath) {
    throw new Error('Ungültiger Archiv-Dateipfad.');
  }

  fs.writeFileSync(targetPath, Buffer.from(pdfBytes));

  // Remove superseded archive file after the new one is safely written
  if (doc.archive_filename && doc.archive_filename !== nextFilename) {
    removeArchivePdfFile(doc.archive_filename);
  }

  await db.run(
    `UPDATE documents
     SET archive_filename = ?, archive_size = ?, updated_at = datetime('now')
     WHERE id = ?`,
    [nextFilename, pdfBytes.length, doc.id]
  );

  return {
    archiveFilename: nextFilename,
    archivePath: targetPath,
    archiveSize: pdfBytes.length,
    hasOcrLayer: effectiveText.length > 0,
  };
}
