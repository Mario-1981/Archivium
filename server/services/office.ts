import path from 'node:path';
import zlib from 'node:zlib';

export const OFFICE_MIME_BY_EXT: Record<string, string> = {
  '.odt': 'application/vnd.oasis.opendocument.text',
  '.ods': 'application/vnd.oasis.opendocument.spreadsheet',
  '.odp': 'application/vnd.oasis.opendocument.presentation',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.doc': 'application/msword',
  '.xls': 'application/vnd.ms-excel',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.rtf': 'application/rtf',
};

export const OFFICE_EXT_BY_MIME: Record<string, string> = {
  'application/vnd.oasis.opendocument.text': '.odt',
  'application/vnd.oasis.opendocument.text-template': '.odt',
  'application/vnd.oasis.opendocument.spreadsheet': '.ods',
  'application/vnd.oasis.opendocument.spreadsheet-template': '.ods',
  'application/vnd.oasis.opendocument.presentation': '.odp',
  'application/vnd.oasis.opendocument.presentation-template': '.odp',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': '.xlsx',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': '.pptx',
  'application/msword': '.doc',
  'application/vnd.ms-excel': '.xls',
  'application/vnd.ms-powerpoint': '.ppt',
  'application/rtf': '.rtf',
  'text/rtf': '.rtf',
};

export const OFFICE_EXTENSIONS = new Set<string>(Object.keys(OFFICE_MIME_BY_EXT));

export interface OfficeExtractionResult {
  text: string;
  engine: string;
  confidence: number;
  formatLabel: string;
}

const MAX_ZIP_ENTRIES = 2000;
const MAX_ENTRY_DECOMPRESSED_BYTES = 20 * 1024 * 1024; // 20 MB per XML part
const MAX_TOTAL_DECOMPRESSED_BYTES = 40 * 1024 * 1024; // 40 MB across all read parts
const MAX_OUTPUT_CHARS = 160_000;

interface ZipCentralEntry {
  name: string;
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

class ZipReader {
  private readonly buffer: Buffer;
  private readonly entries = new Map<string, ZipCentralEntry>();
  private totalReadBytes = 0;

  constructor(buffer: Buffer) {
    this.buffer = buffer;
    this.parseCentralDirectory();
  }

  private parseCentralDirectory(): void {
    const buf = this.buffer;
    if (buf.length < 22) return;

    // Locate End of Central Directory (EOCD) signature 0x06054b50 from end
    const minOffset = Math.max(0, buf.length - 65557);
    let eocdOffset = -1;
    for (let pos = buf.length - 22; pos >= minOffset; pos--) {
      if (
        buf[pos] === 0x50 &&
        buf[pos + 1] === 0x4b &&
        buf[pos + 2] === 0x05 &&
        buf[pos + 3] === 0x06
      ) {
        const commentLen = buf.readUInt16LE(pos + 20);
        if (pos + 22 + commentLen <= buf.length) {
          eocdOffset = pos;
          break;
        }
      }
    }
    if (eocdOffset === -1) return;

    const totalEntries = buf.readUInt16LE(eocdOffset + 10);
    const cdSize = buf.readUInt32LE(eocdOffset + 12);
    const cdOffset = buf.readUInt32LE(eocdOffset + 16);

    if (cdOffset + cdSize > buf.length) return;

    const maxEntries = Math.min(totalEntries, MAX_ZIP_ENTRIES);
    let cursor = cdOffset;
    for (let i = 0; i < maxEntries && cursor + 46 <= cdOffset + cdSize; i++) {
      if (buf.readUInt32LE(cursor) !== 0x02014b50) break;

      const flags = buf.readUInt16LE(cursor + 8);
      const method = buf.readUInt16LE(cursor + 10);
      const compressedSize = buf.readUInt32LE(cursor + 20);
      const uncompressedSize = buf.readUInt32LE(cursor + 24);
      const nameLen = buf.readUInt16LE(cursor + 28);
      const extraLen = buf.readUInt16LE(cursor + 30);
      const commentLen = buf.readUInt16LE(cursor + 32);
      const localHeaderOffset = buf.readUInt32LE(cursor + 42);

      if (cursor + 46 + nameLen > buf.length) break;
      const isUtf8 = (flags & 0x0800) !== 0;
      const rawName = buf
        .subarray(cursor + 46, cursor + 46 + nameLen)
        .toString(isUtf8 ? 'utf8' : 'latin1');
      const normalizedName = rawName.replace(/\\/g, '/').replace(/^\/+/, '');

      if (normalizedName && !normalizedName.endsWith('/')) {
        this.entries.set(normalizedName, {
          name: normalizedName,
          method,
          compressedSize,
          uncompressedSize,
          localHeaderOffset,
        });
      }

      cursor += 46 + nameLen + extraLen + commentLen;
    }
  }

  has(name: string): boolean {
    return this.entries.has(name);
  }

  listNames(): string[] {
    return Array.from(this.entries.keys());
  }

  readEntryBuffer(name: string): Buffer | null {
    const entry = this.entries.get(name);
    if (!entry) return null;

    const buf = this.buffer;
    const off = entry.localHeaderOffset;
    if (off + 30 > buf.length || buf.readUInt32LE(off) !== 0x04034b50) {
      return null;
    }

    const localNameLen = buf.readUInt16LE(off + 26);
    const localExtraLen = buf.readUInt16LE(off + 28);
    const dataStart = off + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + entry.compressedSize;
    if (dataEnd > buf.length || dataStart < 0) return null;

    if (entry.uncompressedSize > MAX_ENTRY_DECOMPRESSED_BYTES) {
      return null;
    }

    const remainingBudget = MAX_TOTAL_DECOMPRESSED_BYTES - this.totalReadBytes;
    if (remainingBudget <= 0) return null;

    const allowedLimit = Math.min(MAX_ENTRY_DECOMPRESSED_BYTES, remainingBudget);
    const slice = buf.subarray(dataStart, dataEnd);

    let out: Buffer;
    if (entry.method === 0) {
      if (slice.length > allowedLimit) return null;
      out = Buffer.from(slice);
    } else if (entry.method === 8) {
      try {
        out = zlib.inflateRawSync(slice, { maxOutputLength: allowedLimit });
      } catch {
        return null;
      }
    } else {
      return null;
    }

    this.totalReadBytes += out.length;
    return out;
  }

