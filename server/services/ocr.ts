import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createWorker } from 'tesseract.js';

const require = createRequire(import.meta.url);

export interface OcrExtractionOutput {
  text: string;
  engine: string;
  confidence: number;
}

export async function extractDocumentText(
  filePath: string,
  mimeType: string,
  ocrLanguage = 'deu+eng'
): Promise<OcrExtractionOutput> {
  const buffer = await fs.readFile(filePath);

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
      const pdfParse = require('pdf-parse') as (data: Buffer) => Promise<{ text: string }>;
      const parsed = await pdfParse(buffer);
      const text = (parsed.text || '').trim();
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
