import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { ImapFlow } from 'imapflow';
import { simpleParser, type ParsedMail } from 'mailparser';
import type { DbAdapter } from '../db/adapter.ts';
import { enqueueDocumentPipeline } from './worker.ts';

export type ImapSecurityMode = 'tls' | 'starttls' | 'none';
export type MailPostAction = 'mark_read' | 'none' | 'move_folder' | 'delete';

export interface EmailAccountRow {
  id: number;
  owner_id: number;
  name: string;
  email_address: string;
  imap_host: string;
  imap_port: number;
  imap_security: ImapSecurityMode;
  imap_username: string;
  folder: string;
  only_unread: number;
  sender_filter: string;
  subject_filter: string;
  attachment_only: number;
  post_action: MailPostAction;
  move_to_folder: string;
  auto_poll_minutes: number;
  run_ai_pipeline: number;
  default_tag_id: number | null;
  enabled: number;
  last_polled_at: string | null;
  last_poll_status: string;
  last_poll_message: string;
  total_imported_docs: number;
  created_at: string;
}

export interface EmailImportLogRow {
  id: number;
  account_id: number;
  owner_id: number;
  message_uid: string;
  message_subject: string;
  message_from: string;
  message_date: string | null;
  attachments_imported: number;
  document_ids_json: string;
  status: 'imported' | 'skipped' | 'error';
  notes: string;
  created_at: string;
}

export interface ImapFolderInfo {
  path: string;
  name: string;
  specialUse: string | null;
}

export interface ImapTestResult {
  ok: true;
  latencyMs: number;
  folders: ImapFolderInfo[];
  selectedFolder: string;
  totalMessages: number;
  unseenMessages: number;
}

export interface MailPollResult {
  accountId: number;
  accountName: string;
  ownerId: number;
  scannedMessages: number;
  importedDocuments: number;
  skippedMessages: number;
  duplicateAttachments: number;
  createdDocumentIds: number[];
  message: string;
  polledAt: string;
}

const UPLOADS_DIR = path.resolve(process.cwd(), 'data', 'uploads');
const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024; // 25 MB
const MAX_MESSAGES_PER_POLL = 50;

const SUPPORTED_EXTENSIONS = new Set([
  '.pdf',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.tif',
  '.tiff',
  '.txt',
  '.md',
  '.csv',
  '.html',
]);

const MIME_TO_EXTENSION: Record<string, string> = {
  'application/pdf': '.pdf',
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/webp': '.webp',
  'image/tiff': '.tiff',
  'text/plain': '.txt',
  'text/markdown': '.md',
  'text/csv': '.csv',
  'text/html': '.html',
};

// Runtime-only in-memory IMAP passwords (never persisted to DB/disk or sent to the browser)
const runtimeMailPasswords = new Map<number, string>();
const activePollLocks = new Set<number>();

export function setRuntimeMailPassword(accountId: number, password?: string | null): void {
  if (typeof password === 'string' && password.length > 0) {
    runtimeMailPasswords.set(accountId, password);
  }
}

export function clearRuntimeMailPassword(accountId: number): void {
  runtimeMailPasswords.delete(accountId);
}

export function hasMailAccountPassword(accountId: number): {
  hasPassword: boolean;
  fromEnv: boolean;
} {
  const fromEnv = Boolean((process.env.IMAP_PASSWORD || '').trim());
  const inMemory = runtimeMailPasswords.has(accountId);
  return { hasPassword: inMemory || fromEnv, fromEnv: !inMemory && fromEnv };
}

function resolveMailPassword(accountId: number, overridePassword?: string): string {
  if (typeof overridePassword === 'string' && overridePassword.length > 0) {
    return overridePassword;
  }
  const inMemory = runtimeMailPasswords.get(accountId);
  if (inMemory) return inMemory;
  return (process.env.IMAP_PASSWORD || '').trim();
}

function isPrivateOrBlockedIp(ipRaw: string): boolean {
  const ip = ipRaw.trim().toLowerCase();
  if (!ip) return true;

  if (ip === '::1' || ip === '::' || ip === '0.0.0.0') return true;
  if (ip.startsWith('::ffff:')) {
    return isPrivateOrBlockedIp(ip.slice(7));
  }

  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map((n) => Number(n));
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
      return true;
    }
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true; // link-local / cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    if (a >= 224) return true; // multicast / reserved
    return false;
  }

  if (net.isIPv6(ip)) {
    if (ip === '::1' || ip === '::') return true;
    if (/^f[cd][0-9a-f]{2}:/i.test(ip)) return true; // unique local
    if (/^fe[89ab][0-9a-f]:/i.test(ip)) return true; // link-local
    if (/^ff[0-9a-f]{2}:/i.test(ip)) return true; // multicast
    return false;
  }

  return true;
}