  readEntryText(name: string): string | null {
    const raw = this.readEntryBuffer(name);
    if (!raw) return null;
    return raw.toString('utf8');
  }
}

export function isZipBuffer(buf: Buffer): boolean {
  return (
    buf.length >= 4 &&
    buf[0] === 0x50 &&
    buf[1] === 0x4b &&
    (buf[2] === 0x03 || buf[2] === 0x05 || buf[2] === 0x07) &&
    (buf[3] === 0x04 || buf[3] === 0x06 || buf[3] === 0x08)
  );
}

export function isOle2Buffer(buf: Buffer): boolean {
  return (
    buf.length >= 8 &&
    buf[0] === 0xd0 &&
    buf[1] === 0xcf &&
    buf[2] === 0x11 &&
    buf[3] === 0xe0 &&
    buf[4] === 0xa1 &&
    buf[5] === 0xb1 &&
    buf[6] === 0x1a &&
    buf[7] === 0xe1
  );
}

export function isRtfBuffer(buf: Buffer): boolean {
  if (buf.length < 5) return false;
  const head = buf.subarray(0, 16).toString('latin1').trimStart();
  return head.startsWith('{\\rtf');
}

export function detectOfficeMimeFromBuffer(buf: Buffer): string | null {
  if (!buf || buf.length < 5) return null;

  if (isRtfBuffer(buf)) {
    return 'application/rtf';
  }

  if (!isZipBuffer(buf)) {
    return null;
  }

  const zip = new ZipReader(buf);
  const names = zip.listNames();
  if (names.length === 0) return null;

  // OpenDocument (LibreOffice / OpenOffice) declares its exact MIME in uncompressed `mimetype` entry
  if (zip.has('mimetype')) {
    const mimeRaw = (zip.readEntryText('mimetype') || '').trim().toLowerCase();
    if (mimeRaw.startsWith('application/vnd.oasis.opendocument.text')) {
      return 'application/vnd.oasis.opendocument.text';
    }
    if (mimeRaw.startsWith('application/vnd.oasis.opendocument.spreadsheet')) {
      return 'application/vnd.oasis.opendocument.spreadsheet';
    }
    if (mimeRaw.startsWith('application/vnd.oasis.opendocument.presentation')) {
      return 'application/vnd.oasis.opendocument.presentation';
    }
  }

  // Microsoft Office OOXML containers
  if (zip.has('word/document.xml')) {
    return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  }
  if (zip.has('xl/workbook.xml')) {
    return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  }
  if (zip.has('ppt/presentation.xml')) {
    return 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
  }

  // Fallback for ODF archives missing the optional `mimetype` file
  if (zip.has('content.xml') && zip.has('META-INF/manifest.xml')) {
    const snippet = (zip.readEntryText('content.xml') || '').slice(0, 4096);
    if (snippet.includes('<office:spreadsheet')) {
      return 'application/vnd.oasis.opendocument.spreadsheet';
    }
    if (snippet.includes('<office:presentation')) {
      return 'application/vnd.oasis.opendocument.presentation';
    }
    if (snippet.includes('<office:text')) {
      return 'application/vnd.oasis.opendocument.text';
    }
  }

  return null;
}

export function isOfficeDocument(mimeType?: string | null, filename?: string | null): boolean {
  const cleanMime = (mimeType || '').toLowerCase().split(';')[0].trim();
  if (cleanMime && OFFICE_EXT_BY_MIME[cleanMime]) return true;
  const ext = path.extname(filename || '').toLowerCase();
  return OFFICE_EXTENSIONS.has(ext);
}

export function getOfficeFormatLabel(mimeType?: string | null, filename?: string | null): string {
  const cleanMime = (mimeType || '').toLowerCase().split(';')[0].trim();
  const ext = OFFICE_EXT_BY_MIME[cleanMime] || path.extname(filename || '').toLowerCase();

  switch (ext) {
    case '.odt':
      return 'LibreOffice Writer (ODT)';
    case '.ods':
      return 'LibreOffice Calc (ODS)';
    case '.odp':
      return 'LibreOffice Impress (ODP)';
    case '.docx':
      return 'Microsoft Word (DOCX)';
    case '.xlsx':
      return 'Microsoft Excel (XLSX)';
    case '.pptx':
      return 'Microsoft PowerPoint (PPTX)';
    case '.doc':
      return 'Microsoft Word (DOC)';
    case '.xls':
      return 'Microsoft Excel (XLS)';
    case '.ppt':
      return 'Microsoft PowerPoint (PPT)';
    case '.rtf':
      return 'Rich Text Format (RTF)';
    default:
      return 'Office-Dokument';
  }
}

function decodeXmlEntities(input: string): string {
  if (!input || !input.includes('&')) return input;
  return input.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos|nbsp);/g, (full, entity: string) => {
    switch (entity) {
      case 'amp':
        return '&';
      case 'lt':
        return '<';
      case 'gt':
        return '>';
      case 'quot':
        return '"';
      case 'apos':
        return "'";
      case 'nbsp':
        return ' ';
      default: {
        let code = NaN;
        if (entity.startsWith('#x') || entity.startsWith('#X')) {
          code = parseInt(entity.slice(2), 16);
        } else if (entity.startsWith('#')) {
          code = parseInt(entity.slice(1), 10);
        }
        if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return full;
        try {
          return String.fromCodePoint(code);
        } catch {
          return full;
        }
      }
    }
  });
}

