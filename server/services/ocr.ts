import fs from 'node:fs/promises';
import zlib from 'node:zlib';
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

export interface ExtractedPdfPageImage {
  pageNumber: number;
  buffer: Buffer;
  mimeType: 'image/jpeg' | 'image/png';
}

const PNG_CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = PNG_CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodeRawPixelsToPng(
  pixels: Buffer,
  width: number,
  height: number,
  channels: 1 | 3
): Buffer | null {
  const rowBytes = width * channels;
  if (width <= 0 || height <= 0 || width > 10000 || height > 10000) return null;
  if (pixels.length < rowBytes * height) return null;

  const rawScanlines = Buffer.alloc((rowBytes + 1) * height);
  for (let y = 0; y < height; y++) {
    rawScanlines[y * (rowBytes + 1)] = 0; // filter type 0 (None)
    pixels.copy(rawScanlines, y * (rowBytes + 1) + 1, y * rowBytes, (y + 1) * rowBytes);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = channels === 3 ? 2 : 0; // 2 = Truecolor RGB, 0 = Grayscale
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const compressed = zlib.deflateSync(rawScanlines, { level: 6 });
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', compressed),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);
}

export async function extractEmbeddedImagesFromPdf(
  buffer: Buffer,
  maxPages = 25
): Promise<ExtractedPdfPageImage[]> {
  try {
    const { PDFDocument, PDFDict, PDFName, PDFNumber, PDFRawStream } = await import('pdf-lib');
    const pdfDoc = await PDFDocument.load(buffer, { ignoreEncryption: true });
    const pages = pdfDoc.getPages();
    const limit = Math.min(pages.length, maxPages);
    const images: ExtractedPdfPageImage[] = [];

    for (let i = 0; i < limit; i++) {
      const page = pages[i];
      const resources = page.node.Resources();
      if (!resources) continue;
      const xObjectsObj = resources.lookup(PDFName.of('XObject'));
      if (!(xObjectsObj instanceof PDFDict)) continue;

      let bestImage: { buffer: Buffer; mimeType: 'image/jpeg' | 'image/png'; score: number } | null = null;

      for (const [, ref] of xObjectsObj.entries()) {
        const obj = pdfDoc.context.lookup(ref);
        if (!(obj instanceof PDFRawStream)) continue;
        const subtype = obj.dict.lookup(PDFName.of('Subtype'));
        if (subtype !== PDFName.of('Image')) continue;
        const filterObj = obj.dict.lookup(PDFName.of('Filter'));
        const filterStr = filterObj ? String(filterObj) : '';

        if (filterStr.includes('DCTDecode')) {
          const raw = Buffer.from(obj.contents);
          if (raw.length > 256 && (!bestImage || raw.length > bestImage.score)) {
            bestImage = { buffer: raw, mimeType: 'image/jpeg', score: raw.length };
          }
          continue;
        }

        if (filterStr === '/FlateDecode' || filterStr === '[ /FlateDecode ]') {
          const widthObj = obj.dict.lookup(PDFName.of('Width'));
          const heightObj = obj.dict.lookup(PDFName.of('Height'));
          const bpcObj = obj.dict.lookup(PDFName.of('BitsPerComponent'));
          const csObj = obj.dict.lookup(PDFName.of('ColorSpace'));
          const width = widthObj instanceof PDFNumber ? widthObj.asNumber() : 0;
          const height = heightObj instanceof PDFNumber ? heightObj.asNumber() : 0;
          const bpc = bpcObj instanceof PDFNumber ? bpcObj.asNumber() : 8;
          const csStr = csObj ? String(csObj) : '';
          const channels: 1 | 3 | 0 =
            csStr.includes('DeviceRGB') ? 3 : csStr.includes('DeviceGray') ? 1 : 0;

          if (bpc === 8 && channels !== 0 && width >= 64 && height >= 64 && width * height <= 16_000_000) {
            try {
              const inflated = zlib.inflateSync(Buffer.from(obj.contents));
              const png = encodeRawPixelsToPng(inflated, width, height, channels);
              if (png && png.length > 256 && (!bestImage || width * height > bestImage.score)) {
                bestImage = { buffer: png, mimeType: 'image/png', score: width * height };
              }
            } catch {
              // ignore non-standard predictor / corrupt stream
            }
          }
        }
      }

      if (bestImage) {
        images.push({
          pageNumber: i + 1,
          buffer: bestImage.buffer,
          mimeType: bestImage.mimeType,
        });
      }
    }
    return images;
  } catch (err) {
    console.warn('Could not inspect embedded images in scanned PDF:', err);
    return [];
  }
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

    // Fallback for image-only scanned PDFs (e.g. multi-page camera scans): OCR each embedded page image
    try {
      const pageImages = await extractEmbeddedImagesFromPdf(buffer);
      if (pageImages.length > 0) {
        const safeLang = /^[a-z]{3}(\+[a-z]{3}){0,4}$/.test(ocrLanguage) ? ocrLanguage : 'deu+eng';
        const worker = await createWorker(safeLang);
        try {
          const pageTexts: string[] = [];
          let confidenceSum = 0;
          let confidenceCount = 0;
          for (let i = 0; i < pageImages.length; i++) {
            const res = await worker.recognize(pageImages[i].buffer);
            const pageText = (res.data.text || '').trim();
            if (pageText.length > 0) {
              pageTexts.push(pageText);
              confidenceSum += Number(res.data.confidence || 0);
              confidenceCount += 1;
            }
          }
          if (pageTexts.length > 0) {
            return {
              text: pageTexts.join('\n\n'),
              engine: pageImages.length > 1 ? 'tesseract-pdf-multipage' : 'tesseract-pdf-ocr',
              confidence: Math.round(confidenceSum / Math.max(1, confidenceCount)),
            };
          }
        } finally {
          await worker.terminate();
        }
      }
    } catch (err) {
      console.warn('Scanned PDF Tesseract OCR fallback failed:', err);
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
