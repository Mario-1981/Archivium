import fs from 'node:fs/promises';
import zlib from 'node:zlib';
import { createWorker } from 'tesseract.js';
import {
  detectOfficeMimeFromBuffer,
  extractOfficeDocumentText,
  isOfficeDocument,
} from './office.ts';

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
  ocrLanguage = 'deu+eng',
  originalFilename?: string
): Promise<OcrExtractionOutput> {
  const buffer = await fs.readFile(filePath);
  return extractDocumentTextFromBuffer(buffer, mimeType, ocrLanguage, originalFilename || filePath);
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

type NodeWorkerLike = {
  on?: (event: string, listener: (...args: unknown[]) => void) => void;
  off?: (event: string, listener: (...args: unknown[]) => void) => void;
  removeListener?: (event: string, listener: (...args: unknown[]) => void) => void;
};

type TesseractWorkerInstance = Awaited<ReturnType<typeof createWorker>>;

export function isSupportedTesseractImageBuffer(buf: Buffer | null | undefined): boolean {
  if (!buf || buf.length < 12) return false;
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return true;
  }
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return true;
  }
  // BMP: 42 4D ("BM")
  if (buf[0] === 0x42 && buf[1] === 0x4d) {
    return true;
  }
  // GIF: "GIF8"
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) {
    return true;
  }
  // TIFF: little-endian (49 49 2A 00) or big-endian (4D 4D 00 2A)
  if (
    (buf[0] === 0x49 && buf[1] === 0x49 && buf[2] === 0x2a && buf[3] === 0x00) ||
    (buf[0] === 0x4d && buf[1] === 0x4d && buf[2] === 0x00 && buf[3] === 0x2a)
  ) {
    return true;
  }
  // WebP: "RIFF"...."WEBP"
  if (
    buf[0] === 0x52 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x46 &&
    buf[8] === 0x57 &&
    buf[9] === 0x45 &&
    buf[10] === 0x42 &&
    buf[11] === 0x50
  ) {
    return true;
  }
  // PNM (PBM/PGM/PPM): "P1".."P6" followed by whitespace
  if (
    buf[0] === 0x50 &&
    buf[1] >= 0x31 &&
    buf[1] <= 0x36 &&
    (buf[2] === 0x0a || buf[2] === 0x0d || buf[2] === 0x20 || buf[2] === 0x09)
  ) {
    return true;
  }
  return false;
}

function getUnderlyingNodeWorker(worker: TesseractWorkerInstance): NodeWorkerLike | null {
  const candidate = (worker as unknown as { worker?: NodeWorkerLike }).worker;
  return candidate && typeof candidate.on === 'function' ? candidate : null;
}

async function createSafeTesseractWorker(ocrLanguage: string): Promise<TesseractWorkerInstance> {
  const safeLang = /^[a-z]{3}(\+[a-z]{3}){0,4}$/.test(ocrLanguage) ? ocrLanguage : 'deu+eng';
  // CRITICAL: Provide errorHandler so tesseract.js does NOT rethrow worker rejections as
  // uncaught exceptions on the Node MessagePort (which would otherwise crash the whole server).
  const worker = await createWorker(safeLang, undefined, {
    errorHandler: (err: unknown) => {
      console.warn('[ocr] Tesseract worker reported error:', err instanceof Error ? err.message : String(err));
    },
  });
  const nodeWorker = getUnderlyingNodeWorker(worker);
  if (nodeWorker?.on) {
    nodeWorker.on('error', (err: unknown) => {
      console.warn('[ocr] Tesseract worker thread error:', err instanceof Error ? err.message : String(err));
    });
  }
  return worker;
}