export async function assertSafeImapHost(rawHost: string): Promise<string> {
  const host = rawHost.trim().toLowerCase();
  if (!host || host.length > 253) {
    throw new Error('Bitte einen gültigen IMAP-Servernamen angeben.');
  }
  if (/[\s/@:?#\\]/.test(host)) {
    throw new Error('IMAP-Host darf nur den Hostnamen enthalten (ohne Protokoll, Pfad oder Leerzeichen).');
  }
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    throw new Error('Lokale oder interne IMAP-Adressen sind aus Sicherheitsgründen blockiert.');
  }

  if (net.isIP(host)) {
    if (isPrivateOrBlockedIp(host)) {
      throw new Error('Private oder lokale IP-Adressen sind für IMAP-Verbindungen blockiert.');
    }
    return host;
  }

  if (!/^[a-z0-9.-]+$/.test(host) || !host.includes('.')) {
    throw new Error('Ungültiger IMAP-Hostname (z. B. imap.gmail.com oder imap.gmx.net).');
  }

  let addresses: Array<{ address: string; family: number }>;
  try {
    addresses = await dns.lookup(host, { all: true, verbatim: true });
  } catch {
    throw new Error(`IMAP-Host "${host}" konnte per DNS nicht aufgelöst werden.`);
  }
  if (!addresses || addresses.length === 0) {
    throw new Error(`Keine DNS-Adresse für IMAP-Host "${host}" gefunden.`);
  }
  for (const entry of addresses) {
    if (isPrivateOrBlockedIp(entry.address)) {
      throw new Error('Der angegebene IMAP-Host verweist auf eine interne/private Netzwerkadresse und wurde blockiert.');
    }
  }
  return host;
}

function buildImapClient(params: {
  host: string;
  port: number;
  security: ImapSecurityMode;
  username: string;
  password: string;
}): ImapFlow {
  const secure = params.security === 'tls';
  const doSTARTTLS = params.security === 'starttls';
  return new ImapFlow({
    host: params.host,
    port: params.port,
    secure,
    ...(doSTARTTLS ? { doSTARTTLS: true } : {}),
    auth: {
      user: params.username,
      pass: params.password,
    },
    logger: false,
    connectionTimeout: 12000,
    greetingTimeout: 10000,
    socketTimeout: 30000,
  });
}

function formatImapError(err: unknown): string {
  if (!(err instanceof Error)) {
    return 'Unbekannter IMAP-Verbindungsfehler.';
  }
  const anyErr = err as Error & { responseText?: string; authenticationFailed?: boolean; code?: string };
  if (anyErr.authenticationFailed) {
    return 'IMAP-Anmeldung fehlgeschlagen. Bitte Benutzername und Passwort (bzw. App-Passwort) prüfen.';
  }
  if (anyErr.code === 'ECONNREFUSED') {
    return 'Verbindung vom IMAP-Server abgelehnt. Bitte Host, Port und Verschlüsselung prüfen.';
  }
  if (anyErr.code === 'ETIMEDOUT' || anyErr.code === 'ESOCKETTIMEOUT') {
    return 'Zeitüberschreitung bei der Verbindung zum IMAP-Server.';
  }
  if (anyErr.responseText) {
    return `IMAP-Fehler: ${String(anyErr.responseText).slice(0, 260)}`;
  }
  return err.message.slice(0, 320);
}

