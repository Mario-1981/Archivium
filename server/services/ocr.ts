import fs from 'node:fs/promises';
import { createWorker } from 'tesseract.js';

export interface OcrExtractionOutput {
  text: string;
  engine: string;
  confidence: number;
}

interface PdfParseV2Result {
  text?: string;
  pages?: Array<{ num?: number; text?: string }>;
}

interface PdfParseV2Instance {
  getText(): Promise<PdfParseV2Result>;
  destroy(): Promise<void>;
}

interface PdfParseModuleShape {
  PDFParse?: new (options: { data: Uint8Array | Buffer }) => PdfParseV2Instance;
  default?: ((data: Buffer) => Promise<{ text?: string }>) | { PDFParse?: PdfParseModuleShape['PDFParse'] };
}

async function extractPdfTextWithPdfParse(buffer: Buffer): Promise<string> {
  const mod = (await import('pdf-parse')) as unknown as PdfParseModuleShape;
  const PDFParseCtor =
    mod.PDFParse ??
    (typeof mod.default === 'object' && mod.default !== null ? mod.default.PDFParse : undefined);

  if (typeof PDFParseCtor === 'function') {
    const parser = new PDFParseCtor({ data: new Uint8Array(buffer) });
    try {
      const parsed = await parser.getText();
      if (Array.isArray(parsed.pages) && parsed.pages.length > 0) {
        return parsed.pages
          .map((page) => (page.text || '').trim())
          .filter(Boolean)
          .join('\n\n')
          .trim();
      }
      return (parsed.text || '').replace(/--\s*\d+\s+of\s+\d+\s*--/gi, '').trim();
    } finally {
      await parser.destroy().catch(() => {});
    }
  }

  if (typeof mod.default === 'function') {
    const parsed = await mod.default(buffer);
    return (parsed?.text || '').trim();
  }

  throw new Error('Unsupported pdf-parse module export');
}

export async function extractDocumentText(
  filePath: string,
  mimeType: string,
  ocrLanguage = 'deu+eng'
): Promise<OcrExtractionOutput> {
  const buffer = await fs.readFile(filePath);
  return extractDocumentTextFromBuffer(buffer, mimeType, ocrLanguage);
}

export async function extractDocumentTextFromBuffer(
  buffer: Buffer,
  mimeType: string,
  ocrLanguage = 'deu+eng'
): Promise<OcrExtractionOutput> {
  if (
    mimeType.startsWith('text/') ||
    mimeType === 'application/json' ||
    mimeType === 'application/xml'
  ) {
    return {
      text: buffer.toString('utf-8').trim(),
      engine: 'direct-text',
      confidence: 100,
    };
  }

  if (mimeType === 'application/pdf') {
    try {
      const text = await extractPdfTextWithPdfParse(buffer);
      if (text.length >= 20) {
        return {
          text,
          engine: 'pdf-text-layer',
          confidence: 96,
        };
      }
    } catch (err) {
      console.warn('PDF text extraction failed:', err);
    }

    return {
      text: '',
      engine: 'pdf-empty-scan',
      confidence: 0,
    };
  }

  if (mimeType.startsWith('image/')) {
    try {
      const safeLang = /^[a-z]{3}(\+[a-z]{3}){0,4}$/.test(ocrLanguage) ? ocrLanguage : 'deu+eng';
      const worker = await createWorker(safeLang);
      try {
        const result = await worker.recognize(buffer);
        const recognized = (result.data.text || '').trim();
        const confidence = Math.round(result.data.confidence || 0);
        if (recognized.length >= 1) {
          return {
            text: recognized,
            engine: 'tesseract-ocr',
            confidence,
          };
        }
      } finally {
        await worker.terminate();
      }
    } catch (err) {
      console.warn('Tesseract OCR failed:', err);
    }

    return {
      text: '',
      engine: 'tesseract-failed',
      confidence: 0,
    };
  }

  return {
    text: buffer.toString('utf-8').replace(/[^\x20-\x7E\n\r\t\u00C0-\u024F]/g, ' ').trim().slice(0, 12000),
    engine: 'binary-strings',
    confidence: 50,
  };
}
