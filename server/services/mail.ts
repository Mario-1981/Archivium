import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { ImapFlow } from 'imapflow';
import { simpleParser, type ParsedMail } from 'mailparser';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import type { DbAdapter } from '../db/adapter.ts';
import { generateSearchableArchivePdf } from './archivePdf.ts';
import { isPdfBuffer, processIncomingPdfBuffer } from './pdfProtection.ts';
import {
  encryptSecret,
  getDbEncryptedAppSecret,
  inspectRowEncryptedSecret,
} from './secretVault.ts';
import { storeDocumentFile } from './storage.ts';
import { getEffectiveMaxUploadBytes, resolveEffectiveAppSetting } from './systemVars.ts';
import { enqueueDocumentPipeline } from './worker.ts';

export type ImapSecurityMode = 'tls' | 'starttls' | 'none';
export type MailPostAction = 'mark_read' | 'none' | 'move_folder' | 'delete';

export const DEFAULT_EMAIL_LEDGER_RETENTION_DAYS = 0; // 0 = für immer

export const DEFAULT_EMAIL_PDF_KEYWORDS =
  'Rechnung, Invoice, Beleg, Quittung, Gutschrift, Zahlungsbeleg, Bestellbestätigung, Abrechnung, Mahnung, Zahlungserinnerung';

export interface EmailLedgerStats {
  processedCount: number;
  logsCount: number;
  oldestProcessedAt: string | null;
  retentionDays: number;
  retentionLockedByEnv: boolean;
}

export interface EmailLedgerPurgeResult {
  retentionDays: number;
  cutoffDate: string | null;
  deletedProcessed: number;
  deletedLogs: number;
  remainingProcessed: number;
  remainingLogs: number;
}

export const LOCKABLE_MAIL_FIELDS = [
  'name',
  'email_address',
  'imap_host',
  'imap_port',
  'imap_security',
  'imap_username',
  'password',
  'folder',
  'only_unread',
  'sender_filter',
  'subject_filter',
  'attachment_only',
  'save_matching_email_as_pdf',
  'email_pdf_senders',
  'email_pdf_keywords',
  'post_action',
  'move_to_folder',
  'imap_tag',
  'skip_imap_tags',
  'auto_poll_minutes',
  'run_ai_pipeline',
  'default_tag_id',
  'enabled',
] as const;

export type LockableMailField = (typeof LOCKABLE_MAIL_FIELDS)[number];

export const LOCKABLE_MAIL_FIELD_SET = new Set<string>(LOCKABLE_MAIL_FIELDS);

export const MAIL_FIELD_LABELS_DE: Record<LockableMailField, string> = {
  name: 'Bezeichnung',
  email_address: 'E-Mail-Adresse',
  imap_host: 'IMAP-Server',
  imap_port: 'IMAP-Port',
  imap_security: 'Verschlüsselung',
  imap_username: 'IMAP-Benutzername',
  password: 'IMAP-Passwort',
  folder: 'IMAP-Ordner',
  only_unread: 'Nur ungelesene E-Mails',
  sender_filter: 'Absender-Filter',
  subject_filter: 'Betreff-Filter',
  attachment_only: 'Nur E-Mails mit Anhängen',
  save_matching_email_as_pdf: 'E-Mails ohne Anhang als PDF (Ausnahme)',
  email_pdf_senders: 'Erlaubte Absender für E-Mails ohne Anhang',
  email_pdf_keywords: 'Schlagwörter für E-Mails ohne Anhang',
  post_action: 'Aktion nach Import',
  move_to_folder: 'Zielordner',
  imap_tag: 'IMAP-Tag nach Import',
  skip_imap_tags: 'IMAP-Tags überspringen',
  auto_poll_minutes: 'Abruf-Intervall',
  run_ai_pipeline: 'KI-Analyse',
  default_tag_id: 'Standard-Tag',
  enabled: 'Aktiviert-Status',
};

export interface EmailAccountRow {
  id: number;
  owner_id: number;
  name: string;
  email_address: string;
  imap_host: string;
  imap_port: number;
  imap_security: ImapSecurityMode;
  imap_username: string;
  imap_password_enc?: string | null;
  folder: string;
  only_unread: number;
  sender_filter: string;
  subject_filter: string;
  attachment_only: number;
  save_matching_email_as_pdf: number;
  email_pdf_senders?: string;
  email_pdf_keywords: string;
  post_action: MailPostAction;
  move_to_folder: string;
  imap_tag?: string;
  skip_imap_tags?: string;
  auto_poll_minutes: number;
  run_ai_pipeline: number;
  default_tag_id: number | null;
  enabled: number;
  managed_by_admin?: number;
  locked_fields_json?: string | null;
  created_by_admin_id?: number | null;
  last_polled_at: string | null;
  last_poll_status: string;
  last_poll_message: string;
  total_imported_docs: number;
  created_at: string;
}

export function parseLockedMailFields(rawJson: string | null | undefined, managedByAdmin: boolean): string[] {
  if (!managedByAdmin) return [];
  if (!rawJson) return [];
  try {
    const parsed = JSON.parse(rawJson);
    if (!Array.isArray(parsed)) return [];
    if (parsed.includes('*')) return ['*'];
    const valid: string[] = [];
    const seen = new Set<string>();
    for (const item of parsed) {
      if (typeof item === 'string' && LOCKABLE_MAIL_FIELD_SET.has(item) && !seen.has(item)) {
        seen.add(item);
        valid.push(item);
      }
    }
    return valid;
  } catch {
    return [];
  }
}

export function isMailAccountFullyLocked(lockedFields: string[], managedByAdmin: boolean): boolean {
  if (!managedByAdmin) return false;
  if (lockedFields.includes('*')) return true;
  return LOCKABLE_MAIL_FIELDS.every((f) => lockedFields.includes(f));
}

export function isMailFieldLocked(
  lockedFields: string[],
  managedByAdmin: boolean,
  field: LockableMailField
): boolean {
  if (!managedByAdmin) return false;
  return lockedFields.includes('*') || lockedFields.includes(field);
}

export function isMailAccountConnectionComplete(
  account: Pick<EmailAccountRow, 'imap_host' | 'imap_username'>,
  hasPassword: boolean
): boolean {
  return Boolean(account.imap_host?.trim() && account.imap_username?.trim() && hasPassword);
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
  selectable?: boolean;
}

export interface ImapSelectedFolderStatus {
  path: string;
  exists: boolean;
  totalMessages: number;
  unseenMessages: number;
}

export interface ImapTestResult {
  ok: true;
  latencyMs: number;
  folders: ImapFolderInfo[];
  selectedFolder: string;
  selectedFolders: ImapSelectedFolderStatus[];
  totalMessages: number;
  unseenMessages: number;
}

export function parseImapFolders(raw: string | string[] | null | undefined): string[] {
  const parts = Array.isArray(raw)
    ? raw.flatMap((entry) => String(entry || '').split(/[,;\r\n]+/))
    : String(raw || '').split(/[,;\r\n]+/);

  const result: string[] = [];
  const seen = new Set<string>();
  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const normalized = trimmed.toUpperCase() === 'INBOX' ? 'INBOX' : trimmed;
    const dedupKey = normalized === 'INBOX' ? 'INBOX' : normalized;
    if (!seen.has(dedupKey)) {
      seen.add(dedupKey);
      result.push(normalized);
    }
  }
  return result.length > 0 ? result : ['INBOX'];
}

const VALID_IMAP_KEYWORD_RE = /^[A-Za-z0-9._$+-]{1,64}$/;

export function sanitizeImapTag(raw: string | null | undefined): string {
  const cleaned = String(raw || '').trim().replace(/^\\+/, '');
  if (!cleaned) return '';
  if (!VALID_IMAP_KEYWORD_RE.test(cleaned)) {
    throw new Error(
      `Ungültiger IMAP-Tag „${cleaned}“. Erlaubt sind Buchstaben, Ziffern sowie . _ $ + - (ohne Leer- oder Sonderzeichen, max. 64 Zeichen).`
    );
  }
  return cleaned;
}

export function parseImapSkipTags(
  raw: string | null | undefined,
  autoIncludeTag?: string | null
): string[] {
  const tokens = String(raw || '')
    .split(/[,;\r\n]+/)
    .map((t) => t.trim().replace(/^\\+/, ''))
    .filter(Boolean);

  if (autoIncludeTag) {
    const cleanAuto = autoIncludeTag.trim().replace(/^\\+/, '');
    if (cleanAuto) tokens.push(cleanAuto);
  }

  const result: string[] = [];
  const seenLower = new Set<string>();
  for (const token of tokens) {
    if (!VALID_IMAP_KEYWORD_RE.test(token)) continue;
    const lower = token.toLowerCase();
    if (!seenLower.has(lower)) {
      seenLower.add(lower);
      result.push(token);
    }
  }
  return result;
}