export async function testImapConnectionAndListFolders(params: {
  accountId?: number;
  imap_host: string;
  imap_port: number;
  imap_security: ImapSecurityMode;
  imap_username: string;
  password?: string;
  folder?: string;
}): Promise<ImapTestResult> {
  const safeHost = await assertSafeImapHost(params.imap_host);
  if (!params.imap_username.trim()) {
    throw new Error('Bitte einen IMAP-Benutzernamen angeben.');
  }
  const effectivePassword =
    params.password && params.password.length > 0
      ? params.password
      : params.accountId
        ? resolveMailPassword(params.accountId)
        : (process.env.IMAP_PASSWORD || '').trim();
  if (!effectivePassword) {
    throw new Error('Bitte ein IMAP-Passwort bzw. App-Passwort angeben.');
  }

  const startMs = Date.now();
  const client = buildImapClient({
    host: safeHost,
    port: params.imap_port,
    security: params.imap_security,
    username: params.imap_username.trim(),
    password: effectivePassword,
  });

  try {
    await client.connect();
    const rawMailboxes = await client.list();
    const folders: ImapFolderInfo[] = rawMailboxes
      .map((mb) => ({
        path: mb.path,
        name: mb.name,
        specialUse: mb.specialUse || null,
      }))
      .sort((a, b) => {
        if (a.path.toUpperCase() === 'INBOX') return -1;
        if (b.path.toUpperCase() === 'INBOX') return 1;
        return a.path.localeCompare(b.path, 'de');
      });

    const selectedFolder = (params.folder || 'INBOX').trim() || 'INBOX';
    let totalMessages = 0;
    let unseenMessages = 0;
    try {
      const status = await client.status(selectedFolder, { messages: true, unseen: true });
      if (status) {
        totalMessages = Number(status.messages || 0);
        unseenMessages = Number(status.unseen || 0);
      }
    } catch {
      // Folder may not exist yet; return list so user can pick one
    }

    await client.logout().catch(() => {});
    return {
      ok: true,
      latencyMs: Date.now() - startMs,
      folders,
      selectedFolder,
      totalMessages,
      unseenMessages,
    };
  } catch (err) {
    client.close();
    throw new Error(formatImapError(err));
  }
}

function parseFilterTokens(raw: string): string[] {
  return (raw || '')
    .split(/[,\n;]+/)
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s.length > 0);
}

function matchesAnyToken(haystack: string, tokens: string[]): boolean {
  if (tokens.length === 0) return true;
  const lower = haystack.toLowerCase();
  return tokens.some((tok) => lower.includes(tok));
}

function sanitizeAttachmentFilename(rawName: string | undefined, fallbackMime: string, index: number): {
  originalFilename: string;
  extension: string;
  mimeType: string;
} | null {
  const cleanMime = (fallbackMime || 'application/octet-stream').split(';')[0].trim().toLowerCase();
  const baseRaw = path.basename((rawName || '').replace(/\\/g, '/').replace(/[\0\r\n]/g, '')).trim();
  let ext = path.extname(baseRaw).toLowerCase();

  if (!ext && MIME_TO_EXTENSION[cleanMime]) {
    ext = MIME_TO_EXTENSION[cleanMime];
  }

  if (!SUPPORTED_EXTENSIONS.has(ext)) {
    return null;
  }

  const safeBase = baseRaw
    ? baseRaw.replace(/[^\w.\-ÄÖÜäöüß ()[\]]+/g, '_').slice(0, 160)
    : `anhang-${index + 1}${ext}`;

  const finalName = path.extname(safeBase).toLowerCase() === ext ? safeBase : `${safeBase}${ext}`;
  const finalMime =
    cleanMime && cleanMime !== 'application/octet-stream'
      ? cleanMime
      : Object.entries(MIME_TO_EXTENSION).find(([, e]) => e === ext)?.[0] || 'application/octet-stream';

  return {
    originalFilename: finalName,
    extension: ext,
    mimeType: finalMime,
  };
}