function normalizeExtractedText(raw: string): string {
  return raw
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, MAX_OUTPUT_CHARS);
}

function getXmlAttr(attrs: string, name: string): string | null {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(?:^|\\s)${escaped}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`);
  const match = re.exec(attrs);
  if (!match) return null;
  return decodeXmlEntities(match[1] ?? match[2] ?? '');
}

function stripTagsAndDecodeOdfInline(xmlFragment: string): string {
  const withSpaces = xmlFragment
    .replace(/<text:tab\b[^>]*\/>/g, '\t')
    .replace(/<text:line-break\b[^>]*\/>/g, '\n')
    .replace(/<text:s\b([^>]*)\/>/g, (_m, attrs: string) => {
      const countRaw = getXmlAttr(attrs || '', 'text:c');
      const count = Math.min(16, Math.max(1, parseInt(countRaw || '1', 10) || 1));
      return ' '.repeat(count);
    })
    .replace(/<text:note-citation\b[^>]*>[\s\S]*?<\/text:note-citation>/g, '')
    .replace(/<[^>]+>/g, '');
  return decodeXmlEntities(withSpaces);
}

function extractOdfTextBlocks(xml: string): string[] {
  const blocks: string[] = [];

  // Process top-level tables cleanly and replace them with placeholders so paragraphs aren't duplicated
  const tableBlocks = new Map<string, string>();
  let tableIdx = 0;

  const xmlWithoutTables = xml.replace(/<table:table\b[^>]*>[\s\S]*?<\/table:table>/g, (tableXml) => {
    const rows: string[] = [];
    const rowRe = /<table:table-row\b[^>]*>([\s\S]*?)<\/table:table-row>/g;
    let rowMatch: RegExpExecArray | null;
    while ((rowMatch = rowRe.exec(tableXml)) !== null) {
      const cells: string[] = [];
      const cellRe = /<table:table-cell\b[^>]*>([\s\S]*?)<\/table:table-cell>/g;
      let cellMatch: RegExpExecArray | null;
      while ((cellMatch = cellRe.exec(rowMatch[1])) !== null) {
        const cellText = stripTagsAndDecodeOdfInline(
          cellMatch[1].replace(/<\/text:(?:p|h)>/g, ' ')
        )
          .replace(/\s+/g, ' ')
          .trim();
        if (cellText) cells.push(cellText);
      }
      if (cells.length > 0) {
        rows.push(cells.join(' | '));
      }
    }
    const token = `__ODF_TABLE_${tableIdx++}__`;
    if (rows.length > 0) {
      tableBlocks.set(token, rows.join('\n'));
    }
    return `<text:p>${token}</text:p>`;
  });

  const blockRe = /<text:(?:h|p)\b[^>]*>([\s\S]*?)<\/text:(?:h|p)>/g;
  let match: RegExpExecArray | null;
  while ((match = blockRe.exec(xmlWithoutTables)) !== null) {
    const text = stripTagsAndDecodeOdfInline(match[1]).trim();
    if (!text) continue;
    const expanded = tableBlocks.get(text);
    if (expanded !== undefined) {
      blocks.push(expanded);
    } else if (!text.startsWith('__ODF_TABLE_')) {
      blocks.push(text);
    }
  }

  return blocks;
}

function extractOdtText(zip: ZipReader): string {
  const contentXml = zip.readEntryText('content.xml') || '';
  const stylesXml = zip.readEntryText('styles.xml') || '';

  const parts: string[] = [];

  // Optional header/footer text from styles.xml
  const headerMatches = stylesXml.match(/<style:header\b[^>]*>[\s\S]*?<\/style:header>/g) || [];
  const headerLines = headerMatches
    .flatMap((h) => extractOdfTextBlocks(h))
    .map((s) => s.trim())
    .filter(Boolean);
  if (headerLines.length > 0) {
    parts.push(Array.from(new Set(headerLines)).join('\n'));
  }

  const bodyMatch = /<office:text\b[^>]*>([\s\S]*?)<\/office:text>/.exec(contentXml);
  const bodyXml = bodyMatch ? bodyMatch[1] : contentXml;
  const bodyBlocks = extractOdfTextBlocks(bodyXml);
  if (bodyBlocks.length > 0) {
    parts.push(bodyBlocks.join('\n\n'));
  }

  const footerMatches = stylesXml.match(/<style:footer\b[^>]*>[\s\S]*?<\/style:footer>/g) || [];
  const footerLines = footerMatches
    .flatMap((f) => extractOdfTextBlocks(f))
    .map((s) => s.trim())
    .filter(Boolean);
  if (footerLines.length > 0) {
    parts.push(Array.from(new Set(footerLines)).join('\n'));
  }

  return normalizeExtractedText(parts.join('\n\n'));
}

function extractOdsText(zip: ZipReader): string {
  const contentXml = zip.readEntryText('content.xml') || '';
  if (!contentXml) return '';

  const sheets: string[] = [];
  const tableRe = /<table:table\b([^>]*)>([\s\S]*?)<\/table:table>/g;
  let tableMatch: RegExpExecArray | null;
  let sheetNumber = 0;

  while ((tableMatch = tableRe.exec(contentXml)) !== null) {
    sheetNumber++;
    const sheetName = getXmlAttr(tableMatch[1], 'table:name') || `Tabelle ${sheetNumber}`;
    const tableBody = tableMatch[2];

    const rowLines: string[] = [];
    const rowRe = /<table:table-row\b([^>]*)>([\s\S]*?)<\/table:table-row>/g;
    let rowMatch: RegExpExecArray | null;

    while ((rowMatch = rowRe.exec(tableBody)) !== null) {
      if (rowLines.length >= 2500) break;
      const rowRepeatRaw = getXmlAttr(rowMatch[1], 'table:number-rows-repeated');
      const rowRepeat = Math.min(50, Math.max(1, parseInt(rowRepeatRaw || '1', 10) || 1));

      const cells: string[] = [];
      const cellRe = /<table:(?:table-cell|covered-table-cell)\b([^>]*)(?:\/>|>([\s\S]*?)<\/table:(?:table-cell|covered-table-cell)>)/g;
      let cellMatch: RegExpExecArray | null;

      while ((cellMatch = cellRe.exec(rowMatch[2])) !== null) {
        if (cells.length >= 128) break;
        const attrs = cellMatch[1] || '';
        const inner = cellMatch[2] || '';
        const colRepeatRaw = getXmlAttr(attrs, 'table:number-columns-repeated');
        const colRepeat = Math.min(32, Math.max(1, parseInt(colRepeatRaw || '1', 10) || 1));

        let cellText = '';
        if (inner) {
          cellText = stripTagsAndDecodeOdfInline(inner.replace(/<\/text:(?:p|h)>/g, ' '))
            .replace(/\s+/g, ' ')
            .trim();
        }
        if (!cellText) {
          // Fallback to office:value when LibreOffice stores numeric/date values without text:p
          const officeVal = getXmlAttr(attrs, 'office:value') || getXmlAttr(attrs, 'office:date-value');
          if (officeVal) cellText = officeVal.trim();
        }

        if (cellText) {
          for (let r = 0; r < colRepeat && cells.length < 128; r++) {
            cells.push(cellText);
          }
        } else if (colRepeat <= 4) {
          // Keep small intentional blank gaps, ignore LibreOffice's 1024-wide trailing blank runs
          for (let r = 0; r < colRepeat && cells.length < 128; r++) {
            cells.push('');
          }
        }
      }

      // Trim trailing empty cells
      while (cells.length > 0 && !cells[cells.length - 1]) {
        cells.pop();
      }
      const nonEmptyCount = cells.filter(Boolean).length;
      if (nonEmptyCount > 0) {
        const line = cells.join(' | ').replace(/(\s\|\s)+$/, '').trim();
        for (let r = 0; r < rowRepeat && rowLines.length < 2500; r++) {
          rowLines.push(line);
        }
      }
    }

    if (rowLines.length > 0) {
      sheets.push(`=== Tabellenblatt: ${sheetName} ===\n${rowLines.join('\n')}`);
    }
  }

  return normalizeExtractedText(sheets.join('\n\n'));
}

function extractOdpText(zip: ZipReader): string {
  const contentXml = zip.readEntryText('content.xml') || '';
  if (!contentXml) return '';

  const slides: string[] = [];
  const pageRe = /<draw:page\b([^>]*)>([\s\S]*?)<\/draw:page>/g;
  let pageMatch: RegExpExecArray | null;
  let slideIdx = 0;

  while ((pageMatch = pageRe.exec(contentXml)) !== null) {
    slideIdx++;
    const slideName = getXmlAttr(pageMatch[1], 'draw:name');
    const rawPage = pageMatch[2];

    const notesParts: string[] = [];
    const mainPageXml = rawPage.replace(
      /<presentation:notes\b[^>]*>([\s\S]*?)<\/presentation:notes>/g,
      (_m, notesXml: string) => {
        const lines = extractOdfTextBlocks(notesXml);
        if (lines.length > 0) notesParts.push(...lines);
        return '';
      }
    );

    const bodyLines = extractOdfTextBlocks(mainPageXml);
    const header = slideName && slideName !== `page${slideIdx}`
      ? `=== Folie ${slideIdx}: ${slideName} ===`
      : `=== Folie ${slideIdx} ===`;

    const slideSections: string[] = [];
    if (bodyLines.length > 0) slideSections.push(bodyLines.join('\n'));
    if (notesParts.length > 0) slideSections.push(`[Notizen]\n${notesParts.join('\n')}`);

    if (slideSections.length > 0) {
      slides.push(`${header}\n${slideSections.join('\n\n')}`);
    }
  }

  return normalizeExtractedText(slides.join('\n\n'));
}

function extractWordXmlText(xml: string): string {
  if (!xml) return '';

  // Remove deleted revisions and field instruction codes
  const cleaned = xml
    .replace(/<w:del\b[^>]*>[\s\S]*?<\/w:del>/g, '')
    .replace(/<w:instrText\b[^>]*>[\s\S]*?<\/w:instrText>/g, '');

  const extractParagraph = (pXml: string): string => {
    const withBreaks = pXml
      .replace(/<w:tab\b[^>]*\/>/g, '\t')
      .replace(/<w:(?:br|cr)\b[^>]*\/>/g, '\n');
    const chunks: string[] = [];
    const tokenRe = /<w:t\b[^>]*>([\s\S]*?)<\/w:t>|(\t|\n)/g;
    let m: RegExpExecArray | null;
    while ((m = tokenRe.exec(withBreaks)) !== null) {
      if (m[1] !== undefined) {
        chunks.push(decodeXmlEntities(m[1]));
      } else if (m[2]) {
        chunks.push(m[2]);
      }
    }
    return chunks.join('').trim();
  };

  // Replace tables with placeholders to preserve row/cell structure cleanly
  const tableBlocks = new Map<string, string>();
  let tableIdx = 0;

  const withoutTables = cleaned.replace(/<w:tbl\b[^>]*>[\s\S]*?<\/w:tbl>/g, (tblXml) => {
    const rows: string[] = [];
    const rowRe = /<w:tr\b[^>]*>([\s\S]*?)<\/w:tr>/g;
    let rowMatch: RegExpExecArray | null;
    while ((rowMatch = rowRe.exec(tblXml)) !== null) {
      const cells: string[] = [];
      const cellRe = /<w:tc\b[^>]*>([\s\S]*?)<\/w:tc>/g;
      let cellMatch: RegExpExecArray | null;
      while ((cellMatch = cellRe.exec(rowMatch[1])) !== null) {
        const cellParas: string[] = [];
        const pRe = /<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g;
        let pMatch: RegExpExecArray | null;
        while ((pMatch = pRe.exec(cellMatch[1])) !== null) {
          const t = extractParagraph(pMatch[1]);
          if (t) cellParas.push(t);
        }
        const cellText = cellParas.join(' ').replace(/\s+/g, ' ').trim();
        if (cellText) cells.push(cellText);
      }
      if (cells.length > 0) {
        rows.push(cells.join(' | '));
      }
    }
    const token = `__DOCX_TBL_${tableIdx++}__`;
    if (rows.length > 0) tableBlocks.set(token, rows.join('\n'));
    return `<w:p><w:t>${token}</w:t></w:p>`;
  });

  const blocks: string[] = [];
  const pRe = /<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g;
  let pMatch: RegExpExecArray | null;
  while ((pMatch = pRe.exec(withoutTables)) !== null) {
    const text = extractParagraph(pMatch[1]);
    if (!text) continue;
    const tbl = tableBlocks.get(text);
    if (tbl !== undefined) {
      blocks.push(tbl);
    } else if (!text.startsWith('__DOCX_TBL_')) {
      blocks.push(text);
    }
  }

  return blocks.join('\n\n');
}

function numericSortByTrailingNumber(a: string, b: string): number {
  const numA = parseInt(/(\d+)\.xml$/i.exec(a)?.[1] || '0', 10);
  const numB = parseInt(/(\d+)\.xml$/i.exec(b)?.[1] || '0', 10);
  if (numA !== numB) return numA - numB;
  return a.localeCompare(b);
}

function extractDocxText(zip: ZipReader): string {
  const names = zip.listNames();
  const headers = names
    .filter((n) => /^word\/header\d*\.xml$/i.test(n))
    .sort(numericSortByTrailingNumber);
  const footers = names
    .filter((n) => /^word\/footer\d*\.xml$/i.test(n))
    .sort(numericSortByTrailingNumber);

  const sections: string[] = [];

  for (const h of headers) {
    const txt = extractWordXmlText(zip.readEntryText(h) || '');
    if (txt) sections.push(txt);
  }

  const mainXml = zip.readEntryText('word/document.xml') || '';
  const mainTxt = extractWordXmlText(mainXml);
  if (mainTxt) sections.push(mainTxt);

  for (const extra of ['word/footnotes.xml', 'word/endnotes.xml']) {
    if (zip.has(extra)) {
      const txt = extractWordXmlText(zip.readEntryText(extra) || '');
      if (txt) sections.push(txt);
    }
  }

  for (const f of footers) {
    const txt = extractWordXmlText(zip.readEntryText(f) || '');
    if (txt) sections.push(txt);
  }

  return normalizeExtractedText(sections.join('\n\n'));
}

function parseXlsxSharedStrings(xml: string): string[] {
  const strings: string[] = [];
  if (!xml) return strings;

  const siRe = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
  let siMatch: RegExpExecArray | null;
  while ((siMatch = siRe.exec(xml)) !== null) {
    const chunks: string[] = [];
    const tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
    let tMatch: RegExpExecArray | null;
    while ((tMatch = tRe.exec(siMatch[1])) !== null) {
      chunks.push(decodeXmlEntities(tMatch[1]));
    }
    strings.push(chunks.join(''));
  }
  return strings;
}

function resolveXlsxSheets(zip: ZipReader): Array<{ name: string; path: string }> {
  const workbookXml = zip.readEntryText('xl/workbook.xml') || '';
  const relsXml = zip.readEntryText('xl/_rels/workbook.xml.rels') || '';

  const relTargets = new Map<string, string>();
  const relRe = /<Relationship\b([^>]*)\/?>/g;
  let relMatch: RegExpExecArray | null;
  while ((relMatch = relRe.exec(relsXml)) !== null) {
    const id = getXmlAttr(relMatch[1], 'Id');
    const target = getXmlAttr(relMatch[1], 'Target');
    if (id && target) {
      const normalized = target.replace(/^\/+/, '');
      const fullPath = normalized.startsWith('xl/') ? normalized : `xl/${normalized}`;
      relTargets.set(id, fullPath);
    }
  }

  const sheets: Array<{ name: string; path: string }> = [];
  const sheetRe = /<sheet\b([^>]*)\/?>/g;
  let sheetMatch: RegExpExecArray | null;
  while ((sheetMatch = sheetRe.exec(workbookXml)) !== null) {
    const name = getXmlAttr(sheetMatch[1], 'name') || `Tabelle ${sheets.length + 1}`;
    const relId = getXmlAttr(sheetMatch[1], 'r:id') || getXmlAttr(sheetMatch[1], 'id');
    const target = relId ? relTargets.get(relId) : undefined;
    if (target && zip.has(target)) {
      sheets.push({ name, path: target });
    }
  }

  if (sheets.length > 0) return sheets;

  // Fallback to raw worksheet XML files
  return zip
    .listNames()
    .filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(n))
    .sort(numericSortByTrailingNumber)
    .map((p, idx) => ({ name: `Tabelle ${idx + 1}`, path: p }));
}

function extractXlsxText(zip: ZipReader): string {
  const sharedStrings = parseXlsxSharedStrings(zip.readEntryText('xl/sharedStrings.xml') || '');
  const sheets = resolveXlsxSheets(zip);
  const output: string[] = [];

  for (const sheet of sheets) {
    const xml = zip.readEntryText(sheet.path) || '';
    if (!xml) continue;

    const rowLines: string[] = [];
    const rowRe = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
    let rowMatch: RegExpExecArray | null;

    while ((rowMatch = rowRe.exec(xml)) !== null) {
      if (rowLines.length >= 2500) break;
      const cells: string[] = [];
      const cellRe = /<c\b([^>]*)(?:\/>|>([\s\S]*?)<\/c>)/g;
      let cellMatch: RegExpExecArray | null;

      while ((cellMatch = cellRe.exec(rowMatch[1])) !== null) {
        const attrs = cellMatch[1] || '';
        const inner = cellMatch[2] || '';
        const type = getXmlAttr(attrs, 't') || '';

        let val = '';
        if (type === 's') {
          const vMatch = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(inner);
          const idx = vMatch ? parseInt(vMatch[1].trim(), 10) : NaN;
          if (Number.isFinite(idx) && idx >= 0 && idx < sharedStrings.length) {
            val = sharedStrings[idx];
          }
        } else if (type === 'inlineStr') {
          const chunks: string[] = [];
          const tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
          let tMatch: RegExpExecArray | null;
          while ((tMatch = tRe.exec(inner)) !== null) {
            chunks.push(decodeXmlEntities(tMatch[1]));
          }
          val = chunks.join('');
        } else if (type === 'b') {
          const vMatch = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(inner);
          val = vMatch?.[1]?.trim() === '1' ? 'WAHR' : 'FALSCH';
        } else {
          const vMatch = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(inner);
          if (vMatch) {
            val = decodeXmlEntities(vMatch[1]);
          }
        }

        const cleanedVal = val.replace(/\s+/g, ' ').trim();
        if (cleanedVal) cells.push(cleanedVal);
      }

      if (cells.length > 0) {
        rowLines.push(cells.join(' | '));
      }
    }

    if (rowLines.length > 0) {
      output.push(`=== Tabellenblatt: ${sheet.name} ===\n${rowLines.join('\n')}`);
    }
  }

  return normalizeExtractedText(output.join('\n\n'));
}

function extractDrawingMlText(xml: string): string {
  if (!xml) return '';

  const extractParagraph = (pXml: string): string => {
    const withBreaks = pXml
      .replace(/<a:br\b[^>]*\/>/g, '\n')
      .replace(/<a:tab\b[^>]*\/>/g, '\t');
    const chunks: string[] = [];
    const tokenRe = /<a:t\b[^>]*>([\s\S]*?)<\/a:t>|(\t|\n)/g;
    let m: RegExpExecArray | null;
    while ((m = tokenRe.exec(withBreaks)) !== null) {
      if (m[1] !== undefined) chunks.push(decodeXmlEntities(m[1]));
      else if (m[2]) chunks.push(m[2]);
    }
    return chunks.join('').trim();
  };

  const lines: string[] = [];
  const pRe = /<a:p\b[^>]*>([\s\S]*?)<\/a:p>/g;
  let m: RegExpExecArray | null;
  while ((m = pRe.exec(xml)) !== null) {
    const txt = extractParagraph(m[1]);
    if (txt) lines.push(txt);
  }
  return lines.join('\n');
}

function extractPptxText(zip: ZipReader): string {
  const names = zip.listNames();
  const slideFiles = names
    .filter((n) => /^ppt\/slides\/slide\d+\.xml$/i.test(n))
    .sort(numericSortByTrailingNumber);

  const slides: string[] = [];
  for (const slideFile of slideFiles) {
    const numMatch = /slide(\d+)\.xml$/i.exec(slideFile);
    const slideNum = numMatch ? numMatch[1] : String(slides.length + 1);
    const slideXml = zip.readEntryText(slideFile) || '';
    const slideText = extractDrawingMlText(slideXml);

    const notesPath = `ppt/notesSlides/notesSlide${slideNum}.xml`;
    const notesText = zip.has(notesPath)
      ? extractDrawingMlText(zip.readEntryText(notesPath) || '')
      : '';

    const parts: string[] = [];
    if (slideText) parts.push(slideText);
    if (notesText) parts.push(`[Notizen]\n${notesText}`);

    if (parts.length > 0) {
      slides.push(`=== Folie ${slideNum} ===\n${parts.join('\n\n')}`);
    }
  }

  return normalizeExtractedText(slides.join('\n\n'));
}

// Windows-1252 high-byte lookup (0x80..0x9F) so German quotes, dashes, and € decode accurately
const CP1252_EXTRA: Record<number, string> = {
  0x80: '€',
  0x82: '‚',
  0x83: 'ƒ',
  0x84: '„',
  0x85: '…',
  0x86: '†',
  0x87: '‡',
  0x88: 'ˆ',
  0x89: '‰',
  0x8a: 'Š',
  0x8b: '‹',
  0x8c: 'Œ',
  0x8e: 'Ž',
  0x91: '‘',
  0x92: '’',
  0x93: '“',
  0x94: '”',
  0x95: '•',
  0x96: '–',
  0x97: '—',
  0x98: '˜',
  0x99: '™',
  0x9a: 'š',
  0x9b: '›',
  0x9c: 'œ',
  0x9e: 'ž',
  0x9f: 'Ÿ',
};

function decodeCp1252Byte(byte: number): string {
  if (byte >= 0x80 && byte <= 0x9f && CP1252_EXTRA[byte]) {
    return CP1252_EXTRA[byte];
  }
  return String.fromCharCode(byte);
}

const RTF_IGNORED_DESTINATIONS = new Set([
  'fonttbl',
  'colortbl',
  'stylesheet',
  'info',
  'pict',
  'object',
  'listtable',
  'listoverridetable',
  'revtbl',
  'themedata',
  'colorschememapping',
  'datastore',
  'latentstyles',
  'xmlnstbl',
  'mmathPr',
  'generator',
  'fldinst',
]);

function extractRtfText(buffer: Buffer): string {
  const src = buffer.toString('latin1');
  const out: string[] = [];
  const stack: Array<{ uc: number; skip: boolean }> = [{ uc: 1, skip: false }];
  let uc = 1;
  let skip = false;

  let i = 0;
  const len = src.length;
  while (i < len) {
    const ch = src[i];

    if (ch === '{') {
      stack.push({ uc, skip });
      i++;
      continue;
    }

    if (ch === '}') {
      const prev = stack.pop();
      if (prev) {
        uc = prev.uc;
        skip = prev.skip;
      }
      i++;
      continue;
    }

    if (ch === '\r' || ch === '\n') {
      i++;
      continue;
    }

    if (ch !== '\\') {
      if (!skip) out.push(ch);
      i++;
      continue;
    }

    // Backslash escape or control word
    i++;
    if (i >= len) break;
    const next = src[i];

    if (next === '\\' || next === '{' || next === '}') {
      if (!skip) out.push(next);
      i++;
      continue;
    }
    if (next === '~') {
      if (!skip) out.push(' ');
      i++;
      continue;
    }
    if (next === '_') {
      if (!skip) out.push('-');
      i++;
      continue;
    }
    if (next === '-') {
      i++;
      continue;
    }
    if (next === '*') {
      skip = true;
      i++;
      continue;
    }
    if (next === '\r' || next === '\n') {
      if (!skip) out.push('\n');
      i++;
      continue;
    }
    if (next === "'") {
      const hex = src.slice(i + 1, i + 3);
      if (/^[0-9a-fA-F]{2}$/.test(hex)) {
        if (!skip) out.push(decodeCp1252Byte(parseInt(hex, 16)));
        i += 3;
      } else {
        i++;
      }
      continue;
    }

    // Control word: [a-zA-Z]+ optionally followed by signed integer and one optional space delimiter
    const wordStart = i;
    while (i < len && /[a-zA-Z]/.test(src[i])) i++;
    const word = src.slice(wordStart, i);

    let paramStr = '';
    if (i < len && (src[i] === '-' || /[0-9]/.test(src[i]))) {
      const paramStart = i;
      if (src[i] === '-') i++;
      while (i < len && /[0-9]/.test(src[i])) i++;
      paramStr = src.slice(paramStart, i);
    }
    if (i < len && src[i] === ' ') i++;

    if (!word) {
      i++;
      continue;
    }

    if (RTF_IGNORED_DESTINATIONS.has(word)) {
      skip = true;
      continue;
    }

    if (word === 'uc' && paramStr) {
      uc = Math.max(0, Math.min(8, parseInt(paramStr, 10) || 1));
      continue;
    }

    if (word === 'u' && paramStr) {
      let code = parseInt(paramStr, 10);
      if (code < 0) code += 65536;
      if (!skip && code > 0 && code <= 0x10ffff) {
        out.push(String.fromCharCode(code));
      }
      // Skip `uc` fallback characters (or \'xx tokens)
      let skipped = 0;
      while (skipped < uc && i < len) {
        if (src[i] === '\\' && src[i + 1] === "'" && /^[0-9a-fA-F]{2}$/.test(src.slice(i + 2, i + 4))) {
          i += 4;
        } else if (src[i] === '{' || src[i] === '}') {
          break;
        } else {
          i++;
        }
        skipped++;
      }
      continue;
    }

    if (skip) continue;

    if (word === 'par' || word === 'line' || word === 'row') {
      out.push('\n');
    } else if (word === 'tab') {
      out.push('\t');
    } else if (word === 'cell') {
      out.push(' | ');
    } else if (word === 'emdash') {
      out.push('—');
    } else if (word === 'endash') {
      out.push('–');
    } else if (word === 'lquote') {
      out.push('‘');
    } else if (word === 'rquote') {
      out.push('’');
    } else if (word === 'ldblquote') {
      out.push('“');
    } else if (word === 'rdblquote') {
      out.push('”');
    } else if (word === 'bullet') {
      out.push('•');
    }
  }

  return normalizeExtractedText(out.join(''));
}

const OLE_NOISE_PATTERNS = [
  /^Root Entry$/i,
  /^WordDocument$/i,
  /^[01]Table$/i,
  /^Data$/i,
  /^CompObj$/i,
  /^ObjectPool$/i,
  /^SummaryInformation$/i,
  /^DocumentSummaryInformation$/i,
  /^Workbook$/i,
  /^Book$/i,
  /^PowerPoint Document$/i,
  /^Current User$/i,
  /^Pictures$/i,
  /^MsoDataStore$/i,
  /^Microsoft (?:Office )?(?:Word|Excel|PowerPoint)/i,
  /^MSWordDoc$/i,
  /^Word\.Document\.\d+$/i,
  /^Normal\.dotm?$/i,
  /^(?:Times New Roman|Calibri|Cambria|Arial|Helvetica|Courier New|Wingdings|Symbol|Tahoma|Verdana|Segoe UI)$/i,
  /^(?:HYPERLINK|PAGEREF|TOC|MERGEFORMAT|EMBED)\b/,
  /^[A-F0-9]{8}-[A-F0-9]{4}-[A-F0-9]{4}-[A-F0-9]{4}-[A-F0-9]{12}$/i,
];

function isReadableLine(line: string): boolean {
  const trimmed = line.trim();
  if (trimmed.length < 3) return false;
  if (OLE_NOISE_PATTERNS.some((re) => re.test(trimmed))) return false;

  let letterCount = 0;
  let weirdCount = 0;
  for (const ch of trimmed) {
    if (/[A-Za-zÄÖÜäöüß0-9]/.test(ch)) {
      letterCount++;
    } else if (!/[\s.,;:!?()[\]{}"'€$%&/@#+\-–—=_*°§«»]/.test(ch)) {
      weirdCount++;
    }
  }
  if (letterCount < 3) return false;
  return weirdCount / trimmed.length < 0.15;
}

function extractLegacyOleOfficeText(buffer: Buffer): string {
  // Many legacy `.doc`/`.xls` files are actually RTF or HTML/XML in disguise
  if (isRtfBuffer(buffer)) {
    return extractRtfText(buffer);
  }
  const headText = buffer.subarray(0, 512).toString('utf8').trimStart().toLowerCase();
  if (headText.startsWith('<!doctype html') || headText.startsWith('<html') || headText.startsWith('<?xml')) {
    const stripped = buffer
      .toString('utf8')
      .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
      .replace(/<\/(?:p|div|tr|li|h[1-6]|br)[^>]*>/gi, '\n')
      .replace(/<[^>]+>/g, ' ');
    return normalizeExtractedText(decodeXmlEntities(stripped));
  }

  // Extract UTF-16LE runs (standard Word/Excel/PowerPoint Unicode text storage)
  const utf16Runs: string[] = [];
  let currentChars: string[] = [];
  const flushUtf16 = () => {
    if (currentChars.length >= 4) {
      const text = currentChars.join('');
      for (const line of text.split(/[\r\n\x07\x0b\x0c]+/)) {
        if (isReadableLine(line)) utf16Runs.push(line.trim());
      }
    }
    currentChars = [];
  };

  for (let i = 0; i + 1 < buffer.length; i += 2) {
    const code = buffer.readUInt16LE(i);
    if (
      (code >= 0x20 && code <= 0x7e) ||
      (code >= 0xa0 && code <= 0x024f) ||
      code === 0x20ac ||
      code === 0x2013 ||
      code === 0x2014 ||
      code === 0x2018 ||
      code === 0x2019 ||
      code === 0x201c ||
      code === 0x201d ||
      code === 0x201e ||
      code === 0x09 ||
      code === 0x0a ||
      code === 0x0d
    ) {
      currentChars.push(String.fromCharCode(code));
    } else {
      flushUtf16();
    }
  }
  flushUtf16();

  // Extract single-byte CP1252 runs (older Word 97-2003 compressed streams)
  const cp1252Runs: string[] = [];
  let byteChars: string[] = [];
  const flushCp1252 = () => {
    if (byteChars.length >= 6) {
      const text = byteChars.join('');
      for (const line of text.split(/[\r\n]+/)) {
        if (isReadableLine(line)) cp1252Runs.push(line.trim());
      }
    }
    byteChars = [];
  };

  for (let i = 0; i < buffer.length; i++) {
    const b = buffer[i];
    if (
      (b >= 0x20 && b <= 0x7e) ||
      (b >= 0xc0 && b <= 0xff) ||
      b === 0x80 ||
      b === 0x84 ||
      b === 0x93 ||
      b === 0x94 ||
      b === 0x96 ||
      b === 0x97 ||
      b === 0x09 ||
      b === 0x0a ||
      b === 0x0d
    ) {
      byteChars.push(decodeCp1252Byte(b));
    } else {
      flushCp1252();
    }
  }
  flushCp1252();

  const chosen =
    utf16Runs.join('\n').length >= cp1252Runs.join('\n').length * 0.6 && utf16Runs.length > 0
      ? utf16Runs
      : cp1252Runs;

  // Deduplicate adjacent identical lines while preserving natural flow
  const deduped: string[] = [];
  for (const line of chosen) {
    if (deduped[deduped.length - 1] !== line) {
      deduped.push(line);
    }
  }

  return normalizeExtractedText(deduped.join('\n'));
}

export function extractOfficeDocumentText(
  buffer: Buffer,
  mimeType?: string | null,
  filename?: string | null
): OfficeExtractionResult {
  const detectedMime = detectOfficeMimeFromBuffer(buffer);
  const cleanMime = (detectedMime || mimeType || '').toLowerCase().split(';')[0].trim();
  const ext = OFFICE_EXT_BY_MIME[cleanMime] || path.extname(filename || '').toLowerCase();
  const formatLabel = getOfficeFormatLabel(cleanMime, filename);

  if (ext === '.rtf' || cleanMime === 'application/rtf' || cleanMime === 'text/rtf' || isRtfBuffer(buffer)) {
    const text = extractRtfText(buffer);
    return {
      text,
      engine: 'office-rtf',
      confidence: text.length > 0 ? 96 : 0,
      formatLabel: 'Rich Text Format (RTF)',
    };
  }

  if (isZipBuffer(buffer)) {
    const zip = new ZipReader(buffer);
    if (ext === '.odt' || cleanMime === 'application/vnd.oasis.opendocument.text') {
      const text = extractOdtText(zip);
      return { text, engine: 'office-odt', confidence: text.length > 0 ? 99 : 0, formatLabel };
    }
    if (ext === '.ods' || cleanMime === 'application/vnd.oasis.opendocument.spreadsheet') {
      const text = extractOdsText(zip);
      return { text, engine: 'office-ods', confidence: text.length > 0 ? 99 : 0, formatLabel };
    }
    if (ext === '.odp' || cleanMime === 'application/vnd.oasis.opendocument.presentation') {
      const text = extractOdpText(zip);
      return { text, engine: 'office-odp', confidence: text.length > 0 ? 99 : 0, formatLabel };
    }
    if (ext === '.docx' || cleanMime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') {
      const text = extractDocxText(zip);
      return { text, engine: 'office-docx', confidence: text.length > 0 ? 99 : 0, formatLabel };
    }
    if (ext === '.xlsx' || cleanMime === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet') {
      const text = extractXlsxText(zip);
      return { text, engine: 'office-xlsx', confidence: text.length > 0 ? 99 : 0, formatLabel };
    }
    if (ext === '.pptx' || cleanMime === 'application/vnd.openxmlformats-officedocument.presentationml.presentation') {
      const text = extractPptxText(zip);
      return { text, engine: 'office-pptx', confidence: text.length > 0 ? 99 : 0, formatLabel };
    }
  }

  if (ext === '.doc' || ext === '.xls' || ext === '.ppt' || isOle2Buffer(buffer)) {
    const text = extractLegacyOleOfficeText(buffer);
    return {
      text,
      engine: `office-legacy-${ext.replace('.', '') || 'ole'}`,
      confidence: text.length > 0 ? 85 : 0,
      formatLabel,
    };
  }

  return {
    text: '',
    engine: 'office-unsupported',
    confidence: 0,
    formatLabel,
  };
}