export function sanitizeImapSkipTagsList(raw: string | null | undefined): string {
  const parts = String(raw || '')
    .split(/[,;\r\n]+/)
    .map((t) => t.trim())
    .filter(Boolean);
  const valid: string[] = [];
  const seenLower = new Set<string>();
  for (const part of parts) {
    const tag = sanitizeImapTag(part);
    if (!tag) continue;
    const lower = tag.toLowerCase();
    if (!seenLower.has(lower)) {
      seenLower.add(lower);
      valid.push(tag);
    }
  }
  return valid.join(', ');
}

export function serializeImapFolders(raw: string | string[] | null | undefined): string {
  return parseImapFolders(raw).join(', ');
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
  '.odt',
  '.ods',
  '.odp',
  '.docx',
  '.xlsx',
  '.pptx',
  '.doc',
  '.xls',
  '.ppt',
  '.rtf',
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

// Runtime in-memory cache paired with AES-256-GCM DB persistence in email_accounts.imap_password_enc
const runtimeMailPasswords = new Map<number, string>();
const activePollLocks = new Set<number>();

export function getMailAccountPasswordScope(accountId: number): string {
  return `imap:account:${accountId}`;
}

export function encryptMailAccountPassword(accountId: number, password: string): string {
  return encryptSecret(getMailAccountPasswordScope(accountId), password);
}

export async function saveMailAccountPassword(
  db: DbAdapter,
  accountId: number,
  password: string | null | undefined
): Promise<void> {
  if (typeof password === 'string' && password.length > 0) {
    const encrypted = encryptMailAccountPassword(accountId, password);
    await db.run('UPDATE email_accounts SET imap_password_enc = ? WHERE id = ?', [
      encrypted,
      accountId,
    ]);
    runtimeMailPasswords.set(accountId, password);
  }
}

export function setRuntimeMailPassword(accountId: number, password?: string | null): void {
  if (typeof password === 'string' && password.length > 0) {
    runtimeMailPasswords.set(accountId, password);
  }
}

export function clearRuntimeMailPassword(accountId: number): void {
  runtimeMailPasswords.delete(accountId);
}

export function hasMailAccountPassword(
  account: EmailAccountRow | number,
  globalDbImapPasswordSet = false
): {
  hasPassword: boolean;
  fromEnv: boolean;
  storedInDb: boolean;
  decryptionUnavailable: boolean;
} {
  const accountId = typeof account === 'number' ? account : account.id;
  const fromEnv = Boolean((process.env.IMAP_PASSWORD || '').trim());
  const inMemory = runtimeMailPasswords.has(accountId);
  const inspected =
    typeof account === 'number'
      ? { value: null, storedInDb: false, decryptionUnavailable: false }
      : inspectRowEncryptedSecret(getMailAccountPasswordScope(accountId), account.imap_password_enc);

  const hasRowPassword = Boolean(inspected.value) || inMemory;
  const hasPassword = hasRowPassword || fromEnv || globalDbImapPasswordSet;
  return {
    hasPassword,
    fromEnv: !hasRowPassword && fromEnv,
    storedInDb: inspected.storedInDb || (!hasRowPassword && !fromEnv && globalDbImapPasswordSet),
    decryptionUnavailable: !inMemory && inspected.decryptionUnavailable,
  };
}

async function resolveMailPassword(
  db: DbAdapter | null,
  account: Pick<EmailAccountRow, 'id' | 'imap_password_enc'> | number,
  overridePassword?: string
): Promise<string> {
  if (typeof overridePassword === 'string' && overridePassword.length > 0) {
    return overridePassword;
  }
  const accountId = typeof account === 'number' ? account : account.id;
  if (typeof account !== 'number') {
    const inspected = inspectRowEncryptedSecret(
      getMailAccountPasswordScope(accountId),
      account.imap_password_enc
    );
    if (inspected.value) return inspected.value;
  }
  const inMemory = runtimeMailPasswords.get(accountId);
  if (inMemory) return inMemory;
  const envPass = (process.env.IMAP_PASSWORD || '').trim();
  if (envPass) return envPass;
  if (db) {
    const globalDbSecret = await getDbEncryptedAppSecret(db, 'IMAP_PASSWORD');
    if (globalDbSecret.value) return globalDbSecret.value;
  }
  return '';
}

function isAlwaysBlockedIp(ipRaw: string): boolean {
  const ip = ipRaw.trim().toLowerCase();
  if (!ip) return true;
  if (ip === '::1' || ip === '::' || ip === '0.0.0.0') return true;
  if (ip.startsWith('::ffff:')) {
    return isAlwaysBlockedIp(ip.slice(7));
  }
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map((n) => Number(n));
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
      return true;
    }
    const [a, b] = parts;
    if (a === 0 || a === 127) return true; // unspecified / loopback
    if (a === 169 && b === 254) return true; // link-local / cloud metadata
    if (a >= 224) return true; // multicast / reserved
    return false;
  }
  if (net.isIPv6(ip)) {
    if (ip === '::1' || ip === '::') return true;
    if (/^fe[89ab][0-9a-f]:/i.test(ip)) return true; // link-local
    if (/^ff[0-9a-f]{2}:/i.test(ip)) return true; // multicast
    return false;
  }
  return true;
}

function isPrivateLanIp(ipRaw: string): boolean {
  const ip = ipRaw.trim().toLowerCase();
  if (!ip) return false;
  if (ip.startsWith('::ffff:')) {
    return isPrivateLanIp(ip.slice(7));
  }
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map((n) => Number(n));
    if (parts.length !== 4) return false;
    const [a, b] = parts;
    if (a === 10) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    return false;
  }
  if (net.isIPv6(ip)) {
    if (/^f[cd][0-9a-f]{2}:/i.test(ip)) return true; // unique local (ULA)
    return false;
  }
  return false;
}

function isImapHostExplicitlyAllowlisted(host: string): boolean {
  const raw = (process.env.IMAP_ALLOWED_HOSTS || '').trim();
  if (!raw) return false;
  const entries = raw
    .split(/[\s,;]+/)
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  for (const entry of entries) {
    if (entry === host) return true;
    if (entry.startsWith('*.') && entry.length > 2) {
      const suffix = entry.slice(1); // ".example.de"
      if (host.endsWith(suffix) && host.length > suffix.length) return true;
    }
  }
  return false;
}