function stripHtmlToPlainText(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function formatDateIso(date?: Date | null): string | null {
  if (!date || Number.isNaN(date.getTime())) return null;
  return date.toISOString().slice(0, 10);
}

async function generateNextAsn(db: DbAdapter): Promise<string> {
  const row = await db.get<{ max_id: number | null }>('SELECT MAX(id) as max_id FROM documents');
  const next = (row?.max_id || 0) + 1;
  return `ASN-${String(next).padStart(4, '0')}`;
}

async function ensureCorrespondentFromSender(
  db: DbAdapter,
  senderName: string,
  senderAddress: string
): Promise<number | null> {
  const cleanName = (senderName || senderAddress.split('@')[0] || '').trim().slice(0, 120);
  if (!cleanName) return null;

  const existing = await db.get<{ id: number }>(
    'SELECT id FROM correspondents WHERE LOWER(name) = LOWER(?)',
    [cleanName]
  );
  if (existing) return existing.id;

  const inserted = await db.run('INSERT INTO correspondents (name, description) VALUES (?, ?)', [
    cleanName,
    senderAddress ? `Automatisch über E-Mail-Abruf erkannt (${senderAddress})` : 'Automatisch über E-Mail-Abruf erkannt',
  ]);
  return inserted.lastInsertRowid;
}

function writeBufferSafelyToUploads(buffer: Buffer, extension: string): string {
  if (!fs.existsSync(UPLOADS_DIR)) {
    fs.mkdirSync(UPLOADS_DIR, { recursive: true });
  }
  const safeExt = SUPPORTED_EXTENSIONS.has(extension) ? extension : '.bin';
  const storedFilename = `${crypto.randomUUID()}${safeExt}`;
  const targetPath = path.resolve(UPLOADS_DIR, path.basename(storedFilename));
  if (!targetPath.startsWith(UPLOADS_DIR + path.sep)) {
    throw new Error('Ungültiger Dateipfad für Anhang-Speicherung.');
  }
  fs.writeFileSync(targetPath, buffer);
  return storedFilename;
}

async function ingestMailItemAsDocuments(
  db: DbAdapter,
  account: EmailAccountRow,
  parsed: ParsedMail
): Promise<{ createdDocIds: number[]; duplicateCount: number; skippedReason: string | null }> {
  const subject = (parsed.subject || '').trim() || 'E-Mail-Dokument';
  const firstFrom = parsed.from?.value?.[0];
  const fromAddress = (firstFrom?.address || '').trim();
  const fromName = (firstFrom?.name || '').trim();
  const fromDisplay = parsed.from?.text?.trim() || fromAddress || 'Unbekannter Absender';
  const mailDate = formatDateIso(parsed.date);

  const senderTokens = parseFilterTokens(account.sender_filter);
  const subjectTokens = parseFilterTokens(account.subject_filter);

  if (!matchesAnyToken(`${fromDisplay} ${fromAddress}`, senderTokens)) {
    return {
      createdDocIds: [],
      duplicateCount: 0,
      skippedReason: 'Absender entspricht nicht dem konfigurierten Filter',
    };
  }
  if (!matchesAnyToken(subject, subjectTokens)) {
    return {
      createdDocIds: [],
      duplicateCount: 0,
      skippedReason: 'Betreff entspricht nicht dem konfigurierten Filter',
    };
  }

  const createdDocIds: number[] = [];
  let duplicateCount = 0;

  const candidateAttachments = (parsed.attachments || []).filter((att) => {
    if (!att.content || att.content.length === 0) return false;
    if (att.content.length > MAX_ATTACHMENT_BYTES) return false;
    // Skip tiny inline signature icons (< 12 KB images with inline disposition)
    if (
      att.contentDisposition === 'inline' &&
      (att.contentType || '').startsWith('image/') &&
      att.content.length < 12 * 1024
    ) {
      return false;
    }
    return true;
  });

  const validAttachments: Array<{
    buffer: Buffer;
    originalFilename: string;
    extension: string;
    mimeType: string;
  }> = [];

  for (let i = 0; i < candidateAttachments.length; i++) {
    const att = candidateAttachments[i];
    const meta = sanitizeAttachmentFilename(att.filename, att.contentType || '', i);
    if (!meta) continue;
    validAttachments.push({
      buffer: Buffer.isBuffer(att.content) ? att.content : Buffer.from(att.content),
      ...meta,
    });
  }

  const correspondentId = await ensureCorrespondentFromSender(db, fromName, fromAddress);

  if (validAttachments.length > 0) {
    for (const att of validAttachments) {
      const checksum = crypto.createHash('sha256').update(att.buffer).digest('hex').slice(0, 16);
      const existingDup = await db.get<{ id: number }>(
        'SELECT id FROM documents WHERE owner_id = ? AND checksum = ?',
        [account.owner_id, checksum]
      );
      if (existingDup) {
        duplicateCount += 1;
        continue;
      }

      const asn = await generateNextAsn(db);
      const storedFilename = writeBufferSafelyToUploads(att.buffer, att.extension);
      const fileBaseTitle = path.parse(att.originalFilename).name;
      const docTitle =
        validAttachments.length === 1 && subject.length > 0
          ? `${subject} — ${fileBaseTitle}`.slice(0, 220)
          : `${fileBaseTitle} (${subject})`.slice(0, 220);

      const noteLine = `Importiert aus E-Mail-Postfach "${account.name}" · Von: ${fromDisplay} · Betreff: ${subject}`;
      const inserted = await db.run(
        `INSERT INTO documents (
          archive_serial_number, title, original_filename, stored_filename, mime_type,
          file_size, checksum, owner_id, correspondent_id, document_date,
          ocr_raw_text, ocr_status, ocr_verification_notes, ocr_confidence
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, 0)`,
        [
          asn,
          docTitle,
          att.originalFilename,
          storedFilename,
          att.mimeType,
          att.buffer.length,
          checksum,
          account.owner_id,
          correspondentId,
          mailDate,
          '',
          noteLine,
        ]
      );

      const docId = inserted.lastInsertRowid;
      if (account.default_tag_id) {
        await db.run(
          'INSERT OR IGNORE INTO document_tags (document_id, tag_id) VALUES (?, ?)',
          [docId, account.default_tag_id]
        ).catch(async () => {
          // MariaDB compatibility fallback if INSERT OR IGNORE isn't translated
          const existingTag = await db.get<{ document_id: number }>(
            'SELECT document_id FROM document_tags WHERE document_id = ? AND tag_id = ?',
            [docId, account.default_tag_id]
          );
          if (!existingTag) {
            await db.run('INSERT INTO document_tags (document_id, tag_id) VALUES (?, ?)', [
              docId,
              account.default_tag_id,
            ]);
          }
        });
      }

      await enqueueDocumentPipeline(db, docId, {
        hasFile: true,
        runAi: Boolean(account.run_ai_pipeline),
      });
      createdDocIds.push(docId);
    }

    if (createdDocIds.length === 0 && duplicateCount > 0) {
      return {
        createdDocIds,
        duplicateCount,
        skippedReason: 'Alle Anhänge sind bereits im Benutzerarchiv vorhanden (Duplikat-Schutz)',
      };
    }

    return { createdDocIds, duplicateCount, skippedReason: null };
  }

  // No supported attachment found
  if (account.attachment_only === 1) {
    return {
      createdDocIds: [],
      duplicateCount: 0,
      skippedReason: 'Keine unterstützten Dokument-Anhänge (PDF/Bild/Text) enthalten',
    };
  }

  // Archive plain-text email body when attachment_only is disabled
  const bodyText =
    (parsed.text || '').trim() ||
    (typeof parsed.html === 'string' ? stripHtmlToPlainText(parsed.html) : '');

  if (!bodyText) {
    return {
      createdDocIds: [],
      duplicateCount: 0,
      skippedReason: 'E-Mail enthält weder Anhänge noch lesbaren Textinhalt',
    };
  }

  const formattedBody = [
    `Betreff: ${subject}`,
    `Von: ${fromDisplay}`,
    mailDate ? `Datum: ${mailDate}` : null,
    `Postfach: ${account.name} (${account.email_address || account.imap_username})`,
    '',
    '--- E-Mail-Inhalt ---',
    bodyText,
  ]
    .filter((l) => l !== null)
    .join('\n');

  const bodyBuf = Buffer.from(formattedBody, 'utf8');
  const checksum = crypto.createHash('sha256').update(bodyBuf).digest('hex').slice(0, 16);
  const existingDup = await db.get<{ id: number }>(
    'SELECT id FROM documents WHERE owner_id = ? AND checksum = ?',
    [account.owner_id, checksum]
  );
  if (existingDup) {
    return {
      createdDocIds: [],
      duplicateCount: 1,
      skippedReason: 'E-Mail-Inhalt ist bereits im Benutzerarchiv vorhanden (Duplikat-Schutz)',
    };
  }

  const asn = await generateNextAsn(db);
  const safeFileBase = subject.replace(/[^\w.\-ÄÖÜäöüß ]+/g, '_').trim().slice(0, 80) || asn;
  const originalFilename = `${safeFileBase}.txt`;
  const storedFilename = writeBufferSafelyToUploads(bodyBuf, '.txt');

  const inserted = await db.run(
    `INSERT INTO documents (
      archive_serial_number, title, original_filename, stored_filename, mime_type,
      file_size, checksum, owner_id, correspondent_id, document_date,
      ocr_raw_text, ocr_status, ocr_verification_notes, ocr_confidence
    ) VALUES (?, ?, ?, ?, 'text/plain', ?, ?, ?, ?, ?, ?, 'extracted', ?, 100)`,
    [
      asn,
      subject.slice(0, 220),
      originalFilename,
      storedFilename,
      bodyBuf.length,
      checksum,
      account.owner_id,
      correspondentId,
      mailDate,
      formattedBody,
      `E-Mail-Text importiert aus Postfach "${account.name}" (${fromDisplay})`,
    ]
  );

  const docId = inserted.lastInsertRowid;
  if (account.default_tag_id) {
    const existingTag = await db.get<{ document_id: number }>(
      'SELECT document_id FROM document_tags WHERE document_id = ? AND tag_id = ?',
      [docId, account.default_tag_id]
    );
    if (!existingTag) {
      await db.run('INSERT INTO document_tags (document_id, tag_id) VALUES (?, ?)', [
        docId,
        account.default_tag_id,
      ]);
    }
  }

  await enqueueDocumentPipeline(db, docId, {
    hasFile: false,
    runAi: Boolean(account.run_ai_pipeline),
  });
  createdDocIds.push(docId);

  return { createdDocIds, duplicateCount: 0, skippedReason: null };
}

export async function pollEmailAccount(
  db: DbAdapter,
  account: EmailAccountRow,
  options?: { overridePassword?: string }
): Promise<MailPollResult> {
  if (activePollLocks.has(account.id)) {
    throw new Error('Für dieses Postfach läuft bereits ein aktiver Abruf.');
  }

  const password = resolveMailPassword(account.id, options?.overridePassword);
  if (!password) {
    throw new Error(
      'Kein IMAP-Passwort im Arbeitsspeicher hinterlegt. Bitte das Passwort in den Postfach-Einstellungen erneut speichern.'
    );
  }

  const safeHost = await assertSafeImapHost(account.imap_host);
  const polledAt = new Date().toISOString();
  activePollLocks.add(account.id);

  const client = buildImapClient({
    host: safeHost,
    port: account.imap_port,
    security: account.imap_security,
    username: account.imap_username,
    password,
  });

  let scannedMessages = 0;
  let importedDocuments = 0;
  let skippedMessages = 0;
  let duplicateAttachments = 0;
  const createdDocumentIds: number[] = [];

  try {
    await client.connect();
    const folderPath = (account.folder || 'INBOX').trim() || 'INBOX';
    const lock = await client.getMailboxLock(folderPath);

    try {
      const searchCriteria = account.only_unread ? { seen: false } : { all: true };
      const matchedUidsRaw = await client.search(searchCriteria, { uid: true });
      const matchedUids = Array.isArray(matchedUidsRaw)
        ? matchedUidsRaw.slice(-MAX_MESSAGES_PER_POLL)
        : [];

      for (const uid of matchedUids) {
        const uidKey = `${folderPath}:${uid}`;
        const alreadyLogged = await db.get<{ id: number }>(
          'SELECT id FROM email_import_logs WHERE account_id = ? AND message_uid = ?',
          [account.id, uidKey]
        );
        if (alreadyLogged) {
          continue;
        }

        scannedMessages += 1;
        const msg = await client.fetchOne(
          String(uid),
          { uid: true, source: true, envelope: true },
          { uid: true }
        );
        if (!msg || !msg.source) {
          skippedMessages += 1;
          continue;
        }

        let parsed: ParsedMail;
        try {
          parsed = await simpleParser(msg.source);
        } catch (parseErr) {
          skippedMessages += 1;
          await db.run(
            `INSERT INTO email_import_logs (
              account_id, owner_id, message_uid, message_subject, message_from,
              message_date, attachments_imported, document_ids_json, status, notes
            ) VALUES (?, ?, ?, ?, ?, NULL, 0, '[]', 'error', ?)`,
            [
              account.id,
              account.owner_id,
              uidKey,
              msg.envelope?.subject || 'Unlesbare E-Mail',
              msg.envelope?.from?.[0]?.address || 'Unbekannt',
              parseErr instanceof Error ? parseErr.message.slice(0, 260) : 'MIME-Parsing fehlgeschlagen',
            ]
          );
          continue;
        }

        const subject = (parsed.subject || '').trim() || '(Kein Betreff)';
        const fromDisplay = parsed.from?.text?.trim() || parsed.from?.value?.[0]?.address || 'Unbekannt';
        const mailDate = formatDateIso(parsed.date);

        const ingestRes = await ingestMailItemAsDocuments(db, account, parsed);
        duplicateAttachments += ingestRes.duplicateCount;

        if (ingestRes.createdDocIds.length > 0) {
          importedDocuments += ingestRes.createdDocIds.length;
          createdDocumentIds.push(...ingestRes.createdDocIds);

          // Apply post-processing action on IMAP server only after successful import
          try {
            if (account.post_action === 'mark_read') {
              await client.messageFlagsAdd(String(uid), ['\\Seen'], { uid: true });
            } else if (account.post_action === 'move_folder' && account.move_to_folder.trim()) {
              const targetFolder = account.move_to_folder.trim();
              await client.mailboxCreate(targetFolder).catch(() => {});
              await client.messageMove(String(uid), targetFolder, { uid: true });
            } else if (account.post_action === 'delete') {
              await client.messageDelete(String(uid), { uid: true });
            }
          } catch (postErr) {
            console.warn(
              `IMAP post-action (${account.post_action}) failed for UID ${uid}:`,
              postErr instanceof Error ? postErr.message : postErr
            );
          }

          await db.run(
            `INSERT INTO email_import_logs (
              account_id, owner_id, message_uid, message_subject, message_from,
              message_date, attachments_imported, document_ids_json, status, notes
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'imported', ?)`,
            [
              account.id,
              account.owner_id,
              uidKey,
              subject.slice(0, 240),
              fromDisplay.slice(0, 240),
              mailDate,
              ingestRes.createdDocIds.length,
              JSON.stringify(ingestRes.createdDocIds),
              `${ingestRes.createdDocIds.length} Dokument(e) importiert & Benutzer zugewiesen`,
            ]
          );
        } else {
          skippedMessages += 1;
          await db.run(
            `INSERT INTO email_import_logs (
              account_id, owner_id, message_uid, message_subject, message_from,
              message_date, attachments_imported, document_ids_json, status, notes
            ) VALUES (?, ?, ?, ?, ?, ?, 0, '[]', 'skipped', ?)`,
            [
              account.id,
              account.owner_id,
              uidKey,
              subject.slice(0, 240),
              fromDisplay.slice(0, 240),
              mailDate,
              (ingestRes.skippedReason || 'Übersprungen').slice(0, 260),
            ]
          );
        }
      }
    } finally {
      lock.release();
    }

    await client.logout().catch(() => {});

    const message =
      scannedMessages === 0
        ? 'Keine neuen E-Mails im Ordner gefunden'
        : importedDocuments > 0
          ? `${importedDocuments} Dokument(e) aus ${scannedMessages} E-Mail(s) importiert`
          : `${scannedMessages} E-Mail(s) geprüft, keine neuen Dokumente importiert${
              duplicateAttachments > 0 ? ` (${duplicateAttachments} Duplikate übersprungen)` : ''
            }`;

    await db.run(
      `UPDATE email_accounts
       SET last_polled_at = ?, last_poll_status = 'ok', last_poll_message = ?,
           total_imported_docs = total_imported_docs + ?
       WHERE id = ?`,
      [polledAt, message, importedDocuments, account.id]
    );

    return {
      accountId: account.id,
      accountName: account.name,
      ownerId: account.owner_id,
      scannedMessages,
      importedDocuments,
      skippedMessages,
      duplicateAttachments,
      createdDocumentIds,
      message,
      polledAt,
    };
  } catch (err) {
    client.close();
    const errMsg = formatImapError(err);
    await db.run(
      `UPDATE email_accounts
       SET last_polled_at = ?, last_poll_status = 'error', last_poll_message = ?
       WHERE id = ?`,
      [polledAt, errMsg, account.id]
    );
    throw new Error(errMsg);
  } finally {
    activePollLocks.delete(account.id);
  }
}

export async function runDueEmailPolls(db: DbAdapter): Promise<void> {
  const accounts = await db.query<EmailAccountRow>(
    'SELECT * FROM email_accounts WHERE enabled = 1 AND auto_poll_minutes > 0'
  );
  const nowMs = Date.now();
  for (const acc of accounts) {
    if (activePollLocks.has(acc.id)) continue;
    const { hasPassword } = hasMailAccountPassword(acc.id);
    if (!hasPassword) continue;

    const lastMs = acc.last_polled_at ? Date.parse(acc.last_polled_at) : 0;
    const dueMs = acc.auto_poll_minutes * 60 * 1000;
    if (!lastMs || Number.isNaN(lastMs) || nowMs - lastMs >= dueMs) {
      try {
        await pollEmailAccount(db, acc);
      } catch (err) {
        console.warn(
          `Auto email poll failed for account #${acc.id}:`,
          err instanceof Error ? err.message : err
        );
      }
    }
  }
}