async function recognizeWithSafeWorker(
  worker: TesseractWorkerInstance,
  imageBuffer: Buffer,
  timeoutMs = 120_000
): Promise<{ text: string; confidence: number } | null> {
  if (!isSupportedTesseractImageBuffer(imageBuffer)) {
    return null;
  }

  const nodeWorker = getUnderlyingNodeWorker(worker);
  let timer: ReturnType<typeof setTimeout> | null = null;
  let onWorkerError: ((err: unknown) => void) | null = null;
  let onWorkerExit: ((code: unknown) => void) | null = null;

  const detach = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    const remove = nodeWorker?.off?.bind(nodeWorker) ?? nodeWorker?.removeListener?.bind(nodeWorker);
    if (remove) {
      if (onWorkerError) remove('error', onWorkerError);
      if (onWorkerExit) remove('exit', onWorkerExit);
    }
  };

  try {
    const guardPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error(`Tesseract OCR Timeout nach ${Math.round(timeoutMs / 1000)}s`));
      }, timeoutMs);
      timer.unref?.();

      if (nodeWorker?.on) {
        onWorkerError = (err: unknown) => {
          reject(err instanceof Error ? err : new Error(String(err || 'Tesseract worker error')));
        };
        onWorkerExit = (code: unknown) => {
          reject(new Error(`Tesseract worker terminated unexpectedly (code ${String(code)})`));
        };
        nodeWorker.on('error', onWorkerError);
        nodeWorker.on('exit', onWorkerExit);
      }
    });

    const res = await Promise.race([worker.recognize(imageBuffer), guardPromise]);
    return {
      text: (res.data.text || '').trim(),
      confidence: Math.round(Number(res.data.confidence || 0)),
    };
  } finally {
    detach();
  }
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
        const filterStr = filterObj ? String(filterObj).replace(/\s+/g, ' ').trim() : '';

        if (filterStr === '/DCTDecode' || filterStr === '[ /DCTDecode ]') {
          const raw = Buffer.from(obj.contents);
          const isValidJpeg = raw.length > 256 && raw[0] === 0xff && raw[1] === 0xd8 && raw[2] === 0xff;
          if (isValidJpeg && (!bestImage || raw.length > bestImage.score)) {
            bestImage = { buffer: raw, mimeType: 'image/jpeg', score: raw.length };
          }
          continue;
        }

        if (filterStr === '[ /FlateDecode /DCTDecode ]') {
          try {
            const inflated = zlib.inflateSync(Buffer.from(obj.contents));
            const isValidJpeg =
              inflated.length > 256 &&
              inflated[0] === 0xff &&
              inflated[1] === 0xd8 &&
              inflated[2] === 0xff;
            if (isValidJpeg && (!bestImage || inflated.length > bestImage.score)) {
              bestImage = { buffer: inflated, mimeType: 'image/jpeg', score: inflated.length };
            }
          } catch {
            // ignore corrupt or non-standard compressed JPEG stream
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
              if (
                png &&
                png.length > 256 &&
                isSupportedTesseractImageBuffer(png) &&
                (!bestImage || width * height > bestImage.score)
              ) {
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
  ocrLanguage = 'deu+eng',
  originalFilename?: string
): Promise<OcrExtractionOutput> {
  const detectedOfficeMime = detectOfficeMimeFromBuffer(buffer);
  if (detectedOfficeMime || isOfficeDocument(mimeType, originalFilename)) {
    try {
      const officeRes = extractOfficeDocumentText(
        buffer,
        detectedOfficeMime || mimeType,
        originalFilename
      );
      return {
        text: officeRes.text,
        engine: officeRes.engine,
        confidence: officeRes.confidence,
      };
    } catch (err) {
      console.warn('Office document text extraction failed:', err);
      return {
        text: '',
        engine: 'office-extract-failed',
        confidence: 0,
      };
    }
  }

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
      const pageImages = (await extractEmbeddedImagesFromPdf(buffer)).filter((img) =>
        isSupportedTesseractImageBuffer(img.buffer)
      );
      if (pageImages.length > 0) {
        let worker: TesseractWorkerInstance | null = await createSafeTesseractWorker(ocrLanguage);
        try {
          const pageTexts: string[] = [];
          let confidenceSum = 0;
          let confidenceCount = 0;
          for (let i = 0; i < pageImages.length; i++) {
            if (!worker) {
              worker = await createSafeTesseractWorker(ocrLanguage);
            }
            try {
              const res = await recognizeWithSafeWorker(worker, pageImages[i].buffer);
              if (res && res.text.length > 0) {
                pageTexts.push(res.text);
                confidenceSum += res.confidence;
                confidenceCount += 1;
              }
            } catch (pageErr) {
              console.warn(
                `Scanned PDF OCR skipped page ${pageImages[i].pageNumber}:`,
                pageErr instanceof Error ? pageErr.message : String(pageErr)
              );
              // Recreate worker on next page in case the previous image left Leptonica/worker in a bad state
              await worker.terminate().catch(() => {});
              worker = null;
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
          if (worker) {
            await worker.terminate().catch(() => {});
          }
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
    if (!isSupportedTesseractImageBuffer(buffer)) {
      console.warn(
        `[ocr] Überspringe Tesseract-OCR für Bild (${mimeType}, ${buffer.length} Bytes): Dateiheader wird nicht unterstützt oder Datei ist beschädigt.`
      );
      return {
        text: '',
        engine: 'unsupported-image-format',
        confidence: 0,
      };
    }

    try {
      const worker = await createSafeTesseractWorker(ocrLanguage);
      try {
        const result = await recognizeWithSafeWorker(worker, buffer);
        if (result && result.text.length >= 1) {
          return {
            text: result.text,
            engine: 'tesseract-ocr',
            confidence: result.confidence,
          };
        }
      } finally {
        await worker.terminate().catch(() => {});
      }
    } catch (err) {
      console.warn('Tesseract OCR failed:', err instanceof Error ? err.message : String(err));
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