export async function assertSafeImapHost(rawHost: string): Promise<string> {
  const host = rawHost.trim().toLowerCase();
  if (!host || host.length > 253) {
    throw new Error('Bitte einen gültigen IMAP-Servernamen angeben.');
  }
  if (/[\s/@:?#\\]/.test(host)) {
    throw new Error('IMAP-Host darf nur den Hostnamen enthalten (ohne Protokoll, Port, Pfad oder Leerzeichen).');
  }
  if (host === 'localhost' || host.endsWith('.localhost')) {
    throw new Error('Localhost-Adressen sind für IMAP-Verbindungen aus Sicherheitsgründen blockiert.');
  }

  const allowlisted = isImapHostExplicitlyAllowlisted(host);

  if ((host.endsWith('.local') || host.endsWith('.internal')) && !allowlisted) {
    throw new Error(
      `Der interne IMAP-Host "${host}" ist standardmäßig blockiert. Tragen Sie "${host}" bei Bedarf in der Umgebungsvariable IMAP_ALLOWED_HOSTS ein.`
    );
  }

  if (net.isIP(host)) {
    if (isAlwaysBlockedIp(host)) {
      throw new Error('Loopback- oder Link-Local-IP-Adressen sind für IMAP-Verbindungen blockiert.');
    }
    if (isPrivateLanIp(host) && !allowlisted) {
      throw new Error(
        `Die private IP-Adresse "${host}" ist standardmäßig blockiert. Für einen lokalen Mailserver (z. B. Mailcow) tragen Sie "${host}" in der Server-Umgebungsvariable IMAP_ALLOWED_HOSTS ein.`
      );
    }
    return host;
  }

  const isSingleLabelHost = /^[a-z0-9-]+$/.test(host);
  if (isSingleLabelHost) {
    if (!allowlisted) {
      throw new Error(
        'Ungültiger IMAP-Hostname (z. B. mail.beispiel.de oder imap.gmx.net). Interne Docker-Hostnamen müssen in IMAP_ALLOWED_HOSTS freigegeben werden.'
      );
    }
  } else if (!/^[a-z0-9.-]+$/.test(host) || !host.includes('.')) {
    throw new Error('Ungültiger IMAP-Hostname (z. B. mail.beispiel.de oder imap.gmx.net).');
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
    if (isAlwaysBlockedIp(entry.address)) {
      throw new Error(
        `Der IMAP-Host "${host}" verweist auf eine blockierte Loopback-/Link-Local-Adresse (${entry.address}).`
      );
    }
    if (isPrivateLanIp(entry.address) && !allowlisted) {
      throw new Error(
        `Der IMAP-Host "${host}" löst auf eine private Netzwerkadresse (${entry.address}) auf und wurde blockiert. Für einen selbst gehosteten Mailserver im lokalen Netzwerk (z. B. Mailcow) tragen Sie "${host}" in der Server-Umgebungsvariable IMAP_ALLOWED_HOSTS ein.`
      );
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
  const client = new ImapFlow({
    host: params.host,
    port: params.port,
    secure,
    ...(params.security === 'starttls'
      ? { doSTARTTLS: true }
      : params.security === 'none'
        ? { doSTARTTLS: false }
        : {}),
    auth: {
      user: params.username,
      pass: params.password,
    },
    logger: false,
    connectionTimeout: 15000,
    greetingTimeout: 12000,
    socketTimeout: 30000,
  });
  // Prevent unhandled EventEmitter 'error' crashes on abrupt socket/TLS drops
  client.on('error', () => {});
  return client;
}

function formatImapError(err: unknown): string {
  if (!(err instanceof Error)) {
    return 'Unbekannter IMAP-Verbindungsfehler.';
  }
  const anyErr = err as Error & {
    responseText?: string;
    response?: string | unknown;
    serverResponseCode?: string;
    authenticationFailed?: boolean;
    tlsFailed?: boolean;
    code?: string;
  };
  const code = String(anyErr.code || '');
  const serverText =
    typeof anyErr.responseText === 'string' && anyErr.responseText.trim()
      ? anyErr.responseText.trim()
      : typeof anyErr.response === 'string' && anyErr.response.trim()
        ? anyErr.response.trim()
        : '';

  if (anyErr.authenticationFailed || anyErr.serverResponseCode === 'AUTHENTICATIONFAILED') {
    const detail = serverText ? ` (Server: ${serverText.slice(0, 160)})` : '';
    return `IMAP-Anmeldung fehlgeschlagen${detail}. Bitte vollständige Postfach-E-Mail-Adresse (kein Alias) als Benutzername und das zugehörige Passwort bzw. App-Passwort prüfen (bei Mailcow sicherstellen, dass das App-Passwort beim richtigen Postfach aktiv ist und IMAP erlaubt ist).`;
  }
  if (code === 'ECONNREFUSED') {
    return 'Verbindung vom IMAP-Server abgelehnt (ECONNREFUSED). Bitte Host, Port (993 für SSL/TLS oder 143 für STARTTLS) und Firewall prüfen.';
  }
  if (
    code === 'ETIMEDOUT' ||
    code === 'ESOCKETTIMEOUT' ||
    code === 'CONNECT_TIMEOUT' ||
    code === 'GREETING_TIMEOUT' ||
    code === 'UPGRADE_TIMEOUT' ||
    code === 'ETIMEOUT'
  ) {
    return `Zeitüberschreitung bei der Verbindung zum IMAP-Server (${code}). Bitte Host, Port und Verschlüsselungsmodus (SSL/TLS = Port 993, STARTTLS = Port 143) prüfen.`;
  }
  if (
    anyErr.tlsFailed ||
    code === 'DEPTH_ZERO_SELF_SIGNED_CERT' ||
    code === 'SELF_SIGNED_CERT_IN_CHAIN' ||
    code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' ||
    code === 'CERT_HAS_EXPIRED' ||
    code === 'ERR_TLS_CERT_ALTNAME_INVALID'
  ) {
    return `TLS-Zertifikatsprüfung fehlgeschlagen (${code || 'TLS'}): ${err.message.slice(0, 220)}. Bitte prüfen, ob der eingegebene IMAP-Hostname exakt zum SSL-Zertifikat des Mailservers passt.`;
  }
  if (
    code === 'ERR_SSL_WRONG_VERSION_NUMBER' ||
    code === 'ClosedAfterConnectTLS' ||
    code === 'ClosedAfterConnectText'
  ) {
    return `Verschlüsselungsmodus passt nicht zum Port (${code}). Für Port 993 bitte „SSL / TLS“ wählen, für Port 143 „STARTTLS“.`;
  }
  if (serverText) {
    return `IMAP-Fehler: ${serverText.slice(0, 260)}`;
  }
  return err.message.slice(0, 320);
}

export async function testImapConnectionAndListFolders(params: {
  db?: DbAdapter;
  accountId?: number;
  account?: Pick<EmailAccountRow, 'id' | 'imap_password_enc'>;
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
  let effectivePassword = '';
  if (params.password && params.password.length > 0) {
    effectivePassword = params.password;
  } else if (params.account) {
    effectivePassword = await resolveMailPassword(params.db ?? null, params.account);
  } else if (params.accountId) {
    effectivePassword = await resolveMailPassword(params.db ?? null, params.accountId);
  } else {
    const envPass = (process.env.IMAP_PASSWORD || '').trim();
    if (envPass) {
      effectivePassword = envPass;
    } else if (params.db) {
      effectivePassword = (await getDbEncryptedAppSecret(params.db, 'IMAP_PASSWORD')).value;
    }
  }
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
      .map((mb) => {
        const flags = mb.flags;
        const isNoSelect = Boolean(
          flags &&
            (typeof flags.has === 'function'
              ? flags.has('\\Noselect') || flags.has('\\NonExistent')
              : Array.isArray(flags)
                ? flags.includes('\\Noselect') || flags.includes('\\NonExistent')
                : false)
        );
        return {
          path: mb.path,
          name: mb.name,
          specialUse: mb.specialUse || null,
          selectable: !isNoSelect,
        };
      })
      .sort((a, b) => {
        if (a.path.toUpperCase() === 'INBOX') return -1;
        if (b.path.toUpperCase() === 'INBOX') return 1;
        return a.path.localeCompare(b.path, 'de');
      });

    const requestedFolders = parseImapFolders(params.folder);
    const selectedFolders: ImapSelectedFolderStatus[] = [];
    let totalMessages = 0;
    let unseenMessages = 0;

    for (const folderPath of requestedFolders) {
      try {
        const status = await client.status(folderPath, { messages: true, unseen: true });
        if (status) {
          const total = Number(status.messages || 0);
          const unseen = Number(status.unseen || 0);
          selectedFolders.push({
            path: folderPath,
            exists: true,
            totalMessages: total,
            unseenMessages: unseen,
          });
          totalMessages += total;
          unseenMessages += unseen;
        } else {
          selectedFolders.push({
            path: folderPath,
            exists: false,
            totalMessages: 0,
            unseenMessages: 0,
          });
        }
      } catch {
        selectedFolders.push({
          path: folderPath,
          exists: false,
          totalMessages: 0,
          unseenMessages: 0,
        });
      }
    }

    await client.logout().catch(() => {});
    return {
      ok: true,
      latencyMs: Date.now() - startMs,
      folders,
      selectedFolder: requestedFolders.join(', '),
      selectedFolders,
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
  const isGenericMime =
    !cleanMime ||
    cleanMime === 'application/octet-stream' ||
    cleanMime === 'application/zip' ||
    cleanMime === 'application/x-zip-compressed';
  const finalMime = !isGenericMime
    ? cleanMime
    : Object.entries(MIME_TO_EXTENSION).find(([, e]) => e === ext)?.[0] || 'application/octet-stream';

  return {
    originalFilename: finalName,
    extension: ext,
    mimeType: finalMime,
  };
}

function decodeHtmlEntities(input: string): string {
  const named: Record<string, string> = {
    nbsp: ' ',
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
    euro: '€',
    auml: 'ä',
    ouml: 'ö',
    uuml: 'ü',
    Auml: 'Ä',
    Ouml: 'Ö',
    Uuml: 'Ü',
    szlig: 'ß',
    sect: '§',
    copy: '©',
    reg: '®',
    ndash: '–',
    mdash: '—',
    bull: '•',
    laquo: '«',
    raquo: '»',
  };

  return input.replace(/&(#x[0-9a-f]+|#\d+|[a-zA-Z]+);/g, (full, entity: string) => {
    if (entity.startsWith('#x') || entity.startsWith('#X')) {
      const code = Number.parseInt(entity.slice(2), 16);
      if (Number.isFinite(code) && code > 0 && code <= 0x10ffff) {
        return String.fromCodePoint(code);
      }
      return full;
    }
    if (entity.startsWith('#')) {
      const code = Number.parseInt(entity.slice(1), 10);
      if (Number.isFinite(code) && code > 0 && code <= 0x10ffff) {
        return String.fromCodePoint(code);
      }
      return full;
    }
    return named[entity] ?? full;
  });
}

function stripHtmlToPlainText(html: string): string {
  const stripped = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<head[\s\S]*?<\/head>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(td|th)>/gi, '   ')
    .replace(/<\/(p|div|li|tr|h[1-6]|section|article|header|footer|table)>/gi, '\n')
    .replace(/<hr\s*\/?>/gi, '\n----------------------------------------\n')
    .replace(/<[^>]+>/g, ' ');

  return decodeHtmlEntities(stripped)
    .replace(/\r/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/[ \t]{4,}/g, '   ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function toPdfWinAnsiSafe(input: string): string {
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
    if (ch === '\n') {
      out += ch;
      continue;
    }
    if (replacements[ch] !== undefined) {
      out += replacements[ch];
      continue;
    }
    const code = ch.charCodeAt(0);
    if ((code >= 0x20 && code <= 0x7e) || (code >= 0xa0 && code <= 0xff) || code === 0x20ac) {
      out += ch;
    } else {
      out += ' ';
    }
  }
  return out;
}

function wrapPdfLines(
  text: string,
  font: { widthOfTextAtSize: (t: string, s: number) => number },
  fontSize: number,
  maxWidth: number
): string[] {
  const safe = toPdfWinAnsiSafe(text);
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

export interface EmailDocumentMatchResult {
  matched: boolean;
  matchedKeyword: string | null;
  matchedIn: 'subject' | 'body' | null;
}

export function matchesEmailPdfSender(
  fromAddress: string,
  rawSenders?: string | null
): { matched: boolean; matchedRule: string | null; hasRules: boolean } {
  const rules = (rawSenders || '')
    .split(/[,\n;]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  if (rules.length === 0) {
    return { matched: false, matchedRule: null, hasRules: false };
  }

  const addrLower = (fromAddress || '').trim().toLowerCase();
  if (!addrLower) {
    return { matched: false, matchedRule: null, hasRules: true };
  }

  for (const rule of rules) {
    const ruleLower = rule.toLowerCase();
    if (ruleLower.startsWith('@')) {
      // Domain suffix match (e.g. @telekom.de)
      if (addrLower.endsWith(ruleLower)) {
        return { matched: true, matchedRule: rule, hasRules: true };
      }
    } else if (ruleLower.includes('@')) {
      // Exact sender email address match (e.g. rechnung@amazon.de)
      if (addrLower === ruleLower) {
        return { matched: true, matchedRule: rule, hasRules: true };
      }
    } else {
      // Domain or subdomain match (e.g. telekom.de -> user@telekom.de or user@mail.telekom.de)
      if (addrLower.endsWith(`@${ruleLower}`) || addrLower.endsWith(`.${ruleLower}`)) {
        return { matched: true, matchedRule: rule, hasRules: true };
      }
    }
  }

  return { matched: false, matchedRule: null, hasRules: true };
}

export function detectEmailDocumentMatch(
  subject: string,
  bodyText: string,
  rawKeywords?: string | null
): EmailDocumentMatchResult {
  const keywords = (rawKeywords || '')
    .split(/[,\n;]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  if (keywords.length === 0) {
    return { matched: false, matchedKeyword: null, matchedIn: null };
  }

  const subjectLower = (subject || '').toLowerCase();
  const bodyLower = (bodyText || '').toLowerCase();

  for (const kw of keywords) {
    if (subjectLower.includes(kw.toLowerCase())) {
      return { matched: true, matchedKeyword: kw, matchedIn: 'subject' };
    }
  }
  for (const kw of keywords) {
    if (bodyLower.includes(kw.toLowerCase())) {
      return { matched: true, matchedKeyword: kw, matchedIn: 'body' };
    }
  }
  return { matched: false, matchedKeyword: null, matchedIn: null };
}

export async function renderEmailAsPdfBuffer(params: {
  subject: string;
  from: string;
  to: string;
  date: string | null;
  accountName: string;
  accountAddress: string;
  triggerLabel: string;
  bodyText: string;
}): Promise<Buffer> {
  const pdfDoc = await PDFDocument.create();
  pdfDoc.setTitle(toPdfWinAnsiSafe(params.subject || 'E-Mail-Dokument').slice(0, 200));
  pdfDoc.setAuthor(toPdfWinAnsiSafe(params.from || 'Unbekannter Absender').slice(0, 160));
  pdfDoc.setSubject(toPdfWinAnsiSafe(params.triggerLabel || 'E-Mail-Archivbeleg').slice(0, 160));
  pdfDoc.setCreator('Archivium E-Mail-zu-PDF');
  pdfDoc.setProducer('Archivium DMS');
  pdfDoc.setCreationDate(new Date());

  const fontRegular = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

  const pageWidth = 595.28; // A4 width in pt
  const pageHeight = 841.89; // A4 height in pt
  const marginX = 44;
  const marginTop = 44;
  const marginBottom = 44;
  const contentWidth = pageWidth - marginX * 2;

  const firstPage = pdfDoc.addPage([pageWidth, pageHeight]);
  let page = firstPage;
  let y = pageHeight - marginTop;

  // Clean archival header banner
  page.drawRectangle({
    x: marginX,
    y: y - 28,
    width: contentWidth,
    height: 28,
    color: rgb(0.06, 0.46, 0.43),
  });
  page.drawText('ARCHIVIUM  |  E-Mail-Dokument (PDF-Archivierung)', {
    x: marginX + 10,
    y: y - 18,
    size: 10,
    font: fontBold,
    color: rgb(1, 1, 1),
  });
  y -= 42;

  // Subject heading (wrapped up to 3 lines)
  const subjectLines = wrapPdfLines(params.subject || '(Kein Betreff)', fontBold, 14, contentWidth).slice(0, 3);
  for (const sLine of subjectLines) {
    page.drawText(sLine, {
      x: marginX,
      y,
      size: 14,
      font: fontBold,
      color: rgb(0.07, 0.1, 0.16),
    });
    y -= 18;
  }
  y -= 4;

  // Metadata card
  const metaRows: Array<[string, string]> = [
    ['Von:', params.from || 'Unbekannter Absender'],
    ...(params.to ? ([['An:', params.to]] as Array<[string, string]>) : []),
    ['Datum:', params.date || new Date().toISOString().slice(0, 10)],
    ['Postfach:', `${params.accountName}${params.accountAddress ? ` (${params.accountAddress})` : ''}`],
    ['Erkennung:', params.triggerLabel],
  ];

  const metaLineHeight = 13;
  const metaPadding = 10;
  const renderedMeta: Array<{ label: string; lines: string[] }> = metaRows.map(([label, val]) => ({
    label,
    lines: wrapPdfLines(val, fontRegular, 9, contentWidth - 78).slice(0, 2),
  }));
  const totalMetaLines = renderedMeta.reduce((sum, r) => sum + Math.max(1, r.lines.length), 0);
  const boxHeight = totalMetaLines * metaLineHeight + metaPadding * 2 - 3;

  page.drawRectangle({
    x: marginX,
    y: y - boxHeight,
    width: contentWidth,
    height: boxHeight,
    color: rgb(0.96, 0.97, 0.98),
    borderColor: rgb(0.84, 0.88, 0.91),
    borderWidth: 0.75,
  });

  let metaY = y - metaPadding - 8;
  for (const row of renderedMeta) {
    page.drawText(toPdfWinAnsiSafe(row.label), {
      x: marginX + 10,
      y: metaY,
      size: 9,
      font: fontBold,
      color: rgb(0.28, 0.34, 0.42),
    });
    for (let i = 0; i < Math.max(1, row.lines.length); i++) {
      page.drawText(row.lines[i] || '', {
        x: marginX + 74,
        y: metaY - i * metaLineHeight,
        size: 9,
        font: fontRegular,
        color: rgb(0.12, 0.16, 0.23),
      });
    }
    metaY -= Math.max(1, row.lines.length) * metaLineHeight;
  }

  y -= boxHeight + 18;

  // Divider line
  page.drawLine({
    start: { x: marginX, y },
    end: { x: pageWidth - marginX, y },
    thickness: 0.75,
    color: rgb(0.84, 0.88, 0.91),
  });
  y -= 16;

  // Body text (capped to prevent runaway PDFs from huge spam threads)
  const clippedBody = params.bodyText.slice(0, 80_000);
  const bodyFontSize = 10;
  const bodyLineHeight = 14;
  const bodyLines = wrapPdfLines(clippedBody, fontRegular, bodyFontSize, contentWidth);

  for (const line of bodyLines) {
    if (y < marginBottom + 18) {
      page = pdfDoc.addPage([pageWidth, pageHeight]);
      y = pageHeight - marginTop;
    }
    if (line.length > 0) {
      page.drawText(line, {
        x: marginX,
        y,
        size: bodyFontSize,
        font: fontRegular,
        color: rgb(0.1, 0.13, 0.19),
      });
    }
    y -= bodyLineHeight;
  }

  // Page numbers on all pages
  const allPages = pdfDoc.getPages();
  const totalPages = allPages.length;
  for (let i = 0; i < totalPages; i++) {
    const p = allPages[i];
    const footerText = `Archivium E-Mail-Archiv  ·  Seite ${i + 1} / ${totalPages}`;
    const safeFooter = toPdfWinAnsiSafe(footerText);
    const w = fontRegular.widthOfTextAtSize(safeFooter, 8);
    p.drawText(safeFooter, {
      x: pageWidth - marginX - w,
      y: 22,
      size: 8,
      font: fontRegular,
      color: rgb(0.45, 0.51, 0.58),
    });
  }

  const pdfBytes = await pdfDoc.save();
  return Buffer.from(pdfBytes);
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

async function writeBufferSafelyToUploads(buffer: Buffer, extension: string): Promise<string> {
  const safeExt = SUPPORTED_EXTENSIONS.has(extension) ? extension : '.bin';
  const storedFilename = `${crypto.randomUUID()}${safeExt}`;
  await storeDocumentFile('uploads', storedFilename, buffer);
  return storedFilename;
}

export async function ingestMailItemAsDocuments(
  db: DbAdapter,
  account: EmailAccountRow,
  parsed: ParsedMail
): Promise<{
  createdDocIds: number[];
  duplicateCount: number;
  skippedReason: string | null;
  importSummary?: string | null;
}> {
  const subject = (parsed.subject || '').trim() || 'E-Mail-Dokument';
  const firstFrom = parsed.from?.value?.[0];
  const fromAddress = (firstFrom?.address || '').trim();
  const fromName = (firstFrom?.name || '').trim();
  const fromDisplay = parsed.from?.text?.trim() || fromAddress || 'Unbekannter Absender';
  const toDisplay = Array.isArray(parsed.to)
    ? parsed.to.map((entry) => entry.text).filter(Boolean).join(', ')
    : parsed.to?.text?.trim() || account.email_address || account.imap_username;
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

  const maxAttachmentBytes = await getEffectiveMaxUploadBytes(db);

  const candidateAttachments = (parsed.attachments || []).filter((att) => {
    if (!att.content || att.content.length === 0) return false;
    if (att.content.length > maxAttachmentBytes) return false;
    const isImage = (att.contentType || '').toLowerCase().startsWith('image/');
    // Skip embedded inline logos, tracking pixels, and signature images inside HTML emails
    // so inline HTML invoices without a PDF attachment are properly converted to PDF.
    if (isImage && (att.related || att.contentDisposition === 'inline') && att.content.length < 180 * 1024) {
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
    let lockedPdfCount = 0;
    let unlockedPdfCount = 0;

    for (const att of validAttachments) {
      const rawChecksum = crypto.createHash('sha256').update(att.buffer).digest('hex').slice(0, 16);
      const existingRawDup = await db.get<{ id: number }>(
        'SELECT id FROM documents WHERE owner_id = ? AND checksum = ? AND deleted_at IS NULL',
        [account.owner_id, rawChecksum]
      );
      if (existingRawDup) {
        duplicateCount += 1;
        continue;
      }

      let finalBuffer = att.buffer;
      let ocrStatus: 'pending' | 'password_required' = 'pending';
      let pdfUnlockNote = '';

      if (isPdfBuffer(att.buffer, att.mimeType, att.originalFilename)) {
        const pdfResult = await processIncomingPdfBuffer(db, att.buffer, {
          autoTryUserId: account.owner_id,
        });
        if (pdfResult.status === 'unlocked') {
          finalBuffer = pdfResult.buffer;
          unlockedPdfCount += 1;
          if (pdfResult.method === 'password_list') {
            pdfUnlockNote = pdfResult.matchedLabel
              ? ` · PDF-Passwortschutz automatisch über persönliche Passwortliste („${pdfResult.matchedLabel}“) entfernt`
              : ' · PDF-Passwortschutz automatisch über persönliche Passwortliste entfernt';
          } else {
            pdfUnlockNote = ' · PDF-Eigentümerbeschränkungen automatisch entfernt';
          }
        } else if (pdfResult.status === 'password_required') {
          ocrStatus = 'password_required';
          lockedPdfCount += 1;
          pdfUnlockNote =
            ' · PDF ist passwortgeschützt (kein Treffer in Ihrer Passwortliste) — bitte in den Dokumentdetails entsperren';
        }
      }

      const checksum = crypto.createHash('sha256').update(finalBuffer).digest('hex').slice(0, 16);
      if (checksum !== rawChecksum) {
        const existingDecryptedDup = await db.get<{ id: number }>(
          'SELECT id FROM documents WHERE owner_id = ? AND checksum = ? AND deleted_at IS NULL',
          [account.owner_id, checksum]
        );
        if (existingDecryptedDup) {
          duplicateCount += 1;
          continue;
        }
      }

      const asn = await generateNextAsn(db);
      const storedFilename = await writeBufferSafelyToUploads(finalBuffer, att.extension);
      const fileBaseTitle = path.parse(att.originalFilename).name;
      const docTitle =
        validAttachments.length === 1 && subject.length > 0
          ? `${subject} — ${fileBaseTitle}`.slice(0, 220)
          : `${fileBaseTitle} (${subject})`.slice(0, 220);

      const noteLine = `Importiert aus E-Mail-Postfach "${account.name}" · Von: ${fromDisplay} · Betreff: ${subject}${pdfUnlockNote}`;
      const inserted = await db.run(
        `INSERT INTO documents (
          archive_serial_number, title, original_filename, stored_filename, mime_type,
          file_size, checksum, owner_id, correspondent_id, document_date,
          ocr_raw_text, ocr_verified_text, ocr_status, ocr_verification_notes, ocr_confidence, ai_summary
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, 0, '')`,
        [
          asn,
          docTitle,
          att.originalFilename,
          storedFilename,
          att.mimeType,
          finalBuffer.length,
          checksum,
          account.owner_id,
          correspondentId,
          mailDate,
          '',
          ocrStatus,
          noteLine,
        ]
      );

      const docId = inserted.lastInsertRowid;
      if (account.default_tag_id) {
        await db.run(
          'INSERT OR IGNORE INTO document_tags (document_id, tag_id) VALUES (?, ?)',
          [docId, account.default_tag_id]
        ).catch(async () => {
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

      if (ocrStatus !== 'password_required') {
        await enqueueDocumentPipeline(db, docId, {
          hasFile: true,
          runAi: Boolean(account.run_ai_pipeline),
        });
      }
      createdDocIds.push(docId);
    }

    if (createdDocIds.length === 0 && duplicateCount > 0) {
      return {
        createdDocIds,
        duplicateCount,
        skippedReason: 'Alle Anhänge sind bereits im Benutzerarchiv vorhanden (Duplikat-Schutz)',
      };
    }

    const summaryExtras: string[] = [];
    if (unlockedPdfCount > 0) summaryExtras.push(`${unlockedPdfCount} PDF automatisch entsperrt`);
    if (lockedPdfCount > 0) summaryExtras.push(`${lockedPdfCount} PDF wartet auf Passwort`);

    return {
      createdDocIds,
      duplicateCount,
      skippedReason: null,
      importSummary: `${createdDocIds.length} Anhang-Dokument(e) importiert & Benutzer zugewiesen${
        summaryExtras.length > 0 ? ` (${summaryExtras.join(', ')})` : ''
      }`,
    };
  }

  // No supported document attachment found — strictly skip unless BOTH:
  // (1) email-without-attachment PDF exception is enabled,
  // (2) sender email matches the user's configured allowlist (`email_pdf_senders`), AND
  // (3) at least one configured keyword (`email_pdf_keywords`) occurs in subject or body.
  const autoEmailPdfEnabled = account.save_matching_email_as_pdf !== 0;
  if (!autoEmailPdfEnabled) {
    return {
      createdDocIds: [],
      duplicateCount: 0,
      skippedReason: 'Keine unterstützten Dokument-Anhänge enthalten',
    };
  }

  const senderCheck = matchesEmailPdfSender(fromAddress, account.email_pdf_senders);
  if (!senderCheck.hasRules) {
    return {
      createdDocIds: [],
      duplicateCount: 0,
      skippedReason: 'Keine Anhänge und keine erlaubten Absender für E-Mails ohne Anhang hinterlegt',
    };
  }
  if (!senderCheck.matched) {
    return {
      createdDocIds: [],
      duplicateCount: 0,
      skippedReason: 'Keine Anhänge und Absender steht nicht auf der erlaubten Absender-Liste',
    };
  }

  const plainText = (parsed.text || '').trim();
  const htmlText = typeof parsed.html === 'string' ? stripHtmlToPlainText(parsed.html) : '';
  const bodyText =
    htmlText.length > plainText.length * 1.4 && plainText.length < 180
      ? htmlText
      : plainText || htmlText;

  const configuredKeywords = parseFilterTokens(account.email_pdf_keywords || '');
  if (configuredKeywords.length === 0) {
    return {
      createdDocIds: [],
      duplicateCount: 0,
      skippedReason: 'Keine Anhänge und keine Schlagwörter für E-Mails ohne Anhang hinterlegt',
    };
  }

  const emailMatch = detectEmailDocumentMatch(subject, bodyText, account.email_pdf_keywords);
  if (!emailMatch.matched) {
    return {
      createdDocIds: [],
      duplicateCount: 0,
      skippedReason:
        'Keine Anhänge und keines der festgelegten Schlagwörter in Betreff oder E-Mail-Text gefunden',
    };
  }

  if (!bodyText) {
    return {
      createdDocIds: [],
      duplicateCount: 0,
      skippedReason: 'E-Mail enthält weder Anhänge noch lesbaren Textinhalt',
    };
  }

  const triggerLabel = `Absender „${senderCheck.matchedRule}“ + Schlagwort „${emailMatch.matchedKeyword}“ ${
    emailMatch.matchedIn === 'subject' ? 'im Betreff' : 'im E-Mail-Text'
  } erkannt (kein Anhang)`;

  const formattedBody = [
    `Betreff: ${subject}`,
    `Von: ${fromDisplay}`,
    toDisplay ? `An: ${toDisplay}` : null,
    mailDate ? `Datum: ${mailDate}` : null,
    `Postfach: ${account.name} (${account.email_address || account.imap_username})`,
    `Erkennung: ${triggerLabel}`,
    '',
    '--- E-Mail-Inhalt ---',
    bodyText,
  ]
    .filter((l) => l !== null)
    .join('\n');

  // Stable content checksum so re-polling the same email never produces duplicates
  const checksum = crypto
    .createHash('sha256')
    .update(`email-pdf|${subject}|${fromAddress}|${mailDate || ''}|${bodyText}`)
    .digest('hex')
    .slice(0, 16);

  const existingDup = await db.get<{ id: number }>(
    'SELECT id FROM documents WHERE owner_id = ? AND checksum = ? AND deleted_at IS NULL',
    [account.owner_id, checksum]
  );
  if (existingDup) {
    return {
      createdDocIds: [],
      duplicateCount: 1,
      skippedReason: 'E-Mail-PDF ist bereits im Benutzerarchiv vorhanden (Duplikat-Schutz)',
    };
  }

  const pdfBuffer = await renderEmailAsPdfBuffer({
    subject,
    from: fromDisplay,
    to: toDisplay,
    date: mailDate,
    accountName: account.name,
    accountAddress: account.email_address || account.imap_username,
    triggerLabel,
    bodyText,
  });

  const asn = await generateNextAsn(db);
  const safeFileBase = subject.replace(/[^\w.\-ÄÖÜäöüß ]+/g, '_').trim().slice(0, 80) || asn;
  const originalFilename = `${safeFileBase}.pdf`;
  const storedFilename = await writeBufferSafelyToUploads(pdfBuffer, '.pdf');

  const inserted = await db.run(
    `INSERT INTO documents (
      archive_serial_number, title, original_filename, stored_filename, mime_type,
      file_size, checksum, owner_id, correspondent_id, document_date,
      ocr_raw_text, ocr_verified_text, ocr_status, ocr_verification_notes, ocr_confidence, ai_summary
    ) VALUES (?, ?, ?, ?, 'application/pdf', ?, ?, ?, ?, ?, ?, '', 'extracted', ?, 100, '')`,
    [
      asn,
      subject.slice(0, 220),
      originalFilename,
      storedFilename,
      pdfBuffer.length,
      checksum,
      account.owner_id,
      correspondentId,
      mailDate,
      formattedBody,
      `E-Mail als PDF gesichert aus Postfach "${account.name}" · ${triggerLabel}`,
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

  await generateSearchableArchivePdf(db, docId).catch(() => {});

  await enqueueDocumentPipeline(db, docId, {
    hasFile: false,
    runAi: Boolean(account.run_ai_pipeline),
  });
  createdDocIds.push(docId);

  return {
    createdDocIds,
    duplicateCount: 0,
    skippedReason: null,
    importSummary: emailMatch.matched
      ? `E-Mail als PDF gesichert (${triggerLabel})`
      : 'E-Mail als PDF gesichert & Benutzer zugewiesen',
  };
}

function normalizeMessageIdHeader(raw?: string | null): string {
  if (!raw || typeof raw !== 'string') return '';
  return raw.trim().replace(/^<+|>+$/g, '').replace(/\s+/g, '').toLowerCase();
}

export function computeMessageFingerprint(input: {
  messageId?: string | null;
  from?: string | null;
  subject?: string | null;
  date?: Date | string | null;
}): { fingerprint: string; messageIdHeader: string } {
  const normalizedMid = normalizeMessageIdHeader(input.messageId);
  if (normalizedMid) {
    const hash = crypto.createHash('sha256').update(normalizedMid).digest('hex');
    return {
      fingerprint: `mid:${hash}`,
      messageIdHeader: normalizedMid.slice(0, 500),
    };
  }

  const fromNorm = (input.from || '').trim().toLowerCase();
  const subjectNorm = (input.subject || '').trim().toLowerCase();
  let dateNorm = '';
  if (input.date instanceof Date && !Number.isNaN(input.date.getTime())) {
    dateNorm = input.date.toISOString();
  } else if (typeof input.date === 'string' && input.date.trim()) {
    const parsedDate = new Date(input.date);
    dateNorm = Number.isNaN(parsedDate.getTime()) ? input.date.trim() : parsedDate.toISOString();
  }
  const hash = crypto
    .createHash('sha256')
    .update(`${fromNorm}|${subjectNorm}|${dateNorm}`)
    .digest('hex');
  return {
    fingerprint: `env:${hash}`,
    messageIdHeader: '',
  };
}

export async function loadKnownUidKeys(db: DbAdapter, accountId: number): Promise<Set<string>> {
  const keys = new Set<string>();
  const ledgerRows = await db.query<{ last_uid_key: string; legacy_uid_key: string }>(
    'SELECT last_uid_key, legacy_uid_key FROM email_processed_messages WHERE account_id = ?',
    [accountId]
  );
  for (const row of ledgerRows) {
    if (row.last_uid_key) keys.add(row.last_uid_key);
    if (row.legacy_uid_key) keys.add(row.legacy_uid_key);
  }
  const logRows = await db.query<{ message_uid: string }>(
    'SELECT message_uid FROM email_import_logs WHERE account_id = ?',
    [accountId]
  );
  for (const row of logRows) {
    if (row.message_uid) keys.add(row.message_uid);
  }
  return keys;
}

export async function findProcessedEmailByFingerprint(
  db: DbAdapter,
  accountId: number,
  fingerprint: string
): Promise<{ id: number; status: string } | null> {
  const row = await db.get<{ id: number; status: string }>(
    'SELECT id, status FROM email_processed_messages WHERE account_id = ? AND message_fingerprint = ?',
    [accountId, fingerprint]
  );
  return row ?? null;
}

export async function recordProcessedEmail(
  db: DbAdapter,
  params: {
    accountId: number;
    ownerId: number;
    fingerprint: string;
    messageIdHeader: string;
    uidKey: string;
    legacyUidKey: string;
    status: 'imported' | 'skipped' | 'parse_error';
  }
): Promise<void> {
  const existing = await findProcessedEmailByFingerprint(db, params.accountId, params.fingerprint);
  if (existing) {
    await db.run(
      `UPDATE email_processed_messages
       SET last_uid_key = ?, legacy_uid_key = ?, last_seen_at = datetime('now')
       WHERE id = ?`,
      [params.uidKey, params.legacyUidKey, existing.id]
    );
    return;
  }

  try {
    await db.run(
      `INSERT INTO email_processed_messages (
        account_id, owner_id, message_fingerprint, message_id_header,
        last_uid_key, legacy_uid_key, status
      ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        params.accountId,
        params.ownerId,
        params.fingerprint,
        params.messageIdHeader.slice(0, 500),
        params.uidKey.slice(0, 250),
        params.legacyUidKey.slice(0, 250),
        params.status,
      ]
    );
  } catch {
    // Handle concurrent insert race cleanly
    await db.run(
      `UPDATE email_processed_messages
       SET last_uid_key = ?, legacy_uid_key = ?, last_seen_at = datetime('now')
       WHERE account_id = ? AND message_fingerprint = ?`,
      [params.uidKey, params.legacyUidKey, params.accountId, params.fingerprint]
    );
  }
}

async function insertImportLogSafe(
  db: DbAdapter,
  params: {
    accountId: number;
    ownerId: number;
    uidKey: string;
    subject: string;
    fromDisplay: string;
    mailDate: string | null;
    attachmentsImported: number;
    documentIds: number[];
    status: 'imported' | 'skipped' | 'error';
    notes: string;
  }
): Promise<void> {
  const existing = await db.get<{ id: number }>(
    'SELECT id FROM email_import_logs WHERE account_id = ? AND message_uid = ?',
    [params.accountId, params.uidKey]
  );
  if (existing) return;

  try {
    await db.run(
      `INSERT INTO email_import_logs (
        account_id, owner_id, message_uid, message_subject, message_from,
        message_date, attachments_imported, document_ids_json, status, notes
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        params.accountId,
        params.ownerId,
        params.uidKey.slice(0, 250),
        params.subject.slice(0, 240),
        params.fromDisplay.slice(0, 240),
        params.mailDate,
        params.attachmentsImported,
        JSON.stringify(params.documentIds),
        params.status,
        params.notes.slice(0, 260),
      ]
    );
  } catch {
    // Ignore duplicate log row race
  }
}

export async function pollEmailAccount(
  db: DbAdapter,
  account: EmailAccountRow,
  options?: { overridePassword?: string }
): Promise<MailPollResult> {
  if (activePollLocks.has(account.id)) {
    throw new Error('Für dieses Postfach läuft bereits ein aktiver Abruf.');
  }

  if (!account.imap_host?.trim() || !account.imap_username?.trim()) {
    throw new Error(
      'Dieses teil-vorkonfigurierte Postfach ist noch nicht vollständig eingerichtet. Bitte ergänzen Sie zuerst die freigegebenen IMAP-Zugangsdaten.'
    );
  }

  const password = await resolveMailPassword(db, account, options?.overridePassword);
  if (!password) {
    const inspected = inspectRowEncryptedSecret(
      getMailAccountPasswordScope(account.id),
      account.imap_password_enc
    );
    if (inspected.decryptionUnavailable) {
      throw new Error(
        'Das verschlüsselt gespeicherte IMAP-Passwort konnte nicht entschlüsselt werden (Master-Schlüssel geändert oder nicht dauerhaft per STORAGE_ENCRYPTION_KEY / SECRETS_ENCRYPTION_KEY gesetzt). Bitte Passwort neu speichern.'
      );
    }
    throw new Error(
      'Kein IMAP-Passwort hinterlegt. Bitte das Passwort in den Postfach-Einstellungen speichern.'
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
    const folderPaths = parseImapFolders(account.folder);
    // Layer 1 (Zero-fetch): load all UIDs already remembered in Archivium's database once across all folders
    const knownUidKeys = await loadKnownUidKeys(db, account.id);
    const MAX_TOTAL_MESSAGES_PER_POLL = 150;
    const folderErrors: string[] = [];
    let foldersPolled = 0;

    for (const folderPath of folderPaths) {
      if (scannedMessages >= MAX_TOTAL_MESSAGES_PER_POLL) break;

      let lock: Awaited<ReturnType<typeof client.getMailboxLock>>;
      try {
        lock = await client.getMailboxLock(folderPath);
      } catch (folderErr) {
        folderErrors.push(
          `Ordner „${folderPath}“ nicht erreichbar (${formatImapError(folderErr)})`
        );
        continue;
      }

      foldersPolled += 1;
      try {
        const mailboxObj =
          client.mailbox && typeof client.mailbox === 'object' ? client.mailbox : null;
        const uidValidity =
          mailboxObj && 'uidValidity' in mailboxObj && mailboxObj.uidValidity != null
            ? String(mailboxObj.uidValidity)
            : '0';

        const configuredImapTag = (() => {
          try {
            return sanitizeImapTag(account.imap_tag);
          } catch {
            return '';
          }
        })();
        const effectiveSkipTags = parseImapSkipTags(account.skip_imap_tags, configuredImapTag);
        const effectiveSkipTagSetLower = new Set(effectiveSkipTags.map((t) => t.toLowerCase()));

        // Layer 4 (Server-side IMAP keyword exclusion, e.g. Paperless/Archivium tags)
        const baseCriteria = account.only_unread ? { seen: false } : { all: true };
        let matchedUids: number[] = [];
        if (effectiveSkipTags.length > 0) {
          try {
            let intersected: Set<number> | null = null;
            for (const skipTag of effectiveSkipTags) {
              const tagSearchRaw = await client.search(
                { ...baseCriteria, unKeyword: skipTag },
                { uid: true }
              );
              const tagUids = Array.isArray(tagSearchRaw) ? tagSearchRaw : [];
              if (intersected === null) {
                intersected = new Set(tagUids);
              } else {
                const currentSet = new Set(tagUids);
                for (const id of Array.from(intersected)) {
                  if (!currentSet.has(id)) intersected.delete(id);
                }
              }
              if (intersected.size === 0) break;
            }
            matchedUids = intersected ? Array.from(intersected).sort((a, b) => a - b) : [];
          } catch {
            // Fallback if IMAP server does not support UNKEYWORD search: fetch flags in Layer 2
            const fallbackRaw = await client.search(baseCriteria, { uid: true });
            matchedUids = Array.isArray(fallbackRaw) ? fallbackRaw : [];
          }
        } else {
          const matchedUidsRaw = await client.search(baseCriteria, { uid: true });
          matchedUids = Array.isArray(matchedUidsRaw) ? matchedUidsRaw : [];
        }

        const unseenUids = matchedUids.filter((uid) => {
          const uidKey = `${folderPath}:${uidValidity}:${uid}`;
          const legacyUidKey = `${folderPath}:${uid}`;
          return !knownUidKeys.has(uidKey) && !knownUidKeys.has(legacyUidKey);
        });

        const remainingTotalBudget = Math.max(0, MAX_TOTAL_MESSAGES_PER_POLL - scannedMessages);
        const perFolderLimit = Math.min(MAX_MESSAGES_PER_POLL, remainingTotalBudget);
        const candidateUids = unseenUids.slice(-perFolderLimit);

        for (const uid of candidateUids) {
          const uidKey = `${folderPath}:${uidValidity}:${uid}`;
          const legacyUidKey = `${folderPath}:${uid}`;

          // Layer 2 (Lightweight Envelope + Flags check): verify IMAP tags & immutable RFC 5322
          // Message-ID / envelope fingerprint BEFORE downloading full email source & attachments.
          const envMsg = await client.fetchOne(
            String(uid),
            { uid: true, envelope: true, flags: true },
            { uid: true }
          );
          if (!envMsg) {
            continue;
          }

          // Layer 4 safety check on message flags (handles case differences & servers without UNKEYWORD)
          if (effectiveSkipTagSetLower.size > 0 && envMsg.flags) {
            let hasSkipTag = false;
            for (const flag of envMsg.flags) {
              if (effectiveSkipTagSetLower.has(String(flag).toLowerCase())) {
                hasSkipTag = true;
                break;
              }
            }
            if (hasSkipTag) {
              continue;
            }
          }

          const envFromAddr = envMsg.envelope?.from?.[0]?.address || '';
          const envSubject = envMsg.envelope?.subject || '';
          const envDate = envMsg.envelope?.date ?? null;
          const envFingerprint = computeMessageFingerprint({
            messageId: envMsg.envelope?.messageId,
            from: envFromAddr,
            subject: envSubject,
            date: envDate,
          });

          const alreadyRemembered = await findProcessedEmailByFingerprint(
            db,
            account.id,
            envFingerprint.fingerprint
          );
          if (alreadyRemembered) {
            // Bind new UID to existing Archivium ledger entry so next poll skips at Layer 1 with zero fetch
            await recordProcessedEmail(db, {
              accountId: account.id,
              ownerId: account.owner_id,
              fingerprint: envFingerprint.fingerprint,
              messageIdHeader: envFingerprint.messageIdHeader,
              uidKey,
              legacyUidKey,
              status: 'skipped',
            });
            knownUidKeys.add(uidKey);
            knownUidKeys.add(legacyUidKey);
            continue;
          }

          // Layer 3: Truly unseen email — download full source once and permanently record in Archivium
          scannedMessages += 1;
          const msg = await client.fetchOne(
            String(uid),
            { uid: true, source: true },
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
            await recordProcessedEmail(db, {
              accountId: account.id,
              ownerId: account.owner_id,
              fingerprint: envFingerprint.fingerprint,
              messageIdHeader: envFingerprint.messageIdHeader,
              uidKey,
              legacyUidKey,
              status: 'parse_error',
            });
            await insertImportLogSafe(db, {
              accountId: account.id,
              ownerId: account.owner_id,
              uidKey,
              subject: envSubject || 'Unlesbare E-Mail',
              fromDisplay: envFromAddr || 'Unbekannt',
              mailDate: null,
              attachmentsImported: 0,
              documentIds: [],
              status: 'error',
              notes:
                parseErr instanceof Error ? parseErr.message : 'MIME-Parsing fehlgeschlagen',
            });
            continue;
          }

          const subject = (parsed.subject || '').trim() || '(Kein Betreff)';
          const fromDisplay =
            parsed.from?.text?.trim() ||
            parsed.from?.value?.[0]?.address ||
            envFromAddr ||
            'Unbekannt';
          const fromAddrParsed = parsed.from?.value?.[0]?.address || envFromAddr;
          const mailDate = formatDateIso(parsed.date);

          const parsedFingerprint = computeMessageFingerprint({
            messageId: parsed.messageId || envMsg.envelope?.messageId,
            from: fromAddrParsed,
            subject,
            date: parsed.date || envDate,
          });

          // Double-check parsed Message-ID fingerprint in case envelope omitted Message-ID header
          if (parsedFingerprint.fingerprint !== envFingerprint.fingerprint) {
            const alreadyByParsedMid = await findProcessedEmailByFingerprint(
              db,
              account.id,
              parsedFingerprint.fingerprint
            );
            if (alreadyByParsedMid) {
              await recordProcessedEmail(db, {
                accountId: account.id,
                ownerId: account.owner_id,
                fingerprint: parsedFingerprint.fingerprint,
                messageIdHeader: parsedFingerprint.messageIdHeader,
                uidKey,
                legacyUidKey,
                status: 'skipped',
              });
              await recordProcessedEmail(db, {
                accountId: account.id,
                ownerId: account.owner_id,
                fingerprint: envFingerprint.fingerprint,
                messageIdHeader: envFingerprint.messageIdHeader,
                uidKey,
                legacyUidKey,
                status: 'skipped',
              });
              scannedMessages = Math.max(0, scannedMessages - 1);
              continue;
            }
          }

          const ingestRes = await ingestMailItemAsDocuments(db, account, parsed);
          duplicateAttachments += ingestRes.duplicateCount;

          const outcomeStatus: 'imported' | 'skipped' =
            ingestRes.createdDocIds.length > 0 ? 'imported' : 'skipped';

          // Permanently remember in Archivium DB (independent of user's mailbox state)
          await recordProcessedEmail(db, {
            accountId: account.id,
            ownerId: account.owner_id,
            fingerprint: parsedFingerprint.fingerprint,
            messageIdHeader: parsedFingerprint.messageIdHeader,
            uidKey,
            legacyUidKey,
            status: outcomeStatus,
          });
          if (envFingerprint.fingerprint !== parsedFingerprint.fingerprint) {
            await recordProcessedEmail(db, {
              accountId: account.id,
              ownerId: account.owner_id,
              fingerprint: envFingerprint.fingerprint,
              messageIdHeader: envFingerprint.messageIdHeader,
              uidKey,
              legacyUidKey,
              status: outcomeStatus,
            });
          }
          knownUidKeys.add(uidKey);
          knownUidKeys.add(legacyUidKey);

          if (ingestRes.createdDocIds.length > 0) {
            importedDocuments += ingestRes.createdDocIds.length;
            createdDocumentIds.push(...ingestRes.createdDocIds);

            // Layer 4: Set optional IMAP keyword/tag on imported email (before moving folders)
            if (configuredImapTag && account.post_action !== 'delete') {
              try {
                await client.messageFlagsAdd(String(uid), [configuredImapTag], { uid: true });
              } catch (tagErr) {
                console.warn(
                  `IMAP tag (${configuredImapTag}) failed for UID ${uid}:`,
                  tagErr instanceof Error ? tagErr.message : tagErr
                );
              }
            }

            // Apply optional post-processing action on IMAP server after successful import
            try {
              if (account.post_action === 'mark_read') {
                await client.messageFlagsAdd(String(uid), ['\\Seen'], { uid: true });
              } else if (account.post_action === 'move_folder' && account.move_to_folder.trim()) {
                const targetFolder = account.move_to_folder.trim();
                if (targetFolder.toLowerCase() !== folderPath.toLowerCase()) {
                  await client.mailboxCreate(targetFolder).catch(() => {});
                  await client.messageMove(String(uid), targetFolder, { uid: true });
                }
              } else if (account.post_action === 'delete') {
                await client.messageDelete(String(uid), { uid: true });
              }
            } catch (postErr) {
              console.warn(
                `IMAP post-action (${account.post_action}) failed for UID ${uid}:`,
                postErr instanceof Error ? postErr.message : postErr
              );
            }

            await insertImportLogSafe(db, {
              accountId: account.id,
              ownerId: account.owner_id,
              uidKey,
              subject,
              fromDisplay,
              mailDate,
              attachmentsImported: ingestRes.createdDocIds.length,
              documentIds: ingestRes.createdDocIds,
              status: 'imported',
              notes:
                ingestRes.importSummary ||
                `${ingestRes.createdDocIds.length} Dokument(e) aus „${folderPath}“ importiert & Benutzer zugewiesen`,
            });
          } else {
            skippedMessages += 1;
            await insertImportLogSafe(db, {
              accountId: account.id,
              ownerId: account.owner_id,
              uidKey,
              subject,
              fromDisplay,
              mailDate,
              attachmentsImported: 0,
              documentIds: [],
              status: 'skipped',
              notes: ingestRes.skippedReason || 'Übersprungen',
            });
          }
        }
      } finally {
        lock.release();
      }
    }

    await client.logout().catch(() => {});

    if (foldersPolled === 0 && folderErrors.length > 0) {
      throw new Error(folderErrors.join(' · '));
    }

    const folderScopeLabel =
      folderPaths.length > 1 ? ` in ${foldersPolled} Ordnern` : ` im Ordner „${folderPaths[0]}“`;

    const baseMessage =
      scannedMessages === 0
        ? `Keine neuen E-Mails${folderScopeLabel} gefunden`
        : importedDocuments > 0
          ? `${importedDocuments} Dokument(e) aus ${scannedMessages} E-Mail(s)${folderScopeLabel} importiert`
          : `${scannedMessages} E-Mail(s)${folderScopeLabel} geprüft, keine neuen Dokumente importiert${
              duplicateAttachments > 0 ? ` (${duplicateAttachments} Duplikate übersprungen)` : ''
            }`;

    const message =
      folderErrors.length > 0 ? `${baseMessage} · Hinweis: ${folderErrors.join('; ')}` : baseMessage;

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
    if (client) {
      client.close();
    }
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
    if (!acc.imap_host?.trim() || !acc.imap_username?.trim()) continue;
    const { hasPassword } = hasMailAccountPassword(acc);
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

export function parseEmailLedgerRetentionDays(raw?: string | number | null): number {
  if (raw === null || raw === undefined) return DEFAULT_EMAIL_LEDGER_RETENTION_DAYS;
  const trimmed = String(raw).trim();
  if (!trimmed) return DEFAULT_EMAIL_LEDGER_RETENTION_DAYS;
  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed)) return DEFAULT_EMAIL_LEDGER_RETENTION_DAYS;
  if (parsed === 0) return 0;
  if (parsed < 7) return 7;
  if (parsed > 36500) return 36500;
  return parsed;
}

async function loadEffectiveRetentionConfig(
  db: DbAdapter
): Promise<{ retentionDays: number; lockedByEnv: boolean }> {
  const rows = await db.query<{ key: string; value: string }>(
    'SELECT key, value FROM app_settings WHERE key = ?',
    ['email_ledger_retention_days']
  );
  const settingsMap: Record<string, string> = {};
  for (const r of rows) {
    settingsMap[r.key] = r.value;
  }
  const resolved = resolveEffectiveAppSetting('EMAIL_LEDGER_RETENTION_DAYS', settingsMap);
  return {
    retentionDays: parseEmailLedgerRetentionDays(resolved.value),
    lockedByEnv: resolved.lockedByEnv,
  };
}

export async function getEmailLedgerStats(db: DbAdapter): Promise<EmailLedgerStats> {
  const [processedRow, logsRow, retentionCfg] = await Promise.all([
    db.get<{ cnt: number; oldest: string | null }>(
      'SELECT COUNT(*) AS cnt, MIN(last_seen_at) AS oldest FROM email_processed_messages'
    ),
    db.get<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM email_import_logs'),
    loadEffectiveRetentionConfig(db),
  ]);

  return {
    processedCount: Number(processedRow?.cnt || 0),
    logsCount: Number(logsRow?.cnt || 0),
    oldestProcessedAt: processedRow?.oldest ? String(processedRow.oldest) : null,
    retentionDays: retentionCfg.retentionDays,
    retentionLockedByEnv: retentionCfg.lockedByEnv,
  };
}

function formatSqlUtcTimestamp(date: Date): string {
  return date.toISOString().slice(0, 19).replace('T', ' ');
}

export async function purgeExpiredEmailLedgerEntries(
  db: DbAdapter,
  overrideRetentionDays?: number
): Promise<EmailLedgerPurgeResult> {
  const retentionDays =
    overrideRetentionDays !== undefined
      ? parseEmailLedgerRetentionDays(overrideRetentionDays)
      : (await loadEffectiveRetentionConfig(db)).retentionDays;

  if (retentionDays <= 0) {
    const stats = await getEmailLedgerStats(db);
    return {
      retentionDays: 0,
      cutoffDate: null,
      deletedProcessed: 0,
      deletedLogs: 0,
      remainingProcessed: stats.processedCount,
      remainingLogs: stats.logsCount,
    };
  }

  const cutoffDateObj = new Date(Date.now() - retentionDays * 86_400_000);
  const cutoffSql = formatSqlUtcTimestamp(cutoffDateObj);

  const deletedProcessedRes = await db.run(
    'DELETE FROM email_processed_messages WHERE last_seen_at < ?',
    [cutoffSql]
  );
  const deletedLogsRes = await db.run(
    'DELETE FROM email_import_logs WHERE created_at < ?',
    [cutoffSql]
  );

  const stats = await getEmailLedgerStats(db);
  return {
    retentionDays,
    cutoffDate: cutoffDateObj.toISOString(),
    deletedProcessed: Number(deletedProcessedRes.changes || 0),
    deletedLogs: Number(deletedLogsRes.changes || 0),
    remainingProcessed: stats.processedCount,
    remainingLogs: stats.logsCount,
  };
}

let lastPeriodicEmailLedgerPurgeMs = 0;
const PERIODIC_PURGE_INTERVAL_MS = 6 * 60 * 60 * 1000; // every 6 hours

export async function runPeriodicEmailLedgerPurge(db: DbAdapter): Promise<void> {
  const now = Date.now();
  if (now - lastPeriodicEmailLedgerPurgeMs < PERIODIC_PURGE_INTERVAL_MS) {
    return;
  }
  lastPeriodicEmailLedgerPurgeMs = now;
  const result = await purgeExpiredEmailLedgerEntries(db);
  if (result.deletedProcessed > 0 || result.deletedLogs > 0) {
    console.log(
      `Email ledger retention purge (${result.retentionDays}d): removed ${result.deletedProcessed} processed entries and ${result.deletedLogs} import logs.`
    );
  }
}

